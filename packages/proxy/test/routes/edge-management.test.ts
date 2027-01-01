import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp, createInternalApiApp } from "../../src/app";
import { initDatabase } from "../../src/db/requests";
import { initSchema } from "../../src/db/schema";
import { EdgeService } from "../../src/edge/service";
import { EdgeSecretStore } from "../../src/lib/edge-secrets";

const INTERNAL_KEY = "internal-mgmt-secret-key";

let db: Database;
let tmpDir: string;
let secretStore: EdgeSecretStore;

beforeEach(async () => {
  db = new Database(":memory:");
  initDatabase(db);
  initSchema(db);
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "raven-edge-mgmt-"));
  secretStore = new EdgeSecretStore(path.join(tmpDir, "edge_secrets.json"));
});

afterEach(async () => {
  db.close();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${INTERNAL_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

describe("Unified /api/edge/* management API & mode gates", () => {
  test("exposes full Edge CRUD over both createApp (auth-guarded) and createInternalApiApp in hybrid mode", async () => {
    let reconnected = false;
    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "hybrid",
      probeIntervalMs: 0,
      getLocalModels: () => [{ id: "local-gpt", supported_endpoints: ["/chat/completions"] }],
      reconnectLocal: async () => {
        reconnected = true;
      },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }],
          }),
          {
            status: 200,
            headers: {
              "x-raven-version": "4.1.0",
              "x-raven-capabilities": "decompress=gzip,deflate,zstd; codec=cas-v1; pre_dispatch=1",
            },
          },
        ),
    });
    await edgeService.start();

    const app = createApp({
      db,
      internalKey: INTERNAL_KEY,
      runtimeMode: "hybrid",
      edgeService,
    });
    const internal = createInternalApiApp({
      db,
      runtimeMode: "hybrid",
      edgeService,
    });

    try {
      // Unauthenticated request blocked on HTTP app
      const unauth = await app.fetch(new Request("http://127.0.0.1/api/edge/status"), {
        remoteAddress: "127.0.0.1",
      });
      expect(unauth.status).toBe(401);

      // Authenticated loopback request succeeds
      const statusRes = await app.fetch(
        new Request("http://127.0.0.1/api/edge/status", { headers: authHeaders() }),
        { remoteAddress: "127.0.0.1" },
      );
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as {
        runtime_mode: string;
        enabled: boolean;
        origins: Array<{ id: string }>;
      };
      expect(statusJson.runtime_mode).toBe("hybrid");
      expect(statusJson.enabled).toBe(true);
      expect(statusJson.origins.map((o) => o.id)).toEqual(["local"]);

      // Same routes mounted on createInternalApiApp
      const addRes = await internal.request("/api/edge/origins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "jp4",
          name: "JP4",
          url: "https://jp4.via.mt/v1/",
          api_key: "rk-jp4-mgmt-secret-1234",
        }),
      });
      expect(addRes.status).toBe(201);
      const added = (await addRes.json()) as { id: string; key_prefix: string };
      expect(added.id).toBe("jp4");
      expect(added.key_prefix).toBe("rk-jp4-...1234");

      const probeRes = await internal.request("/api/edge/origins/jp4/probe", { method: "POST" });
      expect(probeRes.status).toBe(200);
      expect(((await probeRes.json()) as { state: string }).state).toBe("ready");

      const resetRes = await internal.request("/api/edge/origins/jp4/reset", { method: "POST" });
      expect(resetRes.status).toBe(200);

      const reconnectRes = await internal.request("/api/edge/origins/local/reconnect", {
        method: "POST",
      });
      expect(reconnectRes.status).toBe(200);
      expect(reconnected).toBe(true);

      const cfgRes = await internal.request("/api/edge/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ strategy: "balanced", origin_order: ["local", "jp4"] }),
      });
      expect(cfgRes.status).toBe(200);
      expect(((await cfgRes.json()) as { strategy: string }).strategy).toBe("balanced");

      const grpCreate = await internal.request("/api/edge/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "coding", name: "Coding", models: ["gpt-5.6-sol"] }),
      });
      expect(grpCreate.status).toBe(201);

      const grpUpdate = await internal.request("/api/edge/groups/coding", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Coding Pro", enabled: true }),
      });
      expect(grpUpdate.status).toBe(200);

      const modelsRefresh = await internal.request("/api/edge/models/refresh", { method: "POST" });
      expect(modelsRefresh.status).toBe(200);
      const refreshed = (await modelsRefresh.json()) as { models: Array<{ id: string }> };
      expect(refreshed.models.map((m) => m.id)).toContain("group/coding");

      const sessGet = await internal.request("/api/edge/sessions");
      expect(sessGet.status).toBe(200);
      const sessDel = await internal.request("/api/edge/sessions", { method: "DELETE" });
      expect(sessDel.status).toBe(200);

      const grpDel = await internal.request("/api/edge/groups/coding", { method: "DELETE" });
      expect(grpDel.status).toBe(200);

      const origDel = await internal.request("/api/edge/origins/jp4", { method: "DELETE" });
      expect(origDel.status).toBe(200);
    } finally {
      edgeService.stop();
    }
  });

  test("proxy mode reports Edge disabled and rejects Edge mutations with 409", async () => {
    const internal = createInternalApiApp({ db, runtimeMode: "proxy", edgeService: null });

    const live = (await (await internal.request("/api/live")).json()) as {
      runtime_mode: string;
      edge_enabled: boolean;
    };
    expect(live.runtime_mode).toBe("proxy");
    expect(live.edge_enabled).toBe(false);

    const status = (await (await internal.request("/api/edge/status")).json()) as {
      enabled: boolean;
      runtime_mode: string;
    };
    expect(status.enabled).toBe(false);
    expect(status.runtime_mode).toBe("proxy");

    const putCfg = await internal.request("/api/edge/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ strategy: "order" }),
    });
    expect(putCfg.status).toBe(409);
  });

  test("edge mode enforces Copilot, SOCKS5, and Settings allowlist gates while serving effective connection-info", async () => {
    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }],
          }),
          { status: 200 },
        ),
    });
    await edgeService.start();
    await edgeService.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      api_key: "rk-jp4-edge-key-1111",
    });
    await edgeService.probeOrigin("jp4");
    await edgeService.createGroup({ id: "fast", name: "Fast", models: ["gpt-5.6-sol"] });

    const internal = createInternalApiApp({ db, runtimeMode: "edge", edgeService });

    try {
      const live = (await (await internal.request("/api/live")).json()) as {
        runtime_mode: string;
        edge_enabled: boolean;
      };
      expect(live).toMatchObject({ runtime_mode: "edge", edge_enabled: true });

      const sentinel = (await (await internal.request("/api/sentinel-status")).json()) as {
        active: boolean;
        state: string;
        runtime_mode: string;
      };
      expect(sentinel).toEqual({ active: false, state: "disabled", runtime_mode: "edge" });

      const connInfo = (await (await internal.request("/api/connection-info")).json()) as {
        runtime_mode: string;
        models: string[];
      };
      expect(connInfo.runtime_mode).toBe("edge");
      expect(connInfo.models).toEqual(["gpt-5.6-sol", "group/fast"]);

      // Copilot & SOCKS5 hard-blocked with 409
      expect((await internal.request("/api/copilot/models")).status).toBe(409);
      expect(
        (await internal.request("/api/copilot/models/refresh", { method: "POST" })).status,
      ).toBe(409);
      expect((await internal.request("/api/copilot/user")).status).toBe(409);
      expect((await internal.request("/api/settings/socks5")).status).toBe(409);
      expect(
        (
          await internal.request("/api/settings/socks5", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ enabled: false }),
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await internal.request("/api/settings/socks5/test", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ host: "127.0.0.1", port: 1080 }),
          })
        ).status,
      ).toBe(409);

      // Settings allowlist on PUT and DELETE
      const allowPut = await internal.request("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "history_retention_days", value: "30" }),
      });
      expect(allowPut.status).toBe(200);
      const allowDel = await internal.request("/api/settings/history_retention_days", {
        method: "DELETE",
      });
      expect(allowDel.status).toBe(200);

      for (const blockedKey of [
        "vscode_version",
        "copilot_chat_version",
        "opt_reorder_tool_results",
        "tool_call_debug",
        "st_web_search_enabled",
        "st_web_search_api_key",
      ]) {
        const p = await internal.request("/api/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: blockedKey, value: "true" }),
        });
        expect(p.status).toBe(409);
        const d = await internal.request(`/api/settings/${blockedKey}`, { method: "DELETE" });
        expect(d.status).toBe(409);
      }
    } finally {
      edgeService.stop();
    }
  });
});
