import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { state } from "../../src/lib/state";
import { handleGeneration } from "../../src/routes/generation";
import type { LogEvent } from "../../src/util/logger";
import { logEmitter } from "../../src/util/logger";
import { installTestRouting, jsonResponse, routingHarness } from "../helpers/routing";

const handleCompletion = (c: Parameters<typeof handleGeneration>[0]) =>
  handleGeneration(c, "openai");

let harness: ReturnType<typeof routingHarness>;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let saved: typeof state;

const makeApp = () => {
  const app = new Hono();
  if (state.models) harness.copilot(state.models.data.map((e) => ({ ...e })));
  installTestRouting(app, harness.db);
  app.post("/v1/chat/completions", handleCompletion);
  return app;
};
const req = (body: Record<string, unknown>) =>
  new Request("http://localhost/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const streamRes = (chunks: string[], error?: Error) =>
  new Response(
    new ReadableStream({
      start(c) {
        const enc = new TextEncoder();
        for (const chunk of chunks) c.enqueue(enc.encode(chunk));
        if (error) c.error(error);
        else c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
const nonStreamBody = (overrides: Record<string, unknown> = {}) => ({
  id: "chatcmpl-test",
  object: "chat.completion",
  created: 1700000000,
  model: "gpt-4o-2024-08-06",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "Hello!" },
      finish_reason: "stop",
      logprobs: null,
    },
  ],
  usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  ...overrides,
});

async function captureLogs<T>(
  fn: () => T | Promise<T>,
): Promise<{ result: T; events: LogEvent[] }> {
  const events: LogEvent[] = [];
  const listener = (e: LogEvent) => events.push(e);
  logEmitter.on("log", listener);
  try {
    return { result: await fn(), events };
  } finally {
    logEmitter.off("log", listener);
  }
}

beforeEach(() => {
  harness = routingHarness();
  saved = { ...state };
  Object.assign(state, {
    copilotToken: "test-token",
    vsCodeVersion: "1.90.0",
    accountType: "individual",
    optToolCallDebug: false,
    models: {
      object: "list",
      data: [
        {
          id: "gpt-4o",
          name: "GPT-4o",
          object: "model",
          vendor: "openai",
          version: "2024-08-06",
          preview: false,
          policy: null,
          model_picker_enabled: true,
          capabilities: {
            family: "gpt-4o",
            object: "model_capabilities",
            type: "chat",
            tokenizer: "o200k_base",
            limits: {
              max_context_window_tokens: 128000,
              max_output_tokens: 16384,
              max_prompt_tokens: null,
              max_inputs: null,
            },
            supports: { tool_calls: true, parallel_tool_calls: null, dimensions: null },
          },
        },
      ],
    },
  });
  fetchSpy = vi.spyOn(globalThis, "fetch");
});

afterEach(() => {
  Object.assign(state, saved);
  vi.restoreAllMocks();
  harness.close();
});

describe("chat completions handler", () => {
  test("non-streaming: returns JSON, logs cached usage, and normalizes max_completion_tokens", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(
        nonStreamBody({
          usage: {
            prompt_tokens: 100,
            completion_tokens: 20,
            total_tokens: 120,
            prompt_tokens_details: { cached_tokens: 30 },
          },
        }),
      ),
    );
    const { result, events } = await captureLogs(() =>
      makeApp().request(req({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] })),
    );
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ id: "chatcmpl-test", model: "gpt-4o-2024-08-06" });
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(["request_start", "request_end"]),
    );
    expect(events.find((e) => e.type === "request_end")?.data).toMatchObject({
      inputTokens: 70,
      outputTokens: 20,
    });

    for (const [extra, expectedMax] of [
      [{}, 16384],
      [{ max_tokens: 1024 }, 1024],
      [{ max_tokens: 1024, max_completion_tokens: 2048 }, 2048],
    ] as const) {
      fetchSpy.mockImplementationOnce(async (_u: unknown, init?: RequestInit) => {
        const sent = JSON.parse(String(init?.body));
        expect(sent.max_completion_tokens).toBe(expectedMax);
        expect(sent.max_tokens).toBeUndefined();
        return jsonResponse(nonStreamBody());
      });
      expect(
        (
          await makeApp().request(
            req({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }], ...extra }),
          )
        ).status,
      ).toBe(200);
    }
  });

  test("streaming: returns SSE, logs model/usage/tool-call debug, and handles errors", async () => {
    state.optToolCallDebug = true;
    fetchSpy.mockResolvedValueOnce(jsonResponse(nonStreamBody()));
    const dbg = await captureLogs(() =>
      makeApp().request(
        req({
          model: "gpt-4o",
          tools: [{ type: "function", function: { name: "test_tool", description: "Test" } }],
          messages: [{ role: "user", content: "hi" }],
        }),
      ),
    );
    expect(
      dbg.events.find((e) => e.type === "request_start" && e.level === "debug")?.data,
    ).toMatchObject({
      toolDefinitions: ["test_tool"],
      toolDefinitionCount: 1,
    });

    fetchSpy.mockResolvedValueOnce(
      streamRes([
        `data: ${JSON.stringify({ id: "c1", model: "gpt-4o-2024-08-06", choices: [{ index: 0, delta: { content: "Hi", tool_calls: [{ index: 0, id: "call_1", function: { name: "test_fn", arguments: "{}" } }] } }] })}\n\n`,
        `data: ${JSON.stringify({ id: "c1", model: "gpt-4o-2024-08-06", choices: [], finish_reason: "tool_calls", usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 } })}\n\n`,
        "data: [DONE]\n\n",
      ]),
    );
    const streamed = await captureLogs(async () => {
      const res = await makeApp().request(
        req({ model: "gpt-4o", stream: true, messages: [{ role: "user", content: "hi" }] }),
      );
      const text = await res.text();
      await new Promise((r) => setTimeout(r, 20));
      return text;
    });
    expect(streamed.result).toContain("Hi");
    expect(streamed.events.some((e) => e.type === "sse_chunk" && e.level === "debug")).toBe(true);
    expect(streamed.events.find((e) => e.type === "request_end")?.data).toMatchObject({
      resolvedModel: "gpt-4o-2024-08-06",
      inputTokens: 50,
      outputTokens: 10,
      stopReason: "tool_calls",
      toolCallCount: 1,
    });

    // Debug disabled emits zero debug logs
    state.optToolCallDebug = false;
    fetchSpy.mockResolvedValueOnce(jsonResponse(nonStreamBody()));
    const quiet = await captureLogs(() =>
      makeApp().request(
        req({
          model: "gpt-4o",
          tools: [{ type: "function", function: { name: "t" } }],
          messages: [{ role: "user", content: "hi" }],
        }),
      ),
    );
    expect(quiet.events.filter((e) => e.level === "debug")).toHaveLength(0);

    // Network reject, HTTP 400, and mid-stream error
    const app = makeApp();
    app.onError((err, c) => c.json({ error: err.message }, 502));
    fetchSpy.mockRejectedValueOnce(
      Object.assign(new TypeError("upstream failed"), { code: "ECONNRESET" }),
    );
    const e1 = await captureLogs(() =>
      app.request(req({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] })),
    );
    expect(e1.events.find((e) => e.type === "request_end")?.data).toMatchObject({
      status: "error",
      statusCode: 502,
    });

    fetchSpy.mockResolvedValueOnce(jsonResponse({ error: "bad" }, 400));
    const e2 = await captureLogs(() =>
      app.request(req({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] })),
    );
    expect(e2.events.find((e) => e.type === "request_end")?.data?.status).toBe("error");

    fetchSpy.mockResolvedValueOnce(
      streamRes(
        ['data: {"id":"c1","model":"gpt-4o","choices":[{"delta":{"content":"Hi"},"index":0}]}\n\n'],
        new Error("reset"),
      ),
    );
    const e3 = await captureLogs(async () => {
      const r = await makeApp().request(
        req({ model: "gpt-4o", stream: true, messages: [{ role: "user", content: "hi" }] }),
      );
      await r.text();
      await new Promise((r2) => setTimeout(r2, 20));
    });
    expect(e3.events.find((e) => e.type === "request_end")?.data?.error).toContain("stream error");
  });
});
