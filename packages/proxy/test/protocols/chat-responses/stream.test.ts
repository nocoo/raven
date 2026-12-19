import type { SSEMessage } from "hono/streaming";
import { describe, expect, test } from "bun:test";
import {
  adaptResponsesEventToChatChunks,
  initChatViaResponsesStreamState,
  ResponsesStreamFailedError,
} from "../../../src/protocols/chat-responses/stream";
import type { ServerSentEvent } from "../../../src/util/sse";

const sse = (event: string, data: unknown): ServerSentEvent => ({
  event,
  data: typeof data === "string" ? data : JSON.stringify(data),
  id: "",
  retry: null,
});
const parseData = (msg: SSEMessage) => {
  const data = typeof msg.data === "string" ? msg.data : undefined;
  return !data || data === "[DONE]" ? data : JSON.parse(data);
};
const created = (includeUsage = false) => {
  const st = initChatViaResponsesStreamState({ model: "m", includeUsage });
  adaptResponsesEventToChatChunks(
    sse("response.created", {
      type: "response.created",
      response: { id: "r1", model: "m", created_at: 1 },
    }),
    st,
  );
  return st;
};
const added = (
  st: ReturnType<typeof created>,
  item: Record<string, unknown>,
  output_index?: number,
) =>
  adaptResponsesEventToChatChunks(
    sse("response.output_item.added", {
      type: "response.output_item.added",
      item,
      ...(output_index !== undefined ? { output_index } : {}),
    }),
    st,
  );
const argsDelta = (st: ReturnType<typeof created>, payload: Record<string, unknown>) =>
  adaptResponsesEventToChatChunks(
    sse("response.function_call_arguments.delta", {
      type: "response.function_call_arguments.delta",
      ...payload,
    }),
    st,
  );
const collectArgs = (chunks: SSEMessage[], index: number) =>
  chunks
    .flatMap((m) => parseData(m)?.choices?.[0]?.delta?.tool_calls ?? [])
    .filter((tc: { index: number }) => tc.index === index)
    .map((tc: { function?: { arguments?: string } }) => tc.function?.arguments ?? "")
    .join("");

describe("adaptResponsesEventToChatChunks", () => {
  test("streams text, refusal, usage chunks, terminal reasons, unknown/malformed/post-done no-ops", () => {
    const st = initChatViaResponsesStreamState({ model: "grok-4.5", includeUsage: true });
    const c1 = adaptResponsesEventToChatChunks(
      sse("response.created", {
        type: "response.created",
        response: { id: "resp_t", model: "grok-4.5", created_at: 100 },
      }),
      st,
    );
    expect(parseData(c1[0]!)).toMatchObject({ choices: [{ delta: { role: "assistant" } }] });
    expect(
      parseData(
        adaptResponsesEventToChatChunks(sse("response.output_text.delta", { delta: "hi" }), st)[0]!,
      ),
    ).toMatchObject({ choices: [{ delta: { content: "hi" } }] });
    expect(
      parseData(
        adaptResponsesEventToChatChunks(sse("response.refusal.delta", { delta: "nope" }), st)[0]!,
      ),
    ).toMatchObject({ choices: [{ delta: { refusal: "nope" } }] });
    expect(
      adaptResponsesEventToChatChunks(
        sse("response.reasoning_summary_text.delta", { delta: "x" }),
        st,
      ),
    ).toEqual([]);
    expect(
      adaptResponsesEventToChatChunks(sse("response.output_text.delta", "not-json"), st).length,
    ).toBeLessThanOrEqual(1);

    const terminal = adaptResponsesEventToChatChunks(
      sse("response.completed", {
        type: "response.completed",
        response: { usage: { input_tokens: 4, output_tokens: 5 } },
      }),
      st,
    );
    expect(terminal.map((m) => m.data)).toContain("[DONE]");
    const parsed = terminal.map(parseData);
    expect(parsed.some((d) => d?.choices?.[0]?.finish_reason === "stop")).toBe(true);
    expect(parsed.find((d) => d?.usage && d.choices?.length === 0)).toMatchObject({
      usage: { prompt_tokens: 4, completion_tokens: 5, total_tokens: 9 },
    });
    expect(
      adaptResponsesEventToChatChunks(sse("response.output_text.delta", { delta: "late" }), st),
    ).toEqual([]);

    // response.done, top-level usage, and incomplete reasons
    const stDone = created(true);
    const tDone = adaptResponsesEventToChatChunks(
      sse("response.done", { type: "response.done", usage: { input_tokens: 7, output_tokens: 8 } }),
      stDone,
    );
    expect(tDone.some((m) => m.data === "[DONE]")).toBe(true);
    expect(tDone.map(parseData).find((d) => d?.usage)?.usage.prompt_tokens).toBe(7);

    for (const [reason, expected] of [
      ["max_output_tokens", "length"],
      ["content_filter", "content_filter"],
    ] as const) {
      const stInc = created();
      const inc = adaptResponsesEventToChatChunks(
        sse("response.incomplete", {
          type: "response.incomplete",
          response: { incomplete_details: { reason } },
        }),
        stInc,
      );
      expect(inc.map(parseData).some((d) => d?.choices?.[0]?.finish_reason === expected)).toBe(
        true,
      );
      expect(inc.some((m) => m.data === "[DONE]")).toBe(true);
    }
  });

  test("failure events throw ResponsesStreamFailedError without setting done", () => {
    for (const ev of [
      sse("response.failed", { type: "response.failed", response: { error: { message: "nope" } } }),
      sse("error", { error: { message: "e" } }),
      sse("", { type: "response.failed", error: { message: "x" } }),
      sse("response.failed", { error: "plain-fail" }),
    ]) {
      const st = initChatViaResponsesStreamState({ model: "m", includeUsage: false });
      expect(() => adaptResponsesEventToChatChunks(ev, st)).toThrow(ResponsesStreamFailedError);
      expect(st.failed).toBe(true);
      expect(st.done).toBe(false);
    }
  });

  test("function_call correlation: call_id, rotating item_ids, parallel tools, arguments field, idempotent replay, and errors", () => {
    // Rotating item_id + parallel tools after non-tool reasoning item
    const st = created();
    added(st, { type: "reasoning", id: "rsn" }, 0);
    const a = added(
      st,
      { type: "function_call", id: "enc_a0", call_id: "call_a", name: "ping" },
      1,
    );
    const b = added(
      st,
      { type: "function_call", id: "enc_b0", call_id: "call_b", name: "pong" },
      2,
    );
    expect(parseData(a[0]!).choices[0].delta.tool_calls[0]).toMatchObject({
      id: "call_a",
      index: 0,
    });
    expect(parseData(b[0]!).choices[0].delta.tool_calls[0]).toMatchObject({
      id: "call_b",
      index: 1,
    });
    // Idempotent replay of identical added event
    expect(
      added(st, { type: "function_call", id: "enc_a0", call_id: "call_a", name: "ping" }, 1),
    ).toEqual([]);
    expect(st.nextToolIndex).toBe(2);

    const aChunks = [
      ...argsDelta(st, { item_id: "enc_a1", output_index: 1, delta: '{"h"' }),
      ...argsDelta(st, { item_id: "enc_a2", output_index: 1, delta: ":1}" }),
      ...argsDelta(st, { item_id: "enc_a3", output_index: 1, delta: "" }),
    ];
    const bChunks = [
      ...argsDelta(st, { item_id: "enc_b1", output_index: 2, arguments: '{"p":2}' }),
    ];
    expect(collectArgs(aChunks, 0)).toBe('{"h":1}');
    expect(collectArgs(bChunks, 1)).toBe('{"p":2}');

    // Stable item_id without output_index + output_index-only without item.id
    const stStable = created();
    added(stStable, { type: "function_call", id: "fc_s", call_id: "call_s", name: "fn" });
    expect(collectArgs(argsDelta(stStable, { item_id: "fc_s", delta: '{"ok":true}' }), 0)).toBe(
      '{"ok":true}',
    );

    const stIdx = created();
    added(stIdx, { type: "function_call", call_id: "call_o", name: "ping" }, 4);
    expect(
      collectArgs(argsDelta(stIdx, { item_id: "enc_x", output_index: 4, delta: "{}" }), 0),
    ).toBe("{}");

    // Validation & conflict errors
    expect(() => added(created(), { type: "function_call", id: "fc", name: "f" })).toThrow(
      /call_id/,
    );
    expect(() => added(created(), { type: "function_call", id: "fc", call_id: "c1" })).toThrow(
      /missing name/,
    );
    expect(() => added(created(), { type: "function_call", call_id: "c1", name: "f" })).toThrow(
      /missing item\.id and output_index/,
    );
    for (const badIdx of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        added(created(), { type: "function_call", id: "", call_id: "c1", name: "f" }, badIdx),
      ).toThrow(/missing item\.id and output_index/);
    }
    expect(() => argsDelta(created(), { delta: "{}" })).toThrow(/missing item_id/);
    expect(() => argsDelta(created(), { item_id: "unknown", delta: "z" })).toThrow(
      /no matching prior function_call/,
    );
    const freshPair = () => {
      const s = created();
      added(s, { type: "function_call", id: "enc_a0", call_id: "call_a", name: "ping" }, 1);
      added(s, { type: "function_call", id: "enc_b0", call_id: "call_b", name: "pong" }, 2);
      return s;
    };
    expect(() =>
      argsDelta(freshPair(), { item_id: "enc_a0", output_index: 2, delta: "{" }),
    ).toThrow(/map to different tool indexes/);
    expect(() =>
      added(freshPair(), { type: "function_call", id: "enc_a0", call_id: "call_x", name: "x" }, 2),
    ).toThrow(/map to different tool indexes/);
    expect(() =>
      added(
        freshPair(),
        { type: "function_call", id: "fc_new", call_id: "call_wrong", name: "ping" },
        1,
      ),
    ).toThrow(/replay metadata does not match/);
    expect(() =>
      added(
        freshPair(),
        { type: "function_call", id: "enc_a0", call_id: "call_a", name: "wrong" },
        1,
      ),
    ).toThrow(/replay metadata does not match/);
  });

  test("boundary compat: untyped/sparse metadata, early refusal/delta, nested item_id & non-function items", () => {
    for (const body of ["", "[DONE]", "{", "{}"]) {
      const st = initChatViaResponsesStreamState({ model: "m", includeUsage: false });
      expect(
        adaptResponsesEventToChatChunks({ event: null, data: body, id: null, retry: null }, st),
      ).toEqual([]);
      expect(st.done).toBe(false);
    }
    for (const [ev, body, msg] of [
      ["error", "{", "Responses stream failed"],
      ["response.failed", { message: "fixture failure" }, "fixture failure"],
      ["message", { type: "response.failed", error: "fixture failure" }, "fixture failure"],
      ["message", { type: "error" }, "Responses stream failed"],
    ] as const) {
      const st = initChatViaResponsesStreamState({ model: "m", includeUsage: false });
      expect(() => adaptResponsesEventToChatChunks(sse(ev, body), st)).toThrow(msg);
      expect(
        adaptResponsesEventToChatChunks(sse("response.output_text.delta", { delta: "late" }), st),
      ).toEqual([]);
    }

    // Sparse response.created only fires once; metadata on first delta & early refusal emit role
    for (const body of [{}, { id: "direct-id", model: "direct-model", created_at: 10.9 }, "{"]) {
      const st = initChatViaResponsesStreamState({ model: "m", includeUsage: false });
      expect(
        parseData(adaptResponsesEventToChatChunks(sse("response.created", body), st)[0]!).choices[0]
          .delta.role,
      ).toBe("assistant");
      expect(adaptResponsesEventToChatChunks(sse("response.created", body), st)).toEqual([]);
    }
    const stNoCreated = initChatViaResponsesStreamState({ model: "m", includeUsage: false });
    const firstDelta = adaptResponsesEventToChatChunks(
      {
        event: null,
        data: JSON.stringify({
          type: "response.output_text.delta",
          response: { id: "r1", model: "resolved" },
          delta: "t",
        }),
        id: null,
        retry: null,
      },
      stNoCreated,
    ).map(parseData);
    expect(firstDelta[0]).toMatchObject({ id: "r1", model: "resolved" });
    expect(firstDelta[1].choices[0].delta.content).toBe("t");

    const stRef = initChatViaResponsesStreamState({ model: "m", includeUsage: false });
    expect(
      adaptResponsesEventToChatChunks(sse("response.refusal.delta", { delta: "r1" }), stRef),
    ).toHaveLength(2);
    expect(
      adaptResponsesEventToChatChunks(sse("response.refusal.delta", { delta: "r2" }), stRef),
    ).toHaveLength(1);

    for (const [name, body, reason] of [
      ["response.incomplete", {}, "length"],
      ["response.incomplete", "{", "length"],
      ["", { type: "response.completed", usage: { output_tokens: 2 } }, "stop"],
      ["response.done", { usage: { input_tokens: 2 } }, "stop"],
    ] as const) {
      const st = initChatViaResponsesStreamState({ model: "m", includeUsage: true });
      const chunks = adaptResponsesEventToChatChunks(sse(name, body), st);
      expect(chunks.filter((c) => c.data === "[DONE]")).toHaveLength(1);
      expect(chunks.map(parseData).some((d) => d?.choices?.[0]?.finish_reason === reason)).toBe(
        true,
      );
    }

    for (const item of [null, 3, {}, "{"]) {
      const st = initChatViaResponsesStreamState({ model: "m", includeUsage: false });
      expect(
        adaptResponsesEventToChatChunks(
          sse("response.output_item.added", item === "{" ? item : { item }),
          st,
        ),
      ).toEqual([]);
    }
    const stNested = initChatViaResponsesStreamState({ model: "m", includeUsage: false });
    added(stNested, { type: "function_call", id: "item-1", call_id: "call-1", name: "read" });
    const nested = argsDelta(stNested, { item: { id: "item-1" }, arguments: "{}" }).map(parseData);
    expect(nested[0].choices[0].delta.tool_calls).toEqual([
      { index: 0, function: { arguments: "{}" } },
    ]);
  });
});
