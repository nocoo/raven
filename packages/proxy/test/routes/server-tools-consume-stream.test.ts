import { describe, expect, test } from "bun:test";
import { consumeStreamToResponse } from "../../src/protocols/translate/consume-stream";
import type { ServerSentEvent } from "../../src/util/sse";

const toStream = (
  items: Array<string | Record<string, unknown>>,
): AsyncGenerator<ServerSentEvent> =>
  (async function* () {
    for (const item of items) {
      yield {
        data: typeof item === "string" ? item : JSON.stringify(item),
        event: null,
        id: null,
        retry: null,
      };
    }
  })();

const chunk = (
  delta: Record<string, unknown>,
  opts: { finish_reason?: string | null; usage?: Record<string, unknown> | null } = {},
) => ({
  id: "chatcmpl-test",
  object: "chat.completion.chunk",
  created: 1700000000,
  model: "claude-sonnet-4-20250514",
  choices: [{ index: 0, delta, finish_reason: opts.finish_reason ?? null, logprobs: null }],
  system_fingerprint: null,
  usage: opts.usage ?? null,
});

describe("consumeStreamToResponse", () => {
  test("reassembles text, usage, cached tokens, and skips empty events", async () => {
    const res = await consumeStreamToResponse(
      toStream([
        "",
        chunk({ role: "assistant", content: null, tool_calls: [] }),
        chunk({ content: "Hello " }),
        chunk({ content: "world!" }),
        chunk(
          {},
          {
            finish_reason: "stop",
            usage: {
              prompt_tokens: 10,
              completion_tokens: 5,
              total_tokens: 15,
              prompt_tokens_details: { cached_tokens: 2 },
            },
          },
        ),
        "[DONE]",
      ]),
    );
    expect(res.model).toBe("claude-sonnet-4-20250514");
    expect(res.choices[0]).toMatchObject({
      finish_reason: "stop",
      message: { content: "Hello world!", tool_calls: null },
    });
    expect(res.usage).toMatchObject({
      prompt_tokens: 10,
      completion_tokens: 5,
      prompt_tokens_details: { cached_tokens: 2 },
    });
  });

  test("reassembles split, multiple, mixed content+tool_calls, and sparse out-of-order tool deltas", async () => {
    const res = await consumeStreamToResponse(
      toStream([
        chunk({ role: "assistant", content: "Searching." }),
        chunk({
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: { name: "web_search", arguments: '{"q":' },
            },
          ],
        }),
        chunk({
          tool_calls: [
            { index: 0, function: { arguments: '"a"}' } },
            {
              index: 1,
              id: "call_2",
              type: "function",
              function: { name: "weather", arguments: '{"c":"NYC"}' },
            },
          ],
        }),
        chunk(
          {},
          {
            finish_reason: "tool_calls",
            usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
          },
        ),
        "[DONE]",
      ]),
    );
    expect(res.choices[0]?.message).toMatchObject({
      content: "Searching.",
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "web_search", arguments: '{"q":"a"}' },
        },
        { id: "call_2", type: "function", function: { name: "weather", arguments: '{"c":"NYC"}' } },
      ],
    });

    // Sparse / out-of-order / missing usage defaults
    const sparse = await consumeStreamToResponse(
      toStream([
        "",
        { choices: [], usage: {} },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  null,
                  { index: 9, function: {} },
                  { index: 1, id: "call-b", function: { name: "second" } },
                  { index: 0, id: "call-a", function: { name: "first", arguments: "{" } },
                ],
              },
            },
          ],
        },
        {
          choices: [
            {
              delta: { tool_calls: [{ index: 0, function: { arguments: "}" } }, { index: 1 }] },
              finish_reason: "tool_calls",
            },
          ],
        },
        "[DONE]",
      ]),
    );
    expect(sparse.id).toMatch(/^chatcmpl-/);
    expect(sparse.usage).toMatchObject({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 });
    expect(sparse.choices[0]?.message.tool_calls).toEqual([
      { id: "call-a", type: "function", function: { name: "first", arguments: "{}" } },
      { id: "call-b", type: "function", function: { name: "second", arguments: "" } },
    ]);
  });

  test("handles empty stream and null-only content cleanly", async () => {
    const empty = await consumeStreamToResponse(toStream(["[DONE]"]));
    expect(empty.choices[0]).toMatchObject({
      finish_reason: "stop",
      message: { content: null, tool_calls: null },
    });

    const nullOnly = await consumeStreamToResponse(
      toStream([
        chunk({ role: "assistant", content: null }),
        chunk({}, { finish_reason: "stop" }),
        "[DONE]",
      ]),
    );
    expect(nullOnly.choices[0]?.message.content).toBeNull();
  });
});
