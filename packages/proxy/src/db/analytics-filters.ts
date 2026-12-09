import type { Context } from "hono";
import { KEY_ID_EXPR, PROTOCOL_MODE_EXPR, type ProtocolMode } from "./requests.ts";

export interface AnalyticsFilterParams {
  from?: number;
  to?: number;
  model?: string;
  resolved_model?: string;
  strategy?: string;
  upstream?: string;
  account?: string;
  client?: string;
  client_version?: string;
  session?: string;
  path?: string;
  status?: string;
  status_code?: number;
  stream?: boolean;
  has_error?: boolean;
  min_latency?: number;
  max_latency?: number;
  stop_reason?: string;
  routing_path?: string;
  key_id?: string;
  client_ip?: string;
  protocol_mode?: ProtocolMode;
}

export interface WhereClause {
  where: string;
  bindings: unknown[];
}

const STRING_FILTERS: [keyof AnalyticsFilterParams, string][] = [
  ["model", "model = ?"],
  ["resolved_model", "resolved_model = ?"],
  ["strategy", "strategy = ?"],
  ["upstream", "upstream = ?"],
  ["account", "account_name = ?"],
  ["client", "client_name = ?"],
  ["client_version", "client_version = ?"],
  ["session", "session_id = ?"],
  ["status", "status = ?"],
  ["stop_reason", "stop_reason = ?"],
  ["routing_path", "routing_path = ?"],
  ["client_ip", "client_ip = ?"],
  ["key_id", `${KEY_ID_EXPR} = ?`],
];

const INT_FILTERS: [keyof AnalyticsFilterParams, string][] = [
  ["from", "timestamp >= ?"],
  ["to", "timestamp <= ?"],
  ["status_code", "status_code = ?"],
  ["min_latency", "latency_ms >= ?"],
  ["max_latency", "latency_ms <= ?"],
];

export function parseAnalyticsFilters(c: Context): AnalyticsFilterParams {
  const filters: AnalyticsFilterParams = {};
  const bag = filters as Record<string, unknown>;
  for (const [k] of STRING_FILTERS) {
    const v = c.req.query(k);
    if (v) bag[k] = v;
  }
  for (const [k] of INT_FILTERS) {
    const v = c.req.query(k);
    if (v) bag[k] = Number.parseInt(v, 10);
  }
  const path = c.req.query("path");
  if (path) filters.path = path;
  const stream = c.req.query("stream");
  if (stream === "true" || stream === "1") filters.stream = true;
  else if (stream === "false" || stream === "0") filters.stream = false;
  const hasError = c.req.query("has_error");
  if (hasError === "true" || hasError === "1") filters.has_error = true;
  const mode = c.req.query("protocol_mode");
  if (mode === "native" || mode === "translated" || mode === "unknown")
    filters.protocol_mode = mode;
  return filters;
}

export function buildWhereClause(filters: AnalyticsFilterParams): WhereClause {
  const conditions: string[] = [];
  const bindings: unknown[] = [];
  const bag = filters as Record<string, unknown>;
  for (const [k, sql] of INT_FILTERS) {
    if (bag[k] !== undefined) {
      conditions.push(sql);
      bindings.push(bag[k]);
    }
  }
  for (const [k, sql] of STRING_FILTERS) {
    if (bag[k]) {
      conditions.push(sql);
      bindings.push(bag[k]);
    }
  }
  if (filters.path) {
    conditions.push("path LIKE ?");
    bindings.push(`%${filters.path}%`);
  }
  if (filters.stream !== undefined) {
    conditions.push("stream = ?");
    bindings.push(filters.stream ? 1 : 0);
  }
  if (filters.has_error) conditions.push("status = 'error'");
  if (filters.protocol_mode) {
    conditions.push(`${PROTOCOL_MODE_EXPR} = ?`);
    bindings.push(filters.protocol_mode);
  }
  return conditions.length
    ? { where: `WHERE ${conditions.join(" AND ")}`, bindings }
    : { where: "", bindings: [] };
}
