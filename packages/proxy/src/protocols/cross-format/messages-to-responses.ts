import type { SSEMessage } from "hono/streaming";
import { ClientInputError } from "../../lib/error";
import type { ResponsesPayload } from "../../upstream/copilot-responses";
import type { ServerSentEvent } from "../../util/sse";
import type {
  AnthropicMessagesPayload,
  AnthropicStreamEventData,
  AnthropicToolUseBlock,
} from "../anthropic/types";
import { assertChatViaResponsesSupported, chatRequestToResponses } from "../chat-responses/request";
import { responsesJsonToChatCompletion } from "../chat-responses/response";
import {
  adaptResponsesEventToChatChunkObjects,
  type ChatViaResponsesStreamState,
  initChatViaResponsesStreamState,
} from "../chat-responses/stream";
import { sseJson } from "../shared";
import {
  filterContentBlocks,
  sanitizeToolDefinitions,
  stripToolUseFields,
  translateToAnthropic,
  translateToOpenAI,
} from "../translate/non-stream-translation";
import {
  createAnthropicStreamState,
  finalizeAnthropicStream,
  translateChunkToAnthropicEvents,
  translateErrorToAnthropicErrorEvent,
} from "../translate/stream-translation";
import { rejectUnsupportedMessages } from "./reject";

export interface MessagesToResponsesOptions {
  copilotSanitize: boolean;
  exactModel: boolean;
  anthropicBeta?: string | null;
  sanitizeOrphanedToolResults?: boolean;
  reorderToolResults?: boolean;
}

export function messagesToResponsesPayload(
  payload: AnthropicMessagesPayload,
  options: MessagesToResponsesOptions,
): ResponsesPayload {
  const source = options.copilotSanitize ? sanitizeCopilotMessages(payload) : payload;
  rejectUnsupportedMessages(source);
  const chat = translateToOpenAI(source, {
    targetFormat: options.copilotSanitize ? "copilot" : "openai",
    anthropicBeta: options.anthropicBeta ?? null,
    sanitizeOrphanedToolResults: options.sanitizeOrphanedToolResults ?? false,
    reorderToolResults: options.reorderToolResults ?? false,
  });
  if (options.exactModel) chat.model = payload.model;
  if (source.stop_sequences?.length)
    throw new ClientInputError("stop_sequences are not supported on messages-to-responses");
  const chatReq = chat as unknown as Parameters<typeof chatRequestToResponses>[0];
  assertChatViaResponsesSupported(chatReq);
  return chatRequestToResponses(chatReq);
}

export function responsesJsonToAnthropicMessage(body: unknown, originalModel: string) {
  return translateToAnthropic(responsesJsonToChatCompletion(body, originalModel), originalModel);
}

export interface MessagesViaResponsesStreamState {
  chat: ChatViaResponsesStreamState;
  anthropic: ReturnType<typeof createAnthropicStreamState>;
  originalModel: string;
}

export function initMessagesViaResponsesStreamState(
  model: string,
): MessagesViaResponsesStreamState {
  return {
    chat: initChatViaResponsesStreamState({ model, includeUsage: true }),
    anthropic: createAnthropicStreamState(),
    originalModel: model,
  };
}

const anthropicSse = (event: AnthropicStreamEventData): SSEMessage => sseJson(event, event.type);

export function adaptResponsesEventToAnthropicSse(
  chunk: ServerSentEvent,
  state: MessagesViaResponsesStreamState,
): SSEMessage[] {
  if (chunk.data === "[DONE]") return [];
  const { chunks } = adaptResponsesEventToChatChunkObjects(chunk, state.chat);
  const out: SSEMessage[] = [];
  for (const chatChunk of chunks) {
    for (const item of translateChunkToAnthropicEvents(
      chatChunk,
      state.anthropic,
      state.originalModel,
    )) {
      out.push(anthropicSse(item));
    }
  }
  return out;
}

export const finalizeMessagesViaResponsesStream = (
  state: MessagesViaResponsesStreamState,
): SSEMessage[] => finalizeAnthropicStream(state.anthropic).map(anthropicSse);

export const anthropicStreamErrorEvent = (): SSEMessage =>
  anthropicSse(translateErrorToAnthropicErrorEvent());

function sanitizeCopilotMessages(payload: AnthropicMessagesPayload): AnthropicMessagesPayload {
  const copy = structuredClone(payload);
  if (copy.tools) sanitizeToolDefinitions(copy.tools);
  copy.messages = copy.messages.map((message) => {
    if (typeof message.content === "string") return message;
    const blocks = filterContentBlocks(message.content as Array<{ type: string }>);
    for (const block of blocks) {
      if (block.type === "tool_use") stripToolUseFields(block as AnthropicToolUseBlock);
    }
    return { ...message, content: blocks as typeof message.content };
  }) as AnthropicMessagesPayload["messages"];
  return copy;
}
