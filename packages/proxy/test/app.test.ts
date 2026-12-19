import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { createApp } from "../src/app.ts";
import { getCopilotCatalog, replaceCopilotCatalog } from "../src/db/copilot-catalog.ts";
import { createApiKey } from "../src/db/keys.ts";
import { initDatabase } from "../src/db/requests.ts";
import { state } from "../src/lib/state.ts";
import { dbFixture, NOW } from "./helpers/proxy-harness.ts";

describe("createApp", () => {
  let db: Database;
  let fixture: ReturnType<typeof dbFixture>;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let saved: typeof state;

  beforeEach(() => {
    saved = { ...state };
    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected upstream call"));
    fixture = dbFixture();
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
      has_more: false,
      data: [],
    });

    const dbKey = createApiKey(db, "test-key");
    const badJson = await noKeys.request("/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${dbKey.key}` },
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toMatchObject({ error: { message: "Invalid JSON" } });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("mounts management stats, connection-info, stale catalog projection, and key lifecycle", async () => {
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
      models: [],
      model_list: [],
    });

    const snap = [
      { id: "raw/fixture-model", vendor: "fixture-vendor", supported_endpoints: ["/responses"] },
    ];
    replaceCopilotCatalog(db, snap, NOW - 7200000);
    expect(
      await (
        await app.request("/v1/models", { headers: { Authorization: "Bearer client" } })
      ).json(),
    ).toEqual({
      object: "list",
      first_id: "raw/fixture-model",
      last_id: "raw/fixture-model",
      has_more: false,
      data: [{ ...snap[0], object: "model", owned_by: "fixture-vendor" }],
    });
    expect(
      await (await app.request("/api/connection-info", { headers: h }, local)).json(),
    ).toMatchObject({
      models: ["raw/fixture-model"],
      model_list: [{ id: "raw/fixture-model", owned_by: "fixture-vendor" }],
    });
    expect(getCopilotCatalog(db).models).toEqual(snap);

    const key = await (
      await app.request(
        "/api/keys",
        { method: "POST", headers: h, body: JSON.stringify({ name: "Editor" }) },
        local,
      )
    ).json();
    expect(key.name).toBe("Editor");
    expect((await app.request("/v1/models", { headers: { "x-api-key": key.key } })).status).toBe(
      200,
    );
    expect(
      (await app.request(`/api/keys/${key.id}`, { method: "DELETE", headers: h }, local)).status,
    ).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("CORS middleware honors disabled, empty-list, allowed, blocked, and preflight origins", async () => {
    const r1 = await makeApp().request("/health", { headers: { Origin: "http://evil.com" } });
    expect(r1.headers.get("access-control-allow-origin")).toBe("http://evil.com");

    state.corsEnabled = true;
    const r2 = await makeApp().request("/health", { headers: { Origin: "http://anything.com" } });
    expect(r2.headers.get("access-control-allow-origin")).toBe("http://anything.com");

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
