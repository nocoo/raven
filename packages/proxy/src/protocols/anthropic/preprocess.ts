import { type AnthropicMessagesPayload, isServerSideTool } from "./types";

const MODEL_REGEX_WITH_MINOR =
  /^(claude-(?:opus|sonnet|haiku))-(\d+)-(\d{1,2})(?:(?:-|\[)(1m|fast)\]?)?(?:-\d{8})?$/;
const MODEL_REGEX_NO_MINOR = /^(claude-(?:opus|sonnet|haiku))-(\d+)(?:-\d{8})?$/;

export const ALLOWED_BETAS = new Set([
  "interleaved-thinking-2025-05-14",
  "advanced-tool-use-2025-11-20",
]);

export interface ServerToolContext {
  serverSideToolNames: string[];
  hasServerSideTools: boolean;
  allServerSide: boolean;
}

export interface PreprocessedRequest {
  payload: AnthropicMessagesPayload;
  rawModel: string;
  copilotModel: string;
  anthropicBeta: string | null;
  serverToolContext: ServerToolContext;
}

export function translateModelName(model: string, anthropicBeta: string | null): string {
  const betas = anthropicBeta ? anthropicBeta.split(",").map((s) => s.trim()) : [];
  const wants1m = betas.some((b) => b.startsWith("context-1m-"));
  const wantsFast = betas.some((b) => b.startsWith("fast-mode-"));

  const withMinor = model.match(MODEL_REGEX_WITH_MINOR);
  if (withMinor) {
    const [, family, major, minor, suffix] = withMinor;
    const base = `${family}-${major}.${minor}`;
    if (suffix) return `${base}-${suffix}`;
    if (wants1m) return `${base}-1m`;
    if (wantsFast) return `${base}-fast`;
    return base;
  }
  const noMinor = model.match(MODEL_REGEX_NO_MINOR);
  return noMinor ? `${noMinor[1]}-${noMinor[2]}` : model;
}

export function resolveAgainstCatalog(name: string, catalogIds: readonly string[]): string {
  if (catalogIds.length === 0 || catalogIds.includes(name)) return name;
  if (catalogIds.includes(`${name}-internal`)) return `${name}-internal`;
  if (name.endsWith("-1m") && catalogIds.includes(name.slice(0, -3))) return name.slice(0, -3);
  return name;
}

export function filterAnthropicBeta(header: string | null | undefined): string | null {
  if (!header) return null;
  const filtered = header
    .split(",")
    .map((s) => s.trim())
    .filter((s) => ALLOWED_BETAS.has(s));
  return filtered.length > 0 ? filtered.join(",") : null;
}

export function sanitizePayload(payload: AnthropicMessagesPayload): AnthropicMessagesPayload {
  const {
    service_tier: _serviceTier,
    context_management: _contextManagement,
    ...sanitized
  } = payload as AnthropicMessagesPayload & { context_management?: unknown };

  if (
    !payload.model.startsWith("claude-opus-4-5") &&
    !payload.model.startsWith("claude-opus-4.5")
  ) {
    return sanitized as AnthropicMessagesPayload;
  }

  // Copilot rejects thinking block signatures on claude-opus-4.5.
  const messages = sanitized.messages.map((msg) => {
    if (msg.role !== "assistant" || typeof msg.content === "string") return msg;
    const filtered = msg.content.filter((block) => block.type !== "thinking");
    return filtered.length === msg.content.length ? msg : { ...msg, content: filtered };
  });
  return { ...sanitized, messages } as AnthropicMessagesPayload;
}

export function detectServerTools(payload: AnthropicMessagesPayload): ServerToolContext {
  const tools = payload.tools ?? [];
  const serverSideToolNames = tools.filter(isServerSideTool).map((t) => t.name);
  const hasServerSideTools = serverSideToolNames.length > 0;
  return {
    serverSideToolNames,
    hasServerSideTools,
    allServerSide: hasServerSideTools && serverSideToolNames.length === tools.length,
  };
}

export function preprocessPayload(
  rawPayload: AnthropicMessagesPayload,
  rawBeta: string | null,
  catalogIds: readonly string[] = [],
): PreprocessedRequest {
  const rawModel = rawPayload.model;
  const payload = sanitizePayload(rawPayload);
  return {
    payload,
    rawModel,
    copilotModel: resolveAgainstCatalog(translateModelName(rawModel, rawBeta), catalogIds),
    anthropicBeta: filterAnthropicBeta(rawBeta),
    serverToolContext: detectServerTools(payload),
  };
}
