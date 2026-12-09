export interface RequestRoutingDetails {
  requested_model: string;
  resolved_model: string;
  rule_id: string;
  period_id: string | null;
  upstream_id: string;
  upstream_name: string;
  quota_window_id: string | null;
  multiplier: number;
  weighted_tokens: number;
  usage_complete: boolean;
  accounting_healthy: boolean;
  admitted_at: number;
  skipped: { upstream_id: string; reason: string }[];
  diagnostic: boolean;
}

export interface RequestRecord {
  client_ip?: string | null;
  peer_ip?: string | null;
  ip_source?: string | null;
  routing_details?: string | null;
  id: string;
  timestamp: number;
  path: string;
  client_format: string;
  model: string;
  resolved_model: string | null;
  stream: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  latency_ms: number;
  ttft_ms: number | null;
  status: string;
  status_code: number;
  upstream_status: number | null;
  error_message: string | null;
  account_name: string;
  api_key_id: string;
  session_id: string;
  client_name: string;
  client_version: string | null;
  processing_ms: number | null;
  strategy: string;
  upstream: string;
  upstream_format: string;
  translated_model: string;
  copilot_model: string;
  routing_path: string;
  stop_reason: string;
  tool_call_count: number;
  server_tools_used: number;
}

export type ProtocolMode = "native" | "translated" | "unknown";

export interface RequestRow extends RequestRecord {
  routing?: RequestRoutingDetails;
  key_id: string;
  protocol_mode: ProtocolMode;
}

export interface SummaryResult {
  total_requests: number;
  total_tokens: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_read_tokens: number;
  total_cache_write_tokens: number;
  total_observed_input_tokens: number;
  error_count: number;
  error_rate: number;
  avg_latency_ms: number;
  avg_ttft_ms: number | null;
  avg_processing_ms: number | null;
  stream_count: number;
  sync_count: number;
  native_count: number;
  translated_count: number;
  unknown_count: number;
}

export interface TimeseriesBucket {
  bucket: number;
  count: number;
  success_count: number;
  error_count: number;
  stream_count: number;
  sync_count: number;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  observed_input_tokens: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
  p99_latency_ms: number;
  avg_ttft_ms: number | null;
  p95_ttft_ms: number | null;
  avg_processing_ms: number | null;
  status_codes: Record<string, number>;
}

export interface BreakdownEntry {
  key: string;
  count: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  observed_input_tokens: number;
  total_tokens: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
  avg_ttft_ms: number | null;
  error_count: number;
  error_rate: number;
  first_seen: number;
  last_seen: number;
  native_count: number;
  translated_count: number;
  unknown_count: number;
  client_name?: string;
  account_name?: string;
  client_version?: string | null;
}

export interface PercentilesResult {
  p50: number;
  p75: number;
  p90: number;
  p95: number;
  p99: number;
  min: number;
  max: number;
  count: number;
}

export interface GroupedTimeseriesResult {
  keys: string[];
  points: Array<{ bucket: number } & Record<string, number>>;
}

export interface QueryResult {
  data: RequestRow[];
  next_cursor?: string | null;
  has_more: boolean;
  total?: number | null;
}

export interface ApiKeyPublic {
  id: string;
  name: string;
  key_prefix: string;
  rule_id: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export interface ApiKeyCreated extends ApiKeyPublic {
  key: string;
}
