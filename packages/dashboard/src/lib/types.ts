import type { RequestRecord } from "../../../proxy/src/core/api-types";
import type { RetentionDays } from "../../../proxy/src/core/history-retention";
import type { RuntimeMode } from "./runtime-mode";

export type {
  ApiKeyCreated,
  ApiKeyPublic,
  BreakdownEntry,
  GroupedTimeseriesResult as GroupedTimeseries,
  PercentilesResult as Percentiles,
  ProtocolMode,
  RequestRecord,
  RequestRow as ExtendedRequestRecord,
  SummaryResult as SummaryStats,
  TimeseriesBucket as ExtendedTimeseriesBucket,
} from "../../../proxy/src/core/api-types";

export interface ProtocolCounts {
  native_count: number;
  translated_count: number;
  unknown_count: number;
}

export interface PaginatedRequests {
  data: RequestRecord[];
  next_cursor?: string;
  has_more: boolean;
  total?: number;
}

export interface CopilotModelCapabilities {
  family?: string;
  type?: string;
  tokenizer?: string;
  limits?: {
    max_context_window_tokens?: number | null;
    max_prompt_tokens?: number | null;
    max_output_tokens?: number | null;
  };
}

export interface CopilotModel {
  id: string;
  name?: string;
  version?: string;
  is_custom_model?: boolean;
  model_picker_enabled?: boolean;
  preview_state?: string;
  first_seen_at?: number;
  supported_endpoints?: string[];
  capabilities?: CopilotModelCapabilities;
  policy?: { type: string; terms?: string };
  vendor?: string;
}

export interface CopilotModelList {
  object: string;
  data: CopilotModel[];
}

export interface CopilotQuotaSnapshot {
  quota_id: string;
  entitlement: number;
  remaining: number;
  overage_count: number;
  overage_permitted: boolean;
  percent_remaining: number;
  quota_remaining: number;
  unlimited: boolean;
  timestamp_utc?: string;
}

export interface CopilotUser {
  login?: string;
  copilot_plan?: string;
  access_type_sku?: string;
  chat_enabled?: boolean;
  copilotignore_enabled?: boolean;
  is_mcp_enabled?: boolean;
  restricted_telemetry?: boolean;
  can_signup_for_limited?: boolean;
  assigned_date?: string;
  organization_login_list?: string[];
  organization_list?: Array<{ login: string; name?: string }>;
  endpoints?: Record<string, string | undefined>;
  quota_snapshots?: Record<string, CopilotQuotaSnapshot>;
  quota_reset_date?: string;
  quota_reset_date_utc?: string;
  analytics_tracking_id?: string;
  [key: string]: unknown;
}

export interface ModelInfo {
  id: string;
  owned_by: string;
}

export interface ConnectionInfo {
  base_url: string;
  endpoints: {
    chat_completions: string;
    responses: string;
    messages: string;
    models: string;
    embeddings: string;
  };
  models: string[];
  model_list?: ModelInfo[];
}

export interface SettingInfo {
  effective: string;
  source: string;
  override: string | null;
}

export interface OptimizationInfo {
  enabled: boolean;
  key: string;
}

export interface ServerToolInfo {
  enabled: boolean;
  has_api_key: boolean;
}

export interface IPWhitelistInfo {
  enabled: boolean;
  trusted_proxies: string[];
  ranges: string[];
}

export interface CorsInfo {
  enabled: boolean;
  allowed_origins: string[];
}

export interface SettingsData {
  history_retention_days: RetentionDays;
  vscode_version: SettingInfo;
  copilot_chat_version: SettingInfo;
  optimizations: Record<string, OptimizationInfo>;
  debug: Record<string, OptimizationInfo>;
  server_tools: Record<string, ServerToolInfo>;
  ip_whitelist: IPWhitelistInfo;
  cors: CorsInfo;
}

export interface SentinelReasonBuckets {
  llm401: number;
  sentinel401: number;
  scheduled: number;
  manual: number;
}

export interface SentinelStatus {
  generation: number;
  active: boolean;
  cooldownRemainingMs: number;
  consecutiveFailures: number;
  lastRefreshInSeconds: number | null;
  lastSuccessAt: number;
  hasInflight: boolean;
  pendingTimer: boolean;
  counters: {
    refreshRequested: SentinelReasonBuckets;
    refreshShortCircuit: number;
    refreshBlockedByCooldown: number;
    refreshBlockedByMinInterval: number;
    refreshUpstreamCalls: number;
    refreshSucceededTokenUpdated: number;
    refreshSucceededTokenSame: number;
    refreshFailed: number;
    refreshDiscardedStale: number;
    llm401TokenExpired: number;
    llm401Other: number;
    cacheModels401: number;
  };
}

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

export interface EdgeDashboardInitialData {
  status: EdgeStatusSnapshot;
  models: EdgeAggregatedModel[];
  groups: EdgeGroup[];
  sessions: EdgeSession[];
}
