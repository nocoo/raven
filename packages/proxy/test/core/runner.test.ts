import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import type { SSEMessage } from "hono/streaming";
import { buildContext, type RequestContext } from "../../src/core/context";
import { execute } from "../../src/core/runner";
import type { Strategy } from "../../src/core/strategy";
import { forwardError, HTTPError } from "../../src/lib/error";
import { makePassthroughStrategy } from "../../src/strategies/passthrough";
import { makeTranslatedStrategy } from "../../src/strategies/translated";
import { type LogEvent, logEmitter } from "../../src/util/logger";
import { events, type ServerSentEvent } from "../../src/util/sse";

interface FakeChunk {
  kind: "delta" | "usage";
  text?: string;
  tokens?: number;
}
interface FakeStreamState {
  resolvedModel: string;
  outputTokens: number;
  chunkCount: number;
}
type FakeStrategy = Strategy<
  { hello: string },
  { upstream: string },
  { reply: string; tokens: number },
  { content: string },
  FakeChunk,
  SSEMessage,
  FakeStreamState
>;

const makeStrategy = (overrides: Partial<FakeStrategy> = {}): FakeStrategy => ({
  name: "copilot-openai-direct",
  prepare: (req) => ({ upstream: req.hello.toUpperCase() }),
  dispatch: async (up) => ({ kind: "json", body: { reply: `to:${up.upstream}`, tokens: 7 } }),
  adaptJson: (resp) => ({ content: resp.reply }),
  adaptChunk: (chunk, st) => {
    st.chunkCount++;
    if (chunk.kind === "usage") {
      st.outputTokens = chunk.tokens ?? 0;
      return [];
    }
    return [{ data: JSON.stringify({ delta: chunk.text ?? "" }) }];
  },
  adaptStreamError: () => [
    { data: JSON.stringify({ error: { message: "stream broke", type: "server_error" } }) },
  ],
  describeEndLog: (r) =>
    r.kind === "json"
      ? { resolvedModel: "fake-model", outputTokens: r.resp.tokens }
      : r.kind === "stream"
        ? {
            resolvedModel: r.state.resolvedModel,
            outputTokens: r.state.outputTokens,
            chunkCount: r.state.chunkCount,
          }
        : { resolvedModel: "fake-model" },
  initStreamState: () => ({ resolvedModel: "fake-stream", outputTokens: 0, chunkCount: 0 }),
  ...overrides,
});

const makeCtx = (overrides: Partial<RequestContext> = {}): RequestContext => ({
  requestId: "01TEST000000000000000000RR",
  startTime: performance.now() - 5,
  format: "openai",
  path: "/v1/chat/completions",
  stream: false,
  accountName: "acct",
  keyId: "key-acct",
  userAgent: null,
  anthropicBeta: null,
  sessionId: "sess",
  clientName: "Unknown",
  clientVersion: null,
  ...overrides,
});

let captured: LogEvent[] = [];
const onLog = (e: LogEvent) => captured.push(e);

beforeEach(() => {
  captured = [];
  logEmitter.on("log", onLog);
});
afterEach(() => {
  logEmitter.off("log", onLog);
  vi.restoreAllMocks();
});

const runReq = async (strategy: FakeStrategy, ctxOverrides: Partial<RequestContext> = {}) => {
  const app = new Hono().post("/x", (c) =>
    execute(c, makeCtx(ctxOverrides), strategy, { hello: "world" }),
  );
  return app.request("http://localhost/x", { method: "POST" });
};

describe("core/runner JSON & SSE execution", () => {
  test("JSON happy path, ctx identity propagation, and describeEndLog override order", async () => {
    const res = await runReq(makeStrategy(), {
      requestId: "RID-XYZ",
      format: "anthropic",
      accountName: "alice",
      sessionId: "sess-abc",
      clientName: "Claude Code",
      clientVersion: "1",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ content: "to:WORLD" });
    const end = captured.find((e) => e.type === "request_end")!;
    expect(end.requestId).toBe("RID-XYZ");
    expect(end.data).toMatchObject({
      format: "anthropic",
      stream: false,
      status: "success",
      statusCode: 200,
      upstreamStatus: 200,
      resolvedModel: "fake-model",
      outputTokens: 7,
      accountName: "alice",
      apiKeyId: "key-acct",
      sessionId: "sess-abc",
      clientName: "Claude Code",
      clientVersion: "1",
      ttftMs: null,
    });

    captured = [];
    await runReq(makeStrategy({ describeEndLog: () => ({ resolvedModel: "x", statusCode: 201 }) }));
    expect(captured.find((e) => e.type === "request_end")?.data?.statusCode).toBe(201);
  });

  test("logs errors for HTTPError, non-HTTPError, adaptJson throw, and stream dispatch rejection", async () => {
    const r1 = await runReq(
      makeStrategy({
        dispatch: async () => {
          throw new HTTPError("upstream 500", 500, "boom");
        },
      }),
    );
    expect(r1.status).toBe(500);
    expect(captured.at(-1)?.data).toMatchObject({
      status: "error",
      statusCode: 500,
      upstreamStatus: 500,
    });
    expect(String(captured.at(-1)?.data?.error)).toContain("boom");

    captured = [];
    await runReq(
      makeStrategy({
        dispatch: async () => {
          throw new Error("network down");
        },
      }),
      { stream: true },
    );
    expect(captured.at(-1)?.data).toMatchObject({
      stream: true,
      status: "error",
      statusCode: 500,
      upstreamStatus: null,
      error: "network down",
    });

    captured = [];
    const r3 = await runReq(
      makeStrategy({
        adaptJson: () => {
          throw new Error("bad tool args");
        },
      }),
    );
    expect(r3.status).toBe(500);
    expect(captured.filter((e) => e.type === "request_end")).toHaveLength(1);
    expect(String(captured.at(-1)?.data?.error)).toContain("bad tool args");
  });

  test("streams chunks, calls finalizeStream, handles empty stream, mid-stream error, and multi-event errors", async () => {
    const calls: string[] = [];
    const res = await runReq(
      makeStrategy({
        dispatch: async () => ({
          kind: "stream",
          chunks: (async function* () {
            yield { kind: "delta", text: "Hi" } as FakeChunk;
            yield { kind: "usage", tokens: 9 } as FakeChunk;
          })(),
        }),
        finalizeStream: (st) => {
          calls.push("finalize");
          return [{ data: JSON.stringify({ done: true, tokens: st.outputTokens }) }];
        },
      }),
    );
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await res.text();
    expect(body).toContain('{"delta":"Hi"}');
    expect(body).toContain('{"done":true,"tokens":9}');
    expect(calls).toEqual(["finalize"]);
    await new Promise((r) => setTimeout(r, 10));
    expect(captured.find((e) => e.type === "request_end")?.data).toMatchObject({
      stream: true,
      status: "success",
      outputTokens: 9,
      chunkCount: 2,
    });
    expect(captured.find((e) => e.type === "request_end")?.data?.ttftMs).not.toBeNull();

    // Empty stream leaves ttft/processing null
    captured = [];
    await (
      await runReq(
        makeStrategy({
          dispatch: async () => ({
            kind: "stream",
            chunks: (async function* () {
              /* empty */
            })(),
          }),
        }),
      )
    ).text();
    await new Promise((r) => setTimeout(r, 10));
    expect(captured.find((e) => e.type === "request_end")?.data).toMatchObject({
      stream: true,
      status: "success",
      ttftMs: null,
      processingMs: null,
    });

    // Mid-stream error skips finalizeStream and emits multi-event adaptStreamError
    calls.length = 0;
    captured = [];
    const failRes = await runReq(
      makeStrategy({
        dispatch: async () => ({
          kind: "stream",
          chunks: (async function* () {
            yield { kind: "delta", text: "ok" } as FakeChunk;
            throw new Error("socket reset");
          })(),
        }),
        finalizeStream: () => {
          calls.push("finalize");
          return [{ data: "never" }];
        },
        adaptStreamError: () => [
          { event: "error", data: '{"type":"error"}' },
          { data: '{"type":"message_stop"}' },
        ],
      }),
    );
    const failBody = await failRes.text();
    expect(failBody).toContain('{"delta":"ok"}');
    expect(failBody).toContain("event: error");
    expect(failBody).toContain('"message_stop"');
    expect(calls).toEqual([]);
    await new Promise((r) => setTimeout(r, 10));
    expect(captured.find((e) => e.type === "request_end")?.data).toMatchObject({
      stream: true,
      status: "error",
      statusCode: 200,
    });
  });
});

describe("core/runner stream lifecycle & cancellation", () => {
  const setupCancel = (body: ReadableStream<Uint8Array>, signal?: AbortSignal) => {
    const end = Promise.withResolvers<LogEvent>();
    const log = vi.spyOn(logEmitter, "emitLog").mockImplementation((ev) => {
      if (ev.type === "request_end") end.resolve(ev);
    });
    const strategy = {
      name: "copilot-openai-direct",
      prepare: vi.fn(() => ({})),
      dispatch: vi.fn(async (_req: object, ctx: RequestContext) => ({
        kind: "stream" as const,
        chunks: events(new Response(body), ctx.signal),
      })),
      adaptJson: vi.fn(() => ({})),
      adaptChunk: vi.fn((chunk: ServerSentEvent) => [{ data: chunk.data }]),
      adaptStreamError: vi.fn(() => [{ data: "error" }]),
      describeEndLog: () => ({}),
      initStreamState: () => ({}),
      finalizeStream: vi.fn(() => [{ data: "final" }]),
    } satisfies Strategy<object, object, object, object, ServerSentEvent, { data: string }, object>;
    const app = new Hono();
    app.onError(() => new Response("aborted", { status: 499 }));
    app.get("/", (c) =>
      execute(c, makeCtx({ stream: true, ...(signal ? { signal } : {}) }), strategy, {}),
    );
    return { app, strategy, log, end };
  };

  test.each(["body", "request", "context"] as const)(
    "%s cancellation wakes pending read and logs once without finalization",
    async (source) => {
      const controller = new AbortController();
      const pending = Promise.withResolvers<void>();
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({
        start: (c) => c.enqueue(new TextEncoder().encode("data: first\n\n")),
        pull: () => pending.resolve(),
        cancel,
      });
      const { app, strategy, log, end } = setupCancel(
        body,
        source === "context" ? controller.signal : undefined,
      );
      const res = await app.request("/", source === "request" ? { signal: controller.signal } : {});
      const reader = res.body!.getReader();
      await reader.read();
      await pending.promise;
      if (source === "body") await reader.cancel();
      else controller.abort(null);
      expect((await end.promise).data?.status).toBe("cancelled");
      expect(strategy.adaptChunk).toHaveBeenCalledTimes(1);
      expect(strategy.finalizeStream).not.toHaveBeenCalled();
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
      expect(log).toHaveBeenCalledTimes(1);
    },
  );

  test("handles pre-header cancel, already-aborted context, late dispatch after abort, backpressure abort, and natural completion", async () => {
    // Already aborted
    const s0 = setupCancel(new ReadableStream(), AbortSignal.abort(0));
    expect((await s0.app.request("/")).status).toBe(499);
    expect(s0.strategy.dispatch).not.toHaveBeenCalled();
    expect(s0.log.mock.calls[0]?.[0].data?.status).toBe("cancelled");
    vi.restoreAllMocks();

    // Pre-header cancel
    const c1 = new AbortController();
    const started1 = Promise.withResolvers<void>();
    const s1 = setupCancel(new ReadableStream());
    s1.strategy.dispatch.mockImplementation(async (_r, ctx) => {
      started1.resolve();
      await new Promise((_res, rej) =>
        ctx.signal!.addEventListener("abort", () => rej(ctx.signal!.reason), { once: true }),
      );
      throw new Error("unreachable");
    });
    const p1 = s1.app.request("/", { signal: c1.signal });
    await started1.promise;
    c1.abort(false);
    expect((await p1).status).toBe(499);
    expect(s1.log.mock.calls[0]?.[0].data?.status).toBe("cancelled");
    vi.restoreAllMocks();

    // Late dispatch after abort
    const c2 = new AbortController();
    const started2 = Promise.withResolvers<void>();
    const release2 = Promise.withResolvers<void>();
    const cancel2 = vi.fn();
    const b2 = new ReadableStream<Uint8Array>({ cancel: cancel2 });
    const s2 = setupCancel(b2);
    s2.strategy.dispatch.mockImplementation(async (_r, ctx) => {
      started2.resolve();
      await release2.promise;
      return { kind: "stream", chunks: events(new Response(b2), ctx.signal) };
    });
    const p2 = s2.app.request("/", { signal: c2.signal });
    await started2.promise;
    c2.abort("");
    release2.resolve();
    await p2;
    expect((await s2.end.promise).data?.status).toBe("cancelled");
    expect(cancel2).toHaveBeenCalledTimes(1);
    expect(s2.strategy.adaptChunk).not.toHaveBeenCalled();
    vi.restoreAllMocks();

    // Backpressured writer raw abort
    const c3 = new AbortController();
    const blocked3 = Promise.withResolvers<void>();
    const cancel3 = vi.fn();
    const b3 = new ReadableStream<Uint8Array>({
      start: (c) =>
        c.enqueue(new TextEncoder().encode("data: first\n\ndata: second\n\ndata: third\n\n")),
      cancel: cancel3,
    });
    const s3 = setupCancel(b3);
    s3.strategy.adaptChunk.mockImplementation((ch) => {
      if (ch.data === "second") blocked3.resolve();
      return [{ data: ch.data }];
    });
    await s3.app.request("/", { signal: c3.signal });
    await blocked3.promise;
    c3.abort(0);
    expect((await s3.end.promise).data?.status).toBe("cancelled");
    expect(cancel3).toHaveBeenCalledTimes(1);
    expect(s3.strategy.adaptChunk).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();

    // Natural completion
    const cancel4 = vi.fn();
    const b4 = new ReadableStream<Uint8Array>({
      start: (c) => {
        c.enqueue(new TextEncoder().encode("data: tail"));
        c.close();
      },
      cancel: cancel4,
    });
    const s4 = setupCancel(b4);
    expect(await (await s4.app.request("/")).text()).toBe("data: tail\n\ndata: final\n\n");
    expect(s4.strategy.finalizeStream).toHaveBeenCalledTimes(1);
    expect(cancel4).not.toHaveBeenCalled();
    expect(s4.log.mock.calls[0]?.[0].data?.status).toBe("success");
  });

  test("Anthropic error event logs as error without finalizeStream, and client cancel stops adaptation", async () => {
    const release = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    let adapted = 0;
    let consumed = 0;
    const s1 = makePassthroughStrategy({
      name: "copilot-native",
      protocol: "anthropic",
      send: vi.fn().mockResolvedValue(
        (async function* () {
          try {
            yield { event: "ping", data: '{"type":"ping"}', id: null, retry: null };
            await release.promise;
            for (let i = 0; i < 20; i++) {
              consumed++;
              yield { event: "ping", data: '{"type":"ping"}', id: null, retry: null };
            }
          } finally {
            finished.resolve();
          }
        })(),
      ),
    });
    const origAdapt = s1.adaptChunk;
    s1.adaptChunk = (...a) => {
      adapted++;
      return origAdapt(...a);
    };
    const app1 = new Hono().post("/m", (c) =>
      execute(c, makeCtx({ format: "anthropic", stream: true }), s1, { model: "c", stream: true }),
    );
    const reader = (await app1.request("/m", { method: "POST" })).body!.getReader();
    await reader.read();
    await reader.cancel();
    release.resolve();
    await finished.promise;
    await new Promise((r) => setTimeout(r, 10));
    expect(adapted).toBe(1);
    expect(consumed).toBeLessThanOrEqual(1);

    // Anthropic error event -> logged as error, skips finalize
    captured = [];
    const s2 = makePassthroughStrategy({
      name: "copilot-native",
      protocol: "anthropic",
      send: vi.fn().mockResolvedValue(
        (async function* () {
          yield {
            event: "error",
            id: null,
            retry: null,
            data: '{"type":"error","error":{"type":"overloaded_error","message":"busy"}}',
          };
        })(),
      ),
    });
    const finalize = vi.fn(() => [{ data: "success footer" }]);
    s2.finalizeStream = finalize;
    const app2 = new Hono().post("/m", (c) =>
      execute(c, makeCtx({ format: "anthropic", stream: true }), s2, { model: "c", stream: true }),
    );
    const body = await (await app2.request("/m", { method: "POST" })).text();
    expect(finalize).not.toHaveBeenCalled();
    expect(body).toBe(
      'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"busy"}}\n\n',
    );
    expect(captured.filter((e) => e.type === "request_end")[0]?.data?.status).toBe("error");
  });

  test("partial terminal footer cancellation vs completed DONE over real Bun HTTP + pre-header outcomes", async () => {
    const makeTranslatedApp = (stream: ReadableStream<Uint8Array>) => {
      const end = Promise.withResolvers<Record<string, unknown>>();
      const log = vi.spyOn(logEmitter, "emitLog").mockImplementation((e) => {
        if (e.type === "request_end") end.resolve(e.data!);
      });
      const strategy = makeTranslatedStrategy({
        name: "copilot-chat-via-responses",
        mode: "chat-to-responses",
        toolCallDebug: false,
        send: async (_p, signal) => events(new Response(stream), signal),
      });
      const app = new Hono();
      app.onError((err, c) => forwardError(c, err));
      app.get("/", (c) =>
        execute(c, buildContext(c, "openai", {}, true), strategy, {
          model: "f",
          messages: [],
          stream: true,
          stream_options: { include_usage: true },
        }),
      );
      return { app, end, log, strategy };
    };
    const completedChunk = new TextEncoder().encode(
      `event: response.completed\ndata: ${JSON.stringify({
        type: "response.completed",
        response: {
          id: "f",
          model: "f",
          status: "completed",
          output: [],
          usage: { input_tokens: 10, output_tokens: 2 },
        },
      })}\n\n`,
    );

    // Partial footer abort -> cancelled
    const cancelA = vi.fn();
    const ctrlA = new AbortController();
    const {
      app: appA,
      end: endA,
      strategy: stA,
    } = makeTranslatedApp(
      new ReadableStream({ start: (c) => c.enqueue(completedChunk), cancel: cancelA }),
    );
    const adaptedSpy = vi.spyOn(stA, "adaptChunk");
    const resA = await appA.request("/", { signal: ctrlA.signal });
    const readerA = resA.body!.getReader();
    expect(new TextDecoder().decode((await readerA.read()).value)).not.toContain("[DONE]");
    expect(adaptedSpy.mock.calls[0]?.[1].respToChat?.done).toBe(true);
    ctrlA.abort();
    expect(await endA.promise).toMatchObject({ status: "cancelled", statusCode: 200 });
    expect(cancelA).toHaveBeenCalledTimes(1);
    await readerA.cancel();
    vi.restoreAllMocks();

    // Real Bun HTTP cancel after [DONE] -> success
    const cancelB = vi.fn();
    const { app: appB, end: endB } = makeTranslatedApp(
      new ReadableStream({ start: (c) => c.enqueue(completedChunk), cancel: cancelB }),
    );
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: appB.fetch });
    try {
      const resB = await fetch(server.url);
      const readerB = resB.body!.getReader();
      let text = "";
      while (!text.includes("[DONE]")) {
        const ch = await readerB.read();
        if (ch.done) break;
        text += new TextDecoder().decode(ch.value);
      }
      expect(text).toContain('"completion_tokens":2');
      await readerB.cancel();
      expect(await endB.promise).toMatchObject({
        status: "success",
        statusCode: 200,
        outputTokens: 2,
      });
      expect(cancelB).toHaveBeenCalledTimes(1);
    } finally {
      server.stop(true);
    }

    // Pre-header cancel / timeout / upstream error
    for (const kind of ["cancel", "timeout", "upstream-error"] as const) {
      vi.restoreAllMocks();
      const ctrl = new AbortController();
      const err =
        kind === "upstream-error"
          ? new HTTPError("rejected", 429)
          : new DOMException("abort", kind === "timeout" ? "TimeoutError" : "AbortError");
      const end = Promise.withResolvers<Record<string, unknown>>();
      vi.spyOn(logEmitter, "emitLog").mockImplementation((e) => {
        if (e.type === "request_end") end.resolve(e.data!);
      });
      const st = makeTranslatedStrategy({
        name: "copilot-chat-via-responses",
        mode: "chat-to-responses",
        toolCallDebug: false,
        send: async () => {
          ctrl.abort(new DOMException("left", "AbortError"));
          throw err;
        },
      });
      const app = new Hono();
      app.onError((e, c) => forwardError(c, e));
      app.get("/", (c) =>
        execute(c, { ...buildContext(c, "openai", {}, false), signal: ctrl.signal }, st, {
          model: "f",
          messages: [],
          stream: false,
        }),
      );
      const res = await app.request("/");
      const status = kind === "cancel" ? 499 : kind === "timeout" ? 504 : 429;
      expect(res.status).toBe(status);
      expect(await end.promise).toMatchObject({
        status: kind === "cancel" ? "cancelled" : "error",
        statusCode: status,
      });
    }
  });

  test("emits serialized SSE keepalives during silent buffering, skips Gemini, and stops on terminal/inline-error/catch/cancel", async () => {
    // 1. Deterministic silent buffering: release final chunk only after observing `: keepalive`.
    const releaseEmit = Promise.withResolvers<void>();
    const releaseEof = Promise.withResolvers<void>();
    const strategy = {
      name: "copilot-openai-direct" as const,
      prepare: (p: { model: string }) => p,
      dispatch: async () => ({
        kind: "stream" as const,
        chunks: (async function* () {
          yield { event: null, id: null, retry: null, data: "hold" };
          await releaseEmit.promise;
          yield { event: null, id: null, retry: null, data: "terminal" };
          await releaseEof.promise;
        })(),
      }),
      adaptJson: (r: unknown) => r,
      initStreamState: () => ({}),
      adaptChunk: (ch: { data: string }) =>
        ch.data === "terminal" ? [{ data: '{"step":1}' }, { data: "[DONE]" }] : [],
      isStreamTerminal: (ch: { data: string }) => ch.data === "terminal",
      finalizeStream: () => [],
      adaptStreamError: () => [],
      describeEndLog: () => ({ model: "test" }),
    };

    const app = new Hono().post("/stream", (c) =>
      execute(
        c,
        makeCtx({ format: "openai", stream: true }),
        strategy,
        { model: "test" },
        { keepaliveMs: 15 },
      ),
    );
    const res = await app.request("/stream", { method: "POST" });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes(": keepalive\n\n")) {
      const next = await reader.read();
      if (next.done) break;
      seen += decoder.decode(next.value, { stream: true });
    }
    expect(seen).toContain(": keepalive\n\n");
    releaseEmit.resolve();
    // Keep upstream generator pending past several keepalive intervals to verify terminal stops keepalives.
    await Bun.sleep(50);
    releaseEof.resolve();
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      seen += decoder.decode(next.value, { stream: true });
    }
    expect(seen).toContain('data: {"step":1}\n\ndata: [DONE]\n\n');
    expect(seen.trimEnd().endsWith("data: [DONE]")).toBe(true);

    // 2. keepaliveMs: 0 disables keepalives; Gemini skips `: keepalive` even when keepaliveMs > 0.
    const makeSlowStrategy = () => ({
      name: "copilot-openai-direct" as const,
      prepare: (p: { model: string }) => p,
      dispatch: async () => ({
        kind: "stream" as const,
        chunks: (async function* () {
          yield { event: null, id: null, retry: null, data: "hold" };
          await Bun.sleep(45);
          yield { event: null, id: null, retry: null, data: "emit" };
        })(),
      }),
      adaptJson: (r: unknown) => r,
      initStreamState: () => ({}),
      adaptChunk: (ch: { data: string }) => (ch.data === "emit" ? [{ data: '{"ok":true}' }] : []),
      adaptStreamError: () => [],
      describeEndLog: () => ({ model: "test" }),
    });

    const appOff = new Hono().post("/stream", (c) =>
      execute(
        c,
        makeCtx({ format: "openai", stream: true }),
        makeSlowStrategy(),
        { model: "test" },
        { keepaliveMs: 0 },
      ),
    );
    const offBody = await (await appOff.request("/stream", { method: "POST" })).text();
    expect(offBody).not.toContain(": keepalive");
    expect(offBody).toContain('data: {"ok":true}\n\n');

    const appGemini = new Hono().post("/stream", (c) =>
      execute(
        c,
        makeCtx({ format: "gemini", stream: true }),
        makeSlowStrategy(),
        { model: "test" },
        { keepaliveMs: 15 },
      ),
    );
    const geminiBody = await (await appGemini.request("/stream", { method: "POST" })).text();
    expect(geminiBody).not.toContain(": keepalive");
    expect(geminiBody).toContain('data: {"ok":true}\n\n');
  });

  test("stops keepalives immediately after inline stream error and closes upstream without waiting for delayed EOF", async () => {
    const releaseEof = Promise.withResolvers<void>();
    let upstreamCancelled = false;
    const s = makePassthroughStrategy({
      name: "copilot-native",
      protocol: "anthropic",
      send: async () =>
        (async function* () {
          try {
            yield {
              event: "error",
              id: null,
              retry: null,
              data: '{"type":"error","error":{"type":"overloaded_error","message":"busy"}}',
            };
            await releaseEof.promise;
          } finally {
            upstreamCancelled = true;
          }
        })(),
    });
    const app = new Hono().post("/m", (c) =>
      execute(
        c,
        makeCtx({ format: "anthropic", stream: true }),
        s,
        { model: "c", stream: true },
        { keepaliveMs: 15 },
      ),
    );
    const res = await app.request("/m", { method: "POST" });
    const body = await res.text();
    releaseEof.resolve();
    expect(upstreamCancelled).toBe(true);
    expect(body).toContain("event: error");
    expect(body).not.toContain(": keepalive");
    expect(captured.filter((e) => e.type === "request_end")[0]?.data).toMatchObject({
      status: "error",
      error: "upstream stream error event",
    });
  });

  test("stops keepalives in catch path, deduplicates under backpressure, and releases upstream on cancel", async () => {
    // 1. Mid-stream throw while client stalls reading: no trailing keepalive after error event.
    const appErr = new Hono().post("/err", (c) =>
      execute(
        c,
        makeCtx({ format: "openai", stream: true }),
        {
          name: "copilot-openai-direct" as const,
          prepare: (p: { model: string }) => p,
          dispatch: async () => ({
            kind: "stream" as const,
            chunks: (async function* () {
              yield { event: null, id: null, retry: null, data: "hold" };
              await Bun.sleep(20);
              throw new Error("boom");
            })(),
          }),
          adaptJson: (r: unknown) => r,
          initStreamState: () => ({}),
          adaptChunk: () => [],
          adaptStreamError: () => [{ data: '{"error":"stream_failed"}' }],
          describeEndLog: () => ({ model: "test" }),
        },
        { model: "test" },
        { keepaliveMs: 10 },
      ),
    );
    const errRes = await appErr.request("/err", { method: "POST" });
    await Bun.sleep(60);
    const errBody = await errRes.text();
    expect(errBody.trimEnd().endsWith('data: {"error":"stream_failed"}')).toBe(true);

    // 2. Backpressure deduplication + cancel during stalled keepalive write logs request_end once.
    captured = [];
    const upstreamDone = Promise.withResolvers<void>();
    const ctrl = new AbortController();
    const appBp = new Hono().post("/bp", (c) =>
      execute(
        c,
        makeCtx({ format: "openai", stream: true, signal: ctrl.signal }),
        {
          name: "copilot-openai-direct" as const,
          prepare: (p: { model: string }) => p,
          dispatch: async (_p, ctx) => ({
            kind: "stream" as const,
            chunks: (async function* () {
              try {
                await new Promise<void>((_, reject) => {
                  ctx.signal?.addEventListener("abort", () => reject(ctx.signal?.reason), {
                    once: true,
                  });
                });
                yield { event: null, id: null, retry: null, data: "[DONE]" };
              } finally {
                upstreamDone.resolve();
              }
            })(),
          }),
          adaptJson: (r: unknown) => r,
          initStreamState: () => ({}),
          adaptChunk: () => [],
          adaptStreamError: () => [],
          describeEndLog: () => ({ model: "test" }),
        },
        { model: "test" },
        { keepaliveMs: 10 },
      ),
    );
    const bpRes = await appBp.request("/bp", { method: "POST" });
    // Do not read body so TransformStream applies backpressure across multiple timer intervals.
    await Bun.sleep(55);
    ctrl.abort(new DOMException("client gone", "AbortError"));
    await upstreamDone.promise;
    await bpRes.body?.cancel();
    await Bun.sleep(15);
    const endEvents = captured.filter((e) => e.type === "request_end");
    expect(endEvents).toHaveLength(1);
    expect(endEvents[0]?.data).toMatchObject({ status: "cancelled" });
  });

  test("maps Gemini mid-stream TimeoutError (direct upstream and ctx.signal) to 504 DEADLINE_EXCEEDED while client AbortError stays cancelled", async () => {
    const geminiPayload = {
      model: "gemini-4-neon",
      stream: true,
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
    };

    // 1. Direct upstream TimeoutError (!signal.aborted)
    captured = [];
    const directStrategy = makeTranslatedStrategy({
      name: "gemini-chat",
      mode: "gemini-to-chat",
      send: async () =>
        (async function* () {
          throw new DOMException("upstream read timed out", "TimeoutError");
          yield { event: null, id: null, retry: null, data: "[DONE]" };
        })(),
    });
    const appDirect = new Hono().post("/g", (c) =>
      execute(c, makeCtx({ format: "gemini", stream: true }), directStrategy, geminiPayload, {
        keepaliveMs: 0,
      }),
    );
    const directBody = await (await appDirect.request("/g", { method: "POST" })).text();
    expect(directBody).toContain('"code":504');
    expect(directBody).toContain('"status":"DEADLINE_EXCEEDED"');
    expect(directBody).toContain('"Upstream stream timed out"');
    expect(captured.filter((e) => e.type === "request_end")[0]?.data).toMatchObject({
      status: "error",
    });

    // 2. ctx.signal deadline TimeoutError
    captured = [];
    const timeoutCtrl = new AbortController();
    const started = Promise.withResolvers<void>();
    const signalTimeoutStrategy = makeTranslatedStrategy({
      name: "gemini-chat",
      mode: "gemini-to-chat",
      send: async (_p, signal) =>
        (async function* () {
          started.resolve();
          await new Promise<void>((_, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
          yield { event: null, id: null, retry: null, data: "[DONE]" };
        })(),
    });
    const appSignalTimeout = new Hono().post("/g", (c) =>
      execute(
        c,
        makeCtx({ format: "gemini", stream: true, signal: timeoutCtrl.signal }),
        signalTimeoutStrategy,
        geminiPayload,
        { keepaliveMs: 0 },
      ),
    );
    const resTimeout = await appSignalTimeout.request("/g", { method: "POST" });
    await started.promise;
    timeoutCtrl.abort(new DOMException("The operation timed out.", "TimeoutError"));
    const timeoutBody = await resTimeout.text();
    expect(timeoutBody).toContain('"code":504');
    expect(timeoutBody).toContain('"status":"DEADLINE_EXCEEDED"');
    expect(timeoutBody).toContain('"Upstream stream timed out"');
    expect(captured.filter((e) => e.type === "request_end")[0]?.data).toMatchObject({
      status: "error",
    });

    // 3. Client cancel AbortError emits no error frame and logs cancelled
    captured = [];
    const cancelEnd = Promise.withResolvers<Record<string, unknown>>();
    const cancelListener = (e: LogEvent) => {
      if (e.type === "request_end" && e.data) cancelEnd.resolve(e.data);
    };
    logEmitter.on("log", cancelListener);
    try {
      const cancelCtrl = new AbortController();
      const cancelStarted = Promise.withResolvers<void>();
      const cancelStrategy = makeTranslatedStrategy({
        name: "gemini-chat",
        mode: "gemini-to-chat",
        send: async (_p, signal) =>
          (async function* () {
            cancelStarted.resolve();
            await new Promise<void>((_, reject) => {
              signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
            yield { event: null, id: null, retry: null, data: "[DONE]" };
          })(),
      });
      const appCancel = new Hono().post("/g", (c) =>
        execute(
          c,
          makeCtx({ format: "gemini", stream: true, signal: cancelCtrl.signal }),
          cancelStrategy,
          geminiPayload,
          { keepaliveMs: 0 },
        ),
      );
      const resCancel = await appCancel.request("/g", { method: "POST" });
      await cancelStarted.promise;
      cancelCtrl.abort(new DOMException("client closed", "AbortError"));
      const cancelBody = await resCancel.text();
      expect(cancelBody).toBe("");
      expect(await cancelEnd.promise).toMatchObject({ status: "cancelled" });
    } finally {
      logEmitter.off("log", cancelListener);
    }
  });
});
