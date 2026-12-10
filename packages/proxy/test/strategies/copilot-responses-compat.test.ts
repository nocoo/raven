import { Hono } from "hono";
import { describe, expect, test, vi } from "vitest";
import type { RequestContext } from "../../src/core/context";
import { execute } from "../../src/core/runner";
import { makePassthroughStrategy } from "../../src/strategies/passthrough";
import type { ResponsesPayload, UpstreamResult } from "../../src/upstream/types";
import { events, type ServerSentEvent } from "../../src/util/sse";

const makeCtx = (overrides: Partial<RequestContext> = {}): RequestContext => ({
  requestId: "01TESTRESPONSESCOMPAT0000",
  startTime: performance.now(),
  format: "responses",
  path: "/v1/responses",
  stream: false,
  accountName: "acct",
  keyId: "key-acct",
  userAgent: null,
  anthropicBeta: null,
  sessionId: "sess",
  clientName: "Codex",
  clientVersion: null,
  ...overrides,
});

const noopSend = async () => ({});
const makeStrategy = (
  opts: {
    send?: (p: unknown, signal?: AbortSignal) => Promise<UpstreamResult<unknown>>;
    plaintextAgentTasks?: boolean;
  } = {},
) =>
  makePassthroughStrategy({
    name: "copilot-responses",
    protocol: "responses",
    copilot: true,
    send: (p, signal) => (opts.send ?? noopSend)(p, signal),
    ...(opts.plaintextAgentTasks ? { plaintextAgentTasks: true } : {}),
  });

const asTools = (prepared: unknown) =>
  ((prepared as Record<string, unknown>).tools ?? []) as Array<Record<string, unknown>>;

const frame = (value: Record<string, unknown>, id: string | null = "sse-id"): ServerSentEvent => ({
  event: String(value.type),
  data: JSON.stringify(value),
  id,
  retry: 1500,
});

describe("Copilot Responses plaintext collaboration task compat", () => {
  const declaration = (extraProps: Record<string, unknown> = {}) => ({
    type: "namespace",
    name: "collaboration",
    tools: [
      {
        type: "function",
        name: "spawn_agent",
        parameters: {
          type: "object",
          properties: { message: { type: "string", encrypted: true }, ...extraProps },
        },
      },
    ],
  });
  const responseItem = {
    type: "function_call",
    id: "fc-fixture",
    name: "collaborationspawn_agent",
    call_id: "call-fixture",
    arguments: '{"message":"Complete task text"}',
  };

  test("defaults off; when enabled, rewrites encrypted schema, marks JSON, and resolves tool_choice without mutating input", () => {
    const off = makeStrategy();
    const prepOff = off.prepare(
      { model: "gpt-6-astra", input: "hi", tools: [declaration()] },
      makeCtx(),
    );
    expect(asTools(prepOff)[0]).toMatchObject({
      parameters: { properties: { message: { encrypted: true } } },
    });
    expect(
      (off.adaptJson({ output: [responseItem] }, prepOff, makeCtx()) as { output: unknown[] })
        .output[0],
    ).not.toHaveProperty("encrypted_function_args");

    const on = makeStrategy({ plaintextAgentTasks: true });
    const prepOn = on.prepare(
      { model: "gpt-6-astra", input: "hi", tools: [declaration()] },
      makeCtx(),
    );
    expect(asTools(prepOn)[0]).toMatchObject({
      parameters: { properties: { message: { encrypted: false } } },
    });
    expect(
      on.adaptJson(
        { output: [{ ...responseItem, name: "raven_agent_compatspawn_agent" }] },
        prepOn,
        makeCtx(),
      ),
    ).toMatchObject({
      output: [
        {
          namespace: "collaboration",
          name: "spawn_agent",
          encrypted_function_args: [],
          call_id: "call-fixture",
        },
      ],
    });
    expect(on.prepare({ model: "raw-model", input: "no tools" }, makeCtx())).toEqual({
      model: "raw-model",
      input: "no tools",
    });

    for (const choice of [
      { type: "function", name: "collaborationspawn_agent" },
      { type: "function", namespace: "collaboration", name: "spawn_agent" },
    ]) {
      const req = { model: "raw", input: [], tools: [declaration()], tool_choice: choice };
      const before = structuredClone(req);
      const p1 = on.prepare(req, makeCtx()) as ResponsesPayload;
      expect(p1.tool_choice).toEqual({ type: "function", name: asTools(p1)[0]?.name });
      const p2 = on.prepare(
        { ...req, tool_choice: { type: "allowed_tools", mode: "required", tools: [choice] } },
        makeCtx(),
      ) as ResponsesPayload;
      expect(p2.tool_choice).toMatchObject({
        tools: [{ type: "function", name: asTools(p2)[0]?.name }],
      });
      expect(req).toEqual(before);
    }
  });

  test.each([false, true])(
    "keeps explicitly namespaced unrelated calls out of aliases (enabled=%s)",
    async (enabled) => {
      const s = makeStrategy({ plaintextAgentTasks: enabled });
      const flatName = `${enabled ? "raven_agent_compat" : "collaboration"}spawn_agent`;
      const prepared = s.prepare(
        {
          model: "raw",
          tools: [declaration()],
          input: [
            {
              type: "additional_tools",
              tools: [
                {
                  type: "namespace",
                  name: "unrelated",
                  tools: [{ type: "function", name: flatName, parameters: {} }],
                },
              ],
            },
          ],
        },
        makeCtx(),
      );
      const unrelated = { ...responseItem, name: flatName, namespace: "unrelated" };
      expect(s.adaptJson({ output: [unrelated] }, prepared, makeCtx())).toEqual({
        output: [unrelated],
      });

      const st = s.initStreamState(prepared, makeCtx());
      for (const payload of [
        {
          type: "response.output_item.added",
          output_index: 0,
          item: { ...unrelated, arguments: "" },
        },
        { type: "response.output_item.done", output_index: 0, item: unrelated },
        { type: "response.completed", response: { output: [unrelated] } },
      ]) {
        const out = s.adaptChunk(
          { event: payload.type, data: JSON.stringify(payload), id: null, retry: null },
          st,
          makeCtx(),
        );
        expect(JSON.parse(await out[0]!.data)).toEqual(payload);
      }

      expect(
        s.adaptJson(
          {
            output: [
              {
                ...responseItem,
                name: flatName,
                namespace: enabled ? "raven_agent_compat" : "collaboration",
              },
            ],
          },
          prepared,
          makeCtx(),
        ),
      ).toMatchObject({ output: [{ namespace: "collaboration", name: "spawn_agent" }] });
    },
  );

  test.each(["response.completed", "response.done", "response.incomplete", "response.failed"])(
    "keeps completed call encoding & streamOutcome in %s",
    async (event) => {
      const s = makeStrategy({ plaintextAgentTasks: true });
      const prepared = s.prepare({ model: "raw", input: [], tools: [declaration()] }, makeCtx());
      const st = s.initStreamState(prepared, makeCtx());
      const item = { ...responseItem, name: "raven_agent_compatspawn_agent", status: "completed" };
      const done = s.adaptChunk(
        {
          event: "response.output_item.done",
          data: JSON.stringify({ output_index: 0, item }),
          id: null,
          retry: null,
        },
        st,
        makeCtx(),
      );
      expect(JSON.parse(await done[0]!.data).item.encrypted_function_args).toEqual([]);
      const payload = { type: event, response: { output: [item] } };
      const out = s.adaptChunk(
        { event, data: JSON.stringify(payload), id: null, retry: null },
        st,
        makeCtx(),
      );
      expect(JSON.parse(await out[0]!.data)).toEqual({
        ...payload,
        response: {
          output: [
            {
              ...item,
              name: "spawn_agent",
              namespace: "collaboration",
              encrypted_function_args: [],
            },
          ],
        },
      });
      expect(s.streamOutcome?.(st)).toBe(event === "response.failed" ? "error" : "success");
    },
  );

  test.each([true, false])(
    "streams additional_tools, preserves explicit/opaque encoding (explicit=%s), and leaves text/errors untouched",
    async (explicit) => {
      const s = makeStrategy({ plaintextAgentTasks: true });
      const prepared = s.prepare(
        {
          model: "gpt-6-astra",
          input: [
            { type: "additional_tools", tools: [declaration({ other: { encrypted: true } })] },
          ],
        },
        makeCtx(),
      );
      const st = s.initStreamState(prepared, makeCtx());
      const item = {
        ...responseItem,
        namespace: "raven_agent_compat",
        name: "spawn_agent",
        arguments: JSON.stringify({ message: `UlQC${"x".repeat(100)}` }),
      };
      for (const payload of [
        {
          type: "response.output_item.added",
          output_index: 0,
          item: {
            ...item,
            arguments: "",
            ...(explicit ? { encrypted_function_args: ["other"] } : {}),
          },
        },
        { type: "response.function_call_arguments.delta", output_index: 0, delta: item.arguments },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { output: [item] } },
      ]) {
        const res = s.adaptChunk(frame(payload), st, makeCtx());
        const parsed = JSON.parse(await res[0]!.data);
        expect(res[0]!.id).toBe("sse-id");
        if (payload.type.endsWith("delta")) expect(parsed).toEqual(payload);
        else {
          const outItem =
            payload.type === "response.completed" ? parsed.response.output[0] : parsed.item;
          expect(outItem).toMatchObject({
            namespace: "collaboration",
            name: "spawn_agent",
            call_id: "call-fixture",
          });
          if (payload.type.endsWith("added") && !explicit)
            expect(outItem).not.toHaveProperty("encrypted_function_args");
          else
            expect(outItem.encrypted_function_args).toEqual(
              explicit ? ["other"] : ["other", "message"],
            );
        }
      }
      const text = '{"type":"response.output_text.delta","delta":"unchanged"}';
      expect(
        s.adaptChunk(
          { event: "response.output_text.delta", data: text, id: null, retry: null },
          st,
          makeCtx(),
        )[0]!.data,
      ).toBe(text);
      expect(
        s.adaptChunk(
          { event: "response.failed", data: '{"type":"response.failed"}', id: null, retry: null },
          st,
          makeCtx(),
        )[0]!.data,
      ).toBe('{"type":"response.failed"}');
    },
  );
});

describe("Copilot Responses tool filtering & namespace flattening", () => {
  const nsTool = (name = "mcp__teams__", fn = "ListChats") => ({
    type: "namespace",
    name,
    tools: [
      {
        type: "function",
        name: fn,
        description: "d",
        parameters: { type: "object", properties: {} },
      },
    ],
  });

  test("strips unsupported types, deletes empty tools, preserves function/web_search_preview, and leaves input unmutated", () => {
    const s = makeStrategy();
    const fn = {
      type: "function",
      name: "shell",
      description: "run",
      parameters: { type: "object" },
    };
    const tools = [
      { type: "image_generation" },
      { type: "code_interpreter" },
      { type: "file_search" },
      { type: "mcp" },
      { type: "computer_use_preview" },
      { type: "local_shell" },
      fn,
      { type: "web_search_preview" },
      nsTool(),
    ];
    const req = {
      model: "gpt-5.5",
      input: "hi",
      temperature: 0.7,
      top_p: 0.9,
      tools,
    } as unknown as ResponsesPayload;
    const out = s.prepare(req, makeCtx()) as ResponsesPayload;
    expect(out.temperature).toBeUndefined();
    expect(out.top_p).toBeUndefined();
    expect(asTools(out).map((t) => [t.type, t.name])).toEqual([
      ["function", "shell"],
      ["web_search_preview", undefined],
      ["function", "mcp__teams__ListChats"],
    ]);
    expect(asTools(out)[0]).toEqual(fn);
    expect(tools[8]).toMatchObject({ type: "namespace", name: "mcp__teams__" });

    const allUnsupported = s.prepare(
      {
        model: "gpt-5.5",
        input: "hi",
        tools: [{ type: "image_generation" }, { type: "code_interpreter" }],
      } as unknown as ResponsesPayload,
      makeCtx(),
    );
    expect("tools" in (allUnsupported as Record<string, unknown>)).toBe(false);
    expect(
      (
        s.prepare({ model: "gpt-5.5", input: "hi" } as ResponsesPayload, makeCtx()) as Record<
          string,
          unknown
        >
      ).tools,
    ).toBeUndefined();
  });

  test("flattens namespaced function_call history (direct, without tools, nested wrapper, deep) and restores JSON & SSE responses", () => {
    const s = makeStrategy();
    const call = {
      type: "function_call",
      namespace: "mcp__teams__",
      name: "ListChats",
      arguments: "{}",
      call_id: "c1",
    };
    let deep: Record<string, unknown> = { ...call, call_id: "deep" };
    for (let i = 0; i < 50; i++) deep = { nested: deep };

    const prepared = s.prepare(
      {
        model: "gpt-5.5",
        input: [{ role: "user", content: "hi" }, call, { wrapper: call }, deep],
        tools: [nsTool()],
      } as unknown as ResponsesPayload,
      makeCtx(),
    ) as ResponsesPayload;
    const outIn = prepared.input as Array<Record<string, unknown>>;
    expect(outIn[1]).toMatchObject({ name: "mcp__teams__ListChats" });
    expect(outIn[1]).not.toHaveProperty("namespace");
    expect((outIn[2] as { wrapper: Record<string, unknown> }).wrapper).toMatchObject({
      name: "mcp__teams__ListChats",
    });
    expect(call.namespace).toBe("mcp__teams__");

    // Flattens even without current tool declarations
    const noTools = s.prepare(
      { model: "gpt-5.5", input: [call] } as unknown as ResponsesPayload,
      makeCtx(),
    ) as ResponsesPayload;
    expect((noTools.input as Array<Record<string, unknown>>)[0]).toMatchObject({
      name: "mcp__teams__ListChats",
    });

    // Restores in JSON without mutating upstream response
    const resp = {
      output: [
        { type: "function_call", name: "mcp__teams__ListChats", arguments: "{}", call_id: "c1" },
      ],
    };
    expect((s.adaptJson(resp, prepared, makeCtx()) as typeof resp).output[0]).toMatchObject({
      namespace: "mcp__teams__",
      name: "ListChats",
    });
    expect(resp.output[0]!.name).toBe("mcp__teams__ListChats");

    // Restores in stream chunks and tolerates invalid JSON
    const st = s.initStreamState(prepared, makeCtx());
    const ok = s.adaptChunk(
      {
        event: "response.output_item.done",
        data: JSON.stringify({ item: resp.output[0] }),
        id: null,
        retry: null,
      },
      st,
      makeCtx(),
    );
    expect(JSON.parse(String(ok[0]!.data)).item).toMatchObject({
      namespace: "mcp__teams__",
      name: "ListChats",
    });
    const bad = s.adaptChunk(
      { event: "response.text.delta", data: "not valid json{{{", id: null, retry: null },
      st,
      makeCtx(),
    );
    expect(String(bad[0]!.data)).toBe("not valid json{{{");
  });
});

describe("Copilot Responses stream item-ID reconciliation", () => {
  test.each(["commentary", "final_answer"])(
    "reconciles %s text as one message through Runner",
    async (phase) => {
      const message = {
        type: "message",
        role: "assistant",
        phase,
        content: [{ type: "output_text", text: "Hello world" }],
      };
      const input = [
        frame({
          type: "response.output_item.added",
          output_index: 0,
          item: { ...message, id: "added", content: [] },
        }),
        frame({
          type: "response.output_text.delta",
          output_index: 0,
          item_id: "delta-1",
          delta: "Hello ",
        }),
        frame({
          type: "response.output_text.delta",
          output_index: 0,
          item_id: "delta-2",
          delta: "world",
        }),
        frame({
          type: "response.output_item.done",
          output_index: 0,
          item: { ...message, id: "done" },
        }),
        frame({
          type: "response.completed",
          response: {
            id: "r1",
            output: [{ ...message, id: "completed" }],
            usage: { input_tokens: 3, output_tokens: 2 },
          },
        }),
      ];
      const send = vi.fn(async () =>
        (async function* () {
          yield* input;
        })(),
      );
      const app = new Hono().post("/v1/responses", (c) =>
        execute(c, makeCtx({ stream: true }), makeStrategy({ send }), {
          model: "fixture",
          input: [],
          stream: true,
        }),
      );
      const response = await app.request("http://fixture.invalid/v1/responses", { method: "POST" });
      const output = await Array.fromAsync(events(response));
      expect(output).toHaveLength(input.length);

      const messages = new Map<string, string>();
      for (const [i, ev] of output.entries()) {
        expect(ev).toMatchObject({ event: input[i]!.event, id: "sse-id", retry: 1500 });
        const v = JSON.parse(ev.data);
        if (v.type === "response.output_item.added") messages.set(v.item.id, "");
        if (v.type === "response.output_text.delta")
          messages.set(v.item_id, messages.get(v.item_id)! + v.delta);
        if (v.type === "response.output_item.done") messages.set(v.item.id, v.item.content[0].text);
        if (v.type === "response.completed")
          expect(v.response.output[0]).toEqual({ ...message, id: "added" });
      }
      expect([...messages.entries()]).toEqual([["added", "Hello world"]]);
      expect(JSON.parse(input[3]!.data).item.id).toBe("done");
    },
  );

  test("isolates simultaneous streams, composes with namespace restoration, and passes unregistered IDs", () => {
    const s = makeStrategy();
    const ctx = makeCtx({ stream: true });
    const req = s.prepare(
      {
        model: "f",
        input: [],
        tools: [{ type: "namespace", name: "mcp__", tools: [{ type: "function", name: "read" }] }],
      } as unknown as ResponsesPayload,
      ctx,
    );
    const [a, b, sparse] = [
      s.initStreamState(req, ctx),
      s.initStreamState(req, ctx),
      s.initStreamState(req, ctx),
    ];
    const adapt = (value: Record<string, unknown>, st = a, header = true) => {
      const ev = frame(value);
      if (!header) ev.event = null;
      return JSON.parse(String(s.adaptChunk(ev, st, ctx)[0]!.data));
    };
    const item = { type: "function_call", name: "mcp__read", call_id: "call-1", arguments: "{}" };
    adapt(
      { type: "response.output_item.added", output_index: 0, item: { ...item, id: "a" } },
      a,
      false,
    );
    adapt({ type: "response.output_item.added", output_index: 0, item: { ...item, id: "b" } }, b);
    for (const [st, id] of [
      [a, "a"],
      [b, "b"],
    ] as const) {
      expect(
        adapt(
          { type: "response.output_item.done", output_index: 0, item: { ...item, id: "x" } },
          st,
        ).item,
      ).toEqual({
        ...item,
        id,
        name: "read",
        namespace: "mcp__",
      });
    }
    expect(
      adapt(
        { type: "response.output_text.delta", output_index: 0, item_id: "unreg", delta: "x" },
        sparse,
      ).item_id,
    ).toBe("unreg");
  });
});
