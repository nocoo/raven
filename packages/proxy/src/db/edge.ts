import type { Database } from "bun:sqlite";
import { z } from "zod";
import { ApiError } from "../lib/error";
import { getSetting, setSetting } from "./settings";

export type EdgeStrategy = "auto" | "order" | "balanced";
export type EdgeCompressionMode = "auto" | "cas-zstd" | "zstd" | "off";

export interface EdgeConfig {
  strategy: EdgeStrategy;
  origin_order: string[];
  session_ttl_sec: number;
  connect_timeout_ms: number;
  request_deadline_ms: number;
  stream_idle_timeout_ms: number;
  cooldown_sec: number;
  rate_limit_cooldown_sec: number;
  compression: EdgeCompressionMode;
}

export interface EdgeOriginRecord {
  id: string;
  name: string;
  url: string;
  alt_urls: string[];
  enabled: boolean;
  key_prefix: string;
  revision: number;
  created_at: number;
  updated_at: number;
}

export interface EdgeGroupRecord {
  id: string;
  name: string;
  models: string[];
  enabled: boolean;
  created_at: number;
  updated_at: number;
}

export interface CreateEdgeOriginInput {
  id: string;
  name: string;
  url: string;
  alt_urls?: string[];
  key_prefix: string;
  enabled?: boolean;
}

export interface UpdateEdgeOriginInput {
  name?: string;
  url?: string;
  alt_urls?: string[];
  key_prefix?: string;
  enabled?: boolean;
  bumpRevision?: boolean;
}

export interface CreateEdgeGroupInput {
  id: string;
  name: string;
  models: string[];
  enabled?: boolean;
}

export interface UpdateEdgeGroupInput {
  name?: string;
  models?: string[];
  enabled?: boolean;
}

export const EDGE_CONFIG_KEY = "edge_config";
export const EDGE_LOCAL_ENABLED_KEY = "edge_local_enabled";

export const DEFAULT_EDGE_CONFIG: EdgeConfig = {
  strategy: "auto",
  origin_order: ["local"],
  session_ttl_sec: 21600,
  connect_timeout_ms: 8000,
  request_deadline_ms: 120000,
  stream_idle_timeout_ms: 120000,
  cooldown_sec: 30,
  rate_limit_cooldown_sec: 60,
  compression: "auto",
};

const ORIGIN_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const GROUP_ID_REGEX = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

const edgeConfigPatchSchema = z.strictObject({
  strategy: z.enum(["auto", "order", "balanced"]).optional(),
  origin_order: z.array(z.string().trim().min(1)).optional(),
  session_ttl_sec: z.number().int().min(60).max(86400).optional(),
  connect_timeout_ms: z.number().int().min(1000).max(60000).optional(),
  request_deadline_ms: z.number().int().min(5000).max(300000).optional(),
  stream_idle_timeout_ms: z.number().int().min(10000).max(600000).optional(),
  cooldown_sec: z.number().int().min(5).max(3600).optional(),
  rate_limit_cooldown_sec: z.number().int().min(5).max(3600).optional(),
  compression: z.enum(["auto", "cas-zstd", "zstd", "off"]).optional(),
});

const originNameSchema = z.string().trim().min(1).max(64);
const groupNameSchema = z.string().trim().min(1).max(64);

function zodErrorMessage(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join(".") || "value"}: ${i.message}`).join("; ");
}

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

export function isLoopbackOriginUrl(url: string): boolean {
  try {
    return isLoopbackHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function normalizeEdgeOriginUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ApiError("Invalid origin URL", "validation_error", 400);
  }
  if (parsed.username || parsed.password) {
    throw new ApiError("Origin URL must not include credentials", "validation_error", 400);
  }
  if (parsed.search || parsed.hash) {
    throw new ApiError("Origin URL must not include query or fragment", "validation_error", 400);
  }
  if (parsed.protocol === "http:") {
    if (!isLoopbackHost(parsed.hostname)) {
      throw new ApiError("Non-loopback origin URLs must use https://", "validation_error", 400);
    }
  } else if (parsed.protocol !== "https:") {
    throw new ApiError(
      "Origin URL must use https:// (or http:// for loopback)",
      "validation_error",
      400,
    );
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "").replace(/\/v1$/i, "").replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}

export const MAX_ORIGIN_ALT_URLS = 4;

export function normalizeEdgeAltUrls(rawUrls: unknown, primaryUrl: string): string[] {
  if (rawUrls === undefined || rawUrls === null) return [];
  if (!Array.isArray(rawUrls)) {
    throw new ApiError("alt_urls must be an array of URLs", "validation_error", 400);
  }
  if (rawUrls.length > MAX_ORIGIN_ALT_URLS) {
    throw new ApiError(
      `alt_urls supports at most ${MAX_ORIGIN_ALT_URLS} alternate URLs`,
      "validation_error",
      400,
    );
  }
  const seen = new Set<string>([primaryUrl]);
  const out: string[] = [];
  for (const item of rawUrls) {
    if (typeof item !== "string") {
      throw new ApiError("alt_urls entries must be strings", "validation_error", 400);
    }
    const normalized = normalizeEdgeOriginUrl(item);
    if (seen.has(normalized)) {
      throw new ApiError(
        `Duplicate origin URL "${normalized}" in alt_urls`,
        "validation_error",
        400,
      );
    }
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

export function validateOriginId(id: string): string {
  const trimmed = id.trim();
  if (trimmed === "local") {
    throw new ApiError('Origin ID "local" is reserved', "validation_error", 400);
  }
  if (!ORIGIN_ID_REGEX.test(trimmed)) {
    throw new ApiError("Origin ID must match ^[a-z0-9][a-z0-9_-]{0,31}$", "validation_error", 400);
  }
  return trimmed;
}

export function validateGroupId(id: string): string {
  const trimmed = id.trim();
  if (!GROUP_ID_REGEX.test(trimmed)) {
    throw new ApiError("Group ID must match ^[a-z0-9][a-z0-9._-]{0,63}$", "validation_error", 400);
  }
  return trimmed;
}

export function validateGroupModels(models: unknown): string[] {
  if (!Array.isArray(models) || models.length === 0) {
    throw new ApiError("Group must contain at least one model", "validation_error", 400);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of models) {
    if (typeof raw !== "string") {
      throw new ApiError("Group model entries must be strings", "validation_error", 400);
    }
    const model = raw.trim();
    if (!model) {
      throw new ApiError("Group model entries must not be empty", "validation_error", 400);
    }
    if (model.startsWith("group/")) {
      throw new ApiError("Nested group/* references are not allowed", "validation_error", 400);
    }
    if (seen.has(model)) {
      throw new ApiError(`Duplicate model "${model}" in group`, "validation_error", 400);
    }
    seen.add(model);
    out.push(model);
  }
  return out;
}

interface RawOriginRow {
  id: string;
  name: string;
  url: string;
  alt_urls_json?: string | null;
  enabled: number;
  key_prefix: string;
  revision: number;
  created_at: number;
  updated_at: number;
}

interface RawGroupRow {
  id: string;
  name: string;
  models_json: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

function mapOriginRow(row: RawOriginRow): EdgeOriginRecord {
  let altUrls: string[] = [];
  if (typeof row.alt_urls_json === "string" && row.alt_urls_json.length > 0) {
    try {
      const parsed = JSON.parse(row.alt_urls_json);
      if (Array.isArray(parsed)) {
        altUrls = parsed.filter((u): u is string => typeof u === "string" && u.length > 0);
      }
    } catch {
      altUrls = [];
    }
  }
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    alt_urls: altUrls,
    enabled: row.enabled === 1,
    key_prefix: row.key_prefix,
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapGroupRow(row: RawGroupRow): EdgeGroupRecord {
  let models: string[] = [];
  try {
    const parsed = JSON.parse(row.models_json);
    if (Array.isArray(parsed)) {
      models = parsed.filter((m): m is string => typeof m === "string");
    }
  } catch {
    models = [];
  }
  return {
    id: row.id,
    name: row.name,
    models,
    enabled: row.enabled === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function listOriginIds(db: Database): string[] {
  return (
    db.query("SELECT id FROM edge_origins ORDER BY created_at ASC, id ASC").all() as {
      id: string;
    }[]
  ).map((r) => r.id);
}

function reconcileOriginOrder(storedOrder: string[], remoteIds: string[]): string[] {
  const validSet = new Set(["local", ...remoteIds]);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of storedOrder) {
    if (!validSet.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  if (!seen.has("local")) {
    out.unshift("local");
    seen.add("local");
  }
  for (const id of remoteIds) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function mergeEdgeConfig(
  base: EdgeConfig,
  patch: z.infer<typeof edgeConfigPatchSchema>,
  originOrder: string[],
): EdgeConfig {
  return {
    strategy: patch.strategy ?? base.strategy,
    origin_order: originOrder,
    session_ttl_sec: patch.session_ttl_sec ?? base.session_ttl_sec,
    connect_timeout_ms: patch.connect_timeout_ms ?? base.connect_timeout_ms,
    request_deadline_ms: patch.request_deadline_ms ?? base.request_deadline_ms,
    stream_idle_timeout_ms: patch.stream_idle_timeout_ms ?? base.stream_idle_timeout_ms,
    cooldown_sec: patch.cooldown_sec ?? base.cooldown_sec,
    rate_limit_cooldown_sec: patch.rate_limit_cooldown_sec ?? base.rate_limit_cooldown_sec,
    compression: patch.compression ?? base.compression,
  };
}

export function getEdgeConfig(db: Database): EdgeConfig {
  const raw = getSetting(db, EDGE_CONFIG_KEY);
  const remoteIds = listOriginIds(db);
  if (!raw) {
    return {
      ...DEFAULT_EDGE_CONFIG,
      origin_order: ["local", ...remoteIds],
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = {};
  }
  const safe = edgeConfigPatchSchema.safeParse(parsed);
  if (!safe.success) {
    return {
      ...DEFAULT_EDGE_CONFIG,
      origin_order: ["local", ...remoteIds],
    };
  }
  return mergeEdgeConfig(
    DEFAULT_EDGE_CONFIG,
    safe.data,
    reconcileOriginOrder(safe.data.origin_order ?? DEFAULT_EDGE_CONFIG.origin_order, remoteIds),
  );
}

export function setEdgeConfig(
  db: Database,
  input: unknown,
  opts?: { preserveLocalIndex?: boolean },
): EdgeConfig {
  const parsed = edgeConfigPatchSchema.safeParse(input);
  if (!parsed.success) {
    throw new ApiError(zodErrorMessage(parsed.error), "validation_error", 400);
  }
  return db
    .transaction(() => {
      const current = getEdgeConfig(db);
      const remoteIds = listOriginIds(db);
      const validIds = new Set(["local", ...remoteIds]);
      let nextOrder = current.origin_order;

      if (parsed.data.origin_order !== undefined) {
        const seen = new Set<string>();
        for (const id of parsed.data.origin_order) {
          if (seen.has(id)) {
            throw new ApiError(`Duplicate origin "${id}" in origin_order`, "validation_error", 400);
          }
          if (!validIds.has(id)) {
            throw new ApiError(`Unknown origin "${id}" in origin_order`, "validation_error", 400);
          }
          seen.add(id);
        }
        const ordered = [...parsed.data.origin_order];
        if (!seen.has("local")) {
          if (opts?.preserveLocalIndex) {
            const oldIdx = current.origin_order.indexOf("local");
            const insertAt = oldIdx >= 0 ? Math.min(oldIdx, ordered.length) : 0;
            ordered.splice(insertAt, 0, "local");
          } else {
            ordered.push("local");
          }
          seen.add("local");
        }
        for (const id of current.origin_order) {
          if (validIds.has(id) && !seen.has(id)) {
            seen.add(id);
            ordered.push(id);
          }
        }
        nextOrder = ordered;
      }

      const next = mergeEdgeConfig(current, parsed.data, nextOrder);
      setSetting(db, EDGE_CONFIG_KEY, JSON.stringify(next));
      return next;
    })
    .immediate();
}

export function getEdgeLocalEnabled(db: Database): boolean {
  const val = getSetting(db, EDGE_LOCAL_ENABLED_KEY);
  return val === null ? true : val === "1" || val === "true";
}

export function setEdgeLocalEnabled(db: Database, enabled: boolean): boolean {
  setSetting(db, EDGE_LOCAL_ENABLED_KEY, enabled ? "1" : "0");
  return enabled;
}

export function listEdgeOrigins(db: Database): EdgeOriginRecord[] {
  const rows = db
    .query("SELECT * FROM edge_origins ORDER BY created_at ASC, id ASC")
    .all() as RawOriginRow[];
  return rows.map(mapOriginRow);
}

export function getEdgeOrigin(db: Database, id: string): EdgeOriginRecord | null {
  const row = db.query("SELECT * FROM edge_origins WHERE id = ?").get(id) as RawOriginRow | null;
  return row ? mapOriginRow(row) : null;
}

export function createEdgeOrigin(db: Database, input: CreateEdgeOriginInput): EdgeOriginRecord {
  const id = validateOriginId(input.id);
  const nameParsed = originNameSchema.safeParse(input.name);
  if (!nameParsed.success) {
    throw new ApiError(`name: ${zodErrorMessage(nameParsed.error)}`, "validation_error", 400);
  }
  const url = normalizeEdgeOriginUrl(input.url);
  const altUrls = normalizeEdgeAltUrls(input.alt_urls, url);
  const keyPrefix = input.key_prefix.trim();
  if (!keyPrefix) {
    throw new ApiError("key_prefix must not be empty", "validation_error", 400);
  }
  const enabled = input.enabled ?? true;

  return db
    .transaction(() => {
      if (getEdgeOrigin(db, id)) {
        throw new ApiError(`Origin "${id}" already exists`, "duplicate_origin", 409);
      }
      const now = Date.now();
      db.query(
        `INSERT INTO edge_origins (id, name, url, alt_urls_json, enabled, key_prefix, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(
        id,
        nameParsed.data,
        url,
        JSON.stringify(altUrls),
        enabled ? 1 : 0,
        keyPrefix,
        now,
        now,
      );

      const cfg = getEdgeConfig(db);
      if (!cfg.origin_order.includes(id)) {
        cfg.origin_order = [...cfg.origin_order, id];
      }
      setSetting(db, EDGE_CONFIG_KEY, JSON.stringify(cfg));

      return {
        id,
        name: nameParsed.data,
        url,
        alt_urls: altUrls,
        enabled,
        key_prefix: keyPrefix,
        revision: 1,
        created_at: now,
        updated_at: now,
      };
    })
    .immediate();
}

export function updateEdgeOrigin(
  db: Database,
  id: string,
  patch: UpdateEdgeOriginInput,
): EdgeOriginRecord {
  if (id === "local") {
    throw new ApiError('Use local toggle to update "local" origin', "validation_error", 400);
  }
  return db
    .transaction(() => {
      const existing = getEdgeOrigin(db, id);
      if (!existing) {
        throw new ApiError(`Origin "${id}" not found`, "not_found", 404);
      }
      let nextName = existing.name;
      if (patch.name !== undefined) {
        const parsed = originNameSchema.safeParse(patch.name);
        if (!parsed.success) {
          throw new ApiError(`name: ${zodErrorMessage(parsed.error)}`, "validation_error", 400);
        }
        nextName = parsed.data;
      }
      const nextUrl = patch.url !== undefined ? normalizeEdgeOriginUrl(patch.url) : existing.url;
      const nextAltUrls =
        patch.alt_urls !== undefined
          ? normalizeEdgeAltUrls(patch.alt_urls, nextUrl)
          : normalizeEdgeAltUrls(existing.alt_urls, nextUrl);
      const nextKeyPrefix =
        patch.key_prefix !== undefined ? patch.key_prefix.trim() : existing.key_prefix;
      if (!nextKeyPrefix) {
        throw new ApiError("key_prefix must not be empty", "validation_error", 400);
      }
      const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
      const nextRevision = patch.bumpRevision ? existing.revision + 1 : existing.revision;
      const now = Date.now();

      db.query(
        `UPDATE edge_origins
         SET name = ?, url = ?, alt_urls_json = ?, enabled = ?, key_prefix = ?, revision = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        nextName,
        nextUrl,
        JSON.stringify(nextAltUrls),
        nextEnabled ? 1 : 0,
        nextKeyPrefix,
        nextRevision,
        now,
        id,
      );

      return {
        id,
        name: nextName,
        url: nextUrl,
        alt_urls: nextAltUrls,
        enabled: nextEnabled,
        key_prefix: nextKeyPrefix,
        revision: nextRevision,
        created_at: existing.created_at,
        updated_at: now,
      };
    })
    .immediate();
}

export function restoreEdgeOrigin(db: Database, record: EdgeOriginRecord): void {
  db.query(
    `UPDATE edge_origins
     SET name = ?, url = ?, alt_urls_json = ?, enabled = ?, key_prefix = ?, revision = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    record.name,
    record.url,
    JSON.stringify(record.alt_urls),
    record.enabled ? 1 : 0,
    record.key_prefix,
    record.revision,
    record.updated_at,
    record.id,
  );
}

export function deleteEdgeOrigin(db: Database, id: string): boolean {
  if (id === "local") {
    throw new ApiError('Cannot delete built-in "local" origin', "validation_error", 400);
  }
  return db
    .transaction(() => {
      const deleted = db.query("DELETE FROM edge_origins WHERE id = ?").run(id).changes > 0;
      if (!deleted) return false;
      const cfg = getEdgeConfig(db);
      cfg.origin_order = cfg.origin_order.filter((item) => item !== id);
      setSetting(db, EDGE_CONFIG_KEY, JSON.stringify(cfg));
      return true;
    })
    .immediate();
}

export function listEdgeGroups(db: Database): EdgeGroupRecord[] {
  const rows = db
    .query("SELECT * FROM edge_groups ORDER BY created_at ASC, id ASC")
    .all() as RawGroupRow[];
  return rows.map(mapGroupRow);
}

export function getEdgeGroup(db: Database, id: string): EdgeGroupRecord | null {
  const row = db.query("SELECT * FROM edge_groups WHERE id = ?").get(id) as RawGroupRow | null;
  return row ? mapGroupRow(row) : null;
}

export function createEdgeGroup(db: Database, input: CreateEdgeGroupInput): EdgeGroupRecord {
  const id = validateGroupId(input.id);
  const nameParsed = groupNameSchema.safeParse(input.name);
  if (!nameParsed.success) {
    throw new ApiError(`name: ${zodErrorMessage(nameParsed.error)}`, "validation_error", 400);
  }
  const models = validateGroupModels(input.models);
  const enabled = input.enabled ?? true;

  return db
    .transaction(() => {
      if (getEdgeGroup(db, id)) {
        throw new ApiError(`Group "${id}" already exists`, "duplicate_group", 409);
      }
      const now = Date.now();
      db.query(
        `INSERT INTO edge_groups (id, name, models_json, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(id, nameParsed.data, JSON.stringify(models), enabled ? 1 : 0, now, now);
      return {
        id,
        name: nameParsed.data,
        models,
        enabled,
        created_at: now,
        updated_at: now,
      };
    })
    .immediate();
}

export function updateEdgeGroup(
  db: Database,
  id: string,
  patch: UpdateEdgeGroupInput,
): EdgeGroupRecord {
  return db
    .transaction(() => {
      const existing = getEdgeGroup(db, id);
      if (!existing) {
        throw new ApiError(`Group "${id}" not found`, "not_found", 404);
      }
      let nextName = existing.name;
      if (patch.name !== undefined) {
        const parsed = groupNameSchema.safeParse(patch.name);
        if (!parsed.success) {
          throw new ApiError(`name: ${zodErrorMessage(parsed.error)}`, "validation_error", 400);
        }
        nextName = parsed.data;
      }
      const nextModels =
        patch.models !== undefined ? validateGroupModels(patch.models) : existing.models;
      const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
      const now = Date.now();

      db.query(
        `UPDATE edge_groups
         SET name = ?, models_json = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      ).run(nextName, JSON.stringify(nextModels), nextEnabled ? 1 : 0, now, id);

      return {
        id,
        name: nextName,
        models: nextModels,
        enabled: nextEnabled,
        created_at: existing.created_at,
        updated_at: now,
      };
    })
    .immediate();
}

export function deleteEdgeGroup(db: Database, id: string): boolean {
  return db.query("DELETE FROM edge_groups WHERE id = ?").run(id).changes > 0;
}
