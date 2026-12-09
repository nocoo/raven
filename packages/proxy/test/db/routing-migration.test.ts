import { Database } from "bun:sqlite";
import { describe, expect, test } from "vitest";
import { COPILOT_RULE_ID, COPILOT_UPSTREAM_ID } from "../../src/core/routing-types";
import { initRouting, ROUTING_SCHEMA_VERSION } from "../../src/db/routing-migration";

describe("initRouting", () => {
  test("creates schema v1, seeds built-in Copilot upstream and rule, and is idempotent", () => {
    const db = new Database(":memory:");
    initRouting(db, 1_700_000_000_000);
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(
      ROUTING_SCHEMA_VERSION,
    );
    expect(
      db.query("SELECT id, kind FROM providers WHERE id = ?").get(COPILOT_UPSTREAM_ID),
    ).toEqual({
      id: COPILOT_UPSTREAM_ID,
      kind: "copilot",
    });
    expect(
      db.query("SELECT id, is_builtin FROM routing_rules WHERE id = ?").get(COPILOT_RULE_ID),
    ).toEqual({
      id: COPILOT_RULE_ID,
      is_builtin: 1,
    });

    // Idempotent second call
    initRouting(db, 1_700_000_001_000);
    expect((db.query("SELECT COUNT(*) as c FROM providers").get() as { c: number }).c).toBe(1);

    // Built-in protection triggers
    expect(() => db.query("DELETE FROM providers WHERE id = ?").run(COPILOT_UPSTREAM_ID)).toThrow();
    expect(() => db.query("DELETE FROM routing_rules WHERE id = ?").run(COPILOT_RULE_ID)).toThrow();
    db.close();
  });

  test("rejects future schema versions", () => {
    const db = new Database(":memory:");
    db.exec(`PRAGMA user_version = ${ROUTING_SCHEMA_VERSION + 1}`);
    expect(() => initRouting(db)).toThrow("Unsupported routing schema version");
    db.close();
  });
});
