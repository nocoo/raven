import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { getCopilotCatalog, replaceCopilotCatalog } from "../src/db/copilot-catalog.ts";
import { createApiKey, revokeApiKey } from "../src/db/keys.ts";
import { apiKeyAuth } from "../src/middleware.ts";
import { dbFixture, NOW } from "./helpers/proxy-harness.ts";

function createAiApp(db: Database, envApiKey: string | null = null) {
  const app = new Hono();
  app.use("/v1/*", apiKeyAuth({ db, envApiKey }));
  app.get("/v1/models", (c) =>
    c.json({
      keyName: c.get("keyName"),
      keyId: c.get("keyId"),
      usesDb: c.get("db") === db,
    }),
  );
  app.post("/v1/chat/completions", (c) => c.json({ ok: true }));
  return app;
}

let db: Database;
let fixture: ReturnType<typeof dbFixture>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fixture = dbFixture();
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
    const bare = createAiApp(db);
    expect((await bare.request("/v1/models")).status).toBe(401);
    expect((await bare.request("/v1/chat/completions", { method: "POST" })).status).toBe(401);
    expect(
      (await bare.request("/v1/models", { headers: { "x-api-key": "anything" } })).status,
    ).toBe(401);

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
        usesDb: true,
      });
    }

    const dbKey = createApiKey(db, "db-key");
    for (const headers of [
      { Authorization: `Bearer ${dbKey.key}` },
      { "x-api-key": dbKey.key },
    ] as Array<Record<string, string>>) {
      const ok = await envApp.request("/v1/models", { headers });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({
        keyName: "db-key",
        keyId: dbKey.id,
        usesDb: true,
      });
    }
    revokeApiKey(db, dbKey.id);
    expect(
      (await envApp.request("/v1/models", { headers: { Authorization: `Bearer ${dbKey.key}` } }))
        .status,
    ).toBe(401);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test("never refreshes Copilot catalog during authentication", async () => {
    const key = createApiKey(db, "shared");
    const app = createAiApp(db);

    for (const models of [[], [{ id: "stale-model", supported_endpoints: ["/responses"] }]]) {
      replaceCopilotCatalog(db, models, NOW - 7200000);
      expect((await app.request("/v1/models", { headers: { "x-api-key": key.key } })).status).toBe(
        200,
      );
      expect(getCopilotCatalog(db).models).toEqual(models);
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
