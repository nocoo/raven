import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { Socks5BridgeUnavailableError } from "./socks5-bridge";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly type: string = "validation_error",
    public readonly status: 400 | 404 | 409 | 429 | 503 = 400,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const UPSTREAM_PROTOCOL_ERRORS = new Set([
  "ResponsesProtocolError",
  "ResponsesStreamFailedError",
  "SystemoneUpstreamError",
  "CopilotNativeJsonUpstreamError",
  "GeminiUpstreamError",
]);
const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
]);

export class HTTPError extends Error {
  constructor(
    message: string,
    public status: number,
    public responseBody = "",
  ) {
    super(message);
  }

  static async fromResponse(message: string, response: Response): Promise<HTTPError> {
    return new HTTPError(message, response.status, await response.text().catch(() => ""));
  }
}

export class ClientInputError extends Error {
  readonly status = 400 as const;
  readonly type = "invalid_request_error" as const;
  constructor(message: string) {
    super(message);
    this.name = "ClientInputError";
  }
}

export class RequestCancelledError extends Error {
  readonly status = 499 as const;
  readonly type = "request_cancelled" as const;
  constructor(cause?: unknown) {
    super(cause instanceof Error ? cause.message : "The client cancelled the request", { cause });
    this.name = "RequestCancelledError";
  }
}

type LocalTypedError = ClientInputError | ApiError | RequestCancelledError;
const isLocalTypedError = (err: unknown): err is LocalTypedError =>
  err instanceof ClientInputError ||
  err instanceof ApiError ||
  err instanceof RequestCancelledError;

export function normalizeRequestError(error: unknown, signal?: AbortSignal): unknown {
  if (!signal?.aborted) return error;
  if (error !== signal.reason && !(error instanceof Error && error.name === "AbortError"))
    return error;
  if (signal.reason instanceof Error && signal.reason.name === "TimeoutError") return signal.reason;
  return new RequestCancelledError(signal.reason);
}

function nonHttpStatus(error: unknown): number {
  if (error instanceof Error && error.name === "TimeoutError") return 504;
  if (
    (error instanceof Error && UPSTREAM_PROTOCOL_ERRORS.has(error.name)) ||
    error instanceof Socks5BridgeUnavailableError ||
    (error instanceof Error && "code" in error && NETWORK_CODES.has(String(error.code)))
  ) {
    return 502;
  }
  return 500;
}

export function extractErrorDetails(error: unknown) {
  if (isLocalTypedError(error)) {
    return { errorDetail: error.message, upstreamStatus: null, statusCode: error.status };
  }
  const msg = error instanceof Error ? error.message : String(error);
  const upstreamStatus = error instanceof HTTPError ? error.status : null;
  const body = error instanceof HTTPError ? error.responseBody : "";
  return {
    errorDetail: body ? `${msg}: ${body.slice(0, 512)}` : msg,
    upstreamStatus,
    statusCode: upstreamStatus ?? nonHttpStatus(error),
  };
}

export async function forwardError(c: Context, error: unknown) {
  if (isLocalTypedError(error)) {
    return c.json(
      {
        ...(c.req.path.includes("/messages") ? { type: "error" } : {}),
        error: { message: error.message, type: error.type },
      },
      error.status as ContentfulStatusCode,
    );
  }
  const status = error instanceof HTTPError ? error.status : nonHttpStatus(error);
  const message =
    error instanceof HTTPError
      ? error.responseBody || error.message
      : error instanceof Error
        ? error.message
        : String(error);
  return c.json({ error: { message, type: "error" } }, status as ContentfulStatusCode);
}
