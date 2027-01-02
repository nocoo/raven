import { extractErrorDetails } from "../lib/error";
import { logEmitter } from "../util/logger";
import type { RequestContext } from "./context";

export function upstreamLog(ctx: RequestContext): Record<string, unknown> {
  return {
    ...(ctx.upstreamProtocol ? { upstreamFormat: ctx.upstreamProtocol, upstream: "copilot" } : {}),
    ...(ctx.requestedModel ? { model: ctx.requestedModel } : {}),
  };
}

export function requestIdentity(ctx: RequestContext): Record<string, unknown> {
  return {
    path: ctx.path,
    format: ctx.format,
    stream: ctx.stream,
    accountName: ctx.accountName,
    apiKeyId: ctx.keyId,
    clientIP: ctx.clientIP ?? null,
    peerIP: ctx.peerIP ?? null,
    ipSource: ctx.ipSource ?? null,
    sessionId: ctx.sessionId,
    clientName: ctx.clientName,
    clientVersion: ctx.clientVersion,
    ...(ctx.inboundCodec != null ? { codec: ctx.inboundCodec } : {}),
    ...(ctx.inboundPlainBytes != null ? { plainBytes: ctx.inboundPlainBytes } : {}),
    ...(ctx.inboundWireBytes != null ? { wireBytes: ctx.inboundWireBytes } : {}),
  };
}

export function logRequestStart(
  ctx: RequestContext,
  model: string,
  extras: Record<string, unknown> = {},
  method = "POST",
): void {
  if (ctx.emitLogs === false) return;
  logEmitter.emitLog({
    ts: Date.now(),
    level: "info",
    type: "request_start",
    requestId: ctx.requestId,
    msg: `${method} ${ctx.path}${model ? ` ${model}` : ""}`,
    data: { ...requestIdentity(ctx), model, ...extras },
  });
}

export function logRequestSuccess(
  ctx: RequestContext,
  msg: string,
  extras: Record<string, unknown> = {},
): void {
  const data = {
    ...requestIdentity(ctx),
    ...upstreamLog(ctx),
    status: "success",
    statusCode: 200,
    latencyMs: Math.round(performance.now() - ctx.startTime),
    ttftMs: null,
    processingMs: null,
    ...extras,
  };
  ctx.onComplete?.({ level: "info", msg, data });
  if (ctx.emitLogs === false) return;
  logEmitter.emitLog({
    ts: Date.now(),
    level: "info",
    type: "request_end",
    requestId: ctx.requestId,
    msg,
    data,
  });
}

export function logRequestError(
  ctx: RequestContext,
  error: unknown,
  extras: Record<string, unknown> = {},
): void {
  const { errorDetail, upstreamStatus, statusCode } = extractErrorDetails(error);
  const msg = `${statusCode} ${ctx.format}`;
  const data = {
    ...requestIdentity(ctx),
    ...extras,
    ...upstreamLog(ctx),
    status: "error",
    statusCode,
    upstreamStatus,
    error: errorDetail,
    latencyMs: Math.round(performance.now() - ctx.startTime),
    ttftMs: null,
    processingMs: null,
  };
  ctx.onComplete?.({ level: "error", msg, data });
  if (ctx.emitLogs === false) return;
  logEmitter.emitLog({
    ts: Date.now(),
    level: "error",
    type: "request_end",
    requestId: ctx.requestId,
    msg,
    data,
  });
}
