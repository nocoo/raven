import { describe, expect, test } from "bun:test";
import type { AnthropicMessagesPayload } from "../../src/protocols/anthropic/types";
import { translateToOpenAI } from "../../src/protocols/translate/non-stream-translation";
import {
  createAnthropicStreamState,
  translateChunkToAnthropicEvents,
} from "../../src/protocols/translate/stream-translation";
import type { ChatCompletionChunk } from "../../src/upstream/types";

const makeRequest = (messages: AnthropicMessagesPayload["messages"]): AnthropicMessagesPayload => ({
  model: "claude-sonnet-4-20250514",
  max_tokens: 4096,
  messages,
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
});

const makeChunk = (
  delta: Partial<ChatCompletionChunk["choices"][0]["delta"]> = {},
  finish_reason: ChatCompletionChunk["choices"][0]["finish_reason"] = null,
): ChatCompletionChunk => ({
  id: "chatcmpl-123",
  object: "chat.completion.chunk",
  created: 1700000000,
  model: "claude-sonnet-4",
  system_fingerprint: null,
  usage: null,
  choices: [
    {
      index: 0,
      delta: { content: null, role: null, tool_calls: [], ...delta },
      finish_reason,
      logprobs: null,
    },
  ],
});

const toolIds = (res: ReturnType<typeof translateToOpenAI>) =>
  res.messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id);

describe("OPT-1 & OPT-2 tool_result optimizations", () => {
  test("OPT-1 drops orphaned, stale cross-turn, and post-compaction tool_results when enabled", () => {
    const withOrphan: AnthropicMessagesPayload["messages"] = [
      { role: "assistant", content: [{ type: "tool_use", id: "tu_alive", name: "s", input: {} }] },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "tu_alive", content: "A", is_error: null },
          { type: "tool_result", tool_use_id: "tu_orphan", content: "B", is_error: null },
        ],
      },
    ];
    expect(
      toolIds(translateToOpenAI(makeRequest(withOrphan), { sanitizeOrphanedToolResults: false })),
    ).toEqual(["tu_alive", "tu_orphan"]);
    expect(
      toolIds(translateToOpenAI(makeRequest(withOrphan), { sanitizeOrphanedToolResults: true })),
    ).toEqual(["tu_alive"]);

    // Stale cross-turn ID dropped in second turn
    const crossTurn = translateToOpenAI(
      makeRequest([
        { role: "assistant", content: [{ type: "tool_use", id: "tu_old", name: "s", input: {} }] },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu_old", content: "1", is_error: null }],
        },
        { role: "assistant", content: [{ type: "tool_use", id: "tu_new", name: "l", input: {} }] },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "tu_new", content: "2", is_error: null },
            { type: "tool_result", tool_use_id: "tu_old", content: "stale", is_error: null },
          ],
        },
      ]),
      { sanitizeOrphanedToolResults: true },
    );
    expect(toolIds(crossTurn)).toEqual(["tu_old", "tu_new"]);

    // Assistant removed by compaction -> all tool_results dropped, user text kept
    const compacted: AnthropicMessagesPayload["messages"] = [
      { role: "user", content: "do something" },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "del_1", content: "x", is_error: null },
          { type: "text", text: "follow-up" },
        ],
      },
    ];
    expect(
      toolIds(translateToOpenAI(makeRequest(compacted), { sanitizeOrphanedToolResults: false })),
    ).toEqual(["del_1"]);
    const cleaned = translateToOpenAI(makeRequest(compacted), {
      sanitizeOrphanedToolResults: true,
    });
    expect(toolIds(cleaned)).toEqual([]);
    expect(cleaned.messages.filter((m) => m.role === "user")).toHaveLength(2);
  });

  test("OPT-2 reorders tool_results to match tool_calls and combines cleanly with OPT-1", () => {
    const outOfOrder: AnthropicMessagesPayload["messages"] = [
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "tu_a", name: "s", input: {} },
          { type: "tool_use", id: "tu_b", name: "l", input: {} },
          { type: "tool_use", id: "tu_c", name: "f", input: {} },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "tu_c", content: "C", is_error: null },
          { type: "tool_result", tool_use_id: "tu_orphan", content: "X", is_error: null },
          { type: "tool_result", tool_use_id: "tu_a", content: "A", is_error: null },
          { type: "tool_result", tool_use_id: "tu_b", content: "B", is_error: null },
        ],
      },
    ];
    expect(
      toolIds(translateToOpenAI(makeRequest(outOfOrder), { reorderToolResults: false })),
    ).toEqual(["tu_c", "tu_orphan", "tu_a", "tu_b"]);
    expect(
      toolIds(translateToOpenAI(makeRequest(outOfOrder), { reorderToolResults: true })),
    ).toEqual(["tu_a", "tu_b", "tu_c", "tu_orphan"]);
    expect(
      toolIds(
        translateToOpenAI(makeRequest(outOfOrder), {
          sanitizeOrphanedToolResults: true,
          reorderToolResults: true,
        }),
      ),
    ).toEqual(["tu_a", "tu_b", "tu_c"]);
  });

  test("streaming preserves whitespace in text and tool argument fragments, skipping empty strings", () => {
    const st = createAnthropicStreamState();
    expect(
      translateChunkToAnthropicEvents(makeChunk({ content: "" }), st).filter(
        (e) => e.type === "content_block_delta",
      ),
    ).toHaveLength(0);
    translateChunkToAnthropicEvents(makeChunk({ content: "hello" }), st);
    for (const ws of [" ", "\t", "\n"]) {
      expect(translateChunkToAnthropicEvents(makeChunk({ content: ws }), st)).toMatchObject([
        { type: "content_block_delta", delta: { text: ws } },
      ]);
    }

    const st2 = createAnthropicStreamState();
    translateChunkToAnthropicEvents(
      makeChunk({
        tool_calls: [
          {
            index: 0,
            id: "c1",
            type: "function",
            function: { name: "lookup", arguments: '{"q": "a b\\n\\t"}' },
          },
        ],
      }),
      st2,
    );
    const events = translateChunkToAnthropicEvents(makeChunk({}, "tool_calls"), st2);
    const raw = events
      .flatMap((e) =>
        e.type === "content_block_delta" && e.delta.type === "input_json_delta"
          ? [e.delta.partial_json]
          : [],
      )
      .join("");
    expect(JSON.parse(raw)).toEqual({ q: "a b\n\t" });
  });
});
