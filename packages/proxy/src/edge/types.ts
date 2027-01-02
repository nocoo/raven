import type { CatalogModel } from "../core/api-types";
import type { EdgeCompressionMode, EdgeConfig } from "../db/edge";
import type { RuntimeMode } from "../lib/version";
import type { OriginRouteRuntime, OriginRouteState } from "./route-selector";

export type OriginState = "ready" | "cooling" | "error" | "disabled";
export type OriginTransport = "in-process" | "http";
export type OriginDecompressEncoding = "gzip" | "deflate" | "zstd";
export type NegotiatedCodec = "in-process" | "cas-v1+zstd" | "zstd" | "gzip" | "none";

export type EdgeRouteKind =
  | "chat"
  | "responses"
  | "anthropic"
  | "gemini"
  | "embeddings"
  | "systemone"
  | "decisions"
  | "images_generations"
  | "images_edits";

export interface OriginCapabilities {
  server_version: string | null;
  decompress: OriginDecompressEncoding[];
  codecs: string[];
  pre_dispatch_marker: boolean;
}

export interface OriginGeneration {
  instanceId?: number | undefined;
  revision?: number | undefined;
}

export interface EdgeOriginRouteStatus {
  url: string;
  state: OriginRouteState;
  active: boolean;
  ewma_rtt_ms: number | null;
  last_error: string | null;
  cooldown_until: number | null;
}

export interface OriginRuntimeSnapshot {
  id: string;
  instanceId?: number;
  name: string;
  url: string | null;
  alt_urls?: string[];
  active_url?: string | null;
  routes?: OriginRouteRuntime[];
  transport: OriginTransport;
  enabled: boolean;
  key_prefix: string | null;
  revision: number;
  state: OriginState;
  last_error: string | null;
  cooldown_until: number | null;
  cooldown_is_retry_after: boolean;
  retry_after_set_at?: number | null;
  consecutive_failures: number;
  inflight: number;
  ewma_ttft_ms: number | null;
  last_probed_at: number | null;
  models: CatalogModel[];
  capabilities: OriginCapabilities;
}

export interface EdgeOriginPublicStatus {
  id: string;
  name: string;
  url: string | null;
  alt_urls?: string[];
  active_url?: string | null;
  routes?: EdgeOriginRouteStatus[];
  transport: OriginTransport;
  enabled: boolean;
  key_prefix: string | null;
  revision: number;
  state: OriginState;
  last_error: string | null;
  cooldown_until: number | null;
  inflight: number;
  ewma_ttft_ms: number | null;
  last_probed_at: number | null;
  model_count: number;
  server_version: string | null;
  capabilities: OriginCapabilities;
  negotiated_codec: NegotiatedCodec;
  legacy_no_compression: boolean;
}

export interface EdgeAggregatedModel {
  id: string;
  object: "model";
  owned_by: string;
  origins: string[];
  supported_endpoints?: string[];
  capabilities?: unknown;
  is_group?: boolean;
  group_models?: string[];
}

export interface EdgeSessionEntry {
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
  origins: EdgeOriginPublicStatus[];
  active_sessions: number;
  compression_stats: EdgeCompressionStats;
}

export interface EdgeSendSnapshot {
  originId: string;
  instanceId?: number;
  revision: number;
  url: string;
  alternateUrls?: string[];
  apiKey: string;
  capabilities: OriginCapabilities;
}

export function emptyCapabilities(serverVersion: string | null = null): OriginCapabilities {
  return {
    server_version: serverVersion,
    decompress: [],
    codecs: [],
    pre_dispatch_marker: false,
  };
}

export function isConversationalRoute(kind: EdgeRouteKind): boolean {
  return kind === "chat" || kind === "responses" || kind === "anthropic" || kind === "gemini";
}

export function isNativeRoute(kind: EdgeRouteKind): boolean {
  return (
    kind === "systemone" ||
    kind === "decisions" ||
    kind === "images_generations" ||
    kind === "images_edits"
  );
}

export function isCompressionModeSupported(
  caps: OriginCapabilities,
  mode: EdgeCompressionMode,
): boolean {
  if (mode === "off") return false;
  return caps.decompress.length > 0;
}
