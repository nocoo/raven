import { describe, expect, test } from "bun:test";
import type {
  AnthropicMessagesPayload,
  AnthropicStreamEventData,
} from "../../../src/protocols/anthropic/types";
import {
  translateToAnthropic,
  translateToOpenAI,
} from "../../../src/protocols/translate/non-stream-translation";
import {
  createAnthropicStreamState,
  finalizeAnthropicStream,
  translateChunkToAnthropicEvents,
} from "../../../src/protocols/translate/stream-translation";
import type { ChatCompletionChunk, ChatCompletionResponse } from "../../../src/upstream/types";

const payload = (overrides: Partial<AnthropicMessagesPayload> = {}): AnthropicMessagesPayload => ({
  model: "audit-model",
  max_tokens: 1024,
  messages: [{ role: "user", content: "hi" }],
  system: null,
  metadata: null,
  stop_sequences: null,
  stream: false,
  temperature: null,
  top_p: null,
  top_k: null,
  tools: null,
  tool_choice: null,
  thinking: null,
  service_tier: null,
  ...overrides,
});

const chunk = (
  delta: Record<string, unknown>,
  finishReason: ChatCompletionChunk["choices"][number]["finish_reason"] = null,
  usage: ChatCompletionChunk["usage"] = null,
): ChatCompletionChunk => ({
  id: "chat-audit",
  object: "chat.completion.chunk",
  created: 1,
  model: "audit-model",
  system_fingerprint: null,
  usage,
  choices: [
    {
      index: 0,
      delta: { role: null, content: null, tool_calls: [], ...delta },
      finish_reason: finishReason,
      logprobs: null,
    },
  ],
});

const usage: NonNullable<ChatCompletionChunk["usage"]> = {
  prompt_tokens: 31,
  completion_tokens: 7,
  total_tokens: 38,
  prompt_tokens_details: { cached_tokens: 11 },
  completion_tokens_details: null,
};

const tool = (index: number, id: string | null, name: string | null, args: string) => ({
  index,
  id,
  type: "function",
  function: { name, arguments: args },
});

function translate(chunks: ChatCompletionChunk[]) {
  const st = createAnthropicStreamState();
  return [
    ...chunks.flatMap((c) => translateChunkToAnthropicEvents(c, st, "audit-model")),
    ...finalizeAnthropicStream(st),
  ];
}

function assertLifecycle(events: AnthropicStreamEventData[]) {
  const open = new Set<number>();
  let nextIndex = 0;
  expect(events[0]?.type).toBe("message_start");
  expect(events.at(-1)?.type).toBe("message_stop");
  expect(events.filter((e) => e.type === "message_start")).toHaveLength(1);
  expect(events.filter((e) => e.type === "message_stop")).toHaveLength(1);
  for (const e of events) {
    if (e.type === "content_block_start") {
      expect(open.size).toBe(0);
      expect(e.index).toBe(nextIndex++);
      open.add(e.index);
    } else if (e.type === "content_block_delta") {
      expect(open.has(e.index)).toBe(true);
    } else if (e.type === "content_block_stop") {
      expect(open.delete(e.index)).toBe(true);
    } else if (e.type === "message_stop") {
      expect(open.size).toBe(0);
    }
  }
}

function reconstructedTools(events: AnthropicStreamEventData[]) {
  const tools: Array<{ id: string; name: string; fragments: string[] }> = [];
  let cur: { id: string; name: string; fragments: string[] } | null = null;
  for (const e of events) {
    if (e.type === "content_block_start" && e.content_block.type === "tool_use")
      cur = { id: e.content_block.id, name: e.content_block.name, fragments: [] };
    else if (e.type === "content_block_delta" && e.delta.type === "input_json_delta" && cur)
      cur.fragments.push(e.delta.partial_json);
    else if (e.type === "content_block_stop" && cur) {
      tools.push(cur);
      cur = null;
    }
  }
  return tools.map((t) => ({
    id: t.id,
    name: t.name,
    input: JSON.parse(t.fragments.join("")) as unknown,
  }));
}

const textFrom = (events: AnthropicStreamEventData[]) =>
  events
    .flatMap((e) =>
      e.type === "content_block_delta" && e.delta.type === "text_delta" ? [e.delta.text] : [],
    )
    .join("");

describe("Anthropic <-> Chat semantic contracts", () => {
  test("two-turn tool round trip, stop reasons, refusal, and whitespace/Unicode preservation", () => {
    const argsObj = { query: '你好 "raven"\nnext', count: 0, nested: [true, null] };
    const response: ChatCompletionResponse = {
      id: "chat-audit",
      object: "chat.completion",
      created: 1,
      model: "audit-model",
      system_fingerprint: null,
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          logprobs: null,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call-42",
                type: "function",
                function: { name: "lookup", arguments: JSON.stringify(argsObj) },
              },
            ],
          },
        },
      ],
      usage,
    };
    const ant = translateToAnthropic(response);
    expect(ant).toMatchObject({
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id: "call-42", name: "lookup", input: argsObj }],
    });
    const next = translateToOpenAI(
      payload({
        messages: [
          { role: "assistant", content: ant.content },
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "call-42", content: "found", is_error: null },
            ],
          },
        ],
      }),
    );
    expect(next.messages[0]?.tool_calls?.[0]).toEqual(response.choices[0]?.message.tool_calls?.[0]);
    expect(next.messages[1]).toMatchObject({
      role: "tool",
      tool_call_id: "call-42",
      content: "found",
    });

    // Refusal maps to stop_reason=refusal
    expect(
      translateToAnthropic({
        ...response,
        choices: [
          {
            index: 0,
            finish_reason: "content_filter",
            logprobs: null,
            message: {
              role: "assistant",
              content: null,
              tool_calls: null,
              refusal: "Cannot help.",
            },
          },
        ],
      }).stop_reason,
    ).toBe("refusal");

    // JSON & SSE agree on stop reasons + same-chunk usage + Unicode/whitespace
    for (const [reason, expected] of [
      ["stop", "end_turn"],
      ["length", "max_tokens"],
      ["tool_calls", "tool_use"],
    ] as const) {
      const evs = translate([
        chunk({ content: "hello" }),
        chunk({ content: " " }),
        chunk({ content: "你好 🐦" }),
        chunk({}, reason, usage),
      ]);
      assertLifecycle(evs);
      expect(textFrom(evs)).toBe("hello 你好 🐦");
      expect(evs.find((e) => e.type === "message_delta")).toMatchObject({
        delta: { stop_reason: expected },
        usage: { input_tokens: 20, output_tokens: 7, cache_read_input_tokens: 11 },
      });
    }
  });

  test("interleaved/parallel/early-fragment tool calls, usage trailers, idempotent finish & truncation errors", () => {
    // Interleaved parallel tool calls
    const parallel = translate([
      chunk({ tool_calls: [tool(0, "call-a", "a", "{"), tool(1, "call-b", "b", "{")] }),
      chunk({ tool_calls: [tool(0, null, null, '"a":1}'), tool(1, null, null, '"b":2}')] }),
      chunk({}, "tool_calls", usage),
    ]);
    assertLifecycle(parallel);
    expect(reconstructedTools(parallel)).toEqual([
      { id: "call-a", name: "a", input: { a: 1 } },
      { id: "call-b", name: "b", input: { b: 2 } },
    ]);

    // Early fragment before id/name + escaped string + mixed text
    const encoded = JSON.stringify({ query: '你好 "raven"\nnext', count: 0 });
    const early = translate([
      chunk({ content: "hello" }),
      chunk({ tool_calls: [tool(0, null, null, encoded.slice(0, 8))] }),
      chunk({ tool_calls: [tool(0, "call-42", "lookup", encoded.slice(8))] }),
      chunk({ tool_calls: [tool(0, "call-42", "lookup", "")] }),
      chunk({}, "tool_calls", usage),
    ]);
    assertLifecycle(early);
    expect(textFrom(early)).toBe("hello");
    expect(reconstructedTools(early)).toEqual([
      { id: "call-42", name: "lookup", input: JSON.parse(encoded) },
    ]);

    // Standard OpenAI usage-only trailer + post-finish/post-finalize immutability
    const st = createAnthropicStreamState();
    translateChunkToAnthropicEvents(chunk({ content: "hi" }), st, "audit-model");
    translateChunkToAnthropicEvents(chunk({}, "stop"), st, "audit-model");
    expect(translateChunkToAnthropicEvents(chunk({ content: "late" }), st, "audit-model")).toEqual(
      [],
    );
    expect(translateChunkToAnthropicEvents(chunk({}, "stop"), st, "audit-model")).toEqual([]);
    translateChunkToAnthropicEvents({ ...chunk({}, null, usage), choices: [] }, st, "audit-model");
    const terminal = finalizeAnthropicStream(st);
    expect(terminal.find((e) => e.type === "message_delta")).toMatchObject({
      usage: { input_tokens: 20, output_tokens: 7, cache_read_input_tokens: 11 },
    });
    const frozen = { ...st.lastUsage! };
    expect(
      translateChunkToAnthropicEvents(
        { ...chunk({}, null, { ...usage, prompt_tokens: 99 }), choices: [] },
        st,
        "audit-model",
      ),
    ).toEqual([]);
    expect(st.lastUsage).toEqual(frozen);
    expect(finalizeAnthropicStream(st)).toEqual([]);

    // Fragment-only tool & truncated streams fail explicitly
    expect(() =>
      translate([
        chunk({ tool_calls: [tool(0, null, null, '{"a":1}')] }),
        chunk({}, "tool_calls", usage),
      ]),
    ).toThrow("Incomplete tool_use metadata for OpenAI tool index 0");
    for (const seq of [
      [],
      [chunk({ content: "hi" })],
      [chunk({ tool_calls: [tool(0, "a", "fn", "{}")] })],
    ]) {
      expect(() => translate(seq)).toThrow("Truncated stream: finish_reason was not received");
    }
  });
});
