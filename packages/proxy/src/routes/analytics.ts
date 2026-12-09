import type { Database, SQLQueryBindings } from "bun:sqlite";
import { Hono, type Context } from "hono";
import { buildWhereClause, parseAnalyticsFilters } from "../db/analytics-filters.ts";
import {
  queryBreakdown,
  queryGroupedTimeseries,
  queryPercentiles,
  queryRequests,
  querySummary,
  queryTimeseries,
  type QueryParams,
} from "../db/requests.ts";
import { safeParseInt } from "../util/id.ts";

const VALID_SORTS = new Set([
  "timestamp",
  "latency_ms",
  "total_tokens",
  "ttft_ms",
  "processing_ms",
  "input_tokens",
  "output_tokens",
]);

function parsedFilters(c: Context) {
  const filters = parseAnalyticsFilters(c);
  const { where, bindings } = buildWhereClause(filters);
  return { filters, where, bindings: bindings as SQLQueryBindings[] };
}

export function createAnalyticsRoute(db: Database): Hono {
  const route = new Hono();

  route.get("/stats/summary", (c) => {
    const { where, bindings } = parsedFilters(c);
    return c.json(querySummary(db, where, bindings));
  });

  route.get("/stats/timeseries", (c) => {
    const { filters, where, bindings } = parsedFilters(c);
    const interval = c.req.query("interval") ?? "hour";
    const range = filters.from !== undefined ? undefined : (c.req.query("range") ?? "24h");
    return c.json(queryTimeseries(db, interval, range, where, bindings));
  });

  route.get("/stats/timeseries-group", (c) => {
    const by = c.req.query("by");
    if (!by) return c.json({ error: "missing 'by' parameter" }, 400);
    const { filters, where, bindings } = parsedFilters(c);
    const interval = c.req.query("interval") ?? "hour";
    const range = filters.from !== undefined ? undefined : (c.req.query("range") ?? "24h");
    const limitStr = c.req.query("limit");
    const topN = limitStr ? (safeParseInt(limitStr) ?? 8) : 8;
    return c.json(queryGroupedTimeseries(db, by, interval, range, where, bindings, topN));
  });

  route.get("/stats/breakdown", (c) => {
    const by = c.req.query("by");
    if (!by) return c.json({ error: "missing 'by' parameter" }, 400);
    const { where, bindings } = parsedFilters(c);
    const limitStr = c.req.query("limit");
    return c.json(
      queryBreakdown(db, {
        by,
        whereClause: where || undefined,
        bindings: where ? bindings : undefined,
        sort: c.req.query("sort") ?? "count",
        order: c.req.query("order") === "asc" ? "asc" : "desc",
        limit: limitStr ? (safeParseInt(limitStr) ?? 20) : 20,
      }),
    );
  });

  route.get("/stats/percentiles", (c) => {
    const metric = c.req.query("metric");
    if (!metric) return c.json({ error: "missing 'metric' parameter" }, 400);
    const { where, bindings } = parsedFilters(c);
    const result = queryPercentiles(db, metric, where, bindings);
    return result === null
      ? c.json({ error: `unsupported metric: ${metric}` }, 400)
      : c.json(result);
  });

  route.get("/requests", (c) => {
    const { where, bindings } = parsedFilters(c);
    const params: QueryParams = {
      extraWhere: where ? where.replace(/^WHERE\s+/i, "") : undefined,
      extraBindings: bindings.length ? bindings : undefined,
      format: c.req.query("format") ?? null,
      cursor: c.req.query("cursor") ?? null,
    };
    const sort = c.req.query("sort");
    if (sort && VALID_SORTS.has(sort)) params.sort = sort as QueryParams["sort"];
    const order = c.req.query("order");
    if (order === "asc" || order === "desc") params.order = order;

    for (const field of ["offset", "limit"] as const) {
      const raw = c.req.query(field);
      if (!raw) continue;
      const v = safeParseInt(raw);
      if (v === null) return c.json({ error: `${field} must be a number` }, 400);
      params[field] = v;
    }
    return c.json(queryRequests(db, params));
  });

  return route;
}
