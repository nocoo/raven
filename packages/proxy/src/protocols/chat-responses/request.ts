import { ClientInputError } from "../../lib/error";
import type { ChatCompletionsPayload, Message } from "../../upstream/copilot-openai";
import type { ResponsesPayload } from "../../upstream/copilot-responses";
import { sanitizeCopilotResponsesSampling } from "../responses/copilot-compat";
import { isRecord } from "../shared";

export interface ChatViaResponsesClientReq {
  model: string;
  messages: Message[];
  stream?: boolean | null;
  stream_options?: { include_usage?: boolean } | null;
  max_tokens?: number | null;
  max_completion_tokens?: number | null;
  n?: number | null;
  stop?: string | string[] | null;
  temperature?: number | null;
  top_p?: number | null;
  user?: string | null;
  tools?: Array<{
    type: "function";
    function: {
      name: string;
      description?: string | null;
      parameters?: Record<string, unknown>;
      strict?: boolean;
    };
  }> | null;
  tool_choice?: ChatCompletionsPayload["tool_choice"];
  response_format?:
    | { type: "text" }
    | { type: "json_object" }
    | { type: "json_schema"; json_schema: Record<string, unknown> }
    | null;
  reasoning_effort?: ChatCompletionsPayload["reasoning_effort"];
  [key: string]: unknown;
}

export interface ChatViaResponsesUpReq {
  originalChat: ChatViaResponsesClientReq;
  includeUsage: boolean;
  responsesPayload: ResponsesPayload;
}

export type ChatFinishReason = "stop" | "length" | "tool_calls" | "content_filter";

const PASSTHROUGH_KEYS = ["temperature", "top_p", "user"] as const;

export function assertChatViaResponsesSupported(chat: ChatViaResponsesClientReq): void {
  if (chat.n != null && chat.n !== 1)
    throw new ClientInputError(
      `n=${chat.n} is not supported on chat-via-responses shim; only n=1 is allowed`,
    );
  if (
    chat.stop != null &&
    !(
      (typeof chat.stop === "string" && chat.stop.length === 0) ||
      (Array.isArray(chat.stop) && chat.stop.length === 0)
    )
  ) {
    throw new ClientInputError("stop is not supported on chat-via-responses shim");
  }
}

export function chatRequestToResponses(chat: ChatViaResponsesClientReq): ResponsesPayload {
  const maxOut = chat.max_completion_tokens ?? chat.max_tokens ?? undefined;
  const payload: ResponsesPayload = {
    model: chat.model,
    input: messagesToInput(chat.messages),
    stream: !!chat.stream,
  };
  if (maxOut != null) payload.max_output_tokens = maxOut;
  if (chat.tools?.length) {
    payload.tools = chat.tools.map((t) => ({
      type: "function" as const,
      name: t.function.name,
      description: t.function.description ?? undefined,
      parameters: t.function.parameters ?? {},
      strict: t.function.strict ?? false,
    }));
  }
  if (chat.tool_choice != null) {
    const tc = chat.tool_choice;
    payload.tool_choice =
      isRecord(tc) && tc.type === "function" && isRecord(tc.function) && tc.function.name
        ? { type: "function", name: tc.function.name }
        : tc;
  }
  if (chat.response_format != null) {
    const rf = chat.response_format;
    payload.text =
      rf.type === "json_schema"
        ? { format: { type: "json_schema", ...(("json_schema" in rf && rf.json_schema) || {}) } }
        : { format: { type: rf.type } };
  }
  if (chat.reasoning_effort != null) payload.reasoning = { effort: chat.reasoning_effort };
  for (const k of PASSTHROUGH_KEYS) {
    if (chat[k] != null) payload[k] = chat[k];
  }
  return sanitizeCopilotResponsesSampling(payload);
}

function messagesToInput(messages: Message[]): unknown[] {
  const input: unknown[] = [];
  for (const msg of messages) {
    if (msg.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: msg.tool_call_id ?? "",
        output: contentToString(msg.content),
      });
    } else if (msg.role === "assistant") {
      if (msg.content != null && msg.content !== "")
        input.push({ role: "assistant", content: contentToInputParts(msg.content) });
      for (const tc of msg.tool_calls ?? []) {
        input.push({
          type: "function_call",
          call_id: tc.id,
          name: tc.function.name,
          arguments: tc.function.arguments,
        });
      }
    } else {
      input.push({ role: msg.role, content: contentToInputParts(msg.content) });
    }
  }
  return input;
}

function contentToString(content: unknown): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return String(content);
  return content.map((p) => (isRecord(p) && "text" in p ? String(p.text ?? "") : "")).join("");
}

function contentToInputParts(content: unknown): unknown {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return String(content);
  const parts: unknown[] = [];
  for (const part of content) {
    if (!isRecord(part)) continue;
    if (part.type === "text" || part.text != null) {
      parts.push({ type: "input_text", text: typeof part.text === "string" ? part.text : "" });
    } else if (part.type === "image_url") {
      const url =
        typeof part.image_url === "string"
          ? part.image_url
          : isRecord(part.image_url) && typeof part.image_url.url === "string"
            ? part.image_url.url
            : undefined;
      if (url) parts.push({ type: "input_image", image_url: url });
    }
  }
  if (parts.length === 0) return "";
  if (parts.length === 1 && isRecord(content[0]) && content[0].type === "text") {
    return (parts[0] as { text?: string }).text ?? "";
  }
  return parts;
}
