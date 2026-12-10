import { describe, expect, test } from "vitest";
import type { AnyStrategy } from "../../src/composition";
import type { RequestContext } from "../../src/core/context";
import { ClientInputError } from "../../src/lib/error";
import type { AnthropicMessagesPayload } from "../../src/protocols/anthropic/types";
import {
  adaptAnthropicEventToChatSse,
  anthropicResponseToChat,
  chatRequestToMessages,
  initAnthropicToChatStreamState,
} from "../../src/protocols/cross-format/chat-messages";
import {
  adaptResponsesEventToAnthropicSse,
  finalizeMessagesViaResponsesStream,
  initMessagesViaResponsesStreamState,
  messagesToResponsesPayload,
  responsesJsonToAnthropicMessage,
} from "../../src/protocols/cross-format/messages-to-responses";
import {
  adaptChatChunkToResponsesSse,
  chatJsonToResponses,
  finalizeChatToResponsesStream,
  initChatToResponsesStreamState,
  responsesRequestToChat,
} from "../../src/protocols/cross-format/responses-chat";
import { makePassthroughStrategy } from "../../src/strategies/passthrough";
import { makeTranslatedStrategy, type TranslationMode } from "../../src/strategies/translated";
import type {
  ChatCompletionChunk,
  ChatCompletionsPayload,
  ResponsesPayload,
  UpstreamResult,
} from "../../src/upstream/types";

function makeStrategy(opts: {
  source: "anthropic_messages" | "chat_completions" | "responses";
  target: "anthropic_messages" | "chat_completions" | "responses";
  send?: (body: unknown, signal?: AbortSignal) => Promise<UpstreamResult<unknown>>;
  copilotSanitize?: boolean;
  exactModel?: boolean;
  sanitizeOrphanedToolResults?: boolean;
  reorderToolResults?: boolean;
}): AnyStrategy {
  const send =
    opts.send ??
    (async () => {
      throw new Error("unused");
    });
  if (opts.source === "responses" && opts.target === "responses") {
    return makePassthroughStrategy({
      name: "protocol-converted",
      protocol: "responses",
      copilot: false,
      requireTerminalOnEof: true,
      routingPath: "responses-passthrough",
      send,
    }) as unknown as AnyStrategy;
  }
  const modes: Record<string, TranslationMode> = {
    "anthropic_messages:responses": "messages-to-responses",
    "chat_completions:anthropic_messages": "chat-to-messages",
    "chat_completions:responses": "chat-to-responses",
    "responses:chat_completions": "responses-to-chat",
    "responses:anthropic_messages": "responses-to-messages",
  };
  return makeTranslatedStrategy({
    name: "protocol-converted",
    mode: modes[`${opts.source}:${opts.target}`]!,
    send,
    exactModel: opts.exactModel ?? true,
    ...(opts.copilotSanitize !== undefined ? { copilotSanitize: opts.copilotSanitize } : {}),
    ...(opts.sanitizeOrphanedToolResults !== undefined
      ? { sanitizeOrphanedToolResults: opts.sanitizeOrphanedToolResults }
      : {}),
    ...(opts.reorderToolResults !== undefined
      ? { reorderToolResults: opts.reorderToolResults }
      : {}),
  }) as unknown as AnyStrategy;
}

const ctx = { anthropicBeta: null, requestId: "req" } as RequestContext;
const sse = (event: string | null, data: unknown) => ({
  event,
  data: typeof data === "string" ? data : JSON.stringify(data),
  id: null,
  retry: null,
});

const messages = (extra?: Partial<AnthropicMessagesPayload>): AnthropicMessagesPayload => ({
  model: "gpt-5.6-sol",
  max_tokens: 32,
  system: null,
  metadata: null,
  stop_sequences: null,
  stream: false,
  temperature: null,
  top_p: null,
  top_k: null,
  tools: [
    {
      name: "get_weather",
      description: "weather",
      input_schema: { type: "object", properties: { city: { type: "string" } } },
    },
  ],
  tool_choice: { type: "auto" },
  thinking: null,
  service_tier: null,
  messages: [
    { role: "user", content: "weather in Paris" },
    {
      role: "assistant",
      content: [
        { type: "text", text: "checking" },
        { type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Paris" } },
        { type: "redacted_thinking", data: "opaque" } as never,
      ],
    },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "call_1", content: "sunny", is_error: null }],
    },
  ],
  ...extra,
});

describe("cross-format translation & strategies", () => {
  test("messages <-> responses: sanitization, exactModel, orphan flags, rejections, JSON and SSE", () => {
    const sanitized = messagesToResponsesPayload(messages(), {
      copilotSanitize: true,
      exactModel: false,
    });
    const input = sanitized.input as Array<Record<string, unknown>>;
    expect(input.some((i) => i.type === "function_call" && i.call_id === "call_1")).toBe(true);
    expect(input.some((i) => i.type === "function_call_output" && i.output === "sunny")).toBe(true);
    expect(JSON.stringify(input)).not.toContain("redacted_thinking");
    expect(() =>
      messagesToResponsesPayload(messages(), { copilotSanitize: false, exactModel: true }),
    ).toThrow(ClientInputError);

    // exactModel + orphan flags
    const orphanPayload = messages({
      model: "claude-sonnet-4-5-20250514",
      messages: [
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "call_1", name: "get_weather", input: {} }],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "missing", content: "drop", is_error: null },
            { type: "tool_result", tool_use_id: "call_1", content: "sunny", is_error: null },
          ],
        },
      ],
    });
    expect(
      JSON.stringify(
        messagesToResponsesPayload(orphanPayload, {
          copilotSanitize: true,
          exactModel: true,
          sanitizeOrphanedToolResults: false,
        }).input,
      ),
    ).toContain("missing");
    const dropped = messagesToResponsesPayload(orphanPayload, {
      copilotSanitize: true,
      exactModel: true,
      sanitizeOrphanedToolResults: true,
    });
    expect(dropped.model).toBe("claude-sonnet-4-5-20250514");
    expect(JSON.stringify(dropped.input)).not.toContain("missing");

    // Server tools reject before send; failed/truncated stream throws
    const strategy = makeStrategy({
      source: "anthropic_messages",
      target: "responses",
      copilotSanitize: true,
      exactModel: true,
    });
    expect(() =>
      strategy.prepare(
        messages({
          messages: [{ role: "user", content: "hi" }],
          tools: [
            {
              name: "web_search",
              description: null,
              input_schema: {},
              type: "web_search_20260209",
            },
          ],
        }),
        ctx,
      ),
    ).toThrow(/tool type/);
    const up = strategy.prepare(
      messages({
        model: "claude-sonnet-4-5-20250514",
        messages: [{ role: "user", content: "hi" }],
      }),
      ctx,
    ) as ResponsesPayload;
    expect(up.model).toBe("claude-sonnet-4-5-20250514");
    expect(() =>
      strategy.adaptChunk(
        sse("response.failed", { type: "response.failed", error: { message: "boom" } }),
        strategy.initStreamState(up, ctx),
        ctx,
      ),
    ).toThrow(/boom|Responses stream failed/);
    expect(() => strategy.finalizeStream?.(strategy.initStreamState(up, ctx), ctx)).toThrow(
      /Truncated stream/,
    );

    // JSON & SSE responses -> anthropic
    const json = responsesJsonToAnthropicMessage(
      {
        id: "resp_1",
        model: "gpt-5.6-sol",
        output: [
          { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
          {
            type: "function_call",
            call_id: "call_2",
            name: "get_weather",
            arguments: '{"city":"Paris"}',
          },
        ],
        usage: { input_tokens: 10, output_tokens: 4, input_tokens_details: { cached_tokens: 3 } },
      },
      "gpt-5.6-sol",
    );
    expect(json.stop_reason).toBe("tool_use");
    expect(json.content).toEqual(
      expect.arrayContaining([
        { type: "text", text: "ok" },
        expect.objectContaining({ type: "tool_use", id: "call_2" }),
      ]),
    );

    const st = initMessagesViaResponsesStreamState("gpt-5.6-sol");
    const streamOut = [
      ...adaptResponsesEventToAnthropicSse(
        sse("response.created", {
          type: "response.created",
          response: { id: "r1", model: "gpt-5.6-sol" },
        }),
        st,
      ),
      ...adaptResponsesEventToAnthropicSse(
        sse("response.output_text.delta", { type: "response.output_text.delta", delta: "pong" }),
        st,
      ),
      ...adaptResponsesEventToAnthropicSse(
        sse("response.output_item.added", {
          type: "response.output_item.added",
          output_index: 0,
          item: { id: "fc_1", type: "function_call", call_id: "call_2", name: "get_weather" },
        }),
        st,
      ),
      ...adaptResponsesEventToAnthropicSse(
        sse("response.function_call_arguments.delta", {
          type: "response.function_call_arguments.delta",
          item_id: "fc_1",
          output_index: 0,
          delta: "{}",
        }),
        st,
      ),
      ...adaptResponsesEventToAnthropicSse(
        sse("response.completed", {
          type: "response.completed",
          response: {
            id: "r1",
            model: "gpt-5.6-sol",
            status: "completed",
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        }),
        st,
      ),
      ...finalizeMessagesViaResponsesStream(st),
    ]
      .map((e) => e.data)
      .join("\n");
    expect(streamOut).toContain("pong");
    expect(streamOut).toContain("get_weather");
    expect(streamOut).toContain("tool_use");
  });

  test("chat <-> messages <-> responses conversions, rejections, and SSE adaptation", () => {
    const chat: ChatCompletionsPayload = {
      model: "vendor-model",
      max_tokens: 16,
      messages: [
        { role: "user", content: "weather" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "get_weather", arguments: '{"city":"Paris"}' },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "sunny" },
      ],
      tools: [
        {
          type: "function",
          function: { name: "get_weather", description: "w", parameters: { type: "object" } },
        },
      ],
    };
    const ant = chatRequestToMessages(chat);
    expect(ant.messages[1]?.content).toEqual([
      { type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Paris" } },
    ]);
    const back = anthropicResponseToChat({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "vendor-model",
      content: [{ type: "tool_use", id: "call_9", name: "get_weather", input: { city: "Lyon" } }],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: {
        input_tokens: 5,
        output_tokens: 2,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: 1,
        service_tier: null,
      },
    });
    expect(back.choices[0]?.message.tool_calls?.[0]?.id).toBe("call_9");
    expect(back.usage?.prompt_tokens).toBe(6);

    // Responses <-> Chat + opaque state/reasoning/tool rejections
    expect(() =>
      responsesRequestToChat({ model: "m", input: "hi", previous_response_id: "old" }),
    ).toThrow(/previous_response_id/);
    const rChat = responsesRequestToChat({
      model: "m",
      max_output_tokens: 20,
      input: [
        { role: "user", content: "w" },
        {
          type: "function_call",
          call_id: "call_1",
          name: "get_weather",
          arguments: '{"city":"Paris"}',
        },
        { type: "function_call_output", call_id: "call_1", output: "sunny" },
      ],
      tools: [{ type: "function", name: "get_weather", parameters: { type: "object" } }],
    });
    expect(rChat.messages[1]?.tool_calls?.[0]?.id).toBe("call_1");
    expect(
      (chatJsonToResponses(back).output as Array<Record<string, unknown>>).some(
        (i) => i.call_id === "call_9",
      ),
    ).toBe(true);

    expect(() =>
      makeStrategy({ source: "responses", target: "anthropic_messages" }).prepare(
        {
          model: "m",
          max_output_tokens: 8,
          input: [{ type: "reasoning", encrypted_content: "secret" }],
        } as ResponsesPayload,
        ctx,
      ),
    ).toThrow(/encrypted reasoning/);
    expect(() =>
      makeStrategy({ source: "chat_completions", target: "anthropic_messages" }).prepare(
        {
          model: "m",
          max_tokens: 4,
          messages: [{ role: "user", content: "hi" }],
          tools: [{ type: "web_search" } as never],
        },
        ctx,
      ),
    ).toThrow(/tool type/);

    // Chat SSE -> Responses SSE & Anthropic SSE -> Chat SSE
    const c2r = initChatToResponsesStreamState("m");
    const chunk: ChatCompletionChunk = {
      id: "chatcmpl_1",
      object: "chat.completion.chunk",
      created: 1,
      model: "m",
      system_fingerprint: null,
      usage: null,
      choices: [
        {
          index: 0,
          logprobs: null,
          finish_reason: null,
          delta: {
            content: null,
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_4",
                type: "function",
                function: { name: "get_weather", arguments: '{"city":"Paris"}' },
              },
            ],
          },
        },
      ],
    };
    expect(adaptChatChunkToResponsesSse(chunk, c2r).map((e) => e.event)).toEqual([
      "response.created",
      "response.in_progress",
      "response.output_item.added",
      "response.function_call_arguments.delta",
    ]);
    expect(
      adaptChatChunkToResponsesSse(
        {
          ...chunk,
          choices: [
            {
              index: 0,
              delta: { content: null, role: null, tool_calls: [] },
              finish_reason: "tool_calls",
              logprobs: null,
            },
          ],
        },
        c2r,
      ),
    ).toEqual([]);
    const final = finalizeChatToResponsesStream(c2r);
    expect(final.map((e) => e.event)).toEqual([
      "response.function_call_arguments.done",
      "response.output_item.done",
      "response.completed",
    ]);

    expect(
      adaptAnthropicEventToChatSse(
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "call_5", name: "get_weather", input: {} },
        },
        initAnthropicToChatStreamState("m"),
      )[0]?.data,
    ).toContain("call_5");
  });

  test("strategy dispatch, inline errors, terminal checks, and stream usage accounting", async () => {
    let calls = 0;
    const toChat = makeStrategy({
      source: "responses",
      target: "chat_completions",
      send: async () => {
        calls += 1;
        return {
          id: "c1",
          object: "chat.completion",
          created: 1,
          model: "m",
          system_fingerprint: null,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "pong", tool_calls: null },
              logprobs: null,
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 2,
            completion_tokens: 1,
            total_tokens: 3,
            prompt_tokens_details: null,
          },
        };
      },
    });
    const up = toChat.prepare({ model: "m", input: "ping", max_output_tokens: 8 }, ctx);
    const dispatched = await toChat.dispatch(up, ctx);
    expect(calls).toBe(1);
    expect(dispatched.kind).toBe("json");
    if (dispatched.kind === "json")
      expect(JSON.stringify(toChat.adaptJson(dispatched.body, up, ctx))).toContain("pong");
    expect(
      toChat.adaptStreamError(new Error("cancelled"), toChat.initStreamState(up, ctx), ctx)[0]
        ?.data,
    ).toContain("cancelled");

    // Inline Anthropic error + passthrough Responses terminal check + chat-via-responses error format
    const chatToAnt = makeStrategy({ source: "chat_completions", target: "anthropic_messages" });
    const cUp = chatToAnt.prepare(
      { model: "m", max_tokens: 8, messages: [{ role: "user", content: "ping" }] },
      ctx,
    );
    const cSt = chatToAnt.initStreamState(cUp, ctx);
    expect(
      chatToAnt.adaptChunk(
        sse("error", { type: "error", error: { type: "api_error", message: "nope" } }),
        cSt,
        ctx,
      )[0]?.data,
    ).toContain("nope");
    expect(chatToAnt.streamOutcome?.(cSt)).toBe("error");
    expect(chatToAnt.finalizeStream?.(cSt, ctx)).toEqual([]);

    const pass = makeStrategy({ source: "responses", target: "responses" });
    const pUp = pass.prepare(
      { model: "exact", input: "ping", stream: true, temperature: 0.2 },
      ctx,
    ) as ResponsesPayload;
    const pSt = pass.initStreamState(pUp, ctx);
    pass.adaptChunk(sse("response.failed", { type: "response.failed" }), pSt, ctx);
    expect(pass.streamOutcome?.(pSt)).toBe("error");
    expect(() => pass.finalizeStream?.(pass.initStreamState(pUp, ctx), ctx)).toThrow(
      /terminal response event/,
    );
    expect(
      pass.adaptStreamError(new Error("resp broke"), pass.initStreamState(pUp, ctx), ctx)[0]?.event,
    ).toBe("error");

    const via = makeStrategy({ source: "chat_completions", target: "responses" });
    const vUp = via.prepare(
      { model: "m", messages: [{ role: "user", content: "ping" }], stream: true },
      ctx,
    );
    expect(() => via.finalizeStream?.(via.initStreamState(vUp, ctx), ctx)).toThrow(
      /terminal response event/,
    );
    expect(
      JSON.parse(
        String(
          via.adaptStreamError(new Error("chat broke"), via.initStreamState(vUp, ctx), ctx)[0]
            ?.data,
        ),
      ),
    ).toEqual({
      error: { message: "chat broke", type: "server_error", code: "stream_error" },
    });

    // Stream usage keeps anthropic input uncached and records chat cache once
    const mSt = chatToAnt.initStreamState(cUp, ctx);
    chatToAnt.adaptChunk(
      sse("message_start", {
        type: "message_start",
        message: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          content: [],
          model: "m",
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: 5,
            output_tokens: 0,
            cache_creation_input_tokens: 1,
            cache_read_input_tokens: 2,
            service_tier: null,
          },
        },
      }),
      mSt,
      ctx,
    );
    expect(chatToAnt.describeEndLog({ kind: "stream", req: cUp, state: mSt }, ctx)).toMatchObject({
      inputTokens: 5,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
      outputTokens: 0,
    });

    const rSt = toChat.initStreamState(up, ctx);
    toChat.adaptChunk(
      sse(null, {
        id: "c1",
        object: "chat.completion.chunk",
        created: 1,
        model: "m",
        choices: [],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 4,
          total_tokens: 14,
          prompt_tokens_details: { cached_tokens: 3 },
        },
      }),
      rSt,
      ctx,
    );
    expect(toChat.describeEndLog({ kind: "stream", req: up, state: rSt }, ctx)).toMatchObject({
      inputTokens: 7,
      cacheReadTokens: 3,
      outputTokens: 4,
    });
  });

  test("cross-format edge conversions and unsupported field rejections", () => {
    const baseChat = (extra: Record<string, unknown>): ChatCompletionsPayload =>
      ({
        model: "m",
        max_tokens: 16,
        messages: [{ role: "user", content: "hi" }],
        ...extra,
      }) as ChatCompletionsPayload;

    // chat -> messages: tool_choice variants, array system text, base64 images, stop reasons
    const withParts = chatRequestToMessages(
      baseChat({
        messages: [
          { role: "system", content: [{ type: "text", text: "be brief" }] },
          {
            role: "user",
            content: [
              { type: "text", text: "see" },
              { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
            ],
          },
        ],
        tool_choice: { type: "function", function: { name: "echo" } },
      }),
    );
    expect(withParts.system).toBe("be brief");
    expect(withParts.tool_choice).toEqual({ type: "tool", name: "echo" });
    expect(withParts.messages[0]?.content).toEqual([
      { type: "text", text: "see" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } },
    ]);
    expect(chatRequestToMessages(baseChat({ tool_choice: "required" })).tool_choice).toEqual({
      type: "any",
    });
    expect(chatRequestToMessages(baseChat({ tool_choice: "none" })).tool_choice).toEqual({
      type: "none",
    });
    expect(() =>
      chatRequestToMessages(baseChat({ tool_choice: { type: "function", function: {} } })),
    ).toThrow(/requires a name/);
    expect(() =>
      chatRequestToMessages(
        baseChat({
          messages: [
            {
              role: "user",
              content: [{ type: "image_url", image_url: { url: "https://a/b.png" } }],
            },
          ],
        }),
      ),
    ).toThrow(/base64 image/);

    for (const [stop_reason, expected] of [
      ["max_tokens", "length"],
      ["refusal", "content_filter"],
    ] as const) {
      expect(
        anthropicResponseToChat({
          id: "m1",
          type: "message",
          role: "assistant",
          model: "m",
          content: [{ type: "text", text: "x" }],
          stop_reason,
          stop_sequence: null,
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_creation_input_tokens: null,
            cache_read_input_tokens: null,
            service_tier: null,
          },
        }).choices[0]?.finish_reason,
      ).toBe(expected);
    }

    // rejectUnsupportedChat branches
    for (const bad of [
      { n: 2 },
      { audio: { voice: "alloy" } },
      { prediction: { type: "content" } },
      { store: true },
      { response_format: { type: "json_object" } },
      { messages: [{ role: "user", content: [{ type: "input_audio" }] }] },
    ]) {
      expect(() => chatRequestToMessages(baseChat(bad))).toThrow(ClientInputError);
    }

    // responses -> chat: string item, multi function_call, input_image, tool_choice, rejections
    const multi = responsesRequestToChat({
      model: "m",
      max_output_tokens: 16,
      tool_choice: { type: "function", name: "echo" },
      input: [
        "hello",
        {
          role: "user",
          content: [
            { type: "input_text", text: "look" },
            { type: "input_image", image_url: "data:image/png;base64,AA==" },
          ],
        },
        { type: "function_call", call_id: "c1", name: "echo", arguments: '{"a":1}' },
        { type: "function_call", call_id: "c2", name: "echo", arguments: '{"a":2}' },
      ],
    });
    expect(multi.tool_choice).toEqual({ type: "function", function: { name: "echo" } });
    expect(multi.messages[0]).toEqual({ role: "user", content: "hello" });
    expect(multi.messages[1]?.content).toEqual([
      { type: "text", text: "look" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
    ]);
    expect(multi.messages[2]?.tool_calls).toHaveLength(2);
    expect(
      responsesRequestToChat({ model: "m", input: "hi", tool_choice: "required" }).tool_choice,
    ).toBe("required");

    for (const bad of [
      { model: "m", input: "hi", tool_choice: { type: "function" } },
      { model: "m", input: "hi", tools: [{ type: "web_search_preview" }] },
      { model: "m", input: 123 as never },
      { model: "m", input: [{ type: "computer_call" }] },
      { model: "m", input: [{ role: "user", content: 42 as never }] },
      { model: "m", input: [{ role: "user", content: ["bad-part" as never] }] },
      {
        model: "m",
        input: [{ role: "user", content: [{ type: "input_text", encrypted_content: "x" }] }],
      },
      { model: "m", input: [{ role: "user", content: [{ type: "input_file" }] }] },
    ]) {
      expect(() => responsesRequestToChat(bad as ResponsesPayload)).toThrow(ClientInputError);
    }
  });
});
