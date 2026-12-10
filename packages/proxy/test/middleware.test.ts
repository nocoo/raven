import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { COPILOT_RULE_ID, COPILOT_UPSTREAM_ID } from "../src/core/routing-types.ts";
import { getCatalog, replaceCatalog } from "../src/db/catalog.ts";
import { createApiKey, revokeApiKey, updateApiKeyRule } from "../src/db/keys.ts";
import { createRoutingRule } from "../src/db/routing-rules.ts";
import { apiKeyAuth } from "../src/middleware.ts";
import { NOW, routingFixture, ruleInput } from "./db/routing-fixture.ts";

function createAiApp(db: Database, envApiKey: string | null = null) {
  const app = new Hono();
  app.use("/v1/*", apiKeyAuth({ db, envApiKey }));
  app.get("/v1/models", (c) =>
    c.json({
      keyName: c.get("keyName"),
      keyId: c.get("keyId"),
      ruleId: c.get("ruleId"),
      usesRoutingDb: c.get("routingDb") === db,
    }),
  );
  app.post("/v1/chat/completions", (c) => c.json({ ok: true }));
  return app;
}

let db: Database;
let fixture: ReturnType<typeof routingFixture>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fixture = routingFixture();
  db = fixture.db;
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Auth must not call upstreams"));
});

afterEach(() => {
  fixture.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("apiKeyAuth middleware", () => {
  test("enforces strict auth for env keys, DB keys, x-api-key, Bearer precedence, revocations, and timing-safe checks", async () => {
    // No keys configured -> 401
    const bare = createAiApp(db);
    expect((await bare.request("/v1/models")).status).toBe(401);
    expect((await bare.request("/v1/chat/completions", { method: "POST" })).status).toBe(401);
    expect(
      (await bare.request("/v1/models", { headers: { "x-api-key": "anything" } })).status,
    ).toBe(401);

    // Env key path (Bearer & x-api-key, malformed/wrong/different-length/same-length/internal rejected)
    const envApp = createAiApp(db, "sk-raven-secret");
    const noHdr = await envApp.request("/v1/models");
    expect(noHdr.status).toBe(401);
    expect((await noHdr.json()).error.type).toBe("authentication_error");

    for (const headers of [
      { Authorization: "Bearer wrong-key" },
      { Authorization: "sk-raven-secret" },
      { Authorization: "Bearer short" },
      { Authorization: "Bearer sk-raven-secre!" },
      { Authorization: "Bearer internal-secret" },
      { Authorization: `Bearer rk-${"0".repeat(64)}` },
      { "x-api-key": "wrong-key" },
      { "x-api-key": "internal-secret" },
      { Authorization: "Bearer wrong-key", "x-api-key": "sk-raven-secret" },
    ] as Array<Record<string, string>>) {
      expect((await envApp.request("/v1/models", { headers })).status).toBe(401);
    }

    for (const headers of [
      { Authorization: "Bearer sk-raven-secret" },
      { "x-api-key": "sk-raven-secret" },
      { Authorization: "Bearer sk-raven-secret", "x-api-key": "wrong-key" },
    ] as Array<Record<string, string>>) {
      const ok = await envApp.request("/v1/models", { headers });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({
        keyName: "env:default",
        keyId: "env:default",
        ruleId: COPILOT_RULE_ID,
        usesRoutingDb: true,
      });
    }

    // DB key path (Bearer & x-api-key, independent of env key, revoked rejected)
    const rule = createRoutingRule(db, ruleInput());
    const dbKey = createApiKey(db, "db-key", rule.id);
    for (const headers of [
      { Authorization: `Bearer ${dbKey.key}` },
      { "x-api-key": dbKey.key },
    ] as Array<Record<string, string>>) {
      const ok = await envApp.request("/v1/models", { headers });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({
        keyName: "db-key",
        keyId: dbKey.id,
        ruleId: rule.id,
        usesRoutingDb: true,
      });
    }
    revokeApiKey(db, dbKey.id);
    expect(
      (await envApp.request("/v1/models", { headers: { Authorization: `Bearer ${dbKey.key}` } }))
        .status,
    ).toBe(401);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test("snapshots key binding for in-flight requests and never refreshes catalog during auth", async () => {
    const key = createApiKey(db, "shared", COPILOT_RULE_ID);
    const other = createApiKey(db, "same", COPILOT_RULE_ID);
    const replacement = createRoutingRule(db, ruleInput());
    const admitted = Promise.withResolvers<void>();
    const completion = Promise.withResolvers<void>();

    const pendingApp = new Hono();
    pendingApp.use("*", apiKeyAuth({ db, envApiKey: null }));
    pendingApp.get("/pending", async (c) => {
      admitted.resolve();
      await completion.promise;
      return c.json({ ruleId: c.get("ruleId"), usesRoutingDb: c.get("routingDb") === db });
    });

    const pending = pendingApp.request("/pending", { headers: { "x-api-key": key.key } });
    await admitted.promise;
    updateApiKeyRule(db, key.id, replacement.id);
    vi.setSystemTime(NOW + 60000);

    const app = createAiApp(db);
    const later = await app.request("/v1/models", { headers: { "x-api-key": key.key } });
    const unchanged = await app.request("/v1/models", { headers: { "x-api-key": other.key } });
    completion.resolve();
    expect(await (await pending).json()).toEqual({ ruleId: COPILOT_RULE_ID, usesRoutingDb: true });
    expect(await later.json()).toMatchObject({
      keyId: key.id,
      ruleId: replacement.id,
      usesRoutingDb: true,
    });
    expect(await unchanged.json()).toMatchObject({ keyId: other.id, ruleId: COPILOT_RULE_ID });

    for (const models of [[], [{ id: "stale-model", supported_endpoints: ["/responses"] }]]) {
      replaceCatalog(db, COPILOT_UPSTREAM_ID, models, NOW - 7200000);
      expect((await app.request("/v1/models", { headers: { "x-api-key": key.key } })).status).toBe(
        200,
      );
      expect(getCatalog(db, COPILOT_UPSTREAM_ID)).toEqual(models);
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
