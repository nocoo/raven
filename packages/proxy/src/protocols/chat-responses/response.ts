import type { ChatCompletionResponse, ToolCall } from "../../upstream/copilot-openai";
import { isRecord } from "../shared";
import type { ChatFinishReason } from "./request";

export class ResponsesProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResponsesProtocolError";
  }
}

export function isResponsesFailure(body: unknown): boolean {
  if (!isRecord(body)) return false;
  return body.status === "failed" || body.error != null;
}

export function responsesFailureMessage(body: unknown): string {
  if (!isRecord(body)) return "Responses upstream failed";
  if (isRecord(body.error) && typeof body.error.message === "string" && body.error.message)
    return body.error.message;
  if (typeof body.error === "string" && body.error) return body.error;
  return `Responses upstream failed (status=${String(body.status ?? "unknown")})`;
}

export function mapIncompleteReason(reason: unknown): ChatFinishReason | null {
  const s = typeof reason === "string" ? reason.toLowerCase() : "";
  if (s.includes("max_output") || s.includes("max_token") || s === "length") return "length";
  if (s.includes("content_filter")) return "content_filter";
  return null;
}

export function mapResponsesFinishReason(body: {
  status?: unknown;
  incomplete_details?: { reason?: unknown } | null;
  output?: unknown;
}): ChatFinishReason {
  if (
    Array.isArray(body.output) &&
    body.output.some((item) => isRecord(item) && item.type === "function_call")
  )
    return "tool_calls";
  if (body.status === "incomplete")
    return mapIncompleteReason(body.incomplete_details?.reason) ?? "stop";
  return "stop";
}

export function responsesJsonToChatCompletion(
  body: unknown,
  fallbackModel: string,
): ChatCompletionResponse {
  if (isResponsesFailure(body)) throw new ResponsesProtocolError(responsesFailureMessage(body));
  const b = isRecord(body) ? body : {};
  const model = typeof b.model === "string" && b.model ? b.model : fallbackModel;
  const id = typeof b.id === "string" && b.id ? b.id : "resp_unknown";
  const created =
    typeof b.created_at === "number" ? Math.floor(b.created_at) : Math.floor(Date.now() / 1000);
  const { content, toolCalls, refusal } = extractOutput(b.output);
  const finish_reason = mapResponsesFinishReason(b);
  const usage = isRecord(b.usage) ? b.usage : null;
  const prompt_tokens = typeof usage?.input_tokens === "number" ? usage.input_tokens : 0;
  const completion_tokens = typeof usage?.output_tokens === "number" ? usage.output_tokens : 0;
  const total_tokens =
    typeof usage?.total_tokens === "number"
      ? usage.total_tokens
      : prompt_tokens + completion_tokens;
  const hasTools = toolCalls !== null && toolCalls.length > 0;
  const messageContent =
    (hasTools || refusal) && (content === "" || content == null) ? null : content;

  return {
    id,
    object: "chat.completion",
    created,
    model,
    system_fingerprint: null,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: messageContent,
          tool_calls: hasTools ? toolCalls : null,
          ...(refusal ? { refusal } : {}),
        },
        logprobs: null,
        finish_reason,
      },
    ],
    usage: usage
      ? { prompt_tokens, completion_tokens, total_tokens, prompt_tokens_details: null }
      : null,
  };
}

function extractOutput(output: unknown): {
  content: string | null;
  toolCalls: ToolCall[] | null;
  refusal: string | null;
} {
  if (!Array.isArray(output)) return { content: null, toolCalls: null, refusal: null };
  const textParts: string[] = [];
  const refusalParts: string[] = [];
  const toolCalls: ToolCall[] = [];

  for (const item of output) {
    if (!isRecord(item)) continue;
    if (item.type === "function_call") {
      const callId = typeof item.call_id === "string" ? item.call_id : "";
      if (!callId)
        throw new ResponsesProtocolError(
          "function_call missing call_id; cannot map to chat tool_calls[].id",
        );
      const name = typeof item.name === "string" ? item.name : "";
      if (!name)
        throw new ResponsesProtocolError(
          "function_call missing name; cannot map to chat tool_calls",
        );
      toolCalls.push({
        id: callId,
        type: "function",
        function: {
          name,
          arguments:
            typeof item.arguments === "string"
              ? item.arguments
              : JSON.stringify(item.arguments ?? {}),
        },
      });
      continue;
    }
    if (typeof item.refusal === "string" && item.refusal) refusalParts.push(item.refusal);
    if (item.type === "message" || item.content != null) {
      if (typeof item.content === "string") textParts.push(item.content);
      else if (Array.isArray(item.content)) {
        for (const p of item.content) {
          if (!isRecord(p)) continue;
          if (p.type === "refusal" && typeof p.refusal === "string") {
            refusalParts.push(p.refusal);
            continue;
          }
          if (typeof p.refusal === "string" && p.refusal) refusalParts.push(p.refusal);
          if (
            (p.type === "output_text" || p.type === "text" || p.text != null) &&
            typeof p.text === "string" &&
            p.type !== "refusal"
          ) {
            textParts.push(p.text);
          }
        }
      }
    }
  }

  return {
    content: textParts.length
      ? textParts.join("")
      : toolCalls.length || refusalParts.length
        ? null
        : "",
    toolCalls: toolCalls.length ? toolCalls : null,
    refusal: refusalParts.length ? refusalParts.join("") : null,
  };
}
