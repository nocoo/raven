import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { COPILOT_RULE_ID, COPILOT_UPSTREAM_ID } from "../src/core/routing-types.ts";
import { replaceCatalog } from "../src/db/catalog.ts";
import { createApiKey } from "../src/db/keys.ts";
import { getProvider } from "../src/db/providers.ts";
import { initDatabase } from "../src/db/requests.ts";
import { state } from "../src/lib/state.ts";
import { NOW, routingFixture, ruleInput } from "./db/routing-fixture.ts";

describe("createApp", () => {
  let db: Database;
  let fixture: ReturnType<typeof routingFixture>;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let saved: typeof state;

  beforeEach(() => {
    saved = { ...state };
    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected upstream call"));
    fixture = routingFixture();
    db = fixture.db;
    initDatabase(db);
    Object.assign(state, {
      corsEnabled: false,
      corsAllowedOrigins: [],
      ipWhitelistEnabled: false,
      models: null,
    });
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    Object.assign(state, saved);
    fixture.close();
  });

  const makeApp = (opts: Partial<Parameters<typeof createApp>[0]> = {}) =>
    createApp({ db, apiKey: null, internalKey: null, port: null, baseUrl: null, ...opts });

  test("health is public; /v1/* and alias routes enforce strict API key auth (rejecting internal keys)", async () => {
    const noKeys = makeApp();
    expect((await noKeys.request("/health")).status).toBe(200);
    expect((await noKeys.request("/v1/models")).status).toBe(401);
    expect((await noKeys.request("/chat/completions", { method: "POST" })).status).toBe(401);
    expect((await noKeys.request("/embeddings", { method: "POST" })).status).toBe(401);

    const keyed = makeApp({ apiKey: "secret", internalKey: "internal" });
    expect((await keyed.request("/health")).status).toBe(200);
    expect((await keyed.request("/v1/models")).status).toBe(401);
    expect(
      (await keyed.request("/v1/models", { headers: { Authorization: "Bearer internal" } })).status,
    ).toBe(401);

    const ok = await keyed.request("/v1/models", { headers: { Authorization: "Bearer secret" } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      object: "list",
      first_id: "auto",
      last_id: "auto",
      has_more: false,
      data: [{ id: "auto", object: "model", owned_by: "raven" }],
    });

    // Bound DB key authenticates alias route before JSON parse error
    const dbKey = createApiKey(db, "test-key", COPILOT_RULE_ID);
    const badJson = await noKeys.request("/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${dbKey.key}` },
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toMatchObject({ error: { message: "Invalid JSON" } });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("mounts management stats, connection-info, stale catalog projection, and routing-rule/key lifecycle", async () => {
    const app = makeApp({ apiKey: "client", internalKey: "internal", port: 7024 });
    const h = { Authorization: "Bearer internal", "content-type": "application/json" };
    const local = { remoteAddress: "::1" };

    for (const p of [
      "/api/stats/summary",
      "/api/stats/breakdown?by=model",
      "/api/requests?limit=1",
    ]) {
      expect((await app.request(p, { headers: h }, local)).status).toBe(200);
    }

    const emptyConn = await (
      await app.request("/api/connection-info", { headers: h }, local)
    ).json();
    expect(emptyConn).toMatchObject({
      endpoints: { chat_completions: "/v1/chat/completions", messages: "/v1/messages" },
      models: ["auto"],
      model_list: [{ id: "auto", owned_by: "raven" }],
    });

    // Stale catalog projection matches across /v1/models and /api/connection-info without discovery
    const snap = [
      { id: "raw/fixture-model", vendor: "fixture-vendor", supported_endpoints: ["/responses"] },
    ];
    replaceCatalog(db, COPILOT_UPSTREAM_ID, snap, NOW - 7200000);
    expect(
      await (
        await app.request("/v1/models", { headers: { Authorization: "Bearer client" } })
      ).json(),
    ).toEqual({
      object: "list",
      first_id: "auto",
      last_id: "raw/fixture-model",
      has_more: false,
      data: [
        { id: "auto", object: "model", owned_by: "raven" },
        { ...snap[0], object: "model", owned_by: "fixture-vendor" },
      ],
    });
    expect(
      await (await app.request("/api/connection-info", { headers: h }, local)).json(),
    ).toMatchObject({
      models: ["auto", "raw/fixture-model"],
      model_list: [
        { id: "auto", owned_by: "raven" },
        { id: "raw/fixture-model", owned_by: "fixture-vendor" },
      ],
    });
    expect(getProvider(db, COPILOT_UPSTREAM_ID)?.models).toEqual(snap);

    // Rule create -> missing key binding 400 -> create bound key -> rebind -> use -> delete rule
    const rule = await (
      await app.request(
        "/api/routing-rules",
        { method: "POST", headers: h, body: JSON.stringify(ruleInput()) },
        local,
      )
    ).json();
    expect(rule.allow_conversion).toBe(false);
    expect(
      (
        await app.request(
          "/api/keys",
          { method: "POST", headers: h, body: JSON.stringify({ name: "Editor" }) },
          local,
        )
      ).status,
    ).toBe(400);
    const key = await (
      await app.request(
        "/api/keys",
        { method: "POST", headers: h, body: JSON.stringify({ name: "Editor", rule_id: rule.id }) },
        local,
      )
    ).json();
    expect(key.rule_id).toBe(rule.id);
    expect(
      await (
        await app.request(
          `/api/keys/${key.id}`,
          { method: "PATCH", headers: h, body: JSON.stringify({ rule_id: COPILOT_RULE_ID }) },
          local,
        )
      ).json(),
    ).toMatchObject({ id: key.id, rule_id: COPILOT_RULE_ID });
    expect((await app.request("/v1/models", { headers: { "x-api-key": key.key } })).status).toBe(
      200,
    );
    expect(
      (await app.request(`/api/routing-rules/${rule.id}`, { method: "DELETE", headers: h }, local))
        .status,
    ).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("CORS middleware honors disabled, empty-list, allowed, blocked, and preflight origins", async () => {
    // Disabled -> echoes origin
    const r1 = await makeApp().request("/health", { headers: { Origin: "http://evil.com" } });
    expect(r1.headers.get("access-control-allow-origin")).toBe("http://evil.com");

    // Enabled + empty list -> echoes origin
    state.corsEnabled = true;
    const r2 = await makeApp().request("/health", { headers: { Origin: "http://anything.com" } });
    expect(r2.headers.get("access-control-allow-origin")).toBe("http://anything.com");

    // Enabled + whitelist -> allows listed, blocks unlisted, supports OPTIONS preflight
    state.corsAllowedOrigins = ["http://localhost:3000", "https://app.example.com"];
    const app = makeApp();
    expect(
      (await app.request("/health", { headers: { Origin: "http://localhost:3000" } })).headers.get(
        "access-control-allow-origin",
      ),
    ).toBe("http://localhost:3000");
    expect(
      (await app.request("/health", { headers: { Origin: "http://evil.com" } })).headers.get(
        "access-control-allow-origin",
      ),
    ).not.toBe("http://evil.com");
    const pre = await app.request("/health", {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:3000", "Access-Control-Request-Method": "GET" },
    });
    expect(pre.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
  });
});
