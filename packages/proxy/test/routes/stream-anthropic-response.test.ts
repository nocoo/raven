import { Hono } from "hono";
import { describe, expect, test, vi } from "bun:test";
import { RequestCancelledError } from "../../src/lib/error";
import type { AnthropicResponse } from "../../src/protocols/anthropic/types";
import { streamAnthropicResponse } from "../../src/strategies/support/server-tools";

async function collectSSE(
  response: Response,
): Promise<Array<{ event: string | null; data: string }>> {
  const text = await response.text();
  return text
    .split("\n\n")
    .filter((p) => p.trim())
    .map((part) => {
      let event: string | null = null;
      let data = "";
      for (const line of part.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data = line.slice(5).trim();
      }
      return { event, data };
    })
    .filter((e) => e.data);
}

const makeRes = (overrides?: Partial<AnthropicResponse>): AnthropicResponse => ({
  id: "msg_test123",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-4-20250514",
  stop_reason: "end_turn",
  stop_sequence: null,
  content: [
    { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "q" } },
    {
      type: "web_search_tool_result",
      tool_use_id: "srvtoolu_1",
      content: [
        {
          type: "web_search_result",
          url: "https://example.com",
          title: "Ex",
          encrypted_content: "dGVzdA==",
        },
      ],
    },
    { type: "text", text: "Here is the answer." },
  ],
  usage: {
    input_tokens: 100,
    output_tokens: 50,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    service_tier: null,
    server_tool_use: { web_search_requests: 1 },
  },
  ...overrides,
});

describe("streamAnthropicResponse", () => {
  test.each(["request", "reader"])(
    "reports partial replay cancellation from %s once",
    async (source) => {
      const controller = new AbortController();
      const ended = Promise.withResolvers<unknown>();
      const onEnd = vi.fn((error: unknown) => ended.resolve(error));
      const app = new Hono().get("/", (c) => streamAnthropicResponse(c, makeRes(), onEnd));
      const response = await app.request("/", { signal: controller.signal });
      const reader = response.body!.getReader();
      await reader.read();
      expect(onEnd).not.toHaveBeenCalled();
      if (source === "reader") await reader.cancel();
      else controller.abort();
      expect(await ended.promise).toBeInstanceOf(RequestCancelledError);
      expect(onEnd).toHaveBeenCalledTimes(1);
      await reader.cancel();
    },
  );

  test("emits Anthropic SSE sequence for server-tools, text-only, empty text, and calls onEnd(null)", async () => {
    const onEnd = vi.fn();
    const app = new Hono().get("/", (c) => streamAnthropicResponse(c, makeRes(), onEnd));
    const res = await app.request("/");
    expect(onEnd).not.toHaveBeenCalled();
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = await collectSSE(res);
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(null);

    expect(JSON.parse(events.find((e) => e.event === "message_start")!.data).message).toMatchObject(
      {
        id: "msg_test123",
        content: [],
        stop_reason: null,
      },
    );
    const starts = events
      .filter((e) => e.event === "content_block_start")
      .map((e) => JSON.parse(e.data));
    expect(starts).toHaveLength(3);
    expect(starts[0].content_block).toMatchObject({ type: "server_tool_use", name: "web_search" });
    expect("input" in starts[0].content_block).toBe(false);
    expect(starts[1].content_block).toMatchObject({
      type: "web_search_tool_result",
      tool_use_id: "srvtoolu_1",
    });
    expect(starts[2].content_block).toEqual({ type: "text", text: "" });

    const deltas = events
      .filter((e) => e.event === "content_block_delta")
      .map((e) => JSON.parse(e.data));
    expect(JSON.parse(deltas[0].delta.partial_json)).toEqual({ query: "q" });
    expect(deltas[1].delta).toEqual({ type: "text_delta", text: "Here is the answer." });
    expect(
      JSON.parse(events.find((e) => e.event === "message_delta")!.data).usage.output_tokens,
    ).toBe(50);
    expect(events.some((e) => e.event === "message_stop")).toBe(true);

    // Empty text emits start/stop with no deltas
    const emptyApp = new Hono().get("/", (c) =>
      streamAnthropicResponse(
        c,
        makeRes({ content: [{ type: "text", text: "" }] }),
        () => undefined,
      ),
    );
    const emptyEvents = await collectSSE(await emptyApp.request("/"));
    expect(emptyEvents.filter((e) => e.event === "content_block_delta")).toHaveLength(0);
  });
});
