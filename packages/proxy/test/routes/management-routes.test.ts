import { Database } from "bun:sqlite";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { COPILOT_RULE_ID } from "../../src/core/routing-types";
import { replaceCatalog } from "../../src/db/catalog";
import { createApiKey, listApiKeys, revokeApiKey, validateApiKey } from "../../src/db/keys";
import { createRoutingRule, getRoutingRule } from "../../src/db/routing-rules";
import { state } from "../../src/lib/state";
import { getSentinelStatus } from "../../src/lib/token-sentinel";
import { dashboardAuth } from "../../src/middleware";
import { createManagementRoutes } from "../../src/routes/management";
import { NOW, routingFixture, ruleInput } from "../db/routing-fixture";
import { routingHarness } from "../helpers/routing";

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

describe("management routes: live, connection-info, copilot, sentinel, ip-lookup", () => {
  let h: ReturnType<typeof routingHarness>;
  let saved: typeof state;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    h = routingHarness();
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
    h.copilot([{ id: "shared", vendor: "copilot" }]);
    const upstream = h.upstream({ manual_models: ["manual", "shared"], is_enabled: false });
    replaceCatalog(h.db, upstream.id, [{ id: "fetched" }]);
    expect(await (await h.request("/api/connection-info")).json()).toMatchObject({
      models: ["auto", "shared", "fetched", "manual"],
      endpoints: { responses: "/v1/responses" },
    });

    for (const baseUrl of [null, "https://proxy.example.test"]) {
      const app = new Hono();
      app.route("/api", createManagementRoutes({ db: h.db, port: 9876, baseUrl }));
      expect(await (await app.request("/api/connection-info")).json()).toMatchObject({
        base_url: baseUrl ?? "http://localhost:9876",
        models: ["auto", "shared", "fetched", "manual"],
      });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("GET /copilot/models & /copilot/user caching, refresh, and error mapping", async () => {
    const app = new Hono();
    app.route("/", createManagementRoutes({ db: new Database(":memory:") }));
    expect(await (await app.request("/copilot/models?refresh=true")).json()).toEqual(state.models);
    state.models = null;
    expect(await (await app.request("/copilot/models")).json()).toEqual({
      object: "list",
      data: [],
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockImplementation(() =>
      Promise.resolve(Response.json({ copilot_plan: "pro", chat_enabled: true })),
    );
    expect(await (await app.request("/copilot/user")).json()).toMatchObject({
      copilot_plan: "pro",
    });
    expect((await app.request("/copilot/user")).status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((await app.request("/copilot/user?refresh=true")).status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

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

    const key = createApiKey(h.db, "Monitor", COPILOT_RULE_ID);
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

describe("management routes: /keys and /routing-rules CRUD", () => {
  let fixture: ReturnType<typeof routingFixture>;
  let db: Database;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    fixture = routingFixture();
    db = fixture.db;
  });
  afterEach(() => {
    fixture.close();
    vi.useRealTimers();
  });

  test("keys: create, list, patch binding, revoke, delete, validation and storage errors", async () => {
    const app = createManagementRoutes({ db });
    expect(await (await app.request("/keys")).json()).toEqual([]);

    const created = await app.request(
      "/keys",
      json("POST", { name: "Key", rule_id: COPILOT_RULE_ID }),
    );
    expect(created.status).toBe(201);
    const key = await created.json();
    expect(key).toMatchObject({
      name: "Key",
      rule_id: COPILOT_RULE_ID,
      key: expect.stringMatching(/^rk-[a-f0-9]{64}$/),
    });
    expect(key).not.toHaveProperty("key_hash");
    const list = await (await app.request("/keys")).json();
    expect(list[0]).not.toHaveProperty("key");
    expect(validateApiKey(db, key.key)?.id).toBe(key.id);

    const rule = createRoutingRule(db, ruleInput());
    const patched = await app.request(`/keys/${key.id}`, json("PATCH", { rule_id: rule.id }));
    expect(patched.status).toBe(200);
    expect(validateApiKey(db, key.key)?.rule_id).toBe(rule.id);
    expect((await app.request("/keys/missing", json("PATCH", { rule_id: rule.id }))).status).toBe(
      404,
    );

    for (const bad of [
      {},
      null,
      [],
      { name: "" },
      { name: "x".repeat(65), rule_id: COPILOT_RULE_ID },
      { name: "Name" },
      { name: "Name", rule_id: "missing" },
      { name: "Name", rule_id: COPILOT_RULE_ID, unknown: true },
    ]) {
      expect((await app.request("/keys", json("POST", bad))).status).toBe(400);
    }
    for (const badPatch of [
      {},
      { rule_id: null },
      { rule_id: "missing" },
      { rule_id: COPILOT_RULE_ID, name: "x" },
    ]) {
      expect((await app.request(`/keys/${key.id}`, json("PATCH", badPatch))).status).toBe(400);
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

  test("routing-rules: CRUD, builtin/reference conflicts, timetable overlap, validation and errors", async () => {
    const app = createManagementRoutes({ db });
    const initial = await (await app.request("/routing-rules")).json();
    expect(initial[0]).toMatchObject({
      id: COPILOT_RULE_ID,
      is_builtin: true,
      allow_conversion: true,
    });

    const created = await (await app.request("/routing-rules", json("POST", ruleInput()))).json();
    expect(created).toMatchObject({
      name: "Fixture rule",
      allow_conversion: false,
      is_builtin: false,
    });
    expect(await (await app.request(`/routing-rules/${created.id}`)).json()).toEqual(created);
    const updated = await app.request(
      `/routing-rules/${created.id}`,
      json("PUT", ruleInput({ allow_conversion: true, name: "Edited" })),
    );
    expect(updated.status).toBe(200);

    // Reference & builtin protection
    const key = createApiKey(db, "Bound", created.id);
    const conflict = await app.request(`/routing-rules/${created.id}`, { method: "DELETE" });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.references).toEqual([
      { kind: "key", id: key.id, name: "Bound" },
    ]);
    const builtinConflict = await app.request(`/routing-rules/${COPILOT_RULE_ID}`, {
      method: "DELETE",
    });
    expect(builtinConflict.status).toBe(409);
    expect((await app.request(`/keys/${key.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await app.request(`/routing-rules/${created.id}`, { method: "DELETE" })).status).toBe(
      200,
    );
    expect(getRoutingRule(db, created.id)).toBeNull();

    // 404s & validation
    for (const req of [undefined, json("PUT", ruleInput()), { method: "DELETE" }]) {
      expect((await app.request("/routing-rules/missing", req)).status).toBe(404);
    }
    for (const bad of [
      null,
      [],
      {},
      { ...ruleInput(), default_chain: [] },
      { ...ruleInput(), default_chain: [{ upstream_id: "missing", model: "x" }] },
      { ...ruleInput(), default_chain: [{ upstream_id: "builtin:copilot", model: "auto" }] },
      { ...ruleInput(), allow_conversion: "true" },
    ]) {
      expect((await app.request("/routing-rules", json("POST", bad))).status).toBe(400);
    }

    // Weekly overnight fragments + overlap rejection
    const targets = ruleInput().default_chain;
    const weekly = ruleInput({
      mode: "weekly",
      periods: [
        { id: "overnight", start_minute: 10020, end_minute: 10080, targets },
        { id: "overnight", start_minute: 0, end_minute: 60, targets },
      ],
    });
    const wRule = await (await app.request("/routing-rules", json("POST", weekly))).json();
    expect(wRule.periods.map((p: { id: string }) => p.id)).toEqual(["overnight", "overnight"]);
    expect(
      (
        await app.request(
          `/routing-rules/${wRule.id}`,
          json("PUT", {
            ...weekly,
            periods: [
              ...weekly.periods,
              { id: "overlap", start_minute: 30, end_minute: 90, targets },
            ],
          }),
        )
      ).status,
    ).toBe(400);
    expect(getRoutingRule(db, wRule.id)).toEqual(wRule);

    expect((await app.request("/routing-rules", { method: "POST", body: "{" })).status).toBe(400);
    db.close();
    expect((await app.request("/routing-rules")).status).toBe(500);
  });
});
