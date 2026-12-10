import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CreateProviderInput } from "../../src/core/routing-types";
import * as tavilyModule from "../../src/lib/server-tools/tavily";
import { state } from "../../src/lib/state";
import type { AnthropicResponse } from "../../src/protocols/anthropic/types";
import { handleGeneration } from "../../src/routes/generation";
import * as transport from "../../src/upstream/transport";
import type { LogEvent } from "../../src/util/logger";
import { logEmitter } from "../../src/util/logger";
import type { ServerSentEvent } from "../../src/util/sse";
import { installTestRouting, jsonResponse, routingHarness } from "../helpers/routing";

const handleCompletion = (c: Parameters<typeof handleGeneration>[0]) =>
  handleGeneration(c, "anthropic");

const TAVILY_OK = {
  type: "web_search_tool_result" as const,
  content: [
    {
      type: "web_search_result" as const,
      url: "https://example.com",
      title: "Example",
      encrypted_content: "ZXhhbXBsZQ==",
    },
  ],
  textContent: "Example body",
};

const NATIVE_MODEL = {
  id: "claude-sonnet-4",
  name: "Claude Sonnet 4",
  object: "model",
  version: "2025-04-14",
  vendor: "anthropic",
  preview: false,
  model_picker_enabled: true,
  capabilities: {
    family: "claude",
    tokenizer: "cl100k_base",
    object: "model_capabilities",
    type: "chat",
    supports: { tool_calls: true, parallel_tool_calls: true, dimensions: null },
    limits: {
      max_context_window_tokens: 200000,
      max_output_tokens: 8192,
      max_prompt_tokens: null,
      max_inputs: null,
    },
  },
  policy: null,
  supported_endpoints: ["/v1/messages", "/chat/completions"],
};

let harness: ReturnType<typeof routingHarness>;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let saved: typeof state;

const makeApp = () => {
  const app = new Hono();
  installTestRouting(app, harness.db);
  app.post("/v1/messages", handleCompletion);
  return app;
};
const req = (body: Record<string, unknown>) =>
  new Request("http://localhost/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const selectUpstream = (
  overrides: Pick<CreateProviderInput, "name" | "base_url" | "format" | "api_key"> &
    Partial<CreateProviderInput>,
) => harness.bind(harness.upstream({ is_enabled: true, ...overrides }).id);

function streamResponse(chunks: string[], error?: Error): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (const chunk of chunks) c.enqueue(enc.encode(chunk));
        if (error) c.error(error);
        else c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

const chunkLine = (
  delta: Record<string, unknown>,
  opts: {
    model?: string;
    finishReason?: string | null;
    usage?: Record<string, unknown> | null;
  } = {},
) =>
  `data: ${JSON.stringify({
    id: "c1",
    object: "chat.completion.chunk",
    created: 1700000000,
    model: opts.model ?? "claude-sonnet-4",
    choices: [{ index: 0, delta, finish_reason: opts.finishReason ?? null, logprobs: null }],
    system_fingerprint: null,
    ...(opts.usage !== undefined ? { usage: opts.usage } : {}),
  })}\n\n`;

const openAIRes = (overrides: Record<string, unknown> = {}) => ({
  id: "chatcmpl-test",
  object: "chat.completion",
  created: 1700000000,
  model: "claude-sonnet-4",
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

const anthropicRes = (text = "Hello!"): AnthropicResponse => ({
  id: "msg_123",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-4",
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: {
    input_tokens: 10,
    output_tokens: 5,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    service_tier: null,
  },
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
    stWebSearchEnabled: false,
    stWebSearchApiKey: null,
    optToolCallDebug: false,
    copilotToken: "test-token",
    vsCodeVersion: "1.90.0",
    accountType: "individual",
    models: null,
  });
  fetchSpy = vi.spyOn(globalThis, "fetch");
});

afterEach(() => {
  Object.assign(state, saved);
  vi.restoreAllMocks();
  harness.close();
});

describe("messages handler (translated & streaming)", () => {
  test("non-streaming translates request/response and logs cached usage, thinking drop & tool debug", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(
        openAIRes({
          usage: {
            prompt_tokens: 100,
            completion_tokens: 20,
            total_tokens: 120,
            prompt_tokens_details: { cached_tokens: 40 },
          },
        }),
      ),
    );
    state.optToolCallDebug = true;
    const { result, events } = await captureLogs(() =>
      makeApp().request(
        req({
          model: "claude-sonnet-4-20250514",
          max_tokens: 4096,
          messages: [
            { role: "user", content: "hello" },
            { role: "assistant", content: "hi" },
          ],
          thinking: { type: "enabled", budget_tokens: 10000 },
          tools: [{ name: "get_weather", input_schema: { type: "object" } }],
        }),
      ),
    );
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      type: "message",
      role: "assistant",
      stop_reason: "end_turn",
    });
    expect(events.find((e) => e.type === "request_start")?.data).toMatchObject({
      messageCount: 2,
      toolCount: 1,
      format: "anthropic",
    });
    expect(events.find((e) => e.type === "request_end")?.data).toMatchObject({
      translatedModel: "claude-sonnet-4",
      inputTokens: 60,
      outputTokens: 20,
    });
    expect(events.some((e) => e.msg.includes("thinking parameter dropped"))).toBe(true);
    expect(events.some((e) => e.msg.includes("tool definitions"))).toBe(true);

    // Server-tool debug check log
    state.stWebSearchEnabled = true;
    state.stWebSearchApiKey = "tvly-key";
    fetchSpy.mockResolvedValueOnce(jsonResponse(openAIRes()));
    const stDebug = await captureLogs(() =>
      makeApp().request(
        req({
          model: "gpt-4o",
          max_tokens: 4096,
          messages: [{ role: "user", content: "hi" }],
          tools: [
            { name: "get_weather", input_schema: { type: "object" } },
            { name: "web_search", type: "web_search_20260209", input_schema: { type: "object" } },
          ],
        }),
      ),
    );
    expect(stDebug.events.some((e) => e.msg.includes("server-tool check"))).toBe(true);

    // No thinking / debug off emits neither debug log
    state.optToolCallDebug = false;
    state.stWebSearchEnabled = false;
    fetchSpy.mockResolvedValueOnce(jsonResponse(openAIRes()));
    const plain = await captureLogs(() =>
      makeApp().request(
        req({
          model: "claude-sonnet-4-20250514",
          max_tokens: 4096,
          messages: [{ role: "user", content: "hi" }],
        }),
      ),
    );
    expect(plain.events.some((e) => e.msg.includes("thinking parameter dropped"))).toBe(false);
    expect(plain.events.some((e) => e.msg.includes("tool definitions"))).toBe(false);
  });

  test("streaming translates SSE, skips blanks/trailing [DONE], logs tool_use debug, and handles errors", async () => {
    state.optToolCallDebug = true;
    fetchSpy.mockResolvedValueOnce(
      streamResponse([
        "\n\n",
        chunkLine(
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: { name: "get_weather", arguments: "" },
              },
            ],
          },
          { model: "claude-sonnet-4-resolved" },
        ),
        chunkLine({ tool_calls: [{ index: 0, function: { arguments: '{"loc":"NYC"}' } }] }),
        `data: ${JSON.stringify({
          id: "c1",
          model: "claude-sonnet-4-resolved",
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
        })}\n\n`,
        "data: [DONE]\n\n",
        chunkLine({ content: "ignored" }),
      ]),
    );
    const { result, events } = await captureLogs(async () => {
      const res = await makeApp().request(
        req({
          model: "claude-sonnet-4-20250514",
          max_tokens: 4096,
          stream: true,
          messages: [{ role: "user", content: "weather?" }],
          tools: [{ name: "get_weather", input_schema: { type: "object" } }],
        }),
      );
      const text = await res.text();
      await new Promise((r) => setTimeout(r, 20));
      return { status: res.status, text };
    });
    expect(result.status).toBe(200);
    expect(result.text).toContain("message_start");
    expect(events.some((e) => e.msg.includes("tool_use started"))).toBe(true);
    expect(events.find((e) => e.type === "request_end")?.data).toMatchObject({
      resolvedModel: "claude-sonnet-4-resolved",
      inputTokens: 50,
      outputTokens: 10,
      toolCallCount: 1,
      toolCallNames: ["get_weather"],
    });

    // Mid-stream error & upstream rejection
    fetchSpy.mockResolvedValueOnce(
      streamResponse([chunkLine({ content: "Hi" })], new Error("connection reset")),
    );
    const mid = await captureLogs(async () => {
      const r = await makeApp().request(
        req({
          model: "claude-sonnet-4-20250514",
          max_tokens: 4096,
          stream: true,
          messages: [{ role: "user", content: "hi" }],
        }),
      );
      const t = await r.text();
      await new Promise((r2) => setTimeout(r2, 20));
      return t;
    });
    expect(mid.result).toContain("error");
    expect(mid.events.find((e) => e.type === "request_end")?.data?.status).toBe("error");

    fetchSpy.mockRejectedValueOnce(
      Object.assign(new TypeError("upstream failed"), { code: "ECONNRESET" }),
    );
    const app = makeApp();
    app.onError((err, c) => c.json({ error: err.message }, 502));
    const fail = await captureLogs(() =>
      app.request(
        req({
          model: "claude-sonnet-4-20250514",
          max_tokens: 4096,
          messages: [{ role: "user", content: "hi" }],
        }),
      ),
    );
    expect(fail.events.find((e) => e.type === "request_end")?.data).toMatchObject({
      status: "error",
      statusCode: 502,
    });
  });

  test("server-side web_search synthesis & mixed-mode tool_choice rewrite", async () => {
    state.stWebSearchEnabled = true;
    state.stWebSearchApiKey = "tvly-test-key";

    const searchSpy = vi.spyOn(tavilyModule, "searchTavily").mockResolvedValueOnce(TAVILY_OK);
    const mockStream: AsyncGenerator<ServerSentEvent> = (async function* () {
      for (const data of [
        JSON.stringify({
          id: "c",
          object: "chat.completion.chunk",
          created: 1,
          model: "claude-sonnet-4",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "Synthesized answer" },
              finish_reason: null,
            },
          ],
        }),
        JSON.stringify({
          id: "c",
          object: "chat.completion.chunk",
          created: 1,
          model: "claude-sonnet-4",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        }),
        "[DONE]",
      ])
        yield { data, event: null, id: null, retry: null };
    })();
    vi.spyOn(transport, "sendCopilotOpenAI").mockResolvedValueOnce(mockStream);
    const res = await makeApp().request(
      req({
        model: "claude-sonnet-4-20250514",
        max_tokens: 4096,
        messages: [{ role: "user", content: [{ type: "text", text: "search the docs" }] }],
        tools: [
          { name: "web_search", type: "web_search_20260209", input_schema: { type: "object" } },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      content: [
        { type: "server_tool_use" },
        { type: "web_search_tool_result" },
        { type: "text", text: "Synthesized answer" },
      ],
      usage: { server_tool_use: { web_search_requests: 1 } },
    });
    expect(searchSpy).toHaveBeenCalledOnce();

    // Mixed-mode tool_choice rewrite
    for (const [targetTool, expectRewrite] of [
      ["web_search", true],
      ["get_weather", false],
    ] as const) {
      fetchSpy.mockResolvedValueOnce(
        streamResponse([
          chunkLine({ role: "assistant", content: "ok" }, { finishReason: "stop" }),
          "data: [DONE]\n\n",
        ]),
      );
      const { events } = await captureLogs(() =>
        makeApp().request(
          req({
            model: "claude-sonnet-4-20250514",
            max_tokens: 4096,
            messages: [{ role: "user", content: "query" }],
            tools: [
              { name: "get_weather", input_schema: { type: "object" } },
              { name: "web_search", type: "web_search_20250305", input_schema: { type: "object" } },
            ],
            tool_choice: { type: "tool", name: targetTool },
          }),
        ),
      );
      expect(events.some((e) => e.msg.includes("tool_choice rewritten"))).toBe(expectRewrite);
    }
  });
});

describe("messages handler (custom providers & router reject)", () => {
  test("routes to custom OpenAI & Anthropic providers, logs thinking drop, streaming usage, and errors", async () => {
    for (const [supportsReasoning, expectDrop] of [
      [false, true],
      [true, false],
    ] as const) {
      selectUpstream({
        name: `openai-${supportsReasoning}`,
        base_url: "https://api.example.com/v1",
        format: "chat_completions",
        api_key: "sk-test",
        supports_reasoning: supportsReasoning,
      });
      fetchSpy.mockResolvedValueOnce(jsonResponse(openAIRes({ model: "my-model" })));
      const { result, events } = await captureLogs(() =>
        makeApp().request(
          req({
            model: "my-model",
            max_tokens: 4096,
            messages: [{ role: "user", content: "hi" }],
            thinking: { type: "enabled", budget_tokens: 5000 },
          }),
        ),
      );
      expect(result.status).toBe(200);
      expect(events.some((e) => e.msg.includes("does not declare supports_reasoning"))).toBe(
        expectDrop,
      );
    }

    // Custom OpenAI streaming + fetch failure
    state.optToolCallDebug = true;
    fetchSpy.mockResolvedValueOnce(
      streamResponse([
        chunkLine(
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_p",
                type: "function",
                function: { name: "calc", arguments: '{"x":1}' },
              },
            ],
          },
          {
            model: "gpt-up",
            finishReason: "tool_calls",
            usage: {
              prompt_tokens: 12,
              completion_tokens: 4,
              total_tokens: 16,
              prompt_tokens_details: { cached_tokens: 2 },
            },
          },
        ),
        "data: [DONE]\n\n",
      ]),
    );
    const oaiStream = await captureLogs(async () => {
      const r = await makeApp().request(
        req({
          model: "gpt-v1",
          max_tokens: 4096,
          stream: true,
          messages: [{ role: "user", content: "1+1" }],
          tools: [{ name: "calc", input_schema: { type: "object" } }],
        }),
      );
      const t = await r.text();
      await new Promise((r2) => setTimeout(r2, 20));
      return t;
    });
    expect(oaiStream.result).toContain("event: message_start");
    expect(oaiStream.events.find((e) => e.type === "request_end")?.data).toMatchObject({
      resolvedModel: "gpt-up",
      inputTokens: 10,
      outputTokens: 4,
      toolCallCount: 1,
    });

    fetchSpy.mockRejectedValueOnce(new Error("provider unreachable"));
    expect(
      (
        await makeApp().request(
          req({ model: "gpt-v1", max_tokens: 4096, messages: [{ role: "user", content: "hi" }] }),
        )
      ).status,
    ).toBe(500);

    // Custom Anthropic passthrough + streaming + mid-stream error
    selectUpstream({
      name: "ant",
      base_url: "https://api.anthropic.com",
      format: "anthropic_messages",
      api_key: "sk-ant",
    });
    fetchSpy.mockResolvedValueOnce(jsonResponse(anthropicRes("From Anthropic")));
    expect(
      (
        await makeApp().request(
          req({ model: "claude-3", max_tokens: 4096, messages: [{ role: "user", content: "hi" }] }),
        )
      ).status,
    ).toBe(200);

    fetchSpy.mockResolvedValueOnce(
      streamResponse([
        'data: {"type":"message_start","message":{"id":"m1"}}\n\n',
        'data: {"type":"message_delta","usage":{"input_tokens":7,"output_tokens":3}}\n\n',
        "data: [DONE]\n\n",
      ]),
    );
    const antStream = await captureLogs(async () => {
      const r = await makeApp().request(
        req({
          model: "claude-3",
          max_tokens: 4096,
          stream: true,
          messages: [{ role: "user", content: "hi" }],
        }),
      );
      return r.text();
    });
    expect(antStream.events.find((e) => e.type === "request_end")?.data).toMatchObject({
      inputTokens: 7,
      outputTokens: 3,
    });

    fetchSpy.mockResolvedValueOnce(
      streamResponse(
        ['data: {"type":"message_start","message":{"id":"m1"}}\n\n'],
        new Error("reset"),
      ),
    );
    const antErr = await makeApp().request(
      req({
        model: "claude-3",
        max_tokens: 4096,
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      }),
    );
    expect(await antErr.text()).toContain("event: error");

    // Conversion-disabled rule rejects cleanly with 400 + 1 request_end
    harness.bind(harness.upstream().id, "chosen", { allow_conversion: false });
    const rejected = await captureLogs(() =>
      harness.request("/v1/messages", {
        model: "auto",
        max_tokens: 32,
        messages: [{ role: "user", content: "hi" }],
      }),
    );
    expect(rejected.result.status).toBe(400);
    expect(await rejected.result.json()).toMatchObject({
      type: "error",
      error: { type: "protocol_mismatch" },
    });
    expect(rejected.events.filter((e) => e.type === "request_end")).toHaveLength(1);
  });
});

describe("handleCopilotNative & server-tools branch", () => {
  beforeEach(() => {
    state.models = { object: "list", data: [NATIVE_MODEL] };
    harness.copilot([NATIVE_MODEL]);
  });

  test("native /v1/messages sends anthropic-version, streams SSE, falls back to chat, and retries effort", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(anthropicRes()));
    await makeApp().request(
      req({
        model: "claude-sonnet-4",
        max_tokens: 4096,
        messages: [{ role: "user", content: "hi" }],
      }),
    );
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("https://api.githubcopilot.com/v1/messages");
    expect(
      (fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string> | undefined)?.[
        "anthropic-version"
      ],
    ).toBe("2023-06-01");

    // Native stream
    fetchSpy.mockResolvedValueOnce(
      streamResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","model":"claude-sonnet-4","usage":{"input_tokens":10}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello!"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    );
    const sRes = await makeApp().request(
      req({
        model: "claude-sonnet-4",
        max_tokens: 4096,
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      }),
    );
    expect(sRes.headers.get("content-type")).toContain("text/event-stream");
    expect(await sRes.text()).toContain("Hello!");

    // Effort fallback retry
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: "invalid_reasoning_effort",
            message:
              'output_config.effort "max" is not supported by model claude-sonnet-4; supported values: [medium]',
          },
        },
        400,
      ),
    );
    fetchSpy.mockResolvedValueOnce(jsonResponse(anthropicRes("Fallback OK")));
    const effRes = await makeApp().request(
      req({
        model: "claude-sonnet-4",
        max_tokens: 4096,
        messages: [{ role: "user", content: "hi" }],
        output_config: { effort: "max" },
      }),
    );
    expect(effRes.status).toBe(200);
    expect(JSON.parse(String(fetchSpy.mock.calls.at(-1)?.[1]?.body)).output_config?.effort).toBe(
      "medium",
    );

    // Model without /v1/messages falls back to /chat/completions
    harness.copilot([{ id: "gpt-4o" }]);
    fetchSpy.mockResolvedValueOnce(jsonResponse(openAIRes({ model: "gpt-4o" })));
    await makeApp().request(
      req({ model: "gpt-4o", max_tokens: 4096, messages: [{ role: "user", content: "hi" }] }),
    );
    expect(fetchSpy.mock.calls.at(-1)?.[0]).toBe("https://api.githubcopilot.com/chat/completions");
  });

  test("native server-tools: non-stream, SSE replay, error forwarding, and effort fallback", async () => {
    state.stWebSearchEnabled = true;
    state.stWebSearchApiKey = "tvly-key";
    state.optToolCallDebug = true;
    const base = {
      model: "claude-sonnet-4",
      max_tokens: 4096,
      messages: [{ role: "user", content: "search the docs" }],
      tools: [
        { name: "web_search", type: "web_search_20250305", input_schema: { type: "object" } },
      ],
    };

    vi.spyOn(tavilyModule, "searchTavily").mockResolvedValue(TAVILY_OK);

    // Non-streaming
    fetchSpy.mockResolvedValueOnce(jsonResponse(anthropicRes("Native answer")));
    const r1 = await makeApp().request(req({ ...base, stream: false }));
    expect(r1.status).toBe(200);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("https://api.githubcopilot.com/v1/messages");

    // Streaming replay
    fetchSpy.mockResolvedValueOnce(jsonResponse(anthropicRes("Streamed reply")));
    const r2 = await makeApp().request(req({ ...base, stream: true }));
    expect(r2.headers.get("content-type")).toContain("text/event-stream");
    expect(await r2.text()).toContain("Streamed reply");

    // Upstream error forwarding
    fetchSpy.mockResolvedValueOnce(jsonResponse({ error: { message: "boom" } }, 500));
    expect(
      (await makeApp().request(req({ ...base, stream: false }))).status,
    ).toBeGreaterThanOrEqual(400);

    // Effort fallback on server-tools native path
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: "invalid_reasoning_effort",
            message:
              'output_config.effort "max" is not supported by model claude-sonnet-4; supported values: [medium]',
          },
        },
        400,
      ),
    );
    fetchSpy.mockResolvedValueOnce(jsonResponse(anthropicRes("After fallback")));
    const r4 = await makeApp().request(
      req({ ...base, stream: false, output_config: { effort: "max" } }),
    );
    expect(r4.status).toBe(200);
    expect(JSON.parse(String(fetchSpy.mock.calls.at(-1)?.[1]?.body)).output_config?.effort).toBe(
      "medium",
    );
  });
});
