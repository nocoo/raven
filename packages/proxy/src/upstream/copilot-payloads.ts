import { state } from "../lib/state";
import type { AnthropicMessagesPayload } from "../protocols/anthropic/types";
import { isRecord } from "../protocols/shared";
import type { ResponsesPayload } from "./types";

const INTERLEAVED_THINKING_BETA = "interleaved-thinking-2025-05-14";
const EFFORT_PRIORITY = ["max", "xhigh", "high", "medium", "low"] as const;
type Effort = (typeof EFFORT_PRIORITY)[number];

export function joinCustomApiUrl(base: string, path: string): string {
  const trimmed = base.replace(/\/+$/, "");
  const root = trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
  return `${root}/${path.replace(/^\/+/, "")}`;
}

export function withStreamingUsage<
  T extends { stream?: boolean | null; stream_options?: { include_usage?: boolean } | null },
>(payload: T, enabled = false): T {
  return enabled && payload.stream && payload.stream_options?.include_usage === undefined
    ? { ...payload, stream_options: { ...payload.stream_options, include_usage: true } }
    : payload;
}

export function hasVisionContent(payload: ResponsesPayload): boolean {
  if (!Array.isArray(payload.input)) return false;
  return payload.input.some(
    (item) =>
      isRecord(item) &&
      Array.isArray(item.content) &&
      item.content.some((part) => isRecord(part) && part.type === "input_image"),
  );
}

export function hasAgentHistory(payload: ResponsesPayload): boolean {
  if (!Array.isArray(payload.input)) return false;
  return payload.input.some(
    (item) =>
      isRecord(item) &&
      (item.role === "assistant" ||
        item.type === "function_call" ||
        item.type === "function_call_output"),
  );
}

function sanitizeOutputConfig(
  outputConfig: AnthropicMessagesPayload["output_config"],
): Exclude<AnthropicMessagesPayload["output_config"], undefined> {
  return isRecord(outputConfig) && outputConfig.effort ? { effort: outputConfig.effort } : null;
}

export function sanitizeAnthropicPayload(
  payload: AnthropicMessagesPayload,
): Record<string, unknown> {
  const { context_management: _cm, ...rest } = payload as AnthropicMessagesPayload & {
    context_management?: unknown;
  };
  const body: Record<string, unknown> = {
    ...rest,
    output_config: sanitizeOutputConfig(payload.output_config),
  };
  for (const key of ["tools", "tool_choice", "output_config"]) {
    if (body[key] == null) delete body[key];
  }
  return body;
}

function pickClosestEffort(requested: Effort, supported: string[] | undefined): Effort {
  const valid = supported?.filter((v): v is Effort => EFFORT_PRIORITY.includes(v as Effort)) ?? [];
  if (!valid.length || valid.includes(requested)) return requested;
  const reqIdx = EFFORT_PRIORITY.indexOf(requested);
  let best = requested;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const e of valid) {
    const idx = EFFORT_PRIORITY.indexOf(e);
    const dist = Math.abs(idx - reqIdx);
    if (dist < bestDist || (dist === bestDist && idx > EFFORT_PRIORITY.indexOf(best))) {
      best = e;
      bestDist = dist;
    }
  }
  return best;
}

function normalizeNativeThinking(
  payload: AnthropicMessagesPayload,
  copilotModel: string,
): AnthropicMessagesPayload {
  const requiresAdaptive =
    copilotModel === "claude-opus-5.5" && payload.thinking?.type === "disabled";
  if (payload.thinking?.type !== "enabled" && !requiresAdaptive) return payload;
  const caps = state.models?.data.find((m) => m.id === copilotModel)?.capabilities;
  if (!requiresAdaptive && !caps?.supports?.adaptive_thinking) return payload;
  const budget = payload.thinking?.budget_tokens;
  const defaultEffort: Effort = !budget
    ? "high"
    : budget <= 2048
      ? "low"
      : budget <= 8192
        ? "medium"
        : "high";
  const requested = payload.output_config?.effort ?? (requiresAdaptive ? "low" : defaultEffort);
  const effort =
    requiresAdaptive && !payload.output_config?.effort
      ? "low"
      : pickClosestEffort(requested, caps?.supports?.reasoning_effort);
  return {
    ...payload,
    thinking: { type: "adaptive" },
    output_config: { ...sanitizeOutputConfig(payload.output_config), effort },
  };
}

export function prepareCopilotNativeRequest(
  payload: AnthropicMessagesPayload,
  copilotModel: string,
  anthropicBeta: string | null,
): {
  body: string;
  anthropicBeta: string | null;
  visionRequest: boolean;
  isAgentCall: boolean;
  stream: boolean;
} {
  const normalized = normalizeNativeThinking(payload, copilotModel);
  const betas =
    anthropicBeta
      ?.split(",")
      .map((b) => b.trim())
      .filter(Boolean) ?? [];
  if (normalized.thinking?.type === "enabled" && normalized.thinking.budget_tokens)
    betas.push(INTERLEAVED_THINKING_BETA);

  const visionRequest = normalized.messages.some(
    (m) => Array.isArray(m.content) && m.content.some((b) => b.type === "image"),
  );
  const isAgentCall = normalized.messages.some(
    (m) =>
      m.role === "assistant" ||
      (Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result")),
  );

  // Strip only defer_loading & strict (Copilot rejects them); keep cache_control for prompt caching.
  const tools = normalized.tools?.map((tool) => {
    const rest = { ...(tool as unknown as Record<string, unknown>) };
    delete rest.defer_loading;
    delete rest.strict;
    return rest;
  });
  const messages = normalized.messages.map((msg) => {
    if (msg.role !== "assistant" || !Array.isArray(msg.content)) return msg;
    return {
      ...msg,
      content: msg.content.filter(
        (b) =>
          b.type !== "thinking" ||
          (b.thinking.trim().length > 0 && b.thinking.trim() !== "Thinking..."),
      ),
    };
  });

  const requestBody: Record<string, unknown> = {
    ...normalized,
    output_config: sanitizeOutputConfig(normalized.output_config),
    tools,
    messages,
    model: copilotModel,
  };
  for (const key of ["tools", "tool_choice", "output_config"]) {
    if (requestBody[key] == null) delete requestBody[key];
  }

  return {
    body: JSON.stringify(requestBody),
    anthropicBeta: betas.length ? [...new Set(betas)].join(",") : null,
    visionRequest,
    isAgentCall,
    stream: !!normalized.stream,
  };
}
