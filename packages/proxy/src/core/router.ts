import { resolveAgainstCatalog, translateModelName } from "../protocols/anthropic/preprocess";
import type { ImageEndpoint } from "../protocols/native-json";
import type { CatalogModel } from "./api-types";
import {
  declaredProtocols,
  nativeCapabilities,
  type NativeProtocolEvidence,
  nativeProtocolEvidence,
} from "./protocol-capabilities";
import type { StrategyName } from "./strategy";

export { declaredProtocols };

export type { StrategyName };
export type UpstreamProtocol =
  | "anthropic"
  | "openai"
  | "responses"
  | "systemone"
  | "decisions"
  | "images";
export type ClientProtocol = UpstreamProtocol | "gemini";

export type StrategyDecision =
  | {
      kind: "ok";
      name: StrategyName;
      upstreamProtocol: UpstreamProtocol;
      clientProtocol: ClientProtocol;
      model: string;
      imageEndpoint?: ImageEndpoint;
    }
  | { kind: "reject"; status: number; message: string; errorType: string };

export interface RouterInput {
  protocol: ClientProtocol;
  model: string;
  models: readonly CatalogModel[];
  stream?: boolean;
  anthropicBeta?: string | null;
  imageEndpoint?: ImageEndpoint;
}

export function pickStrategy(
  input: RouterInput,
  evidence: readonly NativeProtocolEvidence[] = nativeProtocolEvidence,
): StrategyDecision {
  const { protocol, models } = input;
  const model =
    protocol === "anthropic"
      ? resolveAgainstCatalog(
          translateModelName(input.model, input.anthropicBeta ?? null),
          models.map((entry) => entry.id),
        )
      : input.model;

  const declared = nativeCapabilities(models, model, input.stream === true, evidence).map(
    (entry) => entry.protocol,
  );
  if (protocol === "systemone" && !declared.includes("systemone")) {
    return {
      kind: "reject",
      status: 503,
      errorType: "copilot_capabilities_unavailable",
      message:
        "The selected Copilot model does not declare /v1/systemone. Refresh the Copilot model catalog.",
    };
  }
  if (protocol === "decisions" && !declared.includes("decisions")) {
    return {
      kind: "reject",
      status: 503,
      errorType: "copilot_capabilities_unavailable",
      message:
        "The selected Copilot model does not declare /v1/decisions. Refresh the Copilot model catalog.",
    };
  }
  const imageEndpoint = input.imageEndpoint ?? "/v1/images/generations";
  const endpoints = models.find((entry) => entry.id === model)?.supported_endpoints;
  if (protocol === "images" && (!Array.isArray(endpoints) || !endpoints.includes(imageEndpoint))) {
    return {
      kind: "reject",
      status: 503,
      errorType: "copilot_capabilities_unavailable",
      message: `The selected Copilot model does not declare ${imageEndpoint}. Refresh the Copilot model catalog.`,
    };
  }

  const fallbackProtocol = declared[0];
  let target: UpstreamProtocol;
  if (fallbackProtocol) {
    target =
      protocol === "gemini" && declared.includes("openai")
        ? "openai"
        : protocol !== "gemini" && declared.includes(protocol)
          ? protocol
          : fallbackProtocol;
  } else {
    target = protocol === "gemini" || protocol === "anthropic" ? "openai" : protocol;
  }

  const nativeJsonProtocols: readonly ClientProtocol[] = ["systemone", "decisions", "images"];
  if (nativeJsonProtocols.includes(protocol) || nativeJsonProtocols.includes(target)) {
    if (protocol !== target || input.stream) {
      const label =
        protocol === "systemone" ? "Systemone" : protocol === "decisions" ? "Decisions" : "Images";
      return {
        kind: "reject",
        status: 400,
        errorType: "protocol_mismatch",
        message: `${label} requires a native non-streaming upstream; protocol conversion is not supported.`,
      };
    }
  }

  if (protocol === "gemini") {
    if (target !== "openai")
      return {
        kind: "reject",
        status: 400,
        errorType: "protocol_mismatch",
        message: "Gemini conversion requires a Chat Completions upstream.",
      };
    return {
      kind: "ok",
      name: "gemini-chat",
      upstreamProtocol: target,
      clientProtocol: protocol,
      model,
    };
  }

  let name: StrategyName = "protocol-converted";
  if (protocol === "systemone" && target === "systemone") name = "copilot-systemone";
  else if (protocol === "decisions" && target === "decisions") name = "copilot-decisions";
  else if (protocol === "images" && target === "images") name = "copilot-images";
  else if (protocol === "anthropic" && target === "anthropic") name = "copilot-native";
  else if (protocol === "anthropic" && target === "openai") name = "copilot-translated";
  else if (protocol === "openai" && target === "openai") name = "copilot-openai-direct";
  else if (protocol === "responses" && target === "responses") name = "copilot-responses";
  else if (protocol === "openai" && target === "responses") name = "copilot-chat-via-responses";

  return {
    kind: "ok",
    name,
    upstreamProtocol: target,
    clientProtocol: protocol,
    model,
    ...(protocol === "images" ? { imageEndpoint } : {}),
  };
}
