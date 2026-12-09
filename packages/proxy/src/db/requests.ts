import type { Database, SQLQueryBindings } from "bun:sqlite";
import type {
  BreakdownEntry,
  GroupedTimeseriesResult,
  PercentilesResult,
  ProtocolMode,
  QueryResult,
  RequestRecord,
  RequestRow,
  SummaryResult,
  TimeseriesBucket,
} from "../core/api-types";
import type { RequestRoutingDetails } from "../core/request-log";

export type {
  BreakdownEntry,
  GroupedTimeseriesResult,
  PercentilesResult,
  ProtocolMode,
  QueryResult,
  RequestRecord,
  RequestRow,
  SummaryResult,
  TimeseriesBucket,
};

export interface QueryParams {
  model?: string | null;
  status?: string | null;
  format?: string | null;
  sort?:
    | "timestamp"
    | "latency_ms"
    | "total_tokens"
    | "ttft_ms"
    | "processing_ms"
    | "input_tokens"
    | "output_tokens"
    | null
    | undefined;
  order?: "asc" | "desc" | null | undefined;
  cursor?: string | null | undefined;
  offset?: number | null | undefined;
  limit?: number | null | undefined;
  extraWhere?: string | undefined;
  extraBindings?: unknown[] | undefined;
}

export interface BreakdownParams {
  by: string;
  whereClause?: string | undefined;
  bindings?: SQLQueryBindings[] | undefined;
  sort?: string | undefined;
  order?: "asc" | "desc" | undefined;
  limit?: number | undefined;
}

export const KEY_ID_EXPR = `COALESCE(NULLIF(api_key_id, ''), 'legacy:' || account_name)`;

export const PROTOCOL_MODE_EXPR = `CASE
  WHEN strategy IN ('copilot-translated', 'copilot-chat-via-responses') THEN 'translated'
  WHEN strategy = 'protocol-converted' AND client_format = upstream_format THEN 'native'
  WHEN strategy = 'protocol-converted' AND client_format != upstream_format THEN 'translated'
  WHEN strategy IN ('copilot-native', 'copilot-openai-direct', 'copilot-responses', 'copilot-systemone', 'copilot-decisions', 'copilot-images', 'custom-anthropic') THEN 'native'
  WHEN strategy = 'custom-openai' AND client_format = 'anthropic' AND translated_model != '' THEN 'translated'
  WHEN strategy = 'custom-openai' AND client_format = 'openai' AND translated_model = '' THEN 'native'
  WHEN strategy = '' AND routing_path IN ('native', 'translated') THEN routing_path
  ELSE 'unknown'
END`;

const EXTRA_COLUMNS: [string, string][] = [
  ["client_ip", "TEXT"],
  ["peer_ip", "TEXT"],
  ["ip_source", "TEXT"],
  ["session_id", "TEXT NOT NULL DEFAULT ''"],
  ["client_name", "TEXT NOT NULL DEFAULT ''"],
  ["client_version", "TEXT"],
  ["processing_ms", "INTEGER"],
  ["strategy", "TEXT NOT NULL DEFAULT ''"],
  ["upstream", "TEXT NOT NULL DEFAULT ''"],
  ["upstream_format", "TEXT NOT NULL DEFAULT ''"],
  ["translated_model", "TEXT NOT NULL DEFAULT ''"],
  ["copilot_model", "TEXT NOT NULL DEFAULT ''"],
  ["routing_path", "TEXT NOT NULL DEFAULT ''"],
  ["stop_reason", "TEXT NOT NULL DEFAULT ''"],
  ["tool_call_count", "INTEGER NOT NULL DEFAULT 0"],
  ["cache_read_tokens", "INTEGER"],
  ["cache_write_tokens", "INTEGER"],
  ["api_key_id", "TEXT NOT NULL DEFAULT ''"],
  ["server_tools_used", "INTEGER NOT NULL DEFAULT 0"],
  ["routing_details", "TEXT"],
];

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  timestamp INTEGER NOT NULL,
  path TEXT NOT NULL,
  client_format TEXT NOT NULL,
  model TEXT NOT NULL,
  resolved_model TEXT,
  stream INTEGER NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER GENERATED ALWAYS AS (COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)) STORED,
  latency_ms INTEGER NOT NULL,
  ttft_ms INTEGER,
  status TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  upstream_status INTEGER,
  error_message TEXT,
  account_name TEXT NOT NULL DEFAULT 'default',
  ${EXTRA_COLUMNS.map(([col, def]) => `${col} ${def}`).join(",\n  ")}
);`;

const CREATE_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_requests_timestamp ON requests(timestamp);
CREATE INDEX IF NOT EXISTS idx_requests_model ON requests(model);
CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status);
CREATE INDEX IF NOT EXISTS idx_requests_latency ON requests(latency_ms);
CREATE INDEX IF NOT EXISTS idx_requests_total_tokens ON requests(total_tokens);
CREATE INDEX IF NOT EXISTS idx_requests_key_ip_time ON requests(api_key_id, client_ip, timestamp);
CREATE INDEX IF NOT EXISTS idx_requests_session_id ON requests(session_id);
CREATE INDEX IF NOT EXISTS idx_requests_strategy ON requests(strategy);
CREATE INDEX IF NOT EXISTS idx_requests_account ON requests(account_name);
CREATE INDEX IF NOT EXISTS idx_requests_key_identity ON requests(${KEY_ID_EXPR}, timestamp);
CREATE INDEX IF NOT EXISTS idx_requests_client ON requests(client_name);
CREATE INDEX IF NOT EXISTS idx_requests_path ON requests(path);
CREATE INDEX IF NOT EXISTS idx_requests_upstream ON requests(upstream);
`;

export function initDatabase(db: Database): void {
  db.exec("PRAGMA journal_mode=WAL;");
  db.exec(CREATE_TABLE);
  const existing = new Set(
    (db.query("PRAGMA table_info(requests)").all() as { name: string }[]).map((r) => r.name),
  );
  for (const [col, def] of EXTRA_COLUMNS) {
    if (!existing.has(col)) db.exec(`ALTER TABLE requests ADD COLUMN ${col} ${def}`);
  }
  db.exec(CREATE_INDEXES);
}

const REQUEST_COLS: (keyof RequestRecord)[] = [
  "id",
  "timestamp",
  "path",
  "client_format",
  "model",
  "resolved_model",
  "stream",
  "input_tokens",
  "output_tokens",
  "latency_ms",
  "ttft_ms",
  "status",
  "status_code",
  "upstream_status",
  "error_message",
  "account_name",
  "api_key_id",
  "session_id",
  "client_name",
  "client_version",
  "processing_ms",
  "strategy",
  "upstream",
  "upstream_format",
  "translated_model",
  "copilot_model",
  "routing_path",
  "stop_reason",
  "tool_call_count",
  "cache_read_tokens",
  "cache_write_tokens",
  "server_tools_used",
  "routing_details",
  "client_ip",
  "peer_ip",
  "ip_source",
];
const INSERT_SQL = `INSERT INTO requests (${REQUEST_COLS.join(", ")}) VALUES (${REQUEST_COLS.map(() => "?").join(", ")})`;

export function insertRequest(db: Database, record: RequestRecord): void {
  db.query(INSERT_SQL).run(...REQUEST_COLS.map((k) => (record[k] ?? null) as SQLQueryBindings));
}

const PROTOCOL_AGG_SQL = `
  COALESCE(SUM(CASE WHEN ${PROTOCOL_MODE_EXPR} = 'native' THEN 1 ELSE 0 END), 0) as native_count,
  COALESCE(SUM(CASE WHEN ${PROTOCOL_MODE_EXPR} = 'translated' THEN 1 ELSE 0 END), 0) as translated_count,
  COALESCE(SUM(CASE WHEN ${PROTOCOL_MODE_EXPR} = 'unknown' THEN 1 ELSE 0 END), 0) as unknown_count`;

const OBSERVED_INPUT_SQL = `COALESCE(SUM(CASE WHEN cache_read_tokens IS NOT NULL THEN COALESCE(input_tokens, 0) ELSE 0 END), 0)`;

const VALID_BY_COLUMNS: Record<string, string> = {
  model: "model",
  resolved_model: "resolved_model",
  strategy: "strategy",
  upstream: "upstream",
  client_name: "client_name",
  client_version: "client_version",
  account_name: "account_name",
  path: "path",
  status: "status",
  status_code: "status_code",
  stop_reason: "stop_reason",
  stream: "stream",
  routing_path: "routing_path",
  session_id: "session_id",
  key_id: KEY_ID_EXPR,
  client_ip: "COALESCE(client_ip, '')",
  protocol_mode: PROTOCOL_MODE_EXPR,
};

const VALID_PERCENTILE_METRICS = new Set([
  "latency_ms",
  "ttft_ms",
  "processing_ms",
  "total_tokens",
  "input_tokens",
  "output_tokens",
]);
const SQL_SORTABLE = new Set([
  "count",
  "total_tokens",
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "avg_latency_ms",
  "error_count",
  "error_rate",
  "avg_ttft_ms",
  "last_seen",
  "first_seen",
]);
const VALID_REQUEST_SORTS = new Set([
  "timestamp",
  "latency_ms",
  "total_tokens",
  "ttft_ms",
  "processing_ms",
  "input_tokens",
  "output_tokens",
]);
const INTERVAL_MS: Record<string, number> = {
  minute: 60_000,
  "5min": 300_000,
  hour: 3_600_000,
  day: 86_400_000,
};
const RANGE_UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

function combineWhere(
  baseWhere: string,
  baseBindings: SQLQueryBindings[],
  extraConds: string[] = [],
  extraBindings: SQLQueryBindings[] = [],
): { where: string; bindings: SQLQueryBindings[] } {
  const conds: string[] = [];
  const stripped = baseWhere.replace(/^WHERE\s+/i, "").trim();
  if (stripped) conds.push(stripped);
  for (const c of extraConds) if (c) conds.push(c);
  return {
    where: conds.length ? `WHERE ${conds.join(" AND ")}` : "",
    bindings: [...baseBindings, ...extraBindings],
  };
}

function rangeToMs(range: string): number {
  const m = /^(\d+)(h|d|m)$/.exec(range);
  return m?.[1] && m[2]
    ? Number.parseInt(m[1], 10) * (RANGE_UNIT_MS[m[2]] ?? 86_400_000)
    : 86_400_000;
}

function buildTimeseriesFilter(
  interval: string,
  range: string | undefined,
  whereClause: string,
  bindings: SQLQueryBindings[],
) {
  const intMs = INTERVAL_MS[interval] ?? 3_600_000;
  const extraConds = range ? ["timestamp >= ?"] : [];
  const extraBindings: SQLQueryBindings[] = range ? [Date.now() - rangeToMs(range)] : [];
  const { where, bindings: allBindings } = combineWhere(
    whereClause,
    bindings,
    extraConds,
    extraBindings,
  );
  return { intMs, where, bindings: allBindings };
}

export function querySummary(
  db: Database,
  whereClause: string,
  bindings: SQLQueryBindings[],
): SummaryResult {
  const row = db
    .query(
      `SELECT
        COUNT(*) as total_requests,
        COALESCE(SUM(total_tokens), 0) as total_tokens,
        COALESCE(SUM(input_tokens), 0) as total_input_tokens,
        COALESCE(SUM(output_tokens), 0) as total_output_tokens,
        COALESCE(SUM(cache_read_tokens), 0) as total_cache_read_tokens,
        COALESCE(SUM(cache_write_tokens), 0) as total_cache_write_tokens,
        ${OBSERVED_INPUT_SQL} as total_observed_input_tokens,
        COUNT(CASE WHEN status = 'error' THEN 1 END) as error_count,
        COALESCE(AVG(latency_ms), 0) as avg_latency_ms,
        AVG(ttft_ms) as avg_ttft_ms,
        AVG(processing_ms) as avg_processing_ms,
        COUNT(CASE WHEN stream = 1 THEN 1 END) as stream_count,
        ${PROTOCOL_AGG_SQL}
      FROM requests ${whereClause}`,
    )
    .get(...bindings) as Omit<SummaryResult, "error_rate" | "sync_count">;

  return {
    ...row,
    error_rate: row.total_requests > 0 ? row.error_count / row.total_requests : 0,
    sync_count: row.total_requests - row.stream_count,
  };
}

export function queryBreakdown(db: Database, params: BreakdownParams): BreakdownEntry[] {
  const column = VALID_BY_COLUMNS[params.by];
  if (!column) return [];

  const limit = Math.min(params.limit ?? 20, 100);
  const sortField = params.sort ?? "count";
  const order = params.order === "asc" ? "ASC" : "DESC";
  const useJsSort = sortField === "p95_latency_ms";
  const safeSort = SQL_SORTABLE.has(sortField) ? sortField : "count";
  const where = params.whereClause ?? "";
  const bindings = params.bindings ?? [];
  const isSession = params.by === "session_id";
  const isKey = params.by === "key_id";
  const extraSelect = isSession
    ? ", MIN(client_name) as _client_name, MIN(account_name) as _account_name, MIN(client_version) as _client_version"
    : isKey
      ? ", MIN(account_name) as _account_name"
      : "";

  const rows = db
    .query(
      `SELECT
        CAST(${column} AS TEXT) as key,
        COUNT(*) as count,
        COALESCE(SUM(input_tokens), 0) as input_tokens,
        COALESCE(SUM(output_tokens), 0) as output_tokens,
        COALESCE(SUM(cache_read_tokens), 0) as cache_read_tokens,
        COALESCE(SUM(cache_write_tokens), 0) as cache_write_tokens,
        ${OBSERVED_INPUT_SQL} as observed_input_tokens,
        COALESCE(SUM(total_tokens), 0) as total_tokens,
        COALESCE(AVG(latency_ms), 0) as avg_latency_ms,
        AVG(ttft_ms) as avg_ttft_ms,
        COUNT(CASE WHEN status = 'error' THEN 1 END) as error_count,
        CASE WHEN COUNT(*) > 0 THEN CAST(COUNT(CASE WHEN status = 'error' THEN 1 END) AS REAL) / CAST(COUNT(*) AS REAL) ELSE 0.0 END as error_rate,
        ${PROTOCOL_AGG_SQL},
        MIN(timestamp) as first_seen,
        MAX(timestamp) as last_seen${extraSelect}
      FROM requests ${where}
      GROUP BY ${column}
      ${useJsSort ? "ORDER BY count DESC" : `ORDER BY ${safeSort} ${order} LIMIT ?`}`,
    )
    .all(...(useJsSort ? bindings : [...bindings, limit])) as (Omit<
    BreakdownEntry,
    "p95_latency_ms" | "client_name" | "account_name" | "client_version"
  > & { _client_name?: string; _account_name?: string; _client_version?: string | null })[];

  if (rows.length === 0) return [];
  const latenciesByKey = new Map<string, number[]>();
  const latRows = db
    .query(
      `SELECT CAST(${column} AS TEXT) as grp, latency_ms FROM requests ${where} ORDER BY latency_ms`,
    )
    .all(...bindings) as { grp: string | null; latency_ms: number }[];
  for (const r of latRows) {
    const k = r.grp ?? "";
    let arr = latenciesByKey.get(k);
    if (!arr) {
      arr = [];
      latenciesByKey.set(k, arr);
    }
    arr.push(r.latency_ms);
  }

  const entries: BreakdownEntry[] = rows.map(
    ({ _client_name, _account_name, _client_version, ...row }) => ({
      ...row,
      p95_latency_ms: percentile(latenciesByKey.get(row.key ?? "") ?? [], 0.95),
      ...(isSession
        ? {
            client_name: _client_name ?? "",
            account_name: _account_name ?? "",
            client_version: _client_version ?? null,
          }
        : isKey
          ? { account_name: _account_name ?? "" }
          : {}),
    }),
  );

  if (!useJsSort) return entries;
  const dir = order === "DESC" ? -1 : 1;
  return entries.sort((a, b) => (a.p95_latency_ms - b.p95_latency_ms) * dir).slice(0, limit);
}

export function queryPercentiles(
  db: Database,
  metric: string,
  whereClause = "",
  bindings: SQLQueryBindings[] = [],
): PercentilesResult | null {
  if (!VALID_PERCENTILE_METRICS.has(metric)) return null;
  const nullable = metric === "ttft_ms" || metric === "processing_ms";
  const { where, bindings: allBindings } = combineWhere(
    whereClause,
    bindings,
    nullable ? [`${metric} IS NOT NULL`] : [],
  );
  const vals = (
    db
      .query(`SELECT ${metric} as val FROM requests ${where} ORDER BY ${metric}`)
      .all(...allBindings) as {
      val: number;
    }[]
  ).map((r) => r.val);
  if (vals.length === 0)
    return { p50: 0, p75: 0, p90: 0, p95: 0, p99: 0, min: 0, max: 0, count: 0 };
  return {
    p50: percentile(vals, 0.5),
    p75: percentile(vals, 0.75),
    p90: percentile(vals, 0.9),
    p95: percentile(vals, 0.95),
    p99: percentile(vals, 0.99),
    min: vals[0] ?? 0,
    max: vals[vals.length - 1] ?? 0,
    count: vals.length,
  };
}

export function queryTimeseries(
  db: Database,
  interval: string,
  range: string | undefined,
  whereClause = "",
  bindings: SQLQueryBindings[] = [],
): TimeseriesBucket[] {
  const {
    intMs,
    where,
    bindings: allBindings,
  } = buildTimeseriesFilter(interval, range, whereClause, bindings);
  const rows = db
    .query(
      `SELECT
        (timestamp / ?) * ? as bucket,
        COUNT(*) as count,
        COUNT(CASE WHEN status = 'success' THEN 1 END) as success_count,
        COUNT(CASE WHEN status = 'error' THEN 1 END) as error_count,
        COUNT(CASE WHEN stream = 1 THEN 1 END) as stream_count,
        COUNT(CASE WHEN stream = 0 THEN 1 END) as sync_count,
        COALESCE(SUM(total_tokens), 0) as total_tokens,
        COALESCE(SUM(input_tokens), 0) as input_tokens,
        COALESCE(SUM(output_tokens), 0) as output_tokens,
        COALESCE(SUM(cache_read_tokens), 0) as cache_read_tokens,
        COALESCE(SUM(cache_write_tokens), 0) as cache_write_tokens,
        ${OBSERVED_INPUT_SQL} as observed_input_tokens,
        COALESCE(AVG(latency_ms), 0) as avg_latency_ms,
        AVG(ttft_ms) as avg_ttft_ms,
        AVG(processing_ms) as avg_processing_ms
      FROM requests ${where}
      GROUP BY bucket
      ORDER BY bucket ASC`,
    )
    .all(intMs, intMs, ...allBindings) as Omit<
    TimeseriesBucket,
    "p95_latency_ms" | "p99_latency_ms" | "p95_ttft_ms" | "status_codes"
  >[];

  if (rows.length === 0) return [];
  const buckets = new Map<
    number,
    { latencies: number[]; ttfts: number[]; statusCodes: Record<string, number> }
  >();
  const detailRows = db
    .query(
      `SELECT (timestamp / ?) * ? as bucket, latency_ms, ttft_ms, status_code FROM requests ${where}`,
    )
    .all(intMs, intMs, ...allBindings) as {
    bucket: number;
    latency_ms: number;
    ttft_ms: number | null;
    status_code: number;
  }[];
  for (const r of detailRows) {
    let b = buckets.get(r.bucket);
    if (!b) {
      b = { latencies: [], ttfts: [], statusCodes: {} };
      buckets.set(r.bucket, b);
    }
    b.latencies.push(r.latency_ms);
    if (r.ttft_ms !== null) b.ttfts.push(r.ttft_ms);
    if (r.status_code)
      b.statusCodes[String(r.status_code)] = (b.statusCodes[String(r.status_code)] ?? 0) + 1;
  }

  return rows.map((row) => {
    const b = buckets.get(row.bucket);
    const lats = b ? b.latencies.sort((a, c) => a - c) : [];
    const ttfts = b ? b.ttfts.sort((a, c) => a - c) : [];
    return {
      ...row,
      p95_latency_ms: percentile(lats, 0.95),
      p99_latency_ms: percentile(lats, 0.99),
      p95_ttft_ms: ttfts.length > 0 ? percentile(ttfts, 0.95) : null,
      status_codes: b?.statusCodes ?? {},
    };
  });
}

export function queryGroupedTimeseries(
  db: Database,
  by: string,
  interval: string,
  range: string | undefined,
  whereClause = "",
  bindings: SQLQueryBindings[] = [],
  topN = 8,
): GroupedTimeseriesResult {
  const column = VALID_BY_COLUMNS[by];
  if (!column) return { keys: [], points: [] };
  const {
    intMs,
    where,
    bindings: allBindings,
  } = buildTimeseriesFilter(interval, range, whereClause, bindings);
  const rows = db
    .query(
      `SELECT (timestamp / ?) * ? as bucket, CAST(${column} AS TEXT) as key, COUNT(*) as count
      FROM requests ${where}
      GROUP BY bucket, key
      ORDER BY bucket ASC`,
    )
    .all(intMs, intMs, ...allBindings) as { bucket: number; key: string | null; count: number }[];

  const labelOf = (raw: string | null) => (raw ? raw : "(empty)");
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(labelOf(r.key), (totals.get(labelOf(r.key)) ?? 0) + r.count);

  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const topKeys = ranked.slice(0, topN).map(([k]) => k);
  const keys = ranked.length > topN ? [...topKeys, "Others"] : topKeys;
  const topSet = new Set(topKeys);

  const byBucket = new Map<number, Record<string, number>>();
  for (const r of rows) {
    const k = topSet.has(labelOf(r.key)) ? labelOf(r.key) : "Others";
    const point = byBucket.get(r.bucket) ?? {};
    point[k] = (point[k] ?? 0) + r.count;
    byBucket.set(r.bucket, point);
  }

  const points = [...byBucket.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([bucket, series]) => {
      const point: { bucket: number } & Record<string, number> = { bucket };
      for (const k of keys) point[k] = series[k] ?? 0;
      return point;
    });
  return { keys, points };
}

export function queryRequests(db: Database, params: QueryParams = {}): QueryResult {
  const {
    model,
    status,
    format,
    sort,
    order,
    cursor,
    offset,
    limit: rawLimit,
    extraWhere,
    extraBindings,
  } = params;
  const limit = Math.min(rawLimit ?? 50, 200);
  const validSort = sort && VALID_REQUEST_SORTS.has(sort) ? sort : "timestamp";
  const validOrder = order === "asc" ? "ASC" : "DESC";

  const conds: string[] = [];
  const bindings: SQLQueryBindings[] = [];
  if (model) {
    conds.push("model = ?");
    bindings.push(model);
  }
  if (status) {
    conds.push("status = ?");
    bindings.push(status);
  }
  if (format) {
    conds.push("client_format = ?");
    bindings.push(format);
  }
  if (extraWhere) {
    conds.push(extraWhere);
    if (extraBindings?.length) bindings.push(...(extraBindings as SQLQueryBindings[]));
  }
  if (sort === "timestamp" && cursor) {
    const cursorRow = db.query("SELECT timestamp FROM requests WHERE id = ?").get(cursor) as {
      timestamp: number;
    } | null;
    if (cursorRow) {
      const op = validOrder === "DESC" ? "<" : ">";
      conds.push(`(timestamp ${op} ? OR (timestamp = ? AND id ${op} ?))`);
      bindings.push(cursorRow.timestamp, cursorRow.timestamp, cursor);
    }
  }

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const total =
    sort !== "timestamp"
      ? (
          db.query(`SELECT COUNT(*) as count FROM requests ${where}`).get(...bindings) as {
            count: number;
          }
        ).count
      : null;
  const orderBy =
    sort === "timestamp"
      ? `ORDER BY timestamp ${validOrder}, id ${validOrder}`
      : `ORDER BY ${validSort} ${validOrder}`;
  const limitClause =
    sort === "timestamp" ? `LIMIT ${limit + 1}` : `LIMIT ${limit + 1} OFFSET ${offset ?? 0}`;

  const rows = db
    .query(
      `SELECT *, ${KEY_ID_EXPR} as key_id, ${PROTOCOL_MODE_EXPR} as protocol_mode FROM requests ${where} ${orderBy} ${limitClause}`,
    )
    .all(...bindings) as RequestRow[];
  const hasMore = rows.length > limit;
  const data = (hasMore ? rows.slice(0, limit) : rows).map(({ routing_details, ...row }) => {
    if (!routing_details) return row;
    try {
      return { ...row, routing: JSON.parse(routing_details) as RequestRoutingDetails };
    } catch {
      return row;
    }
  });

  return {
    data,
    has_more: hasMore,
    next_cursor:
      sort === "timestamp" && hasMore && data.length > 0
        ? (data[data.length - 1]?.id ?? null)
        : null,
    total,
  };
}
