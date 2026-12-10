import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { selectRoutingTarget } from "../../src/core/routing-selector.ts";
import type {
  NormalizedQuotaUsage,
  QuotaCapture,
  QuotaSettlementInput,
} from "../../src/core/routing-types.ts";
import { createApiKey, validateApiKey } from "../../src/db/keys.ts";
import {
  createProvider,
  deleteProvider,
  getProvider,
  getProviderRecord,
  listProviderRecords,
  updateProvider,
} from "../../src/db/providers.ts";
import {
  getQuotaStatus,
  recoverQuotaSettlements,
  saveQuotaPolicy,
  settleQuota,
} from "../../src/db/quota.ts";
import { initRouting } from "../../src/db/routing-migration.ts";
import { createRoutingRule, getRoutingRule } from "../../src/db/routing-rules.ts";
import {
  HOUR,
  NOW,
  providerInput,
  quotaPolicy,
  routingFixture,
  ruleInput,
} from "./routing-fixture.ts";

let fixture: ReturnType<typeof routingFixture>;
let db: Database;
let upstreamId: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fixture = routingFixture();
  db = fixture.db;
  upstreamId = createProvider(db, providerInput({ quota: quotaPolicy() })).id;
});
afterEach(() => {
  fixture.close();
  vi.useRealTimers();
});

const capture = (id = upstreamId, now = Date.now()): QuotaCapture => {
  const s = getQuotaStatus(db, id, now);
  return { upstream_id: id, window_id: s.window_id, multiplier: s.multiplier, captured_at: now };
};
const usage = (
  input_tokens: number | null,
  output_tokens: number | null = 0,
  extra: Partial<NormalizedQuotaUsage> = {},
): NormalizedQuotaUsage => ({
  input_tokens,
  output_tokens,
  cache_read_tokens: null,
  cache_write_tokens: null,
  complete: input_tokens !== null && output_tokens !== null,
  ...extra,
});
const settlement = (
  request_id: string,
  tokens: number | null = 1,
  locked = capture(),
  attempt_ordinal = 0,
): QuotaSettlementInput => ({ request_id, attempt_ordinal, capture: locked, usage: usage(tokens) });
const charged = (windowId: string | null): number =>
  (db.query("SELECT charged FROM quota_windows WHERE id = ?").get(windowId) as { charged: number })
    .charged;
const settlementCount = () =>
  (db.query("SELECT COUNT(*) AS count FROM quota_settlements").get() as { count: number }).count;
const windowCount = () =>
  (db.query("SELECT COUNT(*) AS count FROM quota_windows").get() as { count: number }).count;

describe("shared fractional quota windows", () => {
  test("shared allowance across keys/rules/models resumes after reset and persists across reopen", () => {
    const fallback = createProvider(db, providerInput({ name: "Terminal" }));
    const default_chain = [
      { upstream_id: upstreamId, model: "configured" },
      { upstream_id: fallback.id, model: "terminal" },
    ];
    const r1 = createRoutingRule(db, ruleInput({ default_chain }));
    const r2 = createRoutingRule(db, ruleInput({ name: "Other", default_chain }));
    const [k1, k2] = [createApiKey(db, "One", r1.id), createApiKey(db, "Two", r2.id)];
    const choose = (key: string, model: string) =>
      selectRoutingTarget({
        rule: getRoutingRule(db, validateApiKey(db, key)!.rule_id),
        requested_model: model,
        now: Date.now(),
        upstreams: listProviderRecords(db),
        quota_status: new Map([[upstreamId, getQuotaStatus(db, upstreamId)]]),
      });

    const one = choose(k1.key, "auto");
    const two = choose(k2.key, "explicit/never-listed");
    expect([one.upstream.id, two.upstream.id]).toEqual([upstreamId, upstreamId]);
    settleQuota(db, settlement("one", 60, one.quota));
    settleQuota(db, settlement("two", 50, two.quota));
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({ used_tokens: 110, remaining_tokens: 0 });
    expect(choose(k1.key, "auto").upstream.id).toBe(fallback.id);
    db = fixture.reopen();
    expect(getQuotaStatus(db, upstreamId).used_tokens).toBe(110);
    vi.setSystemTime(NOW + HOUR);
    expect(choose(k2.key, "auto").upstream.id).toBe(upstreamId);
    expect(getQuotaStatus(db, upstreamId).used_tokens).toBe(0);
  });

  test("fractional debits, inclusive-input normalization, concurrent connections, and deduplication", async () => {
    const locked = capture();
    expect(
      settleQuota(db, settlement("half", 1, { ...locked, multiplier: 0.5 })).weighted_debit,
    ).toBe(0.5);
    expect(
      settleQuota(db, {
        request_id: "responses",
        attempt_ordinal: 0,
        capture: { ...locked, multiplier: 1 },
        usage: usage(200, 100, { cache_read_tokens: 800, usage_present: true }),
      }).weighted_debit,
    ).toBe(1100);
    expect(
      settleQuota(db, {
        request_id: "anthropic",
        attempt_ordinal: 0,
        capture: { ...locked, multiplier: 2 },
        usage: usage(10, 40, {
          cache_read_tokens: 20,
          cache_write_tokens: 30,
          usage_present: true,
        }),
      }).weighted_debit,
    ).toBe(200);

    const other = new Database(fixture.path);
    try {
      initRouting(other);
      const outcomes = await Promise.all([
        Promise.resolve().then(() => settleQuota(db, settlement("req", 11, locked, 0))),
        Promise.resolve().then(() => settleQuota(other, settlement("req", 12, locked, 1))),
        Promise.resolve().then(() => settleQuota(db, settlement("req", 13, locked, 2))),
      ]);
      expect(outcomes.every((o) => o.committed)).toBe(true);
      expect(settleQuota(other, settlement("req", 12, locked, 1))).toMatchObject({
        committed: true,
        duplicate: true,
      });
      expect(charged(locked.window_id)).toBe(1336.5);
      expect(settlementCount()).toBe(6);
    } finally {
      other.close();
    }
  });

  test("skipped cycles, late debits, limit/multiplier edits, recalibration, and re-enabling", () => {
    const old = capture();
    settleQuota(db, settlement("before", 20, old));
    vi.setSystemTime(NOW + 5 * HOUR + 12345);
    const cur = getQuotaStatus(db, upstreamId);
    expect(cur).toMatchObject({
      starts_at: NOW + 5 * HOUR,
      ends_at: NOW + 6 * HOUR,
      used_tokens: 0,
    });
    expect(windowCount()).toBe(2);
    expect(settleQuota(db, settlement("late", 17, old)).committed).toBe(true);
    expect([charged(old.window_id), charged(cur.window_id)]).toEqual([37, 0]);
    db = fixture.reopen();
    expect(getQuotaStatus(db, upstreamId).window_id).toBe(cur.window_id);

    // Multiplier & limit edits + schedule gaps
    const base = NOW + 5 * HOUR;
    vi.setSystemTime(base);
    updateProvider(db, upstreamId, {
      quota: quotaPolicy({
        mode: "daily",
        multipliers: [{ id: "half", start_minute: 300, end_minute: 330, multiplier: 0.5 }],
      }),
    });
    const mOld = capture();
    settleQuota(db, settlement("m1", 10, mOld));
    updateProvider(db, upstreamId, {
      quota: quotaPolicy({
        limit_tokens: 200,
        mode: "weekly",
        multipliers: [{ id: "double", start_minute: 300, end_minute: 330, multiplier: 2 }],
      }),
    });
    const mNext = capture();
    expect([mNext.window_id, mNext.multiplier]).toEqual([mOld.window_id, 2]);
    settleQuota(db, settlement("m2", 1, mOld));
    settleQuota(db, settlement("m3", 1, mNext));
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({
      used_tokens: 7.5,
      remaining_tokens: 192.5,
      limit_tokens: 200,
    });
    expect(getQuotaStatus(db, upstreamId, base + 30 * 60000).multiplier).toBe(1);
    updateProvider(db, upstreamId, { quota: quotaPolicy({ limit_tokens: 5 }) });
    expect(getQuotaStatus(db, upstreamId).remaining_tokens).toBe(0);
  });

  test("recalibration (future/past/downtime), disable/re-enable, and outliving provider deletion", () => {
    const old = capture();
    settleQuota(db, settlement("before", 10, old));
    updateProvider(db, upstreamId, {
      quota: quotaPolicy({ window_minutes: 120, next_reset_at: NOW + 3 * HOUR }),
    });
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({
      window_id: old.window_id,
      starts_at: NOW,
      ends_at: NOW + 3 * HOUR,
      used_tokens: 10,
    });
    vi.setSystemTime(NOW + 3 * HOUR);
    const next = capture();
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({
      starts_at: NOW + 3 * HOUR,
      ends_at: NOW + 5 * HOUR,
    });
    settleQuota(db, settlement("n1", 3, next));
    updateProvider(db, upstreamId, {
      quota: quotaPolicy({ window_minutes: 60, next_reset_at: NOW + 30 * 60000 }),
    });
    const recal = getQuotaStatus(db, upstreamId);
    expect(recal).toMatchObject({ starts_at: NOW + 2.5 * HOUR, ends_at: NOW + 3.5 * HOUR });
    expect(recal.window_id).not.toBe(next.window_id);
    settleQuota(db, settlement("l1", 2, old));
    settleQuota(db, settlement("l2", 4, next));
    expect([charged(old.window_id), charged(next.window_id), charged(recal.window_id)]).toEqual([
      12, 7, 0,
    ]);

    // Past reset after downtime doesn't manufacture intermediate windows
    const beforeCount = windowCount();
    vi.setSystemTime(NOW + 10 * HOUR);
    updateProvider(db, upstreamId, { quota: quotaPolicy({ next_reset_at: NOW + 30 * 60000 }) });
    expect(windowCount()).toBe(beforeCount + 1);
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({
      starts_at: NOW + 9.5 * HOUR,
      ends_at: NOW + 10.5 * HOUR,
    });

    // Disable -> re-enable irregular first window -> edit after advance
    updateProvider(db, upstreamId, { quota: null });
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({
      window_id: null,
      limit_tokens: null,
      remaining_tokens: null,
      multiplier: 1,
    });
    vi.setSystemTime(NOW + 10 * HOUR + 15 * 60000);
    updateProvider(db, upstreamId, { quota: quotaPolicy({ next_reset_at: NOW + 11 * HOUR }) });
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({
      starts_at: NOW + 10 * HOUR + 15 * 60000,
      ends_at: NOW + 11 * HOUR,
    });
    expect(getProvider(db, upstreamId)?.quota?.next_reset_at).toBe(NOW + 11 * HOUR);
    vi.setSystemTime(NOW + 15 * HOUR);
    updateProvider(db, upstreamId, {
      quota: { ...getProviderRecord(db, upstreamId)!.quota!, limit_tokens: 50 },
    });
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({
      starts_at: NOW + 15 * HOUR,
      ends_at: NOW + 16 * HOUR,
    });

    // Captured window outlives provider deletion
    const last = capture();
    deleteProvider(db, upstreamId);
    expect(settleQuota(db, settlement("in-flight", 9, last)).committed).toBe(true);
    expect(charged(last.window_id)).toBe(9);
    expect(() => getQuotaStatus(db, upstreamId)).toThrow("not found");
    expect(() => saveQuotaPolicy(db, upstreamId, null)).toThrow("not found");
  });

  test("distinguishes zero, absent, empty, and partial usage durably until window reset", () => {
    const locked = capture();
    settleQuota(db, {
      request_id: "zero",
      attempt_ordinal: 0,
      capture: locked,
      usage: usage(0, 0, { cache_read_tokens: 0, cache_write_tokens: 0, usage_present: true }),
    });
    expect(getQuotaStatus(db, upstreamId).usage_complete).toBe(true);
    for (const [id, u] of [
      ["absent", usage(null, null, { usage_present: false })],
      ["empty-object", usage(null, null, { usage_present: true })],
      ["partial", usage(null, 5)],
    ] as const) {
      settleQuota(db, { request_id: id, attempt_ordinal: 0, capture: locked, usage: u });
    }
    expect(
      db
        .query(
          "SELECT request_id, usage_present, usage_complete, input_tokens, weighted_debit FROM quota_settlements ORDER BY request_id",
        )
        .all(),
    ).toEqual([
      {
        request_id: "absent",
        usage_present: 0,
        usage_complete: 0,
        input_tokens: null,
        weighted_debit: 0,
      },
      {
        request_id: "empty-object",
        usage_present: 1,
        usage_complete: 0,
        input_tokens: null,
        weighted_debit: 0,
      },
      {
        request_id: "partial",
        usage_present: 1,
        usage_complete: 0,
        input_tokens: null,
        weighted_debit: 5,
      },
      {
        request_id: "zero",
        usage_present: 1,
        usage_complete: 1,
        input_tokens: 0,
        weighted_debit: 0,
      },
    ]);
    db = fixture.reopen();
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({
      healthy: true,
      usage_complete: false,
      used_tokens: 5,
    });
    vi.setSystemTime(NOW + HOUR);
    expect(getQuotaStatus(db, upstreamId).usage_complete).toBe(true);
  });
});

describe("atomic accounting failure, locking, recovery & validation", () => {
  test("rolls back failed aggregate update, handles SQLite lock, and recovers cleanly", () => {
    const input = settlement("atomic", 5);
    db.exec(
      "CREATE TRIGGER block_debit BEFORE UPDATE OF charged ON quota_windows BEGIN SELECT RAISE(ABORT, 'simulated aggregate failure'); END",
    );
    expect(settleQuota(db, input)).toMatchObject({
      committed: false,
      duplicate: false,
      weighted_debit: 5,
      error: "simulated aggregate failure",
    });
    expect([settlementCount(), charged(input.capture.window_id)]).toEqual([0, 0]);
    expect(getQuotaStatus(db, upstreamId).healthy).toBe(false);
    expect(recoverQuotaSettlements(db, upstreamId)).toBe(false);
    db.exec("DROP TRIGGER block_debit");
    expect(recoverQuotaSettlements(db, upstreamId)).toBe(true);
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({ healthy: true, used_tokens: 5 });
    expect(settleQuota(db, input)).toMatchObject({ committed: true, duplicate: true });

    // Real SQLite write lock
    const lockedInput = settlement("locked", 7);
    const other = new Database(fixture.path);
    try {
      initRouting(other);
      db.exec("PRAGMA busy_timeout = 1");
      other.exec("BEGIN IMMEDIATE");
      expect(settleQuota(db, lockedInput).committed).toBe(false);
      expect(getQuotaStatus(db, upstreamId).healthy).toBe(false);
      other.exec("ROLLBACK");
      expect(recoverQuotaSettlements(db, upstreamId)).toBe(true);
      expect(charged(lockedInput.capture.window_id)).toBe(12);
    } finally {
      other.close();
    }
  });

  test("partial recovery retains latch; enabled blocks while disabled admits without dropping recovery", () => {
    const locked = capture();
    const rule = createRoutingRule(
      db,
      ruleInput({
        default_chain: [{ upstream_id: upstreamId, model: "first" }, ...ruleInput().default_chain],
      }),
    );
    db.exec(
      "CREATE TRIGGER f1 BEFORE INSERT ON quota_settlements WHEN NEW.request_id = 'first' BEGIN SELECT RAISE(ABORT, 'f1'); END;" +
        "CREATE TRIGGER f2 BEFORE INSERT ON quota_settlements WHEN NEW.request_id = 'second' BEGIN SELECT RAISE(ABORT, 'f2'); END",
    );
    settleQuota(db, settlement("first", 5, locked));
    settleQuota(db, settlement("second", 7, locked));
    expect(settleQuota(db, settlement("unrelated", 11, locked)).committed).toBe(true);
    expect(getQuotaStatus(db, upstreamId).healthy).toBe(false);
    expect(recoverQuotaSettlements(db, "another-upstream")).toBe(true);

    const select = () =>
      selectRoutingTarget({
        rule,
        now: Date.now(),
        requested_model: "auto",
        upstreams: listProviderRecords(db),
        quota_status: new Map([[upstreamId, getQuotaStatus(db, upstreamId)]]),
      });
    expect(() => select()).toThrow(
      expect.objectContaining({ type: "quota_accounting_unavailable", status: 503 }),
    );

    db.exec("DROP TRIGGER f1");
    expect(recoverQuotaSettlements(db, upstreamId)).toBe(false);
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({ healthy: false, used_tokens: 16 });

    updateProvider(db, upstreamId, { quota: null });
    expect(recoverQuotaSettlements(db, upstreamId)).toBe(false);
    expect(select()).toMatchObject({
      upstream: { id: upstreamId },
      quota: { window_id: null, multiplier: 1 },
    });
    expect(getQuotaStatus(db, upstreamId).healthy).toBe(false);

    db.exec("DROP TRIGGER f2");
    expect(recoverQuotaSettlements(db, upstreamId)).toBe(true);
    expect(recoverQuotaSettlements(db, upstreamId)).toBe(true);
    expect(charged(locked.window_id)).toBe(23);
    expect(getQuotaStatus(db, upstreamId).healthy).toBe(true);

    settleQuota(db, {
      request_id: "disabled-absent",
      attempt_ordinal: 0,
      capture: capture(),
      usage: usage(null, null, { usage_present: false }),
    });
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({ healthy: true, usage_complete: false });
  });

  test("pending snapshots are immutable across caller mutations and reset retries", () => {
    const imm = settlement("immutable", 4);
    db.exec(
      "CREATE TRIGGER blk BEFORE INSERT ON quota_settlements BEGIN SELECT RAISE(ABORT, 'fault'); END",
    );
    settleQuota(db, imm);
    settleQuota(db, imm);
    imm.usage.input_tokens = 999;
    db.exec("DROP TRIGGER blk");
    expect(recoverQuotaSettlements(db, upstreamId)).toBe(true);
    expect(charged(imm.capture.window_id)).toBe(4);

    // Direct retry after reset uses retained snapshot despite caller mutation
    const retry = settlement("retry-after-reset", 6);
    const admitted = structuredClone(retry);
    db.exec(
      "CREATE TRIGGER blk2 BEFORE INSERT ON quota_settlements BEGIN SELECT RAISE(ABORT, 'fault'); END",
    );
    expect(settleQuota(db, retry).committed).toBe(false);
    vi.setSystemTime(NOW + HOUR);
    const current = capture();
    retry.capture = { ...current, multiplier: 2 };
    retry.usage.input_tokens = 999;
    db.exec("DROP TRIGGER blk2");
    expect(settleQuota(db, retry)).toMatchObject({ committed: true, weighted_debit: 6 });
    expect([charged(admitted.capture.window_id), charged(current.window_id)]).toEqual([10, 0]);
    expect(
      db
        .query(
          "SELECT window_id, captured_at, multiplier, input_tokens FROM quota_settlements WHERE request_id = ?",
        )
        .get(retry.request_id),
    ).toEqual({
      window_id: admitted.capture.window_id,
      captured_at: NOW,
      multiplier: 1,
      input_tokens: 6,
    });
    expect(getQuotaStatus(db, upstreamId).healthy).toBe(true);
  });

  test("unreadable ledger, corrupt window, wrong upstream, and invalid inputs fail closed", () => {
    db.exec("ALTER TABLE quota_settlements RENAME TO hidden_settlements");
    updateProvider(db, upstreamId, { quota: null });
    expect(getQuotaStatus(db, upstreamId)).toMatchObject({ healthy: false, usage_complete: false });
    db.exec("ALTER TABLE hidden_settlements RENAME TO quota_settlements");
    updateProvider(db, upstreamId, { quota: quotaPolicy() });
    db.exec("PRAGMA ignore_check_constraints = ON");
    db.query("UPDATE quota_windows SET ends_at = starts_at").run();
    expect(getQuotaStatus(db, upstreamId).healthy).toBe(false);
    expect(() => saveQuotaPolicy(db, upstreamId, quotaPolicy({ limit_tokens: 200 }))).toThrow(
      "Invalid stored quota window",
    );
    db.exec("PRAGMA ignore_check_constraints = OFF");
    db.query("UPDATE providers SET quota_window_id = 'nonexistent' WHERE id = ?").run(upstreamId);
    expect(getQuotaStatus(db, upstreamId).healthy).toBe(false);

    // Fresh provider for mismatch & input validation
    const fresh = createProvider(db, providerInput({ name: "Fresh", quota: quotaPolicy() })).id;
    const mismatch = settlement("wrong-upstream", 10, capture(fresh));
    mismatch.capture.upstream_id = "different";
    expect(settleQuota(db, mismatch)).toMatchObject({
      committed: false,
      error: "Captured quota window is unavailable",
    });

    expect(recoverQuotaSettlements(db, fresh)).toBe(true);
    for (const invalid of [
      { request_id: "" },
      { attempt_ordinal: -1 },
      { attempt_ordinal: 0.5 },
      { capture: { ...capture(fresh), upstream_id: "" } },
      { capture: { ...capture(fresh), captured_at: Number.NaN } },
      { capture: { ...capture(fresh), multiplier: 0 } },
      { capture: { ...capture(fresh), multiplier: Number.POSITIVE_INFINITY } },
      { usage: usage(-1) },
      { usage: usage(Number.NaN) },
      { usage: usage(Number.POSITIVE_INFINITY) },
      { usage: usage(Number.MAX_VALUE), capture: { ...capture(fresh), multiplier: 2 } },
    ]) {
      expect(() =>
        settleQuota(db, { ...settlement("inv", 1, capture(fresh)), ...invalid }),
      ).toThrow();
    }
    expect(settlementCount()).toBe(0);
    expect(getQuotaStatus(db, fresh).healthy).toBe(true);
  });
});
