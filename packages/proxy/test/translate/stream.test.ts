import { describe, expect, test } from "bun:test";
import type { AnthropicStreamEventData } from "../../src/protocols/anthropic/types";
import {
  createAnthropicStreamState,
  finalizeAnthropicStream,
  translateChunkToAnthropicEvents,
  translateErrorToAnthropicErrorEvent,
} from "../../src/protocols/translate/stream-translation";
import type { ChatCompletionChunk } from "../../src/upstream/types";

type Delta = ChatCompletionChunk["choices"][0]["delta"];

const makeChunk = (
  overrides: Partial<ChatCompletionChunk> & {
    delta?: Partial<Delta>;
    finish_reason?: ChatCompletionChunk["choices"][0]["finish_reason"];
  } = {},
): ChatCompletionChunk => {
  const { delta, finish_reason, ...rest } = overrides;
  return {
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
        finish_reason: finish_reason ?? null,
        logprobs: null,
      },
    ],
    ...rest,
  };
};

const run = (chunks: ChatCompletionChunk[], originalModel?: string) => {
  const state = createAnthropicStreamState();
  const events: AnthropicStreamEventData[] = [];
  for (const c of chunks) events.push(...translateChunkToAnthropicEvents(c, state, originalModel));
  return { state, events };
};

describe("translateChunkToAnthropicEvents", () => {
  test("message_start usage, cached tokens, originalModel override, and empty choices/delta", () => {
    const cached = run([
      makeChunk({
        delta: { role: "assistant" },
        usage: {
          prompt_tokens: 100,
          completion_tokens: 0,
          total_tokens: 100,
          prompt_tokens_details: { cached_tokens: 40 },
          completion_tokens_details: null,
        },
      }),
    ]);
    expect(cached.events[0]).toMatchObject({
      type: "message_start",
      message: {
        id: "chatcmpl-123",
        model: "claude-sonnet-4",
        usage: { input_tokens: 60, cache_read_input_tokens: 40, output_tokens: 0 },
      },
    });

    const override = run(
      [
        makeChunk({ model: "claude-opus-4", delta: { role: "assistant" } }),
        makeChunk({ model: "claude-opus-4", delta: {} }),
        makeChunk({ model: "claude-opus-4", delta: { content: "Hello" } }),
        makeChunk({ model: "claude-opus-4", delta: { content: " world" } }),
      ],
      "claude-opus-4-6-20250820",
    );
    expect(override.events.filter((e) => e.type === "message_start")).toMatchObject([
      {
        message: {
          model: "claude-opus-4-6-20250820",
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      },
    ]);
    expect(override.events.filter((e) => e.type === "content_block_start")).toMatchObject([
      { index: 0, content_block: { type: "text", text: "" } },
    ]);
    expect(override.events.filter((e) => e.type === "content_block_delta")).toMatchObject([
      { index: 0, delta: { type: "text_delta", text: "Hello" } },
      { index: 0, delta: { type: "text_delta", text: " world" } },
    ]);

    expect(
      translateChunkToAnthropicEvents(makeChunk({ choices: [] }), createAnthropicStreamState()),
    ).toEqual([]);
  });

  test("buffers tool_calls until finish, handles interleaving & multiple tools without empty text block", () => {
    // Pure tool call with split fragments
    const st = createAnthropicStreamState();
    translateChunkToAnthropicEvents(makeChunk({ delta: { role: "assistant" } }), st);
    expect(
      translateChunkToAnthropicEvents(
        makeChunk({
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: { name: "get_weather", arguments: '{"ci' },
              },
            ],
          },
        }),
        st,
      ),
    ).toEqual([]);
    expect(
      translateChunkToAnthropicEvents(
        makeChunk({
          delta: {
            tool_calls: [
              { index: 0, id: null, type: null, function: { name: null, arguments: 'ty":"SF"}' } },
            ],
          },
        }),
        st,
      ),
    ).toEqual([]);
    const flushed = translateChunkToAnthropicEvents(
      makeChunk({ delta: {}, finish_reason: "tool_calls" }),
      st,
    );
    expect(flushed.map((e) => e.type)).toEqual([
      "content_block_start",
      "content_block_delta",
      "content_block_delta",
      "content_block_stop",
    ]);
    expect(flushed[0]).toMatchObject({
      index: 0,
      content_block: { type: "tool_use", id: "call_1", name: "get_weather" },
    });
    expect(finalizeAnthropicStream(st)).toMatchObject([
      { type: "message_delta", delta: { stop_reason: "tool_use" } },
      { type: "message_stop" },
    ]);

    // Tool -> text -> tool interleaving: text streams promptly at index 0, tools flush at indices 1 & 2
    const interleaved = run([
      makeChunk({ delta: { role: "assistant" } }),
      makeChunk({
        delta: {
          tool_calls: [
            { index: 0, id: "c1", type: "function", function: { name: "fn1", arguments: "{}" } },
          ],
        },
      }),
      makeChunk({ delta: { content: "result: " } }),
      makeChunk({
        delta: {
          tool_calls: [
            { index: 1, id: "c2", type: "function", function: { name: "fn2", arguments: "{}" } },
          ],
        },
      }),
      makeChunk({ delta: {}, finish_reason: "tool_calls" }),
    ]);
    expect(interleaved.events.filter((e) => e.type === "content_block_start")).toMatchObject([
      { index: 0, content_block: { type: "text" } },
      { index: 1, content_block: { type: "tool_use", id: "c1" } },
      { index: 2, content_block: { type: "tool_use", id: "c2" } },
    ]);
  });

  test.each([
    ["stop", "end_turn", 5],
    ["length", "max_tokens", 0],
    ["tool_calls", "tool_use", 0],
  ] as const)(
    "maps finish_reason=%s -> %s and finalizes stream",
    (finish_reason, stop_reason, outTokens) => {
      const { state, events } = run([
        makeChunk({ delta: { role: "assistant" } }),
        makeChunk({ delta: { content: "x" } }),
        makeChunk({
          delta: {},
          finish_reason,
          usage: outTokens
            ? {
                prompt_tokens: 10,
                completion_tokens: outTokens,
                total_tokens: 15,
                prompt_tokens_details: null,
                completion_tokens_details: null,
              }
            : null,
        }),
      ]);
      expect(events.some((e) => e.type === "content_block_stop")).toBe(true);
      expect(events.some((e) => e.type === "message_stop")).toBe(false);
      expect(finalizeAnthropicStream(state)).toMatchObject([
        { type: "message_delta", delta: { stop_reason }, usage: { output_tokens: outTokens } },
        { type: "message_stop" },
      ]);
    },
  );

  test("translateErrorToAnthropicErrorEvent returns api_error payload", () => {
    expect(translateErrorToAnthropicErrorEvent()).toEqual({
      type: "error",
      error: { type: "api_error", message: "An unexpected error occurred during streaming." },
    });
  });
});
