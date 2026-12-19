import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { initSettings, setSetting } from "../../src/db/settings";
import { parseRules } from "../../src/lib/ip-access";
import {
  cacheCorsSettings,
  cacheIPWhitelist,
  cacheOptimizations,
  cacheServerTools,
  cacheSocks5Settings,
  cacheVersions,
  state,
} from "../../src/lib/state";
import * as localVersions from "../../src/services/versions";

let saved: typeof state;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let db: Database;

beforeEach(() => {
  saved = { ...state };
  state.copilotToken = "test-token";
  state.vsCodeVersion = "1.90.0";
  state.accountType = "individual";
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
  vi.spyOn(localVersions, "detectLocalVSCodeVersion").mockResolvedValue(null);
  vi.spyOn(localVersions, "detectLocalCopilotVersion").mockResolvedValue(null);
  db = new Database(":memory:");
  initSettings(db);
});

afterEach(() => {
  Object.assign(state, saved);
  vi.restoreAllMocks();
  db.close();
});

describe("state cache loaders", () => {
  test("cacheVersions resolves override -> local -> AUR -> fallback", async () => {
    // AUR + fallback
    fetchSpy.mockResolvedValueOnce(
      new Response("pkgname=vscode\npkgver=1.99.0\n", { status: 200 }),
    );
    await cacheVersions(db);
    expect([
      state.vsCodeVersion,
      state.vsCodeVersionSource,
      state.copilotChatVersion,
      state.copilotChatVersionSource,
    ]).toEqual(["1.99.0", "aur", "0.45.1", "fallback"]);

    // Fetch error -> fallback
    fetchSpy.mockRejectedValueOnce(new Error("network"));
    await cacheVersions(db);
    expect([state.vsCodeVersion, state.vsCodeVersionSource]).toEqual(["1.117.0", "fallback"]);

    // Local detection skips fetch
    fetchSpy.mockClear();
    vi.mocked(localVersions.detectLocalVSCodeVersion).mockResolvedValueOnce("1.99.3");
    vi.mocked(localVersions.detectLocalCopilotVersion).mockResolvedValueOnce("0.47.2");
    await cacheVersions(db);
    expect([
      state.vsCodeVersion,
      state.vsCodeVersionSource,
      state.copilotChatVersion,
      state.copilotChatVersionSource,
    ]).toEqual(["1.99.3", "local", "0.47.2", "local"]);
    expect(fetchSpy).not.toHaveBeenCalled();

    // DB override skips both local detection and fetch
    setSetting(db, "vscode_version", "1.200.0");
    setSetting(db, "copilot_chat_version", "9.99.9");
    await cacheVersions(db);
    expect([
      state.vsCodeVersion,
      state.vsCodeVersionSource,
      state.copilotChatVersion,
      state.copilotChatVersionSource,
    ]).toEqual(["1.200.0", "override", "9.99.9", "override"]);
  });

  test("cacheServerTools & cacheOptimizations load defaults and boolean/string overrides", () => {
    cacheServerTools(db);
    cacheOptimizations(db);
    expect(state).toMatchObject({
      stWebSearchEnabled: false,
      stWebSearchApiKey: null,
      optSanitizeOrphanedToolResults: false,
      optReorderToolResults: false,
      optToolCallDebug: false,
    });

    setSetting(db, "st_web_search_enabled", "true");
    setSetting(db, "st_web_search_api_key", "tvly-secret-key");
    setSetting(db, "opt_sanitize_orphaned_tool_results", "true");
    setSetting(db, "opt_reorder_tool_results", "true");
    setSetting(db, "tool_call_debug", "true");
    cacheServerTools(db);
    cacheOptimizations(db);
    expect(state).toMatchObject({
      stWebSearchEnabled: true,
      stWebSearchApiKey: "tvly-secret-key",
      optSanitizeOrphanedToolResults: true,
      optReorderToolResults: true,
      optToolCallDebug: true,
    });

    setSetting(db, "opt_sanitize_orphaned_tool_results", "false");
    setSetting(db, "opt_reorder_tool_results", "1");
    cacheOptimizations(db);
    expect([state.optSanitizeOrphanedToolResults, state.optReorderToolResults]).toEqual([
      false,
      false,
    ]);
  });

  test("cacheIPWhitelist, cacheCorsSettings, and cacheSocks5Settings handle defaults, valid, and corrupt DB rows", () => {
    state.ipWhitelistRanges = parseRules(["::1"]);
    cacheIPWhitelist(db);
    cacheCorsSettings(db);
    cacheSocks5Settings(db);
    expect(state).toMatchObject({
      ipWhitelistEnabled: false,
      trustedProxyRanges: [],
      ipWhitelistRanges: [],
      corsEnabled: false,
      corsAllowedOrigins: [],
      socks5Enabled: false,
      socks5Host: null,
      socks5Port: null,
      socks5CopilotPolicy: "default",
    });

    // IP whitelist valid & partial corruption fails closed to []
    setSetting(db, "ip_whitelist_enabled", "true");
    setSetting(db, "ip_trusted_proxies", '["::1"]');
    setSetting(db, "ip_whitelist_ranges", JSON.stringify(["192.168.1.1", "10.0.0.0/8"]));
    cacheIPWhitelist(db);
    expect(state.ipWhitelistEnabled).toBe(true);
    expect(state.trustedProxyRanges.map((r) => r.original)).toEqual(["::1"]);
    expect(state.ipWhitelistRanges.map((r) => r.original)).toEqual(["192.168.1.1", "10.0.0.0/8"]);

    setSetting(db, "ip_whitelist_ranges", JSON.stringify(["192.168.1.1", "invalid-ip"]));
    cacheIPWhitelist(db);
    expect(state.ipWhitelistRanges).toEqual([]);

    // CORS valid, non-array, and invalid JSON
    setSetting(db, "cors_enabled", "true");
    setSetting(db, "cors_allowed_origins", JSON.stringify(["https://example.com"]));
    cacheCorsSettings(db);
    expect([state.corsEnabled, state.corsAllowedOrigins]).toEqual([true, ["https://example.com"]]);
    for (const bad of [JSON.stringify({ not: "array" }), "not-json{{{"]) {
      setSetting(db, "cors_allowed_origins", bad);
      cacheCorsSettings(db);
      expect(state.corsAllowedOrigins).toEqual([]);
    }

    // SOCKS5 valid and unknown policy fallback
    for (const [k, v] of [
      ["socks5_enabled", "true"],
      ["socks5_host", "127.0.0.1"],
      ["socks5_port", "1080"],
      ["socks5_username", "u"],
      ["socks5_password", "p"],
      ["socks5_copilot", "on"],
    ] as const) {
      setSetting(db, k, v);
    }
    cacheSocks5Settings(db);
    expect(state).toMatchObject({
      socks5Enabled: true,
      socks5Host: "127.0.0.1",
      socks5Port: 1080,
      socks5Username: "u",
      socks5Password: "p",
      socks5CopilotPolicy: "on",
    });
    setSetting(db, "socks5_copilot", "weird");
    cacheSocks5Settings(db);
    expect(state.socks5CopilotPolicy).toBe("default");
  });
});
