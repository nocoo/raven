import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { initSchema } from "../../src/db/schema";
import { EdgeService } from "../../src/edge/service";
import { EdgeSecretStore } from "../../src/lib/edge-secrets";
import type { EdgeFetchFn } from "../../src/upstream/edge-client";

let db: Database;
let tmpDir: string;
let secretStore: EdgeSecretStore;

beforeEach(async () => {
  db = new Database(":memory:");
  initSchema(db);
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "raven-edge-svc-"));
  secretStore = new EdgeSecretStore(path.join(tmpDir, "edge_secrets.json"));
});

afterEach(async () => {
  db.close();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function mockRemoteFetch(
  models: Array<{ id: string; supported_endpoints?: string[] }>,
  caps = "decompress=gzip,deflate,zstd; codec=cas-v1; pre_dispatch=1",
  version = "4.1.0",
): EdgeFetchFn {
  return async () =>
    new Response(JSON.stringify({ object: "list", data: models }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        ...(version ? { "x-raven-version": version } : {}),
        ...(caps ? { "x-raven-capabilities": caps } : {}),
      },
    });
}

describe("EdgeService lifecycle, mutations, and destination-bound secrets", () => {
  test("rejects mutations in proxy mode and omits local in edge mode", async () => {
    const proxySvc = new EdgeService({ db, secretStore, runtimeMode: "proxy" });
    await proxySvc.start();
    expect(proxySvc.getStatus().enabled).toBe(false);
    await expect(proxySvc.updateConfig({ strategy: "order" })).rejects.toThrow(/disabled in proxy/);
    proxySvc.stop();

    const edgeSvc = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: mockRemoteFetch([{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }]),
    });
    await edgeSvc.start();
    expect(edgeSvc.listOrigins()).toEqual([]);
    await expect(edgeSvc.updateOrigin("local", { enabled: false })).rejects.toThrow(
      /unavailable in edge-only/,
    );
    await expect(edgeSvc.reconnectLocal()).rejects.toThrow(/only available in hybrid/);
    edgeSvc.stop();
  });

  test("enforces destination-bound key rotation, revision invalidation, and stale probe discard", async () => {
    let resolveSlowProbe: ((res: Response) => void) | null = null;
    let probeCall = 0;

    const svc = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async () => {
        probeCall++;
        if (probeCall === 1) {
          return new Response(
            JSON.stringify({
              data: [{ id: "old-model", supported_endpoints: ["/chat/completions"] }],
            }),
            {
              status: 200,
              headers: {
                "x-raven-version": "4.1.0",
                "x-raven-capabilities": "decompress=zstd; codec=cas-v1; pre_dispatch=1",
              },
            },
          );
        }
        if (probeCall === 2) {
          return new Promise<Response>((resolve) => {
            resolveSlowProbe = resolve;
          });
        }
        return new Response(
          JSON.stringify({
            data: [{ id: "new-model", supported_endpoints: ["/chat/completions"] }],
          }),
          {
            status: 200,
            headers: {
              "x-raven-version": "4.1.0",
              "x-raven-capabilities": "decompress=zstd; pre_dispatch=1",
            },
          },
        );
      },
    });
    await svc.start();

    const added = await svc.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt/v1/",
      api_key: "rk-origin-old-11112222",
    });
    expect(added.url).toBe("https://jp4.via.mt");
    expect(added.key_prefix).toBe("rk-orig...2222");
    expect(await secretStore.get("jp4")).toBe("rk-origin-old-11112222");

    // Wait for initial probe (call 1)
    await Bun.sleep(10);
    expect(svc.listAggregatedModels().map((m) => m.id)).toContain("old-model");

    // Start slow probe (call 2) at revision 1
    const slowProbePromise = svc.probeOrigin("jp4");

    // Changing URL without api_key MUST fail with destination_change_requires_key
    await expect(svc.updateOrigin("jp4", { url: "https://jp4-new.via.mt" })).rejects.toThrow(
      /replacement api_key/,
    );

    // Changing URL WITH replacement api_key bumps revision to 2 and triggers fresh probe (call 3)
    const rotated = await svc.updateOrigin("jp4", {
      url: "https://jp4-new.via.mt",
      api_key: "rk-origin-new-99998888",
    });
    expect(rotated.revision).toBe(2);
    expect(rotated.key_prefix).toBe("rk-orig...8888");
    expect(await secretStore.get("jp4")).toBe("rk-origin-new-99998888");
    await Bun.sleep(10);
    expect(svc.listAggregatedModels().map((m) => m.id)).toEqual(["new-model"]);

    // Now resolve the stale revision-1 slow probe — it MUST be discarded!
    const resolveStale = resolveSlowProbe as ((res: Response) => void) | null;
    if (resolveStale) {
      resolveStale(
        new Response(JSON.stringify({ data: [{ id: "stale-model" }] }), { status: 200 }),
      );
    }
    await slowProbePromise;
    expect(svc.listAggregatedModels().map((m) => m.id)).toEqual(["new-model"]);

    // Delete origin cleans up secret store & origin_order
    await svc.removeOrigin("jp4");
    expect(await secretStore.get("jp4")).toBeNull();
    expect(svc.listOrigins()).toEqual([]);
    svc.stop();
  });

  test("manages hybrid local toggle, reconnect, groups, rollback self-heal, and reset", async () => {
    let reconnected = false;
    const svc = new EdgeService({
      db,
      secretStore,
      runtimeMode: "hybrid",
      probeIntervalMs: 0,
      getLocalModels: () => [{ id: "local-gpt", supported_endpoints: ["/chat/completions"] }],
      reconnectLocal: async () => {
        reconnected = true;
        svc.setLocalState({
          ready: true,
          models: [{ id: "local-gpt", supported_endpoints: ["/chat/completions"] }],
        });
      },
      fetchImpl: mockRemoteFetch([
        { id: "remote-gpt", supported_endpoints: ["/chat/completions"] },
      ]),
    });
    await svc.start();

    expect(svc.listOrigins().map((o) => o.id)).toEqual(["local"]);
    const disabledLocal = await svc.updateOrigin("local", { enabled: false });
    expect(disabledLocal.state).toBe("disabled");
    const enabledLocal = await svc.updateOrigin("local", { enabled: true });
    expect(enabledLocal.state).toBe("ready");

    await svc.reconnectLocal();
    expect(reconnected).toBe(true);

    await svc.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      api_key: "rk-jp4-key-11112222",
    });
    await svc.probeOrigin("jp4");
    expect(svc.listOrigins().find((o) => o.id === "jp4")?.negotiated_codec).toBe("cas-v1+zstd");

    // Legacy rollback clears capabilities immediately
    svc.handleLegacyRollback("jp4", 1);
    expect(svc.listOrigins().find((o) => o.id === "jp4")?.capabilities.decompress).toEqual([]);

    // Cooldown failure & reset
    svc.recordFailure("jp4", { status: 503, errorMessage: "down" });
    expect(svc.listOrigins().find((o) => o.id === "jp4")?.state).toBe("cooling");
    const afterReset = await svc.resetOrigin("jp4");
    expect(afterReset.state).toBe("ready");

    // Group creation & target resolution
    const group = await svc.createGroup({
      id: "coding",
      name: "Coding",
      models: ["local-gpt", "remote-gpt"],
    });
    expect(group.id).toBe("coding");
    expect(svc.resolveTarget("group/coding", "chat")).toEqual({
      isGroup: true,
      groupId: "coding",
      candidateModels: ["local-gpt", "remote-gpt"],
    });
    expect(() => svc.resolveTarget("group/coding", "systemone")).toThrow(/native/);
    expect(() => svc.resolveTarget("group/unknown", "chat")).toThrow(/Unknown model group/);

    await svc.updateGroup("coding", { enabled: false });
    expect(() => svc.resolveTarget("group/coding", "chat")).toThrow(/disabled/);
    await svc.deleteGroup("coding");
    expect(svc.listGroups()).toEqual([]);
    svc.stop();
  });
});
