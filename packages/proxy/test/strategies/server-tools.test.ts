import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";

const { search } = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock("../../src/lib/server-tools/tavily", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/server-tools/tavily")>()),
  searchTavily: search,
}));

import type { RequestContext } from "../../src/core/context";
import { TavilyError } from "../../src/lib/server-tools/tavily";
import { state } from "../../src/lib/state";
import type { ServerToolContext } from "../../src/protocols/anthropic/preprocess";
import type {
  AnthropicMessagesPayload,
  AnthropicResponse,
  AnthropicStreamEventData,
} from "../../src/protocols/anthropic/types";
import { consumeStreamToResponse } from "../../src/protocols/translate/consume-stream";
import { translateToAnthropic } from "../../src/protocols/translate/non-stream-translation";
import {
  decorate,
  type DecorateInput,
  type ServerToolExecutorFn,
  withServerToolInterception,
} from "../../src/strategies/support/server-tools";
import { type LogEvent, logEmitter } from "../../src/util/logger";
import { events } from "../../src/util/sse";

const makePayload = (
  overrides: Partial<AnthropicMessagesPayload> = {},
): AnthropicMessagesPayload => ({
  model: "claude-sonnet-4",
  max_tokens: 4096,
  messages: [{ role: "user", content: "What is the weather?" }],
  system: null,
  metadata: null,
  stop_sequences: null,
  stream: null,
  temperature: null,
  top_p: null,
  top_k: null,
  tools: null,
  tool_choice: null,
  thinking: null,
  service_tier: null,
  ...overrides,
});

const makeResp = (overrides: Partial<AnthropicResponse> = {}): AnthropicResponse => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-4",
  content: [{ type: "text", text: "Hi!" }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: {
    input_tokens: 10,
    output_tokens: 5,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    service_tier: null,
  },
  ...overrides,
});

const makeReqCtx = (overrides: Partial<RequestContext> = {}): RequestContext => ({
  requestId: "01TESTDEC0000000000000000",
  startTime: performance.now(),
  path: "/v1/messages",
  format: "anthropic",
  stream: false,
  accountName: "acct",
  keyId: "key-acct",
  userAgent: null,
  anthropicBeta: null,
  sessionId: "sess",
  clientName: "test",
  clientVersion: null,
  ...overrides,
});

const pureCtx: ServerToolContext = {
  serverSideToolNames: ["web_search"],
  hasServerSideTools: true,
  allServerSide: true,
};
const emptyCtx: ServerToolContext = {
  serverSideToolNames: [],
  hasServerSideTools: false,
  allServerSide: false,
};

async function runDecorate(
  overrides: Partial<DecorateInput> & { stream?: boolean; noExtras?: boolean } = {},
  init?: RequestInit,
): Promise<{ response: Response; logs: LogEvent[] }> {
  const logs: LogEvent[] = [];
  const h = (e: LogEvent) => logs.push(e);
  logEmitter.on("log", h);
  try {
    const app = new Hono();
    app.post("/x", (c) => {
      const payload = overrides.payload ?? makePayload();
      return decorate({
        c,
        ctx: overrides.ctx ?? makeReqCtx({ stream: overrides.stream ?? false }),
        model: overrides.model ?? payload.model,
        payload,
        serverToolContext: overrides.serverToolContext ?? emptyCtx,
        sendRequest: overrides.sendRequest ?? (async () => makeResp()),
        ...(overrides.noExtras
          ? {}
          : { getExtras: overrides.getExtras ?? (() => ({ routingPath: "translated" })) }),
        ...(overrides.options ? { options: overrides.options } : {}),
      });
    });
    const response = await app.request("http://localhost/x", { method: "POST", ...init });
    const bodyText = await response.text();
    return {
      response: new Response(bodyText, { status: response.status, headers: response.headers }),
      logs,
    };
  } finally {
    logEmitter.off("log", h);
  }
}

const savedKey = state.stWebSearchApiKey;
beforeEach(() => {
  state.stWebSearchApiKey = "synthetic-web-key";
  search.mockReset();
});
afterEach(() => {
  state.stWebSearchApiKey = savedKey;
  vi.restoreAllMocks();
});

describe("decorate()", () => {
  test("passes through JSON, handles sparse usage without extras, and logs errors/extras", async () => {
    const { response: okRes, logs: okLogs } = await runDecorate();
    expect(okRes.status).toBe(200);
    expect(((await okRes.json()) as AnthropicResponse).content[0]?.type).toBe("text");
    expect(okLogs.find((e) => e.type === "request_end")?.data).toMatchObject({
      status: "success",
      serverToolsUsed: true,
      routingPath: "translated",
      stream: false,
    });

    const sparse = { ...makeResp(), usage: undefined } as unknown as AnthropicResponse;
    const { logs: sparseLogs } = await runDecorate({
      noExtras: true,
      sendRequest: async () => sparse,
    });
    const sparseEnd = sparseLogs.find((e) => e.type === "request_end")?.data;
    expect(sparseEnd).toMatchObject({ inputTokens: 0, outputTokens: 0, status: "success" });
    expect(sparseEnd).not.toHaveProperty("routingPath");

    for (const noExtras of [true, false]) {
      const { response: errRes, logs: errLogs } = await runDecorate({
        noExtras,
        sendRequest: async () => {
          throw new Error("upstream boom");
        },
      });
      expect(errRes.status).toBe(500);
      const end = errLogs.find((e) => e.type === "request_end")?.data;
      expect(end).toMatchObject({ status: "error", serverToolsUsed: true });
      if (noExtras) expect(end).not.toHaveProperty("routingPath");
      else expect(end?.routingPath).toBe("translated");
    }
  });

  test("cancels pending tool executor on request abort and logs one cancelled event", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<AbortSignal>();
    const sendRequest = vi.fn();
    const executor: ServerToolExecutorFn = (_n, _i, _id, signal) =>
      new Promise((_res, rej) => {
        started.resolve(signal!);
        signal!.addEventListener("abort", () => rej(signal!.reason), { once: true });
      });
    const pending = runDecorate(
      { serverToolContext: pureCtx, sendRequest, stream: true, options: { executor } },
      { signal: controller.signal },
    );
    const signal = await started.promise;
    controller.abort(new Error("client left"));
    const { response, logs } = await pending;
    expect(response.status).toBe(500);
    expect(signal.aborted).toBe(true);
    expect(sendRequest).not.toHaveBeenCalled();
    expect(logs.filter((e) => e.type === "request_end")[0]?.data).toMatchObject({
      status: "cancelled",
      serverToolsUsed: true,
    });
  });

  test.each([false, true])(
    "pure synthesis preserves stop reasons, stop_sequence, and refusals (stream=%s)",
    async (stream) => {
      const verify = async (synthesized: AnthropicResponse) => {
        const executor = vi.fn().mockResolvedValue({ content: [], textContent: "result" });
        const { response, logs } = await runDecorate({
          serverToolContext: pureCtx,
          sendRequest: vi.fn().mockResolvedValue(synthesized),
          stream,
          options: { executor },
        });
        expect(response.status).toBe(200);
        const expectedText = synthesized.content
          .flatMap((b) => (b.type === "text" ? [b.text] : []))
          .join("\n\n");
        if (stream) {
          expect(response.headers.get("content-type")).toContain("text/event-stream");
          const frames = (await Array.fromAsync(events(response))).map(
            (e) => JSON.parse(e.data) as AnthropicStreamEventData,
          );
          expect(frames.filter((e) => e.type === "message_delta")).toMatchObject([
            {
              delta: {
                stop_reason: synthesized.stop_reason,
                stop_sequence: synthesized.stop_sequence,
              },
              usage: { output_tokens: 7, cache_read_input_tokens: 11 },
            },
          ]);
          expect(frames.filter((e) => e.type === "message_stop")).toHaveLength(1);
          expect(
            frames
              .flatMap((e) =>
                e.type === "content_block_delta" && e.delta.type === "text_delta"
                  ? [e.delta.text]
                  : [],
              )
              .join(""),
          ).toBe(expectedText);
        } else {
          const body = (await response.json()) as AnthropicResponse;
          expect(body).toMatchObject({
            stop_reason: synthesized.stop_reason,
            stop_sequence: synthesized.stop_sequence,
            usage: { input_tokens: 20, output_tokens: 7, cache_read_input_tokens: 11 },
          });
          expect(body.content.at(-1)).toEqual({ type: "text", text: expectedText });
        }
        expect(logs.filter((e) => e.type === "request_end")[0]?.data).toMatchObject({
          status: "success",
          stopReason: synthesized.stop_reason,
          inputTokens: 20,
          outputTokens: 7,
        });
      };

      for (const [stop_reason, stop_sequence] of [
        ["refusal", null],
        ["max_tokens", null],
        ["stop_sequence", "STOP"],
        ["end_turn", null],
      ] as const) {
        await verify(
          makeResp({
            content: [{ type: "text", text: "Explanation \n" }],
            stop_reason,
            stop_sequence,
            usage: {
              input_tokens: 20,
              output_tokens: 7,
              cache_read_input_tokens: 11,
              cache_creation_input_tokens: null,
              service_tier: null,
            },
          }),
        );
      }

      for (const refusal of ["Cannot comply.\n", "", null, undefined]) {
        const chunks = [
          { choices: [{ delta: { content: "Intro: " }, finish_reason: null }] },
          { choices: [{ delta: { refusal }, finish_reason: "content_filter" }] },
          {
            choices: [],
            usage: {
              prompt_tokens: 31,
              completion_tokens: 7,
              total_tokens: 38,
              prompt_tokens_details: { cached_tokens: 11 },
            },
          },
        ];
        const resp = await consumeStreamToResponse(
          events(new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(""))),
        );
        const synthesized = translateToAnthropic(resp, "test");
        expect(synthesized.stop_reason).toBe(refusal ? "refusal" : "end_turn");
        await verify(synthesized);
      }
    },
  );
});

describe("withServerToolInterception boundaries", () => {
  const mk = (messages: unknown[]) =>
    makePayload({ messages: messages as AnthropicMessagesPayload["messages"] });

  test.each([
    { messages: [] },
    { messages: [{ role: "assistant", content: "context" }] },
    { messages: [{ role: "user", content: 42 }] },
  ])("skips search when no usable user query: %j", async ({ messages }) => {
    const ans = makeResp();
    const send = vi.fn().mockResolvedValue(ans);
    expect(await withServerToolInterception(mk([...messages]), pureCtx, send, "f")).toBe(ans);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ tools: null, tool_choice: null });
    expect(search).not.toHaveBeenCalled();
  });

  test("handles mixed user blocks, sparse synthesis/mixed responses, and paging params", async () => {
    search.mockResolvedValueOnce({
      content: { type: "web_search_tool_result_error", error_code: "unavailable" },
      textContent: "No results",
    });
    const res = await withServerToolInterception(
      mk([
        {
          role: "user",
          content: [{ type: "text", text: "query" }, { type: "image" }, { type: "text", text: 3 }],
        },
      ]),
      pureCtx,
      vi.fn().mockResolvedValue({ model: "m", id: "" }),
      "f",
    );
    expect(search).toHaveBeenCalledWith("synthetic-web-key", { query: "query" }, undefined);
    expect(res.id).toMatch(/^msg_/);
    expect(res.usage).toMatchObject({ input_tokens: 0, output_tokens: 0 });
    expect(res.content?.at(-1)).toEqual({ type: "text", text: "" });

    // Mixed mode numeric paging & absent query
    search.mockResolvedValueOnce({ content: [], textContent: "none" });
    const sendMixed = vi
      .fn()
      .mockResolvedValueOnce(
        makeResp({
          content: [
            { type: "tool_use", id: "c1", name: "web_search", input: { count: 2, offset: 0 } },
          ],
        }),
      )
      .mockResolvedValueOnce(makeResp());
    await withServerToolInterception(
      mk([{ role: "user", content: "q" }]),
      { ...pureCtx, allServerSide: false },
      sendMixed,
      "f",
    );
    expect(search).toHaveBeenCalledWith(
      "synthetic-web-key",
      { query: "", count: 2, offset: 0 },
      undefined,
    );
    expect(sendMixed).toHaveBeenCalledTimes(2);

    // Sparse mixed response skips tool loop
    const sparse = { id: "f", model: "m" };
    expect<unknown>(
      await withServerToolInterception(
        mk([]),
        { ...pureCtx, allServerSide: false },
        vi.fn().mockResolvedValue(sparse),
        "f",
      ),
    ).toBe(sparse);
  });

  test.each([new TavilyError("limit", 429, "rate_limit"), new Error("transport")])(
    "propagates search errors without retry: %#",
    async (error) => {
      search.mockRejectedValueOnce(error);
      const send = vi.fn();
      await expect(
        withServerToolInterception(mk([{ role: "user", content: "q" }]), pureCtx, send, "f"),
      ).rejects.toThrow(error.message);
      expect(search).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalled();
    },
  );
});
