import type { Context } from "hono";
import type { SSEMessage } from "hono/streaming";
import type { CatalogModel } from "../core/api-types";
import type { RequestContext } from "../core/context";
import { logRequestError, upstreamLog } from "../core/request-log";
import { type ClientProtocol, pickStrategy, type StrategyDecision } from "../core/router";
import { execute } from "../core/runner";
import type { Strategy } from "../core/strategy";
import { getCopilotCatalog } from "../db/copilot-catalog";
import { ApiError } from "../lib/error";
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
} from "../upstream/transport";
import type {
  ChatCompletionsPayload,
  EmbeddingRequest,
  ModelHttpConfig,
  ResponsesPayload,
} from "../upstream/types";
import { disableRequestIdleTimeout, resolveSseKeepaliveMs } from "../util/keepalive";
import { logEmitter } from "../util/logger";
import type { ServerSentEvent } from "../util/sse";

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
  models?: readonly CatalogModel[];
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
  const cfg: ModelHttpConfig = {
    ...deps.transport,
    ...(decision.name === "gemini-chat" ? { allowReplay: false } : {}),
  };

  const sendFor = (proto: "openai" | "anthropic" | "responses") => {
    if (proto === "openai") {
      return (wire: unknown, signal?: AbortSignal) =>
        sendCopilotOpenAI(wire as ChatCompletionsPayload, cfg, signal);
    }
    if (proto === "anthropic") {
      return (wire: unknown, signal?: AbortSignal) =>
        sendCopilotNative(
          wire as AnthropicMessagesPayload,
          { copilotModel: decision.model, anthropicBeta: deps.anthropicBeta ?? null },
          cfg,
          signal,
        );
    }
    return (wire: unknown, signal?: AbortSignal) =>
      sendCopilotResponses(wire as ResponsesPayload, cfg, signal);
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
        send: sendFor("anthropic"),
        allowEffortRepair: deps.allowEffortRepair !== false && cfg.allowReplay !== false,
        routingPath: "native",
        copilotModel: decision.model,
      }) as unknown as AnyStrategy;

    case "copilot-openai-direct":
      return makePassthroughStrategy({
        name: "copilot-openai-direct",
        protocol: "openai",
        send: sendFor("openai"),
        toolCallDebug: deps.toolCallDebug,
      }) as unknown as AnyStrategy;

    case "copilot-responses":
      return makePassthroughStrategy({
        name: "copilot-responses",
        protocol: "responses",
        send: sendFor("responses"),
        plaintextAgentTasks: deps.plaintextAgentTasks ?? false,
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
        includeUsage: deps.includeUsage ?? false,
        toolCallDebug: deps.toolCallDebug,
      }) as unknown as AnyStrategy;

    case "gemini-chat": {
      const sendChat = sendFor("openai");
      return makeTranslatedStrategy({
        name: "gemini-chat",
        mode: "gemini-to-chat",
        send: (wire, signal) => {
          const p = wire as ChatCompletionsPayload;
          if (p.max_tokens == null) return sendChat(p, signal);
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
        copilotSanitize: decision.clientProtocol === "anthropic",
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
  models: readonly CatalogModel[],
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
            models.map((m) => m.id),
          ).payload;
    }
    if (decision.name === "copilot-translated") {
      const translated = translateToOpenAI(messages, {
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
    const db = c.get("db");
    const models = db
      ? getCopilotCatalog(db).models
      : ((state.models?.data as unknown as CatalogModel[] | undefined) ?? []);
    ctx.requestedModel = payload.model;

    const decision = pickStrategy({
      protocol,
      model: payload.model,
      models,
      anthropicBeta: ctx.anthropicBeta,
      stream: ctx.stream,
      ...(imageEndpoint ? { imageEndpoint } : {}),
    });
    if (decision.kind === "reject") {
      c.header("X-Raven-Pre-Dispatch", "1");
      throw new ApiError(decision.message, decision.errorType, decision.status as 400 | 503);
    }
    ctx.upstreamProtocol = decision.upstreamProtocol;

    const resolvedPayload = { ...payload, model: decision.model };
    const preprocessed =
      protocol === "anthropic"
        ? preprocessPayload(
            resolvedPayload as AnthropicMessagesPayload,
            ctx.anthropicBeta,
            models.map((m) => m.id),
          )
        : null;

    const deps: BuildStrategyDeps = {
      models,
      toolCallDebug: state.optToolCallDebug,
      plaintextAgentTasks: process.env.RAVEN_COPILOT_PLAINTEXT_AGENT_TASKS === "true",
      includeUsage:
        protocol === "openai" &&
        ((payload as ChatCompletionsPayload).stream_options?.include_usage ?? false),
      anthropicBeta: preprocessed ? preprocessed.anthropicBeta : ctx.anthropicBeta,
      sanitizeOrphanedToolResults: state.optSanitizeOrphanedToolResults,
      reorderToolResults: state.optReorderToolResults,
    };
    const strategy = buildStrategy(decision, deps);

    emitDispatchDebugLogs(ctx, payload, protocol, decision, preprocessed);
    try {
      await checkRateLimit(state);
    } catch (err) {
      c.header("X-Raven-Pre-Dispatch", "1");
      throw err;
    }
    disableRequestIdleTimeout(c.env);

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
            prepareInput(roundPayload, protocol, decision, models, deps),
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
          ...upstreamLog(ctx),
        }),
      });
    }

    let prepared = resolvedPayload;
    if (protocol === "openai") {
      const chat = resolvedPayload as ChatCompletionsPayload;
      const { max_tokens, ...rest } = chat;
      const caps = models.find((m) => m.id === decision.model)?.capabilities as
        { limits?: { max_output_tokens?: number } } | undefined;
      const limit = chat.max_completion_tokens ?? max_tokens ?? caps?.limits?.max_output_tokens;
      prepared = { ...rest, ...(limit === undefined ? {} : { max_completion_tokens: limit }) };
    }
    const input = prepareInput(prepared, protocol, decision, models, deps, preprocessed);
    executionOwnsLog = true;
    return await execute(c, ctx, strategy, input, {
      keepaliveMs: resolveSseKeepaliveMs(process.env.RAVEN_SSE_KEEPALIVE_MS),
    });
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
    if (decision.upstreamProtocol === "openai" && messages.thinking?.type === "enabled") {
      logEmitter.emitLog({
        ts: Date.now(),
        level: "debug",
        type: "system",
        requestId: ctx.requestId,
        msg: "thinking parameter dropped: Copilot does not support extended thinking",
        data: {
          provider: "copilot",
          budgetTokens: messages.thinking.budget_tokens,
          hint: "Use a model with native Anthropic Messages support for extended thinking",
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
  ctx.requestedModel = payload.model;
  ctx.upstreamProtocol = "openai";
  return sendCopilotEmbeddings(payload, undefined, c.req.raw.signal);
}
