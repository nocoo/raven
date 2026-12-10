import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { createApp } from "../../packages/proxy/src/app";
import { restoreCopilotCatalog } from "../../packages/proxy/src/composition/catalog";
import { COPILOT_RULE_ID, COPILOT_UPSTREAM_ID } from "../../packages/proxy/src/core/routing-types";
import { replaceCatalog } from "../../packages/proxy/src/db/catalog";
import { createApiKey } from "../../packages/proxy/src/db/keys";
import { startRequestSink } from "../../packages/proxy/src/db/request-sink";
import { initDatabase } from "../../packages/proxy/src/db/requests";
import { initRouting } from "../../packages/proxy/src/db/routing-migration";
import { updateRoutingRule } from "../../packages/proxy/src/db/routing-rules";
import { initSettings } from "../../packages/proxy/src/db/settings";
import { state } from "../../packages/proxy/src/lib/state";
import { disableTerminalSink } from "../../packages/proxy/src/util/logger";
import { runTypedModelCases, type TypedModelResult, typedModelCases } from "../typed-model-cases";
import { type LiveCase, liveCases } from "./live-proxy-cases";
import { type LiveResult, livePreflight, runLiveCases } from "./live-proxy-runner";

const ONE_PIXEL_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function extractMarker(body: unknown): string {
  const match = JSON.stringify(body).match(/RAVEN_[A-Z0-9_]+/);
  return match ? match[0] : "RAVEN_FALLBACK";
}

function wantsToolCall(body: Record<string, unknown>): boolean {
  return (
    JSON.stringify(body).includes("Call echo exactly once") &&
    Array.isArray(body.tools) &&
    body.tools.length > 0
  );
}

function createFixtureUpstream() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (p === "/embeddings") {
        const body = (await req.json()) as { model: string };
        return Response.json({
          object: "list",
          model: body.model,
          data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2, 0.3] }],
          usage: { prompt_tokens: 5, total_tokens: 5 },
        });
      }
      if (p === "/v1/systemone") {
        const body = (await req.json()) as { model: string };
        return Response.json({
          model: body.model,
          answers: { next_step: { type: "choice", choice: "test", confidence: 0.99 } },
          usage: { input_tokens: 20, output_tokens: 2 },
        });
      }
      if (p === "/v1/decisions") {
        const body = (await req.json()) as { model: string };
        return Response.json({
          model: body.model,
          answers: [{ name: "next_step", type: "choice", choice: "test" }],
          usage: { input_tokens: 20, output_tokens: 2 },
        });
      }
      if (p === "/v1/images/generations") {
        return Response.json({
          created: 1700000000,
          data: [{ b64_json: ONE_PIXEL_PNG_B64 }],
          usage: { input_tokens: 10, output_tokens: 100 },
        });
      }
      if (p === "/v1/images/edits") {
        const form = await req.formData();
        assert.ok(form.get("prompt"), "missing multipart prompt");
        assert.ok(form.get("image"), "missing multipart image");
        return Response.json({ created: 1700000000, data: [{ b64_json: ONE_PIXEL_PNG_B64 }] });
      }

      const body = (await req.json()) as Record<string, unknown>;
      const model = String(body.model ?? "unknown");
      const marker = extractMarker(body);
      const isTool = wantsToolCall(body);
      const stream = body.stream === true;
      const argsJson = JSON.stringify({ text: marker });

      if (p === "/chat/completions") {
        if (!stream) {
          return Response.json({
            id: "chatcmpl_eval",
            object: "chat.completion",
            created: 1700000000,
            model,
            choices: [
              {
                index: 0,
                finish_reason: isTool ? "tool_calls" : "stop",
                message: isTool
                  ? {
                      role: "assistant",
                      content: null,
                      tool_calls: [
                        {
                          id: "call_eval_1",
                          type: "function",
                          function: { name: "echo", arguments: argsJson },
                        },
                      ],
                    }
                  : { role: "assistant", content: marker },
              },
            ],
            usage: { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 },
          });
        }
        const base = {
          id: "chatcmpl_eval",
          object: "chat.completion.chunk",
          created: 1700000000,
          model,
        };
        const chunks: unknown[] = isTool
          ? [
              {
                ...base,
                choices: [
                  {
                    index: 0,
                    delta: {
                      role: "assistant",
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_eval_1",
                          type: "function",
                          function: { name: "echo", arguments: argsJson.slice(0, 10) },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              },
              {
                ...base,
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [{ index: 0, function: { arguments: argsJson.slice(10) } }],
                    },
                    finish_reason: null,
                  },
                ],
              },
              { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
              {
                ...base,
                choices: [],
                usage: { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 },
              },
            ]
          : [
              {
                ...base,
                choices: [
                  {
                    index: 0,
                    delta: { role: "assistant", content: marker.slice(0, 8) },
                    finish_reason: null,
                  },
                ],
              },
              {
                ...base,
                choices: [{ index: 0, delta: { content: marker.slice(8) }, finish_reason: null }],
              },
              { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
              {
                ...base,
                choices: [],
                usage: { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 },
              },
            ];
        const sse = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`;
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
      }

      if (p === "/responses") {
        const output = isTool
          ? [
              {
                type: "function_call",
                id: "fc_1",
                call_id: "call_eval_1",
                name: "echo",
                arguments: argsJson,
                status: "completed",
              },
            ]
          : [
              {
                type: "message",
                id: "msg_1",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: marker, annotations: [] }],
              },
            ];
        const completed = {
          id: "resp_eval",
          object: "response",
          status: "completed",
          model,
          output,
          usage: { input_tokens: 15, output_tokens: 5, total_tokens: 20 },
        };
        if (!stream) return Response.json(completed);
        const evs: Array<[string, unknown]> = isTool
          ? [
              [
                "response.created",
                {
                  type: "response.created",
                  response: {
                    id: "resp_eval",
                    object: "response",
                    status: "in_progress",
                    model,
                    output: [],
                  },
                },
              ],
              [
                "response.output_item.added",
                {
                  type: "response.output_item.added",
                  output_index: 0,
                  item: {
                    type: "function_call",
                    id: "fc_1",
                    call_id: "call_eval_1",
                    name: "echo",
                    arguments: "",
                    status: "in_progress",
                  },
                },
              ],
              [
                "response.function_call_arguments.delta",
                {
                  type: "response.function_call_arguments.delta",
                  output_index: 0,
                  item_id: "fc_1",
                  delta: argsJson.slice(0, 10),
                },
              ],
              [
                "response.function_call_arguments.delta",
                {
                  type: "response.function_call_arguments.delta",
                  output_index: 0,
                  item_id: "fc_1",
                  delta: argsJson.slice(10),
                },
              ],
              [
                "response.output_item.done",
                { type: "response.output_item.done", output_index: 0, item: output[0] },
              ],
              ["response.completed", { type: "response.completed", response: completed }],
            ]
          : [
              [
                "response.created",
                {
                  type: "response.created",
                  response: {
                    id: "resp_eval",
                    object: "response",
                    status: "in_progress",
                    model,
                    output: [],
                  },
                },
              ],
              [
                "response.output_item.added",
                {
                  type: "response.output_item.added",
                  output_index: 0,
                  item: {
                    type: "message",
                    id: "msg_1",
                    role: "assistant",
                    status: "in_progress",
                    content: [],
                  },
                },
              ],
              [
                "response.output_text.delta",
                {
                  type: "response.output_text.delta",
                  output_index: 0,
                  content_index: 0,
                  item_id: "msg_1",
                  delta: marker.slice(0, 8),
                },
              ],
              [
                "response.output_text.delta",
                {
                  type: "response.output_text.delta",
                  output_index: 0,
                  content_index: 0,
                  item_id: "msg_1",
                  delta: marker.slice(8),
                },
              ],
              [
                "response.output_item.done",
                { type: "response.output_item.done", output_index: 0, item: output[0] },
              ],
              ["response.completed", { type: "response.completed", response: completed }],
            ];
        const sse = evs.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
      }
      return new Response(`Unexpected upstream path: ${p}`, { status: 404 });
    },
  });
}

export interface IsolatedEvalSummary {
  live: readonly LiveResult[];
  typed: readonly TypedModelResult[];
  imageEditPassed: boolean;
  persistedSuccess: number;
  persistedTotal: number;
}

export async function runIsolatedEval(
  cases: readonly LiveCase[] = liveCases,
): Promise<IsolatedEvalSummary> {
  disableTerminalSink();
  const savedState = { ...state };
  const upstream = createFixtureUpstream();
  const db = new Database(":memory:");
  initDatabase(db);
  initRouting(db);
  initSettings(db);
  const stopSink = startRequestSink(db);

  replaceCatalog(db, COPILOT_UPSTREAM_ID, [
    { id: "gemini-4-neon", supported_endpoints: ["/chat/completions"] },
    { id: "grok-4.7", supported_endpoints: ["/responses"] },
    { id: "gpt-5.6-sol", supported_endpoints: ["/responses"] },
    { id: "text-embedding-3-small", supported_endpoints: ["/embeddings"] },
    { id: "text-embedding-3-small-inference", supported_endpoints: ["/embeddings"] },
    { id: "text-embedding-ada-002", supported_endpoints: ["/embeddings"] },
    { id: "microsoft-decision-1", supported_endpoints: ["/v1/systemone"] },
    { id: "microsoft-decision-1-1", supported_endpoints: ["/v1/systemone"] },
    { id: "gpt-6-luna-decisions", supported_endpoints: ["/v1/decisions"] },
    {
      id: "gpt-image-2.5-flare",
      supported_endpoints: ["/v1/images/generations", "/v1/images/edits"],
    },
  ]);
  updateRoutingRule(db, COPILOT_RULE_ID, {
    name: "Copilot",
    allow_conversion: true,
    mode: "all_day",
    periods: [],
    default_chain: [{ upstream_id: COPILOT_UPSTREAM_ID, model: "gpt-5.6-sol" }],
  });
  restoreCopilotCatalog(db);

  const key = createApiKey(db, "isolated-eval", COPILOT_RULE_ID);
  Object.assign(state, {
    copilotToken: "synthetic-copilot-jwt",
    copilotApiBaseUrl: upstream.url.origin,
    vsCodeVersion: "1.117.0",
    copilotChatVersion: "0.45.1",
    stWebSearchEnabled: false,
    ipWhitelistEnabled: false,
    corsEnabled: false,
    socks5Enabled: false,
    rateLimitSeconds: null,
  });

  const app = createApp({ db, apiKey: null, internalKey: "synthetic-internal" });
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, server) =>
      app.fetch(request, { remoteAddress: server.requestIP(request)?.address ?? "127.0.0.1" }),
  });

  try {
    const preflight = livePreflight(db, key.key, cases);
    const modelsRes = await fetch(`${proxy.url.origin}/v1/models`, {
      headers: { Authorization: `Bearer ${key.key}` },
      redirect: "error",
    });
    assert.equal(modelsRes.status, 200, "Isolated /v1/models preflight failed");
    const live = await runLiveCases({
      cases,
      url: proxy.url.origin,
      key: key.key,
      keyId: preflight.key.id,
      db,
      runId: "isolated",
      checkpoint: () => undefined,
    });
    const typed = await runTypedModelCases(typedModelCases, {
      url: proxy.url.origin,
      key: key.key,
      fetchImpl: fetch,
    });

    const form = new FormData();
    form.append("model", "gpt-image-2.5-flare");
    form.append("prompt", "Add a border");
    form.append(
      "image",
      new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }),
      "pixel.png",
    );
    const editRes = await fetch(`${proxy.url.origin}/v1/images/edits`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key.key}` },
      body: form,
      redirect: "error",
    });
    const editJson = editRes.ok
      ? ((await editRes.json()) as { data?: Array<{ b64_json?: string }> })
      : null;
    const imageEditPassed = Boolean(editRes.ok && editJson?.data?.[0]?.b64_json);

    await new Promise((r) => setTimeout(r, 30));
    const stats = db
      .query<{ total: number; ok: number }, []>(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS ok FROM requests WHERE path != '/v1/models'",
      )
      .get();

    return {
      live,
      typed,
      imageEditPassed,
      persistedSuccess: stats?.ok ?? 0,
      persistedTotal: stats?.total ?? 0,
    };
  } finally {
    stopSink();
    proxy.stop(true);
    upstream.stop(true);
    db.close();
    Object.assign(state, savedState);
  }
}
