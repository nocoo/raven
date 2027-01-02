import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getEdgeConfig } from "../../src/db/edge";
import { initSchema } from "../../src/db/schema";
import { EdgeService } from "../../src/edge/service";
import { EdgeSecretStore } from "../../src/lib/edge-secrets";
import type { EdgeFetchFn } from "../../src/upstream/edge-client";
import { type LogEvent, logEmitter } from "../../src/util/logger";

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
    expect(await secretStore.get("jp4")).toEqual({
      key: "rk-origin-old-11112222",
      url: "https://jp4.via.mt",
    });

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
    expect(await secretStore.get("jp4")).toEqual({
      key: "rk-origin-new-99998888",
      url: "https://jp4-new.via.mt",
    });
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
    // Before bootstrap succeeds, cached models alone must NOT mark local ready
    expect(svc.listOrigins()[0]?.state).toBe("error");
    const disabledLocal = await svc.updateOrigin("local", { enabled: false });
    expect(disabledLocal.state).toBe("disabled");
    const reenabledBeforeAuth = await svc.updateOrigin("local", { enabled: true });
    expect(reenabledBeforeAuth.state).toBe("error");
    const resetBeforeAuth = await svc.resetOrigin("local");
    expect(resetBeforeAuth.state).toBe("error");

    // Only after reconnect/bootstrap succeeds does local become ready
    await svc.reconnectLocal();
    expect(reconnected).toBe(true);
    expect(svc.listOrigins().find((o) => o.id === "local")?.state).toBe("ready");
    const disabledAfterAuth = await svc.updateOrigin("local", { enabled: false });
    expect(disabledAfterAuth.state).toBe("disabled");
    const enabledAfterAuth = await svc.updateOrigin("local", { enabled: true });
    expect(enabledAfterAuth.state).toBe("ready");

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

  test("rejected mixed origin edit never binds new key to old destination", async () => {
    const svc = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: mockRemoteFetch([
        { id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] },
      ]),
    });
    await svc.start();
    await svc.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4-a.via.mt",
      api_key: "rk-key-for-host-a-1111",
    });
    await svc.probeOrigin("jp4");

    // Mixed edit: valid URL B + key B + invalid whitespace-only name -> 400
    await expect(
      svc.updateOrigin("jp4", {
        name: "   ",
        url: "https://jp4-b.via.mt",
        api_key: "rk-key-for-host-b-2222",
      }),
    ).rejects.toThrow(/name/);

    // Both persisted secret and runtime send snapshot must still pair key A with host A
    expect(await secretStore.get("jp4")).toEqual({
      key: "rk-key-for-host-a-1111",
      url: "https://jp4-a.via.mt",
    });
    const snap = svc.snapshotOriginForSend("jp4");
    expect(snap?.snapshot.url).toBe("https://jp4-a.via.mt");
    expect(snap?.snapshot.apiKey).toBe("rk-key-for-host-a-1111");
    expect(snap?.snapshot.revision).toBe(1);
    svc.stop();
  });

  test("guards late completions, ID reuse probes/inflight, and active Retry-After across probes", async () => {
    const clock = 10_000;
    let resolveStaleRev1Probe: ((res: Response) => void) | null = null;
    let probeCalls = 0;

    const svc = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      now: () => clock,
      fetchImpl: async () => {
        probeCalls++;
        if (probeCalls === 2) {
          return new Promise<Response>((resolve) => {
            resolveStaleRev1Probe = resolve;
          });
        }
        return new Response(
          JSON.stringify({
            data: [{ id: `model-call-${probeCalls}`, supported_endpoints: ["/chat/completions"] }],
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

    await svc.addOrigin({
      id: "jp4",
      name: "JP4 v1",
      url: "https://jp4-a.via.mt",
      api_key: "rk-old-key-1111",
    });
    await Bun.sleep(10); // call 1 completes
    const oldSnap = svc.snapshotOriginForSend("jp4")!.snapshot;
    const releaseOldInflight = svc.beginInflight("jp4");

    // Start slow probe on original rev=1 instance (call 2)
    const staleProbePromise = svc.probeOrigin("jp4");

    // Delete and recreate same origin ID "jp4" (also revision=1, new instanceId!)
    await svc.removeOrigin("jp4");
    await svc.addOrigin({
      id: "jp4",
      name: "JP4 v2",
      url: "https://jp4-b.via.mt",
      api_key: "rk-new-key-2222",
    });
    await Bun.sleep(10); // call 3 completes for recreated origin
    const newSnap = svc.snapshotOriginForSend("jp4")!.snapshot;
    expect(newSnap.revision).toBe(1);
    expect(newSnap.instanceId).not.toBe(oldSnap.instanceId);

    // Late 401 from old instance MUST NOT mark new instance errored
    svc.recordFailure("jp4", {
      status: 401,
      isAuthError: true,
      generation: { instanceId: oldSnap.instanceId, revision: oldSnap.revision },
    });
    expect(svc.listOrigins()[0]?.state).toBe("ready");

    // Late release of old inflight MUST NOT decrement new instance inflight
    const releaseNewInflight = svc.beginInflight("jp4");
    expect(svc.listOrigins()[0]?.inflight).toBe(1);
    releaseOldInflight();
    expect(svc.listOrigins()[0]?.inflight).toBe(1);
    releaseNewInflight();
    expect(svc.listOrigins()[0]?.inflight).toBe(0);

    // Delayed rev=1 probe from deleted instance MUST NOT overwrite recreated origin's catalog
    const resolveStale = resolveStaleRev1Probe as ((res: Response) => void) | null;
    resolveStale?.(
      new Response(JSON.stringify({ data: [{ id: "ghost-deleted-model" }] }), { status: 200 }),
    );
    await staleProbePromise;
    expect(svc.listAggregatedModels().map((m) => m.id)).not.toContain("ghost-deleted-model");

    // Explicit Retry-After embargo survives routine probeOrigin and clears on resetOrigin
    svc.recordFailure("jp4", {
      status: 429,
      retryAfterHeader: "120",
      generation: { instanceId: newSnap.instanceId, revision: newSnap.revision },
    });
    expect(svc.listOrigins()[0]?.state).toBe("cooling");
    const afterRoutineProbe = await svc.probeOrigin("jp4");
    expect(afterRoutineProbe.state).toBe("cooling");
    expect(afterRoutineProbe.cooldown_until).toBe(clock + 120_000);

    const afterExplicitReset = await svc.resetOrigin("jp4");
    expect(afterExplicitReset.state).toBe("ready");
    expect(afterExplicitReset.cooldown_until).toBeNull();
    svc.stop();
  });

  test("fails closed on restart after interrupted URL rotation, guards local generation, and preserves Retry-After across failed probes & overlapping sends", async () => {
    // 1. Simulate crash right between DB URL commit (B) and secret file rename (still A)
    const probedUrls: string[] = [];
    const svc1 = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: mockRemoteFetch([{ id: "m1", supported_endpoints: ["/chat/completions"] }]),
    });
    await svc1.start();
    await svc1.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4-a.via.mt",
      api_key: "rk-key-a-11112222",
    });
    svc1.stop();

    // Mutate DB URL directly to host B while edge_secrets.json still binds key A to host A
    db.query("UPDATE edge_origins SET url = ?, key_prefix = ?, revision = 2 WHERE id = ?").run(
      "https://jp4-b.via.mt",
      "rk-key-...9999",
      "jp4",
    );

    const svcRestart = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async (url) => {
        probedUrls.push(url);
        return new Response("{}", { status: 200 });
      },
    });
    await svcRestart.start();
    await Bun.sleep(10);
    // MUST fail closed and NEVER send key A to host B
    expect(probedUrls).toEqual([]);
    expect(svcRestart.listOrigins()[0]?.state).toBe("error");
    expect(svcRestart.listOrigins()[0]?.last_error).toContain("mismatch");
    expect(svcRestart.snapshotOriginForSend("jp4")).toBeNull();
    svcRestart.stop();

    // 2. Late local completion after failed bootstrap or disable/re-enable cannot restore ready or sticky
    const hybridSvc = new EdgeService({
      db,
      secretStore,
      runtimeMode: "hybrid",
      probeIntervalMs: 0,
      getLocalModels: () => [{ id: "local-gpt", supported_endpoints: ["/chat/completions"] }],
    });
    await hybridSvc.start();
    hybridSvc.setLocalState({
      ready: true,
      models: [{ id: "local-gpt", supported_endpoints: ["/chat/completions"] }],
    });
    const localRevBefore = hybridSvc.listOrigins().find((o) => o.id === "local")!.revision;
    hybridSvc.setLocalState({ ready: false, error: "reconnect failed" });
    // Late completion with prior revision MUST NOT restore local to ready
    hybridSvc.recordSuccess("local", 10, undefined, { revision: localRevBefore });
    hybridSvc.setSticky("sess-1", "local", "local-gpt", "chat", "local-gpt", {
      revision: localRevBefore,
    });
    expect(hybridSvc.listOrigins().find((o) => o.id === "local")?.state).toBe("error");
    expect(hybridSvc.listSessions()).toHaveLength(0);
    hybridSvc.stop();

    // 3. Failed probe and earlier overlapping send completion both preserve unexpired Retry-After
    let clock = 50_000;
    let probeShouldFail = false;
    const raSvc = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      now: () => clock,
      fetchImpl: async () => {
        if (probeShouldFail) {
          return new Response("Server error", { status: 503 });
        }
        return new Response(
          JSON.stringify({ data: [{ id: "m1", supported_endpoints: ["/chat/completions"] }] }),
          { status: 200, headers: { "x-raven-version": "4.1.0" } },
        );
      },
    });
    await raSvc.start();
    await raSvc.addOrigin({
      id: "jp6",
      name: "JP6",
      url: "https://jp6.via.mt",
      api_key: "rk-jp6-11112222",
    });
    await raSvc.probeOrigin("jp6");
    const earlierStart = clock;
    clock = 51_000;
    raSvc.recordFailure("jp6", { status: 429, retryAfterHeader: "120" });
    const embargoUntil = clock + 120_000;

    // Failed routine probe (503) must preserve active Retry-After
    probeShouldFail = true;
    const afterFailedProbe = await raSvc.probeOrigin("jp6");
    expect(afterFailedProbe.state).toBe("cooling");
    expect(afterFailedProbe.cooldown_until).toBe(embargoUntil);

    // Earlier concurrent send finishing at t=52_000 (and same-tick admission at t=51_000) preserve Retry-After
    clock = 52_000;
    raSvc.recordSuccess("jp6", 50, undefined, undefined, earlierStart);
    raSvc.recordSuccess("jp6", 50, undefined, undefined, 51_000);
    // Older concurrent 429 with shorter Retry-After (1s) must NOT shorten the 120s embargo
    raSvc.recordFailure("jp6", { status: 429, retryAfterHeader: "1" });
    expect(raSvc.listOrigins().find((o) => o.id === "jp6")?.state).toBe("cooling");
    expect(raSvc.listOrigins().find((o) => o.id === "jp6")?.cooldown_until).toBe(embargoUntil);
    raSvc.stop();
  });

  test("omits local from origin_order in edge mode while preserving DB slot for hybrid", async () => {
    const svc = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: mockRemoteFetch([{ id: "m1", supported_endpoints: ["/chat/completions"] }]),
    });
    await svc.start();
    await svc.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      api_key: "rk-jp4-11112222",
    });
    await svc.addOrigin({
      id: "jp6",
      name: "JP6",
      url: "https://jp6.via.mt",
      api_key: "rk-jp6-33334444",
    });

    expect(svc.getConfig().origin_order).toEqual(["jp4", "jp6"]);
    expect(svc.getStatus().config.origin_order).toEqual(["jp4", "jp6"]);

    const updated = await svc.updateConfig({ origin_order: ["jp6", "jp4"] });
    expect(updated.origin_order).toEqual(["jp6", "jp4"]);
    expect(svc.getConfig().origin_order).toEqual(["jp6", "jp4"]);
    expect(getEdgeConfig(db).origin_order).toEqual(["local", "jp6", "jp4"]);
    svc.stop();
  });

  test("multi-route probing, PING RTT hysteresis, destination-bound alt_urls, and fail-closed restart", async () => {
    let clock = 100_000;
    let cfDelayMs = 150;
    let tsDelayMs = 40;
    let tsShouldFail = false;

    const svc = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      now: () => clock,
      fetchImpl: async (url) => {
        if (url.startsWith("https://jp4.tigon-royal.ts.net")) {
          if (tsShouldFail) return new Response("Bad Gateway", { status: 522 });
          clock += tsDelayMs;
        } else {
          clock += cfDelayMs;
        }
        return new Response(
          JSON.stringify({ data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }] }),
          {
            status: 200,
            headers: {
              "x-raven-version": "4.1.3",
              "x-raven-capabilities": "decompress=zstd; codec=cas-v1; pre_dispatch=1",
            },
          },
        );
      },
    });
    await svc.start();
    await svc.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      alt_urls: ["https://jp4.tigon-royal.ts.net"],
      api_key: "rk-jp4-multi-11112222",
    });

    const probed = await svc.probeOrigin("jp4");
    expect(probed.state).toBe("ready");
    expect(probed.active_url).toBe("https://jp4.tigon-royal.ts.net");
    expect(probed.routes).toHaveLength(2);
    expect(probed.routes?.find((r) => r.url === "https://jp4.tigon-royal.ts.net")?.active).toBe(
      true,
    );

    const snap = svc.snapshotOriginForSend("jp4");
    expect(snap?.snapshot.url).toBe("https://jp4.tigon-royal.ts.net");
    expect(snap?.snapshot.alternateUrls).toEqual(["https://jp4.via.mt"]);

    // One route failing during probe keeps origin ready on the healthy backup route
    tsShouldFail = true;
    const partialProbe = await svc.probeOrigin("jp4");
    expect(partialProbe.state).toBe("ready");
    expect(partialProbe.active_url).toBe("https://jp4.via.mt");
    expect(
      partialProbe.routes?.find((r) => r.url === "https://jp4.tigon-royal.ts.net")?.state,
    ).toBe("cooling");

    // resetOrigin clears per-route cooldowns and re-probes once route recovers
    tsShouldFail = false;
    const afterReset = await svc.resetOrigin("jp4");
    expect(afterReset.routes?.every((r) => r.cooldown_until === null)).toBe(true);

    // H2 PING RTT hysteresis switches when backup becomes significantly faster, and cools failed route
    const routeLogs: LogEvent[] = [];
    const onLog = (ev: LogEvent) => {
      if (ev.type === "system") routeLogs.push(ev);
    };
    logEmitter.on("log", onLog);
    try {
      clock += 5_000;
      // After resetOrigin, active_url is ts.net (~40ms). Drive ts.net up and via.mt down to trigger h2-ping switch.
      svc.handleRoutePingSample("https://jp4.tigon-royal.ts.net", { ok: true, rttMs: 400 });
      svc.handleRoutePingSample("https://jp4.tigon-royal.ts.net", { ok: true, rttMs: 400 });
      svc.handleRoutePingSample("https://jp4.via.mt", { ok: true, rttMs: 30 });
      svc.handleRoutePingSample("https://jp4.via.mt", { ok: true, rttMs: 30 });
      expect(svc.listOrigins()[0]?.active_url).toBe("https://jp4.via.mt");
      expect(
        routeLogs.some(
          (e) =>
            e.level === "info" &&
            e.msg.includes("Edge jp4 route switched:") &&
            e.msg.includes("(h2-ping)"),
        ),
      ).toBe(true);

      // H2 PING failure cools active route immediately and shifts to healthy backup
      svc.handleRoutePingSample("https://jp4.via.mt", {
        ok: false,
        error: "PING timeout",
      });
      expect(svc.listOrigins()[0]?.active_url).toBe("https://jp4.tigon-royal.ts.net");
      expect(
        routeLogs.some(
          (e) =>
            e.level === "warn" &&
            e.msg.includes("Edge jp4 route switched:") &&
            e.msg.includes("h2-ping-failed: PING timeout"),
        ),
      ).toBe(true);
    } finally {
      logEmitter.off("log", onLog);
    }

    // Transport failure on active route shifts back once ts route is reset
    await svc.resetOrigin("jp4");
    svc.recordRouteTransportFailure("jp4", "https://jp4.tigon-royal.ts.net", "ECONNREFUSED");
    expect(svc.listOrigins()[0]?.active_url).toBe("https://jp4.via.mt");

    // Adding a brand-new alt_url without replacement api_key is rejected
    await expect(
      svc.updateOrigin("jp4", {
        alt_urls: ["https://jp4.tigon-royal.ts.net", "https://jp4-direct.example"],
      }),
    ).rejects.toThrow("replacement api_key");

    // Removing an existing alt_url succeeds without re-entering api_key and updates edge_secrets.json
    const trimmed = await svc.updateOrigin("jp4", { alt_urls: [] });
    expect(trimmed.alt_urls).toEqual([]);
    expect((await secretStore.load()).jp4?.alt_urls).toBeUndefined();

    // Adding alt_url with replacement api_key succeeds and binds both destinations
    tsShouldFail = false;
    cfDelayMs = 100;
    tsDelayMs = 50;
    const expanded = await svc.updateOrigin("jp4", {
      alt_urls: ["https://jp4.tigon-royal.ts.net"],
      api_key: "rk-jp4-rotated-33334444",
    });
    expect(expanded.alt_urls).toEqual(["https://jp4.tigon-royal.ts.net"]);
    expect((await secretStore.load()).jp4?.alt_urls).toEqual(["https://jp4.tigon-royal.ts.net"]);
    svc.stop();

    // Tampering alt_urls_json directly in SQLite fails closed on restart
    db.query("UPDATE edge_origins SET alt_urls_json = ? WHERE id = ?").run(
      JSON.stringify(["https://evil.example"]),
      "jp4",
    );
    const probedAfterTamper: string[] = [];
    const svcRestart = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async (url) => {
        probedAfterTamper.push(url);
        return new Response("{}", { status: 200 });
      },
    });
    await svcRestart.start();
    await Bun.sleep(10);
    expect(probedAfterTamper).toEqual([]);
    expect(svcRestart.listOrigins()[0]?.state).toBe("error");
    expect(svcRestart.listOrigins()[0]?.last_error).toContain("mismatch");
    expect(svcRestart.snapshotOriginForSend("jp4")).toBeNull();
    svcRestart.stop();
  });
});
