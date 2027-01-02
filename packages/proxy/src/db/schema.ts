import type { Database } from "bun:sqlite";
import { initIPPolicies } from "./ip-policy";
import { initSettings, setSetting } from "./settings";

export const SCHEMA_VERSION = 4;

const FRESH_SCHEMA = `
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_api_keys_key_hash ON api_keys(key_hash);
`;

const EDGE_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS edge_origins (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  alt_urls_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  key_prefix TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS edge_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  models_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

function verifyForeignKeys(db: Database): void {
  if (db.query("PRAGMA foreign_key_check").all().length) {
    throw new Error("Database has invalid foreign keys");
  }
}

function assertForeignKeysEnabled(db: Database): void {
  if ((db.query("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys !== 1) {
    throw new Error("Database requires foreign keys before migration");
  }
}

function migrateV1ToV2(db: Database): void {
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.transaction(() => {
      initSettings(db);
      const hasProviders =
        db
          .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'providers'")
          .get() !== null;
      if (hasProviders) {
        const copilot = db
          .query(
            "SELECT models, last_refreshed_at, last_refresh_error FROM providers WHERE id = 'builtin:copilot'",
          )
          .get() as {
          models: string;
          last_refreshed_at: number | null;
          last_refresh_error: string | null;
        } | null;
        if (copilot) {
          if (copilot.last_refreshed_at !== null) {
            setSetting(db, "copilot_catalog", copilot.models);
            setSetting(db, "copilot_catalog_refreshed_at", String(copilot.last_refreshed_at));
          }
          if (copilot.last_refresh_error !== null) {
            setSetting(db, "copilot_catalog_error", copilot.last_refresh_error);
          }
        }
      }

      const hasApiKeys =
        db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'api_keys'").get() !==
        null;
      if (hasApiKeys) {
        db.exec(`
          CREATE TABLE api_keys_v2 (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            key_hash TEXT NOT NULL UNIQUE,
            key_prefix TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            last_used_at INTEGER,
            revoked_at INTEGER
          );
          INSERT INTO api_keys_v2 (id, name, key_hash, key_prefix, created_at, last_used_at, revoked_at)
          SELECT id, name, key_hash, key_prefix, created_at, last_used_at, revoked_at FROM api_keys;
          DROP TABLE api_keys;
          ALTER TABLE api_keys_v2 RENAME TO api_keys;
          CREATE INDEX idx_api_keys_key_hash ON api_keys(key_hash);
        `);
      } else {
        db.exec(FRESH_SCHEMA);
      }

      db.exec(`
        DROP TABLE IF EXISTS quota_settlements;
        DROP TABLE IF EXISTS quota_windows;
        DROP TABLE IF EXISTS routing_rules;
        DROP TABLE IF EXISTS providers;
        DELETE FROM settings WHERE key = 'socks5_provider_policies';
      `);
      initIPPolicies(db);
      db.exec("PRAGMA user_version = 2");
    }).immediate();
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
  assertForeignKeysEnabled(db);
  verifyForeignKeys(db);
}

function migrateV2ToV3(db: Database): void {
  db.transaction(() => {
    db.exec(EDGE_TABLES_SQL);
    verifyForeignKeys(db);
    db.exec("PRAGMA user_version = 3");
  }).immediate();
}

function migrateV3ToV4(db: Database): void {
  db.transaction(() => {
    const cols = (db.query("PRAGMA table_info(edge_origins)").all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    if (!cols.includes("alt_urls_json")) {
      db.exec("ALTER TABLE edge_origins ADD COLUMN alt_urls_json TEXT NOT NULL DEFAULT '[]'");
    }
    verifyForeignKeys(db);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }).immediate();
}

export function initSchema(db: Database): void {
  db.exec("PRAGMA foreign_keys = ON");
  assertForeignKeysEnabled(db);
  const version = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (version > SCHEMA_VERSION) {
    throw new Error(`Unsupported database schema version ${version}`);
  }
  if (version === SCHEMA_VERSION) {
    verifyForeignKeys(db);
    initSettings(db);
    initIPPolicies(db);
    db.exec(EDGE_TABLES_SQL);
    return;
  }
  if (version === 1) {
    migrateV1ToV2(db);
    migrateV2ToV3(db);
    migrateV3ToV4(db);
    return;
  }
  if (version === 2) {
    migrateV2ToV3(db);
    migrateV3ToV4(db);
    return;
  }
  if (version === 3) {
    migrateV3ToV4(db);
    return;
  }
  db.transaction(() => {
    db.exec(FRESH_SCHEMA);
    db.exec(EDGE_TABLES_SQL);
    initSettings(db);
    initIPPolicies(db);
    verifyForeignKeys(db);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }).immediate();
}
