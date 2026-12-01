import type { SSEMessage } from "hono/streaming";
import type { StrategyDecision } from "../core/router";
import type { Strategy } from "../core/strategy";
import type { UpstreamRecord } from "../core/routing-types";
import type { ServerSentEvent } from "../util/sse";
import { buildUpstreamClient, type UpstreamRegistryDeps } from "./upstream-registry";
import { makeCopilotOpenAIDirect } from "../strategies/copilot-openai-direct";
import { makeCopilotNative } from "../strategies/copilot-native";
import { makeCopilotResponses } from "../strategies/copilot-responses";
import { makeCopilotSystemone } from "../strategies/copilot-systemone";
import { makeCopilotNativeJson } from "../strategies/copilot-native-json";
import { makeCopilotChatViaResponses } from "../strategies/copilot-chat-via-responses";
import { makeCustomOpenAI } from "../strategies/custom-openai";
import { makeCustomAnthropic } from "../strategies/custom-anthropic";
import { makeCopilotTranslated } from "../strategies/copilot-translated";
import { makeProtocolConverted } from "../strategies/protocol-converted";
import { makeGeminiChat } from "../strategies/gemini-chat";
import type { ChatCompletionsPayload } from "../upstream/copilot-openai";
import type { ResponsesPayload } from "../upstream/copilot-responses";
import type { AnthropicMessagesPayload } from "../protocols/anthropic/types";

export interface BuildStrategyDeps {
  toolCallDebug: boolean;
  includeUsage?: boolean;
  allowEffortRepair?: boolean;
  provider: UpstreamRecord;
  transport?: UpstreamRegistryDeps;
  anthropicBeta?: string | null;
  sanitizeOrphanedToolResults?: boolean;
  reorderToolResults?: boolean;
  plaintextAgentTasks?: boolean;
}

export type AnyStrategy = Strategy<
  unknown,
  unknown,
  unknown,
  unknown,
  ServerSentEvent,
  SSEMessage,
  unknown
>;

export function buildStrategy(decision: StrategyDecision, deps: BuildStrategyDeps): AnyStrategy {
  if (decision.kind !== "ok")
    throw new Error("buildStrategy requires an accepted endpoint decision");
  const { provider } = deps;
  const transport = {
    ...deps.transport,
    requestUsage: provider.quota !== null,
    ...(decision.name === "gemini-chat" ? { allowReplay: false } : {}),
  };
  const copilot = provider.kind === "copilot";
  const chat = () => {
    if (copilot) return buildUpstreamClient("copilot-openai", transport);
    const client = buildUpstreamClient("custom-openai", transport);
    return {
      send: (payload: ChatCompletionsPayload, signal?: AbortSignal) =>
        client.send({ provider, payload }, signal),
    };
  };
  const messages = () => {
    if (copilot) {
      const client = buildUpstreamClient("copilot-native", transport);
      return {
        send: (payload: AnthropicMessagesPayload, signal?: AbortSignal) =>
          client.send(
            {
              payload,
              options: { copilotModel: decision.model, anthropicBeta: deps.anthropicBeta ?? null },
            },
            signal,
          ),
      };
    }
    const client = buildUpstreamClient("custom-anthropic", transport);
    return {
      send: (payload: AnthropicMessagesPayload, signal?: AbortSignal) =>
        client.send({ provider, payload }, signal),
    };
  };
  const responses = () => {
    if (copilot) return buildUpstreamClient("copilot-responses", transport);
    const client = buildUpstreamClient("custom-responses", transport);
    return {
      send: (payload: ResponsesPayload, signal?: AbortSignal) =>
        client.send({ target: provider, payload }, signal),
    };
  };
  switch (decision.name) {
    case "gemini-chat": {
      const client = chat();
      return makeGeminiChat({
        send: (payload, signal) => {
          if (!copilot || payload.max_tokens == null) return client.send(payload, signal);
          const { max_tokens, ...rest } = payload;
          return client.send({ ...rest, max_completion_tokens: max_tokens }, signal);
        },
      }) as unknown as AnyStrategy;
    }
    case "copilot-systemone":
      return makeCopilotSystemone({
        client: buildUpstreamClient("copilot-systemone", transport),
      }) as unknown as AnyStrategy;
    case "copilot-decisions":
      return makeCopilotNativeJson({
        name: "copilot-decisions",
        client: buildUpstreamClient("copilot-decisions", transport),
        usageProtocol: "decisions",
      }) as unknown as AnyStrategy;
    case "copilot-images":
      return makeCopilotNativeJson({
        name: "copilot-images",
        client: buildUpstreamClient("copilot-images", {
          ...transport,
          copilotImagesEndpoint: decision.imageEndpoint ?? "/v1/images/generations",
        }),
        usageProtocol: "images",
        imageEdits: decision.imageEndpoint === "/v1/images/edits",
      }) as unknown as AnyStrategy;
    case "copilot-openai-direct":
      return makeCopilotOpenAIDirect({
        client: buildUpstreamClient("copilot-openai", transport),
        toolCallDebug: deps.toolCallDebug,
      }) as unknown as AnyStrategy;
    case "copilot-native":
      return makeCopilotNative({
        client: buildUpstreamClient("copilot-native", transport),
        allowEffortRepair: deps.allowEffortRepair ?? true,
      }) as unknown as AnyStrategy;
    case "copilot-responses":
      return makeCopilotResponses({
        client: buildUpstreamClient("copilot-responses", transport),
        plaintextAgentTasks: deps.plaintextAgentTasks ?? false,
      }) as unknown as AnyStrategy;
    case "copilot-chat-via-responses":
      return {
        ...makeCopilotChatViaResponses({
          client: responses(),
          toolCallDebug: deps.toolCallDebug,
          requestUsage: provider.quota !== null,
        }),
        name: decision.name,
      } as unknown as AnyStrategy;
    case "custom-openai":
      return makeCustomOpenAI({
        client: buildUpstreamClient("custom-openai", transport),
        toolCallDebug: deps.toolCallDebug,
      }) as unknown as AnyStrategy;
    case "custom-anthropic":
      return makeCustomAnthropic({
        client: buildUpstreamClient("custom-anthropic", transport),
      }) as unknown as AnyStrategy;
    case "copilot-translated":
      return makeCopilotTranslated({
        client: buildUpstreamClient("copilot-openai", transport),
        toolCallDebug: deps.toolCallDebug,
      }) as unknown as AnyStrategy;
    case "protocol-converted": {
      if (decision.clientProtocol === "gemini")
        throw new Error("Gemini requires its Chat conversion strategy");
      if (decision.clientProtocol === "systemone" || decision.upstreamProtocol === "systemone") {
        throw new Error("Systemone cannot be converted");
      }
      if (
        decision.clientProtocol === "decisions" ||
        decision.clientProtocol === "images" ||
        decision.upstreamProtocol === "decisions" ||
        decision.upstreamProtocol === "images"
      ) {
        throw new Error("Native Copilot JSON cannot be converted");
      }
      const formats = {
        anthropic: "anthropic_messages",
        openai: "chat_completions",
        responses: "responses",
      } as const;
      const client =
        decision.upstreamProtocol === "anthropic"
          ? messages()
          : decision.upstreamProtocol === "openai"
            ? chat()
            : responses();
      return makeProtocolConverted({
        includeUsage: deps.includeUsage ?? false,
        source: formats[decision.clientProtocol],
        target: formats[decision.upstreamProtocol],
        exactModel: true,
        copilotSanitize: copilot && decision.clientProtocol === "anthropic",
        sanitizeOrphanedToolResults: deps.sanitizeOrphanedToolResults ?? false,
        reorderToolResults: deps.reorderToolResults ?? false,
        client: {
          send: (wire, signal) =>
            client.send(
              wire as AnthropicMessagesPayload & ChatCompletionsPayload & ResponsesPayload,
              signal,
            ),
        },
      }) as unknown as AnyStrategy;
    }
  }
}
