import type { ProtocolMode } from "./types";

export type TimeRange = "15m" | "1h" | "6h" | "24h" | "7d" | "30d" | "custom";

export interface AnalyticsFilters {
  range: TimeRange;
  from?: number;
  to?: number;
  model?: string;
  resolved_model?: string;
  strategy?: string;
  upstream?: string;
  account?: string;
  key_id?: string;
  client_ip?: string;
  protocol_mode?: ProtocolMode;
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
}

export const DEFAULT_FILTERS: AnalyticsFilters = { range: "24h" };

type FieldKind = "string" | "number" | "boolean" | "trueOnly" | "protocol";

const FILTER_SCHEMA: ReadonlyArray<
  [Exclude<keyof AnalyticsFilters, "range" | "from" | "to">, FieldKind, string]
> = [
  ["model", "string", "Model"],
  ["resolved_model", "string", "Resolved Model"],
  ["strategy", "string", "Strategy"],
  ["upstream", "string", "Upstream"],
  ["account", "string", "Key name"],
  ["client_ip", "string", "IP"],
  ["key_id", "string", "Key"],
  ["protocol_mode", "protocol", "Protocol"],
  ["client", "string", "Client"],
  ["client_version", "string", "Version"],
  ["session", "string", "Session"],
  ["path", "string", "Path"],
  ["status", "string", "Status"],
  ["status_code", "number", "Status Code"],
  ["stream", "boolean", "Stream"],
  ["has_error", "trueOnly", "Has Error"],
  ["min_latency", "number", "Min Latency"],
  ["max_latency", "number", "Max Latency"],
  ["stop_reason", "string", "Stop Reason"],
  ["routing_path", "string", "Routing"],
];

const LABELS = Object.fromEntries(FILTER_SCHEMA.map(([key, , label]) => [key, label]));

const RANGE_OFFSETS: Record<string, number> = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "6h": 6 * 60 * 60_000,
  "24h": 24 * 60 * 60_000,
  "7d": 7 * 24 * 60 * 60_000,
  "30d": 30 * 24 * 60 * 60_000,
};

function appendDimensionParams(params: URLSearchParams, filters: AnalyticsFilters): void {
  for (const [key, kind] of FILTER_SCHEMA) {
    const val = filters[key];
    if (kind === "string" || kind === "protocol") {
      if (val) params.set(key, String(val));
    } else if (val !== undefined) {
      params.set(key, String(val));
    }
  }
}

export function filtersToSearchParams(filters: AnalyticsFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.range !== "24h") params.set("range", filters.range);
  if (filters.from !== undefined) params.set("from", String(filters.from));
  if (filters.to !== undefined) params.set("to", String(filters.to));
  appendDimensionParams(params, filters);
  return params;
}

export type FilterSearchParamsInput = Pick<URLSearchParams, "get"> | null | undefined;

export function searchParamsToFilters(params: FilterSearchParamsInput): AnalyticsFilters {
  const query = params ?? new URLSearchParams();
  const filters: AnalyticsFilters = { range: (query.get("range") as TimeRange) || "24h" };
  const from = query.get("from");
  if (from) filters.from = Number(from);
  const to = query.get("to");
  if (to) filters.to = Number(to);

  for (const [key, kind] of FILTER_SCHEMA) {
    const raw = query.get(key);
    if (!raw) continue;
    if (kind === "string") Object.assign(filters, { [key]: raw });
    else if (kind === "number") Object.assign(filters, { [key]: Number(raw) });
    else if (kind === "boolean") {
      if (raw === "true" || raw === "false") Object.assign(filters, { [key]: raw === "true" });
    } else if (kind === "trueOnly") {
      if (raw === "true") Object.assign(filters, { [key]: true });
    } else if (raw === "native" || raw === "translated" || raw === "unknown") {
      filters.protocol_mode = raw;
    }
  }
  return filters;
}

export function rangeToEpoch(range: TimeRange): { from: number; to: number } | null {
  const offset = RANGE_OFFSETS[range];
  if (!offset) return null;
  const now = Date.now();
  return { from: now - offset, to: now };
}

export function rangeToInterval(range: TimeRange): string {
  if (range === "15m" || range === "1h") return "minute";
  if (range === "6h") return "5min";
  if (range === "30d") return "day";
  return "hour";
}

export function filtersToApiQuery(filters: AnalyticsFilters): string {
  const params = new URLSearchParams();
  if (filters.range === "custom") {
    if (filters.from !== undefined) params.set("from", String(filters.from));
    if (filters.to !== undefined) params.set("to", String(filters.to));
  } else {
    const epoch = rangeToEpoch(filters.range);
    if (epoch) {
      params.set("from", String(epoch.from));
      params.set("to", String(epoch.to));
    }
  }
  appendDimensionParams(params, filters);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function filterLabel(key: string): string {
  return LABELS[key] ?? key;
}
