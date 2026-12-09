import type { Database } from "bun:sqlite";
import {
  DEFAULT_RETENTION_DAYS,
  parseRetentionDays,
  RETENTION_SETTING,
  type RetentionDays,
} from "../core/history-retention";

const RETENTION_MIGRATION_KEY = "migration:history-retention:90d";

export function initSettings(db: Database): void {
  db.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
}

export function getSetting(db: Database, key: string): string | null {
  const row = db.query("SELECT value FROM settings WHERE key = ?").get(key) as {
    value: string;
  } | null;
  return row?.value ?? null;
}

export function setSetting(db: Database, key: string, value: string): void {
  db.query(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}

export function deleteSetting(db: Database, key: string): boolean {
  return db.query("DELETE FROM settings WHERE key = ?").run(key).changes > 0;
}

export function getRetentionDays(db: Database): RetentionDays {
  const value = getSetting(db, RETENTION_SETTING);
  return value === null ? DEFAULT_RETENTION_DAYS : parseRetentionDays(value);
}

export function pruneRequestHistory(db: Database, days: RetentionDays, now: number): number {
  return db.query("DELETE FROM requests WHERE timestamp < ?").run(now - days * 86_400_000).changes;
}

export function migrateHistoryRetention(db: Database, now: number): number | null {
  return db.transaction(() => {
    if (getSetting(db, RETENTION_MIGRATION_KEY) !== null) return null;
    const deleted = pruneRequestHistory(db, 90, now);
    setSetting(db, RETENTION_MIGRATION_KEY, String(now));
    return deleted;
  })();
}
