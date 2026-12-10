import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { state } from "../../../src/lib/state";
import { handleGeneration } from "../../../src/routes/generation";
import type { LogEvent } from "../../../src/util/logger";
import { logEmitter } from "../../../src/util/logger";
import { installTestRouting, jsonResponse, routingHarness } from "../../helpers/routing";

const handleResponses = (c: Parameters<typeof handleGeneration>[0]) =>
  handleGeneration(c, "responses");

let harness: ReturnType<typeof routingHarness>;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let saved: typeof state;

const makeApp = () => {
  const app = new Hono();
  installTestRouting(app, harness.db);
  app.post("/v1/responses", handleResponses);
  return app;
};
const req = (body: unknown) =>
  new Request("http://localhost/v1/responses", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const streamRes = (chunks: string[]) =>
  new Response(
    new ReadableStream({
      start(c) {
        const enc = new TextEncoder();
        for (const chunk of chunks) c.enqueue(enc.encode(chunk));
        c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
const respBody = (overrides: Record<string, unknown> = {}) => ({
  id: "resp_123",
  object: "response",
  created_at: 1700000000,
  status: "completed",
  model: "gpt-4o-2024-08-06",
  output: [
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello!" }] },
  ],
  usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
  ...overrides,
});

beforeEach(() => {
  harness = routingHarness();
  saved = { ...state };
  Object.assign(state, {
    copilotToken: "test-token",
    vsCodeVersion: "1.90.0",
    accountType: "individual",
    rateLimitSeconds: null,
  });
  fetchSpy = vi.spyOn(globalThis, "fetch");
});

afterEach(() => {
  Object.assign(state, saved);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  harness.close();
});

describe("handleResponses", () => {
  test.each([false, true])(
    "agent task compat env=%s toggles plaintext namespace without altering task content",
    async (enabled) => {
      vi.stubEnv("RAVEN_COPILOT_PLAINTEXT_AGENT_TASKS", String(enabled));
      const declaration = {
        type: "namespace",
        name: "collaboration",
        tools: [
          {
            type: "function",
            name: "spawn_agent",
            parameters: {
              type: "object",
              properties: {
                message: { type: "string", encrypted: true },
                other: { type: "string", encrypted: true },
              },
            },
          },
        ],
      };
      const task = {
        type: "agent_message",
        content: [{ type: "encrypted_content", encrypted_content: "opaque-fixture" }],
      };
      let forwarded: Record<string, any> | undefined;
      fetchSpy.mockImplementation(async (_u: unknown, init?: RequestInit) => {
        forwarded = JSON.parse(String(init?.body));
        return jsonResponse(
          respBody({
            output: [
              {
                type: "function_call",
                name: "spawn_agent",
                namespace: enabled ? "raven_agent_compat" : "collaboration",
                call_id: "fixture-call",
                arguments: '{"message":"Whole task"}',
              },
            ],
          }),
        );
      });
      const res = await makeApp().request(
        req({
          model: "gpt-4o",
          input: [{ type: "additional_tools", tools: [declaration] }, task],
          tool_choice: { type: "function", namespace: "collaboration", name: "spawn_agent" },
        }),
      );
      expect(res.status).toBe(200);
      const result = await res.json();
      expect(forwarded?.input[0].tools[0].tools[0].parameters.properties.message.encrypted).toBe(
        !enabled,
      );
      expect(forwarded?.input[1]).toEqual(task);
      expect(forwarded?.tool_choice.namespace).toBe(
        enabled ? "raven_agent_compat" : "collaboration",
      );
      expect(result.output[0].encrypted_function_args).toEqual(enabled ? ["other"] : undefined);
    },
  );

  test("non-streaming passthrough, request_start/end logs, and error/rate-limit handling", async () => {
    const events: LogEvent[] = [];
    const listener = (e: LogEvent) => events.push(e);
    logEmitter.on("log", listener);
    try {
      fetchSpy.mockResolvedValueOnce(
        jsonResponse(
          respBody({
            custom_field: "preserved",
            usage: { input_tokens: 50, output_tokens: 25, total_tokens: 75 },
          }),
        ),
      );
      const ok = await makeApp().request(req({ model: "gpt-4o", input: "hello" }));
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ id: "resp_123", custom_field: "preserved" });
      expect(events.find((e) => e.type === "request_start")?.data).toMatchObject({
        path: "/v1/responses",
        format: "responses",
        model: "gpt-4o",
      });
      expect(events.find((e) => e.type === "request_end")?.data).toMatchObject({
        inputTokens: 50,
        outputTokens: 25,
        status: "success",
      });

      // Invalid JSON -> 400
      expect((await makeApp().request(req("{ invalid"))).status).toBe(400);

      // Upstream 404 & 429
      events.length = 0;
      fetchSpy.mockResolvedValueOnce(jsonResponse({ error: { message: "model not found" } }, 404));
      expect((await makeApp().request(req({ model: "missing", input: "hi" }))).status).toBe(404);
      expect(events.find((e) => e.type === "request_end")).toMatchObject({
        level: "error",
        data: { statusCode: 404 },
      });

      fetchSpy.mockResolvedValueOnce(
        jsonResponse({ error: { message: "rate limit exceeded" } }, 429),
      );
      const rl = await makeApp().request(req({ model: "gpt-4o", input: "hi" }));
      expect(rl.status).toBe(429);
      expect((await rl.json()).error.message).toContain("rate limit exceeded");

      // Local rate limiting (429, no double-encoding, no upstream call)
      fetchSpy.mockClear();
      state.rateLimitSeconds = 60;
      state.rateLimitWait = false;
      state.lastRequestTimestamp = Date.now();
      const localRl = await makeApp().request(req({ model: "gpt-4o", input: "hi" }));
      expect(localRl.status).toBe(429);
      const rlMsg = (await localRl.json()).error.message as string;
      expect(rlMsg).toContain("Rate limit exceeded");
      expect(rlMsg).not.toContain('{"message"');
      expect(fetchSpy).not.toHaveBeenCalled();

      // Custom provider with conversion off -> 400 protocol_mismatch
      state.rateLimitSeconds = null;
      harness.bind(harness.upstream().id, "chosen", { allow_conversion: false });
      const reject = await makeApp().request(req({ model: "gpt-5.2", input: "hi" }));
      expect(reject.status).toBe(400);
      expect((await reject.json()).error.type).toBe("protocol_mismatch");
    } finally {
      logEmitter.off("log", listener);
    }
  });

  test("streaming SSE passthrough (id/retry, function_call, completed/incomplete usage, empty, mid-stream error)", async () => {
    const events: LogEvent[] = [];
    const listener = (e: LogEvent) => events.push(e);
    logEmitter.on("log", listener);
    try {
      // Completed + id/retry + function_call
      fetchSpy.mockResolvedValueOnce(
        streamRes([
          'id: evt_1\nevent: response.created\ndata: {"id":"resp_1"}\n\n',
          'event: response.function_call_arguments.delta\ndata: {"delta":"{\\"cmd\\":\\"ls\\"}"}\n\n',
          `id: evt_2\nretry: 1500\nevent: response.completed\ndata: ${JSON.stringify({ response: { id: "resp_1", status: "completed", usage: { input_tokens: 100, output_tokens: 50 } } })}\n\n`,
        ]),
      );
      const s1 = await makeApp().request(req({ model: "gpt-4o", input: "ls", stream: true }));
      expect(s1.headers.get("content-type")).toContain("text/event-stream");
      const t1 = await s1.text();
      expect(t1).toContain("id: evt_1");
      expect(t1).toContain("retry: 1500");
      expect(t1).toContain("response.function_call_arguments.delta");
      await new Promise((r) => setTimeout(r, 20));
      expect(events.find((e) => e.type === "request_end")?.data).toMatchObject({
        inputTokens: 100,
        outputTokens: 50,
        stream: true,
      });

      // Incomplete usage + empty stream
      events.length = 0;
      fetchSpy.mockResolvedValueOnce(
        streamRes([
          `event: response.incomplete\ndata: ${JSON.stringify({ response: { id: "resp_1", status: "incomplete", usage: { input_tokens: 200, output_tokens: 4096 } } })}\n\n`,
        ]),
      );
      await (await makeApp().request(req({ model: "gpt-4o", input: "hi", stream: true }))).text();
      await new Promise((r) => setTimeout(r, 20));
      expect(events.find((e) => e.type === "request_end")?.data).toMatchObject({
        inputTokens: 200,
        outputTokens: 4096,
      });

      fetchSpy.mockResolvedValueOnce(streamRes([]));
      const empty = await makeApp().request(req({ model: "gpt-4o", input: "hi", stream: true }));
      expect(await empty.text()).toBe("");

      // Mid-stream error
      let ctrl: ReadableStreamDefaultController<Uint8Array>;
      const errStream = new ReadableStream<Uint8Array>({
        start(c) {
          ctrl = c;
          c.enqueue(new TextEncoder().encode('event: response.created\ndata: {"id":"r1"}\n\n'));
        },
        pull() {
          ctrl.error(new Error("connection reset"));
        },
      });
      fetchSpy.mockResolvedValueOnce(
        new Response(errStream, { status: 200, headers: { "content-type": "text/event-stream" } }),
      );
      const errText = await (
        await makeApp().request(req({ model: "gpt-4o", input: "hi", stream: true }))
      ).text();
      expect(errText).toContain("event: error");
      expect(errText).toContain("stream_error");
    } finally {
      logEmitter.off("log", listener);
    }
  });
});
