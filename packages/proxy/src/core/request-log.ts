import { extractErrorDetails } from "../lib/error";
import { logEmitter } from "../util/logger";
import type { RequestRoutingDetails } from "./api-types";
import type { RequestContext } from "./context";

export type { RequestRoutingDetails };

export function routingLog(ctx: RequestContext): Record<string, unknown> {
  const route = ctx.routing;
  if (!route) return {};
  return {
    ...(ctx.upstreamProtocol ? { upstreamFormat: ctx.upstreamProtocol } : {}),
    routing: {
      requested_model: route.requested_model,
      resolved_model: route.resolved_model,
      rule_id: route.rule_id,
      period_id: route.period_id,
      upstream_id: route.upstream.id,
      upstream_name: route.upstream.name,
      quota_window_id: route.quota.window_id,
      multiplier: route.quota.multiplier,
      weighted_tokens: ctx.quotaUsage?.weighted_tokens ?? 0,
      usage_complete: ctx.quotaUsage?.complete ?? true,
      accounting_healthy: ctx.quotaUsage?.healthy ?? true,
      admitted_at: route.quota.captured_at,
      skipped: route.skipped,
      diagnostic: ctx.diagnostic ?? false,
    } satisfies RequestRoutingDetails,
    model: route.requested_model,
    ruleId: route.rule_id,
    upstreamId: route.upstream.id,
    upstream: route.upstream.name,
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
  };
}

export function logRequestStart(
  ctx: RequestContext,
  model: string,
  extras: Record<string, unknown> = {},
  method = "POST",
): void {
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
  logEmitter.emitLog({
    ts: Date.now(),
    level: "info",
    type: "request_end",
    requestId: ctx.requestId,
    msg,
    data: {
      ...requestIdentity(ctx),
      ...routingLog(ctx),
      status: "success",
      statusCode: 200,
      latencyMs: Math.round(performance.now() - ctx.startTime),
      ttftMs: null,
      processingMs: null,
      ...extras,
    },
  });
}

export function logRequestError(
  ctx: RequestContext,
  error: unknown,
  extras: Record<string, unknown> = {},
): void {
  const { errorDetail, upstreamStatus, statusCode } = extractErrorDetails(error);
  logEmitter.emitLog({
    ts: Date.now(),
    level: "error",
    type: "request_end",
    requestId: ctx.requestId,
    msg: `${statusCode} ${ctx.format}`,
    data: {
      ...requestIdentity(ctx),
      ...extras,
      ...routingLog(ctx),
      status: "error",
      statusCode,
      upstreamStatus,
      error: errorDetail,
      latencyMs: Math.round(performance.now() - ctx.startTime),
      ttftMs: null,
      processingMs: null,
    },
  });
}
