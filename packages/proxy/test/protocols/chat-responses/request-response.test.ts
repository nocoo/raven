import { describe, expect, test } from "bun:test";
import { ClientInputError } from "../../../src/lib/error";
import {
  assertChatViaResponsesSupported,
  chatRequestToResponses,
  type ChatViaResponsesClientReq,
} from "../../../src/protocols/chat-responses/request";
import {
  isResponsesFailure,
  mapResponsesFinishReason,
  ResponsesProtocolError,
  responsesFailureMessage,
  responsesJsonToChatCompletion,
} from "../../../src/protocols/chat-responses/response";

const base = (over: Partial<ChatViaResponsesClientReq> = {}): ChatViaResponsesClientReq => ({
  model: "grok-4.5",
  messages: [{ role: "user", content: "hi" }],
  ...over,
});

describe("chatRequestToResponses & assertChatViaResponsesSupported", () => {
  test("maps messages, roles, multimodal parts, tools, tool_choice, response_format, reasoning & gpt-5 sampling", () => {
    expect(() => assertChatViaResponsesSupported(base({ n: 2 }))).toThrow(ClientInputError);
    expect(() => assertChatViaResponsesSupported(base({ stop: "END" }))).toThrow(ClientInputError);
    expect(() => assertChatViaResponsesSupported(base({ n: 1, stop: [] }))).not.toThrow();

    const p = chatRequestToResponses(
      base({
        max_completion_tokens: 100,
        stream: true,
        stream_options: { include_usage: true },
        temperature: 0.2,
        top_p: 0.9,
        user: "u1",
        reasoning_effort: "high",
        response_format: {
          type: "json_schema",
          json_schema: { name: "x", schema: { type: "object" } },
        },
        tool_choice: { type: "function", function: { name: "get_weather" } },
        messages: [
          { role: "developer", content: "dev" },
          { role: "system", content: "sys" },
          {
            role: "user",
            content: [
              { type: "text", text: "see" },
              { type: "image_url", image_url: { url: "https://x/a.png" } },
              { type: "image_url", image_url: "https://img" as unknown as { url: string } },
            ],
          },
          {
            role: "assistant",
            content: "thinking",
            tool_calls: [
              {
                id: "call_abc",
                type: "function",
                function: { name: "get_weather", arguments: '{"city":"SF"}' },
              },
            ],
          },
          { role: "tool", tool_call_id: "call_abc", content: "sunny" },
          {
            role: "assistant",
            content: [
              { type: "text", text: "a" },
              { type: "text", text: "b" },
            ],
          },
        ],
        tools: [
          {
            type: "function",
            function: { name: "get_weather", description: "w", parameters: { type: "object" } },
          },
          { type: "function", function: { name: "strict_fn", parameters: {}, strict: true } },
        ],
        ...({ seed: 42 } as Record<string, unknown>),
      }),
    );
    expect(p).toMatchObject({
      model: "grok-4.5",
      stream: true,
      max_output_tokens: 100,
      temperature: 0.2,
      top_p: 0.9,
      user: "u1",
      reasoning: { effort: "high" },
      tool_choice: { type: "function", name: "get_weather" },
      text: { format: { type: "json_schema", name: "x", schema: { type: "object" } } },
    });
    expect(p).not.toHaveProperty("stream_options");
    expect(p).not.toHaveProperty("seed");
    expect((p.tools as Array<{ strict: boolean }>).map((t) => t.strict)).toEqual([false, true]);
    const input = p.input as Array<Record<string, unknown>>;
    expect(input.slice(0, 2).map((i) => i.role)).toEqual(["developer", "system"]);
    expect(
      ((input[2]?.content ?? []) as Array<{ type: string }>).filter(
        (x) => x.type === "input_image",
      ),
    ).toHaveLength(2);
    expect(input.some((i) => i.type === "function_call" && i.call_id === "call_abc")).toBe(true);
    expect(input.some((i) => i.type === "function_call_output" && i.output === "sunny")).toBe(true);
    expect(
      ((input.at(-1)?.content ?? []) as Array<{ type: string }>).every(
        (c) => c.type === "input_text",
      ),
    ).toBe(true);

    // Scalar fallbacks, response_format variants, single-text collapse, tool_choice fallbacks, gpt-5 sampling gate
    expect(
      chatRequestToResponses(
        base({ max_tokens: 33, response_format: { type: "json_object" }, tool_choice: "auto" }),
      ),
    ).toMatchObject({
      max_output_tokens: 33,
      text: { format: { type: "json_object" } },
      tool_choice: "auto",
    });
    expect(
      chatRequestToResponses(
        base({ response_format: { type: "text" }, tool_choice: { type: "unknown" } as never }),
      ),
    ).toMatchObject({
      text: { format: { type: "text" } },
      tool_choice: { type: "unknown" },
    });
    expect(
      (
        chatRequestToResponses(
          base({ messages: [{ role: "user", content: [{ type: "text", text: "only" }] }] }),
        ).input as Array<{ content: string }>
      )[0]!.content,
    ).toBe("only");

    const dropped = chatRequestToResponses(
      base({ model: "gpt-5.6-sol", temperature: 0.7, top_p: 0.9 }),
    );
    expect(dropped.temperature).toBeUndefined();
    expect(dropped.top_p).toBeUndefined();
    const tempOne = chatRequestToResponses(
      base({ model: "gpt-5.6-sol", temperature: 1, top_p: 0.9 }),
    );
    expect(tempOne.temperature).toBe(1);
    expect(tempOne.top_p).toBeUndefined();
    expect(
      chatRequestToResponses(
        base({ model: "gpt-5.6-sol", temperature: 0.7, top_p: 0.9, reasoning_effort: "none" }),
      ),
    ).toMatchObject({
      temperature: 0.7,
      top_p: 0.9,
      reasoning: { effort: "none" },
    });
  });

  test("normalizes sparse/legacy user & tool content and incomplete tool/schema metadata", () => {
    for (const [content, output] of [
      [null, ""],
      [42, "42"],
      [[null, 4, {}, { text: null }, { text: "tool output" }], "tool output"],
    ] as const) {
      expect(
        chatRequestToResponses({
          model: "m",
          messages: [{ role: "tool", content }],
        } as unknown as ChatViaResponsesClientReq).input,
      ).toEqual([{ type: "function_call_output", call_id: "", output }]);
    }
    for (const [content, expected] of [
      [null, ""],
      [42, "42"],
      [[null, 4, {}], ""],
      [[{ type: "text" }], ""],
      [[{ type: "image_url", image_url: {} }], ""],
      [[null, { text: "retained" }], [{ type: "input_text", text: "retained" }]],
    ] as const) {
      expect(
        chatRequestToResponses({
          model: "m",
          messages: [{ role: "user", content }],
        } as unknown as ChatViaResponsesClientReq).input,
      ).toEqual([{ role: "user", content: expected }]);
    }
    const sparse = chatRequestToResponses({
      model: "m",
      messages: [],
      tools: [{ type: "function", function: { name: "f" } }],
      response_format: { type: "json_schema" },
    } as unknown as ChatViaResponsesClientReq);
    expect(sparse.tools).toEqual([
      { type: "function", name: "f", description: undefined, parameters: {}, strict: false },
    ]);
    expect(sparse.text).toEqual({ format: { type: "json_schema" } });
  });
});

describe("responsesJsonToChatCompletion & failure detection", () => {
  test("detects failures, formats messages, and maps finish reasons", () => {
    expect(isResponsesFailure({ status: "completed", error: null, output: [] })).toBe(false);
    for (const nonObj of [null, undefined, false, 42, "str"]) {
      expect(isResponsesFailure(nonObj)).toBe(false);
      expect(responsesFailureMessage(nonObj)).toBe("Responses upstream failed");
    }
    for (const [body, msg] of [
      [{ status: "failed" }, "Responses upstream failed (status=failed)"],
      [{ error: { message: "denied" } }, "denied"],
      [{ error: "offline" }, "offline"],
      [{ error: {} }, "Responses upstream failed (status=unknown)"],
      [{ error: { message: "" } }, "Responses upstream failed (status=unknown)"],
      [{ error: false }, "Responses upstream failed (status=unknown)"],
    ] as const) {
      expect(isResponsesFailure(body)).toBe(true);
      expect(responsesFailureMessage(body)).toBe(msg);
      expect(() => responsesJsonToChatCompletion(body, "m")).toThrow(ResponsesProtocolError);
    }
    expect(mapResponsesFinishReason({ status: "incomplete", incomplete_details: null })).toBe(
      "stop",
    );
    expect(
      mapResponsesFinishReason({ status: "incomplete", incomplete_details: { reason: 42 } }),
    ).toBe("stop");
    expect(
      mapResponsesFinishReason({
        status: "incomplete",
        incomplete_details: { reason: "max_tokens" },
      }),
    ).toBe("length");
    expect(
      mapResponsesFinishReason({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
      }),
    ).toBe("length");
    expect(
      mapResponsesFinishReason({
        status: "incomplete",
        incomplete_details: { reason: "content_filter" },
      }),
    ).toBe("content_filter");
  });

  test("maps text, tool calls, refusal, usage variants, sparse/object arguments, and validates required fields", () => {
    expect(
      responsesJsonToChatCompletion(
        {
          id: "resp_1",
          status: "completed",
          error: null,
          created_at: 1_700_000_000,
          model: "grok-4.5",
          output: [{ type: "message", content: [{ type: "output_text", text: "hello" }] }],
          usage: { input_tokens: 3, output_tokens: 2 },
        },
        "fallback",
      ),
    ).toMatchObject({
      object: "chat.completion",
      id: "resp_1",
      created: 1_700_000_000,
      choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    });

    // Tool calls, object/undefined arguments, missing call_id/name validation
    for (const args of [undefined, { path: "f" }, "{}"]) {
      const chat = responsesJsonToChatCompletion(
        {
          id: "r",
          status: "completed",
          error: null,
          model: "m",
          output: [
            null,
            false,
            { type: "function_call", id: "fc", call_id: "c1", name: "read", arguments: args },
          ],
        },
        "m",
      );
      expect(chat.choices[0]).toMatchObject({
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "read",
                arguments: typeof args === "object" ? '{"path":"f"}' : "{}",
              },
            },
          ],
        },
      });
    }
    expect(() =>
      responsesJsonToChatCompletion(
        { status: "completed", output: [{ type: "function_call", id: "fc", name: "f" }] },
        "m",
      ),
    ).toThrow(/call_id/);
    expect(() =>
      responsesJsonToChatCompletion(
        { status: "completed", output: [{ type: "function_call", call_id: "c1" }] },
        "m",
      ),
    ).toThrow(/missing name/);

    // Sparse defaults, empty output, refusal, string message content
    expect(
      responsesJsonToChatCompletion(
        { status: "completed", output: [{ type: "message", content: "plain" }] },
        "fb",
      ),
    ).toMatchObject({
      model: "fb",
      usage: null,
      choices: [{ message: { content: "plain" } }],
    });
    expect(
      responsesJsonToChatCompletion({ status: "completed", output: [] }, "m").choices[0]?.message
        .content,
    ).toBe("");
    for (const bad of [null, false, "legacy", {}, { output: false }]) {
      expect(responsesJsonToChatCompletion(bad, "fb")).toMatchObject({
        id: "resp_unknown",
        model: "fb",
        usage: null,
      });
    }
    expect(
      responsesJsonToChatCompletion(
        {
          output: [
            {},
            { refusal: "top" },
            { type: "message", content: false },
            {
              content: [
                null,
                false,
                { refusal: "part" },
                { type: "text", text: "a" },
                { text: "b" },
                { type: "text", text: 42 },
              ],
            },
          ],
        },
        "m",
      ).choices[0]?.message,
    ).toMatchObject({ content: "ab", refusal: "toppart" });
  });
});
