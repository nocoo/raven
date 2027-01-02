export type ProtocolMode = "native" | "translated" | "unknown";

export interface RequestRow {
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
  client_ip?: string | null;
  peer_ip?: string | null;
  ip_source?: string | null;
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
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export interface ApiKeyCreated extends ApiKeyPublic {
  key: string;
}

export type RuntimeMode = "proxy" | "hybrid" | "edge";
export type EdgeStrategy = "auto" | "order" | "balanced";
export type EdgeCompressionMode = "auto" | "cas-zstd" | "zstd" | "off";

export interface EdgeConfig {
  strategy: EdgeStrategy;
  origin_order: string[];
  session_ttl_sec: number;
  connect_timeout_ms: number;
  request_deadline_ms: number;
  stream_idle_timeout_ms: number;
  cooldown_sec: number;
  rate_limit_cooldown_sec: number;
  compression: EdgeCompressionMode;
}

export interface EdgeOriginCapabilities {
  server_version: string | null;
  decompress: Array<"gzip" | "deflate" | "zstd">;
  codecs: string[];
  pre_dispatch_marker: boolean;
}

export interface EdgeOriginRouteStatus {
  url: string;
  state: "ready" | "cooling" | "error";
  active: boolean;
  ewma_rtt_ms: number | null;
  last_error: string | null;
  cooldown_until: number | null;
}

export interface EdgeOriginStatus {
  id: string;
  name: string;
  url: string | null;
  alt_urls?: string[];
  active_url?: string | null;
  routes?: EdgeOriginRouteStatus[];
  transport: "in-process" | "http";
  enabled: boolean;
  key_prefix: string | null;
  revision: number;
  state: "ready" | "cooling" | "error" | "disabled";
  last_error: string | null;
  cooldown_until: number | null;
  inflight: number;
  ewma_ttft_ms: number | null;
  last_probed_at: number | null;
  model_count: number;
  server_version: string | null;
  capabilities: EdgeOriginCapabilities;
  negotiated_codec: "in-process" | "cas-v1+zstd" | "zstd" | "gzip" | "none";
  legacy_no_compression: boolean;
}

export interface EdgeAggregatedModel {
  id: string;
  object: "model";
  owned_by: string;
  origins: string[];
  supported_endpoints?: string[];
  is_group?: boolean;
  group_models?: string[];
}

export interface EdgeGroup {
  id: string;
  name: string;
  models: string[];
  enabled: boolean;
  created_at: number;
  updated_at: number;
}

export interface EdgeSession {
  key_hash: string;
  origin_id: string;
  model: string;
  protocol: string;
  target: string;
  expires_at: number;
}

export interface EdgeCompressionStats {
  requests: number;
  plain_bytes: number;
  wire_bytes: number;
  saved_pct: number;
  cas_requests: number;
  cas_reused_refs: number;
  cas_total_refs: number;
  cas_hit_rate: number;
}

export interface EdgeStatusSnapshot {
  runtime_mode: RuntimeMode;
  edge_version: string;
  enabled: boolean;
  ready: boolean;
  config: EdgeConfig;
  origins: EdgeOriginStatus[];
  active_sessions: number;
  compression_stats: EdgeCompressionStats;
}

export interface LiveInfo {
  status: "ok" | "error";
  version: string;
  component: string;
  runtime_mode?: RuntimeMode;
  edge_enabled?: boolean;
  timestamp: string;
  uptime: number;
  database: { connected: boolean; error?: string };
}

export interface SentinelStatus {
  active: boolean;
  hasInflight: boolean;
  cooldownRemainingMs: number;
  lastSuccessAt: number;
  counters: {
    refreshSucceededTokenUpdated: number;
    llm401TokenExpired: number;
    llm401Other: number;
    cacheModels401: number;
    refreshFailed: number;
    refreshUpstreamCalls: number;
  };
}

export interface ConnectionInfo {
  base_url: string;
  endpoints: {
    chat_completions: string;
    messages: string;
    responses: string;
    models: string;
    embeddings: string;
  };
  models: string[];
  model_list?: Array<{ id: string; owned_by?: string }>;
}

export interface CopilotQuotaSnapshot {
  entitlement: number;
  remaining: number;
  percent_remaining: number;
  unlimited: boolean;
  overage_count: number;
}

export interface CopilotUser {
  login?: string;
  copilot_plan?: string;
  access_type_sku?: string;
  chat_enabled?: boolean;
  copilotignore_enabled?: boolean;
  is_mcp_enabled?: boolean;
  restricted_telemetry?: boolean;
  assigned_date?: string;
  quota_reset_date?: string;
  organization_list?: Array<{ login: string; name?: string | null }>;
  quota_snapshots?: Record<string, CopilotQuotaSnapshot>;
  endpoints?: Record<string, string>;
  analytics_tracking_id?: string;
  [key: string]: unknown;
}

export interface CopilotModel {
  id: string;
  name?: string;
  vendor?: string;
  version?: string;
  model_picker_enabled?: boolean;
  preview_state?: string | null;
  first_seen_at?: number;
  capabilities?: {
    type?: string;
    family?: string;
    limits?: {
      max_context_window_tokens?: number;
      max_output_tokens?: number;
    };
  };
  [key: string]: unknown;
}

export interface IPPolicy {
  enabled: boolean;
  ranges: string[];
  trusted_proxies?: string[];
}

export interface IPLocation {
  ip: string;
  location: {
    country?: string;
    countryCode?: string;
    province?: string;
    city?: string;
    isp?: string;
    asn?: number | null;
    asOrg?: string;
  } | null;
  fetched_at: number;
  cached: boolean;
}

export interface SettingInfo {
  effective: string;
  source: string;
  override: string | null;
}

export interface SettingsData {
  history_retention_days: number;
  vscode_version: SettingInfo;
  copilot_chat_version: SettingInfo;
  optimizations: {
    sanitize_orphaned_tool_results: { enabled: boolean; key: string };
    reorder_tool_results: { enabled: boolean; key: string };
    tool_call_debug: { enabled: boolean; key: string };
  };
  debug: {
    tool_call_debug: { enabled: boolean; key: string };
  };
  server_tools: {
    web_search: { enabled: boolean; has_api_key: boolean };
  };
  ip_whitelist: {
    enabled: boolean;
    trusted_proxies: string[];
    ranges: string[];
  };
  cors: {
    enabled: boolean;
    allowed_origins: string[];
  };
}

export interface Socks5Data {
  enabled: boolean;
  host: string | null;
  port: number | null;
  username: string | null;
  hasPassword: boolean;
  copilotPolicy: "default" | "on" | "off";
  bridgeStatus: "running" | "stopped";
  bridgePort: number | null;
}

export interface Socks5UpdatePayload {
  enabled?: boolean;
  host?: string;
  port?: number;
  username?: string | null;
  password?: string | null;
  copilotPolicy?: "default" | "on" | "off";
}

export interface Socks5TestPayload {
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
  useStoredCredentials?: boolean;
}

export interface Socks5TestResult {
  success: boolean;
  ip?: string;
  error?: string;
  latencyMs?: number;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogEventType =
  "system" | "request_start" | "request_end" | "sse_chunk" | "upstream_raw_sse" | "upstream_error";

export interface LogEvent {
  ts: number;
  level: LogLevel;
  type: LogEventType;
  requestId: string | null;
  msg: string;
  data?: Record<string, unknown> | null;
}

export interface InFlightRequest {
  requestId: string;
  startedAt: number;
  model: string;
  keyName: string;
  path: string;
}

export interface HostSnapshot {
  chip: string;
  coresTotal: number;
  memUsedGb: number;
  memTotalGb: number;
  load1: number;
  load5: number;
  load15: number;
  cpuPct: number;
  cpuHistory: number[];
  cores: number[];
}

export interface AnalyticsQuery {
  from?: number;
  to?: number;
  model?: string;
  key_id?: string;
  format?: string;
  status?: string;
  has_error?: boolean;
}

export interface RequestsQuery extends AnalyticsQuery {
  sort?: "timestamp" | "latency_ms" | "total_tokens" | "ttft_ms";
  order?: "asc" | "desc";
  offset?: number;
  limit?: number;
}

export interface TuiDataSource {
  readonly mode: "in-process" | "attach";
  readonly targetLabel: string;
  getLive(): Promise<LiveInfo>;
  getSummary(q: AnalyticsQuery): Promise<SummaryResult>;
  getTimeseries(q: AnalyticsQuery & { interval: string }): Promise<TimeseriesBucket[]>;
  getPercentiles(metric: "latency_ms" | "ttft_ms", q: AnalyticsQuery): Promise<PercentilesResult>;
  getBreakdown(by: string, q: AnalyticsQuery & { limit?: number }): Promise<BreakdownEntry[]>;
  getRequests(q: RequestsQuery): Promise<QueryResult>;
  getSentinelStatus(): Promise<SentinelStatus>;
  getConnectionInfo(): Promise<ConnectionInfo>;
  getCopilotUser(refresh?: boolean): Promise<CopilotUser>;
  getCopilotModels(): Promise<{ data: CopilotModel[] }>;
  refreshCopilotModels(): Promise<{ data: CopilotModel[] }>;
  listKeys(): Promise<ApiKeyPublic[]>;
  createKey(name: string): Promise<ApiKeyCreated>;
  revokeKey(id: string): Promise<void>;
  deleteKey(id: string): Promise<void>;
  getGlobalIPPolicy(): Promise<IPPolicy>;
  saveGlobalIPPolicy(policy: IPPolicy): Promise<IPPolicy>;
  getKeyIPPolicy(keyId: string): Promise<IPPolicy>;
  saveKeyIPPolicy(keyId: string, policy: IPPolicy): Promise<IPPolicy>;
  lookupIP(ip: string): Promise<IPLocation>;
  getSettings(): Promise<SettingsData>;
  updateSetting(key: string, value: string): Promise<SettingsData>;
  deleteSetting(key: string): Promise<SettingsData>;
  getSocks5(): Promise<Socks5Data>;
  saveSocks5(payload: Socks5UpdatePayload): Promise<Socks5Data>;
  testSocks5(payload: Socks5TestPayload): Promise<Socks5TestResult>;
  getEdgeStatus(): Promise<EdgeStatusSnapshot>;
  updateEdgeConfig(patch: Partial<EdgeConfig>): Promise<EdgeConfig>;
  addEdgeOrigin(input: {
    id: string;
    name: string;
    url: string;
    alt_urls?: string[];
    api_key: string;
    enabled?: boolean;
  }): Promise<EdgeOriginStatus>;
  updateEdgeOrigin(
    id: string,
    patch: {
      name?: string;
      url?: string;
      alt_urls?: string[];
      api_key?: string;
      enabled?: boolean;
    },
  ): Promise<EdgeOriginStatus>;
  deleteEdgeOrigin(id: string): Promise<void>;
  probeEdgeOrigin(id: string): Promise<EdgeOriginStatus>;
  resetEdgeOrigin(id: string): Promise<EdgeOriginStatus>;
  reconnectEdgeLocal(): Promise<EdgeOriginStatus>;
  getEdgeModels(): Promise<{ models: EdgeAggregatedModel[] }>;
  refreshEdgeModels(): Promise<{ models: EdgeAggregatedModel[] }>;
  getEdgeGroups(): Promise<{ groups: EdgeGroup[] }>;
  createEdgeGroup(input: {
    id: string;
    name: string;
    models: string[];
    enabled?: boolean;
  }): Promise<EdgeGroup>;
  updateEdgeGroup(
    id: string,
    patch: { name?: string; models?: string[]; enabled?: boolean },
  ): Promise<EdgeGroup>;
  deleteEdgeGroup(id: string): Promise<void>;
  getEdgeSessions(): Promise<{ sessions: EdgeSession[] }>;
  clearEdgeSessions(): Promise<{ cleared: number }>;
  subscribeLogs(
    onEvent: (ev: LogEvent) => void,
    onStatus?: (connected: boolean) => void,
  ): () => void;
}
