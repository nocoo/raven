import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  parseRetentionDays,
  RETENTION_DAYS,
  RETENTION_SETTING,
} from "../../src/core/history-retention.ts";
import { initDatabase } from "../../src/db/requests.ts";
import {
  deleteSetting,
  getRetentionDays,
  getSetting,
  initSettings,
  migrateHistoryRetention,
  pruneRequestHistory,
  setSetting,
} from "../../src/db/settings.ts";
import { NOW, routingFixture } from "./routing-fixture.ts";

const DAY = 86_400_000;
let fixture: ReturnType<typeof routingFixture>;

beforeEach(() => {
  fixture = routingFixture();
  initSettings(fixture.db);
  initDatabase(fixture.db);
});
afterEach(() => fixture.close());

const insertReq = (id: string, ts: number) =>
  fixture.db
    .query(
      "INSERT INTO requests (id, timestamp, path, client_format, model, stream, latency_ms, status, status_code) VALUES (?, ?, '/v1/responses', 'responses', 'fixture', 0, 1, 'success', 200)",
    )
    .run(id, ts);

const reqIds = () =>
  fixture.db
    .query<{ id: string }, []>("SELECT id FROM requests ORDER BY id")
    .all()
    .map((r) => r.id);

describe("settings CRUD", () => {
  test("initializes idempotently, supports get/set/overwrite/delete and edge keys/values", () => {
    const db = fixture.db;
    initSettings(db);
    expect(getSetting(db, "missing")).toBeNull();
    expect(getSetting(db, "")).toBeNull();
    expect(deleteSetting(db, "missing")).toBe(false);

    for (const [k, v] of [
      ["theme", "dark"],
      ["key:with:colons", ""],
      ["日本語キー", "こんにちは"],
      ["long", "x".repeat(10_000)],
      ["special", `val'ue"with\\special`],
    ] as const) {
      setSetting(db, k, v);
      expect(getSetting(db, k)).toBe(v);
    }

    setSetting(db, "theme", "light");
    expect(getSetting(db, "theme")).toBe("light");
    expect(deleteSetting(db, "theme")).toBe(true);
    expect(deleteSetting(db, "theme")).toBe(false);
    expect(getSetting(db, "theme")).toBeNull();
  });
});

describe("request history retention", () => {
  test("defaults to 30 days and enforces exact boundary pruning for each allowed period", () => {
    expect(getRetentionDays(fixture.db)).toBe(30);
    expect(getSetting(fixture.db, RETENTION_SETTING)).toBeNull();

    for (const days of RETENTION_DAYS) {
      fixture.db.exec("DELETE FROM requests");
      setSetting(fixture.db, RETENTION_SETTING, String(days));
      expect(getRetentionDays(fixture.db)).toBe(days);
      const cutoff = NOW - days * DAY;
      insertReq("expired", cutoff - 1);
      insertReq("boundary", cutoff);
      insertReq("recent", NOW);
      insertReq("future", NOW + DAY);
      expect(pruneRequestHistory(fixture.db, getRetentionDays(fixture.db), NOW)).toBe(1);
      expect(reqIds()).toEqual(["boundary", "future", "recent"]);
      expect(pruneRequestHistory(fixture.db, days, NOW)).toBe(0);
    }
  });

  test.each(["", "0", "6", "8", "91", "365", "-7", "7.5", "NaN", "30days", " 30", "030"])(
    "rejects invalid persisted retention without deleting history: %s",
    (value) => {
      insertReq("old", NOW - 100 * DAY);
      setSetting(fixture.db, RETENTION_SETTING, value);
      expect(() => parseRetentionDays(value)).toThrow("History retention must be");
      expect(() => getRetentionDays(fixture.db)).toThrow("History retention must be");
      expect(reqIds()).toEqual(["old"]);
    },
  );

  test("migrates >90d rows once durably, rolls back on marker failure, and preserves other tables", () => {
    const db = fixture.db;
    insertReq("expired", NOW - 90 * DAY - 1);
    insertReq("boundary", NOW - 90 * DAY);
    insertReq("older", NOW - 31 * DAY);
    setSetting(db, RETENTION_SETTING, "7");
    setSetting(db, "fixture-setting", "kept");
    db.exec(
      "INSERT INTO api_keys (id, name, key_hash, key_prefix, rule_id, created_at) VALUES ('k', 'F', 'h', 'p', 'builtin:copilot', 1);" +
        "INSERT INTO quota_windows (id, upstream_id, starts_at, ends_at) VALUES ('w', 'builtin:copilot', 1, 2);" +
        "INSERT INTO quota_settlements (request_id, attempt_ordinal, upstream_id, window_id, captured_at, usage_present, usage_complete, multiplier, weighted_debit) VALUES ('expired', 0, 'builtin:copilot', 'w', 1, 1, 1, 1, 0);",
    );

    db.exec(
      "CREATE TRIGGER fail_marker BEFORE INSERT ON settings WHEN NEW.key = 'migration:history-retention:90d' BEGIN SELECT RAISE(ABORT, 'marker failure'); END",
    );
    expect(() => migrateHistoryRetention(db, NOW)).toThrow("marker failure");
    expect(reqIds()).toEqual(["boundary", "expired", "older"]);
    expect(getSetting(db, "migration:history-retention:90d")).toBeNull();
    db.exec("DROP TRIGGER fail_marker");

    const tables = ["providers", "routing_rules", "api_keys", "quota_windows", "quota_settlements"];
    const before = tables.map((t) => db.query(`SELECT * FROM ${t}`).all());
    expect(migrateHistoryRetention(db, NOW)).toBe(1);
    expect(reqIds()).toEqual(["boundary", "older"]);

    fixture.reopen();
    expect(migrateHistoryRetention(fixture.db, NOW + 200 * DAY)).toBeNull();
    expect(getRetentionDays(fixture.db)).toBe(7);

    pruneRequestHistory(fixture.db, 7, NOW);
    expect(reqIds()).toEqual([]);
    expect(tables.map((t) => fixture.db.query(`SELECT * FROM ${t}`).all())).toEqual(before);
    expect(getSetting(fixture.db, "fixture-setting")).toBe("kept");
  });
});
