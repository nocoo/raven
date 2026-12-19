import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import {
  createApiKey,
  deleteApiKey,
  initApiKeys,
  listApiKeys,
  parseKeyName,
  revokeApiKey,
  validateApiKey,
} from "../../src/db/keys";
import { dbFixture, NOW } from "../helpers/proxy-harness";

let fixture: ReturnType<typeof dbFixture>;
let db: Database;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fixture = dbFixture();
  db = fixture.db;
});

afterEach(() => {
  fixture.close();
  vi.useRealTimers();
});

describe("API keys", () => {
  test("creates unique one-time credentials with private hashes", () => {
    initApiKeys(db);
    expect(listApiKeys(db)).toEqual([]);
    const first = createApiKey(db, " first ");
    const second = createApiKey(db, "Second");
    expect(first.key).toMatch(/^rk-[a-f0-9]{64}$/);
    expect(first.key_prefix).toBe(first.key.slice(0, 12));
    expect(first.id).not.toBe(second.id);
    expect(first.key).not.toBe(second.key);
    expect(first).toMatchObject({
      name: "first",
      created_at: NOW,
      last_used_at: null,
      revoked_at: null,
    });
    for (const key of listApiKeys(db)) {
      expect(key).not.toHaveProperty("key_hash");
      expect(key).not.toHaveProperty("key");
    }
    expect(db.query("SELECT key_hash FROM api_keys WHERE id = ?").get(first.id)).toEqual({
      key_hash: new Bun.CryptoHasher("sha256").update(first.key).digest("hex"),
    });
  });

  test("validates, records use, and persists across reopen", () => {
    const first = createApiKey(db, "First");
    const second = createApiKey(db, "Second");
    expect(validateApiKey(db, first.key)?.id).toBe(first.id);
    vi.setSystemTime(NOW + 100);
    db = fixture.reopen();
    expect(validateApiKey(db, first.key)?.last_used_at).toBe(NOW);
    expect(validateApiKey(db, second.key)?.id).toBe(second.id);
    expect(listApiKeys(db).find((key) => key.id === first.id)?.last_used_at).toBe(NOW + 100);
  });

  test("revokes and deletes keys cleanly while rejecting invalid names", () => {
    const key = createApiKey(db, "Revoked");
    expect(validateApiKey(db, "unknown-fixture")).toBeNull();
    expect(revokeApiKey(db, key.id)).toBe(true);
    expect(revokeApiKey(db, key.id)).toBe(false);
    expect(revokeApiKey(db, "missing")).toBe(false);
    expect(validateApiKey(db, key.key)).toBeNull();
    expect(deleteApiKey(db, key.id)).toBe(true);
    expect(deleteApiKey(db, key.id)).toBe(false);
    expect(listApiKeys(db)).toEqual([]);

    for (const bad of ["", " ", "x".repeat(65)]) {
      expect(() => createApiKey(db, bad)).toThrow();
    }
    expect(() => parseKeyName({ name: "ok", extra: 1 })).toThrow();
    expect(parseKeyName({ name: "  trimmed  " })).toBe("trimmed");
  });
});
