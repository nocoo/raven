import type { ServerSentEvent } from "../../util/sse";
import { isRecord } from "../shared";

export class GeminiUpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeminiUpstreamError";
  }
}

export function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new GeminiUpstreamError("Expected an upstream object");
  return value;
}

const GEMINI_STATUSES: Record<number, string> = {
  400: "INVALID_ARGUMENT",
  401: "UNAUTHENTICATED",
  403: "PERMISSION_DENIED",
  404: "NOT_FOUND",
  429: "RESOURCE_EXHAUSTED",
  499: "CANCELLED",
  500: "INTERNAL",
  502: "UNAVAILABLE",
  503: "UNAVAILABLE",
  504: "DEADLINE_EXCEEDED",
};

export const geminiError = (code: number, message: string) => ({
  error: { code, message, status: GEMINI_STATUSES[code] ?? "UNKNOWN" },
});

const nonNegInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

export function geminiUsage(value: unknown): Record<string, number> | undefined {
  if (value == null) return undefined;
  const usage = object(value);
  const result: Record<string, number> = {};
  for (const [key, field] of [
    ["prompt_tokens", "promptTokenCount"],
    ["completion_tokens", "candidatesTokenCount"],
    ["total_tokens", "totalTokenCount"],
  ] as const) {
    if (nonNegInt(usage[key])) result[field] = usage[key];
  }
  const promptDetails = isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : null;
  if (nonNegInt(promptDetails?.cached_tokens))
    result.cachedContentTokenCount = promptDetails.cached_tokens;
  const compDetails = isRecord(usage.completion_tokens_details)
    ? usage.completion_tokens_details
    : null;
  const thoughts = compDetails?.reasoning_tokens ?? usage.reasoning_tokens;
  if (
    nonNegInt(thoughts) &&
    (result.candidatesTokenCount === undefined || thoughts <= result.candidatesTokenCount)
  ) {
    result.thoughtsTokenCount = thoughts;
    if (result.candidatesTokenCount !== undefined) result.candidatesTokenCount -= thoughts;
  }
  return Object.keys(result).length ? result : undefined;
}

export function geminiFinish(value: unknown): string {
  if (value === "stop" || value === "tool_calls" || value === "function_call") return "STOP";
  if (value === "length") return "MAX_TOKENS";
  if (value === "content_filter") return "SAFETY";
  throw new GeminiUpstreamError("Unsupported upstream finish reason");
}

export function geminiFunctionCall(id: unknown, name: unknown, args: unknown) {
  if (
    typeof id !== "string" ||
    !id ||
    typeof name !== "string" ||
    !name ||
    typeof args !== "string"
  )
    throw new GeminiUpstreamError("Incomplete upstream function call");
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    throw new GeminiUpstreamError("Invalid upstream function arguments");
  }
  return { functionCall: { id, name, args: object(parsed) } };
}

export function geminiTextParts(message: Record<string, unknown>, includeThoughts: boolean) {
  const parts: Record<string, unknown>[] = [];
  let reasoning = "";
  for (const field of ["reasoning_content", "reasoning_text"] as const) {
    const text = message[field];
    if (text == null) continue;
    if (typeof text !== "string") throw new GeminiUpstreamError("Unsupported upstream content");
    if (!reasoning && text) reasoning = text;
  }
  if (includeThoughts && reasoning) parts.push({ text: reasoning, thought: true });
  for (const field of ["content", "refusal"] as const) {
    const text = message[field];
    if (text == null) continue;
    if (typeof text !== "string") throw new GeminiUpstreamError("Unsupported upstream content");
    if (text) parts.push({ text });
  }
  return parts;
}

export function chatToGemini(value: unknown, includeThoughts: boolean) {
  const response = object(value);
  if (response.error) throw new GeminiUpstreamError("Upstream returned an error response");
  if (!Array.isArray(response.choices) || !response.choices.length)
    throw new GeminiUpstreamError("Upstream returned no choices");
  const candidates = response.choices.map((raw) => {
    const choice = object(raw);
    if (!nonNegInt(choice.index)) throw new GeminiUpstreamError("Invalid upstream choice index");
    const message = object(choice.message);
    if (message.function_call != null && message.tool_calls == null)
      throw new GeminiUpstreamError("Unsupported legacy upstream function_call");
    const parts = geminiTextParts(message, includeThoughts);
    const finishReason = message.refusal ? "SAFETY" : geminiFinish(choice.finish_reason);
    if (finishReason === "STOP" && message.tool_calls != null) {
      if (!Array.isArray(message.tool_calls))
        throw new GeminiUpstreamError("Invalid upstream tool calls");
      for (const rawCall of message.tool_calls) {
        const call = object(rawCall);
        if (call.type !== "function")
          throw new GeminiUpstreamError("Unsupported upstream tool type");
        const fn = object(call.function);
        parts.push(geminiFunctionCall(call.id, fn.name, fn.arguments));
      }
    }
    return { index: choice.index, content: { role: "model", parts }, finishReason };
  });
  const usageMetadata = geminiUsage(response.usage);
  return {
    candidates,
    ...(typeof response.model === "string" ? { modelVersion: response.model } : {}),
    ...(typeof response.id === "string" ? { responseId: response.id } : {}),
    ...(usageMetadata ? { usageMetadata } : {}),
  };
}

// --- Streaming Chat -> Gemini ---
export interface GeminiStreamState {
  model: string;
  responseId?: string;
  includeThoughts: boolean;
  done: boolean;
  failed: boolean;
  usage?: unknown;
  choices: Map<
    number,
    {
      finished: boolean;
      refused: boolean;
      calls: Map<number, { id: string; name: string; args: string }>;
    }
  >;
}

export function createGeminiStream(model: string, includeThoughts: boolean): GeminiStreamState {
  return { model, includeThoughts, done: false, failed: false, choices: new Map() };
}

export function chatChunkToGemini(
  chunk: ServerSentEvent,
  state: GeminiStreamState,
): { data: string }[] {
  if (state.done || state.failed) return [];
  const data = chunk.data?.trim();
  if (!data) return [];
  if (data === "[DONE]") {
    if (!state.choices.size || [...state.choices.values()].some((c) => !c.finished))
      throw new GeminiUpstreamError("Truncated upstream choices");
    state.done = true;
    return [];
  }
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    throw new GeminiUpstreamError("Malformed upstream stream JSON");
  }
  const body = object(value);
  if (chunk.event === "error" || body.error) {
    state.failed = true;
    return [{ data: JSON.stringify(geminiError(502, "Upstream stream failed")) }];
  }
  if (typeof body.model === "string") state.model = body.model;
  if (typeof body.id === "string") state.responseId = body.id;
  if (body.usage != null) state.usage = body.usage;
  if (!Array.isArray(body.choices))
    throw new GeminiUpstreamError("Upstream stream omitted choices");

  const candidates: Record<string, unknown>[] = [];
  for (const raw of body.choices) {
    const choice = object(raw);
    if (!nonNegInt(choice.index)) throw new GeminiUpstreamError("Invalid upstream choice index");
    let acc = state.choices.get(choice.index);
    if (!acc) {
      acc = { finished: false, refused: false, calls: new Map() };
      state.choices.set(choice.index, acc);
    }
    if (acc.finished) throw new GeminiUpstreamError("Upstream content followed a finished choice");
    const delta = object(choice.delta);
    if (delta.function_call != null && delta.tool_calls == null)
      throw new GeminiUpstreamError("Unsupported legacy upstream function_call");
    acc.refused ||= typeof delta.refusal === "string" && delta.refusal.length > 0;
    const parts = geminiTextParts(delta, state.includeThoughts);
    if (delta.tool_calls != null) {
      if (!Array.isArray(delta.tool_calls))
        throw new GeminiUpstreamError("Invalid streamed tool calls");
      for (const rawCall of delta.tool_calls) {
        const call = object(rawCall);
        if (call.type != null && call.type !== "function")
          throw new GeminiUpstreamError("Unsupported streamed tool type");
        if (!nonNegInt(call.index)) throw new GeminiUpstreamError("Invalid streamed tool index");
        const tool = acc.calls.get(call.index) ?? { id: "", name: "", args: "" };
        if (call.id != null) {
          if (typeof call.id !== "string" || (tool.id && tool.id !== call.id))
            throw new GeminiUpstreamError("Unstable streamed tool ID");
          tool.id = call.id;
        }
        if (call.function != null) {
          const fn = object(call.function);
          if (fn.name != null) {
            if (typeof fn.name !== "string")
              throw new GeminiUpstreamError("Invalid streamed function name");
            tool.name += fn.name;
          }
          if (fn.arguments != null) {
            if (typeof fn.arguments !== "string")
              throw new GeminiUpstreamError("Invalid streamed function arguments");
            tool.args += fn.arguments;
          }
        }
        acc.calls.set(call.index, tool);
      }
    }
    let finishReason: string | undefined;
    if (choice.finish_reason != null && choice.finish_reason !== "") {
      finishReason = acc.refused ? "SAFETY" : geminiFinish(choice.finish_reason);
      if (finishReason === "STOP") {
        for (const [, call] of [...acc.calls.entries()].sort(([a], [b]) => a - b))
          parts.push(geminiFunctionCall(call.id, call.name, call.args));
      }
      acc.finished = true;
    }
    if (parts.length || finishReason)
      candidates.push({
        index: choice.index,
        content: { role: "model", parts },
        ...(finishReason ? { finishReason } : {}),
      });
  }
  const usageMetadata = geminiUsage(body.usage);
  if (!candidates.length && !usageMetadata) return [];
  return [
    {
      data: JSON.stringify({
        candidates,
        modelVersion: state.model,
        ...(state.responseId ? { responseId: state.responseId } : {}),
        ...(usageMetadata ? { usageMetadata } : {}),
      }),
    },
  ];
}

export function finishGeminiStream(state: GeminiStreamState): { data: string }[] {
  if (!state.done && !state.failed)
    throw new GeminiUpstreamError("Truncated upstream stream: missing terminator");
  return [];
}
