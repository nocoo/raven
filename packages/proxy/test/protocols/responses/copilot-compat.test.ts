import { describe, expect, test } from "bun:test";
import {
  extractNonStreamingMeta,
  extractResolvedModel,
  extractUsage,
  isTerminalResponseEvent,
  markPlaintextAgentArguments,
  normalizeCopilotItemIds,
  preparePlaintextAgentTasks,
  sanitizeCopilotResponsesSampling,
} from "../../../src/protocols/responses/copilot-compat";
import type { ResponsesPayload } from "../../../src/upstream/types";

const schema = (name = "spawn_agent", encrypted: unknown = true) => ({
  type: "function",
  name,
  parameters: {
    type: "object",
    properties: {
      message: { type: "string", description: "Complete task", encrypted },
      other: { type: "string", encrypted: true },
    },
    required: ["message"],
  },
});
const ns = (tools: unknown = [schema()]) => ({ type: "namespace", name: "collaboration", tools });
const names = preparePlaintextAgentTasks({
  input: [],
  tools: [ns([schema(), { type: "function", name: "list_agents" }])],
}).toolNames;
const call = (overrides: Record<string, unknown> = {}) => ({
  type: "function_call",
  name: "spawn_agent",
  namespace: "collaboration",
  call_id: "fixture-call",
  arguments: JSON.stringify({ message: "Keep the entire task unchanged." }),
  ...overrides,
});

describe("stream metadata & sampling sanitization", () => {
  test("isTerminalResponseEvent, extractResolvedModel, extractUsage & extractNonStreamingMeta", () => {
    for (const ev of [
      "response.completed",
      "response.done",
      "response.incomplete",
      "response.failed",
    ]) {
      expect(isTerminalResponseEvent(ev)).toBe(true);
    }
    for (const ev of ["response.created", "response.output_text.delta", "", null, undefined]) {
      expect(isTerminalResponseEvent(ev)).toBe(false);
    }

    expect(extractResolvedModel(JSON.stringify({ response: { model: "gpt-5" } }))).toBe("gpt-5");
    for (const bad of ['{"response":{}}', "{}", '{"response":{"model":42}}', "not-json"]) {
      expect(extractResolvedModel(bad)).toBeNull();
    }

    expect(
      extractUsage(
        JSON.stringify({
          response: {
            usage: {
              input_tokens: 42,
              output_tokens: 17,
              input_tokens_details: { cached_tokens: 30 },
            },
          },
        }),
      ),
    ).toEqual({ inputTokens: 42, outputTokens: 17, cachedInputTokens: 30 });
    expect(
      extractUsage(
        JSON.stringify({
          response: {
            usage: {
              input_tokens: "x",
              output_tokens: null,
              input_tokens_details: { cached_tokens: "x" },
            },
          },
        }),
      ),
    ).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
    });
    for (const bad of ['{"response":{}}', "{}", "{bad"]) expect(extractUsage(bad)).toBeNull();

    expect(
      extractNonStreamingMeta(
        {
          model: "gpt-5",
          usage: {
            input_tokens: 10,
            output_tokens: 20,
            input_tokens_details: { cached_tokens: 4 },
          },
        },
        "fb",
      ),
    ).toEqual({ resolvedModel: "gpt-5", inputTokens: 10, outputTokens: 20, cachedInputTokens: 4 });
    for (const bad of [{}, null, undefined, { model: 123, usage: { input_tokens: "x" } }]) {
      expect(extractNonStreamingMeta(bad, "fb")).toEqual({
        resolvedModel: "fb",
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
      });
    }
  });

  test("sanitizeCopilotResponsesSampling guards gpt-5 family temperature/top_p", () => {
    const req = (over: Record<string, unknown> = {}) =>
      ({ model: "gpt-5.4", input: "hi", ...over }) as ResponsesPayload;
    expect(sanitizeCopilotResponsesSampling(req({ temperature: 0.7 })).temperature).toBeUndefined();
    expect(
      sanitizeCopilotResponsesSampling(req({ temperature: null })).temperature,
    ).toBeUndefined();
    expect(sanitizeCopilotResponsesSampling(req({ top_p: 1 })).top_p).toBeUndefined();
    expect(sanitizeCopilotResponsesSampling(req({ top_p: null })).top_p).toBeUndefined();
    expect(
      sanitizeCopilotResponsesSampling(req({ model: "openai/gpt-5.6-sol", temperature: 0.2 }))
        .temperature,
    ).toBeUndefined();
    expect(
      sanitizeCopilotResponsesSampling(req({ model: "gpt-5-mini", temperature: 0.2 })).temperature,
    ).toBeUndefined();

    const tempOne = req({ temperature: 1 });
    expect(sanitizeCopilotResponsesSampling(tempOne)).toBe(tempOne);
    const mixed = req({ temperature: 1, top_p: 0.9 });
    const outMixed = sanitizeCopilotResponsesSampling(mixed);
    expect(outMixed.temperature).toBe(1);
    expect(outMixed.top_p).toBeUndefined();
    expect(mixed.top_p).toBe(0.9);

    const none = req({ temperature: 0.7, top_p: 0.9, reasoning: { effort: "none" } });
    expect(sanitizeCopilotResponsesSampling(none)).toBe(none);
    for (const badReasoning of ["none", null, []]) {
      expect(
        sanitizeCopilotResponsesSampling(req({ temperature: 0.7, reasoning: badReasoning }))
          .temperature,
      ).toBeUndefined();
    }

    for (const untouched of [
      req({ model: "grok-4.6", temperature: 0.7 }),
      req({ model: "gpt-4o", temperature: 0.7 }),
      req({ model: "gpt-50", temperature: 0.2 }),
      req({ model: "gpt-5chat", temperature: 0.2 }),
      { model: 1, temperature: 0.7 } as unknown as ResponsesPayload,
      null as unknown as ResponsesPayload,
      [] as unknown as ResponsesPayload,
    ]) {
      expect(sanitizeCopilotResponsesSampling(untouched)).toBe(untouched);
    }
  });
});

describe("normalizeCopilotItemIds", () => {
  test("anchors rotating item IDs across added/delta/done/terminal snapshots and ignores malformed frames", () => {
    for (const [type, deltaType] of [
      ["message", "response.output_text.delta"],
      ["reasoning", "response.reasoning_summary_text.delta"],
      ["function_call", "response.function_call_arguments.delta"],
    ] as const) {
      const ids = new Map<number, string>();
      const added = { output_index: 0, item: { type, id: "added-id" } };
      expect(normalizeCopilotItemIds(added, "response.output_item.added", ids)).toBe(added);
      const delta = { output_index: 0, item_id: "delta-1", delta: "t" };
      expect(normalizeCopilotItemIds(delta, deltaType, ids)).toEqual({
        ...delta,
        item_id: "added-id",
      });
      expect(delta.item_id).toBe("delta-1");
      const done = { output_index: 0, item: { type, id: "done-id" } };
      expect(normalizeCopilotItemIds(done, "response.output_item.done", ids)).toEqual({
        ...done,
        item: { type, id: "added-id" },
      });
    }

    // Interleaved + repeated added + terminal snapshots
    const ids = new Map<number, string>();
    normalizeCopilotItemIds(
      { output_index: 0, item: { id: "item-0" } },
      "response.output_item.added",
      ids,
    );
    normalizeCopilotItemIds(
      { output_index: 1, item: { id: "item-1" } },
      "response.output_item.added",
      ids,
    );
    expect(
      normalizeCopilotItemIds(
        { output_index: 0, item: { id: "dup" } },
        "response.output_item.added",
        ids,
      ),
    ).toEqual({
      output_index: 0,
      item: { id: "item-0" },
    });
    for (const ev of [
      "response.completed",
      "response.done",
      "response.incomplete",
      "response.failed",
    ]) {
      const response = {
        id: "r",
        output: [{ id: "a" }, { id: "b" }, { id: "unreg" }],
        usage: { input_tokens: 1 },
      };
      expect(normalizeCopilotItemIds({ response }, ev, ids)).toEqual({
        response: { ...response, output: [{ id: "item-0" }, { id: "item-1" }, { id: "unreg" }] },
      });
    }

    const stableIds = new Map([[0, "stable"]]);
    for (const [ev, value] of [
      ["response.output_item.added", null],
      ["response.output_text.delta", { output_index: -1, item_id: "x" }],
      ["response.output_item.added", { output_index: 1, item: { id: "" } }],
      ["response.output_item.done", { output_index: 3, item: { id: "unreg" } }],
      ["response.output_text.delta", { output_index: 0, item_id: "stable" }],
      ["custom", { output_index: 0, item_id: "x" }],
      [undefined, { output_index: 0, item_id: "x" }],
      ["response.completed", { response: { output: [{ id: "stable" }, null] } }],
    ] as const) {
      expect(normalizeCopilotItemIds(value, ev, stableIds)).toBe(value);
    }
  });
});

describe("plaintext agent tasks & argument marking", () => {
  test("preparePlaintextAgentTasks rewrites opted-in tools, additional_tools, history & tool_choice safely", () => {
    for (const name of ["spawn_agent", "send_message", "followup_task"]) {
      const input = [
        {
          type: "agent_message",
          content: [{ type: "encrypted_content", encrypted_content: "opaque" }],
        },
      ];
      const req = { model: "raw", input, tools: [ns([schema(name)])] };
      const res = preparePlaintextAgentTasks(req);
      expect(res.request.tools[0]).toMatchObject({
        name: "raven_agent_compat",
        tools: [schema(name, false)],
      });
      expect(res.request.input).toBe(input);
      expect(res.toolNames.get(name)).toEqual({
        name,
        flattened: true,
        encryptedParameters: ["other"],
      });
    }

    // additional_tools + historical namespace rewrite + unrelated preservation
    const oldMsg = { type: "message", tools: [ns()], content: "keep" };
    const hist = call({ arguments: '{"message":"opaque"}', encrypted_function_args: ["message"] });
    const unrelated = call({ name: "interrupt_agent" });
    const req2 = {
      tools: [ns(), { type: "function", name: "raven_agent_compatinterrupt_agent" }],
      input: [
        oldMsg,
        hist,
        call({ namespace: undefined, name: "collaborationspawn_agent" }),
        unrelated,
      ],
    };
    const res2 = preparePlaintextAgentTasks(req2);
    expect(res2.request.input[0]).toBe(oldMsg);
    expect(res2.request.input[1]).toEqual({ ...hist, namespace: "raven_agent_compat" });
    expect(res2.request.input[2]).toMatchObject({
      namespace: "raven_agent_compat",
      name: "spawn_agent",
    });
    expect(res2.request.input[3]).toBe(unrelated);

    // tool_choice & allowed_tools (flattened vs additional_tools)
    for (const flattened of [true, false]) {
      const decl = flattened
        ? { tools: [ns()], input: [] }
        : { input: [{ type: "additional_tools", tools: [ns()] }] };
      const target = flattened
        ? { type: "function", name: "raven_agent_compatspawn_agent" }
        : { type: "function", namespace: "raven_agent_compat", name: "spawn_agent" };
      for (const ref of [
        { type: "function", name: "collaborationspawn_agent" },
        { type: "function", namespace: "collaboration", name: "spawn_agent" },
      ]) {
        expect(
          preparePlaintextAgentTasks({ ...decl, tool_choice: ref }).request.tool_choice,
        ).toEqual(target);
        expect(
          preparePlaintextAgentTasks({
            ...decl,
            tool_choice: {
              type: "allowed_tools",
              mode: "required",
              tools: [ref, { type: "function", name: "u" }, null],
            },
          }).request.tool_choice,
        ).toMatchObject({ tools: [target, { type: "function", name: "u" }, null] });
      }
      expect(preparePlaintextAgentTasks({ ...decl, tool_choice: "auto" }).request.tool_choice).toBe(
        "auto",
      );
    }

    // Collisions, ambiguous, unrelated & invalid tools remain untouched by identity
    const collision = { ...ns(), name: "raven_agent_compat" };
    for (const badReq of [
      {
        input: "hi",
        tools: [
          null,
          "bad",
          {},
          { type: "namespace", name: "other", tools: [schema()] },
          ns(null),
          ns([schema("spawn_agent", false), schema("unrelated")]),
        ],
      },
      { input: [null, { type: "additional_tools", tools: "bad" }], tools: null },
      { tools: [ns(), collision], input: [] },
      { input: [{ type: "additional_tools", tools: [ns(), collision] }] },
      { tools: [ns(), { type: "function", name: "raven_agent_compatspawn_agent" }], input: [] },
      {
        tools: [
          ns(),
          {
            type: "namespace",
            name: "raven_agent_",
            tools: [{ type: "function", name: "compatspawn_agent" }],
          },
        ],
        input: [],
      },
      { tools: [ns(), ns()], input: [] },
      { tools: [ns([schema(), schema()])], input: [] },
    ]) {
      expect(preparePlaintextAgentTasks(badReq).request).toBe(badReq);
    }
  });

  test("markPlaintextAgentArguments handles JSON/SSE wrappers, opaque prefixes, aliases, streaming state & statuses", () => {
    expect(markPlaintextAgentArguments({ response: { output: [call()] } }, names)).toEqual({
      response: { output: [{ ...call(), encrypted_function_args: ["other"] }] },
    });
    expect(markPlaintextAgentArguments({ item: call() }, names)).toEqual({
      item: { ...call(), encrypted_function_args: ["other"] },
    });
    expect(
      markPlaintextAgentArguments(call({ encrypted_function_args: null }), names),
    ).toMatchObject({
      encrypted_function_args: ["other"],
    });
    expect(markPlaintextAgentArguments(call(), new Map())).toEqual(call());

    for (const prefix of ["gAAAA", "UlQC"]) {
      expect(
        markPlaintextAgentArguments(
          call({ arguments: JSON.stringify({ message: `${prefix}${"x".repeat(100)}` }) }),
          names,
        ),
      ).toMatchObject({ encrypted_function_args: ["other", "message"] });
    }
    for (const badArgs of [undefined, 5, "", "{", "null", "[]"]) {
      const inp = call({ arguments: badArgs });
      expect(markPlaintextAgentArguments(inp, names)).toBe(inp);
    }
    for (const explicit of [[], ["message"], "unknown"]) {
      const inp = call({ encrypted_function_args: explicit });
      expect(markPlaintextAgentArguments(inp, names)).toBe(inp);
    }
    for (const unrelated of [
      null,
      "d",
      5,
      {},
      [],
      call({ namespace: "other" }),
      call({ name: "raven_agent_compatinterrupt_agent", namespace: undefined }),
    ]) {
      expect(markPlaintextAgentArguments(unrelated, names)).toBe(unrelated);
    }

    // Restores aliased & flattened tool names
    for (const name of ["spawn_agent", "list_agents"]) {
      expect(
        markPlaintextAgentArguments(call({ name, namespace: "raven_agent_compat" }), names),
      ).toMatchObject({
        name,
        namespace: "collaboration",
      });
      expect(
        markPlaintextAgentArguments(
          call({ name: `raven_agent_compat${name}`, namespace: undefined }),
          names,
        ),
      ).toMatchObject({ name, namespace: "collaboration" });
    }

    // Streaming: waits for done, remembers added-only explicit encoding, skips in_progress/incomplete/failed
    const st = new Map<string, unknown>();
    const added = {
      output_index: 1,
      item: call({ arguments: "", encrypted_function_args: ["message"] }),
    };
    expect(markPlaintextAgentArguments(added, names, st, "response.output_item.added")).toBe(added);
    expect(
      markPlaintextAgentArguments(
        { output_index: 1, item: call({ call_id: undefined }) },
        names,
        st,
        "response.output_item.done",
      ),
    ).toMatchObject({
      item: { encrypted_function_args: ["message"] },
    });
    expect(
      markPlaintextAgentArguments(
        { output: [call({ call_id: "other" }), call()] },
        names,
        st,
        "response.completed",
      ),
    ).toMatchObject({
      output: [{ encrypted_function_args: ["other"] }, { encrypted_function_args: ["message"] }],
    });

    for (const status of ["in_progress", "incomplete", "failed"]) {
      const item = call({ status });
      expect(markPlaintextAgentArguments(item, names)).toBe(item);
    }
  });
});
