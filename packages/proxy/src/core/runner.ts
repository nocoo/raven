import type { Context } from "hono";
import { type SSEMessage, streamSSE } from "hono/streaming";
import { extractErrorDetails, normalizeRequestError, RequestCancelledError } from "../lib/error";
import { DEFAULT_SSE_KEEPALIVE_MS } from "../util/keepalive";
import { logEmitter } from "../util/logger";
import type { RequestContext } from "./context";
import { logRequestError, requestIdentity, upstreamLog } from "./request-log";
import type { DispatchResult, Strategy } from "./strategy";

export { DEFAULT_SSE_KEEPALIVE_MS };

function keepaliveFrame(format: RequestContext["format"]): string | null {
  // google-genai-sdk (Go) strictly rejects WHATWG SSE `: comment` lines with
  // `iterateResponseStream: invalid stream chunk: : keepalive` and only accepts
  // `data:` JSON payloads. Skip SSE comment keepalives on Gemini format.
  if (format === "gemini") return null;
  return ": keepalive\n\n";
}

function isTimeoutSignal(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason instanceof Error && signal.reason.name === "TimeoutError";
}

export async function execute<Req, UpReq, UpResp, Resp, Ch, Ev extends SSEMessage, St>(
  c: Context,
  ctx: RequestContext,
  strategy: Strategy<Req, UpReq, UpResp, Resp, Ch, Ev, St>,
  payload: Req,
  options?: { keepaliveMs?: number },
): Promise<Response> {
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    c.req.raw.signal,
    ...(ctx.signal ? [ctx.signal] : []),
  ]);
  ctx = { ...ctx, signal };

  let upstreamReq: UpReq;
  try {
    upstreamReq = strategy.prepare(payload, ctx);
  } catch (error) {
    logRequestError(ctx, error, { strategy: strategy.name });
    throw error;
  }

  let dispatched: DispatchResult<UpResp, Ch>;
  try {
    throwIfAborted(signal);
    dispatched = await strategy.dispatch(upstreamReq, ctx);
    if (dispatched.kind === "json") throwIfAborted(signal);
  } catch (err) {
    const error = normalizeRequestError(err, signal);
    emitErrorEnd(ctx, strategy, upstreamReq, error);
    throw error;
  }

  if (dispatched.kind === "json") {
    let clientResp: Resp;
    try {
      clientResp = strategy.adaptJson(dispatched.body, upstreamReq, ctx);
    } catch (err) {
      emitErrorEnd(ctx, strategy, upstreamReq, err);
      throw err;
    }
    const response =
      clientResp instanceof Response ? clientResp : c.json(clientResp as Record<string, unknown>);
    const latencyMs = Math.round(performance.now() - ctx.startTime);
    const failed = response.status >= 300 || strategy.jsonOutcome?.(dispatched.body) === "error";
    emitEnd(
      ctx,
      strategy.name,
      strategy.describeEndLog({ kind: "json", req: upstreamReq, resp: dispatched.body }, ctx),
      {
        level: failed ? "error" : "info",
        msg: `${response.status} ${ctx.format} ${latencyMs}ms`,
        stream: false,
        status: failed ? "error" : "success",
        statusCode: response.status,
        upstreamStatus: response.status,
        latencyMs,
        ttftMs: null,
        processingMs: null,
      },
    );
    return response;
  }

  return runStream(
    c,
    ctx,
    signal,
    strategy,
    upstreamReq,
    dispatched.chunks,
    controller,
    options?.keepaliveMs ?? DEFAULT_SSE_KEEPALIVE_MS,
  );
}

function runStream<Req, UpReq, UpResp, Resp, Ch, Ev extends SSEMessage, St>(
  c: Context,
  ctx: RequestContext,
  signal: AbortSignal,
  strategy: Strategy<Req, UpReq, UpResp, Resp, Ch, Ev, St>,
  upstreamReq: UpReq,
  chunks: AsyncIterable<Ch>,
  controller: AbortController,
  keepaliveMs: number,
): Response {
  const state = strategy.initStreamState(upstreamReq, ctx);
  let firstChunkTime: number | null = null;
  let streamError: unknown | null = null;
  let completed = false;

  return streamSSE(c, async (sseStream) => {
    sseStream.onAbort(() => controller.abort());
    const onAbort = () => {
      if (!isTimeoutSignal(signal)) sseStream.abort();
    };
    signal.addEventListener("abort", onAbort, { once: true });

    let lastWriteAt = performance.now();
    let keepaliveStopped = false;
    let keepalivePending = false;
    let keepaliveTimer: ReturnType<typeof setTimeout> | null = null;
    // Serialize writes so keepalive SSE comments never interleave mid-event with writeSSE.
    let writeChain = Promise.resolve();
    const enqueueWrite = (fn: () => Promise<void>): Promise<void> => {
      const next = writeChain.then(fn, fn);
      writeChain = next.catch(() => undefined);
      return next;
    };

    const frame = keepaliveFrame(ctx.format);
    const stopKeepalive = () => {
      keepaliveStopped = true;
      if (keepaliveTimer !== null) {
        clearTimeout(keepaliveTimer);
        keepaliveTimer = null;
      }
    };
    const scheduleKeepalive = () => {
      if (keepaliveStopped || completed || keepaliveMs <= 0 || frame === null || signal.aborted) {
        return;
      }
      if (keepaliveTimer !== null) clearTimeout(keepaliveTimer);
      const delay = Math.max(1, Math.ceil(keepaliveMs - (performance.now() - lastWriteAt)));
      keepaliveTimer = setTimeout(() => {
        keepaliveTimer = null;
        if (keepaliveStopped || completed || signal.aborted || keepalivePending) return;
        if (performance.now() - lastWriteAt < keepaliveMs) {
          scheduleKeepalive();
          return;
        }
        keepalivePending = true;
        void enqueueWrite(async () => {
          try {
            if (keepaliveStopped || completed || signal.aborted) return;
            if (performance.now() - lastWriteAt < keepaliveMs) return;
            await sseStream.write(frame);
            lastWriteAt = performance.now();
          } finally {
            keepalivePending = false;
            scheduleKeepalive();
          }
        }).catch(() => undefined);
      }, delay);
    };
    scheduleKeepalive();

    const writeEvents = async (events: Ev[], terminal = false) => {
      throwIfAborted(signal);
      if (events.length) {
        await enqueueWrite(async () => {
          for (const ev of events) {
            throwIfAborted(signal);
            await sseStream.writeSSE(sanitizeSSEMessage(ev));
            lastWriteAt = performance.now();
            throwIfAborted(signal);
          }
          if (terminal) {
            completed = true;
            stopKeepalive();
          }
        });
      } else if (terminal) {
        completed = true;
        stopKeepalive();
      }
    };
    const finalEvents = () =>
      strategy.streamOutcome?.(state) === "error"
        ? []
        : (strategy.finalizeStream?.(state, ctx) ?? []);
    try {
      if (signal.aborted) onAbort();
      for await (const upstreamChunk of chunks) {
        throwIfAborted(signal);
        if (firstChunkTime === null) firstChunkTime = performance.now();
        const events = strategy.adaptChunk(upstreamChunk, state, ctx);
        const inlineFailed = strategy.streamOutcome?.(state) === "error";
        const terminal =
          (strategy.isStreamTerminal?.(upstreamChunk, state) ?? false) || inlineFailed;
        await writeEvents(terminal ? [...events, ...finalEvents()] : events, terminal);
        if (completed) break;
      }
      if (!completed) await writeEvents(finalEvents(), true);
    } catch (err) {
      stopKeepalive();
      if (completed) return;
      streamError = normalizeRequestError(err, signal);
      const clientAborted =
        sseStream.aborted ||
        c.req.raw.signal.aborted ||
        streamError instanceof RequestCancelledError ||
        (signal.aborted && !isTimeoutSignal(signal));
      if (clientAborted || strategy.streamOutcome?.(state) === "error") return;
      for (const ev of strategy.adaptStreamError(streamError, state, ctx)) {
        try {
          if (sseStream.aborted || c.req.raw.signal.aborted) break;
          await enqueueWrite(async () => {
            if (sseStream.aborted || c.req.raw.signal.aborted) return;
            await sseStream.writeSSE(sanitizeSSEMessage(ev));
            lastWriteAt = performance.now();
          });
        } catch {
          /* connection may already be closed */
        }
      }
    } finally {
      completed = true;
      stopKeepalive();
      await writeChain.catch(() => undefined);
      signal.removeEventListener("abort", onAbort);
      const end = performance.now();
      const latencyMs = Math.round(end - ctx.startTime);
      const ttftMs = firstChunkTime !== null ? Math.round(firstChunkTime - ctx.startTime) : null;
      const processingMs = firstChunkTime !== null ? Math.round(end - firstChunkTime) : null;
      const inlineFailed = strategy.streamOutcome?.(state) === "error";
      const cancelled = !inlineFailed && streamError instanceof RequestCancelledError;
      const failed = inlineFailed || (!!streamError && !cancelled);
      const errorDetail = inlineFailed
        ? "upstream stream error event"
        : streamError
          ? streamError instanceof Error
            ? cancelled
              ? streamError.message
              : `stream error: ${streamError.message}`
            : "stream error"
          : null;
      emitEnd(
        ctx,
        strategy.name,
        strategy.describeEndLog({ kind: "stream", req: upstreamReq, state }, ctx),
        {
          level: failed ? "error" : "info",
          msg: `${failed ? "error" : cancelled ? "cancelled" : "200"} ${ctx.format} ${latencyMs}ms`,
          stream: true,
          status: failed ? "error" : cancelled ? "cancelled" : "success",
          statusCode: 200,
          upstreamStatus: 200,
          latencyMs,
          ttftMs,
          processingMs,
          ...(errorDetail !== null ? { error: errorDetail } : {}),
        },
      );
    }
  });
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw signal.reason instanceof Error
    ? signal.reason
    : new DOMException("The request was aborted", "AbortError");
}

// Hono >= 4.12.31 emits literal `retry: null` if null fields remain.
function sanitizeSSEMessage<Ev extends SSEMessage>(ev: Ev): SSEMessage {
  const out: SSEMessage = { data: ev.data };
  if (ev.event != null) out.event = ev.event;
  if (ev.id != null) out.id = ev.id;
  if (ev.retry != null) out.retry = ev.retry;
  return out;
}

function emitErrorEnd<Req, UpReq, UpResp, Resp, Ch, Ev extends SSEMessage, St>(
  ctx: RequestContext,
  strategy: Strategy<Req, UpReq, UpResp, Resp, Ch, Ev, St>,
  req: UpReq,
  err: unknown,
): void {
  const { errorDetail, upstreamStatus, statusCode } = extractErrorDetails(err);
  const cancelled = err instanceof RequestCancelledError;
  const latencyMs = Math.round(performance.now() - ctx.startTime);
  emitEnd(ctx, strategy.name, strategy.describeEndLog({ kind: "error", req, err }, ctx), {
    level: cancelled ? "info" : "error",
    msg: `${statusCode} ${ctx.format} ${latencyMs}ms`,
    stream: ctx.stream,
    status: cancelled ? "cancelled" : "error",
    statusCode,
    upstreamStatus,
    latencyMs,
    ttftMs: null,
    processingMs: null,
    error: errorDetail,
  });
}

function emitEnd(
  ctx: RequestContext,
  strategy: string,
  extras: Record<string, unknown>,
  fields: {
    level: "info" | "error";
    msg: string;
    stream: boolean;
    status: string;
    statusCode: number;
    upstreamStatus: number | null;
    latencyMs: number;
    ttftMs: number | null;
    processingMs: number | null;
    error?: string;
  },
): void {
  const { level, msg, error, ...rest } = fields;
  const data = {
    ...requestIdentity(ctx),
    ...rest,
    strategy,
    ...(error !== undefined ? { error } : {}),
    ...extras,
    ...upstreamLog(ctx),
  };
  ctx.onComplete?.({ level, msg, data });
  if (ctx.emitLogs === false) return;
  logEmitter.emitLog({
    ts: Date.now(),
    level,
    type: "request_end",
    requestId: ctx.requestId,
    msg,
    data,
  });
}
