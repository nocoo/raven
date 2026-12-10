import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { COPILOT_UPSTREAM_ID, type UpstreamDiagnostic } from "../../src/core/routing-types";
import { replaceCatalog } from "../../src/db/catalog";
import { getProviderRecord, updateProvider } from "../../src/db/providers";
import { getQuotaStatus } from "../../src/db/quota";
import { startRequestSink } from "../../src/db/request-sink";
import { queryRequests } from "../../src/db/requests";
import { createRoutingRule } from "../../src/db/routing-rules";
import { state } from "../../src/lib/state";
import { NOW, quotaPolicy, ruleInput } from "../db/routing-fixture";
import {
  chatResponse,
  jsonResponse,
  messageResponse,
  responsesResponse,
  routingHarness,
} from "../helpers/routing";

let h: ReturnType<typeof routingHarness>;
let saved: typeof state;
let network: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h = routingHarness();
  saved = { ...state };
  state.copilotToken = "fixture-copilot-token";
  network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network call"));
});
afterEach(() => {
  h.close();
  Object.assign(state, saved);
  vi.restoreAllMocks();
});

test("upstream CRUD, conflicts, validation, and removed legacy endpoints", async () => {
  const created = await h.request("/api/upstreams", {
    name: "Custom",
    format: "responses",
    base_url: "https://fixture.invalid/v1",
    api_key: "fixture-long-secret",
    manual_models: ["manual"],
  });
  expect(created.status).toBe(201);
  const body = (await created.json()) as { id: string; api_key?: string };
  expect(body.api_key).toBeUndefined();
  expect((await h.request(`/api/upstreams/${body.id}`, { name: "Renamed" }, "PUT")).status).toBe(
    200,
  );
  expect(await (await h.request(`/api/upstreams/${body.id}`)).json()).toMatchObject({
    name: "Renamed",
    models: [],
    manual_models: ["manual"],
    last_refreshed_at: null,
  });
  expect((await (await h.request("/api/upstreams")).json()) as unknown[]).toHaveLength(2);
  expect((await h.request(`/api/upstreams/${body.id}`, undefined, "DELETE")).status).toBe(200);
  expect((await h.request(`/api/upstreams/${body.id}`)).status).toBe(404);

  // Reference & builtin protection
  const up = h.upstream();
  const rule = createRoutingRule(
    h.db,
    ruleInput({ default_chain: [{ upstream_id: up.id, model: "raw" }] }),
  );
  const conflict = await h.request(`/api/upstreams/${up.id}`, undefined, "DELETE");
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({
    error: { type: "reference_conflict", references: [{ id: rule.id }] },
  });
  expect(
    (await h.request(`/api/upstreams/${COPILOT_UPSTREAM_ID}`, undefined, "DELETE")).status,
  ).toBe(409);
  expect(
    (await h.request(`/api/upstreams/${COPILOT_UPSTREAM_ID}`, { is_enabled: false }, "PUT")).status,
  ).toBe(409);

  // Legacy/malformed/404s
  expect(
    (await h.request("/api/upstreams", { name: "Old", format: "openai", model_patterns: ["*"] }))
      .status,
  ).toBe(400);
  expect(
    (
      await h.app.request(
        "/api/upstreams",
        {
          method: "POST",
          headers: { Authorization: "Bearer fixture-internal", "Content-Type": "application/json" },
          body: "{",
        },
        { remoteAddress: "::1" },
      )
    ).status,
  ).toBe(400);
  expect((await h.request("/api/upstreams/missing", { name: "X" }, "PUT")).status).toBe(404);
  expect((await h.request("/api/upstreams/missing", undefined, "DELETE")).status).toBe(404);
  expect((await h.request(`/api/upstreams/${COPILOT_UPSTREAM_ID}/models`)).status).toBe(404);
  expect(network).not.toHaveBeenCalled();
});

test("model catalog refresh supports data/slug formats, cancels SSE, and retains cache on failure", async () => {
  const up = h.upstream({ manual_models: ["manual"] });
  network.mockResolvedValueOnce(
    jsonResponse({ data: [{ id: "discovered", context_window: 100 }] }),
  );
  const res1 = await h.request(`/api/upstreams/${up.id}/models/refresh`, {});
  expect(res1.status).toBe(200);
  expect(await res1.json()).toMatchObject({
    models: [{ id: "discovered", context_window: 100 }],
    manual_models: ["manual"],
    quota_status: { healthy: true },
  });
  expect((await h.request("/api/upstreams/missing/models/refresh", {})).status).toBe(404);

  // Slug catalog dedup
  const models = [
    { slug: "glm-5.3", display_name: "GLM 5.3", context_window: 1048576 },
    { slug: "glm-5.3-flash", input_modalities: ["text", "image"] },
  ];
  network.mockResolvedValueOnce(jsonResponse({ models: [...models, { slug: "glm-5.3" }] }));
  const res2 = await h.request(`/api/upstreams/${up.id}/models/refresh`, {});
  expect(await res2.json()).toMatchObject({
    models: models.map((m) => ({ ...m, id: m.slug })),
    last_refresh_error: null,
  });

  // Unexpected SSE canceled & cache retained
  replaceCatalog(h.db, up.id, [{ id: "old-cache" }], 123);
  const cancel = vi.fn();
  network.mockResolvedValueOnce(
    new Response(new ReadableStream<Uint8Array>({ cancel }, { highWaterMark: 0 }), {
      headers: { "content-type": "text/event-stream" },
    }),
  );
  expect((await h.request(`/api/upstreams/${up.id}/models/refresh`, {})).status).toBe(503);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(getProviderRecord(h.db, up.id)?.models).toEqual([{ id: "old-cache" }]);

  // Failure matrix retains cache & redacts credentials
  for (const [status, ct, body, msg] of [
    [
      401,
      "application/json",
      '{"error":{"api_key":"fixture-secret"}}',
      "Model discovery returned HTTP 401",
    ],
    [200, "text/html", "<html>Login</html>", "Model discovery did not return valid JSON"],
    [200, "application/json", "{}", "Model discovery did not return a data or models array"],
    [
      200,
      "application/json",
      '{"models":{}}',
      "Model discovery did not return a data or models array",
    ],
    [
      200,
      "application/json",
      '{"data":null,"models":[{"slug":"v"}]}',
      "Model discovery did not return a data or models array",
    ],
    [200, "application/json", '{"models":["str"]}', "Model discovery returned an invalid model ID"],
    [
      200,
      "application/json",
      '{"models":[{"slug":"v"},{"slug":" "}]}',
      "Model discovery returned an invalid model ID",
    ],
    [
      200,
      "application/json",
      '{"data":[{"id":null}]}',
      "Model discovery returned an invalid model ID",
    ],
  ] as const) {
    replaceCatalog(h.db, up.id, [{ id: "old-cache" }], 123);
    network.mockResolvedValueOnce(
      new Response(body, { status, headers: { "content-type": ct, "x-request-id": "req-1" } }),
    );
    const fail = await h.request(`/api/upstreams/${up.id}/models/refresh`, {});
    expect(fail.status).toBe(503);
    const json = await fail.json();
    expect(json).toMatchObject({ error: { type: "catalog_refresh_failed", message: msg } });
    expect(JSON.stringify(json)).not.toContain(up.api_key);
    expect(getProviderRecord(h.db, up.id)).toMatchObject({
      models: [{ id: "old-cache" }],
      last_refreshed_at: 123,
    });
  }
});

test("diagnostics: native formats, sparse/reasoning replies, redaction, truncation, SSE cancel & guards", async () => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  const stop = startRequestSink(h.db);
  try {
    for (const [format, protocol, answer] of [
      ["chat_completions", "openai", chatResponse()],
      ["anthropic_messages", "anthropic", messageResponse()],
      ["responses", "responses", responsesResponse()],
    ] as const) {
      const up = h.upstream({ format, quota: quotaPolicy() });
      network.mockResolvedValueOnce(jsonResponse(answer));
      const res = await h.request(`/api/upstreams/${up.id}/test`, { model: "chosen-model" });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        success: true,
        protocol,
        answer: "pong",
        expected_pong: true,
      });
      expect(getQuotaStatus(h.db, up.id, NOW).used_tokens).toBe(12);
      expect(queryRequests(h.db).data[0]?.routing).toMatchObject({
        upstream_id: up.id,
        diagnostic: true,
      });
    }

    // Reasoning-only & sparse replies
    for (const [format, body, answer, reason] of [
      ["responses", { output_text: "pong", status: "completed" }, "pong", undefined],
      ["responses", null, "", undefined],
      [
        "responses",
        { output: [{ type: "message", content: [{ type: "output_text", text: "pong" }] }] },
        "pong",
        undefined,
      ],
      [
        "responses",
        {
          ...responsesResponse(),
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [{ type: "reasoning", summary: [] }],
        },
        "",
        "max_output_tokens",
      ],
      ["chat_completions", { ...chatResponse(), choices: null }, "", undefined],
      [
        "chat_completions",
        {
          ...chatResponse(),
          choices: [{ message: { content: [{ type: "text", text: "pong" }] } }],
        },
        "pong",
        undefined,
      ],
      [
        "chat_completions",
        {
          ...chatResponse(),
          choices: [
            { message: { content: null, reasoning_content: "T" }, finish_reason: "length" },
          ],
        },
        "",
        "length",
      ],
      [
        "anthropic_messages",
        {
          ...messageResponse(),
          content: [{ type: "thinking", thinking: "T" }],
          stop_reason: "max_tokens",
        },
        "",
        "max_tokens",
      ],
    ] as const) {
      const up = h.upstream({ format });
      network.mockResolvedValueOnce(jsonResponse(body));
      const result = (await (
        await h.request(`/api/upstreams/${up.id}/test`, { model: "m" })
      ).json()) as UpstreamDiagnostic;
      expect(result).toMatchObject({ answer, expected_pong: answer === "pong" });
      if (reason) expect(result.details.finish_reason).toBe(reason);
    }

    // Redaction + truncation
    const up = h.upstream();
    network.mockResolvedValueOnce(
      jsonResponse(chatResponse("m", `${"x".repeat(1010)}${up.api_key}${"y".repeat(9000)}`)),
    );
    const trunc = (await (
      await h.request(`/api/upstreams/${up.id}/test`, { model: "m" })
    ).json()) as UpstreamDiagnostic;
    expect(trunc).toMatchObject({
      answer_truncated: true,
      details: { response_body_truncated: true },
    });
    expect(trunc.answer).toHaveLength(1024);
    expect(trunc.details.response_body).toHaveLength(8192);
    expect(JSON.stringify(trunc)).not.toContain(up.api_key);

    // Malformed HTML/JSON, transport rejection, HTTP 401/400/500 & unexpected SSE cancel
    network.mockResolvedValueOnce(
      new Response(`<html>api_key="${up.api_key}"</html>`, {
        headers: { "content-type": "text/html" },
      }),
    );
    const htmlRes = await h.request(`/api/upstreams/${up.id}/test`, { model: "m" });
    expect(htmlRes.status).toBe(502);
    expect(await htmlRes.text()).not.toContain(up.api_key);

    network.mockRejectedValueOnce(`socket boom ${up.api_key}`);
    const netRes = await h.request(`/api/upstreams/${up.id}/test`, { model: "m" });
    expect(netRes.status).toBe(500);
    expect(await netRes.text()).not.toContain(up.api_key);

    for (const format of ["chat_completions", "anthropic_messages", "responses"] as const) {
      const target = h.upstream({ format });
      const cancel = vi.fn();
      network.mockResolvedValueOnce(
        new Response(new ReadableStream<Uint8Array>({ cancel }, { highWaterMark: 0 }), {
          headers: { "content-type": "text/event-stream" },
        }),
      );
      expect((await h.request(`/api/upstreams/${target.id}/test`, { model: "m" })).status).toBe(
        502,
      );
      expect(cancel).toHaveBeenCalledTimes(1);
    }

    // Copilot error redaction + no retry + local validation guards
    h.copilot([
      { id: "claude-sonnet-4", supported_endpoints: ["/v1/messages"] },
      { id: "claude-sonnet-4-5", supported_endpoints: ["/messages"] },
      { id: "claude-sonnet-4.5", supported_endpoints: ["/chat/completions"] },
      { id: "gpt-6-luna-decisions", supported_endpoints: ["/v1/decisions"] },
      {
        id: "gpt-image-2.5-flare",
        supported_endpoints: ["/v1/images/generations", "/v1/images/edits"],
      },
    ]);
    for (const status of [401, 400, 500]) {
      network.mockResolvedValueOnce(
        jsonResponse(
          { error: { message: `Token ${state.copilotToken} rejected`, api_key: "secret" } },
          status,
        ),
      );
      const r = await h.request(`/api/upstreams/${COPILOT_UPSTREAM_ID}/test`, {
        model: "claude-sonnet-4",
      });
      expect(r.status).toBe(status);
      expect(await r.text()).not.toContain(state.copilotToken);
    }

    network.mockClear();
    for (const [model, expected] of [
      [undefined, 400],
      ["auto", 400],
      [" ", 400],
      ["uncached", 503],
      ["claude-sonnet-4-5", 400],
      ["gpt-6-luna-decisions", 400],
      ["gpt-image-2.5-flare", 400],
    ] as const) {
      expect(
        (await h.request(`/api/upstreams/${COPILOT_UPSTREAM_ID}/test`, model ? { model } : {}))
          .status,
      ).toBe(expected);
    }
    expect((await h.request("/api/upstreams/missing/test", { model: "x" })).status).toBe(404);
    const disabled = h.upstream({ is_enabled: false });
    expect((await h.request(`/api/upstreams/${disabled.id}/test`, { model: "x" })).status).toBe(
      503,
    );
    updateProvider(h.db, disabled.id, { is_enabled: true, quota: quotaPolicy() });
    h.db.query("UPDATE quota_windows SET charged = 100 WHERE upstream_id = ?").run(disabled.id);
    expect((await h.request(`/api/upstreams/${disabled.id}/test`, { model: "x" })).status).toBe(
      429,
    );
    expect(network).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});
