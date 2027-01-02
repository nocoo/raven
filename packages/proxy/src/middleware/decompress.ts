import type { Transform } from "node:stream";
import { createGunzip, createInflate, createZstdDecompress } from "node:zlib";
import { createMiddleware } from "hono/factory";

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024;
const SUPPORTED_ENCODINGS = new Set(["gzip", "x-gzip", "deflate", "zstd"]);
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);

export function resolveMaxBodyBytes(explicit?: number): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) {
    return Math.floor(explicit);
  }
  const envRaw = Number.parseInt(process.env.RAVEN_MAX_BODY_BYTES ?? "", 10);
  if (Number.isFinite(envRaw) && envRaw > 0) {
    return envRaw;
  }
  return DEFAULT_MAX_BODY_BYTES;
}

export interface DecompressOptions {
  maxBodyBytes?: number;
}

class BodyTooLargeError extends Error {
  constructor() {
    super("Decompressed request body exceeds maximum allowed size");
  }
}

function createDecompressor(encoding: string): Transform {
  if (encoding === "gzip" || encoding === "x-gzip") return createGunzip();
  if (encoding === "deflate") return createInflate();
  return createZstdDecompress();
}

export async function streamDecompress(
  stream: ReadableStream<Uint8Array>,
  encoding: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ decoded: Uint8Array; wireBytes: number }> {
  const transform = createDecompressor(encoding);
  const chunks: Uint8Array[] = [];
  let decodedTotal = 0;
  let wireBytes = 0;

  return await new Promise<{ decoded: Uint8Array; wireBytes: number }>((resolve, reject) => {
    let settled = false;
    const reader = stream.getReader();

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      transform.destroy();
      reader.cancel().catch(() => {});
      reject(err);
    };

    const onAbort = () => fail(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    transform.on("data", (chunk: Buffer) => {
      if (settled) return;
      decodedTotal += chunk.byteLength;
      if (decodedTotal > maxBytes) {
        fail(new BodyTooLargeError());
        return;
      }
      chunks.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    });

    transform.on("error", (err: Error) => fail(err));
    transform.on("end", () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      const out = new Uint8Array(decodedTotal);
      let offset = 0;
      for (const part of chunks) {
        out.set(part, offset);
        offset += part.byteLength;
      }
      resolve({ decoded: out, wireBytes });
    });

    (async () => {
      try {
        while (!settled) {
          const { done, value } = await reader.read();
          if (done) {
            transform.end();
            break;
          }
          if (!value || value.byteLength === 0) continue;
          wireBytes += value.byteLength;
          if (!transform.write(value)) {
            await new Promise<void>((res) => transform.once("drain", res));
          }
        }
      } catch (err) {
        fail(err);
      }
    })();
  });
}

export function decompressMiddleware(opts: DecompressOptions = {}) {
  const maxBodyBytes = resolveMaxBodyBytes(opts.maxBodyBytes);

  return createMiddleware(async (c, next) => {
    if (!BODY_METHODS.has(c.req.method.toUpperCase())) {
      await next();
      return;
    }

    const rawEnc = c.req.header("content-encoding");
    if (!rawEnc || !rawEnc.trim()) {
      c.set("originalContentEncoding", null);
      await next();
      return;
    }

    const normalized = rawEnc.trim().toLowerCase();
    if (normalized === "identity") {
      c.set("originalContentEncoding", "identity");
      await next();
      return;
    }
    if (normalized.includes(",") || !SUPPORTED_ENCODINGS.has(normalized)) {
      c.header("X-Raven-Pre-Dispatch", "1");
      return c.json(
        {
          error: {
            type: "unsupported_media_type",
            message: `Unsupported Content-Encoding: ${rawEnc}`,
          },
        },
        415,
      );
    }

    const bodyStream = c.req.raw.body;
    if (!bodyStream) {
      c.set("originalContentEncoding", normalized);
      await next();
      return;
    }

    try {
      const { decoded, wireBytes } = await streamDecompress(
        bodyStream,
        normalized,
        maxBodyBytes,
        c.req.raw.signal,
      );
      const headers = new Headers(c.req.raw.headers);
      headers.delete("content-encoding");
      headers.delete("content-length");
      const nextReq = new Request(c.req.raw.url, {
        method: c.req.raw.method,
        headers,
        body: decoded as BodyInit,
        signal: c.req.raw.signal,
      });
      Object.defineProperty(c.req, "raw", { value: nextReq, configurable: true });
      c.set("originalContentEncoding", normalized);
      c.set("inboundCodec", normalized);
      c.set("inboundWireBytes", wireBytes);
      c.set("inboundPlainBytes", decoded.byteLength);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        c.header("X-Raven-Pre-Dispatch", "1");
        return c.json({ error: { type: "payload_too_large", message: err.message } }, 413);
      }
      if (c.req.raw.signal.aborted) {
        return new Response(
          JSON.stringify({ error: { type: "request_aborted", message: "Request aborted" } }),
          { status: 499, headers: { "Content-Type": "application/json" } },
        );
      }
      c.header("X-Raven-Pre-Dispatch", "1");
      return c.json(
        {
          error: {
            type: "invalid_request_error",
            message: `Invalid ${normalized} request body`,
          },
        },
        400,
      );
    }

    await next();
  });
}
