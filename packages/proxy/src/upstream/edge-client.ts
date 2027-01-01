import type { CatalogModel } from "../core/api-types";
import type { EdgeCompressionMode } from "../db/edge";
import { parseCapabilitiesHeader, selectWireCodec } from "../edge/catalog";
import type { EdgeSendSnapshot, OriginCapabilities } from "../edge/types";
import { redactUpstreamText } from "../lib/redact";
import { encodeCasEnvelope } from "../protocols/cas/codec";
import { isRecord } from "../protocols/shared";

const MAX_KNOWN_HASHES = 16_384;
const KNOWN_HASH_TTL_MS = 30 * 60 * 1000;
const MAX_ERROR_INSPECT_BYTES = 256 * 1024;
const MAX_ERROR_OUTPUT_BYTES = 8192;

const OVERSIZED_ERROR_BODY = JSON.stringify({
  error: {
    message: "Upstream returned an oversized error response",
    type: "upstream_error",
  },
});

const ALLOWED_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "x-raven-token-count",
  "retry-after",
] as const;

const PRE_SEND_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ConnectionRefused",
]);

export type EdgeFetchFn = (input: string, init: RequestInit) => Promise<Response>;

export class OriginKnownHashCache {
  private readonly store = new Map<string, number>();

  constructor(
    private readonly maxEntries = MAX_KNOWN_HASHES,
    private readonly ttlMs = KNOWN_HASH_TTL_MS,
  ) {}

  get size(): number {
    return this.store.size;
  }

  getActiveSet(now = Date.now()): Set<string> {
    const out = new Set<string>();
    for (const [hash, expiresAt] of this.store.entries()) {
      if (expiresAt <= now) {
        this.store.delete(hash);
      } else {
        out.add(hash);
      }
    }
    return out;
  }

  recordAll(hashes: readonly string[], now = Date.now()): void {
    const expiresAt = now + this.ttlMs;
    for (const hash of hashes) {
      this.store.delete(hash);
      this.store.set(hash, expiresAt);
    }
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }

  deleteMany(hashes: readonly string[]): void {
    for (const hash of hashes) this.store.delete(hash);
  }

  clear(): void {
    this.store.clear();
  }
}

export interface EdgeOutboundRequest {
  path: string;
  method: "POST" | "GET";
  plainBody: Uint8Array;
  contentType: string | null;
  accept: string | null;
  anthropicVersion: string | null;
  anthropicBeta: string | null;
  inboundHop: number;
  isStream: boolean;
  isConversationalJson: boolean;
  isNativeRaw: boolean;
  compressionMode: EdgeCompressionMode;
  requestDeadlineMs: number;
  signal?: AbortSignal;
}

export interface EdgeSendMetrics {
  codec: "cas-v1+zstd" | "zstd" | "gzip" | "none";
  plainBytes: number;
  wireBytes: number;
  casReusedRefs: number;
  casTotalRefs: number;
  ttftMs: number;
}

export type EdgeSendResult =
  | {
      kind: "response";
      status: number;
      headers: Headers;
      response: Response;
      metrics: EdgeSendMetrics;
    }
  | {
      kind: "buffered";
      status: number;
      headers: Headers;
      body: Uint8Array;
      preDispatch: boolean;
      retryAfter: string | null;
      metrics: EdgeSendMetrics;
    }
  | {
      kind: "redirect_refused";
      status: 502;
      body: Uint8Array;
      metrics: EdgeSendMetrics;
    }
  | {
      kind: "transport_error";
      preSendConnectFailure: boolean;
      timedOut: boolean;
      cancelled: boolean;
      error: Error;
      metrics: EdgeSendMetrics;
    };

export interface EdgeSendCallbacks {
  fetchImpl?: EdgeFetchFn;
  knownHashes?: OriginKnownHashCache;
  onLegacyRollback?: (originId: string, revision: number) => void;
  now?: () => number;
}

function defaultFetch(input: string, init: RequestInit): Promise<Response> {
  return fetch(input, init);
}

function isPreSendConnectError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (PRE_SEND_ERROR_CODES.has(code)) return true;
  const msg = err.message.toLowerCase();
  return (
    msg.includes("unable to connect") ||
    msg.includes("econnrefused") ||
    msg.includes("enotfound") ||
    msg.includes("connection refused")
  );
}

function filterResponseHeaders(raw: Headers): Headers {
  const out = new Headers();
  for (const name of ALLOWED_RESPONSE_HEADERS) {
    const val = raw.get(name);
    if (val !== null) out.set(name, val);
  }
  return out;
}

function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return text;
  return new TextDecoder("utf-8", { fatal: false }).decode(buf.subarray(0, maxBytes));
}

async function readBoundedBytes(
  response: Response,
  maxBytes: number,
): Promise<{ overflow: boolean; bytes: Uint8Array }> {
  if (!response.body) return { overflow: false, bytes: new Uint8Array(0) };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { overflow: true, bytes: new Uint8Array(0) };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { overflow: false, bytes: merged };
}

export function sanitizeRemoteErrorBody(
  rawBytes: Uint8Array,
  overflow: boolean,
  secrets: readonly string[],
): Uint8Array {
  if (overflow) return new TextEncoder().encode(OVERSIZED_ERROR_BODY);
  const rawText = new TextDecoder().decode(rawBytes);
  const redacted = redactUpstreamText(rawText, secrets);
  return new TextEncoder().encode(truncateUtf8(redacted, MAX_ERROR_OUTPUT_BYTES));
}

function buildFreshHeaders(req: EdgeOutboundRequest, apiKey: string): Headers {
  const headers = new Headers();
  headers.set("Authorization", `Bearer ${apiKey}`);
  headers.set("X-Raven-Hop", String(req.inboundHop + 1));
  headers.set("Accept-Encoding", req.isStream ? "identity" : "gzip, deflate");
  if (req.contentType) headers.set("Content-Type", req.contentType);
  if (req.accept) headers.set("Accept", req.accept);
  if (req.anthropicVersion) headers.set("anthropic-version", req.anthropicVersion);
  if (req.anthropicBeta) headers.set("anthropic-beta", req.anthropicBeta);
  return headers;
}

interface EncodedAttempt {
  codec: "cas-v1+zstd" | "zstd" | "gzip" | "none";
  wireBody: Uint8Array;
  headers: Headers;
  putHashes: string[];
  omittedRefs: Set<string>;
  casReusedRefs: number;
  casTotalRefs: number;
}

function encodeOutboundPayload(
  req: EdgeOutboundRequest,
  snapshot: EdgeSendSnapshot,
  forcedCodec: "cas-v1+zstd" | "zstd" | "gzip" | "none",
  knownHashes: Set<string>,
): EncodedAttempt {
  const headers = buildFreshHeaders(req, snapshot.apiKey);
  const plainBytes = req.plainBody.byteLength;

  if (forcedCodec === "cas-v1+zstd") {
    const encoded = encodeCasEnvelope(req.plainBody, knownHashes);
    if (encoded) {
      const envelopeBytes = new TextEncoder().encode(JSON.stringify(encoded.envelope));
      const compressed = Bun.zstdCompressSync(envelopeBytes);
      if (compressed.byteLength < plainBytes) {
        headers.set("Content-Encoding", "zstd");
        headers.set("X-Raven-Codec", "cas-v1");
        headers.set("X-Raven-Plain-Sha256", encoded.plainSha256);
        headers.set("Content-Type", "application/json; charset=utf-8");
        const totalRefs = encoded.envelope.seq.filter((part) => Array.isArray(part)).length;
        return {
          codec: "cas-v1+zstd",
          wireBody: compressed,
          headers,
          putHashes: encoded.putHashes,
          omittedRefs: encoded.omittedRefs,
          casReusedRefs: encoded.omittedRefs.size,
          casTotalRefs: totalRefs,
        };
      }
    }
  }

  if (forcedCodec === "zstd" || forcedCodec === "cas-v1+zstd") {
    const compressed = Bun.zstdCompressSync(req.plainBody);
    if (compressed.byteLength < plainBytes) {
      headers.set("Content-Encoding", "zstd");
      return {
        codec: "zstd",
        wireBody: compressed,
        headers,
        putHashes: [],
        omittedRefs: new Set(),
        casReusedRefs: 0,
        casTotalRefs: 0,
      };
    }
  }

  if (forcedCodec === "gzip") {
    const compressed = Bun.gzipSync(req.plainBody as Uint8Array<ArrayBuffer>);
    if (compressed.byteLength < plainBytes) {
      headers.set("Content-Encoding", "gzip");
      return {
        codec: "gzip",
        wireBody: compressed,
        headers,
        putHashes: [],
        omittedRefs: new Set(),
        casReusedRefs: 0,
        casTotalRefs: 0,
      };
    }
  }

  return {
    codec: "none",
    wireBody: req.plainBody,
    headers,
    putHashes: [],
    omittedRefs: new Set(),
    casReusedRefs: 0,
    casTotalRefs: 0,
  };
}

function parseCasMissHashes(bytes: Uint8Array, omittedRefs: Set<string>): string[] | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (!isRecord(parsed) || !isRecord(parsed.error)) return null;
    if (parsed.error.type !== "cas_miss" || !Array.isArray(parsed.error.missing)) return null;
    const missing = parsed.error.missing.filter((h): h is string => typeof h === "string");
    if (missing.length === 0) return null;
    if (!missing.every((h) => omittedRefs.has(h))) return null;
    return missing;
  } catch {
    return null;
  }
}

function isNativeErrorJson(bytes: Uint8Array): boolean {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return isRecord(parsed) && parsed.error !== undefined && parsed.error !== null;
  } catch {
    return false;
  }
}

async function executeAttempt(
  url: string,
  method: "POST" | "GET",
  attempt: EncodedAttempt,
  deadlineMs: number,
  clientSignal: AbortSignal | undefined,
  fetchImpl: EdgeFetchFn,
): Promise<
  | { ok: true; response: Response }
  | {
      ok: false;
      preSendConnectFailure: boolean;
      timedOut: boolean;
      cancelled: boolean;
      error: Error;
    }
> {
  const controller = new AbortController();
  let timedOut = false;
  let cancelled = false;

  const onClientAbort = () => {
    cancelled = true;
    controller.abort(clientSignal?.reason);
  };
  if (clientSignal) {
    if (clientSignal.aborted) {
      return {
        ok: false,
        preSendConnectFailure: false,
        timedOut: false,
        cancelled: true,
        error: new Error("Request cancelled by client"),
      };
    }
    clientSignal.addEventListener("abort", onClientAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("Upstream request deadline exceeded", "TimeoutError"));
  }, deadlineMs);

  try {
    const init: RequestInit = {
      method,
      headers: attempt.headers,
      redirect: "manual",
      signal: controller.signal,
      ...(method !== "GET" ? { body: attempt.wireBody as BodyInit } : {}),
    };
    const response = await fetchImpl(url, init);
    return { ok: true, response };
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    return {
      ok: false,
      preSendConnectFailure: !timedOut && !cancelled && isPreSendConnectError(error),
      timedOut,
      cancelled,
      error,
    };
  } finally {
    clearTimeout(timer);
    clientSignal?.removeEventListener("abort", onClientAbort);
  }
}

export async function sendToRemoteOrigin(
  snapshot: EdgeSendSnapshot,
  req: EdgeOutboundRequest,
  callbacks: EdgeSendCallbacks = {},
): Promise<EdgeSendResult> {
  const fetchImpl = callbacks.fetchImpl ?? defaultFetch;
  const now = callbacks.now ?? Date.now;
  const targetUrl = `${snapshot.url}${req.path}`;
  const plainBytes = req.plainBody.byteLength;

  const initialCodec = selectWireCodec({
    transport: "http",
    url: snapshot.url,
    capabilities: snapshot.capabilities,
    compressionMode: req.compressionMode,
    plainBytes,
    isConversationalJson: req.isConversationalJson,
  });

  const activeKnown =
    initialCodec === "cas-v1+zstd" && callbacks.knownHashes
      ? callbacks.knownHashes.getActiveSet(now())
      : new Set<string>();

  let currentAttempt = encodeOutboundPayload(req, snapshot, initialCodec, activeKnown);
  let casFallbackUsed = false;
  let rollbackRetryUsed = false;

  while (true) {
    const startedAt = now();
    const res = await executeAttempt(
      targetUrl,
      req.method,
      currentAttempt,
      req.requestDeadlineMs,
      req.signal,
      fetchImpl,
    );
    const ttftMs = Math.max(0, now() - startedAt);
    const metrics: EdgeSendMetrics = {
      codec: currentAttempt.codec,
      plainBytes,
      wireBytes: currentAttempt.wireBody.byteLength,
      casReusedRefs: currentAttempt.casReusedRefs,
      casTotalRefs: currentAttempt.casTotalRefs,
      ttftMs,
    };

    if (!res.ok) {
      return {
        kind: "transport_error",
        preSendConnectFailure: res.preSendConnectFailure,
        timedOut: res.timedOut,
        cancelled: res.cancelled,
        error: res.error,
        metrics,
      };
    }

    const { response } = res;
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      return {
        kind: "redirect_refused",
        status: 502,
        body: new TextEncoder().encode(
          JSON.stringify({
            error: {
              message: "Remote origin returned an unexpected redirect",
              type: "upstream_redirect_error",
            },
          }),
        ),
        metrics,
      };
    }

    // 409 cas_miss single zstd fallback
    if (
      response.status === 409 &&
      currentAttempt.codec === "cas-v1+zstd" &&
      !casFallbackUsed &&
      response.headers.get("x-raven-pre-dispatch") === "1" &&
      response.headers.get("x-raven-cas-miss") === "1"
    ) {
      const { overflow, bytes } = await readBoundedBytes(response, MAX_ERROR_INSPECT_BYTES);
      const missing = overflow ? null : parseCasMissHashes(bytes, currentAttempt.omittedRefs);
      if (missing) {
        callbacks.knownHashes?.deleteMany(missing);
        casFallbackUsed = true;
        currentAttempt = encodeOutboundPayload(req, snapshot, "zstd", new Set());
        continue;
      }
      return {
        kind: "buffered",
        status: 409,
        headers: filterResponseHeaders(response.headers),
        body: sanitizeRemoteErrorBody(bytes, overflow, [snapshot.apiKey]),
        preDispatch: true,
        retryAfter: null,
        metrics,
      };
    }

    // 415 rollback self-healing: clear capabilities & retry once in plaintext
    if (response.status === 415 && currentAttempt.codec !== "none" && !rollbackRetryUsed) {
      await response.body?.cancel().catch(() => undefined);
      rollbackRetryUsed = true;
      callbacks.onLegacyRollback?.(snapshot.originId, snapshot.revision);
      currentAttempt = encodeOutboundPayload(req, snapshot, "none", new Set());
      continue;
    }

    const filteredHeaders = filterResponseHeaders(response.headers);

    if (response.status >= 200 && response.status < 300) {
      if (
        currentAttempt.codec === "cas-v1+zstd" &&
        response.headers.get("x-raven-cas-stored") === "all" &&
        currentAttempt.putHashes.length > 0
      ) {
        callbacks.knownHashes?.recordAll(currentAttempt.putHashes, now());
      }

      if (req.isNativeRaw) {
        const rawBytes = new Uint8Array(await response.arrayBuffer());
        if (isNativeErrorJson(rawBytes)) {
          const overflow = rawBytes.byteLength > MAX_ERROR_INSPECT_BYTES;
          return {
            kind: "buffered",
            status: response.status,
            headers: filteredHeaders,
            body: sanitizeRemoteErrorBody(rawBytes, overflow, [snapshot.apiKey]),
            preDispatch: false,
            retryAfter: null,
            metrics,
          };
        }
        return {
          kind: "buffered",
          status: response.status,
          headers: filteredHeaders,
          body: rawBytes,
          preDispatch: false,
          retryAfter: null,
          metrics,
        };
      }

      return {
        kind: "response",
        status: response.status,
        headers: filteredHeaders,
        response,
        metrics,
      };
    }

    const { overflow, bytes } = await readBoundedBytes(response, MAX_ERROR_INSPECT_BYTES);
    return {
      kind: "buffered",
      status: response.status,
      headers: filteredHeaders,
      body: sanitizeRemoteErrorBody(bytes, overflow, [snapshot.apiKey]),
      preDispatch: response.headers.get("x-raven-pre-dispatch") === "1",
      retryAfter: response.headers.get("retry-after"),
      metrics,
    };
  }
}

export type OriginProbeResult =
  | {
      ok: true;
      models: CatalogModel[];
      capabilities: OriginCapabilities;
      latencyMs: number;
    }
  | {
      ok: false;
      status: number | null;
      isAuthError: boolean;
      error: string;
    };

export async function probeRemoteOrigin(opts: {
  url: string;
  apiKey: string;
  timeoutMs: number;
  fetchImpl?: EdgeFetchFn;
  now?: () => number;
}): Promise<OriginProbeResult> {
  const fetchImpl = opts.fetchImpl ?? defaultFetch;
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException("Probe timed out", "TimeoutError")),
    opts.timeoutMs,
  );

  try {
    const modelsRes = await fetchImpl(`${opts.url}/v1/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        Accept: "application/json",
        "X-Raven-Hop": "1",
      },
      redirect: "manual",
      signal: controller.signal,
    });

    if (modelsRes.status >= 300 && modelsRes.status < 400) {
      await modelsRes.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: 502,
        isAuthError: false,
        error: "Remote origin returned an unexpected redirect",
      };
    }

    if (modelsRes.status === 401 || modelsRes.status === 403) {
      await modelsRes.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: modelsRes.status,
        isAuthError: true,
        error: `Authentication failed (${modelsRes.status})`,
      };
    }

    if (modelsRes.status < 200 || modelsRes.status >= 300) {
      const { overflow, bytes } = await readBoundedBytes(modelsRes, 16_384);
      const safeMsg = overflow
        ? `Probe failed with HTTP ${modelsRes.status}`
        : redactUpstreamText(new TextDecoder().decode(bytes), [opts.apiKey]).slice(0, 256);
      return {
        ok: false,
        status: modelsRes.status,
        isAuthError: false,
        error: `HTTP ${modelsRes.status}: ${safeMsg}`,
      };
    }

    let capabilities = parseCapabilitiesHeader(
      modelsRes.headers.get("x-raven-version"),
      modelsRes.headers.get("x-raven-capabilities"),
    );

    const json = (await modelsRes.json()) as unknown;
    const rawList =
      isRecord(json) && Array.isArray(json.data) ? json.data : Array.isArray(json) ? json : null;
    if (!rawList) {
      return {
        ok: false,
        status: modelsRes.status,
        isAuthError: false,
        error: "Invalid /v1/models catalog payload",
      };
    }
    const models: CatalogModel[] = rawList.filter(
      (item): item is CatalogModel =>
        isRecord(item) && typeof item.id === "string" && item.id.length > 0,
    );

    // Fallback to /health header if /v1/models omitted version/capabilities
    if (!capabilities.server_version && capabilities.decompress.length === 0) {
      try {
        const healthRes = await fetchImpl(`${opts.url}/health`, {
          method: "GET",
          headers: { Accept: "application/json" },
          redirect: "manual",
          signal: controller.signal,
        });
        if (healthRes.ok) {
          capabilities = parseCapabilitiesHeader(
            healthRes.headers.get("x-raven-version"),
            healthRes.headers.get("x-raven-capabilities"),
          );
        }
        await healthRes.body?.cancel().catch(() => undefined);
      } catch {
        // Legacy or custom proxy without /health — stay conservatively plaintext
      }
    }

    return {
      ok: true,
      models,
      capabilities,
      latencyMs: Math.max(0, now() - startedAt),
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: null,
      isAuthError: false,
      error: redactUpstreamText(rawMsg, [opts.apiKey]).slice(0, 256),
    };
  } finally {
    clearTimeout(timer);
  }
}
