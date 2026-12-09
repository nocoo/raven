import type { Database } from "bun:sqlite";
import { getSetting } from "../db/settings";
import type { ModelsResponse } from "../services/github";
import {
  detectLocalCopilotVersion,
  detectLocalVSCodeVersion,
  getVSCodeVersion,
} from "../services/versions";
import { logger } from "../util/logger";
import { COPILOT_CHAT_VERSION_FALLBACK, VSCODE_VERSION_FALLBACK } from "./api-config";
import { parseRules, type IPRule } from "./ip-access";

export const state = {
  githubToken: null as string | null,
  copilotToken: null as string | null,
  copilotApiBaseUrl: null as string | null,
  accountType: "individual" as string,
  models: null as ModelsResponse | null,
  vsCodeVersion: null as string | null,
  copilotChatVersion: null as string | null,
  vsCodeVersionSource: null as "override" | "local" | "aur" | "fallback" | null,
  copilotChatVersionSource: null as "override" | "local" | "fallback" | null,
  rateLimitWait: false,
  rateLimitSeconds: null as number | null,
  lastRequestTimestamp: null as number | null,
  optSanitizeOrphanedToolResults: false,
  optReorderToolResults: false,
  optToolCallDebug: false,
  stWebSearchEnabled: false,
  stWebSearchApiKey: null as string | null,
  ipWhitelistEnabled: false,
  ipWhitelistRanges: [] as IPRule[],
  trustedProxyRanges: [] as IPRule[],
  corsEnabled: false,
  corsAllowedOrigins: [] as string[],
  socks5Enabled: false,
  socks5Host: null as string | null,
  socks5Port: null as number | null,
  socks5Username: null as string | null,
  socks5Password: null as string | null,
  socks5CopilotPolicy: "default" as "default" | "on" | "off",
  socks5BridgePort: null as number | null,
};

export type State = typeof state;

export async function cacheVersions(db: Database): Promise<void> {
  const vsOverride = getSetting(db, "vscode_version");
  if (vsOverride) {
    state.vsCodeVersion = vsOverride;
    state.vsCodeVersionSource = "override";
  } else {
    const local = await detectLocalVSCodeVersion();
    if (local) {
      state.vsCodeVersion = local;
      state.vsCodeVersionSource = "local";
    } else {
      const aur = await getVSCodeVersion();
      if (aur !== undefined) {
        state.vsCodeVersion = aur;
        state.vsCodeVersionSource = aur !== VSCODE_VERSION_FALLBACK ? "aur" : "fallback";
      }
    }
  }
  logger.info(`Using VSCode version: ${state.vsCodeVersion} (${state.vsCodeVersionSource})`);

  const copilotOverride = getSetting(db, "copilot_chat_version");
  if (copilotOverride) {
    state.copilotChatVersion = copilotOverride;
    state.copilotChatVersionSource = "override";
  } else {
    const local = await detectLocalCopilotVersion();
    state.copilotChatVersion = local ?? COPILOT_CHAT_VERSION_FALLBACK;
    state.copilotChatVersionSource = local ? "local" : "fallback";
  }
  logger.info(
    `Using Copilot Chat version: ${state.copilotChatVersion} (${state.copilotChatVersionSource})`,
  );
}

export function cacheOptimizations(db: Database): void {
  state.optSanitizeOrphanedToolResults =
    getSetting(db, "opt_sanitize_orphaned_tool_results") === "true";
  state.optReorderToolResults = getSetting(db, "opt_reorder_tool_results") === "true";
  state.optToolCallDebug = getSetting(db, "tool_call_debug") === "true";
}

export function cacheServerTools(db: Database): void {
  state.stWebSearchEnabled = getSetting(db, "st_web_search_enabled") === "true";
  state.stWebSearchApiKey = getSetting(db, "st_web_search_api_key") ?? null;
}

export function cacheIPWhitelist(db: Database): void {
  state.ipWhitelistEnabled = getSetting(db, "ip_whitelist_enabled") === "true";
  try {
    state.ipWhitelistRanges = parseRules(JSON.parse(getSetting(db, "ip_whitelist_ranges") ?? "[]"));
    state.trustedProxyRanges = parseRules(JSON.parse(getSetting(db, "ip_trusted_proxies") ?? "[]"));
  } catch {
    state.ipWhitelistRanges = [];
    state.trustedProxyRanges = [];
    logger.warn("Invalid IP policy; enabled whitelists deny all requests");
  }
}

export function cacheCorsSettings(db: Database): void {
  state.corsEnabled = getSetting(db, "cors_enabled") === "true";
  const raw = getSetting(db, "cors_allowed_origins");
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    state.corsAllowedOrigins = Array.isArray(parsed) ? parsed : [];
  } catch {
    state.corsAllowedOrigins = [];
  }
}

export function cacheSocks5Settings(db: Database): void {
  state.socks5Enabled = getSetting(db, "socks5_enabled") === "true";
  state.socks5Host = getSetting(db, "socks5_host") ?? null;
  const port = getSetting(db, "socks5_port");
  state.socks5Port = port ? Number.parseInt(port, 10) : null;
  state.socks5Username = getSetting(db, "socks5_username") ?? null;
  state.socks5Password = getSetting(db, "socks5_password") ?? null;
  const policy = getSetting(db, "socks5_copilot");
  state.socks5CopilotPolicy = policy === "on" || policy === "off" ? policy : "default";
}
