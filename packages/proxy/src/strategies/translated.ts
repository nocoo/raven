import type { SSEMessage } from "hono/streaming";
import type { Strategy, StrategyName } from "../core/strategy";
import { normalizeUsage } from "../core/usage";
import { HTTPError } from "../lib/error";
import type {
  AnthropicMessagesPayload,
  AnthropicResponse,
  AnthropicStreamState,
} from "../protocols/anthropic/types";
import {
  assertChatViaResponsesSupported,
  chatRequestToResponses,
  type ChatViaResponsesClientReq,
} from "../protocols/chat-responses/request";
import {
  mapResponsesFinishReason,
  responsesJsonToChatCompletion,
} from "../protocols/chat-responses/response";
import {
  adaptResponsesEventToChatChunks,
  type ChatViaResponsesStreamState,
  initChatViaResponsesStreamState,
} from "../protocols/chat-responses/stream";
import {
  adaptAnthropicEventToChatSse,
  anthropicResponseToChat,
  type AnthropicToChatStreamState,
  chatRequestToMessages,
  finalizeAnthropicToChatStream,
  initAnthropicToChatStreamState,
  parseAnthropicSseData,
} from "../protocols/cross-format/chat-messages";
import {
  adaptResponsesEventToAnthropicSse,
  finalizeMessagesViaResponsesStream,
  initMessagesViaResponsesStreamState,
  messagesToResponsesPayload,
  type MessagesViaResponsesStreamState,
  responsesJsonToAnthropicMessage,
} from "../protocols/cross-format/messages-to-responses";
import {
  adaptChatChunkToResponsesSse,
  chatJsonToResponses,
  type ChatToResponsesStreamState,
  finalizeChatToResponsesStream,
  initChatToResponsesStreamState,
  MissingChatFinishReasonError,
  parseChatChunk,
  responsesRequestToChat,
} from "../protocols/cross-format/responses-chat";
import { type GeminiPayload, geminiToChat } from "../protocols/gemini/request";
import {
  chatChunkToGemini,
  chatToGemini,
  createGeminiStream,
  finishGeminiStream,
  geminiError,
  type GeminiStreamState,
  GeminiUpstreamError,
  object as geminiObject,
} from "../protocols/gemini/response";
import {
  extractNonStreamingMeta,
  nonCachedInputTokens,
} from "../protocols/responses/copilot-compat";
import { isRecord } from "../protocols/shared";
import { translateToAnthropic } from "../protocols/translate/non-stream-translation";
import {
  createAnthropicStreamState,
  finalizeAnthropicStream,
  translateChunkToAnthropicEvents,
} from "../protocols/translate/stream-translation";
import type {
  ChatCompletionChunk,
  ChatCompletionResponse,
  ChatCompletionsPayload,
  ResponsesPayload,
  UpstreamResult,
} from "../upstream/types";
import { emitUpstreamRawSse, logEmitter } from "../util/logger";
import type { ServerSentEvent } from "../util/sse";
import { isAsyncIterable, streamErrorEvent } from "./passthrough";

export type TranslationMode =
  | "messages-to-chat"
  | "messages-to-responses"
  | "chat-to-messages"
  | "chat-to-responses"
  | "responses-to-chat"
  | "responses-to-messages"
  | "gemini-to-chat";

export interface TranslatedStrategyDeps {
  name: StrategyName;
  mode: TranslationMode;
  send(wire: unknown, signal?: AbortSignal): Promise<UpstreamResult<unknown>>;
  originalModel?: string;
  includeUsage?: boolean;
  copilotSanitize?: boolean;
  exactModel?: boolean;
  sanitizeOrphanedToolResults?: boolean;
  reorderToolResults?: boolean;
  toolCallDebug?: boolean;
  providerName?: string;
  providerFormat?: string | null;
}

interface TranslatedStreamState {
  model: string;
  resolvedModel: string;
  inlineFailed: boolean;
  terminalSeen: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  anthropicOut?: AnthropicStreamState;
  messagesViaResp?: MessagesViaResponsesStreamState;
  anthropicToChat?: AnthropicToChatStreamState;
  chatToResp?: ChatToResponsesStreamState;
  respToChat?: ChatViaResponsesStreamState;
  gemini?: GeminiStreamState;
}

function emitAnthropicEvents(
  events: ReturnType<typeof translateChunkToAnthropicEvents>,
  requestId: string,
  toolCallDebug: boolean,
): SSEMessage[] {
  if (toolCallDebug) {
    for (const ev of events) {
      if (ev.type === "content_block_start" && ev.content_block.type === "tool_use") {
        logEmitter.emitLog({
          ts: Date.now(),
          level: "debug",
          type: "sse_chunk",
          requestId,
          msg: `tool_use started: ${ev.content_block.name}`,
          data: {
            eventType: "tool_use_start",
            toolName: ev.content_block.name,
            toolId: ev.content_block.id,
            blockIndex: ev.index,
          },
        });
      }
    }
  }
  return events.map((ev) => ({ event: ev.type, data: JSON.stringify(ev) }));
}

function must<T>(v: T | undefined, label: string): T {
  if (!v) throw new Error(`Missing ${label} stream state`);
  return v;
}

export function makeTranslatedStrategy(
  deps: TranslatedStrategyDeps,
): Strategy<
  unknown,
  unknown,
  unknown,
  unknown,
  ServerSentEvent,
  SSEMessage,
  TranslatedStreamState
> {
  const { mode } = deps;
  const originalOf = (req: unknown): string => {
    if (deps.originalModel) return deps.originalModel;
    if (isRecord(req) && typeof req.model === "string") return req.model;
    if (isRecord(req) && isRecord(req.payload) && typeof req.payload.model === "string")
      return req.payload.model;
    return "";
  };
  const wireModelOf = (up: unknown): string => {
    if (isRecord(up) && isRecord(up.wire) && typeof up.wire.model === "string")
      return up.wire.model;
    return isRecord(up) && typeof up.model === "string" ? up.model : "";
  };

  return {
    name: deps.name,

    prepare: (req, ctx) => {
      if (mode === "messages-to-chat") return req; // Already translated by composition
      if (mode === "messages-to-responses") {
        return messagesToResponsesPayload(req as AnthropicMessagesPayload, {
          copilotSanitize: deps.copilotSanitize === true,
          exactModel: deps.exactModel ?? true,
          anthropicBeta: ctx.anthropicBeta,
          sanitizeOrphanedToolResults: deps.sanitizeOrphanedToolResults ?? false,
          reorderToolResults: deps.reorderToolResults ?? false,
        });
      }
      if (mode === "chat-to-messages") return chatRequestToMessages(req as ChatCompletionsPayload);
      if (mode === "chat-to-responses") {
        const chat = req as ChatViaResponsesClientReq;
        if (deps.name !== "copilot-chat-via-responses") assertChatViaResponsesSupported(chat);
        const wire = chatRequestToResponses(chat);
        delete (wire as { stream_options?: unknown }).stream_options;
        delete (wire as { includeUsage?: unknown }).includeUsage;
        if (deps.exactModel) wire.model = chat.model;
        return deps.name === "copilot-chat-via-responses"
          ? {
              originalChat: chat,
              includeUsage: chat.stream_options?.include_usage ?? deps.includeUsage ?? false,
              wire,
            }
          : wire;
      }
      if (mode === "responses-to-chat") return responsesRequestToChat(req as ResponsesPayload);
      if (mode === "responses-to-messages")
        return chatRequestToMessages(responsesRequestToChat(req as ResponsesPayload));
      // gemini-to-chat
      const gemini = req as GeminiPayload;
      return {
        wire: geminiToChat(gemini),
        includeThoughts: gemini.generationConfig?.thinkingConfig?.includeThoughts === true,
      };
    },

    dispatch: async (up, ctx) => {
      ctx.signal?.throwIfAborted();
      if (mode === "chat-to-responses" && deps.name === "copilot-chat-via-responses") {
        const wrapped = up as { originalChat: ChatViaResponsesClientReq; wire: ResponsesPayload };
        assertChatViaResponsesSupported(wrapped.originalChat);
        const response = await deps.send(wrapped.wire, ctx.signal);
        return wrapped.wire.stream && isAsyncIterable<ServerSentEvent>(response)
          ? { kind: "stream", chunks: response }
          : { kind: "json", body: response };
      }
      if (mode === "gemini-to-chat") {
        const wrapped = up as { wire: ChatCompletionsPayload };
        let response: UpstreamResult<unknown>;
        try {
          response = await deps.send(wrapped.wire, ctx.signal);
        } catch (error) {
          if (ctx.signal?.aborted || (error instanceof Error && error.name === "TimeoutError"))
            throw error;
          if (error instanceof HTTPError)
            throw new HTTPError("Chat upstream request failed", error.status);
          throw new GeminiUpstreamError("Chat upstream transport or response failed");
        }
        const streaming = isAsyncIterable<ServerSentEvent>(response);
        if (streaming !== wrapped.wire.stream)
          throw new GeminiUpstreamError(
            "Upstream response does not match the requested streaming mode",
          );
        return streaming
          ? { kind: "stream", chunks: response as AsyncIterable<ServerSentEvent> }
          : { kind: "json", body: response };
      }
      const response = await deps.send(up, ctx.signal);
      const wantsStream = isRecord(up) && up.stream === true;
      const streaming =
        isAsyncIterable<ServerSentEvent>(response) && (mode === "messages-to-chat" || wantsStream);
      return streaming
        ? { kind: "stream", chunks: response as AsyncIterable<ServerSentEvent> }
        : { kind: "json", body: response };
    },

    adaptJson: (resp, req) => {
      const model = originalOf(req) || wireModelOf(req);
      if (mode === "messages-to-chat")
        return translateToAnthropic(resp as ChatCompletionResponse, model);
      if (mode === "messages-to-responses") return responsesJsonToAnthropicMessage(resp, model);
      if (mode === "chat-to-messages") return anthropicResponseToChat(resp as AnthropicResponse);
      if (mode === "chat-to-responses") return responsesJsonToChatCompletion(resp, model);
      if (mode === "responses-to-chat") return chatJsonToResponses(resp as ChatCompletionResponse);
      if (mode === "responses-to-messages")
        return chatJsonToResponses(anthropicResponseToChat(resp as AnthropicResponse));
      return chatToGemini(resp, (req as { includeThoughts: boolean }).includeThoughts);
    },

    initStreamState: (req) => {
      const model = originalOf(req) || wireModelOf(req);
      const st: TranslatedStreamState = {
        model,
        resolvedModel: model,
        inlineFailed: false,
        terminalSeen: false,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
      };
      if (mode === "messages-to-chat") st.anthropicOut = createAnthropicStreamState();
      else if (mode === "messages-to-responses")
        st.messagesViaResp = initMessagesViaResponsesStreamState(model);
      else if (mode === "chat-to-responses") {
        const includeUsage =
          deps.name === "copilot-chat-via-responses"
            ? (req as { includeUsage: boolean }).includeUsage
            : (deps.includeUsage ?? false);
        st.respToChat = initChatViaResponsesStreamState({ model, includeUsage });
      } else if (mode === "chat-to-messages")
        st.anthropicToChat = initAnthropicToChatStreamState(model);
      else if (mode === "responses-to-chat") st.chatToResp = initChatToResponsesStreamState(model);
      else if (mode === "responses-to-messages") {
        st.anthropicToChat = initAnthropicToChatStreamState(model);
        st.chatToResp = initChatToResponsesStreamState(model);
      } else {
        const wrapped = req as { wire: ChatCompletionsPayload; includeThoughts: boolean };
        st.gemini = createGeminiStream(wrapped.wire.model, wrapped.includeThoughts);
      }
      return st;
    },

    adaptChunk: (chunk, st, ctx) => {
      if (mode !== "gemini-to-chat")
        emitUpstreamRawSse(ctx.requestId, {
          event: chunk.event,
          data: typeof chunk.data === "string" ? chunk.data : "",
        });

      if (mode === "messages-to-chat") {
        if (!chunk.data || chunk.data === "[DONE]") return [];
        const parsed = JSON.parse(chunk.data) as ChatCompletionChunk;
        if (parsed.model) st.resolvedModel = parsed.model;
        if (parsed.usage) {
          const cached = parsed.usage.prompt_tokens_details?.cached_tokens ?? 0;
          st.inputTokens = (parsed.usage.prompt_tokens ?? 0) - cached;
          st.outputTokens = parsed.usage.completion_tokens ?? 0;
          st.cacheReadTokens = cached;
        }
        return emitAnthropicEvents(
          translateChunkToAnthropicEvents(parsed, must(st.anthropicOut, "anthropic"), st.model),
          ctx.requestId,
          deps.toolCallDebug === true,
        );
      }

      if (mode === "messages-to-responses")
        return adaptResponsesEventToAnthropicSse(chunk, must(st.messagesViaResp, "messages"));

      if (mode === "chat-to-responses")
        return adaptResponsesEventToChatChunks(chunk, must(st.respToChat, "chat"));

      if (mode === "chat-to-messages" || mode === "responses-to-messages") {
        const event = typeof chunk.data === "string" ? parseAnthropicSseData(chunk.data) : null;
        if (!event) return [];
        const anth = must(st.anthropicToChat, "anthropic");
        st.terminalSeen ||= event.type === "message_stop";
        const chatEvents = adaptAnthropicEventToChatSse(event, anth);
        st.inlineFailed = anth.inlineFailed;
        if (mode === "chat-to-messages") return chatEvents;
        const resp = must(st.chatToResp, "responses");
        const out: SSEMessage[] = [];
        for (const ce of chatEvents) {
          const parsed = typeof ce.data === "string" ? parseChatChunk(ce.data) : null;
          if (parsed) out.push(...adaptChatChunkToResponsesSse(parsed, resp));
        }
        st.inlineFailed ||= resp.inlineFailed;
        return out;
      }

      if (mode === "responses-to-chat") {
        const resp = must(st.chatToResp, "responses");
        const data = chunk.data.trim();
        if (data === "[DONE]") {
          resp.upstreamEnd = "done";
          return finalizeChatToResponsesStream(resp);
        }
        if (!data) return [];
        const parsed = parseChatChunk(data);
        if (!parsed) {
          resp.lastFrame = "unparsed";
          resp.unparsedFrameSeen = true;
          return [];
        }
        const events = adaptChatChunkToResponsesSse(parsed, resp);
        st.inlineFailed = resp.inlineFailed;
        st.terminalSeen = resp.done;
        return events;
      }

      return chatChunkToGemini(chunk, must(st.gemini, "gemini"));
    },

    streamOutcome: (st) =>
      st.inlineFailed ||
      st.anthropicToChat?.inlineFailed ||
      st.chatToResp?.inlineFailed ||
      st.gemini?.failed
        ? "error"
        : "success",

    isStreamTerminal: (chunk, st) => {
      if (mode === "messages-to-chat") return chunk.data === "[DONE]";
      if (mode === "messages-to-responses") return must(st.messagesViaResp, "messages").chat.done;
      if (mode === "chat-to-responses") return must(st.respToChat, "chat").done;
      if (mode === "responses-to-chat")
        return must(st.chatToResp, "responses").upstreamEnd === "done";
      if (mode === "gemini-to-chat") {
        const g = must(st.gemini, "gemini");
        return g.done || g.failed;
      }
      return st.terminalSeen;
    },

    finalizeStream: (st, ctx) => {
      if (st.inlineFailed || st.anthropicToChat?.inlineFailed || st.chatToResp?.inlineFailed)
        return [];
      if (mode === "messages-to-chat")
        return emitAnthropicEvents(
          finalizeAnthropicStream(must(st.anthropicOut, "anthropic")),
          ctx.requestId,
          deps.toolCallDebug === true,
        );
      if (mode === "messages-to-responses")
        return finalizeMessagesViaResponsesStream(must(st.messagesViaResp, "messages"));
      if (mode === "chat-to-responses") {
        if (deps.name === "protocol-converted" && !must(st.respToChat, "chat").done)
          throw new Error("Truncated stream: terminal response event was not received");
        return [];
      }
      if (mode === "chat-to-messages")
        return finalizeAnthropicToChatStream(
          must(st.anthropicToChat, "anthropic"),
          deps.includeUsage ?? false,
        );
      if (mode === "responses-to-chat") {
        const resp = must(st.chatToResp, "responses");
        resp.upstreamEnd ??= "eof";
        return finalizeChatToResponsesStream(resp);
      }
      if (mode === "responses-to-messages") {
        const anth = must(st.anthropicToChat, "anthropic");
        const resp = must(st.chatToResp, "responses");
        const out: SSEMessage[] = [];
        for (const ce of finalizeAnthropicToChatStream(anth)) {
          const parsed = typeof ce.data === "string" ? parseChatChunk(ce.data) : null;
          if (parsed) out.push(...adaptChatChunkToResponsesSse(parsed, resp));
        }
        out.push(...finalizeChatToResponsesStream(resp));
        return out;
      }
      return finishGeminiStream(must(st.gemini, "gemini"));
    },

    adaptStreamError: (err) => {
      if (mode === "gemini-to-chat")
        return [{ data: JSON.stringify(geminiError(502, "Upstream Gemini conversion failed")) }];
      if (mode === "responses-to-chat" && err instanceof MissingChatFinishReasonError) {
        return [
          {
            event: "error",
            data: JSON.stringify({
              type: "error",
              code: "upstream_stream_read_error",
              message:
                "Upstream stream ended before a terminal response event: Chat Completions did not provide a usable finish_reason.",
            }),
          },
        ];
      }
      const message =
        err instanceof Error ? err.message : "An upstream error occurred during streaming.";
      if (mode === "messages-to-chat")
        return streamErrorEvent("anthropic", "An unexpected error occurred during streaming.");
      if (mode === "messages-to-responses") return streamErrorEvent("anthropic", message);
      if (mode === "chat-to-messages" || mode === "chat-to-responses")
        return streamErrorEvent("openai", message);
      return [{ event: "error", data: JSON.stringify({ type: "error", message }) }];
    },

    describeEndLog: (result) => {
      const model = originalOf(result.req) || wireModelOf(result.req);
      const routingPath =
        deps.name === "copilot-chat-via-responses"
          ? "chat-via-responses"
          : deps.name === "protocol-converted"
            ? mode
            : undefined;
      const base: Record<string, unknown> = {
        model,
        ...(mode === "messages-to-chat" ? { translatedModel: wireModelOf(result.req) } : {}),
        ...(routingPath ? { routingPath } : {}),
        ...(deps.providerName ? { upstream: deps.providerName } : {}),
        ...(deps.providerFormat ? { upstreamFormat: deps.providerFormat } : {}),
      };
      if (result.kind === "error") return base;

      if (mode === "gemini-to-chat") {
        const resp =
          result.kind === "json"
            ? geminiObject(result.resp)
            : {
                model: must(result.state.gemini, "gemini").model,
                usage: must(result.state.gemini, "gemini").usage,
              };
        const usage = normalizeUsage("openai", resp.usage);
        return {
          model: wireModelOf(result.req),
          resolvedModel: resp.model,
          inputTokens: usage.input_tokens,
          outputTokens: usage.output_tokens,
          cacheReadTokens: usage.cache_read_tokens,
          cacheWriteTokens: usage.cache_write_tokens,
        };
      }

      if (result.kind === "json") {
        if (mode === "messages-to-chat" || mode === "responses-to-chat") {
          const resp = result.resp as ChatCompletionResponse;
          const cache = resp.usage?.prompt_tokens_details?.cached_tokens ?? 0;
          return {
            ...base,
            resolvedModel: resp.model,
            inputTokens: (resp.usage?.prompt_tokens ?? 0) - cache,
            outputTokens: resp.usage?.completion_tokens ?? 0,
            cacheReadTokens: cache,
            ...(mode === "responses-to-chat" ? { cacheWriteTokens: 0 } : {}),
          };
        }
        if (mode === "chat-to-messages" || mode === "responses-to-messages") {
          const resp = result.resp as AnthropicResponse;
          return {
            ...base,
            resolvedModel: resp.model,
            inputTokens: resp.usage?.input_tokens ?? 0,
            outputTokens: resp.usage?.output_tokens ?? 0,
            cacheReadTokens: resp.usage?.cache_read_input_tokens ?? 0,
            cacheWriteTokens: resp.usage?.cache_creation_input_tokens ?? 0,
          };
        }
        const meta = extractNonStreamingMeta(result.resp, model);
        return {
          ...base,
          resolvedModel: meta.resolvedModel,
          inputTokens: nonCachedInputTokens(meta.inputTokens, meta.cachedInputTokens),
          outputTokens: meta.outputTokens,
          cacheReadTokens: meta.cachedInputTokens,
          ...(deps.name === "copilot-chat-via-responses"
            ? {
                stopReason: mapResponsesFinishReason(isRecord(result.resp) ? result.resp : {}),
              }
            : { cacheWriteTokens: 0 }),
        };
      }

      const st = result.state;
      if (mode === "messages-to-chat") {
        const anth = must(st.anthropicOut, "anthropic");
        const toolCallCount = Object.keys(anth.toolCalls).length;
        return {
          ...base,
          resolvedModel: st.resolvedModel,
          inputTokens: st.inputTokens,
          outputTokens: st.outputTokens,
          cacheReadTokens: st.cacheReadTokens,
          stopReason: anth.stopReason,
          toolCallCount,
          ...(deps.toolCallDebug
            ? { toolCallNames: Object.values(anth.toolCalls).map((tc) => tc.name) }
            : {}),
        };
      }
      if (mode === "chat-to-messages" || mode === "responses-to-messages") {
        const anth = must(st.anthropicToChat, "anthropic");
        return {
          ...base,
          resolvedModel: st.model,
          inputTokens: anth.inputTokens,
          outputTokens: anth.outputTokens,
          cacheReadTokens: anth.cacheReadTokens,
          cacheWriteTokens: anth.cacheCreationTokens,
        };
      }
      if (mode === "responses-to-chat") {
        const resp = must(st.chatToResp, "responses");
        return {
          ...base,
          resolvedModel: st.model,
          inputTokens: nonCachedInputTokens(resp.inputTokens, resp.cacheReadTokens),
          outputTokens: resp.outputTokens,
          cacheReadTokens: resp.cacheReadTokens,
          cacheWriteTokens: 0,
        };
      }
      const chat = st.messagesViaResp?.chat ?? must(st.respToChat, "chat");
      return {
        ...base,
        resolvedModel: deps.name === "copilot-chat-via-responses" ? chat.model : st.model,
        inputTokens: nonCachedInputTokens(chat.inputTokens, chat.cacheReadTokens),
        outputTokens: chat.outputTokens,
        cacheReadTokens: chat.cacheReadTokens,
        ...(deps.name === "copilot-chat-via-responses"
          ? { stopReason: chat.finishReason }
          : { cacheWriteTokens: 0 }),
      };
    },
  };
}
