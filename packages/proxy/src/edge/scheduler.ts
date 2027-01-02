import type { CatalogModel } from "../core/api-types";
import { nativeProtocolEvidence } from "../core/protocol-capabilities";
import { type ClientProtocol, pickStrategy, type StrategyDecision } from "../core/router";
import type { EdgeStrategy } from "../db/edge";
import { ClientInputError } from "../lib/error";
import { resolveAgainstCatalog, translateModelName } from "../protocols/anthropic/preprocess";
import type { AnthropicMessagesPayload } from "../protocols/anthropic/types";
import {
  assertChatViaResponsesSupported,
  chatRequestToResponses,
  type ChatViaResponsesClientReq,
} from "../protocols/chat-responses/request";
import { chatRequestToMessages } from "../protocols/cross-format/chat-messages";
import { messagesToResponsesPayload } from "../protocols/cross-format/messages-to-responses";
import { responsesRequestToChat } from "../protocols/cross-format/responses-chat";
import { geminiToChat, parseGeminiRequest } from "../protocols/gemini/request";
import type { ImageEndpoint } from "../protocols/native-json";
import { isRecord } from "../protocols/shared";
import { translateToOpenAI } from "../protocols/translate/non-stream-translation";
import type { ChatCompletionsPayload, ResponsesPayload } from "../upstream/types";
import {
  type EdgeRouteKind,
  type EdgeSessionEntry,
  isConversationalRoute,
  type OriginRuntimeSnapshot,
} from "./types";

const MAX_SESSIONS = 4096;
const MAX_COOLDOWN_SEC = 300;
const MAX_RETRY_AFTER_SEC = 600;
const PREFIX_FINGERPRINT_SLICE = 4096;
const MIN_PREFIX_FINGERPRINT_BYTES = 16;

interface StoredSession {
  originId: string;
  model: string;
  protocol: string;
  target: string;
  expiresAt: number;
}

export class EdgeSessionStore {
  private readonly entries = new Map<string, StoredSession>();

  constructor(private readonly maxEntries = MAX_SESSIONS) {}

  get size(): number {
    return this.entries.size;
  }

  get(
    key: string,
    now = Date.now(),
    refreshTtlMs?: number,
  ): { originId: string; model: string } | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.entries.delete(key);
      return null;
    }
    this.entries.delete(key);
    if (refreshTtlMs !== undefined && refreshTtlMs > 0) {
      entry.expiresAt = now + refreshTtlMs;
    }
    this.entries.set(key, entry);
    return { originId: entry.originId, model: entry.model };
  }

  set(
    key: string,
    value: { originId: string; model: string; protocol: string; target: string },
    ttlMs: number,
    now = Date.now(),
  ): void {
    this.entries.delete(key);
    this.entries.set(key, {
      originId: value.originId,
      model: value.model,
      protocol: value.protocol,
      target: value.target,
      expiresAt: now + ttlMs,
    });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  invalidateOrigin(originId: string): number {
    let removed = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.originId === originId) {
        this.entries.delete(key);
        removed++;
      }
    }
    return removed;
  }

  clear(): number {
    const count = this.entries.size;
    this.entries.clear();
    return count;
  }

  pruneExpired(now = Date.now()): void {
    for (const [key, entry] of this.entries.entries()) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
  }

  list(now = Date.now()): EdgeSessionEntry[] {
    this.pruneExpired(now);
    const out: EdgeSessionEntry[] = [];
    for (const [key, entry] of this.entries.entries()) {
      out.push({
        key_hash: key.slice(0, 12),
        origin_id: entry.originId,
        model: entry.model,
        protocol: entry.protocol,
        target: entry.target,
        expires_at: entry.expiresAt,
      });
    }
    return out;
  }
}

export function computeSessionKey(
  apiKeyId: string,
  protocolFamily: string,
  requestedTarget: string,
  signal: string,
): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(`${apiKeyId}\0${protocolFamily}\0${requestedTarget}\0${signal}`);
  return hasher.digest("hex");
}

function stringifyTextSlice(value: unknown, maxBytes: number): string {
  if (typeof value === "string") return value.slice(0, maxBytes);
  if (Array.isArray(value)) {
    const parts: string[] = [];
    let len = 0;
    for (const item of value) {
      if (len >= maxBytes) break;
      if (typeof item === "string") {
        parts.push(item);
        len += item.length;
      } else if (isRecord(item) && typeof item.text === "string") {
        parts.push(item.text);
        len += item.text.length;
      }
    }
    return parts.join("\n").slice(0, maxBytes);
  }
  if (isRecord(value)) {
    if (typeof value.text === "string") return value.text.slice(0, maxBytes);
    if (Array.isArray(value.parts)) return stringifyTextSlice(value.parts, maxBytes);
  }
  return "";
}

function extractPrefixFingerprint(
  body: Record<string, unknown>,
  protocolFamily: string,
): string | null {
  let systemPart = "";
  let userPart = "";

  if (protocolFamily === "anthropic") {
    systemPart = stringifyTextSlice(body.system, PREFIX_FINGERPRINT_SLICE);
    if (Array.isArray(body.messages)) {
      const firstUser = body.messages.find((m) => isRecord(m) && m.role === "user");
      if (isRecord(firstUser)) {
        userPart = stringifyTextSlice(firstUser.content, PREFIX_FINGERPRINT_SLICE);
      }
    }
  } else if (protocolFamily === "responses") {
    systemPart = stringifyTextSlice(body.instructions, PREFIX_FINGERPRINT_SLICE);
    if (typeof body.input === "string") {
      userPart = body.input.slice(0, PREFIX_FINGERPRINT_SLICE);
    } else if (Array.isArray(body.input)) {
      const firstUser = body.input.find(
        (m) => isRecord(m) && (m.role === "user" || m.type === "message"),
      );
      if (isRecord(firstUser)) {
        userPart = stringifyTextSlice(firstUser.content, PREFIX_FINGERPRINT_SLICE);
      }
    }
  } else if (protocolFamily === "gemini") {
    systemPart = stringifyTextSlice(body.systemInstruction, PREFIX_FINGERPRINT_SLICE);
    if (Array.isArray(body.contents)) {
      const firstUser = body.contents.find(
        (m) => isRecord(m) && (m.role === undefined || m.role === "user"),
      );
      if (isRecord(firstUser)) {
        userPart = stringifyTextSlice(firstUser.parts, PREFIX_FINGERPRINT_SLICE);
      }
    }
  } else if (Array.isArray(body.messages)) {
    const sys = body.messages.find(
      (m) => isRecord(m) && (m.role === "system" || m.role === "developer"),
    );
    if (isRecord(sys)) {
      systemPart = stringifyTextSlice(sys.content, PREFIX_FINGERPRINT_SLICE);
    }
    const firstUser = body.messages.find((m) => isRecord(m) && m.role === "user");
    if (isRecord(firstUser)) {
      userPart = stringifyTextSlice(firstUser.content, PREFIX_FINGERPRINT_SLICE);
    }
  }

  const combined = `${systemPart}\0${userPart}`;
  if (Buffer.byteLength(combined, "utf8") < MIN_PREFIX_FINGERPRINT_BYTES) return null;
  return `prefix:${combined}`;
}

const SESSION_HEADERS = [
  "session-id",
  "thread-id",
  "x-session-id",
  "x-opencode-session-id",
] as const;

export function extractSessionSignal(
  headers: Headers,
  parsedBody: unknown,
  protocolFamily: string,
): string | null {
  for (const name of SESSION_HEADERS) {
    const val = headers.get(name)?.trim();
    if (val) return `hdr:${name}:${val}`;
  }
  if (!isRecord(parsedBody)) return null;
  if (typeof parsedBody.prompt_cache_key === "string" && parsedBody.prompt_cache_key.trim()) {
    return `cache:${parsedBody.prompt_cache_key.trim()}`;
  }
  if (
    protocolFamily === "anthropic" &&
    isRecord(parsedBody.metadata) &&
    typeof parsedBody.metadata.user_id === "string"
  ) {
    const idx = parsedBody.metadata.user_id.indexOf("_session_");
    if (idx >= 0) {
      const sid = parsedBody.metadata.user_id.slice(idx + "_session_".length).trim();
      if (sid) return `anth:${sid}`;
    }
  }
  return extractPrefixFingerprint(parsedBody, protocolFamily);
}

export type OriginRunnability = "ready" | "cooling" | "cooling_retry_after" | "unavailable";

export function classifyOriginRunnability(
  origin: OriginRuntimeSnapshot,
  now = Date.now(),
): OriginRunnability {
  if (!origin.enabled || origin.state === "disabled" || origin.state === "error") {
    return "unavailable";
  }
  if (origin.state === "ready") return "ready";
  if (origin.cooldown_until === null || now >= origin.cooldown_until) {
    return "ready";
  }
  return origin.cooldown_is_retry_after ? "cooling_retry_after" : "cooling";
}

export function parseRetryAfterSec(headerValue: string | null, now = Date.now()): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const sec = Number.parseInt(trimmed, 10);
    return Number.isFinite(sec) && sec > 0 ? Math.min(sec, MAX_RETRY_AFTER_SEC) : null;
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    const sec = Math.ceil((dateMs - now) / 1000);
    return sec > 0 ? Math.min(sec, MAX_RETRY_AFTER_SEC) : null;
  }
  return null;
}

export function computeCooldown(opts: {
  consecutiveFailures: number;
  cooldownSec: number;
  rateLimitCooldownSec: number;
  status?: number | null;
  retryAfterHeader?: string | null;
  now?: number;
}): { cooldownMs: number; isRetryAfter: boolean } {
  const now = opts.now ?? Date.now();
  if (opts.status === 429) {
    const retryAfter = parseRetryAfterSec(opts.retryAfterHeader ?? null, now);
    if (retryAfter !== null) {
      return { cooldownMs: retryAfter * 1000, isRetryAfter: true };
    }
    return { cooldownMs: opts.rateLimitCooldownSec * 1000, isRetryAfter: false };
  }
  const exponent = Math.max(0, opts.consecutiveFailures - 1);
  const seconds = Math.min(opts.cooldownSec * 2 ** exponent, MAX_COOLDOWN_SEC);
  return { cooldownMs: seconds * 1000, isRetryAfter: false };
}

export function updateEwmaTtft(previous: number | null, sampleMs: number): number {
  if (!Number.isFinite(sampleMs) || sampleMs < 0) return previous ?? 0;
  return previous === null ? Math.round(sampleMs) : Math.round(previous * 0.7 + sampleMs * 0.3);
}

function mapRouteToClientProtocol(routeKind: EdgeRouteKind): {
  protocol: ClientProtocol;
  imageEndpoint?: ImageEndpoint;
} | null {
  switch (routeKind) {
    case "chat":
      return { protocol: "openai" };
    case "responses":
      return { protocol: "responses" };
    case "anthropic":
      return { protocol: "anthropic" };
    case "gemini":
      return { protocol: "gemini" };
    case "systemone":
      return { protocol: "systemone" };
    case "decisions":
      return { protocol: "decisions" };
    case "images_generations":
      return { protocol: "images", imageEndpoint: "/v1/images/generations" };
    case "images_edits":
      return { protocol: "images", imageEndpoint: "/v1/images/edits" };
    case "embeddings":
      return null;
  }
}

function nativeRequiredEndpoint(routeKind: EdgeRouteKind): string | null {
  switch (routeKind) {
    case "systemone":
      return "/v1/systemone";
    case "decisions":
      return "/v1/decisions";
    case "images_generations":
      return "/v1/images/generations";
    case "images_edits":
      return "/v1/images/edits";
    default:
      return null;
  }
}

function runConversionPreflight(
  decision: Extract<StrategyDecision, { kind: "ok" }>,
  parsedBody: unknown,
  resolvedModel: string,
  stream: boolean,
  anthropicBeta: string | null,
): void {
  if (parsedBody === undefined) return;
  const cloneWithModel = <T>(): T => {
    const cloned = structuredClone(parsedBody);
    if (isRecord(cloned)) cloned.model = resolvedModel;
    return cloned as T;
  };

  if (decision.name === "copilot-translated") {
    translateToOpenAI(cloneWithModel<AnthropicMessagesPayload>(), { anthropicBeta });
    return;
  }
  if (
    decision.name === "copilot-chat-via-responses" ||
    (decision.name === "protocol-converted" &&
      decision.clientProtocol === "openai" &&
      decision.upstreamProtocol === "responses")
  ) {
    const chat = cloneWithModel<ChatViaResponsesClientReq>();
    assertChatViaResponsesSupported(chat);
    chatRequestToResponses(chat);
    return;
  }
  if (decision.name === "gemini-chat") {
    const parsed = parseGeminiRequest(structuredClone(parsedBody), resolvedModel, stream);
    geminiToChat(parsed);
    return;
  }
  if (decision.name !== "protocol-converted") return;

  if (decision.clientProtocol === "anthropic" && decision.upstreamProtocol === "responses") {
    messagesToResponsesPayload(cloneWithModel<AnthropicMessagesPayload>(), {
      copilotSanitize: true,
      exactModel: true,
      anthropicBeta,
    });
    return;
  }
  if (decision.clientProtocol === "openai" && decision.upstreamProtocol === "anthropic") {
    chatRequestToMessages(cloneWithModel<ChatCompletionsPayload>());
    return;
  }
  if (decision.clientProtocol === "responses" && decision.upstreamProtocol === "openai") {
    responsesRequestToChat(cloneWithModel<ResponsesPayload>());
    return;
  }
  if (decision.clientProtocol === "responses" && decision.upstreamProtocol === "anthropic") {
    chatRequestToMessages(responsesRequestToChat(cloneWithModel<ResponsesPayload>()));
  }
}

export type EligibilityCheckResult =
  | {
      eligible: true;
      resolvedModel: string;
      entry: CatalogModel;
      decision?: Extract<StrategyDecision, { kind: "ok" }>;
    }
  | {
      eligible: false;
      reason:
        | "origin_unavailable"
        | "model_not_in_catalog"
        | "capability_mismatch"
        | "strategy_rejected"
        | "conversion_incompatible";
      clientError?: ClientInputError;
    };

export function checkOriginModelEligibility(opts: {
  origin: OriginRuntimeSnapshot;
  candidateModel: string;
  routeKind: EdgeRouteKind;
  stream: boolean;
  anthropicBeta?: string | null;
  parsedBody?: unknown;
  now?: number;
}): EligibilityCheckResult {
  const { origin, candidateModel, routeKind, stream, parsedBody } = opts;
  const anthropicBeta = opts.anthropicBeta ?? null;
  const runnability = classifyOriginRunnability(origin, opts.now ?? Date.now());
  if (runnability === "unavailable") {
    return { eligible: false, reason: "origin_unavailable" };
  }

  const resolvedModel =
    routeKind === "anthropic"
      ? resolveAgainstCatalog(
          translateModelName(candidateModel, anthropicBeta),
          origin.models.map((m) => m.id),
        )
      : candidateModel;

  const entry = origin.models.find((m) => m.id === resolvedModel);
  if (!entry) {
    return { eligible: false, reason: "model_not_in_catalog" };
  }

  const capType =
    isRecord(entry.capabilities) && typeof entry.capabilities.type === "string"
      ? entry.capabilities.type
      : undefined;
  const endpoints = Array.isArray(entry.supported_endpoints) ? entry.supported_endpoints : [];

  if (routeKind === "embeddings") {
    const isEmbed =
      capType === "embeddings" ||
      endpoints.includes("/embeddings") ||
      endpoints.includes("/v1/embeddings");
    if (!isEmbed) return { eligible: false, reason: "capability_mismatch" };
    return { eligible: true, resolvedModel, entry };
  }

  const nativeEp = nativeRequiredEndpoint(routeKind);
  if (nativeEp) {
    if (!endpoints.includes(nativeEp)) {
      return { eligible: false, reason: "capability_mismatch" };
    }
  } else if (capType !== undefined && capType !== "chat") {
    return { eligible: false, reason: "capability_mismatch" };
  }

  const mapped = mapRouteToClientProtocol(routeKind);
  if (!mapped) return { eligible: false, reason: "capability_mismatch" };

  const filteredEvidence = nativeProtocolEvidence.filter((e) => e.model === entry.id);
  const decision = pickStrategy(
    {
      protocol: mapped.protocol,
      model: resolvedModel,
      models: [entry],
      stream,
      anthropicBeta,
      ...(mapped.imageEndpoint ? { imageEndpoint: mapped.imageEndpoint } : {}),
    },
    filteredEvidence,
  );
  if (decision.kind === "reject") {
    return { eligible: false, reason: "strategy_rejected" };
  }

  try {
    runConversionPreflight(decision, parsedBody, resolvedModel, stream, anthropicBeta);
  } catch (err) {
    if (err instanceof ClientInputError) {
      return { eligible: false, reason: "conversion_incompatible", clientError: err };
    }
    throw err;
  }

  return { eligible: true, resolvedModel, entry, decision };
}

export interface EligibleCandidate {
  origin: OriginRuntimeSnapshot;
  runnability: Exclude<OriginRunnability, "unavailable">;
  modelIndex: number;
  candidateModel: string;
  resolvedModel: string;
}

export type SelectionResult =
  | {
      kind: "selected";
      candidate: EligibleCandidate;
      stickyHit: boolean;
      isCoolingFallback: boolean;
    }
  | { kind: "all_rate_limited"; retryAfterSec: number }
  | { kind: "none" };

function orderIndexOf(originOrder: readonly string[], originId: string): number {
  const idx = originOrder.indexOf(originId);
  return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER;
}

function compareByOrder(
  a: EligibleCandidate,
  b: EligibleCandidate,
  originOrder: readonly string[],
): number {
  if (a.modelIndex !== b.modelIndex) return a.modelIndex - b.modelIndex;
  return orderIndexOf(originOrder, a.origin.id) - orderIndexOf(originOrder, b.origin.id);
}

function compareByBalanced(
  a: EligibleCandidate,
  b: EligibleCandidate,
  originOrder: readonly string[],
): number {
  if (a.modelIndex !== b.modelIndex) return a.modelIndex - b.modelIndex;
  if (a.origin.inflight !== b.origin.inflight) return a.origin.inflight - b.origin.inflight;
  const ttftA = a.origin.ewma_ttft_ms ?? Number.POSITIVE_INFINITY;
  const ttftB = b.origin.ewma_ttft_ms ?? Number.POSITIVE_INFINITY;
  if (ttftA !== ttftB) return ttftA - ttftB;
  return orderIndexOf(originOrder, a.origin.id) - orderIndexOf(originOrder, b.origin.id);
}

function matchesSticky(
  candidate: EligibleCandidate,
  sticky: { originId: string; model: string } | null,
): boolean {
  if (!sticky) return false;
  return (
    candidate.origin.id === sticky.originId &&
    (candidate.candidateModel === sticky.model || candidate.resolvedModel === sticky.model)
  );
}

const RENDEZVOUS_DEGRADED_RATIO = 2;
const RENDEZVOUS_DEGRADED_MIN_DELTA_MS = 2000;

export function rendezvousScore(sessionKey: string, originId: string): number {
  const digest = new Bun.CryptoHasher("sha256").update(`${sessionKey}\0${originId}`).digest();
  return (
    (((digest[0] ?? 0) << 24) >>> 0) +
    ((digest[1] ?? 0) << 16) +
    ((digest[2] ?? 0) << 8) +
    (digest[3] ?? 0)
  );
}

function selectAutoRemoteByRendezvous(
  ready: readonly EligibleCandidate[],
  originOrder: readonly string[],
  sessionKey: string,
): EligibleCandidate | undefined {
  let minModelIdx = Number.POSITIVE_INFINITY;
  for (const c of ready) {
    if (c.modelIndex < minModelIdx) minModelIdx = c.modelIndex;
  }
  const byModel = ready.filter((c) => c.modelIndex === minModelIdx);

  let minInflight = Number.POSITIVE_INFINITY;
  for (const c of byModel) {
    if (c.origin.inflight < minInflight) minInflight = c.origin.inflight;
  }
  const tier = byModel.filter((c) => c.origin.inflight === minInflight);
  if (tier.length <= 1) return tier[0];

  let minKnownTtft = Number.POSITIVE_INFINITY;
  for (const c of tier) {
    const ttft = c.origin.ewma_ttft_ms;
    if (ttft !== null && ttft < minKnownTtft) minKnownTtft = ttft;
  }

  const isDegraded = (c: EligibleCandidate): boolean => {
    const ttft = c.origin.ewma_ttft_ms;
    if (ttft === null || !Number.isFinite(minKnownTtft)) return false;
    return (
      ttft > minKnownTtft * RENDEZVOUS_DEGRADED_RATIO &&
      ttft - minKnownTtft > RENDEZVOUS_DEGRADED_MIN_DELTA_MS
    );
  };

  const healthy = tier.filter((c) => !isDegraded(c));
  const pool = healthy.length > 0 ? healthy : tier;

  const sorted = [...pool].sort((a, b) => {
    const scoreDiff =
      rendezvousScore(sessionKey, b.origin.id) - rendezvousScore(sessionKey, a.origin.id);
    if (scoreDiff !== 0) return scoreDiff;
    return orderIndexOf(originOrder, a.origin.id) - orderIndexOf(originOrder, b.origin.id);
  });
  return sorted[0];
}

export function selectCandidate(opts: {
  candidates: readonly EligibleCandidate[];
  strategy: EdgeStrategy;
  originOrder: readonly string[];
  routeKind: EdgeRouteKind;
  sticky: { originId: string; model: string } | null;
  sessionKey?: string | null;
  excludeOriginIds?: ReadonlySet<string>;
  now?: number;
}): SelectionResult {
  const { strategy, originOrder, routeKind, sticky, sessionKey, excludeOriginIds } = opts;
  const now = opts.now ?? Date.now();
  const filtered = excludeOriginIds?.size
    ? opts.candidates.filter((c) => !excludeOriginIds.has(c.origin.id))
    : [...opts.candidates];

  if (filtered.length === 0) return { kind: "none" };

  const ready = filtered.filter((c) => c.runnability === "ready");
  if (ready.length > 0) {
    if (strategy === "auto") {
      const readyLocals = ready.filter((c) => c.origin.id === "local");
      if (readyLocals.length > 0) {
        readyLocals.sort((a, b) => a.modelIndex - b.modelIndex);
        const picked = readyLocals[0];
        if (picked) {
          return {
            kind: "selected",
            candidate: picked,
            stickyHit: matchesSticky(picked, sticky),
            isCoolingFallback: false,
          };
        }
      }
      const stickyRemote = ready.find((c) => matchesSticky(c, sticky));
      if (stickyRemote) {
        return {
          kind: "selected",
          candidate: stickyRemote,
          stickyHit: true,
          isCoolingFallback: false,
        };
      }
      const picked = sessionKey
        ? selectAutoRemoteByRendezvous(ready, originOrder, sessionKey)
        : [...ready].sort((a, b) => compareByBalanced(a, b, originOrder))[0];
      if (picked) {
        return { kind: "selected", candidate: picked, stickyHit: false, isCoolingFallback: false };
      }
    }

    const stickyMatch = ready.find((c) => matchesSticky(c, sticky));
    if (stickyMatch) {
      return {
        kind: "selected",
        candidate: stickyMatch,
        stickyHit: true,
        isCoolingFallback: false,
      };
    }

    const comparator = strategy === "order" ? compareByOrder : compareByBalanced;
    const sorted = [...ready].sort((a, b) => comparator(a, b, originOrder));
    const picked = sorted[0];
    if (picked) {
      return { kind: "selected", candidate: picked, stickyHit: false, isCoolingFallback: false };
    }
  }

  if (!isConversationalRoute(routeKind)) {
    return { kind: "none" };
  }

  const nonRetryAfterCooling = filtered.filter((c) => c.runnability === "cooling");
  if (nonRetryAfterCooling.length > 0) {
    nonRetryAfterCooling.sort((a, b) => {
      const untilA = a.origin.cooldown_until ?? 0;
      const untilB = b.origin.cooldown_until ?? 0;
      if (untilA !== untilB) return untilA - untilB;
      return compareByOrder(a, b, originOrder);
    });
    const picked = nonRetryAfterCooling[0];
    if (picked) {
      return { kind: "selected", candidate: picked, stickyHit: false, isCoolingFallback: true };
    }
  }

  const retryAfterCooling = filtered.filter((c) => c.runnability === "cooling_retry_after");
  if (retryAfterCooling.length > 0) {
    const earliestUntil = Math.min(
      ...retryAfterCooling.map((c) => c.origin.cooldown_until ?? now + 1000),
    );
    const retryAfterSec = Math.max(1, Math.ceil((earliestUntil - now) / 1000));
    return { kind: "all_rate_limited", retryAfterSec };
  }

  return { kind: "none" };
}
