import { describe, expect, test } from "bun:test";
import type { RequestContext } from "../../../src/core/context";
import {
  adaptChatChunkToResponsesSse,
  finalizeChatToResponsesStream,
  initChatToResponsesStreamState,
  MissingChatFinishReasonError,
} from "../../../src/protocols/cross-format/responses-chat";
import { makeTranslatedStrategy } from "../../../src/strategies/translated";
import type { ChatCompletionChunk } from "../../../src/upstream/types";

const makeStrategy = (target: "chat_completions" | "anthropic_messages") =>
  makeTranslatedStrategy({
    name: "protocol-converted",
    mode: target === "chat_completions" ? "responses-to-chat" : "responses-to-messages",
    exactModel: true,
    send: async () => ({}),
  });

const chunk = (delta: Record<string, unknown> = {}, finish: string | null = null) =>
  ({
    id: "fixture-response",
    model: "raw-model",
    created: 123,
    object: "chat.completion.chunk",
    system_fingerprint: null,
    usage: null,
    choices: [
      {
        index: 0,
        logprobs: null,
        delta: { role: null, content: null, tool_calls: [], ...delta },
        finish_reason: finish,
      },
    ],
  }) as ChatCompletionChunk;

const usage = {
  prompt_tokens: 30,
  completion_tokens: 19,
  total_tokens: 49,
  prompt_tokens_details: { cached_tokens: 4 },
  completion_tokens_details: null,
};
const decode = (events: { data: string | Promise<string> }[]) =>
  events.map((e) => JSON.parse(String(e.data)));
const frame = (data: unknown) => ({
  event: null,
  id: null,
  retry: null,
  data: typeof data === "string" ? data : JSON.stringify(data),
});
const ctx = { requestId: "fixture" } as RequestContext;

describe("converted Responses stream lifecycle", () => {
  test("text lifecycle, late usage retention, interleaved tools, incomplete & error guards", () => {
    const st = initChatToResponsesStreamState("requested-model");
    const events = [
      ...adaptChatChunkToResponsesSse(chunk({ role: "assistant", content: "" }), st),
      ...adaptChatChunkToResponsesSse(chunk({ content: "RAVEN_" }), st),
      ...adaptChatChunkToResponsesSse(chunk({ content: "SSE" }, "stop"), st),
    ];
    expect(events.some((e) => e.event === "response.completed")).toBe(false);
    expect(
      adaptChatChunkToResponsesSse({ ...chunk(), id: "u", model: "u", choices: [], usage }, st),
    ).toEqual([]);
    events.push(...finalizeChatToResponsesStream(st));
    const vals = decode(events);
    expect(vals.map((v) => v.type)).toEqual([
      "response.created",
      "response.in_progress",
      "response.output_item.added",
      "response.content_part.added",
      "response.output_text.delta",
      "response.output_text.delta",
      "response.output_text.done",
      "response.content_part.done",
      "response.output_item.done",
      "response.completed",
    ]);
    expect(vals.map((v) => v.sequence_number)).toEqual(vals.map((_, i) => i));
    expect(vals.at(-1).response).toMatchObject({
      id: "fixture-response",
      model: "raw-model",
      status: "completed",
      usage: {
        input_tokens: 30,
        output_tokens: 19,
        total_tokens: 49,
        input_tokens_details: { cached_tokens: 4 },
      },
    });
    expect(finalizeChatToResponsesStream(st)).toEqual([]);
    expect(adaptChatChunkToResponsesSse(chunk({ content: "late" }), st)).toEqual([]);

    // Interleaved text + parallel tools
    const stTool = initChatToResponsesStreamState("m");
    const tVals = decode([
      ...adaptChatChunkToResponsesSse(
        chunk({
          content: "Checking",
          tool_calls: [{ index: 2, function: { arguments: '{"text":' } }],
        }),
        stTool,
      ),
      ...adaptChatChunkToResponsesSse(
        chunk({
          tool_calls: [
            { index: 0, id: "call_first", function: { name: "echo", arguments: "{}" } },
            { index: 2, id: "call_second", function: { name: "echo", arguments: '"ok"' } },
          ],
        }),
        stTool,
      ),
      ...adaptChatChunkToResponsesSse(
        chunk({ tool_calls: [{ index: 2, function: { arguments: "}" } }] }, "tool_calls"),
        stTool,
      ),
      ...finalizeChatToResponsesStream(stTool),
    ]);
    expect(tVals.at(-1).response.output).toMatchObject([
      { type: "message" },
      { type: "function_call", call_id: "call_second", arguments: '{"text":"ok"}' },
      { type: "function_call", call_id: "call_first", arguments: "{}" },
    ]);

    // Incomplete reasons
    for (const [finish, reason] of [
      ["length", "max_output_tokens"],
      ["content_filter", "content_filter"],
    ] as const) {
      const s = initChatToResponsesStreamState("m");
      adaptChatChunkToResponsesSse(chunk({ content: "partial" }, finish), s);
      expect(decode(finalizeChatToResponsesStream(s)).at(-1)).toMatchObject({
        type: "response.incomplete",
        response: { status: "incomplete", incomplete_details: { reason }, usage: null },
      });
    }

    // Truncated stream, missing tool metadata, inline error
    const trunc = initChatToResponsesStreamState("m");
    adaptChatChunkToResponsesSse(chunk({ content: "p" }), trunc);
    expect(() => finalizeChatToResponsesStream(trunc)).toThrow("Truncated stream");
    const badTool = initChatToResponsesStreamState("m");
    adaptChatChunkToResponsesSse(
      chunk({ tool_calls: [{ index: 0, function: { arguments: "{}" } }] }, "tool_calls"),
      badTool,
    );
    expect(() => finalizeChatToResponsesStream(badTool)).toThrow("Incomplete tool metadata");
    adaptChatChunkToResponsesSse(chunk({}, "stop"), trunc);
    expect(
      decode(
        adaptChatChunkToResponsesSse(
          { ...chunk(), error: { message: "boom" } } as ChatCompletionChunk,
          trunc,
        ),
      )[0],
    ).toMatchObject({
      type: "error",
      message: "boom",
    });
    expect(finalizeChatToResponsesStream(trunc)).toEqual([]);
  });

  test("strategy finalization at EOF/DONE, MissingChatFinishReasonError details, blank/other frames & Anthropic error contract", () => {
    for (const sentinel of [null, "[DONE]", " [DONE] \t"]) {
      const strategy = makeStrategy("chat_completions");
      const st = strategy.initStreamState({ model: "m", messages: [], stream: true }, ctx);
      strategy.adaptChunk(frame(chunk({ content: "ok" }, "stop")), st, ctx);
      strategy.adaptChunk(frame({ ...chunk(), choices: [], usage }), st, ctx);
      const end = sentinel
        ? strategy.adaptChunk(frame(sentinel), st, ctx)
        : strategy.finalizeStream!(st, ctx);
      expect(decode(end).at(-1)).toMatchObject({
        type: "response.completed",
        response: { usage: { input_tokens: 30, output_tokens: 19 } },
      });
      expect(strategy.finalizeStream!(st, ctx)).toEqual([]);
    }

    // Missing finish_reason reports MissingChatFinishReasonError + retryable SSE error
    for (const sentinel of [null, "[DONE]"]) {
      const strategy = makeStrategy("chat_completions");
      const st = strategy.initStreamState({ model: "m", messages: [], stream: true }, ctx);
      strategy.adaptChunk(frame(chunk({ content: "partial" })), st, ctx);
      if (sentinel) strategy.adaptChunk(frame('{"broken":'), st, ctx);
      strategy.adaptChunk(frame({ ...chunk(), choices: [], usage }), st, ctx);
      let caught: unknown;
      try {
        if (sentinel) strategy.adaptChunk(frame(sentinel), st, ctx);
        else strategy.finalizeStream!(st, ctx);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(MissingChatFinishReasonError);
      expect((caught as Error).message).toBe(
        `Truncated stream: terminal response event was not received (upstream_end=${sentinel ? "done" : "eof"}, last_frame=usage, unparsed_frame_seen=${Boolean(sentinel)}, usable_finish_reason=false)`,
      );
      expect(decode(strategy.adaptStreamError(caught, st, ctx))).toEqual([
        {
          type: "error",
          code: "upstream_stream_read_error",
          message:
            "Upstream stream ended before a terminal response event: Chat Completions did not provide a usable finish_reason.",
        },
      ]);
    }

    // Blank frame ignored + empty-choice metadata classified as "other"
    const sOther = makeStrategy("chat_completions");
    const stOther = sOther.initStreamState({ model: "m", messages: [], stream: true }, ctx);
    const otherFrame = frame({ ...chunk(), choices: [], usage: null });
    expect(decode(sOther.adaptChunk(otherFrame, stOther, ctx)).map((e) => e.type)).toEqual([
      "response.created",
      "response.in_progress",
    ]);
    expect(sOther.isStreamTerminal?.(otherFrame, stOther)).toBe(false);
    expect(sOther.adaptChunk(frame("   \t "), stOther, ctx)).toEqual([]);
    expect(() => sOther.adaptChunk(frame(" [DONE] \t"), stOther, ctx)).toThrow(/last_frame=other/);
    expect(sOther.isStreamTerminal?.(frame(" [DONE] \t"), stOther)).toBe(true);

    // Anthropic-backed conversion error contract
    const ant = makeStrategy("anthropic_messages");
    const stAnt = ant.initStreamState({ model: "m", messages: [], stream: true }, ctx);
    ant.adaptChunk(
      frame({
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "c1", name: "echo", input: {} },
      }),
      stAnt,
      ctx,
    );
    ant.adaptChunk(frame({ type: "message_stop" }), stAnt, ctx);
    let antErr: unknown;
    try {
      ant.finalizeStream!(stAnt, ctx);
    } catch (e) {
      antErr = e;
    }
    expect(decode(ant.adaptStreamError(antErr, stAnt, ctx))).toEqual([
      { type: "error", message: "Truncated stream: terminal response event was not received" },
    ]);
  });
});
