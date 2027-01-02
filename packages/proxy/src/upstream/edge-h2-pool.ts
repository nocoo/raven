import http2 from "node:http2";
import type { Readable } from "node:stream";
import type tls from "node:tls";
import { createGunzip, createInflate } from "node:zlib";

const DEFAULT_PING_INTERVAL_MS = 25_000;
const DEFAULT_PING_TIMEOUT_MS = 5_000;
const DEFAULT_IDLE_CLOSE_MS = 15 * 60 * 1000;
const DEFAULT_H1_FALLBACK_TTL_MS = 10 * 60 * 1000;

const FORBIDDEN_H2_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "host",
]);

const RETRYABLE_STALE_SESSION_CODES = new Set([
  "ERR_HTTP2_INVALID_SESSION",
  "ERR_HTTP2_SESSION_CLOSED",
  "ERR_HTTP2_GOAWAY_SESSION",
  "ERR_HTTP2_OUT_OF_STREAMS",
]);

export interface H2PingSample {
  ok: boolean;
  rttMs?: number;
  error?: string;
}

export type H2PingSampleListener = (origin: string, sample: H2PingSample) => void;

export interface EdgeHttp2PoolOptions {
  pingIntervalMs?: number;
  pingTimeoutMs?: number;
  idleCloseMs?: number;
  h1FallbackTtlMs?: number;
  rejectUnauthorized?: boolean;
  onPingSample?: H2PingSampleListener;
  now?: () => number;
}

interface ManagedH2Session {
  origin: string;
  session: http2.ClientHttp2Session;
  pingTimer: ReturnType<typeof setInterval> | null;
  pingTimeoutTimer: ReturnType<typeof setTimeout> | null;
  activeStreams: number;
  lastActivityAt: number;
  dead: boolean;
}

export interface H2RequestOutcome {
  ok: true;
  response: Response;
  handle: {
    release: () => void;
    isTimedOut: () => boolean;
    isCancelled: () => boolean;
  };
}

export interface H2RequestError {
  ok: false;
  fallbackToH1?: boolean;
  preSendConnectFailure: boolean;
  timedOut: boolean;
  cancelled: boolean;
  error: Error;
}

export type H2AttemptResult = H2RequestOutcome | H2RequestError;

function isH2UnsupportedError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  const msg = err.message.toLowerCase();
  return (
    code.includes("NO_APPLICATION_PROTOCOL") ||
    msg.includes("no_application_protocol") ||
    msg.includes("alpn")
  );
}

function isRetryableStaleSessionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  return RETRYABLE_STALE_SESSION_CODES.has(code);
}

function h2HeadersToHeaders(raw: http2.IncomingHttpHeaders): Headers {
  const out = new Headers();
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith(":") || v === undefined) continue;
    if (Array.isArray(v)) {
      for (const item of v) out.append(k, item);
    } else {
      out.set(k, String(v));
    }
  }
  return out;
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

export class EdgeHttp2Pool {
  private readonly sessions = new Map<string, ManagedH2Session>();
  private readonly pendingConnects = new Map<string, Promise<ManagedH2Session>>();
  private readonly h1FallbackUntil = new Map<string, number>();
  private readonly pingListeners = new Set<H2PingSampleListener>();
  private readonly pingIntervalMs: number;
  private readonly pingTimeoutMs: number;
  private readonly idleCloseMs: number;
  private readonly h1FallbackTtlMs: number;
  private readonly rejectUnauthorized: boolean;
  private readonly now: () => number;

  constructor(opts: EdgeHttp2PoolOptions = {}) {
    this.pingIntervalMs = opts.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
    this.pingTimeoutMs = opts.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS;
    this.idleCloseMs = opts.idleCloseMs ?? DEFAULT_IDLE_CLOSE_MS;
    this.h1FallbackTtlMs = opts.h1FallbackTtlMs ?? DEFAULT_H1_FALLBACK_TTL_MS;
    this.rejectUnauthorized = opts.rejectUnauthorized ?? true;
    this.now = opts.now ?? Date.now;
    if (opts.onPingSample) this.pingListeners.add(opts.onPingSample);
  }

  subscribePing(listener: H2PingSampleListener): () => void {
    this.pingListeners.add(listener);
    return () => {
      this.pingListeners.delete(listener);
    };
  }

  private emitPingSample(origin: string, sample: H2PingSample): void {
    for (const listener of this.pingListeners) {
      try {
        listener(origin, sample);
      } catch {
        // Isolate listener failures from transport keepalive
      }
    }
  }

  get activeSessionCount(): number {
    return this.sessions.size;
  }

  isH1Fallback(origin: string): boolean {
    const until = this.h1FallbackUntil.get(origin);
    if (until === undefined) return false;
    if (this.now() >= until) {
      this.h1FallbackUntil.delete(origin);
      return false;
    }
    return true;
  }

  markH1Fallback(origin: string): void {
    this.h1FallbackUntil.set(origin, this.now() + this.h1FallbackTtlMs);
  }

  private clearTimers(entry: ManagedH2Session): void {
    if (entry.pingTimer !== null) {
      clearInterval(entry.pingTimer);
      entry.pingTimer = null;
    }
    if (entry.pingTimeoutTimer !== null) {
      clearTimeout(entry.pingTimeoutTimer);
      entry.pingTimeoutTimer = null;
    }
  }

  private retireEntry(entry: ManagedH2Session, destroy: boolean): void {
    entry.dead = true;
    this.clearTimers(entry);
    if (this.sessions.get(entry.origin) === entry) {
      this.sessions.delete(entry.origin);
    }
    if (destroy) {
      if (!entry.session.destroyed) entry.session.destroy();
    } else if (!entry.session.closed && !entry.session.destroyed) {
      entry.session.close();
    }
  }

  private isUsable(entry: ManagedH2Session | undefined): entry is ManagedH2Session {
    return Boolean(entry && !entry.dead && !entry.session.closed && !entry.session.destroyed);
  }

  private startKeepalive(entry: ManagedH2Session): void {
    if (this.pingIntervalMs <= 0) return;
    entry.pingTimer = setInterval(() => {
      if (!this.isUsable(entry)) {
        this.retireEntry(entry, false);
        return;
      }
      if (
        entry.activeStreams === 0 &&
        this.idleCloseMs > 0 &&
        this.now() - entry.lastActivityAt >= this.idleCloseMs
      ) {
        this.retireEntry(entry, false);
        return;
      }
      if (entry.pingTimeoutTimer !== null) return;
      const pingSentAt = performance.now();
      entry.pingTimeoutTimer = setTimeout(() => {
        entry.pingTimeoutTimer = null;
        this.emitPingSample(entry.origin, { ok: false, error: "HTTP/2 PING timeout" });
        this.retireEntry(entry, true);
      }, this.pingTimeoutMs);
      entry.pingTimeoutTimer.unref?.();

      try {
        const queued = entry.session.ping((err, duration) => {
          if (entry.pingTimeoutTimer !== null) {
            clearTimeout(entry.pingTimeoutTimer);
            entry.pingTimeoutTimer = null;
          }
          if (err) {
            this.emitPingSample(entry.origin, { ok: false, error: err.message });
            this.retireEntry(entry, true);
          } else {
            const measured =
              typeof duration === "number" && Number.isFinite(duration) && duration >= 0
                ? duration
                : Math.round(performance.now() - pingSentAt);
            this.emitPingSample(entry.origin, {
              ok: true,
              rttMs: Math.max(1, Math.round(measured)),
            });
          }
        });
        if (!queued) {
          if (entry.pingTimeoutTimer !== null) {
            clearTimeout(entry.pingTimeoutTimer);
            entry.pingTimeoutTimer = null;
          }
          this.emitPingSample(entry.origin, { ok: false, error: "HTTP/2 PING not queued" });
          this.retireEntry(entry, true);
        }
      } catch (err) {
        this.emitPingSample(entry.origin, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
        this.retireEntry(entry, true);
      }
    }, this.pingIntervalMs);
    entry.pingTimer.unref?.();
  }

  private connectOrigin(origin: string): Promise<ManagedH2Session> {
    const existing = this.pendingConnects.get(origin);
    if (existing) return existing;

    const promise = new Promise<ManagedH2Session>((resolve, reject) => {
      let settled = false;
      const session = http2.connect(origin, {
        rejectUnauthorized: this.rejectUnauthorized,
      });

      const entry: ManagedH2Session = {
        origin,
        session,
        pingTimer: null,
        pingTimeoutTimer: null,
        activeStreams: 0,
        lastActivityAt: this.now(),
        dead: false,
      };

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        entry.dead = true;
        this.clearTimers(entry);
        if (!session.destroyed) session.destroy();
        reject(err);
      };

      session.once("connect", () => {
        const alpn = (session.socket as tls.TLSSocket | null)?.alpnProtocol;
        if (alpn && alpn !== "h2") {
          const err = new Error(`ALPN negotiated "${alpn}" instead of h2`);
          fail(err);
          return;
        }
        if (settled) return;
        settled = true;
        this.sessions.set(origin, entry);
        this.startKeepalive(entry);
        resolve(entry);
      });

      session.on("goaway", () => {
        // Retire from pool for new streams; allow active streams to drain
        entry.dead = true;
        this.clearTimers(entry);
        if (this.sessions.get(origin) === entry) {
          this.sessions.delete(origin);
        }
      });

      session.on("close", () => {
        if (!settled) {
          fail(new Error("HTTP/2 session closed before connect"));
          return;
        }
        entry.dead = true;
        this.clearTimers(entry);
        if (this.sessions.get(origin) === entry) {
          this.sessions.delete(origin);
        }
      });

      session.on("error", (err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        if (!settled) {
          fail(error);
          return;
        }
        this.retireEntry(entry, true);
      });
    }).finally(() => {
      if (this.pendingConnects.get(origin) === promise) {
        this.pendingConnects.delete(origin);
      }
    });

    this.pendingConnects.set(origin, promise);
    return promise;
  }

  private async acquire(
    origin: string,
    waitTimeoutMs: number,
    clientSignal?: AbortSignal,
  ): Promise<
    | { ok: true; entry: ManagedH2Session }
    | { ok: false; fallbackToH1: boolean; timedOut: boolean; cancelled: boolean; error: Error }
  > {
    const cached = this.sessions.get(origin);
    if (this.isUsable(cached)) {
      cached.lastActivityAt = this.now();
      return { ok: true, entry: cached };
    }
    if (cached) this.retireEntry(cached, false);

    if (clientSignal?.aborted) {
      return {
        ok: false,
        fallbackToH1: false,
        timedOut: false,
        cancelled: true,
        error: new Error("Request cancelled by client"),
      };
    }

    const connectPromise = this.connectOrigin(origin);
    return await new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(
        () => {
          if (done) return;
          done = true;
          clientSignal?.removeEventListener("abort", onAbort);
          resolve({
            ok: false,
            fallbackToH1: false,
            timedOut: true,
            cancelled: false,
            error: new DOMException("Upstream connect timeout", "TimeoutError"),
          });
        },
        Math.max(1, waitTimeoutMs),
      );
      timer.unref?.();

      const onAbort = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({
          ok: false,
          fallbackToH1: false,
          timedOut: false,
          cancelled: true,
          error: new Error("Request cancelled by client"),
        });
      };
      clientSignal?.addEventListener("abort", onAbort, { once: true });

      connectPromise.then(
        (entry) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          clientSignal?.removeEventListener("abort", onAbort);
          entry.lastActivityAt = this.now();
          resolve({ ok: true, entry });
        },
        (err: unknown) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          clientSignal?.removeEventListener("abort", onAbort);
          const error = err instanceof Error ? err : new Error(String(err));
          const fallbackToH1 = isH2UnsupportedError(error);
          if (fallbackToH1) this.markH1Fallback(origin);
          resolve({
            ok: false,
            fallbackToH1,
            timedOut: false,
            cancelled: false,
            error,
          });
        },
      );
    });
  }

  async request(opts: {
    url: string;
    method: "POST" | "GET";
    headers: Headers;
    body?: Uint8Array;
    connectTimeoutMs: number;
    deadlineMs: number;
    clientSignal?: AbortSignal;
  }): Promise<H2AttemptResult> {
    const parsed = new URL(opts.url);
    if (parsed.protocol !== "https:" || this.isH1Fallback(parsed.origin)) {
      return {
        ok: false,
        fallbackToH1: true,
        preSendConnectFailure: true,
        timedOut: false,
        cancelled: false,
        error: new Error("HTTP/2 not applicable for origin"),
      };
    }

    const hasSeparateConnectTimeout = opts.connectTimeoutMs < opts.deadlineMs;
    const connectBudget = hasSeparateConnectTimeout ? opts.connectTimeoutMs : opts.deadlineMs;
    for (let connectTry = 0; connectTry < 2; connectTry++) {
      const acquired = await this.acquire(parsed.origin, connectBudget, opts.clientSignal);
      if (!acquired.ok) {
        const isDeadlineTimeout = acquired.timedOut && !hasSeparateConnectTimeout;
        return {
          ok: false,
          ...(acquired.fallbackToH1 ? { fallbackToH1: true } : {}),
          preSendConnectFailure: !acquired.cancelled && !isDeadlineTimeout,
          timedOut: acquired.timedOut,
          cancelled: acquired.cancelled,
          error: acquired.error,
        };
      }

      const entry = acquired.entry;
      const h2Headers: http2.OutgoingHttpHeaders = {
        ":method": opts.method,
        ":path": `${parsed.pathname}${parsed.search}`,
      };
      opts.headers.forEach((v, k) => {
        const lower = k.toLowerCase();
        if (!FORBIDDEN_H2_HEADERS.has(lower) && !lower.startsWith(":")) {
          h2Headers[lower] = v;
        }
      });
      const bodyBytes = opts.body ?? new Uint8Array(0);
      if (opts.method !== "GET") {
        h2Headers["content-length"] = String(bodyBytes.byteLength);
      }

      let stream: http2.ClientHttp2Stream;
      try {
        stream = entry.session.request(h2Headers);
      } catch (err) {
        this.retireEntry(entry, true);
        if (connectTry === 0 && isRetryableStaleSessionError(err)) {
          continue;
        }
        return {
          ok: false,
          preSendConnectFailure: true,
          timedOut: false,
          cancelled: false,
          error: err instanceof Error ? err : new Error(String(err)),
        };
      }

      return await this.runStream(
        entry,
        stream,
        opts.method,
        bodyBytes,
        opts.deadlineMs,
        opts.clientSignal,
      );
    }

    return {
      ok: false,
      preSendConnectFailure: true,
      timedOut: false,
      cancelled: false,
      error: new Error("HTTP/2 session unavailable"),
    };
  }

  private runStream(
    entry: ManagedH2Session,
    stream: http2.ClientHttp2Stream,
    method: "POST" | "GET",
    bodyBytes: Uint8Array,
    deadlineMs: number,
    clientSignal?: AbortSignal,
  ): Promise<H2AttemptResult> {
    entry.activeStreams++;
    entry.lastActivityAt = this.now();

    return new Promise<H2AttemptResult>((resolve) => {
      let settled = false;
      let deadlineTimedOut = false;
      let cancelled = false;
      let released = false;
      let streamClosed = false;
      let activeStream: Readable | null = null;
      let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

      const onStreamFinish = () => {
        if (streamClosed) return;
        streamClosed = true;
        entry.activeStreams = Math.max(0, entry.activeStreams - 1);
        entry.lastActivityAt = this.now();
      };
      stream.once("close", onStreamFinish);

      const release = () => {
        if (released) return;
        released = true;
        if (deadlineTimer !== null) {
          clearTimeout(deadlineTimer);
          deadlineTimer = null;
        }
        clientSignal?.removeEventListener("abort", onClientAbort);
      };

      const cancelStream = (err: Error) => {
        if (activeStream && activeStream !== stream && !activeStream.destroyed) {
          activeStream.destroy(err);
        }
        if (!stream.destroyed) {
          try {
            stream.close(http2.constants.NGHTTP2_CANCEL);
          } catch {
            stream.destroy(err);
          }
        }
      };

      const onClientAbort = () => {
        cancelled = true;
        cancelStream(new Error("Request cancelled by client"));
      };
      clientSignal?.addEventListener("abort", onClientAbort, { once: true });

      deadlineTimer = setTimeout(
        () => {
          deadlineTimedOut = true;
          cancelStream(new DOMException("Upstream request deadline exceeded", "TimeoutError"));
        },
        Math.max(1, deadlineMs),
      );
      deadlineTimer.unref?.();

      stream.on("response", (rawHeaders) => {
        if (settled) {
          stream.resume();
          return;
        }
        settled = true;
        const status = Number(rawHeaders[":status"] ?? 502);
        const respHeaders = h2HeadersToHeaders(rawHeaders);
        const enc = respHeaders.get("content-encoding")?.trim().toLowerCase() ?? "";
        let bodySource: Readable = stream;

        if (status !== 204 && status !== 304) {
          if (enc === "gzip" || enc === "x-gzip" || enc === "deflate") {
            const decompressor = enc === "deflate" ? createInflate() : createGunzip();
            let endedNormally = false;
            stream.on("end", () => {
              endedNormally = true;
            });
            stream.on("error", (err) => {
              if (!decompressor.destroyed) decompressor.destroy(err);
            });
            stream.on("close", () => {
              if (!endedNormally && !decompressor.destroyed) {
                decompressor.destroy(new Error("Upstream compressed response closed prematurely"));
              }
            });
            decompressor.on("error", () => {
              stream.unpipe(decompressor);
              if (!stream.destroyed) stream.destroy();
            });
            stream.pipe(decompressor);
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
                if (bodySource !== stream && !bodySource.destroyed) {
                  stream.unpipe(bodySource as unknown as NodeJS.WritableStream);
                  bodySource.destroy();
                }
                if (!stream.destroyed) {
                  try {
                    stream.close(http2.constants.NGHTTP2_CANCEL);
                  } catch {
                    stream.destroy();
                  }
                }
              });

        const response = new Response(webBody, { status, headers: respHeaders });
        resolve({
          ok: true,
          response,
          handle: {
            release,
            isTimedOut: () => deadlineTimedOut,
            isCancelled: () => cancelled || Boolean(clientSignal?.aborted),
          },
        });
      });

      stream.on("error", (err) => {
        onStreamFinish();
        if (settled) return;
        settled = true;
        release();
        const error = err instanceof Error ? err : new Error(String(err));
        resolve({
          ok: false,
          preSendConnectFailure: false,
          timedOut: deadlineTimedOut,
          cancelled: cancelled || Boolean(clientSignal?.aborted),
          error,
        });
      });

      stream.on("close", () => {
        if (settled) return;
        settled = true;
        release();
        const error = cancelled
          ? new Error("Request cancelled by client")
          : deadlineTimedOut
            ? new DOMException("Upstream request deadline exceeded", "TimeoutError")
            : new Error(`HTTP/2 stream closed before response (rst=${stream.rstCode})`);
        resolve({
          ok: false,
          preSendConnectFailure: false,
          timedOut: deadlineTimedOut,
          cancelled: cancelled || Boolean(clientSignal?.aborted),
          error,
        });
      });

      if (method !== "GET" && bodyBytes.byteLength > 0) {
        stream.end(Buffer.from(bodyBytes.buffer, bodyBytes.byteOffset, bodyBytes.byteLength));
      } else {
        stream.end();
      }
    });
  }

  closeAll(): void {
    for (const entry of [...this.sessions.values()]) {
      this.retireEntry(entry, true);
    }
    this.sessions.clear();
    this.pendingConnects.clear();
    this.h1FallbackUntil.clear();
  }
}
