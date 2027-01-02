import { createMiddleware } from "hono/factory";
import type { RuntimeMode } from "../lib/version";
import { DEFAULT_MAX_BLOB_BYTES, decodeCasEnvelope } from "../protocols/cas/codec";
import { resolveMaxBodyBytes } from "./decompress";

const DEFAULT_CAS_PER_KEY_BYTES = 128 * 1024 * 1024;
const DEFAULT_CAS_GLOBAL_BYTES = 256 * 1024 * 1024;
const DEFAULT_CAS_TTL_MS = 6 * 60 * 60 * 1000;

interface CasEntry {
  keyId: string;
  bytes: Uint8Array;
  expiresAt: number;
}

export interface CasStoreOptions {
  maxPerKeyBytes?: number;
  maxGlobalBytes?: number;
  ttlMs?: number;
  now?: () => number;
}

export class CasBlobStore {
  private readonly entries = new Map<string, CasEntry>();
  private readonly perKeyBytes = new Map<string, number>();
  private globalBytes = 0;
  private readonly maxPerKeyBytes: number;
  private readonly maxGlobalBytes: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(opts: CasStoreOptions = {}) {
    this.maxPerKeyBytes = opts.maxPerKeyBytes ?? DEFAULT_CAS_PER_KEY_BYTES;
    this.maxGlobalBytes =
      opts.maxGlobalBytes ??
      (Number.parseInt(process.env.RAVEN_CAS_MAX_BYTES ?? "", 10) || DEFAULT_CAS_GLOBAL_BYTES);
    this.ttlMs =
      opts.ttlMs ?? (Number.parseInt(process.env.RAVEN_CAS_TTL_MS ?? "", 10) || DEFAULT_CAS_TTL_MS);
    this.now = opts.now ?? Date.now;
  }

  private compositeKey(keyId: string, hash: string): string {
    return `${keyId}\0${hash}`;
  }

  private removeKey(ck: string): void {
    const existing = this.entries.get(ck);
    if (!existing) return;
    this.entries.delete(ck);
    this.globalBytes -= existing.bytes.byteLength;
    const nextKeyTotal = (this.perKeyBytes.get(existing.keyId) ?? 0) - existing.bytes.byteLength;
    if (nextKeyTotal <= 0) this.perKeyBytes.delete(existing.keyId);
    else this.perKeyBytes.set(existing.keyId, nextKeyTotal);
  }

  peek(keyId: string, hash: string): Uint8Array | undefined {
    const ck = this.compositeKey(keyId, hash);
    const entry = this.entries.get(ck);
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) return undefined;
    return entry.bytes;
  }

  touch(keyId: string, hash: string): void {
    const ck = this.compositeKey(keyId, hash);
    const entry = this.entries.get(ck);
    if (!entry) return;
    const current = this.now();
    if (current >= entry.expiresAt) {
      this.removeKey(ck);
      return;
    }
    this.entries.delete(ck);
    entry.expiresAt = current + this.ttlMs;
    this.entries.set(ck, entry);
  }

  get(keyId: string, hash: string): Uint8Array | undefined {
    const found = this.peek(keyId, hash);
    if (!found) {
      const ck = this.compositeKey(keyId, hash);
      const entry = this.entries.get(ck);
      if (entry && this.now() >= entry.expiresAt) this.removeKey(ck);
      return undefined;
    }
    this.touch(keyId, hash);
    return found;
  }

  put(keyId: string, hash: string, bytes: Uint8Array): void {
    if (bytes.byteLength > this.maxPerKeyBytes || bytes.byteLength > this.maxGlobalBytes) return;
    const ck = this.compositeKey(keyId, hash);
    this.removeKey(ck);
    const current = this.now();
    this.entries.set(ck, { keyId, bytes, expiresAt: current + this.ttlMs });
    this.globalBytes += bytes.byteLength;
    this.perKeyBytes.set(keyId, (this.perKeyBytes.get(keyId) ?? 0) + bytes.byteLength);
    this.evict(keyId, current);
  }

  private evict(keyId: string, current: number): void {
    for (const [ck, entry] of this.entries) {
      if (current >= entry.expiresAt) {
        this.removeKey(ck);
      } else {
        break;
      }
    }
    while ((this.perKeyBytes.get(keyId) ?? 0) > this.maxPerKeyBytes) {
      let dropped = false;
      for (const [ck, entry] of this.entries) {
        if (entry.keyId === keyId) {
          this.removeKey(ck);
          dropped = true;
          break;
        }
      }
      if (!dropped) break;
    }
    while (this.globalBytes > this.maxGlobalBytes && this.entries.size > 0) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.removeKey(oldest);
    }
  }

  get totalBytes(): number {
    return this.globalBytes;
  }
}

export function isConversationalCasPath(path: string): boolean {
  if (
    path === "/v1/chat/completions" ||
    path === "/chat/completions" ||
    path === "/v1/responses" ||
    path === "/v1/messages"
  ) {
    return true;
  }
  return (
    path.startsWith("/v1beta/models/") &&
    (path.endsWith(":generateContent") || path.endsWith(":streamGenerateContent"))
  );
}

export interface CasDecodeMiddlewareOptions {
  runtimeMode: RuntimeMode;
  store?: CasBlobStore;
  maxBodyBytes?: number;
  maxBlobBytes?: number;
}

export function casDecodeMiddleware(opts: CasDecodeMiddlewareOptions) {
  const store = opts.store ?? new CasBlobStore();
  const maxBodyBytes = resolveMaxBodyBytes(opts.maxBodyBytes);
  const maxBlobBytes = opts.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;

  return createMiddleware(async (c, next) => {
    const codec = c.req.header("x-raven-codec")?.trim();
    if (!codec) {
      await next();
      return;
    }

    if (opts.runtimeMode !== "proxy") {
      c.header("X-Raven-Pre-Dispatch", "1");
      return c.json(
        {
          error: {
            type: "codec_not_accepted_on_edge",
            message: "X-Raven-Codec is only accepted on proxy-mode Raven servers",
          },
        },
        400,
      );
    }

    if (codec !== "cas-v1") {
      c.header("X-Raven-Pre-Dispatch", "1");
      return c.json(
        {
          error: {
            type: "unsupported_media_type",
            message: `Unsupported X-Raven-Codec: ${codec}`,
          },
        },
        415,
      );
    }

    const mediaType = (c.req.header("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase();
    if (
      c.req.method.toUpperCase() !== "POST" ||
      !isConversationalCasPath(c.req.path) ||
      c.get("originalContentEncoding") !== "zstd" ||
      mediaType !== "application/json"
    ) {
      c.header("X-Raven-Pre-Dispatch", "1");
      return c.json(
        {
          error: {
            type: "invalid_request_error",
            message: "cas-v1 requires POST conversational JSON compressed with zstd",
          },
        },
        400,
      );
    }

    const expectedSha = c.req.header("x-raven-plain-sha256")?.trim().toLowerCase() ?? "";
    let parsedEnvelope: unknown;
    try {
      parsedEnvelope = await c.req.raw.json();
    } catch {
      c.header("X-Raven-Pre-Dispatch", "1");
      return c.json(
        { error: { type: "invalid_request_error", message: "Invalid CAS envelope JSON" } },
        400,
      );
    }

    const keyId = c.get("keyId") ?? "anonymous";
    const referencedHits = new Set<string>();
    const decoded = decodeCasEnvelope(
      parsedEnvelope,
      expectedSha,
      (h) => {
        const bytes = store.peek(keyId, h);
        if (bytes) referencedHits.add(h);
        return bytes;
      },
      {
        maxBlobBytes,
        maxReassembledBytes: maxBodyBytes,
      },
    );

    if (!decoded.ok) {
      c.header("X-Raven-Pre-Dispatch", "1");
      if (decoded.kind === "miss") {
        c.set("internalTransportBypass", true);
        c.header("X-Raven-Cas-Miss", "1");
        return c.json(
          {
            error: {
              type: "cas_miss",
              message: "One or more CAS blobs not found",
              missing: decoded.missing,
            },
          },
          409,
        );
      }
      const status = decoded.kind === "too_large" ? 413 : 400;
      return c.json(
        {
          error: {
            type: status === 413 ? "payload_too_large" : "invalid_request_error",
            message: decoded.message,
          },
        },
        status,
      );
    }

    for (const hash of referencedHits) {
      store.touch(keyId, hash);
    }
    for (const [hash, blob] of decoded.putBlobs) {
      store.put(keyId, hash, blob);
    }

    const headers = new Headers(c.req.raw.headers);
    headers.set("content-type", "application/json");
    headers.delete("x-raven-codec");
    headers.delete("x-raven-plain-sha256");
    headers.delete("content-length");
    const nextReq = new Request(c.req.raw.url, {
      method: c.req.raw.method,
      headers,
      body: decoded.bytes as BodyInit,
      signal: c.req.raw.signal,
    });
    Object.defineProperty(c.req, "raw", { value: nextReq, configurable: true });
    c.set("inboundCodec", "cas-v1+zstd");
    c.set("inboundPlainBytes", decoded.bytes.byteLength);

    await next();

    if (c.res.status >= 200 && c.res.status < 300) {
      const nextHeaders = new Headers(c.res.headers);
      nextHeaders.set("X-Raven-Cas-Stored", "all");
      c.res = new Response(c.res.body, {
        status: c.res.status,
        statusText: c.res.statusText,
        headers: nextHeaders,
      });
    }
  });
}
