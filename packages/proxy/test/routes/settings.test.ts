import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";

vi.mock("../../src/services/versions", () => ({
  getVSCodeVersion: () => Promise.resolve(undefined),
  detectLocalVSCodeVersion: () => Promise.resolve(null),
  detectLocalCopilotVersion: () => Promise.resolve(null),
}));

const { createSettingsRoute } = await import("../../src/routes/settings.ts");
const { initSettings, getSetting, setSetting } = await import("../../src/db/settings.ts");
const { state } = await import("../../src/lib/state.ts");

let db: Database;
const app = () => createSettingsRoute(db);
const put = (key: unknown, value?: unknown) =>
  app().request("/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...(key !== undefined ? { key } : {}),
      ...(value !== undefined ? { value } : {}),
    }),
  });
const del = (key: string) => app().request(`/settings/${key}`, { method: "DELETE" });

beforeEach(() => {
  db = new Database(":memory:");
  initSettings(db);
  Object.assign(state, {
    optSanitizeOrphanedToolResults: false,
    optReorderToolResults: false,
    optToolCallDebug: false,
    stWebSearchEnabled: false,
    stWebSearchApiKey: null,
    ipWhitelistEnabled: false,
    ipWhitelistRanges: [],
    trustedProxyRanges: [],
    corsEnabled: false,
    corsAllowedOrigins: [],
    vsCodeVersion: "1.117.0",
    vsCodeVersionSource: "fallback",
    copilotChatVersion: "0.45.1",
    copilotChatVersionSource: "fallback",
  });
});
afterEach(() => db.close());

describe("settings route", () => {
  test("GET /settings returns defaults and rejects invalid PUT/DELETE keys", async () => {
    const body = await (await app().request("/settings")).json();
    expect(body).toMatchObject({
      history_retention_days: 30,
      server_tools: { web_search: { enabled: false, has_api_key: false } },
      cors: { enabled: false, allowed_origins: [] },
    });
    expect(body).toHaveProperty("vscode_version");
    expect(body).toHaveProperty("copilot_chat_version");
    expect(body).toHaveProperty("optimizations");
    expect(body).toHaveProperty("debug");

    for (const res of [
      await put("unknown_key", "true"),
      await put(undefined, "true"),
      await put("st_web_search_enabled", undefined),
      await put("opt_filter_whitespace_chunks", "true"),
      await del("unknown_key"),
    ]) {
      expect(res.status).toBe(400);
    }
  });

  test("history_retention_days persists allowed values, resets to 30, and rejects invalid values", async () => {
    for (const days of [7, 14, 30, 60, 90]) {
      const saved = await put("history_retention_days", ` ${days} `);
      expect(saved.status).toBe(200);
      expect((await saved.json()).history_retention_days).toBe(days);
      expect(getSetting(db, "history_retention_days")).toBe(String(days));
      expect((await (await del("history_retention_days")).json()).history_retention_days).toBe(30);
    }
    setSetting(db, "history_retention_days", "60");
    for (const bad of ["0", "1", "8", "91", "365", "30.5", "NaN", "30days", "", 30, null]) {
      expect((await put("history_retention_days", bad)).status).toBe(400);
      expect(getSetting(db, "history_retention_days")).toBe("60");
    }
  });

  test("server tools, versions, and optimization toggles set, validate, mask secrets, and delete", async () => {
    expect((await put("st_web_search_enabled", "yes")).status).toBe(400);
    expect(
      (await (await put("st_web_search_enabled", "true")).json()).server_tools.web_search.enabled,
    ).toBe(true);
    expect(state.stWebSearchEnabled).toBe(true);
    expect(
      (await (await put("st_web_search_enabled", "false")).json()).server_tools.web_search.enabled,
    ).toBe(false);
    await put("st_web_search_api_key", "tvly-secret-key");
    const snap = await (await app().request("/settings")).json();
    expect(snap.server_tools.web_search.has_api_key).toBe(true);
    expect(JSON.stringify(snap)).not.toContain("tvly-secret-key");
    expect(
      (await (await del("st_web_search_api_key")).json()).server_tools.web_search.has_api_key,
    ).toBe(false);
    expect((await del("st_web_search_enabled")).status).toBe(200);

    // Versions
    for (const [k, valid, invalid] of [
      ["vscode_version", "1.105.0-insider", "invalid"],
      ["copilot_chat_version", "0.27.0", "v0.27"],
    ] as const) {
      expect((await put(k, invalid)).status).toBe(400);
      const saved = await (await put(k, valid)).json();
      expect(saved[k].override).toBe(valid);
      expect((await (await del(k)).json())[k].override).toBeNull();
    }

    // Optimizations & debug
    for (const [k, field] of [
      ["opt_sanitize_orphaned_tool_results", "optSanitizeOrphanedToolResults"],
      ["opt_reorder_tool_results", "optReorderToolResults"],
      ["tool_call_debug", "optToolCallDebug"],
    ] as const) {
      expect((await put(k, "yes")).status).toBe(400);
      expect((await put(k, "true")).status).toBe(200);
      expect(state[field]).toBe(true);
      expect((await del(k)).status).toBe(200);
      expect(state[field]).toBe(false);
    }
  });

  test("CORS settings toggle, validate, normalize, deduplicate, and delete", async () => {
    expect((await put("cors_enabled", "yes")).status).toBe(400);
    expect((await (await put("cors_enabled", "true")).json()).cors.enabled).toBe(true);
    expect((await (await put("cors_enabled", "false")).json()).cors.enabled).toBe(false);
    expect((await (await del("cors_enabled")).json()).cors.enabled).toBe(false);

    for (const bad of [
      "not json",
      JSON.stringify({ origin: "http://localhost:3000" }),
      JSON.stringify(["localhost:3000"]),
      JSON.stringify(["ftp://example.com", "ws://example.com"]),
    ]) {
      expect((await put("cors_allowed_origins", bad)).status).toBe(400);
    }

    const res = await put(
      "cors_allowed_origins",
      JSON.stringify([
        "HTTPS://Example.COM:443/",
        "https://example.com/path",
        "http://app.example.com:80",
        "http://localhost:3000",
      ]),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).cors.allowed_origins).toEqual([
      "https://example.com",
      "http://app.example.com",
      "http://localhost:3000",
    ]);
    expect((await (await del("cors_allowed_origins")).json()).cors.allowed_origins).toEqual([]);
  });
});
