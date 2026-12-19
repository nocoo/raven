import { Database } from "bun:sqlite";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { initDatabase, insertRequest, type RequestRecord } from "../../src/db/requests.ts";
import { createAnalyticsRoute } from "../../src/routes/analytics";

let db: Database;
const app = () => new Hono().route("/api", createAnalyticsRoute(db));

function makeRecord(overrides: Partial<RequestRecord> = {}): RequestRecord {
  return {
    id: `01J${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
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

function seedDb() {
  insertRequest(
    db,
    makeRecord({ model: "claude-sonnet-4", latency_ms: 100, input_tokens: 50, output_tokens: 25 }),
  );
  insertRequest(
    db,
    makeRecord({ model: "claude-sonnet-4", latency_ms: 200, input_tokens: 100, output_tokens: 50 }),
  );
  insertRequest(
    db,
    makeRecord({ model: "gpt-4o", latency_ms: 150, input_tokens: 80, output_tokens: 40 }),
  );
  insertRequest(
    db,
    makeRecord({
      model: "gpt-4o",
      status: "error",
      status_code: 429,
      latency_ms: 50,
      input_tokens: 0,
      output_tokens: 0,
    }),
  );
}

beforeEach(() => {
  db = new Database(":memory:");
  initDatabase(db);
});
afterEach(() => db.close());

describe("analytics stats endpoints", () => {
  test("summary, breakdown, percentiles, timeseries & timeseries-group query contracts", async () => {
    seedDb();
    const a = app();

    // Missing/bad params -> 400
    for (const url of [
      "/api/stats/timeseries-group",
      "/api/stats/breakdown",
      "/api/stats/percentiles",
      "/api/stats/percentiles?metric=nonexistent",
    ]) {
      expect((await a.request(url)).status).toBe(400);
    }

    // Summary & filter
    expect(await (await a.request("/api/stats/summary")).json()).toMatchObject({
      total_requests: 4,
      total_tokens: 345,
      total_input_tokens: 230,
      total_output_tokens: 115,
      error_count: 1,
      error_rate: 0.25,
      stream_count: 0,
      sync_count: 4,
    });
    expect(await (await a.request("/api/stats/summary?model=gpt-4o")).json()).toMatchObject({
      total_requests: 2,
      error_count: 1,
      error_rate: 0.5,
    });

    // Breakdown sorts (count, error_rate, p95_latency_ms, avg_ttft_ms) + limit + filter
    const byModel = await (
      await a.request("/api/stats/breakdown?by=model&order=asc&sort=unsupported&limit=bad")
    ).json();
    expect(byModel).toHaveLength(2);
    expect(byModel[0]).toMatchObject({ count: 2 });
    expect(await (await a.request("/api/stats/breakdown?by=model&limit=1")).json()).toHaveLength(1);
    expect(
      await (await a.request("/api/stats/breakdown?by=status&model=gpt-4o")).json(),
    ).toHaveLength(2);
    const byErr = await (
      await a.request("/api/stats/breakdown?by=model&sort=error_rate&order=desc")
    ).json();
    expect(byErr[0]).toMatchObject({ key: "gpt-4o", error_rate: 0.5 });
    for (const sort of ["p95_latency_ms", "avg_ttft_ms"]) {
      const rows = await (
        await a.request(`/api/stats/breakdown?by=model&sort=${sort}&order=desc`)
      ).json();
      expect(rows).toHaveLength(2);
    }

    // Percentiles
    expect(
      await (await a.request("/api/stats/percentiles?metric=latency_ms")).json(),
    ).toMatchObject({
      count: 4,
      p50: expect.any(Number),
      p95: expect.any(Number),
      p99: expect.any(Number),
    });
    expect(
      (await (await a.request("/api/stats/percentiles?metric=latency_ms&model=gpt-4o")).json())
        .count,
    ).toBe(2);

    // Timeseries & timeseries-group
    expect((await (await a.request("/api/stats/timeseries")).json()).length).toBeGreaterThan(0);
    for (const url of [
      "/api/stats/timeseries-group?by=model&from=1&interval=minute&limit=bad",
      "/api/stats/timeseries-group?by=model&range=7d&limit=2",
    ]) {
      const body = await (await a.request(url)).json();
      expect(body.keys.sort()).toEqual(["claude-sonnet-4", "gpt-4o"]);
      expect(body.points.length).toBeGreaterThan(0);
    }
  });

  test("timeseries honors explicit multi-day from/to and range=1h windows", async () => {
    const now = Date.now();
    insertRequest(db, makeRecord({ timestamp: now - 2 * 86_400_000, model: "old" }));
    insertRequest(db, makeRecord({ timestamp: now - 30 * 60_000, model: "new" }));

    const wide = (await (
      await app().request(
        `/api/stats/timeseries?interval=day&from=${now - 3 * 86_400_000}&to=${now}`,
      )
    ).json()) as Array<{ count: number }>;
    expect(wide.reduce((s, b) => s + b.count, 0)).toBe(2);

    const recent = (await (
      await app().request("/api/stats/timeseries?interval=minute&range=1h")
    ).json()) as Array<{ count: number }>;
    expect(recent.reduce((s, b) => s + b.count, 0)).toBe(1);
  });
});

describe("GET /api/requests and key_id/protocol_mode surface", () => {
  test("filters, sorts, paginates by cursor, and validates query params", async () => {
    seedDb();
    const a = app();
    expect((await a.request("/api/requests?limit=foo")).status).toBe(400);
    expect((await a.request("/api/requests?offset=bar")).status).toBe(400);

    expect((await (await a.request("/api/requests?model=gpt-4o")).json()).data).toHaveLength(2);
    expect((await (await a.request("/api/requests?status=error")).json()).data).toHaveLength(1);
    expect((await (await a.request("/api/requests?has_error=true")).json()).data).toHaveLength(1);
    const byLat = await (await a.request("/api/requests?sort=latency_ms&order=desc")).json();
    expect(byLat.total).toBe(4);
    expect(byLat.data[0].latency_ms).toBeGreaterThanOrEqual(byLat.data[1].latency_ms);

    // Cursor pagination + strategy/ttft_ms/from-to filters
    for (let i = 0; i < 6; i++) {
      insertRequest(
        db,
        makeRecord({
          timestamp: 1000 + i,
          strategy: i === 0 ? "copilot-openai-direct" : "copilot-native",
          ttft_ms: (i + 1) * 100,
        }),
      );
    }
    const p1 = await (await a.request("/api/requests?limit=3&sort=timestamp&order=desc")).json();
    expect(p1.has_more).toBe(true);
    const p2 = await (
      await a.request(`/api/requests?limit=3&sort=timestamp&order=desc&cursor=${p1.next_cursor}`)
    ).json();
    const ids1 = new Set(p1.data.map((r: { id: string }) => r.id));
    expect(p2.data.every((r: { id: string }) => !ids1.has(r.id))).toBe(true);
    expect(
      (await (await a.request("/api/requests?strategy=copilot-openai-direct")).json()).data,
    ).toHaveLength(1);
    expect((await (await a.request("/api/requests?from=1001&to=1003")).json()).data).toHaveLength(
      3,
    );
    expect(
      (await (await a.request("/api/requests?sort=ttft_ms&order=desc")).json()).data[0].ttft_ms,
    ).toBe(600);
  });

  test("key_id and protocol_mode separation, legacy rows, summary conservation, and combined drilldown", async () => {
    insertRequest(
      db,
      makeRecord({
        id: "k1a",
        account_name: "cc",
        api_key_id: "K1",
        strategy: "copilot-native",
        timestamp: 2000,
      }),
    );
    insertRequest(
      db,
      makeRecord({
        id: "k1b",
        account_name: "cc",
        api_key_id: "K1",
        strategy: "copilot-translated",
        model: "gpt-4o",
        timestamp: 3000,
      }),
    );
    insertRequest(
      db,
      makeRecord({
        id: "k2",
        account_name: "cc",
        api_key_id: "K2",
        strategy: "copilot-openai-direct",
        client_format: "openai",
        model: "gpt-5-mini",
        timestamp: 4000,
      }),
    );
    insertRequest(
      db,
      makeRecord({
        id: "legacy",
        account_name: "cc",
        api_key_id: "",
        strategy: "",
        timestamp: 1000,
      }),
    );
    insertRequest(
      db,
      makeRecord({
        id: "st",
        account_name: "cc",
        api_key_id: "K1",
        routing_path: "native",
        server_tools_used: 1,
        timestamp: 5000,
      }),
    );

    const a = app();
    const rows = (await (await a.request("/api/requests?sort=timestamp&order=asc")).json())
      .data as Array<{
      id: string;
      key_id: string;
      protocol_mode: string;
      server_tools_used: number;
    }>;
    expect(
      Object.fromEntries(rows.map((r) => [r.id, [r.key_id, r.protocol_mode, r.server_tools_used]])),
    ).toEqual({
      legacy: ["legacy:cc", "unknown", 0],
      k1a: ["K1", "native", 0],
      k1b: ["K1", "translated", 0],
      k2: ["K2", "native", 0],
      st: ["K1", "native", 1],
    });

    const byKey = (await (await a.request("/api/stats/breakdown?by=key_id")).json()) as Array<{
      key: string;
      count: number;
      account_name: string;
    }>;
    expect(byKey.find((e) => e.key === "K1")).toMatchObject({ count: 3, account_name: "cc" });
    expect(byKey.find((e) => e.key === "K2")).toMatchObject({ count: 1, account_name: "cc" });
    expect(byKey.find((e) => e.key === "legacy:cc")).toMatchObject({
      count: 1,
      account_name: "cc",
    });

    expect(await (await a.request("/api/stats/summary")).json()).toMatchObject({
      total_requests: 5,
      native_count: 3,
      translated_count: 1,
      unknown_count: 1,
    });
    const tg = await (
      await a.request("/api/stats/timeseries-group?by=protocol_mode&from=0")
    ).json();
    expect(tg.keys.sort()).toEqual(["native", "translated", "unknown"]);

    const drill = await (
      await a.request(
        "/api/requests?key_id=K1&model=claude-sonnet-4&protocol_mode=native&from=1500",
      )
    ).json();
    expect(drill.data.map((r: { id: string }) => r.id).sort()).toEqual(["k1a", "st"]);
    const leg = await (await a.request("/api/requests?key_id=legacy:cc")).json();
    expect(leg.data.map((r: { id: string }) => r.id)).toEqual(["legacy"]);
  });
});
