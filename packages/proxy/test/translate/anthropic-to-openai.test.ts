import { describe, expect, test } from "vitest";
import type { AnthropicMessagesPayload } from "../../src/protocols/anthropic/types";
import {
  translateToAnthropic,
  translateToOpenAI,
} from "../../src/protocols/translate/non-stream-translation";
import type { ChatCompletionResponse } from "../../src/upstream/types";

const makeRequest = (
  overrides: Partial<AnthropicMessagesPayload> = {},
): AnthropicMessagesPayload => ({
  model: "claude-sonnet-4-20250514",
  max_tokens: 4096,
  messages: [{ role: "user", content: "hello" }],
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

const makeResponse = (overrides: Partial<ChatCompletionResponse> = {}): ChatCompletionResponse => ({
  id: "chatcmpl-abc",
  object: "chat.completion",
  created: 1700000000,
  model: "claude-sonnet-4",
  system_fingerprint: null,
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "Hello!", tool_calls: null },
      finish_reason: "stop",
      logprobs: null,
    },
  ],
  usage: {
    prompt_tokens: 100,
    completion_tokens: 20,
    total_tokens: 120,
    prompt_tokens_details: null,
  },
  ...overrides,
});

describe("translateToOpenAI", () => {
  test("system prompt, text/thinking/image blocks, legacy nulls, tool_use, tool_result & reorder", () => {
    expect(translateToOpenAI(makeRequest()).messages.every((m) => m.role !== "system")).toBe(true);
    expect(translateToOpenAI(makeRequest({ system: "Be helpful." })).messages[0]?.content).toBe(
      "Be helpful.",
    );
    expect(
      translateToOpenAI(
        makeRequest({
          system: [
            { type: "text", text: "One." },
            { type: "text", text: "Two." },
          ],
        }),
      ).messages[0]?.content,
    ).toBe("One.\n\nTwo.");

    // Legacy null/undefined content
    expect(
      translateToOpenAI(makeRequest({ messages: [{ role: "user", content: null as never }] }))
        .messages[0]?.content,
    ).toBeNull();
    expect(
      translateToOpenAI(
        makeRequest({ messages: [{ role: "assistant", content: undefined as never }] }),
      ).messages[0]?.content,
    ).toBeNull();

    // Text + image + thinking + tool_use + mixed tool_result + reorder retaining unknown results
    const res = translateToOpenAI(
      makeRequest({
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Look:" },
              { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBOR" } },
            ],
          },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "Step 1" },
              { type: "text", text: "Checking" },
              { type: "tool_use", id: "a", name: "read", input: { f: "1" } },
              { type: "tool_use", id: "b", name: "read", input: { f: "2" } },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "unknown-x",
                content: null as never,
                is_error: null,
              },
              { type: "tool_result", tool_use_id: "b", content: "second", is_error: null },
              { type: "tool_result", tool_use_id: "a", content: "first", is_error: null },
              { type: "text", text: "Continue." },
            ],
          },
        ],
      }),
      { reorderToolResults: true, sanitizeOrphanedToolResults: false },
    );
    expect(res.messages[0]?.content).toEqual([
      { type: "text", text: "Look:" },
      { type: "image_url", image_url: { url: "data:image/png;base64,iVBOR" } },
    ]);
    expect(res.messages[1]).toMatchObject({ role: "assistant", content: "Checking\n\nStep 1" });
    expect(res.messages[1]?.tool_calls).toHaveLength(2);
    const tools = res.messages.filter((m) => m.role === "tool");
    expect(tools.map((m) => m.tool_call_id)).toEqual(["a", "b", "unknown-x"]);
    expect(tools[2]?.content).toBeNull();
    expect(res.messages.at(-1)).toMatchObject({ role: "user", content: "Continue." });
  });

  test("tools, tool_choice, scalar fields, model normalization, thinking->effort & max_completion_tokens", () => {
    expect(translateToOpenAI(makeRequest()).tools).toBeUndefined();
    const withTools = translateToOpenAI(
      makeRequest({
        max_tokens: 1024,
        temperature: 0.7,
        stream: true,
        stop_sequences: ["END"],
        top_p: 0.9,
        top_k: 50,
        metadata: { user_id: "u1" },
        tools: [
          {
            name: "web_search",
            description: "Search",
            input_schema: { type: "object" },
            type: "web_search_20260209",
          },
          { name: "custom", description: "C", input_schema: { type: "object" }, type: "custom" },
        ],
      }),
    );
    expect(withTools).toMatchObject({
      max_tokens: 1024,
      temperature: 0.7,
      stream: true,
      stop: ["END"],
      top_p: 0.9,
      user: "u1",
    });
    expect(withTools).not.toHaveProperty("top_k");
    expect(withTools.stream_options).toBeUndefined();
    expect(withTools.tools?.map((t) => t.function.name)).toEqual(["web_search", "custom"]);

    for (const [choice, expected] of [
      [{ type: "auto" as const }, "auto"],
      [{ type: "any" as const }, "required"],
      [{ type: "none" as const }, "none"],
      [
        { type: "tool" as const, name: "fn" },
        { type: "function", function: { name: "fn" } },
      ],
      [{ type: "tool" as const } as { type: "tool"; name: string }, undefined],
      [{ type: "unknown" } as never, undefined],
      [null, undefined],
    ] as const) {
      expect(translateToOpenAI(makeRequest({ tool_choice: choice })).tool_choice).toEqual(expected);
    }

    for (const [input, expected] of [
      ["claude-sonnet-4-20250514", "claude-sonnet-4"],
      ["claude-opus-4-20260301", "claude-opus-4"],
      ["claude-3.5-sonnet-20240620", "claude-3.5-sonnet-20240620"],
      ["gpt-4o", "gpt-4o"],
    ] as const) {
      expect(translateToOpenAI(makeRequest({ model: input })).model).toBe(expected);
    }

    for (const [thinking, targetFormat, expected] of [
      [{ type: "enabled" as const, budget_tokens: 15000 }, "openai-reasoning" as const, "high"],
      [{ type: "enabled" as const, budget_tokens: 5000 }, "openai-reasoning" as const, "medium"],
      [{ type: "enabled" as const, budget_tokens: 3000 }, "openai-reasoning" as const, "low"],
      [{ type: "enabled" as const, budget_tokens: 1000 }, "openai-reasoning" as const, "minimal"],
      [{ type: "enabled" as const, budget_tokens: null }, "openai-reasoning" as const, "minimal"],
      [{ type: "enabled" as const, budget_tokens: 10000 }, "copilot" as const, undefined],
      [null, "openai-reasoning" as const, undefined],
    ] as const) {
      expect(translateToOpenAI(makeRequest({ thinking }), { targetFormat }).reasoning_effort).toBe(
        expected,
      );
    }

    for (const [model, targetFormat, rewrite] of [
      ["gpt-5.4", "copilot" as const, true],
      ["gpt-5.4-mini", "copilot" as const, true],
      ["o3-mini", "openai-reasoning" as const, true],
      ["gpt-5.2", "copilot" as const, false],
      ["gpt-5.4", "openai" as const, false],
    ] as const) {
      const out = translateToOpenAI(makeRequest({ model, max_tokens: 256 }), { targetFormat });
      expect(out.max_tokens).toBe(rewrite ? undefined : 256);
      expect(out.max_completion_tokens).toBe(rewrite ? 256 : undefined);
    }
    const noMax = makeRequest({ model: "gpt-5.4" });
    delete (noMax as { max_tokens?: number }).max_tokens;
    const outNoMax = translateToOpenAI(noMax, { targetFormat: "copilot" });
    expect(outNoMax.max_tokens).toBeUndefined();
    expect(outNoMax.max_completion_tokens).toBeUndefined();
  });
});

describe("translateToAnthropic", () => {
  test("translates text, cached/null usage, finish reasons, array/null content, and tool_calls", () => {
    expect(
      translateToAnthropic(
        makeResponse({
          usage: {
            prompt_tokens: 100,
            completion_tokens: 20,
            total_tokens: 120,
            prompt_tokens_details: { cached_tokens: 30 },
          },
        }),
      ),
    ).toMatchObject({
      type: "message",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "Hello!" }],
      usage: { input_tokens: 70, output_tokens: 20, cache_read_input_tokens: 30 },
    });
    expect(translateToAnthropic(makeResponse({ usage: null })).usage).toMatchObject({
      input_tokens: 0,
      output_tokens: 0,
    });

    for (const [finish_reason, expected] of [
      ["stop", "end_turn"],
      ["length", "max_tokens"],
      ["content_filter", "end_turn"],
      ["tool_calls", "tool_use"],
    ] as const) {
      const out = translateToAnthropic(
        makeResponse({
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: finish_reason === "tool_calls" ? "Help" : "p",
                tool_calls:
                  finish_reason === "tool_calls"
                    ? [
                        {
                          id: "c1",
                          type: "function",
                          function: { name: "search", arguments: '{"q":"x"}' },
                        },
                      ]
                    : null,
              },
              finish_reason,
              logprobs: null,
            },
          ],
        }),
      );
      expect(out.stop_reason).toBe(expected);
      if (finish_reason === "tool_calls") expect(out.content).toHaveLength(2);
    }

    expect(
      translateToAnthropic(
        makeResponse({
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: [
                  { type: "text", text: "a" },
                  { type: "text", text: "b" },
                ] as never,
                tool_calls: null,
              },
              finish_reason: "stop",
              logprobs: null,
            },
          ],
        }),
      ).content,
    ).toEqual([
      { type: "text", text: "a" },
      { type: "text", text: "b" },
    ]);
    expect(
      translateToAnthropic(makeResponse({ model: "claude-opus-4" }), "claude-opus-4-6-20250820")
        .model,
    ).toBe("claude-opus-4-6-20250820");
    expect(
      translateToAnthropic(
        makeResponse({ model: "claude-sonnet-4" }),
        "claude-sonnet-4-5-1m-20250514",
      ).model,
    ).toBe("claude-sonnet-4-5-1m-20250514");
    expect(
      translateToAnthropic(
        makeResponse({
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: null as never, tool_calls: null },
              finish_reason: "stop",
              logprobs: null,
            },
          ],
        }),
      ).content,
    ).toEqual([]);
  });
});
