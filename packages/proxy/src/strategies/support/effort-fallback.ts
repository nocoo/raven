import type { AnthropicMessagesPayload } from "../../protocols/anthropic/types";
import { isRecord } from "../../protocols/shared";
import { logEmitter } from "../../util/logger";

const EFFORT_PRIORITY = ["max", "xhigh", "high", "medium", "low"] as const;
type Effort = (typeof EFFORT_PRIORITY)[number];

export function isValidEffort(value: unknown): value is Effort {
  return typeof value === "string" && EFFORT_PRIORITY.includes(value as Effort);
}

export function pickSupportedEffort(requested: Effort, supported: string[]): Effort | null {
  const idx = EFFORT_PRIORITY.indexOf(requested);
  if (idx === -1) return null;
  const set = new Set(supported);
  for (let i = idx; i < EFFORT_PRIORITY.length; i++) {
    const effort = EFFORT_PRIORITY[i];
    if (effort && set.has(effort)) return effort;
  }
  return null;
}

export function parseReasoningEffortError(
  errorBody: unknown,
): { requestedEffort: Effort; supportedEfforts: Effort[] } | null {
  if (!isRecord(errorBody) || !isRecord(errorBody.error)) return null;
  const { code, message } = errorBody.error;
  if (code !== "invalid_reasoning_effort" || typeof message !== "string") return null;
  const requested = message.match(/effort "(\w+)" is not supported/)?.[1];
  if (!isValidEffort(requested)) return null;
  const supported =
    message
      .match(/supported values: \[([^\]]+)\]/)?.[1]
      ?.split(",")
      .map((s) => s.trim())
      .filter(isValidEffort) ?? [];
  return { requestedEffort: requested, supportedEfforts: supported };
}

export function adjustEffortInPayload(
  payload: AnthropicMessagesPayload,
  fallbackEffort: Effort | null,
): AnthropicMessagesPayload {
  if (fallbackEffort === null) {
    const { output_config: _, ...rest } = payload;
    return rest as AnthropicMessagesPayload;
  }
  return { ...payload, output_config: { ...payload.output_config, effort: fallbackEffort } };
}

export function logEffortFallback(
  requestId: string,
  copilotModel: string,
  originalEffort: Effort,
  fallbackEffort: Effort | null,
): void {
  logEmitter.emitLog({
    ts: Date.now(),
    level: "warn",
    type: "system",
    requestId,
    msg: `reasoning effort fallback: ${originalEffort} → ${fallbackEffort ?? "removed"}`,
    data: { model: copilotModel, originalEffort, fallbackEffort },
  });
}
