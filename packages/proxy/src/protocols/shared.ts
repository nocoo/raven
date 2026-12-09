import type { SSEMessage } from "hono/streaming";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseJsonObject(data: string | undefined): Record<string, unknown> | null {
  if (!data || data === "[DONE]") return null;
  try {
    const parsed: unknown = JSON.parse(data);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface ChatChunkMeta {
  id: string;
  created: number;
  model: string;
}

export function buildChatChunk(
  meta: ChatChunkMeta,
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  includeLogprobs = true,
): Record<string, unknown> {
  return {
    id: meta.id || "chatcmpl-pending",
    object: "chat.completion.chunk",
    created: meta.created,
    model: meta.model,
    ...(includeLogprobs ? { system_fingerprint: null } : {}),
    choices: [
      {
        index: 0,
        delta,
        ...(includeLogprobs ? { logprobs: null } : {}),
        finish_reason: finishReason,
      },
    ],
  };
}

export function buildChatUsageChunk(
  meta: ChatChunkMeta,
  promptTokens: number,
  completionTokens: number,
  cachedTokens?: number,
): Record<string, unknown> {
  return {
    id: meta.id || "chatcmpl-pending",
    object: "chat.completion.chunk",
    created: meta.created,
    model: meta.model,
    ...(cachedTokens === undefined ? { system_fingerprint: null } : {}),
    choices: [],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      prompt_tokens_details: cachedTokens === undefined ? null : { cached_tokens: cachedTokens },
      ...(cachedTokens === undefined ? { completion_tokens_details: null } : {}),
    },
  };
}

export function sseJson(data: unknown, event?: string): SSEMessage {
  return event ? { event, data: JSON.stringify(data) } : { data: JSON.stringify(data) };
}
