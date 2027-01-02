import http from "node:http";
import https from "node:https";
import type { Readable } from "node:stream";
import type tls from "node:tls";
import { createGunzip, createInflate } from "node:zlib";
import type { CatalogModel } from "../core/api-types";
import type { EdgeCompressionMode } from "../db/edge";
import { parseCapabilitiesHeader, selectWireCodec } from "../edge/catalog";
import type { EdgeSendSnapshot, OriginCapabilities } from "../edge/types";
import { redactUpstreamText } from "../lib/redact";
import { RAVEN_VERSION } from "../lib/version";
import { encodeCasEnvelope } from "../protocols/cas/codec";
import { isRecord } from "../protocols/shared";
import { EdgeHttp2Pool, type H2PingSampleListener } from "./edge-h2-pool";

export { EdgeHttp2Pool, type H2PingSampleListener };

const defaultEdgeH2Pool = new EdgeHttp2Pool();

export function closeEdgeHttp2Pool(): void {
  defaultEdgeH2Pool.closeAll();
}

export function subscribeEdgeHttp2Ping(listener: H2PingSampleListener): () => void {
  return defaultEdgeH2Pool.subscribePing(listener);
}

const MAX_KNOWN_HASHES = 16_384;
const KNOWN_HASH_TTL_MS = 6 * 60 * 60 * 1000;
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
  userAgent?: string | null;
  anthropicVersion: string | null;
  anthropicBeta: string | null;
  inboundHop: number;
  isStream: boolean;
  isConversationalJson: boolean;
  isNativeRaw: boolean;
  allowRollbackPlaintextRetry?: boolean;
  compressionMode: EdgeCompressionMode;
  connectTimeoutMs?: number;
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
  routeUrl?: string;
}

export type EdgeSendResult =
  | {
      kind: "response";
      status: number;
      headers: Headers;
      response: Response;
      releaseTransport: () => void;
      isTimedOut: () => boolean;
      isCancelled: () => boolean;
      metrics: EdgeSendMetrics;
    }
  | {
      kind: "buffered";
      status: number;
      headers: Headers;
      body: Uint8Array;
      preDispatch: boolean;
      retryAfter: string | null;
      semanticError?: string | null;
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
  h2Pool?: EdgeHttp2Pool;
  knownHashes?: OriginKnownHashCache;
  onLegacyRollback?: (originId: string, revision: number) => void;
  onRouteFailure?: (originId: string, routeUrl: string, errorMessage: string) => void;
  detectNativeError?: (bytes: Uint8Array) => string | null;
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
  const ua = req.userAgent?.replace(/[\r\n]+/g, " ").trim();
  headers.set("User-Agent", ua || `raven-edge/${RAVEN_VERSION}`);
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

interface AttemptHandle {
  release: () => void;
  isTimedOut: () => boolean;
  isCancelled: () => boolean;
}

type ExecuteAttemptResult =
  | { ok: true; response: Response; handle: AttemptHandle }
  | {
      ok: false;
      preSendConnectFailure: boolean;
      timedOut: boolean;
      cancelled: boolean;
      error: Error;
    };

function parseNoProxyEntry(rawEntry: string): { host: string; port: string | null } | null {
  const entry = rawEntry.trim().toLowerCase();
  if (!entry) return null;
  if (entry === "*") return { host: "*", port: null };
  if (entry.startsWith("[")) {
    const closeIdx = entry.indexOf("]");
    if (closeIdx < 0) return null;
    const host = entry.slice(1, closeIdx);
    const rest = entry.slice(closeIdx + 1);
    const port = rest.startsWith(":") && /^\d+$/.test(rest.slice(1)) ? rest.slice(1) : null;
    return host ? { host, port } : null;
  }
  const firstColon = entry.indexOf(":");
  const lastColon = entry.lastIndexOf(":");
  // Single colon with numeric suffix is host:port; multiple colons is an unbracketed IPv6 literal
  if (firstColon > 0 && firstColon === lastColon && /^\d+$/.test(entry.slice(lastColon + 1))) {
    return { host: entry.slice(0, lastColon), port: entry.slice(lastColon + 1) };
  }
  return { host: entry, port: null };
}

function hostMatchesNoProxy(hostname: string, effectivePort: string, noProxyRaw: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  for (const rawEntry of noProxyRaw.split(",")) {
    const parsed = parseNoProxyEntry(rawEntry);
    if (!parsed) continue;
    if (parsed.host === "*") return true;
    if (parsed.port !== null && parsed.port !== effectivePort) continue;
    if (parsed.host.startsWith(".")) {
      const suffix = parsed.host.slice(1);
      if (host === suffix || host.endsWith(parsed.host)) return true;
    } else if (host === parsed.host || host.endsWith(`.${parsed.host}`)) {
      return true;
    }
  }
  return false;
}

export function shouldUseProxyForUrl(
  targetUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  const schemeProxy =
    parsed.protocol === "https:"
      ? env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy
      : env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy;
  if (!schemeProxy || !schemeProxy.trim()) return false;
  const effectivePort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  const noProxy = env.NO_PROXY || env.no_proxy || "";
  if (noProxy && hostMatchesNoProxy(parsed.hostname, effectivePort, noProxy)) return false;
  return true;
}

function incomingHeadersToHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else {
      headers.set(k, v);
    }
  }
  return headers;
}

function nodeStreamToWebStream(source: Readable, onCancel: () => void): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      source.on("data", (chunk: Buffer | Uint8Array) => {
        if (closed) return;
        const view =
          chunk instanceof Uint8Array
            ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
            : new Uint8Array(Buffer.from(chunk));
        controller.enqueue(view);
        if ((controller.desiredSize ?? 1) <= 0) {
          source.pause();
        }
      });
      source.on("end", () => {
        if (closed) return;
        closed = true;
        controller.close();
      });
      source.on("error", (err) => {
        if (closed) return;
        closed = true;
        controller.error(err);
      });
      source.on("close", () => {
        if (closed) return;
        closed = true;
        controller.error(new Error("Upstream connection closed prematurely"));
      });
    },
    pull() {
      source.resume();
    },
    cancel() {
      onCancel();
      source.destroy();
    },
  });
}

async function executeDirectHttpAttempt(
  url: string,
  method: "POST" | "GET",
  attempt: EncodedAttempt,
  connectTimeoutMs: number,
  deadlineMs: number,
  clientSignal: AbortSignal | undefined,
): Promise<ExecuteAttemptResult> {
  if (clientSignal?.aborted) {
    return {
      ok: false,
      preSendConnectFailure: false,
      timedOut: false,
      cancelled: true,
      error: new Error("Request cancelled by client"),
    };
  }

  const parsed = new URL(url);
  const isHttps = parsed.protocol === "https:";
  const headersObj: Record<string, string> = {};
  attempt.headers.forEach((v, k) => {
    headersObj[k] = v;
  });
  if (method !== "GET") {
    headersObj["content-length"] = String(attempt.wireBody.byteLength);
  }

  return await new Promise<ExecuteAttemptResult>((resolve) => {
    let settled = false;
    let connected = false;
    let connectTimedOut = false;
    let deadlineTimedOut = false;
    let cancelled = false;
    let released = false;
    let activeRes: http.IncomingMessage | null = null;
    let activeStream: Readable | null = null;

    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

    const clearConnectTimer = () => {
      if (connectTimer !== null) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
    };

    const release = () => {
      if (released) return;
      released = true;
      clearConnectTimer();
      if (deadlineTimer !== null) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
      clientSignal?.removeEventListener("abort", onClientAbort);
    };

    const destroyActive = (err: Error) => {
      req.destroy(err);
      if (activeStream && activeStream !== activeRes) {
        activeStream.destroy(err);
      }
      if (activeRes && !activeRes.destroyed) {
        activeRes.destroy();
      }
    };

    const onClientAbort = () => {
      cancelled = true;
      destroyActive(new Error("Request cancelled by client"));
    };

    clientSignal?.addEventListener("abort", onClientAbort, { once: true });

    const req = (isHttps ? https : http).request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: headersObj,
      },
      (res) => {
        connected = true;
        clearConnectTimer();
        if (settled) {
          res.resume();
          return;
        }
        settled = true;
        activeRes = res;

        const status = res.statusCode ?? 502;
        const respHeaders = incomingHeadersToHeaders(res.headers);
        const enc = respHeaders.get("content-encoding")?.trim().toLowerCase() ?? "";
        let bodySource: Readable = res;
        if (status !== 204 && status !== 304) {
          if (enc === "gzip" || enc === "x-gzip" || enc === "deflate") {
            const decompressor = enc === "deflate" ? createInflate() : createGunzip();
            let resEndedNormally = false;
            res.on("end", () => {
              resEndedNormally = true;
            });
            res.on("error", (err) => {
              if (!decompressor.destroyed) decompressor.destroy(err);
            });
            res.on("aborted", () => {
              if (!decompressor.destroyed) {
                decompressor.destroy(new Error("Upstream compressed response aborted"));
              }
            });
            res.on("close", () => {
              if (!resEndedNormally && !decompressor.destroyed) {
                decompressor.destroy(new Error("Upstream compressed response closed prematurely"));
              }
            });
            decompressor.on("error", () => {
              res.unpipe(decompressor);
              if (!res.destroyed) res.destroy();
            });
            res.pipe(decompressor);
            bodySource = decompressor;
            respHeaders.delete("content-encoding");
            respHeaders.delete("content-length");
          }
        }
        activeStream = bodySource;

        const webBody =
          status === 204 || status === 304
            ? null
            : nodeStreamToWebStream(bodySource, () => {
                if (bodySource !== res && !bodySource.destroyed) {
                  res.unpipe(bodySource as unknown as NodeJS.WritableStream);
                  bodySource.destroy();
                }
                if (!res.destroyed) res.destroy();
              });

        const response = new Response(webBody, { status, headers: respHeaders });
        resolve({
          ok: true,
          response,
          handle: {
            release,
            isTimedOut: () => deadlineTimedOut || connectTimedOut,
            isCancelled: () => cancelled || Boolean(clientSignal?.aborted),
          },
        });
      },
    );

    // Arm a separate connect timeout ONLY when it expires strictly before the request deadline
    if (connectTimeoutMs < deadlineMs) {
      connectTimer = setTimeout(
        () => {
          if (!connected && !deadlineTimedOut) {
            connectTimedOut = true;
            destroyActive(new DOMException("Upstream connect timeout", "TimeoutError"));
          }
        },
        Math.max(1, connectTimeoutMs),
      );
    }

    deadlineTimer = setTimeout(
      () => {
        deadlineTimedOut = true;
        clearConnectTimer();
        destroyActive(new DOMException("Upstream request deadline exceeded", "TimeoutError"));
      },
      Math.max(1, deadlineMs),
    );

    req.on("socket", (sock) => {
      const tlsSock = sock as tls.TLSSocket;
      if (!sock.connecting && (!isHttps || Boolean(tlsSock.encrypted))) {
        connected = true;
        clearConnectTimer();
        return;
      }
      sock.once(isHttps ? "secureConnect" : "connect", () => {
        connected = true;
        clearConnectTimer();
      });
    });

    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      release();
      const error = err instanceof Error ? err : new Error(String(err));
      const isConnectFail =
        !cancelled &&
        !deadlineTimedOut &&
        ((connectTimedOut && !connected) || !connected || isPreSendConnectError(error));
      resolve({
        ok: false,
        preSendConnectFailure: isConnectFail,
        timedOut: deadlineTimedOut || connectTimedOut,
        cancelled,
        error,
      });
    });

    if (method !== "GET" && attempt.wireBody.byteLength > 0) {
      req.end(
        Buffer.from(
          attempt.wireBody.buffer,
          attempt.wireBody.byteOffset,
          attempt.wireBody.byteLength,
        ),
      );
    } else {
      req.end();
    }
  });
}

async function executeFetchAttempt(
  url: string,
  method: "POST" | "GET",
  attempt: EncodedAttempt,
  deadlineMs: number,
  clientSignal: AbortSignal | undefined,
  fetchImpl: EdgeFetchFn,
): Promise<ExecuteAttemptResult> {
  const controller = new AbortController();
  let timedOut = false;
  let cancelled = false;
  let released = false;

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

  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    clientSignal?.removeEventListener("abort", onClientAbort);
  };

  try {
    const init: RequestInit = {
      method,
      headers: attempt.headers,
      redirect: "manual",
      signal: controller.signal,
      ...(method !== "GET" ? { body: attempt.wireBody as BodyInit } : {}),
    };
    const response = await fetchImpl(url, init);
    return {
      ok: true,
      response,
      handle: {
        release,
        isTimedOut: () => timedOut,
        isCancelled: () => cancelled || Boolean(clientSignal?.aborted),
      },
    };
  } catch (err) {
    release();
    const error = err instanceof Error ? err : new Error(String(err));
    return {
      ok: false,
      preSendConnectFailure: !timedOut && !cancelled && isPreSendConnectError(error),
      timedOut,
      cancelled: cancelled || Boolean(clientSignal?.aborted),
      error,
    };
  }
}

export async function sendToRemoteOrigin(
  snapshot: EdgeSendSnapshot,
  req: EdgeOutboundRequest,
  callbacks: EdgeSendCallbacks = {},
): Promise<EdgeSendResult> {
  const now = callbacks.now ?? Date.now;
  const routeUrls = [
    snapshot.url,
    ...(snapshot.alternateUrls ?? []).filter((u) => u && u !== snapshot.url),
  ];
  let routeIdx = 0;
  const plainBytes = req.plainBody.byteLength;
  const fetchImpl = callbacks.fetchImpl ?? defaultFetch;
  const connectTimeoutMs = req.connectTimeoutMs ?? req.requestDeadlineMs;

  const initialCodec = selectWireCodec({
    transport: "http",
    url: routeUrls[0] ?? snapshot.url,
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
  const deadlineAt = now() + req.requestDeadlineMs;

  while (true) {
    const currentBaseUrl = routeUrls[routeIdx] ?? snapshot.url;
    const targetUrl = `${currentBaseUrl}${req.path}`;
    const useFetch = Boolean(callbacks.fetchImpl) || shouldUseProxyForUrl(targetUrl);
    const hasBackupRoute = routeIdx + 1 < routeUrls.length;
    const startedAt = now();
    const remainingDeadlineMs = deadlineAt - startedAt;
    if (remainingDeadlineMs <= 0) {
      return {
        kind: "transport_error",
        preSendConnectFailure: false,
        timedOut: true,
        cancelled: false,
        error: new DOMException("Upstream request deadline exceeded", "TimeoutError"),
        metrics: {
          codec: currentAttempt.codec,
          plainBytes,
          wireBytes: currentAttempt.wireBody.byteLength,
          casReusedRefs: currentAttempt.casReusedRefs,
          casTotalRefs: currentAttempt.casTotalRefs,
          ttftMs: 0,
          routeUrl: currentBaseUrl,
        },
      };
    }
    const h2Pool = callbacks.h2Pool ?? defaultEdgeH2Pool;
    let res: ExecuteAttemptResult;
    if (useFetch) {
      res = await executeFetchAttempt(
        targetUrl,
        req.method,
        currentAttempt,
        remainingDeadlineMs,
        req.signal,
        fetchImpl,
      );
    } else if (targetUrl.startsWith("https://")) {
      const h2Res = await h2Pool.request({
        url: targetUrl,
        method: req.method,
        headers: currentAttempt.headers,
        body: currentAttempt.wireBody,
        connectTimeoutMs,
        deadlineMs: remainingDeadlineMs,
        ...(req.signal ? { clientSignal: req.signal } : {}),
      });
      if (!h2Res.ok && h2Res.fallbackToH1) {
        res = await executeDirectHttpAttempt(
          targetUrl,
          req.method,
          currentAttempt,
          connectTimeoutMs,
          remainingDeadlineMs,
          req.signal,
        );
      } else {
        res = h2Res;
      }
    } else {
      res = await executeDirectHttpAttempt(
        targetUrl,
        req.method,
        currentAttempt,
        connectTimeoutMs,
        remainingDeadlineMs,
        req.signal,
      );
    }
    const ttftMs = Math.max(0, now() - startedAt);
    const metrics: EdgeSendMetrics = {
      codec: currentAttempt.codec,
      plainBytes,
      wireBytes: currentAttempt.wireBody.byteLength,
      casReusedRefs: currentAttempt.casReusedRefs,
      casTotalRefs: currentAttempt.casTotalRefs,
      ttftMs,
      routeUrl: currentBaseUrl,
    };

    if (!res.ok) {
      if (hasBackupRoute && !req.isNativeRaw && res.preSendConnectFailure && !res.cancelled) {
        callbacks.onRouteFailure?.(snapshot.originId, currentBaseUrl, res.error.message);
        routeIdx++;
        continue;
      }
      return {
        kind: "transport_error",
        preSendConnectFailure: res.preSendConnectFailure,
        timedOut: res.timedOut,
        cancelled: res.cancelled,
        error: res.error,
        metrics,
      };
    }

    const { response, handle } = res;
    if (response.status >= 300 && response.status < 400) {
      handle.release();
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

    // Same-origin alternate route failover for proxy/edge transport errors before reaching origin app
    const isProxyBodyLimit =
      response.status === 413 && response.headers.get("x-raven-pre-dispatch") !== "1";
    const isEdgeOriginUnreachable =
      response.status === 521 ||
      response.status === 522 ||
      response.status === 523 ||
      ((response.status === 502 || response.status === 503) &&
        response.headers.get("x-raven-pre-dispatch") === "1");
    if (hasBackupRoute && !req.isNativeRaw && (isProxyBodyLimit || isEdgeOriginUnreachable)) {
      handle.release();
      await response.body?.cancel().catch(() => undefined);
      callbacks.onRouteFailure?.(
        snapshot.originId,
        currentBaseUrl,
        `Transport route HTTP ${response.status}`,
      );
      routeIdx++;
      continue;
    }

    // 409 cas_miss single zstd fallback
    if (
      response.status === 409 &&
      currentAttempt.codec === "cas-v1+zstd" &&
      !casFallbackUsed &&
      response.headers.get("x-raven-pre-dispatch") === "1" &&
      response.headers.get("x-raven-cas-miss") === "1"
    ) {
      let overflow: boolean;
      let bytes: Uint8Array;
      try {
        const read = await readBoundedBytes(response, MAX_ERROR_INSPECT_BYTES);
        overflow = read.overflow;
        bytes = read.bytes;
      } catch (err) {
        return {
          kind: "transport_error",
          preSendConnectFailure: false,
          timedOut: handle.isTimedOut(),
          cancelled: handle.isCancelled(),
          error: err instanceof Error ? err : new Error(String(err)),
          metrics,
        };
      } finally {
        handle.release();
      }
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

    // 415 rollback self-healing: always invalidate capabilities, replay plaintext only if route permits and pre-dispatch is confirmed
    if (response.status === 415 && currentAttempt.codec !== "none") {
      callbacks.onLegacyRollback?.(snapshot.originId, snapshot.revision);
      const isConfirmedPreDispatch = response.headers.get("x-raven-pre-dispatch") === "1";
      const canReplayPlaintext =
        req.allowRollbackPlaintextRetry === true &&
        !req.isNativeRaw &&
        isConfirmedPreDispatch &&
        !rollbackRetryUsed;
      if (canReplayPlaintext) {
        handle.release();
        await response.body?.cancel().catch(() => undefined);
        rollbackRetryUsed = true;
        currentAttempt = encodeOutboundPayload(req, snapshot, "none", new Set());
        continue;
      }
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
        let rawBytes: Uint8Array;
        try {
          rawBytes = new Uint8Array(await response.arrayBuffer());
        } catch (err) {
          return {
            kind: "transport_error",
            preSendConnectFailure: false,
            timedOut: handle.isTimedOut(),
            cancelled: handle.isCancelled(),
            error: err instanceof Error ? err : new Error(String(err)),
            metrics,
          };
        } finally {
          handle.release();
        }
        const detectedError = callbacks.detectNativeError
          ? callbacks.detectNativeError(rawBytes)
          : isNativeErrorJson(rawBytes)
            ? "Upstream native error"
            : null;
        if (detectedError !== null) {
          const overflow = rawBytes.byteLength > MAX_ERROR_INSPECT_BYTES;
          return {
            kind: "buffered",
            status: response.status,
            headers: filteredHeaders,
            body: sanitizeRemoteErrorBody(rawBytes, overflow, [snapshot.apiKey]),
            preDispatch: false,
            retryAfter: null,
            semanticError: detectedError,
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
          semanticError: null,
          metrics,
        };
      }

      return {
        kind: "response",
        status: response.status,
        headers: filteredHeaders,
        response,
        releaseTransport: handle.release,
        isTimedOut: handle.isTimedOut,
        isCancelled: handle.isCancelled,
        metrics,
      };
    }

    let overflow: boolean;
    let bytes: Uint8Array;
    try {
      const read = await readBoundedBytes(response, MAX_ERROR_INSPECT_BYTES);
      overflow = read.overflow;
      bytes = read.bytes;
    } catch (err) {
      return {
        kind: "transport_error",
        preSendConnectFailure: false,
        timedOut: handle.isTimedOut(),
        cancelled: handle.isCancelled(),
        error: err instanceof Error ? err : new Error(String(err)),
        metrics,
      };
    } finally {
      handle.release();
    }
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
  h2Pool?: EdgeHttp2Pool;
  now?: () => number;
}): Promise<OriginProbeResult> {
  const fetchImpl = opts.fetchImpl ?? defaultFetch;
  const h2Pool = opts.h2Pool ?? defaultEdgeH2Pool;
  const canUseH2 =
    !opts.fetchImpl && !shouldUseProxyForUrl(opts.url) && opts.url.startsWith("https://");
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException("Probe timed out", "TimeoutError")),
    opts.timeoutMs,
  );

  const probeGet = async (
    probeUrl: string,
    headers: Record<string, string>,
  ): Promise<{ response: Response; release: () => void }> => {
    if (canUseH2) {
      const h2Res = await h2Pool.request({
        url: probeUrl,
        method: "GET",
        headers: new Headers(headers),
        connectTimeoutMs: opts.timeoutMs,
        deadlineMs: opts.timeoutMs,
        clientSignal: controller.signal,
      });
      if (h2Res.ok) {
        return { response: h2Res.response, release: h2Res.handle.release };
      }
      if (!h2Res.fallbackToH1) {
        throw h2Res.error;
      }
    }
    const response = await fetchImpl(probeUrl, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: controller.signal,
    });
    return { response, release: () => {} };
  };

  try {
    const modelsCall = await probeGet(`${opts.url}/v1/models`, {
      Authorization: `Bearer ${opts.apiKey}`,
      Accept: "application/json",
      "User-Agent": `raven-edge/${RAVEN_VERSION}`,
      "X-Raven-Hop": "1",
    });
    const modelsRes = modelsCall.response;
    let capabilities: OriginCapabilities;
    let models: CatalogModel[];
    try {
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

      capabilities = parseCapabilitiesHeader(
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
      models = rawList.filter(
        (item): item is CatalogModel =>
          isRecord(item) && typeof item.id === "string" && item.id.length > 0,
      );
    } finally {
      modelsCall.release();
    }

    // Fallback to /health header if /v1/models omitted version/capabilities
    if (!capabilities.server_version && capabilities.decompress.length === 0) {
      try {
        const healthCall = await probeGet(`${opts.url}/health`, {
          Accept: "application/json",
          "User-Agent": `raven-edge/${RAVEN_VERSION}`,
        });
        try {
          if (healthCall.response.ok) {
            capabilities = parseCapabilitiesHeader(
              healthCall.response.headers.get("x-raven-version"),
              healthCall.response.headers.get("x-raven-capabilities"),
            );
          }
          await healthCall.response.body?.cancel().catch(() => undefined);
        } finally {
          healthCall.release();
        }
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
