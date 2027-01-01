import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { CatalogModel } from "../core/api-types";
import {
  buildContext,
  type RequestContext,
  type RequestFormat,
  type RequestOutcome,
} from "../core/context";
import {
  logRequestError,
  logRequestStart,
  logRequestSuccess,
  requestIdentity,
} from "../core/request-log";
import { computeSessionKey, extractSessionSignal } from "../edge/scheduler";
import type { EdgeService } from "../edge/service";
import { type EdgeRouteKind, isConversationalRoute, isNativeRoute } from "../edge/types";
import {
  ApiError,
  ClientInputError,
  forwardError,
  HTTPError,
  RequestCancelledError,
} from "../lib/error";
import { state } from "../lib/state";
import { getTokenCount } from "../lib/tokenizer";
import { resolveMaxBodyBytes } from "../middleware/decompress";
import { resolveAgainstCatalog, translateModelName } from "../protocols/anthropic/preprocess";
import type { AnthropicMessagesPayload } from "../protocols/anthropic/types";
import {
  geminiToChat,
  parseGeminiRequest,
  parseGeminiTokenRequest,
} from "../protocols/gemini/request";
import { geminiError } from "../protocols/gemini/response";
import {
  decisionsInputError,
  type ImageEndpoint,
  imagesInputError,
  parseImageEdits,
  parseNativeJson,
  parseSystemoneJson,
  systemoneInputError,
} from "../protocols/native-json";
import { isRecord } from "../protocols/shared";
import { translateToOpenAI } from "../protocols/translate/non-stream-translation";
import type { Model } from "../services/github";
import { type EdgeSendMetrics, sendToRemoteOrigin } from "../upstream/edge-client";
import type { EmbeddingRequest } from "../upstream/types";
import { disableRequestIdleTimeout } from "../util/keepalive";
import { logEmitter } from "../util/logger";
import { type ClientProtocol, dispatch, dispatchEmbedding, type GenerationPayload } from "./index";

export interface EdgeDispatchOptions {
  maxBodyBytes?: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function isJsonContentType(contentType: string | null): boolean {
  if (!contentType) return true;
  const media = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return media === "" || media === "application/json" || media.endsWith("+json");
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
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
        throw new ApiError(
          "Request body exceeds maximum allowed size",
          "payload_too_large",
          413 as 400,
        );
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
  return merged;
}

function routeKindFromProtocol(
  protocol: ClientProtocol,
  imageEndpoint?: ImageEndpoint,
): EdgeRouteKind {
  switch (protocol) {
    case "openai":
      return "chat";
    case "responses":
      return "responses";
    case "anthropic":
      return "anthropic";
    case "gemini":
      return "gemini";
    case "systemone":
      return "systemone";
    case "decisions":
      return "decisions";
    case "images":
      return imageEndpoint === "/v1/images/edits" ? "images_edits" : "images_generations";
  }
}

function formatFromRouteKind(routeKind: EdgeRouteKind): RequestFormat {
  switch (routeKind) {
    case "chat":
    case "embeddings":
      return "openai";
    case "responses":
      return "responses";
    case "anthropic":
      return "anthropic";
    case "gemini":
      return "gemini";
    case "systemone":
      return "systemone";
    case "decisions":
      return "decisions";
    case "images_generations":
    case "images_edits":
      return "images";
  }
}

function protocolFromRouteKind(routeKind: EdgeRouteKind): ClientProtocol {
  switch (routeKind) {
    case "chat":
    case "embeddings":
      return "openai";
    case "responses":
      return "responses";
    case "anthropic":
      return "anthropic";
    case "gemini":
      return "gemini";
    case "systemone":
      return "systemone";
    case "decisions":
      return "decisions";
    case "images_generations":
    case "images_edits":
      return "images";
  }
}

function buildOutboundPlainBody(
  originalBytes: Uint8Array,
  parsedBody: unknown,
  isGroup: boolean,
  routeKind: EdgeRouteKind,
  candidateModel: string,
): Uint8Array {
  if (!isGroup || routeKind === "gemini" || !isRecord(parsedBody)) {
    return originalBytes;
  }
  return textEncoder.encode(JSON.stringify({ ...parsedBody, model: candidateModel }));
}

function buildOutboundPath(
  c: Context,
  routeKind: EdgeRouteKind,
  isGroup: boolean,
  candidateModel: string,
  geminiMethod?: string,
): string {
  const url = new URL(c.req.url);
  if (routeKind === "gemini" && isGroup && geminiMethod) {
    return `/v1beta/models/${encodeURIComponent(candidateModel)}:${geminiMethod}${url.search}`;
  }
  return `${url.pathname}${url.search}`;
}

function createControlledStreamResponse(opts: {
  upstreamBody: ReadableStream<Uint8Array>;
  status: number;
  headers: Headers;
  idleTimeoutMs: number;
  clientSignal: AbortSignal;
  onFinalize: (outcome: { ok: boolean; cancelled: boolean; error?: string }) => void;
}): Response {
  const { upstreamBody, status, headers, idleTimeoutMs, clientSignal, onFinalize } = opts;
  const reader = upstreamBody.getReader();
  let finalized = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearIdle = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const finish = (outcome: { ok: boolean; cancelled: boolean; error?: string }) => {
    if (finalized) return;
    finalized = true;
    clearIdle();
    clientSignal.removeEventListener("abort", onClientAbort);
    onFinalize(outcome);
  };

  const onClientAbort = () => {
    void reader.cancel(clientSignal.reason).catch(() => undefined);
    finish({ ok: false, cancelled: true, error: "Client cancelled stream" });
  };
  if (clientSignal.aborted) {
    void reader.cancel(clientSignal.reason).catch(() => undefined);
    finish({ ok: false, cancelled: true, error: "Client cancelled stream" });
  } else {
    clientSignal.addEventListener("abort", onClientAbort, { once: true });
  }

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (finalized) {
        controller.close();
        return;
      }
      clearIdle();
      let timedOut = false;
      idleTimer = setTimeout(() => {
        timedOut = true;
        void reader.cancel(new Error("Upstream stream idle timeout")).catch(() => undefined);
      }, idleTimeoutMs);

      try {
        const { done, value } = await reader.read();
        clearIdle();
        if (timedOut) {
          finish({ ok: false, cancelled: false, error: "Upstream stream idle timeout" });
          controller.error(new Error("Upstream stream idle timeout"));
          return;
        }
        if (done) {
          finish({ ok: true, cancelled: false });
          controller.close();
          return;
        }
        if (value) controller.enqueue(value);
      } catch (err) {
        clearIdle();
        const cancelled = clientSignal.aborted;
        const msg = err instanceof Error ? err.message : String(err);
        finish({ ok: false, cancelled, error: msg });
        if (cancelled) {
          controller.close();
        } else {
          controller.error(err);
        }
      }
    },
    cancel(reason) {
      void reader.cancel(reason).catch(() => undefined);
      finish({ ok: false, cancelled: true, error: "Downstream cancelled stream" });
    },
  });

  return new Response(stream, { status, headers });
}

function emitEdgeRequestEnd(
  ctx: RequestContext,
  fields: {
    level: "info" | "error";
    msg: string;
    status: string;
    statusCode: number;
    upstreamStatus: number | null;
    originId: string | null;
    codec: string | null;
    plainBytes: number;
    wireBytes: number;
    ttftMs: number | null;
    error?: string;
    extras?: Record<string, unknown>;
  },
): void {
  const latencyMs = Math.round(performance.now() - ctx.startTime);
  logEmitter.emitLog({
    ts: Date.now(),
    level: fields.level,
    type: "request_end",
    requestId: ctx.requestId,
    msg: fields.msg,
    data: {
      ...requestIdentity(ctx),
      ...(fields.extras ?? {}),
      model: ctx.requestedModel ?? "",
      status: fields.status,
      statusCode: fields.statusCode,
      upstreamStatus: fields.upstreamStatus,
      latencyMs,
      ttftMs: fields.ttftMs,
      processingMs: null,
      originId: fields.originId,
      codec: fields.codec,
      plainBytes: fields.plainBytes,
      wireBytes: fields.wireBytes,
      ...(fields.error !== undefined ? { error: fields.error } : {}),
    },
  });
}

async function dispatchThroughEdge(opts: {
  c: Context;
  edgeService: EdgeService;
  routeKind: EdgeRouteKind;
  plainBytes: Uint8Array;
  parsedBody: unknown;
  requestedModel: string;
  stream: boolean;
  localPayload: GenerationPayload | EmbeddingRequest;
  imageEndpoint?: ImageEndpoint;
  geminiMethod?: string;
}): Promise<Response> {
  const {
    c,
    edgeService,
    routeKind,
    plainBytes,
    parsedBody,
    requestedModel,
    stream,
    localPayload,
    imageEndpoint,
    geminiMethod,
  } = opts;
  const format = formatFromRouteKind(routeKind);
  const identity = (isNativeRoute(routeKind) || routeKind === "embeddings" ? {} : parsedBody) as {
    user?: string;
    metadata?: { user_id?: string };
  };
  const ctx = buildContext(
    c,
    format,
    {
      openaiUser: typeof identity?.user === "string" ? identity.user : null,
      anthropicUserId:
        typeof identity?.metadata?.user_id === "string" ? identity.metadata.user_id : null,
    },
    stream,
  );
  ctx.requestedModel = requestedModel;
  const counts = isRecord(parsedBody) ? parsedBody : {};
  logRequestStart(ctx, requestedModel, {
    messageCount: Array.isArray(counts.messages) ? counts.messages.length : 0,
    toolCount: Array.isArray(counts.tools) ? counts.tools.length : 0,
  });

  let finalized = false;
  const finalizeOnce = (fn: () => void) => {
    if (finalized) return;
    finalized = true;
    fn();
  };

  try {
    const target = edgeService.resolveTarget(requestedModel, routeKind);
    const { candidates, conversionClientError } = edgeService.buildEligibleCandidates({
      candidateModels: target.candidateModels,
      routeKind,
      stream,
      anthropicBeta: ctx.anthropicBeta,
      parsedBody: routeKind === "images_edits" ? undefined : parsedBody,
    });

    if (candidates.length === 0) {
      if (conversionClientError) throw conversionClientError;
      c.header("X-Raven-Pre-Dispatch", "1");
      throw new ApiError(
        `No eligible Edge origin available for model "${requestedModel}"`,
        "edge_no_eligible_origin",
        503,
      );
    }

    const sessionSignal = isConversationalRoute(routeKind)
      ? extractSessionSignal(c.req.raw.headers, parsedBody, routeKind)
      : null;
    const sessionKey = sessionSignal
      ? computeSessionKey(ctx.keyId, routeKind, requestedModel, sessionSignal)
      : null;
    const sticky = sessionKey ? edgeService.getSticky(sessionKey) : null;

    const distinctOriginCount = new Set(candidates.map((cand) => cand.origin.id)).size;
    const maxAttempts = isNativeRoute(routeKind) ? 1 : Math.min(distinctOriginCount, 3);
    const excludeOriginIds = new Set<string>();
    const cfg = edgeService.getConfig();
    const inboundHop = c.get("ravenHop") ?? 0;
    const contentType = c.req.header("content-type") ?? null;
    const isConvJson = isConversationalRoute(routeKind) && isJsonContentType(contentType);

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const picked = edgeService.pickNextCandidate({
        candidates,
        routeKind,
        sticky,
        excludeOriginIds,
      });

      if (picked.kind === "all_rate_limited") {
        c.header("Retry-After", String(picked.retryAfterSec));
        c.header("X-Raven-Pre-Dispatch", "1");
        throw new ApiError(
          "All eligible Edge origins are temporarily rate-limited",
          "rate_limit_error",
          429,
        );
      }
      if (picked.kind === "none") {
        c.header("X-Raven-Pre-Dispatch", "1");
        throw new ApiError(
          `No eligible Edge origin available for model "${requestedModel}"`,
          "edge_no_eligible_origin",
          503,
        );
      }

      const { candidate } = picked;
      const originId = candidate.origin.id;
      excludeOriginIds.add(originId);

      // --- In-process local continuation ---
      if (candidate.origin.transport === "in-process") {
        edgeService.beginInflight(originId);
        let localReleased = false;
        const releaseLocal = () => {
          if (localReleased) return;
          localReleased = true;
          edgeService.endInflight(originId);
        };

        const localModelPayload =
          target.isGroup && isRecord(localPayload)
            ? ({ ...localPayload, model: candidate.candidateModel } as GenerationPayload)
            : localPayload;

        const onLocalComplete = (outcome: RequestOutcome) => {
          releaseLocal();
          const statusCode =
            typeof outcome.data.statusCode === "number" ? outcome.data.statusCode : 200;
          const ttftMs = typeof outcome.data.ttftMs === "number" ? outcome.data.ttftMs : null;
          if (outcome.level === "info" && statusCode < 400) {
            edgeService.recordSuccess(originId, ttftMs);
            if (sessionKey) {
              edgeService.setSticky(
                sessionKey,
                originId,
                candidate.resolvedModel,
                routeKind,
                requestedModel,
              );
            }
          } else if (statusCode === 429 || statusCode >= 500) {
            edgeService.recordFailure(originId, { status: statusCode });
          }
          finalizeOnce(() => {
            emitEdgeRequestEnd(ctx, {
              level: outcome.level,
              msg: outcome.msg,
              status: typeof outcome.data.status === "string" ? outcome.data.status : "success",
              statusCode,
              upstreamStatus:
                typeof outcome.data.upstreamStatus === "number"
                  ? outcome.data.upstreamStatus
                  : statusCode,
              originId,
              codec: "in-process",
              plainBytes: plainBytes.byteLength,
              wireBytes: 0,
              ttftMs,
              extras: outcome.data,
            });
          });
        };

        const localCtx: RequestContext = {
          ...ctx,
          emitLogs: false,
          onComplete: onLocalComplete,
        };

        try {
          if (routeKind === "embeddings") {
            const resp = await dispatchEmbedding(
              c,
              localCtx,
              localModelPayload as EmbeddingRequest,
            );
            onLocalComplete({
              level: "info",
              msg: "200 embeddings",
              data: { status: "success", statusCode: 200, upstreamStatus: 200 },
            });
            return c.json(resp);
          }
          const resp = await dispatch(
            c,
            localCtx,
            localModelPayload as GenerationPayload,
            protocolFromRouteKind(routeKind),
            imageEndpoint,
          );
          return resp;
        } catch (err) {
          releaseLocal();
          const isLocalPreDispatchRateLimit =
            err instanceof HTTPError &&
            err.status === 429 &&
            c.res.headers.get("X-Raven-Pre-Dispatch") === "1";
          if (isLocalPreDispatchRateLimit) {
            edgeService.recordFailure(originId, { status: 429, errorMessage: err.message });
            if (attempt + 1 < maxAttempts && routeKind !== "gemini") {
              finalized = false;
              continue;
            }
          }
          if (err instanceof HTTPError && err.status >= 500) {
            edgeService.recordFailure(originId, { status: err.status, errorMessage: err.message });
          }
          finalizeOnce(() => {
            emitEdgeRequestEnd(ctx, {
              level: "error",
              msg: `${err instanceof HTTPError ? err.status : 500} ${format}`,
              status: "error",
              statusCode:
                err instanceof HTTPError ? err.status : err instanceof ApiError ? err.status : 500,
              upstreamStatus: err instanceof HTTPError ? err.status : null,
              originId,
              codec: "in-process",
              plainBytes: plainBytes.byteLength,
              wireBytes: 0,
              ttftMs: null,
              error: err instanceof Error ? err.message : String(err),
            });
          });
          return forwardError(c, err);
        }
      }

      // --- Remote Raven HTTP origin ---
      const sendPack = edgeService.snapshotOriginForSend(originId);
      if (!sendPack) {
        if (attempt + 1 < maxAttempts) continue;
        c.header("X-Raven-Pre-Dispatch", "1");
        throw new ApiError(`Origin "${originId}" unavailable`, "edge_no_eligible_origin", 503);
      }

      const outboundPlain = buildOutboundPlainBody(
        plainBytes,
        parsedBody,
        target.isGroup,
        routeKind,
        candidate.candidateModel,
      );
      const outboundPath = buildOutboundPath(
        c,
        routeKind,
        target.isGroup,
        candidate.candidateModel,
        geminiMethod,
      );

      disableRequestIdleTimeout(c.env);
      edgeService.beginInflight(originId);
      let remoteReleased = false;
      const releaseRemote = () => {
        if (remoteReleased) return;
        remoteReleased = true;
        edgeService.endInflight(originId);
      };

      const sendResult = await sendToRemoteOrigin(
        sendPack.snapshot,
        {
          path: outboundPath,
          method: "POST",
          plainBody: outboundPlain,
          contentType,
          accept: c.req.header("accept") ?? null,
          anthropicVersion: c.req.header("anthropic-version") ?? null,
          anthropicBeta: ctx.anthropicBeta,
          inboundHop,
          isStream: stream,
          isConversationalJson: isConvJson,
          isNativeRaw: isNativeRoute(routeKind),
          compressionMode: cfg.compression,
          requestDeadlineMs: cfg.request_deadline_ms,
          signal: c.req.raw.signal,
        },
        {
          ...(edgeService.fetchImpl ? { fetchImpl: edgeService.fetchImpl } : {}),
          knownHashes: sendPack.knownHashes,
          onLegacyRollback: (oid, rev) => edgeService.handleLegacyRollback(oid, rev),
        },
      );

      if (sendResult.kind === "transport_error") {
        releaseRemote();
        if (sendResult.cancelled) {
          const cancelErr = new RequestCancelledError(sendResult.error);
          finalizeOnce(() => {
            emitEdgeRequestEnd(ctx, {
              level: "info",
              msg: `499 ${format}`,
              status: "cancelled",
              statusCode: 499,
              upstreamStatus: null,
              originId,
              codec: sendResult.metrics.codec,
              plainBytes: sendResult.metrics.plainBytes,
              wireBytes: sendResult.metrics.wireBytes,
              ttftMs: null,
              error: cancelErr.message,
            });
          });
          return new Response(
            JSON.stringify({ error: { type: "request_cancelled", message: cancelErr.message } }),
            { status: 499, headers: { "content-type": "application/json" } },
          );
        }
        edgeService.recordFailure(originId, { errorMessage: sendResult.error.message });
        if (sendResult.preSendConnectFailure && attempt + 1 < maxAttempts) {
          continue;
        }
        const statusCode = sendResult.timedOut ? 504 : 502;
        finalizeOnce(() => {
          emitEdgeRequestEnd(ctx, {
            level: "error",
            msg: `${statusCode} ${format}`,
            status: "error",
            statusCode,
            upstreamStatus: null,
            originId,
            codec: sendResult.metrics.codec,
            plainBytes: sendResult.metrics.plainBytes,
            wireBytes: sendResult.metrics.wireBytes,
            ttftMs: null,
            error: sendResult.error.message,
          });
        });
        return c.json(
          {
            error: {
              type: sendResult.timedOut ? "upstream_timeout" : "upstream_error",
              message: sendResult.error.message,
            },
          },
          statusCode as ContentfulStatusCode,
        );
      }

      if (sendResult.kind === "redirect_refused") {
        releaseRemote();
        edgeService.recordFailure(originId, {
          status: 502,
          errorMessage: "Remote origin returned unexpected redirect",
        });
        finalizeOnce(() => {
          emitEdgeRequestEnd(ctx, {
            level: "error",
            msg: `502 ${format}`,
            status: "error",
            statusCode: 502,
            upstreamStatus: 502,
            originId,
            codec: sendResult.metrics.codec,
            plainBytes: sendResult.metrics.plainBytes,
            wireBytes: sendResult.metrics.wireBytes,
            ttftMs: sendResult.metrics.ttftMs,
            error: "Remote origin returned unexpected redirect",
          });
        });
        return new Response(sendResult.body as BodyInit, {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }

      if (sendResult.kind === "buffered") {
        releaseRemote();
        const isSuccess = sendResult.status >= 200 && sendResult.status < 300;
        if (isSuccess) {
          edgeService.recordSuccess(originId, sendResult.metrics.ttftMs, sendResult.metrics);
          if (sessionKey) {
            edgeService.setSticky(
              sessionKey,
              originId,
              candidate.resolvedModel,
              routeKind,
              requestedModel,
            );
          }
          finalizeOnce(() => {
            emitEdgeRequestEnd(ctx, {
              level: "info",
              msg: `${sendResult.status} ${format}`,
              status: "success",
              statusCode: sendResult.status,
              upstreamStatus: sendResult.status,
              originId,
              codec: sendResult.metrics.codec,
              plainBytes: sendResult.metrics.plainBytes,
              wireBytes: sendResult.metrics.wireBytes,
              ttftMs: sendResult.metrics.ttftMs,
              extras: { resolvedModel: candidate.resolvedModel },
            });
          });
          return new Response(sendResult.body as BodyInit, {
            status: sendResult.status,
            headers: sendResult.headers,
          });
        }

        const isAuthError = sendResult.status === 401 || sendResult.status === 403;
        const statusIsFailoverEligible =
          routeKind !== "gemini" &&
          !isNativeRoute(routeKind) &&
          (sendPack.snapshot.capabilities.pre_dispatch_marker
            ? sendResult.preDispatch &&
              (isAuthError || sendResult.status === 429 || sendResult.status === 503)
            : isAuthError);

        if (isAuthError || sendResult.status === 429 || sendResult.status >= 500) {
          edgeService.recordFailure(originId, {
            status: sendResult.status,
            retryAfterHeader: sendResult.retryAfter,
            isAuthError,
            errorMessage: `Remote HTTP ${sendResult.status}`,
          });
        }

        if (statusIsFailoverEligible && attempt + 1 < maxAttempts) {
          continue;
        }

        finalizeOnce(() => {
          emitEdgeRequestEnd(ctx, {
            level: "error",
            msg: `${sendResult.status} ${format}`,
            status: "error",
            statusCode: sendResult.status,
            upstreamStatus: sendResult.status,
            originId,
            codec: sendResult.metrics.codec,
            plainBytes: sendResult.metrics.plainBytes,
            wireBytes: sendResult.metrics.wireBytes,
            ttftMs: sendResult.metrics.ttftMs,
            error: textDecoder.decode(sendResult.body).slice(0, 512),
          });
        });
        return new Response(sendResult.body as BodyInit, {
          status: sendResult.status,
          headers: sendResult.headers,
        });
      }

      // sendResult.kind === "response" (2xx response, streaming or non-streaming)
      const isStreamingResp =
        stream ||
        (sendResult.headers.get("content-type")?.toLowerCase().includes("text/event-stream") ??
          false);

      if (isStreamingResp && sendResult.response.body) {
        const metrics: EdgeSendMetrics = sendResult.metrics;
        return createControlledStreamResponse({
          upstreamBody: sendResult.response.body,
          status: sendResult.status,
          headers: sendResult.headers,
          idleTimeoutMs: cfg.stream_idle_timeout_ms,
          clientSignal: c.req.raw.signal,
          onFinalize: (outcome) => {
            releaseRemote();
            if (outcome.ok) {
              edgeService.recordSuccess(originId, metrics.ttftMs, metrics);
              if (sessionKey) {
                edgeService.setSticky(
                  sessionKey,
                  originId,
                  candidate.resolvedModel,
                  routeKind,
                  requestedModel,
                );
              }
            } else if (!outcome.cancelled) {
              edgeService.recordFailure(originId, {
                ...(outcome.error ? { errorMessage: outcome.error } : {}),
              });
            }
            finalizeOnce(() => {
              emitEdgeRequestEnd(ctx, {
                level: outcome.ok || outcome.cancelled ? "info" : "error",
                msg: `${outcome.ok ? sendResult.status : outcome.cancelled ? "cancelled" : "error"} ${format}`,
                status: outcome.ok ? "success" : outcome.cancelled ? "cancelled" : "error",
                statusCode: sendResult.status,
                upstreamStatus: sendResult.status,
                originId,
                codec: metrics.codec,
                plainBytes: metrics.plainBytes,
                wireBytes: metrics.wireBytes,
                ttftMs: metrics.ttftMs,
                extras: { resolvedModel: candidate.resolvedModel },
                ...(outcome.error ? { error: outcome.error } : {}),
              });
            });
          },
        });
      }

      const bodyBytes = new Uint8Array(await sendResult.response.arrayBuffer());
      releaseRemote();
      edgeService.recordSuccess(originId, sendResult.metrics.ttftMs, sendResult.metrics);
      if (sessionKey) {
        edgeService.setSticky(
          sessionKey,
          originId,
          candidate.resolvedModel,
          routeKind,
          requestedModel,
        );
      }
      finalizeOnce(() => {
        emitEdgeRequestEnd(ctx, {
          level: "info",
          msg: `${sendResult.status} ${format}`,
          status: "success",
          statusCode: sendResult.status,
          upstreamStatus: sendResult.status,
          originId,
          codec: sendResult.metrics.codec,
          plainBytes: sendResult.metrics.plainBytes,
          wireBytes: sendResult.metrics.wireBytes,
          ttftMs: sendResult.metrics.ttftMs,
          extras: { resolvedModel: candidate.resolvedModel },
        });
      });
      return new Response(bodyBytes as BodyInit, {
        status: sendResult.status,
        headers: sendResult.headers,
      });
    }

    c.header("X-Raven-Pre-Dispatch", "1");
    throw new ApiError(
      `No eligible Edge origin succeeded for model "${requestedModel}"`,
      "edge_no_eligible_origin",
      503,
    );
  } catch (error) {
    finalizeOnce(() => {
      logRequestError(ctx, error, {
        model: requestedModel,
        plainBytes: plainBytes.byteLength,
        wireBytes: 0,
      });
    });
    return forwardError(c, error);
  }
}

export async function handleEdgeGeneration(
  c: Context,
  edgeService: EdgeService,
  protocol: ClientProtocol,
  imageEndpoint?: ImageEndpoint,
  opts: EdgeDispatchOptions = {},
): Promise<Response> {
  const maxBodyBytes = resolveMaxBodyBytes(opts.maxBodyBytes);
  const edits = protocol === "images" && imageEndpoint === "/v1/images/edits";

  let plainBytes: Uint8Array;
  let parsedBody: unknown;
  let localPayload: GenerationPayload;

  try {
    if (
      edits &&
      c.req.header("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "multipart/form-data"
    ) {
      throw new ClientInputError("Image edits requires multipart/form-data");
    }
    plainBytes = await readBoundedBody(c.req.raw, maxBodyBytes);

    if (edits) {
      const syntheticReq = new Request(c.req.url, {
        method: "POST",
        headers: c.req.raw.headers,
        body: plainBytes as BodyInit,
      });
      localPayload = parseImageEdits(await syntheticReq.formData());
      parsedBody = localPayload;
    } else {
      const rawText = textDecoder.decode(plainBytes);
      localPayload =
        protocol === "systemone"
          ? parseSystemoneJson(rawText)
          : protocol === "decisions" || protocol === "images"
            ? parseNativeJson(rawText)
            : (JSON.parse(rawText) as GenerationPayload);
      parsedBody = localPayload;
    }

    if (
      !localPayload ||
      typeof localPayload !== "object" ||
      typeof localPayload.model !== "string" ||
      !localPayload.model.trim()
    ) {
      throw new ClientInputError("A model is required");
    }
    if (protocol === "systemone") {
      const message = systemoneInputError(localPayload as unknown as Record<string, unknown>);
      if (message) throw new ClientInputError(message);
    }
    if (protocol === "decisions") {
      const message = decisionsInputError(localPayload as unknown as Record<string, unknown>);
      if (message) throw new ClientInputError(message);
    }
    if (protocol === "images" && !edits) {
      const message = imagesInputError(localPayload as unknown as Record<string, unknown>);
      if (message) throw new ClientInputError(message);
    }
  } catch (error) {
    if (error instanceof ApiError && error.type === "payload_too_large") {
      c.header("X-Raven-Pre-Dispatch", "1");
      return c.json({ error: { type: "payload_too_large", message: error.message } }, 413);
    }
    const failure =
      error instanceof ClientInputError
        ? error
        : new ClientInputError(edits ? "Invalid image edits multipart form" : "Invalid JSON");
    logRequestError(buildContext(c, protocol), failure);
    return forwardError(c, failure);
  }

  return dispatchThroughEdge({
    c,
    edgeService,
    routeKind: routeKindFromProtocol(protocol, imageEndpoint),
    plainBytes,
    parsedBody,
    requestedModel: localPayload.model,
    stream: Boolean(localPayload.stream),
    localPayload,
    ...(imageEndpoint ? { imageEndpoint } : {}),
  });
}

export async function handleEdgeEmbeddings(
  c: Context,
  edgeService: EdgeService,
  opts: EdgeDispatchOptions = {},
): Promise<Response> {
  const maxBodyBytes = resolveMaxBodyBytes(opts.maxBodyBytes);
  let plainBytes: Uint8Array;
  let payload: EmbeddingRequest;
  try {
    plainBytes = await readBoundedBody(c.req.raw, maxBodyBytes);
    payload = JSON.parse(textDecoder.decode(plainBytes)) as EmbeddingRequest;
    if (!payload || typeof payload.model !== "string" || !payload.model.trim()) {
      throw new ClientInputError("A model is required");
    }
  } catch (error) {
    if (error instanceof ApiError && error.type === "payload_too_large") {
      c.header("X-Raven-Pre-Dispatch", "1");
      return c.json({ error: { type: "payload_too_large", message: error.message } }, 413);
    }
    const failure =
      error instanceof ClientInputError ? error : new ClientInputError("Invalid JSON");
    logRequestError(buildContext(c, "openai"), failure);
    return forwardError(c, failure);
  }

  return dispatchThroughEdge({
    c,
    edgeService,
    routeKind: "embeddings",
    plainBytes,
    parsedBody: payload,
    requestedModel: payload.model,
    stream: false,
    localPayload: payload,
  });
}

export async function handleEdgeGeminiOperation(
  c: Context,
  edgeService: EdgeService,
  opts: EdgeDispatchOptions = {},
): Promise<Response> {
  const operation = c.req.param("operation") ?? "";
  const split = operation.lastIndexOf(":");
  const model = operation.slice(0, split);
  const method = operation.slice(split + 1);
  const stream = method === "streamGenerateContent";

  if (split <= 0 || !["generateContent", "streamGenerateContent", "countTokens"].includes(method)) {
    return c.json(geminiError(404, "Unknown Gemini operation"), 404);
  }
  if (stream && c.req.query("alt") && c.req.query("alt") !== "sse") {
    const failure = new ClientInputError("Gemini streaming requires alt=sse");
    logRequestError(buildContext(c, "gemini", {}, stream), failure, { model });
    return forwardError(c, failure);
  }

  const maxBodyBytes = resolveMaxBodyBytes(opts.maxBodyBytes);
  let plainBytes: Uint8Array;
  let rawBody: unknown;
  try {
    plainBytes = await readBoundedBody(c.req.raw, maxBodyBytes);
    rawBody = JSON.parse(textDecoder.decode(plainBytes));
  } catch (error) {
    if (error instanceof ApiError && error.type === "payload_too_large") {
      c.header("X-Raven-Pre-Dispatch", "1");
      return c.json({ error: { type: "payload_too_large", message: error.message } }, 413);
    }
    const failure = new ClientInputError("Invalid JSON");
    logRequestError(buildContext(c, "gemini", {}, stream), failure, { model });
    return forwardError(c, failure);
  }

  if (method === "countTokens") {
    const ctx = buildContext(c, "gemini", {}, false);
    ctx.requestedModel = model;
    try {
      // Validate original :model against generateContentRequest.model BEFORE group expansion
      const parsed = parseGeminiTokenRequest(rawBody, model);
      logRequestStart(ctx, model, {
        messageCount: parsed.contents.length,
        toolCount: parsed.tools?.flatMap((t) => t.functionDeclarations).length ?? 0,
      });
      const target = edgeService.resolveTarget(model, "gemini");
      let metadata: CatalogModel | null = null;
      let resolvedId = model;
      for (const candidateModel of target.candidateModels) {
        const meta = edgeService.findCatalogModelMetadata(candidateModel);
        if (meta?.capabilities) {
          metadata = meta;
          resolvedId = candidateModel;
          break;
        }
      }
      if (!metadata?.capabilities) {
        throw new ApiError(
          "Token estimation is unavailable for this model",
          "token_estimate_unavailable",
          503,
        );
      }
      const counts = await getTokenCount(
        geminiToChat({ ...parsed, model: resolvedId }),
        metadata as unknown as Model,
      );
      const totalTokens = counts.input + counts.output;
      logRequestSuccess(ctx, "200 Gemini token estimate", {
        resolvedModel: resolvedId,
        estimatedInputTokens: totalTokens,
        estimationAvailable: true,
        upstreamStatus: null,
      });
      c.header("x-raven-token-count", "estimate");
      return c.json({ totalTokens });
    } catch (error) {
      logRequestError(ctx, error, { model });
      return forwardError(c, error);
    }
  }

  let parsedPayload: GenerationPayload;
  try {
    parsedPayload = parseGeminiRequest(rawBody, model, stream);
  } catch (error) {
    const failure =
      error instanceof ClientInputError ? error : new ClientInputError("Invalid Gemini request");
    logRequestError(buildContext(c, "gemini", {}, stream), failure, { model });
    return forwardError(c, failure);
  }

  return dispatchThroughEdge({
    c,
    edgeService,
    routeKind: "gemini",
    plainBytes,
    parsedBody: rawBody,
    requestedModel: model,
    stream,
    localPayload: parsedPayload,
    geminiMethod: method,
  });
}

export async function handleEdgeCountTokens(
  c: Context,
  edgeService: EdgeService,
  opts: EdgeDispatchOptions = {},
): Promise<Response> {
  const maxBodyBytes = resolveMaxBodyBytes(opts.maxBodyBytes);
  const ctx = buildContext(c, "anthropic");
  try {
    let payload: AnthropicMessagesPayload;
    try {
      const raw = await readBoundedBody(c.req.raw, maxBodyBytes);
      payload = JSON.parse(textDecoder.decode(raw)) as AnthropicMessagesPayload;
    } catch (error) {
      if (error instanceof ApiError && error.type === "payload_too_large") {
        c.header("X-Raven-Pre-Dispatch", "1");
        return c.json({ error: { type: "payload_too_large", message: error.message } }, 413);
      }
      throw new ClientInputError("Invalid JSON");
    }
    if (!payload || typeof payload.model !== "string" || !payload.model.trim()) {
      throw new ClientInputError("A model is required");
    }
    ctx.requestedModel = payload.model;
    logRequestStart(ctx, payload.model);

    const target = edgeService.resolveTarget(payload.model, "anthropic");
    const effectiveIds = [...edgeService.getAllKnownRawModelIds()];
    let resolvedModel = payload.model;
    let metadata: CatalogModel | null = null;

    for (const candidateModel of target.candidateModels) {
      const candidateResolved = resolveAgainstCatalog(
        translateModelName(candidateModel, ctx.anthropicBeta),
        effectiveIds,
      );
      const found = edgeService.findCatalogModelMetadata(candidateResolved);
      if (found) {
        resolvedModel = candidateResolved;
        metadata = found;
        break;
      }
    }

    let input_tokens = 1;
    let estimationAvailable = false;
    if (metadata?.capabilities && typeof metadata.capabilities === "object") {
      try {
        const translated = translateToOpenAI(
          { ...payload, model: resolvedModel },
          {
            anthropicBeta: ctx.anthropicBeta,
            sanitizeOrphanedToolResults: state.optSanitizeOrphanedToolResults,
            reorderToolResults: state.optReorderToolResults,
          },
        );
        translated.model = resolvedModel;
        const tokens = await getTokenCount(translated, metadata as unknown as Model);
        const mcpTool =
          ctx.anthropicBeta?.startsWith("claude-code") &&
          payload.tools?.some((tool) => tool.name.startsWith("mcp__"));
        if (payload.tools?.length && !mcpTool) {
          if (resolvedModel.startsWith("claude")) tokens.input += 346;
          else if (resolvedModel.startsWith("grok")) tokens.input += 480;
        }
        const adjustment = resolvedModel.startsWith("claude")
          ? 1.15
          : resolvedModel.startsWith("grok")
            ? 1.03
            : 1;
        input_tokens = Math.round((tokens.input + tokens.output) * adjustment);
        estimationAvailable = true;
      } catch {
        /* Estimation is optional. */
      }
    }

    logRequestSuccess(
      ctx,
      estimationAvailable ? "200 token estimate" : "200 token estimate unavailable",
      {
        resolvedModel,
        estimationAvailable,
        estimatedInputTokens: estimationAvailable ? input_tokens : null,
        upstreamStatus: null,
      },
    );
    return c.json({ input_tokens });
  } catch (error) {
    logRequestError(ctx, error);
    return forwardError(c, error);
  }
}

export function listEdgeOpenAIModels(edgeService: EdgeService) {
  const models = edgeService.listAggregatedModels();
  return {
    object: "list" as const,
    data: models,
    first_id: models[0]?.id,
    last_id: models.at(-1)?.id,
    has_more: false,
  };
}

export function listEdgeGeminiModelsResponse(edgeService: EdgeService) {
  return edgeService.listGeminiModels().map((model) => ({
    name: `models/${model.id}`,
    baseModelId: model.id,
    displayName:
      (typeof model.display_name === "string" && model.display_name) ||
      (typeof model.name === "string" && model.name) ||
      model.id,
    ...(typeof model.max_input_tokens === "number"
      ? { inputTokenLimit: model.max_input_tokens }
      : {}),
    ...(typeof model.max_output_tokens === "number"
      ? { outputTokenLimit: model.max_output_tokens }
      : {}),
    supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"],
  }));
}
