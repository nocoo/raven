import type { Database } from "bun:sqlite";
import { logEmitter, type LogEvent } from "../util/logger.ts";
import { insertRequest, type RequestRecord } from "./requests.ts";

export function startRequestSink(db: Database): () => void {
  const listener = (event: LogEvent) => {
    if (event.type !== "request_end" || !event.requestId) return;
    const d = event.data ?? {};
    const str = (k: string, def = "") => (d[k] as string) ?? def;
    const numOrNull = (k: string) => (d[k] as number) ?? null;
    const strOrNull = (k: string) => (d[k] as string) ?? null;
    const record: RequestRecord = {
      id: event.requestId,
      timestamp: event.ts,
      path: str("path"),
      client_format: str("format"),
      model: str("model"),
      resolved_model: strOrNull("resolvedModel"),
      stream: d.stream ? 1 : 0,
      input_tokens: numOrNull("inputTokens"),
      output_tokens: numOrNull("outputTokens"),
      latency_ms: (d.latencyMs as number) ?? 0,
      ttft_ms: numOrNull("ttftMs"),
      status: str("status", "unknown"),
      status_code: (d.statusCode as number) ?? 0,
      upstream_status: numOrNull("upstreamStatus"),
      error_message: strOrNull("error"),
      account_name: str("accountName", "default"),
      api_key_id: str("apiKeyId"),
      client_ip: strOrNull("clientIP"),
      peer_ip: strOrNull("peerIP"),
      ip_source: strOrNull("ipSource"),
      session_id: str("sessionId"),
      client_name: str("clientName"),
      client_version: strOrNull("clientVersion"),
      processing_ms: numOrNull("processingMs"),
      strategy: str("strategy"),
      upstream: str("upstream"),
      upstream_format: str("upstreamFormat"),
      translated_model: str("translatedModel"),
      copilot_model: str("copilotModel"),
      routing_path: str("routingPath"),
      stop_reason: str("stopReason"),
      tool_call_count: (d.toolCallCount as number) ?? 0,
      cache_read_tokens: numOrNull("cacheReadTokens"),
      cache_write_tokens: numOrNull("cacheWriteTokens"),
      server_tools_used: d.serverToolsUsed ? 1 : 0,
      origin_id: strOrNull("originId"),
      codec: strOrNull("codec"),
      plain_bytes: numOrNull("plainBytes"),
      wire_bytes: numOrNull("wireBytes"),
    };
    try {
      insertRequest(db, record);
    } catch (err) {
      console.error(
        "[db-sink] Failed to persist request:",
        err instanceof Error ? err.message : err,
      );
    }
  };
  logEmitter.on("log", listener);
  return () => {
    logEmitter.off("log", listener);
  };
}
