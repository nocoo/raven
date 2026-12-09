import { ClientInputError } from "../../lib/error";
import type { ChatCompletionsPayload } from "../../upstream/copilot-openai";
import type { ResponsesPayload } from "../../upstream/copilot-responses";
import { type AnthropicMessagesPayload, isServerSideTool } from "../anthropic/types";
import { isRecord } from "../shared";

const MESSAGE_BLOCKS = new Set(["text", "image", "tool_use", "tool_result", "thinking"]);
const RESPONSES_ITEM_TYPES = new Set(["message", "function_call", "function_call_output"]);
const RESPONSES_PART_TYPES = new Set(["input_text", "output_text", "input_image"]);

function unsupported(subject: string): never {
  throw new ClientInputError(`${subject} is not supported on this conversion`);
}

export function rejectUnsupportedMessages(payload: AnthropicMessagesPayload): void {
  if (payload.top_k != null) unsupported("top_k");
  if (payload.service_tier != null) unsupported("service_tier");
  for (const tool of payload.tools ?? []) {
    if (isServerSideTool(tool) || (tool.type != null && tool.type !== "custom"))
      unsupported(`tool type ${tool.type ?? "unknown"}`);
  }
  for (const message of payload.messages) {
    if (typeof message.content === "string") continue;
    for (const block of message.content) {
      if (!MESSAGE_BLOCKS.has(block.type)) unsupported(`content block ${block.type}`);
    }
  }
}

export function rejectUnsupportedChat(payload: ChatCompletionsPayload): void {
  const extra = payload as ChatCompletionsPayload & {
    n?: number | null;
    modalities?: unknown;
    audio?: unknown;
    prediction?: unknown;
    store?: unknown;
    previous_response_id?: unknown;
  };
  if (extra.n != null && extra.n !== 1) unsupported("n");
  if (extra.modalities != null || extra.audio != null || extra.prediction != null)
    throw new ClientInputError("audio and prediction fields are not supported on this conversion");
  if (extra.store != null || extra.previous_response_id != null)
    throw new ClientInputError("stateful chat fields are not supported on this conversion");
  if (payload.response_format != null) unsupported("response_format");
  for (const tool of payload.tools ?? []) {
    const type = (tool as { type?: string }).type;
    if (type != null && type !== "function") unsupported(`tool type ${type}`);
  }
  for (const message of payload.messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      const type = (part as { type?: string }).type;
      if (type !== "text" && type !== "image_url") unsupported(`content part ${type ?? "unknown"}`);
    }
  }
}

export function rejectUnsupportedResponses(payload: ResponsesPayload): void {
  if (
    payload.previous_response_id != null ||
    payload.conversation != null ||
    payload.prompt != null
  )
    throw new ClientInputError(
      "previous_response_id, conversation and prompt are not supported on this conversion",
    );
  if (Array.isArray(payload.tools)) {
    for (const tool of payload.tools) {
      if (!isRecord(tool)) continue;
      if (tool.type != null && tool.type !== "function")
        unsupported(`tool type ${String(tool.type)}`);
    }
  }
  if (typeof payload.input === "string" || payload.input == null) return;
  if (!Array.isArray(payload.input))
    throw new ClientInputError("responses input must be a string or item list");
  for (const item of payload.input) {
    if (typeof item === "string") continue;
    if (!isRecord(item)) unsupported("responses input item");
    if (item.encrypted_content != null) unsupported("encrypted reasoning");
    const type = typeof item.type === "string" ? item.type : "message";
    if (item.role != null && type === "message") {
      rejectResponsesContent(item.content);
      continue;
    }
    if (!RESPONSES_ITEM_TYPES.has(type)) unsupported(`responses item ${type}`);
    if (type === "message") rejectResponsesContent(item.content);
  }
}

function rejectResponsesContent(content: unknown): void {
  if (typeof content === "string" || content == null) return;
  if (!Array.isArray(content)) unsupported("responses message content");
  for (const part of content) {
    if (!isRecord(part)) unsupported("responses content part");
    if (part.encrypted_content != null) unsupported("encrypted reasoning");
    const type = typeof part.type === "string" ? part.type : "input_text";
    if (!RESPONSES_PART_TYPES.has(type)) unsupported(`responses content ${type}`);
  }
}
