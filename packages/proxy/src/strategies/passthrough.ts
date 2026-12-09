import type { SSEMessage } from "hono/streaming";
import type { Strategy, StrategyName } from "../core/strategy";
import { HTTPError } from "../lib/error";
import type { AnthropicMessagesPayload, AnthropicResponse } from "../protocols/anthropic/types";
import {
  type AgentArgumentState,
  type AgentToolAliases,
  extractNonStreamingMeta,
  isTerminalResponseEvent,
  markPlaintextAgentArguments,
  nonCachedInputTokens,
  normalizeCopilotItemIds,
  preparePlaintextAgentTasks,
  sanitizeCopilotResponsesSampling,
} from "../protocols/responses/copilot-compat";
import { isRecord, parseJsonObject } from "../protocols/shared";
import { translateErrorToAnthropicErrorEvent } from "../protocols/translate/stream-translation";
import type { ChatCompletionResponse, ResponsesPayload, UpstreamResult } from "../upstream/types";
import { emitUpstreamRawSse, logEmitter } from "../util/logger";
import type { ServerSentEvent } from "../util/sse";
import {
  type NamespaceToolMapping,
  prepareResponsesTools,
  restoreNamespacedFunctionCalls,
} from "./copilot-responses-tools";
import {
  adjustEffortInPayload,
  logEffortFallback,
  parseReasoningEffortError,
  pickSupportedEffort,
} from "./support/effort-fallback";

export function isAsyncIterable<T>(value: unknown): value is AsyncIterable<T> {
  return Boolean(value) && typeof (value as AsyncIterable<T>)[Symbol.asyncIterator] === "function";
}

export function isInlineStreamError(event: string | null, parsed?: unknown): boolean {
  if (event === "error" || event === "response.failed") return true;
  if (!isRecord(parsed)) return false;
  return parsed.type === "error" || parsed.type === "response.failed" || parsed.error != null;
}

export function streamErrorEvent(
  protocol: "anthropic" | "openai" | "responses",
  message = "An upstream error occurred during streaming.",
  nativeGeneric = false,
): SSEMessage[] {
  if (protocol === "anthropic") {
    const body = nativeGeneric
      ? { type: "error", error: { type: "api_error", message } }
      : { ...translateErrorToAnthropicErrorEvent(), error: { type: "api_error", message } };
    return [{ event: "error", data: JSON.stringify(body) }];
  }
  if (protocol === "responses") {
    return [
      {
        event: "error",
        data: JSON.stringify({ error: { type: "server_error", code: "stream_error", message } }),
      },
    ];
  }
  return [
    { data: JSON.stringify({ error: { message, type: "server_error", code: "stream_error" } }) },
  ];
}

export type PassthroughProtocol = "anthropic" | "openai" | "responses";

export interface PassthroughStrategyDeps {
  name: StrategyName;
  protocol: PassthroughProtocol;
  copilot: boolean;
  send(payload: unknown, signal?: AbortSignal): Promise<UpstreamResult<unknown>>;
  allowEffortRepair?: boolean;
  toolCallDebug?: boolean;
  plaintextAgentTasks?: boolean;
  providerName?: string;
  providerFormat?: string | null;
  requireTerminalOnEof?: boolean;
  routingPath?: string;
  copilotModel?: string;
}

interface PassthroughStreamState {
  inlineFailed: boolean;
  terminalSeen: boolean;
  model: string;
  resolvedModel: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  toolCallIds: Set<string>;
  itemIdsByOutputIndex: Map<number, string>;
  namespaceToolMapping?: NamespaceToolMapping;
  plaintextAgentTools?: AgentToolAliases;
  agentArgumentState?: AgentArgumentState;
}

const NO_AGENT_TOOLS: AgentToolAliases = new Map();

export function makePassthroughStrategy(
  deps: PassthroughStrategyDeps,
): Strategy<
  unknown,
  unknown,
  unknown,
  unknown,
  ServerSentEvent,
  SSEMessage,
  PassthroughStreamState
> {
  const nsMappings = new WeakMap<object, NamespaceToolMapping>();
  const agentAliases = new WeakMap<object, AgentToolAliases>();
  const isCopilotResponses = deps.protocol === "responses" && deps.copilot;

  const modelOf = (req: unknown): string =>
    isRecord(req) && typeof req.model === "string" ? req.model : "";

  return {
    name: deps.name,

    prepare: (req) => {
      if (!isCopilotResponses) return req;
      const sanitized = sanitizeCopilotResponsesSampling(req as ResponsesPayload);
      let candidate = sanitized;
      let aliases: AgentToolAliases | undefined;
      if (deps.plaintextAgentTasks) {
        const res = preparePlaintextAgentTasks(sanitized);
        candidate = res.request;
        if (res.toolNames.size > 0) aliases = res.toolNames;
      }
      const { payload: prepared, mapping } = prepareResponsesTools(candidate);
      if (mapping.size > 0) nsMappings.set(prepared, mapping);
      if (aliases) agentAliases.set(prepared, aliases);
      return prepared;
    },

    dispatch: async (up, ctx) => {
      let response: UpstreamResult<unknown>;
      if (deps.name === "copilot-native") {
        try {
          response = await deps.send(up, ctx.signal);
        } catch (error) {
          if (
            !(error instanceof HTTPError) ||
            ctx.signal?.aborted ||
            error.status !== 400 ||
            deps.allowEffortRepair === false
          )
            throw error;
          const errBody = parseJsonObject(error.responseBody);
          const effortErr = errBody ? parseReasoningEffortError(errBody) : null;
          if (!effortErr) throw error;
          const fallback = pickSupportedEffort(
            effortErr.requestedEffort,
            effortErr.supportedEfforts,
          );
          logEffortFallback(
            ctx.requestId,
            deps.copilotModel ?? modelOf(up),
            effortErr.requestedEffort,
            fallback,
          );
          response = await deps.send(
            adjustEffortInPayload(up as AnthropicMessagesPayload, fallback),
            ctx.signal,
          );
        }
      } else {
        response = await deps.send(up, ctx.signal);
      }
      const wantsStream = isRecord(up) && up.stream === true;
      if (
        isAsyncIterable<ServerSentEvent>(response) &&
        (deps.protocol !== "responses" || wantsStream)
      ) {
        return { kind: "stream", chunks: response };
      }
      return { kind: "json", body: response };
    },

    adaptJson: (resp, req) => {
      if (!isCopilotResponses || !isRecord(req)) return resp;
      return markPlaintextAgentArguments(
        restoreNamespacedFunctionCalls(resp, nsMappings.get(req)),
        agentAliases.get(req) ?? NO_AGENT_TOOLS,
      );
    },

    initStreamState: (req) => {
      const model = modelOf(req);
      const ns = isRecord(req) ? nsMappings.get(req) : undefined;
      const aliases = isRecord(req) ? agentAliases.get(req) : undefined;
      return {
        inlineFailed: false,
        terminalSeen: false,
        model,
        resolvedModel: deps.copilotModel ?? model,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        toolCallIds: new Set(),
        itemIdsByOutputIndex: new Map(),
        ...(ns ? { namespaceToolMapping: ns } : {}),
        ...(aliases ? { plaintextAgentTools: aliases, agentArgumentState: new Map() } : {}),
      };
    },

    adaptChunk: (chunk, st, ctx) => {
      st.inlineFailed ||= isInlineStreamError(chunk.event);
      if (deps.name !== "custom-anthropic")
        emitUpstreamRawSse(ctx.requestId, { event: chunk.event, data: chunk.data });

      if (deps.protocol === "anthropic") {
        const parsed = parseJsonObject(chunk.data);
        if (parsed) {
          st.inlineFailed ||= isInlineStreamError(chunk.event, parsed);
          st.terminalSeen ||= parsed.type === "message_stop";
          if (parsed.type === "message_start" && isRecord(parsed.message)) {
            if (typeof parsed.message.model === "string") st.resolvedModel = parsed.message.model;
            const u = isRecord(parsed.message.usage) ? parsed.message.usage : null;
            if (u) {
              if (typeof u.input_tokens === "number") st.inputTokens = u.input_tokens;
              st.cacheReadTokens =
                typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : 0;
              st.cacheWriteTokens =
                typeof u.cache_creation_input_tokens === "number"
                  ? u.cache_creation_input_tokens
                  : 0;
            }
          }
          if (parsed.type === "message_delta" && isRecord(parsed.usage)) {
            if (typeof parsed.usage.input_tokens === "number")
              st.inputTokens = parsed.usage.input_tokens;
            if (typeof parsed.usage.output_tokens === "number")
              st.outputTokens = parsed.usage.output_tokens;
          }
        }
        return [chunk.event ? { event: chunk.event, data: chunk.data } : { data: chunk.data }];
      }

      if (deps.protocol === "openai") {
        const parsed = parseJsonObject(chunk.data);
        if (parsed) {
          st.inlineFailed ||= isInlineStreamError(chunk.event, parsed);
          if (typeof parsed.model === "string") st.resolvedModel = parsed.model;
          const u = isRecord(parsed.usage) ? parsed.usage : null;
          if (u) {
            const pd = isRecord(u.prompt_tokens_details) ? u.prompt_tokens_details : null;
            const cached = typeof pd?.cached_tokens === "number" ? pd.cached_tokens : 0;
            st.inputTokens = (typeof u.prompt_tokens === "number" ? u.prompt_tokens : 0) - cached;
            st.outputTokens = typeof u.completion_tokens === "number" ? u.completion_tokens : 0;
            st.cacheReadTokens = cached;
          }
          if (deps.toolCallDebug && Array.isArray(parsed.choices)) {
            const first = parsed.choices[0];
            const delta = isRecord(first) && isRecord(first.delta) ? first.delta : null;
            const toolCalls = Array.isArray(delta?.tool_calls) ? delta.tool_calls : [];
            for (const tc of toolCalls) {
              if (!isRecord(tc) || typeof tc.id !== "string" || !isRecord(tc.function)) continue;
              const name = tc.function.name;
              if (typeof name === "string" && !st.toolCallIds.has(tc.id)) {
                st.toolCallIds.add(tc.id);
                logEmitter.emitLog({
                  ts: Date.now(),
                  level: "debug",
                  type: "sse_chunk",
                  requestId: ctx.requestId,
                  msg: `tool_call started: ${name}`,
                  data: {
                    eventType: "tool_call_start",
                    toolName: name,
                    toolId: tc.id,
                    index: tc.index,
                  },
                });
              }
            }
          }
        }
        return [chunk as SSEMessage];
      }

      // Responses passthrough
      let data = chunk.data;
      const parsed = parseJsonObject(chunk.data);
      if (parsed) {
        st.inlineFailed ||= isInlineStreamError(chunk.event, parsed);
        const ev = chunk.event ?? (typeof parsed.type === "string" ? parsed.type : undefined);
        st.terminalSeen ||= isTerminalResponseEvent(ev);
        if (ev === "response.created") {
          const meta = extractNonStreamingMeta(parsed.response, st.resolvedModel);
          if (meta.resolvedModel) st.resolvedModel = meta.resolvedModel;
        }
        if (isTerminalResponseEvent(ev)) {
          const target = "response" in parsed ? parsed.response : parsed;
          if (!isCopilotResponses || (isRecord(target) && target.usage)) {
            const meta = extractNonStreamingMeta(target, st.resolvedModel);
            st.resolvedModel = meta.resolvedModel || st.resolvedModel;
            st.inputTokens = meta.inputTokens;
            st.outputTokens = meta.outputTokens;
            st.cacheReadTokens = meta.cachedInputTokens;
          }
        }
        if (isCopilotResponses) {
          const normalized = normalizeCopilotItemIds(parsed, ev, st.itemIdsByOutputIndex);
          const restored = restoreNamespacedFunctionCalls(normalized, st.namespaceToolMapping);
          const compatible = markPlaintextAgentArguments(
            restored,
            st.plaintextAgentTools ?? NO_AGENT_TOOLS,
            st.agentArgumentState,
            ev,
          );
          if (compatible !== parsed) data = JSON.stringify(compatible);
        }
      }
      const sseMsg: SSEMessage = { data };
      if (chunk.event) sseMsg.event = chunk.event;
      if (chunk.id) sseMsg.id = chunk.id;
      if (chunk.retry != null) sseMsg.retry = chunk.retry;
      return [sseMsg];
    },

    streamOutcome: (st) => (st.inlineFailed ? "error" : "success"),

    isStreamTerminal: (chunk, st) =>
      deps.protocol === "openai" ? chunk.data === "[DONE]" : st.terminalSeen,

    finalizeStream: (st) => {
      if (!st.inlineFailed && deps.requireTerminalOnEof && !st.terminalSeen)
        throw new Error("Truncated stream: terminal response event was not received");
      return [];
    },

    adaptStreamError: (err) => {
      if (deps.name === "copilot-native")
        return streamErrorEvent("anthropic", "Upstream stream error", true);
      if (deps.name === "protocol-converted") {
        const message =
          err instanceof Error ? err.message : "An upstream error occurred during streaming.";
        return [{ event: "error", data: JSON.stringify({ type: "error", message }) }];
      }
      return streamErrorEvent(
        deps.protocol,
        deps.protocol === "anthropic"
          ? "An unexpected error occurred during streaming."
          : "An upstream error occurred during streaming.",
      );
    },

    describeEndLog: (result) => {
      const base: Record<string, unknown> = {
        model: modelOf(result.req),
        ...(deps.copilotModel ? { copilotModel: deps.copilotModel } : {}),
        ...(deps.routingPath ? { routingPath: deps.routingPath } : {}),
        ...(deps.providerName ? { upstream: deps.providerName } : {}),
        ...(deps.providerFormat ? { upstreamFormat: deps.providerFormat } : {}),
      };
      if (result.kind === "error") return base;

      if (result.kind === "json") {
        if (deps.protocol === "anthropic") {
          const resp = result.resp as AnthropicResponse;
          return {
            ...base,
            resolvedModel: resp.model || modelOf(result.req),
            inputTokens: resp.usage?.input_tokens ?? 0,
            outputTokens: resp.usage?.output_tokens ?? 0,
            cacheReadTokens: resp.usage?.cache_read_input_tokens ?? 0,
            cacheWriteTokens: resp.usage?.cache_creation_input_tokens ?? 0,
          };
        }
        if (deps.protocol === "openai") {
          const resp = result.resp as ChatCompletionResponse;
          const cached = resp.usage?.prompt_tokens_details?.cached_tokens ?? 0;
          return {
            ...base,
            model: resp.model || modelOf(result.req),
            resolvedModel: resp.model,
            inputTokens: (resp.usage?.prompt_tokens ?? 0) - cached,
            outputTokens: resp.usage?.completion_tokens ?? 0,
            cacheReadTokens: cached,
          };
        }
        const meta = extractNonStreamingMeta(result.resp, modelOf(result.req));
        return {
          ...base,
          resolvedModel: meta.resolvedModel,
          inputTokens: nonCachedInputTokens(meta.inputTokens, meta.cachedInputTokens),
          outputTokens: meta.outputTokens,
          cacheReadTokens: meta.cachedInputTokens,
          ...(deps.name === "protocol-converted" ? { cacheWriteTokens: 0 } : {}),
        };
      }

      const st = result.state;
      if (deps.protocol === "anthropic") {
        return {
          ...base,
          ...(deps.copilot ? { resolvedModel: st.resolvedModel } : {}),
          inputTokens: st.inputTokens,
          outputTokens: st.outputTokens,
          cacheReadTokens: st.cacheReadTokens,
          cacheWriteTokens: st.cacheWriteTokens,
        };
      }
      if (deps.protocol === "openai") {
        const toolCallCount = st.toolCallIds.size;
        return {
          ...base,
          resolvedModel: st.resolvedModel,
          inputTokens: st.inputTokens,
          outputTokens: st.outputTokens,
          cacheReadTokens: st.cacheReadTokens,
          stopReason: deps.copilot
            ? toolCallCount > 0
              ? "tool_calls"
              : "stop"
            : toolCallCount > 0
              ? "tool_use"
              : "end_turn",
          toolCallCount,
          ...(deps.toolCallDebug ? { toolCallNames: [...st.toolCallIds] } : {}),
        };
      }
      return {
        ...base,
        resolvedModel: st.resolvedModel,
        inputTokens: nonCachedInputTokens(st.inputTokens, st.cacheReadTokens),
        outputTokens: st.outputTokens,
        cacheReadTokens: st.cacheReadTokens,
        ...(deps.name === "protocol-converted" ? { cacheWriteTokens: 0 } : {}),
      };
    },
  };
}
