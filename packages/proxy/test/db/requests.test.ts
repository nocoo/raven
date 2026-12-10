import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  initDatabase,
  insertRequest,
  PROTOCOL_MODE_EXPR,
  queryBreakdown,
  queryGroupedTimeseries,
  queryPercentiles,
  queryRequests,
  querySummary,
  queryTimeseries,
  type RequestRecord,
} from "../../src/db/requests.ts";

let seq = 0;
function makeRecord(overrides: Partial<RequestRecord> = {}): RequestRecord {
  return {
    id: `req_${String(++seq).padStart(6, "0")}`,
    timestamp: Date.now(),
    path: "/v1/messages",
    client_format: "anthropic",
    model: "claude-sonnet-4",
    resolved_model: "claude-sonnet-4",
    stream: 0,
    input_tokens: 100,
    output_tokens: 50,
    latency_ms: 1200,
    ttft_ms: null,
    status: "success",
    status_code: 200,
    upstream_status: 200,
    error_message: null,
    account_name: "default",
    api_key_id: "",
    session_id: "",
    client_name: "",
    client_version: null,
    processing_ms: null,
    strategy: "",
    upstream: "",
    upstream_format: "",
    translated_model: "",
    copilot_model: "",
    routing_path: "",
    stop_reason: "",
    tool_call_count: 0,
    server_tools_used: 0,
    cache_read_tokens: null,
    cache_write_tokens: null,
    ...overrides,
  };
}

function stableHourTimestamp(now = Date.now()): number {
  const hourMs = 3_600_000;
  return Math.max(now, Math.floor(now / hourMs) * hourMs + 1000);
}

let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  initDatabase(db);
});
afterEach(() => db.close());

describe("initDatabase & insertRequest", () => {
  test("creates schema, indexes, WAL/memory mode, and is idempotent", () => {
    expect(
      db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='requests'").all(),
    ).toHaveLength(1);
    const mode = db.query("PRAGMA journal_mode").get() as { journal_mode: string };
    expect(["wal", "memory"]).toContain(mode.journal_mode);
    const indexes = (
      db
        .query("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_requests_%'")
        .all() as Array<{ name: string }>
    ).map((i) => i.name);
    for (const name of [
      "idx_requests_timestamp",
      "idx_requests_model",
      "idx_requests_status",
      "idx_requests_latency",
      "idx_requests_total_tokens",
    ]) {
      expect(indexes).toContain(name);
    }
    expect(() => initDatabase(db)).not.toThrow();
  });

  test.each([new Error("fixture migration denied"), "fixture migration denied"])(
    "rethrows non-duplicate migration failure: %#",
    (failure) => {
      const failingDb = {
        exec(sql: string) {
          if (sql.startsWith("ALTER TABLE")) throw failure;
        },
        query: () => ({ all: () => [] }),
      } as unknown as Database;
      let caught: unknown;
      try {
        initDatabase(failingDb);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBe(failure);
    },
  );

  test("computes total_tokens for present and null token fields", () => {
    insertRequest(db, makeRecord({ id: "t1", input_tokens: 100, output_tokens: 50 }));
    insertRequest(db, makeRecord({ id: "t2", input_tokens: null, output_tokens: null }));
    const rows = db.query("SELECT id, total_tokens FROM requests ORDER BY id").all();
    expect(rows).toEqual([
      { id: "t1", total_tokens: 150 },
      { id: "t2", total_tokens: 0 },
    ]);
  });
});

describe("querySummary", () => {
  test("returns zeros on empty db", () => {
    expect(querySummary(db, "", [])).toMatchObject({
      total_requests: 0,
      error_rate: 0,
      avg_ttft_ms: null,
      avg_processing_ms: null,
      native_count: 0,
      translated_count: 0,
      unknown_count: 0,
    });
  });

  test("aggregates stats, cache/observed tokens, protocol_mode conservation, and WHERE filters", () => {
    insertRequest(
      db,
      makeRecord({
        model: "claude-3",
        strategy: "copilot-native",
        input_tokens: 100,
        output_tokens: 50,
        cache_read_tokens: 400,
        cache_write_tokens: 20,
        latency_ms: 200,
        stream: 1,
        ttft_ms: 80,
      }),
    );
    insertRequest(
      db,
      makeRecord({
        model: "gpt-4o",
        strategy: "copilot-translated",
        translated_model: "gpt-4o",
        input_tokens: 200,
        output_tokens: 100,
        cache_read_tokens: 600,
        cache_write_tokens: null,
        latency_ms: 400,
        stream: 0,
      }),
    );
    insertRequest(
      db,
      makeRecord({
        model: "gpt-4o",
        strategy: "",
        status: "error",
        input_tokens: 50,
        output_tokens: 0,
        cache_read_tokens: null,
        cache_write_tokens: null,
        latency_ms: 50,
        stream: 0,
      }),
    );

    const all = querySummary(db, "", []);
    expect(all).toMatchObject({
      total_requests: 3,
      total_tokens: 500,
      total_input_tokens: 350,
      total_observed_input_tokens: 300,
      total_output_tokens: 150,
      total_cache_read_tokens: 1000,
      total_cache_write_tokens: 20,
      error_count: 1,
      avg_ttft_ms: 80,
      stream_count: 1,
      sync_count: 2,
      native_count: 1,
      translated_count: 1,
      unknown_count: 1,
    });
    expect(all.error_rate).toBeCloseTo(1 / 3);
    expect(all.native_count + all.translated_count + all.unknown_count).toBe(all.total_requests);

    const filtered = querySummary(db, "WHERE model = ?", ["claude-3"]);
    expect(filtered).toMatchObject({ total_requests: 1, total_input_tokens: 100 });
  });
});

describe("queryTimeseries", () => {
  test("aggregates extended fields, cancelled status, cache/observed tokens, WHERE, and hour boundaries", () => {
    const hourMs = 3_600_000;
    const now = stableHourTimestamp(Math.floor(Date.now() / hourMs) * hourMs + 200);
    insertRequest(db, makeRecord({ timestamp: now - hourMs, latency_ms: 300 }));
    insertRequest(
      db,
      makeRecord({
        timestamp: now,
        model: "claude-3",
        latency_ms: 100,
        stream: 1,
        ttft_ms: 50,
        input_tokens: 30,
        cache_read_tokens: 400,
        cache_write_tokens: 20,
        status: "success",
        status_code: 200,
      }),
    );
    insertRequest(
      db,
      makeRecord({
        timestamp: now - 500,
        model: "gpt-4o",
        latency_ms: 200,
        stream: 0,
        input_tokens: 70,
        cache_read_tokens: null,
        cache_write_tokens: null,
        status: "error",
        status_code: 429,
      }),
    );
    insertRequest(
      db,
      makeRecord({
        timestamp: now - 800,
        model: "gpt-4o",
        latency_ms: 150,
        stream: 0,
        input_tokens: 0,
        cache_read_tokens: 150,
        cache_write_tokens: null,
        status: "cancelled",
        status_code: 499,
      }),
    );

    const res = queryTimeseries(db, "hour", "24h");
    expect(res.length).toBeGreaterThanOrEqual(2);
    const bucket = res.at(-1)!;
    expect(bucket).toMatchObject({
      count: 3,
      success_count: 1,
      error_count: 1,
      stream_count: 1,
      sync_count: 2,
      avg_ttft_ms: 50,
      p95_ttft_ms: 50,
      input_tokens: 100,
      observed_input_tokens: 30,
      cache_read_tokens: 550,
      cache_write_tokens: 20,
    });
    expect(bucket.status_codes["200"]).toBe(1);
    expect(bucket.status_codes["429"]).toBe(1);
    expect(bucket.p95_latency_ms).toBeGreaterThanOrEqual(0);
    expect(bucket.p99_latency_ms).toBeGreaterThanOrEqual(0);

    const filtered = queryTimeseries(db, "hour", "24h", "WHERE model = ?", ["claude-3"]);
    expect(filtered.at(-1)?.count).toBe(1);
  });

  test.each([
    ["minute", "30m"],
    ["5min", "1h"],
    ["hour", "7d"],
    ["day", "7d"],
    ["unknown", "24h"],
    ["hour", "invalid"],
  ])("supports interval=%s range=%s", (interval, range) => {
    insertRequest(db, makeRecord({ timestamp: Date.now(), latency_ms: 100 }));
    expect(queryTimeseries(db, interval, range).length).toBeGreaterThanOrEqual(1);
  });
});

describe("queryGroupedTimeseries", () => {
  test("stacks series, labels empty, merges overflow into Others, and handles unknown dimensions", () => {
    const now = stableHourTimestamp();
    for (const account_name of ["a", "a", "a", "", "", "b", "c"]) {
      insertRequest(db, makeRecord({ timestamp: now, account_name }));
    }
    const overflow = queryGroupedTimeseries(db, "account_name", "hour", "24h", "", [], 2);
    expect(overflow.keys).toEqual(["a", "(empty)", "Others"]);
    expect(overflow.points[0]).toMatchObject({ a: 3, "(empty)": 2, Others: 2 });
    expect(queryGroupedTimeseries(db, "not_a_column", "hour", "24h")).toEqual({
      keys: [],
      points: [],
    });
  });

  test("applies WHERE with and without implicit range, and groups by key_id & protocol_mode", () => {
    const now = stableHourTimestamp();
    insertRequest(
      db,
      makeRecord({
        timestamp: now,
        account_name: "keep",
        api_key_id: "K1",
        model: "claude-sonnet-4",
        strategy: "copilot-native",
      }),
    );
    insertRequest(
      db,
      makeRecord({
        timestamp: now,
        account_name: "keep",
        api_key_id: "K1",
        model: "gpt-4o",
        strategy: "copilot-translated",
        translated_model: "gpt-4o",
      }),
    );
    insertRequest(
      db,
      makeRecord({
        timestamp: now,
        account_name: "drop",
        api_key_id: "K2",
        model: "gpt-4o",
        strategy: "",
      }),
    );

    expect(
      queryGroupedTimeseries(db, "account_name", "hour", "24h", "WHERE model = ?", [
        "claude-sonnet-4",
      ]).keys,
    ).toEqual(["keep"]);
    expect(queryGroupedTimeseries(db, "account_name", "hour", undefined).keys).toEqual([
      "keep",
      "drop",
    ]);
    expect(
      queryGroupedTimeseries(db, "account_name", "hour", undefined, "WHERE model = ?", [
        "claude-sonnet-4",
      ]).keys,
    ).toEqual(["keep"]);

    const byKey = queryGroupedTimeseries(db, "key_id", "hour", "24h");
    expect(byKey.points.at(-1)).toMatchObject({ K1: 2, K2: 1 });
    expect(queryGroupedTimeseries(db, "protocol_mode", "hour", "24h").keys.sort()).toEqual([
      "native",
      "translated",
      "unknown",
    ]);
  });
});

describe("queryBreakdown", () => {
  test("groups, sorts (avg/p95/cache), filters, limits, and exposes session & cache stats", () => {
    insertRequest(
      db,
      makeRecord({
        model: "claude-3",
        latency_ms: 100,
        input_tokens: 30,
        cache_read_tokens: 400,
        cache_write_tokens: 20,
        session_id: "s1",
        client_name: "vscode",
        account_name: "default",
      }),
    );
    insertRequest(
      db,
      makeRecord({
        model: "claude-3",
        latency_ms: 200,
        input_tokens: 70,
        cache_read_tokens: null,
        cache_write_tokens: null,
        status: "error",
        session_id: "s1",
        client_name: "vscode",
        account_name: "default",
      }),
    );
    insertRequest(
      db,
      makeRecord({
        model: "gpt-4o",
        latency_ms: 500,
        cache_read_tokens: 900,
        cache_write_tokens: 5,
      }),
    );

    const byModel = queryBreakdown(db, { by: "model" });
    expect(byModel[0]).toMatchObject({
      key: "claude-3",
      count: 2,
      error_count: 1,
      input_tokens: 100,
      observed_input_tokens: 30,
      cache_read_tokens: 400,
      cache_write_tokens: 20,
    });
    expect(byModel[0]!.error_rate).toBeCloseTo(0.5);
    expect(byModel[0]!.first_seen).toBeLessThanOrEqual(byModel[0]!.last_seen);

    expect(queryBreakdown(db, { by: "nonexistent" })).toEqual([]);
    expect(queryBreakdown(db, { by: "model", sort: "avg_latency_ms", order: "desc" })[0]!.key).toBe(
      "gpt-4o",
    );
    expect(
      queryBreakdown(db, { by: "model", sort: "p95_latency_ms", order: "asc" }).map((r) => r.key),
    ).toEqual(["claude-3", "gpt-4o"]);
    expect(queryBreakdown(db, { by: "model", sort: "cache_read_tokens" })[0]!.key).toBe("gpt-4o");
    expect(queryBreakdown(db, { by: "model", limit: 1 })).toHaveLength(1);
    expect(
      queryBreakdown(db, { by: "model", whereClause: "WHERE status = ?", bindings: ["error"] }).map(
        (r) => r.key,
      ),
    ).toEqual(["claude-3"]);
    expect(queryBreakdown(db, { by: "session_id" })[0]).toMatchObject({
      client_name: "vscode",
      account_name: "default",
    });
  });

  test("groups by key_id (separating same-name and legacy) and protocol_mode", () => {
    insertRequest(
      db,
      makeRecord({ account_name: "dup", api_key_id: "K1", strategy: "copilot-native" }),
    );
    insertRequest(
      db,
      makeRecord({ account_name: "dup", api_key_id: "K1", strategy: "copilot-chat-via-responses" }),
    );
    insertRequest(db, makeRecord({ account_name: "dup", api_key_id: "K2", strategy: "" }));
    insertRequest(db, makeRecord({ account_name: "dup", api_key_id: "", strategy: "" }));

    const byKey = queryBreakdown(db, { by: "key_id", limit: 10 });
    expect(byKey.map((e) => [e.key, e.count, e.account_name])).toEqual(
      expect.arrayContaining([
        ["K1", 2, "dup"],
        ["K2", 1, "dup"],
        ["legacy:dup", 1, "dup"],
      ]),
    );

    const byPm = queryBreakdown(db, { by: "protocol_mode" });
    expect(byPm).toHaveLength(3);
    for (const e of byPm) {
      expect(e.native_count + e.translated_count + e.unknown_count).toBe(e.count);
    }
    expect(byPm.find((e) => e.key === "unknown")!.count).toBe(2);
  });
});

describe("queryPercentiles", () => {
  test("computes distribution, excludes nulls, respects WHERE, and handles empty/invalid", () => {
    expect(queryPercentiles(db, "nonexistent")).toBeNull();
    expect(queryPercentiles(db, "latency_ms")).toMatchObject({ count: 0, p50: 0 });

    for (let i = 1; i <= 100; i++) {
      insertRequest(
        db,
        makeRecord({
          model: i <= 2 ? "a" : "b",
          latency_ms: i * 10,
          ttft_ms: i <= 2 ? i * 100 : null,
        }),
      );
    }
    expect(queryPercentiles(db, "latency_ms")).toMatchObject({
      count: 100,
      min: 10,
      max: 1000,
      p50: 500,
      p95: 950,
      p99: 990,
    });
    expect(queryPercentiles(db, "ttft_ms")).toMatchObject({ count: 2, min: 100, max: 200 });
    expect(queryPercentiles(db, "latency_ms", "WHERE model = ?", ["a"])).toMatchObject({
      count: 2,
      max: 20,
    });
  });
});

describe("queryRequests", () => {
  test("filters, sorts, derives key_id, caps limit, and paginates by cursor (desc/asc) & offset", () => {
    for (let i = 0; i < 5; i++) {
      insertRequest(
        db,
        makeRecord({
          id: `r${i}`,
          timestamp: 1000 + i,
          latency_ms: (i + 1) * 100,
          model: i === 0 ? "gpt-4o" : "claude-sonnet-4",
          status: i === 1 ? "error" : "success",
          client_format: i === 2 ? "openai" : "anthropic",
          account_name: "bob",
          api_key_id: i === 0 ? "K7" : "",
        }),
      );
    }

    expect(queryRequests(db).data.map((r) => r.id)).toEqual(["r4", "r3", "r2", "r1", "r0"]);
    expect(queryRequests(db, { model: "gpt-4o" }).data[0]).toMatchObject({
      id: "r0",
      key_id: "K7",
    });
    expect(queryRequests(db, { status: "error" }).data[0]).toMatchObject({
      id: "r1",
      key_id: "legacy:bob",
    });
    expect(queryRequests(db, { format: "openai" }).data.map((r) => r.id)).toEqual(["r2"]);
    expect(queryRequests(db, { limit: 999 }).data.length).toBeLessThanOrEqual(200);

    const p1 = queryRequests(db, { sort: "timestamp", order: "desc", limit: 2 });
    expect(p1.has_more).toBe(true);
    const p2 = queryRequests(db, {
      sort: "timestamp",
      order: "desc",
      limit: 2,
      cursor: p1.next_cursor!,
    });
    expect(p2.data.map((r) => r.id)).toEqual(["r2", "r1"]);

    const asc = queryRequests(db, {
      model: null,
      status: null,
      format: null,
      sort: "timestamp",
      order: "asc",
      cursor: "r3",
      offset: null,
      limit: 10,
    });
    expect(asc.data.map((r) => r.id)).toEqual(["r4"]);

    const o1 = queryRequests(db, { sort: "latency_ms", order: "desc", limit: 2, offset: 0 });
    const o2 = queryRequests(db, { sort: "latency_ms", order: "desc", limit: 2, offset: 2 });
    expect(o1).toMatchObject({ total: 5, has_more: true });
    expect(o2.data[0]!.latency_ms).toBeLessThan(o1.data[1]!.latency_ms);
  });
});

describe("PROTOCOL_MODE_EXPR classification", () => {
  test.each<[Partial<RequestRecord>, string]>([
    [{ strategy: "copilot-native" }, "native"],
    [{ strategy: "copilot-systemone" }, "native"],
    [{ strategy: "copilot-decisions" }, "native"],
    [{ strategy: "copilot-images" }, "native"],
    [{ strategy: "copilot-openai-direct", client_format: "openai" }, "native"],
    [{ strategy: "copilot-responses", client_format: "responses" }, "native"],
    [{ strategy: "custom-anthropic", client_format: "anthropic" }, "native"],
    [{ strategy: "custom-openai", client_format: "openai", translated_model: "" }, "native"],
    [{ strategy: "copilot-translated", translated_model: "gpt-4o" }, "translated"],
    [{ strategy: "copilot-chat-via-responses", client_format: "openai" }, "translated"],
    [
      { strategy: "custom-openai", client_format: "anthropic", translated_model: "gpt-5-mini" },
      "translated",
    ],
    [{ strategy: "custom-openai", client_format: "anthropic", translated_model: "" }, "unknown"],
    [
      { strategy: "custom-openai", client_format: "openai", translated_model: "gpt-5-mini" },
      "unknown",
    ],
    [{ strategy: "custom-openai", client_format: "", translated_model: "gpt-5-mini" }, "unknown"],
    [{ strategy: "", routing_path: "native", server_tools_used: 1 }, "native"],
    [{ strategy: "", routing_path: "translated", server_tools_used: 1 }, "translated"],
    [{ strategy: "", routing_path: "", server_tools_used: 1 }, "unknown"],
    [{ strategy: "", routing_path: "", path: "/v1/models" }, "unknown"],
  ])("classifies %j as %s", (overrides, expected) => {
    const rec = makeRecord(overrides);
    insertRequest(db, rec);
    const row = db
      .query(`SELECT ${PROTOCOL_MODE_EXPR} as pm FROM requests WHERE id = ?`)
      .get(rec.id) as { pm: string };
    expect(row.pm).toBe(expected);
  });
});
