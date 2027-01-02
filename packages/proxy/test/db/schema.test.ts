import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { getCopilotCatalog } from "../../src/db/copilot-catalog";
import { validateApiKey } from "../../src/db/keys";
import { initSchema, SCHEMA_VERSION } from "../../src/db/schema";

describe("database schema & v1->v2->v3->v4 migration", () => {
  test("initializes a fresh v4 schema idempotently and rejects newer versions", () => {
    const db = new Database(":memory:");
    initSchema(db);
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(
      SCHEMA_VERSION,
    );
    expect(SCHEMA_VERSION).toBe(4);
    const tables = (
      db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    expect(tables).toEqual([
      "api_keys",
      "edge_groups",
      "edge_origins",
      "key_ip_policies",
      "settings",
    ]);

    initSchema(db);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    expect(() => initSchema(db)).toThrow("Unsupported database schema version");
    db.close();
  });

  test("upgrades a v2 database cleanly to v3 adding edge_origins and edge_groups", () => {
    const db = new Database(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(`
      CREATE TABLE api_keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        key_prefix TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
      );
      CREATE TABLE key_ip_policies (
        key_id TEXT PRIMARY KEY REFERENCES api_keys(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL,
        ranges TEXT NOT NULL
      );
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO settings (key, value) VALUES ('history_retention_days', '30');
      PRAGMA user_version = 2;
    `);

    initSchema(db);

    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(
      SCHEMA_VERSION,
    );
    const tables = (
      db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    expect(tables).toEqual([
      "api_keys",
      "edge_groups",
      "edge_origins",
      "key_ip_policies",
      "settings",
    ]);
    expect(
      db.query("SELECT value FROM settings WHERE key = 'history_retention_days'").get(),
    ).toEqual({ value: "30" });
    db.close();
  });

  test("upgrades a v3 database cleanly to v4 adding alt_urls_json column", () => {
    const db = new Database(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(`
      CREATE TABLE api_keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        key_prefix TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
      );
      CREATE TABLE key_ip_policies (
        key_id TEXT PRIMARY KEY REFERENCES api_keys(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL,
        ranges TEXT NOT NULL
      );
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE edge_origins (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        key_prefix TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE edge_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        models_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO edge_origins (id, name, url, enabled, key_prefix, revision, created_at, updated_at)
      VALUES ('jp4', 'JP4', 'https://jp4.via.mt', 1, 'rk-1...2', 1, 100, 100);
      PRAGMA user_version = 3;
    `);

    initSchema(db);

    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(
      4,
    );
    const row = db.query("SELECT id, alt_urls_json FROM edge_origins WHERE id = 'jp4'").get();
    expect(row).toEqual({ id: "jp4", alt_urls_json: "[]" });
    db.close();
  });

  test("upgrades a v1 routing database automatically, preserving api_keys, ip policies, and Copilot catalog", () => {
    const db = new Database(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(`
      CREATE TABLE providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        format TEXT,
        base_url TEXT NOT NULL,
        api_key TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        supports_reasoning INTEGER NOT NULL DEFAULT 0,
        auth_style TEXT,
        use_socks5 INTEGER,
        manual_models TEXT NOT NULL DEFAULT '[]',
        models TEXT NOT NULL DEFAULT '[]',
        last_refreshed_at INTEGER,
        last_refresh_error TEXT,
        quota TEXT,
        quota_window_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE routing_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        allow_conversion INTEGER NOT NULL DEFAULT 0,
        mode TEXT NOT NULL,
        default_chain TEXT NOT NULL,
        periods TEXT NOT NULL,
        is_builtin INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE api_keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        key_prefix TEXT NOT NULL,
        rule_id TEXT NOT NULL REFERENCES routing_rules(id) ON DELETE RESTRICT,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
      );
      CREATE TABLE key_ip_policies (
        key_id TEXT PRIMARY KEY REFERENCES api_keys(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL,
        ranges TEXT NOT NULL
      );
      CREATE TABLE quota_windows (id TEXT PRIMARY KEY, upstream_id TEXT NOT NULL);
      CREATE TABLE quota_settlements (request_id TEXT NOT NULL, attempt_ordinal INTEGER NOT NULL, PRIMARY KEY(request_id, attempt_ordinal));
      CREATE TRIGGER protect_copilot_delete BEFORE DELETE ON providers
      WHEN OLD.kind = 'copilot' BEGIN SELECT RAISE(ABORT, 'Built-in Copilot upstream is protected'); END;
    `);
    const rawKey = "rk-existing-migrated-key-1234567890";
    const hash = new Bun.CryptoHasher("sha256").update(rawKey).digest("hex");
    db.query(
      "INSERT INTO providers (id, name, kind, base_url, api_key, models, last_refreshed_at, last_refresh_error, created_at, updated_at) VALUES (?, 'GitHub Copilot', 'copilot', '', '', ?, ?, ?, 1, 1)",
    ).run(
      "builtin:copilot",
      JSON.stringify([{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }]),
      12345,
      "previous warning",
    );
    db.query(
      "INSERT INTO routing_rules (id, name, allow_conversion, mode, default_chain, periods, is_builtin, created_at, updated_at) VALUES ('builtin:copilot', 'GitHub Copilot', 1, 'all_day', '[]', '[]', 1, 1, 1)",
    ).run();
    db.query(
      "INSERT INTO api_keys (id, name, key_hash, key_prefix, rule_id, created_at) VALUES ('k1', 'Existing', ?, 'rk-existing-', 'builtin:copilot', 100)",
    ).run(hash);
    db.query(
      "INSERT INTO key_ip_policies (key_id, enabled, ranges) VALUES ('k1', 1, '[\"::1\"]')",
    ).run();
    db.exec(
      "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO settings (key, value) VALUES ('socks5_provider_policies', '{}'), ('socks5_copilot', 'on');",
    );
    db.exec("PRAGMA user_version = 1");

    initSchema(db);

    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(
      SCHEMA_VERSION,
    );
    expect((db.query("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys).toBe(
      1,
    );
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);

    const tables = (
      db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    expect(tables).toEqual([
      "api_keys",
      "edge_groups",
      "edge_origins",
      "key_ip_policies",
      "settings",
    ]);

    const key = validateApiKey(db, rawKey);
    expect(key).toMatchObject({ id: "k1", name: "Existing" });
    expect(key).not.toHaveProperty("rule_id");

    expect(
      db.query("SELECT enabled, ranges FROM key_ip_policies WHERE key_id = 'k1'").get(),
    ).toEqual({ enabled: 1, ranges: '["::1"]' });

    expect(getCopilotCatalog(db)).toEqual({
      models: [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }],
      last_refreshed_at: 12345,
      last_refresh_error: "previous warning",
    });
    expect(
      db.query("SELECT value FROM settings WHERE key = 'socks5_provider_policies'").get(),
    ).toBeNull();
    expect(db.query("SELECT value FROM settings WHERE key = 'socks5_copilot'").get()).toEqual({
      value: "on",
    });

    // Ensure key_ip_policies FK ON DELETE CASCADE still points to rebuilt api_keys table
    db.query("DELETE FROM api_keys WHERE id = 'k1'").run();
    expect(db.query("SELECT * FROM key_ip_policies WHERE key_id = 'k1'").all()).toEqual([]);
    db.close();
  });
});
