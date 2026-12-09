import type { UpstreamProtocol } from "./router";
import type { CatalogModel, UpstreamFormat, UpstreamRecord } from "./routing-types";

export interface NativeProtocolEvidence {
  upstream: "copilot";
  model: string;
  protocol: UpstreamProtocol;
  stream: boolean;
  tested_at: string;
  revision: string;
  case_id: string;
}

const REV_GEMINI = "5ce6b0e76cd3c2d09abfd8d6cf4c975e1222860c";
const REV_SEPT = "0fa3077b7bf2d0518777cfd715198ae42bbf2e5c";

const EVIDENCE_ROWS: readonly [
  model: string,
  protocol: UpstreamProtocol,
  stream: boolean,
  tested_at: string,
  revision: string,
  case_id: string,
][] = [
  [
    "gemini-3.8-flash",
    "openai",
    false,
    "2026-09-23T01:55:57.865Z",
    REV_GEMINI,
    "gemini-3.8-flash.chat.text.json",
  ],
  [
    "gemini-3.8-flash",
    "openai",
    true,
    "2026-09-23T01:56:03.969Z",
    REV_GEMINI,
    "gemini-3.8-flash.chat.text.sse",
  ],
  [
    "grok-4.5",
    "responses",
    false,
    "2026-09-23T02:02:25.406Z",
    REV_SEPT,
    "grok-4.5.responses.text.json",
  ],
  [
    "grok-4.5",
    "responses",
    true,
    "2026-09-23T02:02:27.650Z",
    REV_SEPT,
    "grok-4.5.responses.text.sse",
  ],
  [
    "gpt-5.6-sol",
    "responses",
    false,
    "2026-09-23T02:02:30.105Z",
    REV_SEPT,
    "gpt-5.6-sol.responses.text.json",
  ],
  [
    "gpt-5.6-sol",
    "responses",
    true,
    "2026-09-23T02:02:32.016Z",
    REV_SEPT,
    "gpt-5.6-sol.responses.text.sse",
  ],
  [
    "claude-opus-5.5",
    "openai",
    false,
    "2026-09-23T02:02:33.963Z",
    REV_SEPT,
    "claude-opus-5.5.chat.text.json",
  ],
  [
    "claude-opus-5.5",
    "openai",
    true,
    "2026-09-23T02:02:35.991Z",
    REV_SEPT,
    "claude-opus-5.5.chat.text.sse",
  ],
  [
    "claude-opus-5.5",
    "anthropic",
    false,
    "2026-09-23T02:02:38.074Z",
    REV_SEPT,
    "claude-opus-5.5.messages.text.json",
  ],
  [
    "claude-opus-5.5",
    "anthropic",
    true,
    "2026-09-23T02:02:40.183Z",
    REV_SEPT,
    "claude-opus-5.5.messages.text.sse",
  ],
];

export const nativeProtocolEvidence: readonly NativeProtocolEvidence[] = EVIDENCE_ROWS.map(
  ([model, protocol, stream, tested_at, revision, case_id]) => ({
    upstream: "copilot",
    model,
    protocol,
    stream,
    tested_at,
    revision,
    case_id,
  }),
);

export type ProtocolProvider = Pick<UpstreamRecord, "id" | "kind" | "format" | "models">;

export function formatProtocol(format: UpstreamFormat): UpstreamProtocol {
  return format === "anthropic_messages"
    ? "anthropic"
    : format === "chat_completions"
      ? "openai"
      : "responses";
}

export function declaredProtocols(model: CatalogModel | undefined): UpstreamProtocol[] {
  const endpoints = model?.supported_endpoints;
  if (!Array.isArray(endpoints)) return [];
  const result: UpstreamProtocol[] = [];
  if (endpoints.includes("/chat/completions") || endpoints.includes("/v1/chat/completions"))
    result.push("openai");
  if (endpoints.includes("/responses") || endpoints.includes("/v1/responses"))
    result.push("responses");
  if (endpoints.includes("/v1/messages") || endpoints.includes("/messages"))
    result.push("anthropic");
  if (endpoints.includes("/v1/systemone")) result.push("systemone");
  if (endpoints.includes("/v1/decisions")) result.push("decisions");
  if (endpoints.includes("/v1/images/generations") || endpoints.includes("/v1/images/edits"))
    result.push("images");
  return result;
}

export function nativeCapabilities(
  provider: ProtocolProvider,
  model: string,
  stream: boolean,
  evidence: readonly NativeProtocolEvidence[] = nativeProtocolEvidence,
) {
  const verified =
    provider.kind === "copilot"
      ? evidence.filter(
          (e) => e.upstream === provider.kind && e.model === model && e.stream === stream,
        )
      : [];
  const declared =
    provider.kind === "copilot"
      ? declaredProtocols(provider.models.find((e) => e.id === model))
      : provider.format
        ? [formatProtocol(provider.format)]
        : [];
  return [...new Set([...declared, ...verified.map((e) => e.protocol)])]
    .map((protocol) => ({ protocol, evidence: verified.find((e) => e.protocol === protocol) }))
    .sort((a, b) => Number(Boolean(b.evidence)) - Number(Boolean(a.evidence)));
}
