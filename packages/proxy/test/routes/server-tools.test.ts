import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { state } from "../../src/lib/state";
import type { ServerToolContext } from "../../src/protocols/anthropic/preprocess";
import type {
  AnthropicMessagesPayload,
  AnthropicResponse,
} from "../../src/protocols/anthropic/types";
import {
  type ServerToolExecutorFn,
  withServerToolInterception,
} from "../../src/strategies/support/server-tools";

const makePayload = (
  overrides: Partial<AnthropicMessagesPayload> = {},
): AnthropicMessagesPayload => ({
  model: "claude-sonnet-4",
  max_tokens: 4096,
  messages: [{ role: "user", content: "What is the weather today?" }],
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

const makeCtx = (overrides: Partial<ServerToolContext> = {}): ServerToolContext => ({
  serverSideToolNames: [],
  hasServerSideTools: false,
  allServerSide: false,
  ...overrides,
});

const makeRes = (overrides: Partial<AnthropicResponse> = {}): AnthropicResponse => ({
  id: "msg_123",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-4",
  content: [{ type: "text", text: "Hello!" }],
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

const WEB_TOOL = {
  name: "web_search",
  type: "web_search_20260209",
  description: "Search",
  input_schema: {},
};
const PURE_CTX = makeCtx({
  serverSideToolNames: ["web_search"],
  hasServerSideTools: true,
  allServerSide: true,
});
const MIXED_CTX = makeCtx({
  serverSideToolNames: ["web_search"],
  hasServerSideTools: true,
  allServerSide: false,
});

describe("withServerToolInterception", () => {
  const mockExecutor = vi.fn<ServerToolExecutorFn>();
  let originalApiKey: string | null;

  beforeEach(() => {
    mockExecutor.mockReset();
    originalApiKey = state.stWebSearchApiKey;
    state.stWebSearchApiKey = "test-tavily-key";
  });
  afterEach(() => {
    state.stWebSearchApiKey = originalApiKey;
    vi.restoreAllMocks();
  });

  test("direct mode passes payload verbatim to sendRequest", async () => {
    const payload = makePayload({ temperature: 0.7, top_p: 0.9, max_tokens: 8192 });
    const expected = makeRes();
    const send = vi.fn().mockResolvedValue(expected);
    expect(await withServerToolInterception(payload, makeCtx(), send, "req-1")).toEqual(expected);
    expect(send).toHaveBeenCalledWith(payload, undefined);
  });

  test("pure mode executes search, synthesizes response with usage metrics, and handles empty query", async () => {
    mockExecutor.mockResolvedValue({
      content: [{ type: "text", text: "Qubits..." }],
      textContent: "Qubits...",
    });
    const send = vi
      .fn()
      .mockResolvedValue(makeRes({ content: [{ type: "text", text: "Answer" }] }));
    const res = await withServerToolInterception(
      makePayload({
        messages: [{ role: "user", content: "What is quantum computing?" }],
        tools: [WEB_TOOL],
      }),
      PURE_CTX,
      send,
      "req-2",
      { executor: mockExecutor },
    );
    expect(mockExecutor).toHaveBeenCalledWith(
      "web_search",
      { query: "What is quantum computing?" },
      "req-2",
      undefined,
    );
    expect(send.mock.calls[0]?.[0]).toMatchObject({ tools: null, tool_choice: null });
    expect(res.content.map((b) => b.type)).toEqual([
      "server_tool_use",
      "web_search_tool_result",
      "text",
    ]);
    expect(res.usage.server_tool_use).toEqual({ web_search_requests: 1 });

    // Empty query skips executor and sends without tools
    mockExecutor.mockReset();
    const sendEmpty = vi.fn().mockResolvedValue(makeRes());
    await withServerToolInterception(
      makePayload({ messages: [{ role: "user", content: [] }], tools: [WEB_TOOL] }),
      PURE_CTX,
      sendEmpty,
      "req-3",
      { executor: mockExecutor },
    );
    expect(mockExecutor).not.toHaveBeenCalled();
    expect(sendEmpty.mock.calls[0]?.[0]?.tools).toBeNull();
  });

  test("mixed mode filters server tools, rewrites tool_choice, intercepts tool loops, and caps max iterations", async () => {
    const clientTool = {
      name: "analyze",
      type: "custom",
      description: "Analyze",
      input_schema: {},
    };
    const sendClient = vi
      .fn()
      .mockResolvedValue(
        makeRes({ content: [{ type: "tool_use", id: "tu_1", name: "analyze", input: {} }] }),
      );
    await withServerToolInterception(
      makePayload({
        tools: [WEB_TOOL, clientTool],
        tool_choice: { type: "tool", name: "web_search" },
      }),
      MIXED_CTX,
      sendClient,
      "req-4",
      { executor: mockExecutor },
    );
    expect(sendClient.mock.calls[0]?.[0]).toMatchObject({
      tool_choice: { type: "auto" },
      tools: [clientTool],
    });

    // Intercept server tool call and loop to final text
    const finalRes = makeRes({ content: [{ type: "text", text: "Done" }] });
    const sendLoop = vi
      .fn()
      .mockResolvedValueOnce(
        makeRes({
          content: [{ type: "tool_use", id: "tu_1", name: "web_search", input: { query: "q" } }],
        }),
      )
      .mockResolvedValueOnce(finalRes);
    mockExecutor.mockResolvedValue({ content: [], textContent: "Result" });
    expect(
      await withServerToolInterception(
        makePayload({ tools: [WEB_TOOL, clientTool] }),
        MIXED_CTX,
        sendLoop,
        "req-5",
        {
          executor: mockExecutor,
        },
      ),
    ).toEqual(finalRes);
    expect(sendLoop).toHaveBeenCalledTimes(2);
    expect(mockExecutor).toHaveBeenCalledWith("web_search", { query: "q" }, "req-5", undefined);

    // Max iterations guard (5)
    const infinite = vi.fn().mockResolvedValue(
      makeRes({
        content: [{ type: "tool_use", id: "tu_x", name: "web_search", input: { query: "loop" } }],
      }),
    );
    await expect(
      withServerToolInterception(makePayload({ tools: [WEB_TOOL] }), MIXED_CTX, infinite, "req-6", {
        executor: mockExecutor,
      }),
    ).rejects.toThrow("Server tool loop exceeded maximum iterations");
    expect(infinite).toHaveBeenCalledTimes(5);
  });

  test("cancellation stops work immediately across direct, pure, and mixed modes", async () => {
    const toolRes = makeRes({
      content: [{ type: "tool_use", id: "c1", name: "web_search", input: { query: "test" } }],
    });

    for (const ctx of [makeCtx(), PURE_CTX, MIXED_CTX]) {
      const ctrl = new AbortController();
      ctrl.abort(null);
      const send = vi.fn();
      const exec = vi.fn();
      await expect(
        withServerToolInterception(makePayload(), ctx, send, "cancel", {
          signal: ctrl.signal,
          executor: exec,
        }),
      ).rejects.toBeNull();
      expect(send).not.toHaveBeenCalled();
      expect(exec).not.toHaveBeenCalled();
    }

    for (const [mode, ctx] of [
      ["pure", PURE_CTX],
      ["mixed", MIXED_CTX],
    ] as const) {
      const ctrl = new AbortController();
      const reason = new Error("canceled");
      const send = vi.fn().mockResolvedValue(toolRes);
      const exec = vi.fn<ServerToolExecutorFn>().mockImplementation(async (_n, _i, _id, sig) => {
        expect(sig).toBe(ctrl.signal);
        ctrl.abort(reason);
        return { content: [], textContent: "late" };
      });
      await expect(
        withServerToolInterception(makePayload(), ctx, send, "cancel", {
          signal: ctrl.signal,
          executor: exec,
        }),
      ).rejects.toBe(reason);
      expect(send).toHaveBeenCalledTimes(mode === "pure" ? 0 : 1);
    }

    // Abort after model call in mixed mode
    const cMix = new AbortController();
    const execMix = vi.fn();
    const sendMix = vi.fn().mockImplementation(async (_p, sig) => {
      expect(sig).toBe(cMix.signal);
      cMix.abort(0);
      return toolRes;
    });
    await expect(
      withServerToolInterception(makePayload(), MIXED_CTX, sendMix, "cancel", {
        signal: cMix.signal,
        executor: execMix,
      }),
    ).rejects.toBe(0);
    expect(execMix).not.toHaveBeenCalled();

    // Abort during pure synthesis (empty and non-empty query)
    for (const empty of [false, true]) {
      const ctrl = new AbortController();
      const send = vi.fn().mockImplementation(async () => {
        ctrl.abort("synth-cancel");
        return makeRes();
      });
      const exec = vi.fn().mockResolvedValue({ content: [], textContent: "r" });
      await expect(
        withServerToolInterception(
          makePayload({ messages: [{ role: "user", content: empty ? [] : "q" }] }),
          PURE_CTX,
          send,
          "cancel",
          { signal: ctrl.signal, executor: exec },
        ),
      ).rejects.toBe("synth-cancel");
      expect(exec).toHaveBeenCalledTimes(empty ? 0 : 1);
    }
  });
});
