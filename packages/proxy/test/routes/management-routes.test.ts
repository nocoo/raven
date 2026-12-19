import { Database } from "bun:sqlite";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { createApiKey, listApiKeys, revokeApiKey, validateApiKey } from "../../src/db/keys";
import { state } from "../../src/lib/state";
import { getSentinelStatus } from "../../src/lib/token-sentinel";
import { dashboardAuth } from "../../src/middleware";
import { createManagementRoutes } from "../../src/routes/management";
import { dbFixture, NOW, proxyHarness } from "../helpers/proxy-harness";

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

describe("management routes: live, connection-info, copilot, sentinel, ip-lookup", () => {
  let h: ReturnType<typeof proxyHarness>;
  let saved: typeof state;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    h = proxyHarness();
    saved = { ...state };
    Object.assign(state, {
      copilotToken: "test-token",
      githubToken: "test-github-token",
      vsCodeVersion: "1.90.0",
      accountType: "individual",
      models: {
        object: "list",
        data: [
          {
            id: "gpt-4o",
            name: "GPT-4o",
            object: "model",
            vendor: "openai",
            version: "2024-08-06",
            preview: false,
            policy: null,
            model_picker_enabled: true,
            capabilities: {
              family: "gpt-4o",
              object: "model_capabilities",
              type: "chat",
              tokenizer: "o200k_base",
              limits: {
                max_context_window_tokens: 128000,
                max_output_tokens: 16384,
                max_prompt_tokens: null,
                max_inputs: null,
              },
              supports: { tool_calls: true, parallel_tool_calls: null, dimensions: null },
            },
          },
        ],
      },
    });
    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected network call"));
  });

  afterEach(() => {
    h.close();
    Object.assign(state, saved);
    vi.restoreAllMocks();
  });

  test("GET /live reports DB health, no-store header, and Error / non-Error failures", async () => {
    const app = new Hono();
    app.route("/", createManagementRoutes({ db: h.db }));
    const ok = await app.request("/live");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toBe("no-store");
    expect(await ok.json()).toMatchObject({
      status: "ok",
      component: "proxy",
      database: { connected: true },
    });

    for (const err of [new Error("connection lost"), "string error"]) {
      const badApp = new Hono();
      badApp.route(
        "/",
        createManagementRoutes({
          db: {
            query: () => ({
              get: () => {
                throw err;
              },
            }),
          } as unknown as Database,
        }),
      );
      const res = await badApp.request("/live");
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({
        status: "error",
        database: { connected: false, error: err instanceof Error ? err.message : err },
      });
    }
  });

  test("GET /connection-info lists cached raw IDs, endpoints, and configured base URL", async () => {
    h.copilot([
      { id: "shared", vendor: "copilot" },
      { id: "gpt-5.6-sol", vendor: "openai" },
    ]);
    expect(await (await h.request("/api/connection-info")).json()).toMatchObject({
      models: ["shared", "gpt-5.6-sol"],
      endpoints: { responses: "/v1/responses" },
    });

    for (const baseUrl of [null, "https://proxy.example.test"]) {
      const app = new Hono();
      app.route("/api", createManagementRoutes({ db: h.db, port: 9876, baseUrl }));
      expect(await (await app.request("/api/connection-info")).json()).toMatchObject({
        base_url: baseUrl ?? "http://localhost:9876",
        models: ["shared", "gpt-5.6-sol"],
      });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("GET /copilot/models, POST /copilot/models/refresh, & /copilot/user caching and errors", async () => {
    const app = new Hono();
    app.route("/", createManagementRoutes({ db: h.db }));
    expect(await (await app.request("/copilot/models?refresh=true")).json()).toEqual(state.models);
    state.models = null;
    expect(await (await app.request("/copilot/models")).json()).toEqual({
      object: "list",
      data: [],
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockResolvedValueOnce(Response.json({ data: [{ id: "refreshed-model" }] }));
    const refreshed = await app.request("/copilot/models/refresh", { method: "POST" });
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toEqual({
      object: "list",
      data: [{ id: "refreshed-model" }],
    });

    // Second refresh adding a new model attaches first_seen_at to newly discovered model only
    fetchSpy.mockResolvedValueOnce(
      Response.json({ data: [{ id: "refreshed-model" }, { id: "brand-new-model" }] }),
    );
    const secondRefresh = await app.request("/copilot/models/refresh", { method: "POST" });
    expect(secondRefresh.status).toBe(200);
    const secondBody = (await secondRefresh.json()) as {
      data: Array<{ id: string; first_seen_at?: number }>;
    };
    expect(secondBody.data.find((m) => m.id === "refreshed-model")?.first_seen_at).toBeUndefined();
    expect(typeof secondBody.data.find((m) => m.id === "brand-new-model")?.first_seen_at).toBe(
      "number",
    );
    const fetchedModels = (await (await app.request("/copilot/models")).json()) as {
      data: Array<{ id: string; first_seen_at?: number }>;
    };
    expect(
      fetchedModels.data.find((m) => m.id === "refreshed-model")?.first_seen_at,
    ).toBeUndefined();
    expect(typeof fetchedModels.data.find((m) => m.id === "brand-new-model")?.first_seen_at).toBe(
      "number",
    );

    fetchSpy.mockRejectedValueOnce(new Error("copilot unreachable"));
    const refreshErr = await app.request("/copilot/models/refresh", { method: "POST" });
    expect(refreshErr.status).toBe(503);
    expect((await refreshErr.json()).error.type).toBe("catalog_refresh_failed");

    fetchSpy.mockImplementation(() =>
      Promise.resolve(Response.json({ copilot_plan: "pro", chat_enabled: true })),
    );
    expect(await (await app.request("/copilot/user")).json()).toMatchObject({
      copilot_plan: "pro",
    });
    expect((await app.request("/copilot/user")).status).toBe(200);
    expect((await app.request("/copilot/user?refresh=true")).status).toBe(200);

    const errApp = new Hono();
    errApp.route("/", createManagementRoutes({ db: new Database(":memory:") }));
    fetchSpy.mockRejectedValueOnce(new Error("auth failed"));
    expect((await errApp.request("/copilot/user")).status).toBe(502);
    fetchSpy.mockRejectedValueOnce("string error");
    expect(await (await errApp.request("/copilot/user")).json()).toEqual({
      error: "Unknown error",
    });
  });

  test("GET /api/sentinel-status returns live snapshot with management auth and no side effects", async () => {
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.env = { remoteAddress: "::1" };
      await next();
    });
    app.use("/api/*", dashboardAuth({ internalKey: "fixture-internal" }));
    app.route("/api", createManagementRoutes({ db: h.db }));

    const key = createApiKey(h.db, "Monitor");
    revokeApiKey(h.db, key.id);
    for (const headers of [{}, { "x-api-key": "invalid" }, { "x-api-key": key.key }] as Record<
      string,
      string
    >[]) {
      expect((await app.request("/api/sentinel-status", { headers })).status).toBe(401);
    }

    const snapshot = getSentinelStatus();
    const timeout = vi.spyOn(globalThis, "setTimeout");
    const res = await app.request("/api/sentinel-status", {
      headers: { Authorization: "Bearer fixture-internal" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(snapshot);
    expect(timeout).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("GET /ip-lookup validates public IPs, caches for 24h, and handles IPv6/errors", async () => {
    const route = createManagementRoutes({ db: h.db, ipLookupApiKey: "fixture-echo" });
    fetchSpy.mockResolvedValueOnce(
      Response.json({
        ip: "1.1.1.1",
        location: { country: "Australia", countryCode: "AU", asn: 13335, asOrg: "Cloudflare" },
      }),
    );
    expect(await (await route.request("/ip-lookup?ip=1.1.1.1")).json()).toMatchObject({
      ip: "1.1.1.1",
      cached: false,
    });
    expect(await (await route.request("/ip-lookup?ip=::ffff:101:101")).json()).toMatchObject({
      cached: true,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    h.db.exec("UPDATE ip_locations SET fetched_at = 0");
    fetchSpy.mockResolvedValueOnce(Response.json({ ip: "8.8.8.8", location: {} }));
    expect((await route.request("/ip-lookup?ip=1.1.1.1")).status).toBe(502);
    for (const ip of ["", "bad", "127.0.0.1", "::1", "10.0.0.1"]) {
      expect((await route.request(`/ip-lookup?ip=${ip}`)).status).toBe(400);
    }
    expect(
      (
        await createManagementRoutes({ db: h.db, ipLookupApiKey: "" }).request(
          "/ip-lookup?ip=8.8.8.8",
        )
      ).status,
    ).toBe(503);

    fetchSpy.mockResolvedValueOnce(
      Response.json({ ip: "2606:4700:0:0:0:0:0:1111", location: null }),
    );
    expect((await route.request("/ip-lookup?ip=2606:4700::1111")).status).toBe(200);
    for (const bad of [
      new Response("bad"),
      Response.json({}),
      Response.json({ ip: "1.1.1.1", location: { asn: "bad" } }),
      new Response("", { status: 429 }),
    ]) {
      fetchSpy.mockResolvedValueOnce(bad);
      expect((await route.request("/ip-lookup?ip=1.1.1.1")).status).toBe(502);
    }
    fetchSpy.mockRejectedValueOnce(new Error("timeout"));
    expect((await route.request("/ip-lookup?ip=1.1.1.1")).status).toBe(502);
  });
});

describe("management routes: /keys CRUD", () => {
  let fixture: ReturnType<typeof dbFixture>;
  let db: Database;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    fixture = dbFixture();
    db = fixture.db;
  });
  afterEach(() => {
    fixture.close();
    vi.useRealTimers();
  });

  test("keys: create, list, revoke, delete, validation and storage errors", async () => {
    const app = createManagementRoutes({ db });
    expect(await (await app.request("/keys")).json()).toEqual([]);

    const created = await app.request("/keys", json("POST", { name: "Key" }));
    expect(created.status).toBe(201);
    const key = await created.json();
    expect(key).toMatchObject({
      name: "Key",
      key: expect.stringMatching(/^rk-[a-f0-9]{64}$/),
    });
    expect(key).not.toHaveProperty("key_hash");
    expect(key).not.toHaveProperty("rule_id");
    const list = await (await app.request("/keys")).json();
    expect(list[0]).not.toHaveProperty("key");
    expect(validateApiKey(db, key.key)?.id).toBe(key.id);

    for (const bad of [
      {},
      null,
      [],
      { name: "" },
      { name: "x".repeat(65) },
      { name: "Name", unknown: true },
    ]) {
      expect((await app.request("/keys", json("POST", bad))).status).toBe(400);
    }

    expect((await app.request(`/keys/${key.id}/revoke`, { method: "POST" })).status).toBe(200);
    expect(validateApiKey(db, key.key)).toBeNull();
    expect((await app.request(`/keys/${key.id}/revoke`, { method: "POST" })).status).toBe(404);
    expect((await app.request(`/keys/${key.id}`, { method: "DELETE" })).status).toBe(200);
    expect(listApiKeys(db)).toEqual([]);
    expect((await app.request(`/keys/${key.id}`, { method: "DELETE" })).status).toBe(404);

    expect((await app.request("/keys", { method: "POST", body: "{" })).status).toBe(400);
    db.close();
    expect((await app.request("/keys")).status).toBe(500);
  });
});
