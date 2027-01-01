import type { Database } from "bun:sqlite";
import { Hono, type Context } from "hono";
import { parseRetentionDays, RETENTION_SETTING } from "../core/history-retention";
import { deleteSetting, getRetentionDays, getSetting, setSetting } from "../db/settings";
import {
  cacheCorsSettings,
  cacheOptimizations,
  cacheServerTools,
  cacheVersions,
  state,
} from "../lib/state";
import type { RuntimeMode } from "../lib/version";

const EDGE_ALLOWED_SETTING_KEYS = new Set<string>([
  RETENTION_SETTING,
  "cors_enabled",
  "cors_allowed_origins",
]);

const SEMVER_RE = /^\d+\.\d+\.\d+(-[\w.]+)?$/;

const validationError = (c: Context, message: string) =>
  c.json({ error: { type: "validation_error", message } }, 400);

type SettingSpec = {
  validate?: (val: string) => string | { error: string };
  refresh?: (db: Database) => Promise<void> | void;
};

const boolSpec = (refresh: (db: Database) => void): SettingSpec => ({
  validate: (v) =>
    v === "true" || v === "false"
      ? v
      : { error: `invalid boolean value: "${v}". Expected "true" or "false"` },
  refresh,
});

const versionSpec: SettingSpec = {
  validate: (v) =>
    SEMVER_RE.test(v)
      ? v
      : { error: `invalid version format: "${v}". Expected semver (e.g. 1.117.0)` },
  refresh: cacheVersions,
};

function validateCorsOrigins(v: string): string | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(v);
  } catch {
    return { error: "cors_allowed_origins must be a valid JSON array of strings" };
  }
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
    return { error: "cors_allowed_origins must be a JSON array of strings" };
  }
  const invalid: string[] = [];
  const normalized: string[] = [];
  for (const item of parsed as string[]) {
    try {
      const url = new URL(item);
      if (url.protocol === "http:" || url.protocol === "https:") normalized.push(url.origin);
      else invalid.push(item);
    } catch {
      invalid.push(item);
    }
  }
  if (invalid.length > 0) {
    return {
      error: `invalid origin(s): ${invalid.join(", ")}. Each value must be a valid http:// or https:// URL`,
    };
  }
  return JSON.stringify([...new Set(normalized)]);
}

const SETTING_SPECS: Record<string, SettingSpec> = {
  vscode_version: versionSpec,
  copilot_chat_version: versionSpec,
  opt_sanitize_orphaned_tool_results: boolSpec(cacheOptimizations),
  opt_reorder_tool_results: boolSpec(cacheOptimizations),
  tool_call_debug: boolSpec(cacheOptimizations),
  st_web_search_enabled: boolSpec(cacheServerTools),
  st_web_search_api_key: { refresh: cacheServerTools },
  cors_enabled: boolSpec(cacheCorsSettings),
  cors_allowed_origins: { validate: validateCorsOrigins, refresh: cacheCorsSettings },
  [RETENTION_SETTING]: {
    validate: (v) => {
      try {
        parseRetentionDays(v);
        return v;
      } catch (err) {
        return { error: (err as Error).message };
      }
    },
  },
};

const KNOWN_KEYS = Object.keys(SETTING_SPECS);

function getSettingsSnapshot(db: Database) {
  return {
    history_retention_days: getRetentionDays(db),
    vscode_version: {
      effective: state.vsCodeVersion ?? "unknown",
      source: state.vsCodeVersionSource ?? "fallback",
      override: getSetting(db, "vscode_version"),
    },
    copilot_chat_version: {
      effective: state.copilotChatVersion ?? "unknown",
      source: state.copilotChatVersionSource ?? "fallback",
      override: getSetting(db, "copilot_chat_version"),
    },
    optimizations: {
      sanitize_orphaned_tool_results: {
        enabled: state.optSanitizeOrphanedToolResults,
        key: "opt_sanitize_orphaned_tool_results",
      },
      reorder_tool_results: {
        enabled: state.optReorderToolResults,
        key: "opt_reorder_tool_results",
      },
      tool_call_debug: { enabled: state.optToolCallDebug, key: "tool_call_debug" },
    },
    debug: {
      tool_call_debug: { enabled: state.optToolCallDebug, key: "tool_call_debug" },
    },
    server_tools: {
      web_search: {
        enabled: state.stWebSearchEnabled,
        has_api_key: state.stWebSearchApiKey !== null,
      },
    },
    ip_whitelist: {
      enabled: state.ipWhitelistEnabled,
      trusted_proxies: state.trustedProxyRanges.map((r) => r.original),
      ranges: state.ipWhitelistRanges.map((r) => r.original),
    },
    cors: { enabled: state.corsEnabled, allowed_origins: state.corsAllowedOrigins },
  };
}

export function createSettingsRoute(db: Database, runtimeMode: RuntimeMode = "proxy"): Hono {
  const route = new Hono();
  route.get("/settings", (c) => c.json(getSettingsSnapshot(db)));

  route.put("/settings", async (c) => {
    const { key, value } = await c.req.json<{ key?: string; value?: string }>();
    if (!key || typeof key !== "string") return validationError(c, "key is required");
    const spec = SETTING_SPECS[key];
    if (!spec)
      return validationError(c, `unknown key: ${key}. Must be one of: ${KNOWN_KEYS.join(", ")}`);
    if (runtimeMode === "edge" && !EDGE_ALLOWED_SETTING_KEYS.has(key)) {
      return c.json(
        {
          error: {
            type: "mode_unsupported",
            message: `Setting "${key}" is disabled in edge-only mode`,
          },
        },
        409,
      );
    }
    if (!value || typeof value !== "string") return validationError(c, "value is required");

    const trimmed = value.trim();
    const checked = spec.validate ? spec.validate(trimmed) : trimmed;
    if (typeof checked !== "string") return validationError(c, checked.error);

    setSetting(db, key, checked);
    await spec.refresh?.(db);
    return c.json(getSettingsSnapshot(db));
  });

  route.delete("/settings/:key", async (c) => {
    const key = c.req.param("key");
    const spec = SETTING_SPECS[key];
    if (!spec)
      return validationError(c, `unknown key: ${key}. Must be one of: ${KNOWN_KEYS.join(", ")}`);
    if (runtimeMode === "edge" && !EDGE_ALLOWED_SETTING_KEYS.has(key)) {
      return c.json(
        {
          error: {
            type: "mode_unsupported",
            message: `Setting "${key}" is disabled in edge-only mode`,
          },
        },
        409,
      );
    }
    deleteSetting(db, key);
    await spec.refresh?.(db);
    return c.json(getSettingsSnapshot(db));
  });

  return route;
}
