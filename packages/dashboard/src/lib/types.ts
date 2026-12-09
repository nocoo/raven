import type { RetentionDays } from "../../../proxy/src/core/history-retention";

export type {
  ApiKeyCreated,
  ApiKeyPublic,
  BreakdownEntry,
  GroupedTimeseriesResult as GroupedTimeseries,
  PercentilesResult as Percentiles,
  ProtocolMode,
  RequestRecord,
  RequestRoutingDetails as RequestRouting,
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
  data: import("../../../proxy/src/core/api-types").RequestRecord[];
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

export type { CreateProviderInput, ProviderPublic, UpdateProviderInput } from "./routing-types";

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
