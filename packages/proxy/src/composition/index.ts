import type { Context } from "hono";
import type { SSEMessage } from "hono/streaming";
import type { RequestContext } from "../core/context";
import { logRequestError, routingLog } from "../core/request-log";
import {
  type ClientProtocol,
  declaredProtocols,
  pickStrategy,
  type StrategyDecision,
} from "../core/router";
import { RoutingError, type UpstreamRecord } from "../core/routing-types";
import { execute } from "../core/runner";
import type { Strategy } from "../core/strategy";
import { checkRateLimit } from "../lib/rate-limit";
import { state } from "../lib/state";
import { type PreprocessedRequest, preprocessPayload } from "../protocols/anthropic/preprocess";
import type { AnthropicMessagesPayload, AnthropicResponse } from "../protocols/anthropic/types";
import type { GeminiPayload } from "../protocols/gemini/request";
import type { ImageEndpoint, NativeJsonPayload, SystemonePayload } from "../protocols/native-json";
import { consumeStreamToResponse } from "../protocols/translate/consume-stream";
import { translateToOpenAI } from "../protocols/translate/non-stream-translation";
import { makeNativeJsonStrategy } from "../strategies/native-json";
import { makePassthroughStrategy } from "../strategies/passthrough";
import { decorate } from "../strategies/support/server-tools";
import { makeTranslatedStrategy, type TranslationMode } from "../strategies/translated";
import {
  sendCopilotEmbeddings,
  sendCopilotNative,
  sendCopilotNativeJson,
  sendCopilotOpenAI,
  sendCopilotResponses,
  sendCustom,
} from "../upstream/transport";
import type {
  ChatCompletionsPayload,
  EmbeddingRequest,
  ModelHttpConfig,
  ResponsesPayload,
} from "../upstream/types";
import { logEmitter } from "../util/logger";
import type { ServerSentEvent } from "../util/sse";
import { accountedFetch, resolveRouting } from "./routing";

export type GenerationPayload =
  | AnthropicMessagesPayload
  | ChatCompletionsPayload
  | ResponsesPayload
  | SystemonePayload
  | NativeJsonPayload
  | GeminiPayload;
export type { ClientProtocol } from "../core/router";
export type { StrategyName } from "../core/strategy";

export type AnyStrategy = Strategy<
  unknown,
  unknown,
  unknown,
  unknown,
  ServerSentEvent,
  SSEMessage,
  unknown
>;

export interface BuildStrategyDeps {
  toolCallDebug: boolean;
  includeUsage?: boolean;
  allowEffortRepair?: boolean;
  provider: UpstreamRecord;
  transport?: ModelHttpConfig;
  anthropicBeta?: string | null;
  sanitizeOrphanedToolResults?: boolean;
  reorderToolResults?: boolean;
  plaintextAgentTasks?: boolean;
}

type OkDecision = Extract<StrategyDecision, { kind: "ok" }>;

const TRANSLATION_MODES: Record<string, TranslationMode> = {
  "anthropic:responses": "messages-to-responses",
  "openai:anthropic": "chat-to-messages",
  "openai:responses": "chat-to-responses",
  "responses:openai": "responses-to-chat",
  "responses:anthropic": "responses-to-messages",
};

export function buildStrategy(decision: StrategyDecision, deps: BuildStrategyDeps): AnyStrategy {
  if (decision.kind !== "ok")
    throw new Error("buildStrategy requires an accepted endpoint decision");
  const { provider } = deps;
  const copilot = provider.kind === "copilot";
  const cfg: ModelHttpConfig = {
    ...deps.transport,
    requestUsage: provider.quota !== null,
    ...(decision.name === "gemini-chat" ? { allowReplay: false } : {}),
  };

  const sendFor = (proto: "openai" | "anthropic" | "responses") => {
    if (proto === "openai") {
      return (wire: unknown, signal?: AbortSignal) => {
        const p = wire as ChatCompletionsPayload;
        return copilot
          ? sendCopilotOpenAI(p, cfg, signal)
          : sendCustom(provider, "chat/completions", p, !!p.stream, cfg, signal);
      };
    }
    if (proto === "anthropic") {
      return (wire: unknown, signal?: AbortSignal) => {
        const p = wire as AnthropicMessagesPayload;
        return copilot
          ? sendCopilotNative(
              p,
              { copilotModel: decision.model, anthropicBeta: deps.anthropicBeta ?? null },
              cfg,
              signal,
            )
          : sendCustom(provider, "messages", p, !!p.stream, cfg, signal);
      };
    }
    return (wire: unknown, signal?: AbortSignal) => {
      const p = wire as ResponsesPayload;
      return copilot
        ? sendCopilotResponses(p, cfg, signal)
        : sendCustom(provider, "responses", p, !!p.stream, cfg, signal);
    };
  };

  switch (decision.name) {
    case "copilot-systemone":
      return makeNativeJsonStrategy({
        name: "copilot-systemone",
        usageProtocol: "systemone",
        send: (p, signal) => sendCopilotNativeJson("systemone", p, { config: cfg }, signal),
      }) as unknown as AnyStrategy;

    case "copilot-decisions":
      return makeNativeJsonStrategy({
        name: "copilot-decisions",
        usageProtocol: "decisions",
        send: (p, signal) => sendCopilotNativeJson("decisions", p, { config: cfg }, signal),
      }) as unknown as AnyStrategy;

    case "copilot-images": {
      const imageEndpoint = decision.imageEndpoint ?? "/v1/images/generations";
      return makeNativeJsonStrategy({
        name: "copilot-images",
        usageProtocol: "images",
        imageEdits: imageEndpoint === "/v1/images/edits",
        send: (p, signal) =>
          sendCopilotNativeJson("images", p, { imageEndpoint, config: cfg }, signal),
      }) as unknown as AnyStrategy;
    }

    case "copilot-native":
      return makePassthroughStrategy({
        name: "copilot-native",
        protocol: "anthropic",
        copilot: true,
        send: sendFor("anthropic"),
        allowEffortRepair: deps.allowEffortRepair !== false && cfg.allowReplay !== false,
        routingPath: "native",
        copilotModel: decision.model,
      }) as unknown as AnyStrategy;

    case "custom-anthropic":
      return makePassthroughStrategy({
        name: "custom-anthropic",
        protocol: "anthropic",
        copilot: false,
        send: sendFor("anthropic"),
        providerName: provider.name,
        providerFormat: provider.format,
      }) as unknown as AnyStrategy;

    case "copilot-openai-direct":
      return makePassthroughStrategy({
        name: "copilot-openai-direct",
        protocol: "openai",
        copilot: true,
        send: sendFor("openai"),
        toolCallDebug: deps.toolCallDebug,
      }) as unknown as AnyStrategy;

    case "copilot-responses":
      return makePassthroughStrategy({
        name: "copilot-responses",
        protocol: "responses",
        copilot: true,
        send: sendFor("responses"),
        plaintextAgentTasks: deps.plaintextAgentTasks ?? false,
      }) as unknown as AnyStrategy;

    case "custom-openai":
      if (decision.clientProtocol === "anthropic") {
        return makeTranslatedStrategy({
          name: "custom-openai",
          mode: "messages-to-chat",
          send: sendFor("openai"),
          originalModel: decision.model,
          toolCallDebug: deps.toolCallDebug,
          providerName: provider.name,
          providerFormat: provider.format,
        }) as unknown as AnyStrategy;
      }
      return makePassthroughStrategy({
        name: "custom-openai",
        protocol: "openai",
        copilot: false,
        send: sendFor("openai"),
        toolCallDebug: deps.toolCallDebug,
        providerName: provider.name,
        providerFormat: provider.format,
      }) as unknown as AnyStrategy;

    case "copilot-translated":
      return makeTranslatedStrategy({
        name: "copilot-translated",
        mode: "messages-to-chat",
        send: sendFor("openai"),
        originalModel: decision.model,
        toolCallDebug: deps.toolCallDebug,
      }) as unknown as AnyStrategy;

    case "copilot-chat-via-responses":
      return makeTranslatedStrategy({
        name: "copilot-chat-via-responses",
        mode: "chat-to-responses",
        send: sendFor("responses"),
        includeUsage: provider.quota !== null,
        toolCallDebug: deps.toolCallDebug,
      }) as unknown as AnyStrategy;

    case "gemini-chat": {
      const sendChat = sendFor("openai");
      return makeTranslatedStrategy({
        name: "gemini-chat",
        mode: "gemini-to-chat",
        send: (wire, signal) => {
          const p = wire as ChatCompletionsPayload;
          if (!copilot || p.max_tokens == null) return sendChat(p, signal);
          const { max_tokens, ...rest } = p;
          return sendChat({ ...rest, max_completion_tokens: max_tokens }, signal);
        },
      }) as unknown as AnyStrategy;
    }

    case "protocol-converted": {
      if (decision.clientProtocol === "gemini")
        throw new Error("Gemini requires its Chat conversion strategy");
      if (
        decision.clientProtocol === "systemone" ||
        decision.upstreamProtocol === "systemone" ||
        decision.clientProtocol === "decisions" ||
        decision.clientProtocol === "images" ||
        decision.upstreamProtocol === "decisions" ||
        decision.upstreamProtocol === "images"
      ) {
        throw new Error("Native Copilot JSON cannot be converted");
      }
      if (decision.clientProtocol === "responses" && decision.upstreamProtocol === "responses") {
        return makePassthroughStrategy({
          name: "protocol-converted",
          protocol: "responses",
          copilot: false,
          send: sendFor("responses"),
          requireTerminalOnEof: true,
          routingPath: "responses-passthrough",
        }) as unknown as AnyStrategy;
      }
      const mode = TRANSLATION_MODES[`${decision.clientProtocol}:${decision.upstreamProtocol}`];
      if (!mode)
        throw new Error(
          `Unsupported conversion ${decision.clientProtocol} -> ${decision.upstreamProtocol}`,
        );
      return makeTranslatedStrategy({
        name: "protocol-converted",
        mode,
        send: sendFor(decision.upstreamProtocol),
        includeUsage: deps.includeUsage ?? false,
        exactModel: true,
        copilotSanitize: copilot && decision.clientProtocol === "anthropic",
        sanitizeOrphanedToolResults: deps.sanitizeOrphanedToolResults ?? false,
        reorderToolResults: deps.reorderToolResults ?? false,
      }) as unknown as AnyStrategy;
    }
  }
}

function prepareInput(
  payload: GenerationPayload,
  protocol: ClientProtocol,
  decision: OkDecision,
  provider: UpstreamRecord,
  deps: BuildStrategyDeps,
  preprocessed?: PreprocessedRequest | null,
): unknown {
  const resolved = { ...payload, model: decision.model };
  if (protocol === "anthropic") {
    const messages = resolved as AnthropicMessagesPayload;
    if (decision.name === "copilot-native") {
      return preprocessed
        ? preprocessed.payload
        : preprocessPayload(
            messages,
            deps.anthropicBeta ?? null,
            provider.models.map((m) => m.id),
          ).payload;
    }
    if (decision.name === "copilot-translated" || decision.name === "custom-openai") {
      const translated = translateToOpenAI(messages, {
        targetFormat:
          provider.kind === "copilot"
            ? "copilot"
            : provider.supports_reasoning
              ? "openai-reasoning"
              : "openai",
        anthropicBeta: deps.anthropicBeta ?? null,
        sanitizeOrphanedToolResults: deps.sanitizeOrphanedToolResults ?? false,
        reorderToolResults: deps.reorderToolResults ?? false,
      });
      translated.model = decision.model;
      return translated;
    }
  }
  return resolved;
}

export async function dispatch(
  c: Context,
  ctx: RequestContext,
  payload: GenerationPayload,
  protocol: ClientProtocol,
  imageEndpoint?: ImageEndpoint,
): Promise<Response> {
  let executionOwnsLog = false;
  try {
    const selection = resolveRouting(c, ctx, payload.model);
    const decision = pickStrategy({
      protocol,
      model: selection.resolved_model,
      requestedModel: selection.requested_model,
      provider: selection.upstream,
      allowConversion: selection.allow_conversion,
      anthropicBeta: ctx.anthropicBeta,
      stream: ctx.stream,
      ...(imageEndpoint ? { imageEndpoint } : {}),
    });
    if (decision.kind === "reject")
      throw new RoutingError(decision.message, decision.errorType, decision.status as 400 | 503);
    selection.resolved_model = decision.model;
    ctx.upstreamProtocol = decision.upstreamProtocol;

    const resolvedPayload = { ...payload, model: decision.model };
    const preprocessed =
      protocol === "anthropic" && selection.upstream.kind === "copilot"
        ? preprocessPayload(
            resolvedPayload as AnthropicMessagesPayload,
            ctx.anthropicBeta,
            selection.upstream.models.map((m) => m.id),
          )
        : null;

    const deps: BuildStrategyDeps = {
      provider: selection.upstream,
      toolCallDebug: state.optToolCallDebug,
      plaintextAgentTasks: process.env.RAVEN_COPILOT_PLAINTEXT_AGENT_TASKS === "true",
      includeUsage:
        protocol === "openai" &&
        ((payload as ChatCompletionsPayload).stream_options?.include_usage ??
          selection.upstream.quota !== null),
      anthropicBeta: preprocessed ? preprocessed.anthropicBeta : ctx.anthropicBeta,
      sanitizeOrphanedToolResults: state.optSanitizeOrphanedToolResults,
      reorderToolResults: state.optReorderToolResults,
      transport: { fetch: accountedFetch(c, ctx, decision.upstreamProtocol) },
    };
    const strategy = buildStrategy(decision, deps);

    emitDispatchDebugLogs(ctx, payload, protocol, decision, selection.upstream, preprocessed);
    await checkRateLimit(state);

    if (
      preprocessed?.serverToolContext.hasServerSideTools &&
      state.stWebSearchEnabled &&
      state.stWebSearchApiKey !== null
    ) {
      executionOwnsLog = true;
      return await decorate({
        c,
        ctx,
        model: decision.model,
        payload: preprocessed.payload,
        serverToolContext: preprocessed.serverToolContext,
        sendRequest: async (messages, signal) => {
          const roundCtx = { ...ctx, ...(signal ? { signal } : {}) };
          const roundPayload = {
            ...messages,
            model: decision.model,
            stream: decision.name === "copilot-translated",
          };
          const up = strategy.prepare(
            prepareInput(roundPayload, protocol, decision, selection.upstream, deps),
            roundCtx,
          );
          const result = await strategy.dispatch(up, roundCtx);
          const body =
            result.kind === "json"
              ? result.body
              : await consumeStreamToResponse(
                  (async function* () {
                    yield* result.chunks;
                  })(),
                );
          return strategy.adaptJson(body, up, roundCtx) as AnthropicResponse;
        },
        getExtras: () => ({
          strategy: decision.name,
          routingPath: decision.upstreamProtocol === "anthropic" ? "native" : "translated",
          upstreamFormat: decision.upstreamProtocol,
          ...routingLog(ctx),
        }),
      });
    }

    let prepared = resolvedPayload;
    if (protocol === "openai" && selection.upstream.kind === "copilot") {
      const chat = resolvedPayload as ChatCompletionsPayload;
      const { max_tokens, ...rest } = chat;
      const caps = selection.upstream.models.find((m) => m.id === decision.model)?.capabilities as
        | { limits?: { max_output_tokens?: number } }
        | undefined;
      const limit = chat.max_completion_tokens ?? max_tokens ?? caps?.limits?.max_output_tokens;
      prepared = { ...rest, ...(limit === undefined ? {} : { max_completion_tokens: limit }) };
    }
    const input = prepareInput(
      prepared,
      protocol,
      decision,
      selection.upstream,
      deps,
      preprocessed,
    );
    executionOwnsLog = true;
    return await execute(c, ctx, strategy, input);
  } catch (error) {
    if (!executionOwnsLog) logRequestError(ctx, error, { model: payload.model });
    throw error;
  }
}

function emitDispatchDebugLogs(
  ctx: RequestContext,
  payload: GenerationPayload,
  protocol: ClientProtocol,
  decision: OkDecision,
  upstream: UpstreamRecord,
  preprocessed: PreprocessedRequest | null,
): void {
  if (protocol === "anthropic") {
    const messages = payload as AnthropicMessagesPayload;
    if (state.optToolCallDebug && messages.tools) {
      logEmitter.emitLog({
        ts: Date.now(),
        level: "debug",
        type: "request_start",
        requestId: ctx.requestId,
        msg: `tool definitions: ${messages.tools.length}`,
        data: {
          toolDefinitions: messages.tools.map((t) => ({ name: t.name, type: t.type ?? "none" })),
          toolDefinitionCount: messages.tools.length,
        },
      });
    }
    if (
      decision.upstreamProtocol === "openai" &&
      messages.thinking?.type === "enabled" &&
      (upstream.kind === "copilot" || !upstream.supports_reasoning)
    ) {
      logEmitter.emitLog({
        ts: Date.now(),
        level: "debug",
        type: "system",
        requestId: ctx.requestId,
        msg:
          upstream.kind === "copilot"
            ? "thinking parameter dropped: Copilot does not support extended thinking"
            : `thinking parameter dropped: provider "${upstream.name}" does not declare supports_reasoning`,
        data: {
          provider: upstream.name,
          budgetTokens: messages.thinking.budget_tokens,
          hint: "Configure an Anthropic provider or enable supports_reasoning on a compatible upstream",
        },
      });
    }
    if (state.optToolCallDebug && preprocessed?.serverToolContext.hasServerSideTools) {
      logEmitter.emitLog({
        ts: Date.now(),
        level: "debug",
        type: "request_start",
        requestId: ctx.requestId,
        msg: "server-tool check",
        data: {
          ...preprocessed.serverToolContext,
          webSearchEnabled: state.stWebSearchEnabled && state.stWebSearchApiKey !== null,
        },
      });
    }
  } else if (protocol === "openai" && state.optToolCallDebug) {
    const chatTools = (payload as ChatCompletionsPayload).tools;
    if (chatTools) {
      logEmitter.emitLog({
        ts: Date.now(),
        level: "debug",
        type: "request_start",
        requestId: ctx.requestId,
        msg: `tool definitions: ${chatTools.length}`,
        data: {
          toolDefinitions: chatTools.map((t) => t.function.name),
          toolDefinitionCount: chatTools.length,
        },
      });
    }
  }
}

export async function dispatchEmbedding(
  c: Context,
  ctx: RequestContext,
  payload: EmbeddingRequest,
) {
  const route = resolveRouting(c, ctx, payload.model);
  ctx.upstreamProtocol = "openai";
  if (route.upstream.kind !== "copilot")
    throw new RoutingError(
      "The selected upstream does not support embeddings",
      "unsupported_endpoint",
      400,
    );
  if (payload.model === "auto") {
    const model = route.upstream.models.find((entry) => entry.id === route.resolved_model);
    const type = (model?.capabilities as { type?: string } | undefined)?.type;
    const endpoints = model?.supported_endpoints ?? [];
    const isEmbed =
      type === "embeddings" ||
      type === "embedding" ||
      endpoints.includes("/embeddings") ||
      endpoints.includes("/v1/embeddings");
    if (!isEmbed) {
      if (declaredProtocols(model).length || type === "chat" || type === "completion")
        throw new RoutingError(
          "The configured auto model does not support embeddings",
          "unsupported_endpoint",
          400,
        );
      throw new RoutingError(
        "Copilot embedding capabilities are unavailable. Refresh its model catalog in Upstreams.",
        "copilot_capabilities_unavailable",
        503,
      );
    }
  }
  return sendCopilotEmbeddings(
    { ...payload, model: route.resolved_model },
    { fetch: accountedFetch(c, ctx, "embeddings") },
    c.req.raw.signal,
  );
}
