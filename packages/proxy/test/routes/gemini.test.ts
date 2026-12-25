import { afterEach, beforeEach, expect, test, vi } from "bun:test";
import { createApp } from "../../src/app";
import { writeIPPolicy } from "../../src/db/ip-policy";
import { createApiKey, revokeApiKey } from "../../src/db/keys";
import { startRequestSink } from "../../src/db/request-sink";
import { parseRules } from "../../src/lib/ip-access";
import { state } from "../../src/lib/state";
import type { LogEvent } from "../../src/util/logger";
import { logEmitter } from "../../src/util/logger";
import {
  chatResponse,
  generationEvents,
  jsonResponse,
  proxyHarness,
  sseResponse,
} from "../helpers/proxy-harness";

const model = "gemini-raw-model";
const path = `/v1beta/models/${model}:generateContent`;
const streamPath = `/v1beta/models/${model}:streamGenerateContent?alt=sse`;
const body = { contents: [{ role: "user", parts: [{ text: "Hello" }] }] };
let h: ReturnType<typeof proxyHarness>;
let saved: typeof state;
let network: ReturnType<typeof vi.spyOn>;
let events: LogEvent[];
let stop: () => void;
const listener = (event: LogEvent) => events.push(event);
const ends = () => events.filter((e) => e.type === "request_end");

beforeEach(() => {
  h = proxyHarness();
  saved = { ...state };
  Object.assign(state, {
    copilotToken: "fixture-copilot-token",
    copilotApiBaseUrl: "https://api.enterprise.githubcopilot.com",
    rateLimitSeconds: null,
    socks5Enabled: false,
    ipWhitelistEnabled: false,
  });
  h.copilot([
    {
      id: model,
      supported_endpoints: ["/chat/completions"],
      capabilities: {
        type: "chat",
        tokenizer: "o200k_base",
        limits: { max_prompt_tokens: 10000, max_output_tokens: 1000 },
      },
    },
  ]);
  events = [];
  logEmitter.on("log", listener);
  stop = startRequestSink(h.db);
  network = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected upstream request"));
});

const imageResolution = { level: "MEDIA_RESOLUTION_HIGH" };
const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
function imageHistory(outer: unknown, inner: unknown) {
  return [
    ...body.contents,
    { role: "model", parts: [{ functionCall: { name: "read_file", id: "read1" } }] },
    {
      role: "model",
      parts: [
        {
          mediaResolution: outer,
          functionResponse: {
            name: "read_file",
            id: "read1",
            response: { output: "file" },
            parts: [{ inlineData: { mimeType: "image/png", data: pixel }, mediaResolution: inner }],
          },
        },
      ],
    },
  ];
}

test("agy tool images and their replay keep the image and matched tool response", async () => {
  const contents = imageHistory(imageResolution, imageResolution);
  for (const replay of [false, true]) {
    network.mockResolvedValueOnce(
      replay ? jsonResponse(chatResponse(model)) : sseResponse(generationEvents("openai", model)),
    );
    const later = replay ? [{ role: "user", parts: [{ text: "Continue" }] }] : [];
    const res = await h.request(replay ? path : streamPath, { contents: [...contents, ...later] });
    expect(res.status).toBe(200);
    await res.text();
    const sent = JSON.parse(String(network.mock.calls.at(-1)?.[1]?.body));
    expect(sent.messages.slice(2)).toEqual([
      {
        role: "tool",
        tool_call_id: "read1",
        content: '{"response":{"output":"file"},"attachments":[{"number":1}]}',
      },
      {
        role: "user",
        content: [
          { type: "text", text: "Tool result image 1" },
          { type: "image_url", image_url: { url: `data:image/png;base64,${pixel}` } },
        ],
      },
      ...(replay ? [{ role: "user", content: [{ type: "text", text: "Continue" }] }] : []),
    ]);
  }
  expect(network).toHaveBeenCalledTimes(2);
});

test("malformed or conflicting tool image hints fail before dispatch", async () => {
  for (const invalid of [
    null,
    1,
    "high",
    {},
    { level: "high" },
    { ...imageResolution, extra: 1 },
  ]) {
    for (const contents of [imageHistory(invalid, undefined), imageHistory(undefined, invalid)]) {
      expect((await h.request(path, { contents })).status).toBe(400);
    }
  }
  const contents = imageHistory(imageResolution, { level: "MEDIA_RESOLUTION_LOW" });
  expect((await h.request(path, { contents })).status).toBe(400);
  expect(network).not.toHaveBeenCalled();
});

afterEach(() => {
  stop();
  logEmitter.off("log", listener);
  h.close();
  Object.assign(state, saved);
  vi.restoreAllMocks();
});

test("generation: x-goog-api-key auth and Copilot max_completion_tokens mapping", async () => {
  network.mockResolvedValueOnce(jsonResponse(chatResponse(model)));
  const res = await h.app.request(path, {
    method: "POST",
    headers: {
      "x-goog-api-key": "fixture-client",
      "content-type": "application/json",
      origin: "http://fixture",
    },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    modelVersion: model,
    candidates: [{ content: { parts: [{ text: "pong" }] }, finishReason: "STOP" }],
    usageMetadata: { totalTokenCount: 12 },
  });
  const [url, init] = network.mock.calls[0]!;
  expect(url).toBe("https://api.enterprise.githubcopilot.com/chat/completions");
  expect(new Headers(init.headers).has("x-goog-api-key")).toBe(false);
  expect(h.db.query("SELECT client_format, upstream_format, strategy FROM requests").get()).toEqual(
    {
      client_format: "gemini",
      upstream_format: "openai",
      strategy: "gemini-chat",
    },
  );

  // Copilot maps maxOutputTokens -> max_completion_tokens
  network.mockImplementationOnce(async (_u: unknown, init2: RequestInit) => {
    const sent = JSON.parse(String(init2.body));
    expect(sent.max_completion_tokens).toBe(40);
    expect(sent.max_tokens).toBeUndefined();
    return jsonResponse(chatResponse(model));
  });
  expect(
    (await h.request(path, { ...body, generationConfig: { maxOutputTokens: 40 } })).status,
  ).toBe(200);
});

test("streaming SSE, thought usage accounting, and truncated/inline/malformed stream errors", async () => {
  const usage = {
    prompt_tokens: 10,
    completion_tokens: 24,
    total_tokens: 34,
    completion_tokens_details: { reasoning_tokens: 8 },
  };
  for (const stream of [false, true]) {
    events.length = 0;
    network.mockResolvedValueOnce(
      stream
        ? sseResponse([
            ...generationEvents("openai", model).slice(0, -1),
            { choices: [], usage },
            "[DONE]",
          ])
        : jsonResponse({ ...chatResponse(model), usage }),
    );
    const res = await h.request(stream ? streamPath : path, body);
    const wire = await res.text();
    expect(wire).toContain('"thoughtsTokenCount":8');
    expect(wire).toContain('"candidatesTokenCount":16');
    expect(wire).toContain('"totalTokenCount":34');
    if (stream) {
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      expect(wire).not.toContain("[DONE]");
    }
    expect(ends()[0]?.data).toMatchObject({ status: "success", inputTokens: 10, outputTokens: 24 });
  }

  const first = generationEvents("openai", model)[0]!;
  for (const chunks of [
    [first],
    [first, { error: { message: "fixture-secret" } }, "[DONE]"],
    [first, "{", "[DONE]"],
  ]) {
    events.length = 0;
    network.mockResolvedValueOnce(sseResponse(chunks));
    const wire = await (await h.request(streamPath, body)).text();
    expect(wire).toContain('"status":"UNAVAILABLE"');
    expect(wire).not.toContain("fixture-secret");
    expect(ends()[0]?.data).toMatchObject({ status: "error", statusCode: 200 });
  }
});

test("models list/get and countTokens honor catalog and validation", async () => {
  h.copilot([
    {
      id: model,
      name: "Gemini raw",
      supported_endpoints: ["/chat/completions"],
      capabilities: { type: "chat", limits: { max_prompt_tokens: 10000, max_output_tokens: 1000 } },
    },
    {
      id: "image",
      capabilities: { type: "image" },
      supported_endpoints: ["/v1/images/generations"],
    },
    { id: "responses-only", supported_endpoints: ["/responses"] },
    { id: "legacy" },
  ]);
  const list = (await (await h.request("/v1beta/models")).json()) as {
    models: { baseModelId: string }[];
  };
  const ids = list.models.map((m) => m.baseModelId);
  expect(ids).toEqual(expect.arrayContaining([model, "legacy"]));
  expect(ids).not.toContain("auto");
  expect(ids).not.toContain("image");
  expect(ids).not.toContain("responses-only");
  expect(await (await h.request(`/v1beta/models/${model}`)).json()).toMatchObject({
    name: `models/${model}`,
    inputTokenLimit: 10000,
    outputTokenLimit: 1000,
  });
  expect((await h.request("/v1beta/models/absent")).status).toBe(404);

  const ct = await h.request(`/v1beta/models/${model}:countTokens`, body);
  expect(ct.headers.get("x-raven-token-count")).toBe("estimate");
  expect(((await ct.json()) as { totalTokens: number }).totalTokens).toBeGreaterThan(0);

  for (const name of [model, `models/${model}`]) {
    expect(
      (
        await h.request(`/v1beta/models/${model}:countTokens`, {
          generateContentRequest: { ...body, model: name },
        })
      ).status,
    ).toBe(200);
  }
  expect(
    (
      await h.request(`/v1beta/models/${model}:countTokens`, {
        generateContentRequest: { ...body, model: "other" },
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await h.request(`/v1beta/models/${model}:countTokens`, {
        ...body,
        generateContentRequest: { ...body, model },
      })
    ).status,
  ).toBe(400);
  h.copilot([{ id: model }]);
  expect((await h.request(`/v1beta/models/${model}:countTokens`, body)).status).toBe(503);
  expect(network).not.toHaveBeenCalled();
});

test("auth, IP policy, rate-limit guards, input validation, and upstream/cancel errors", async () => {
  for (const key of ["", "wrong", "fixture-internal"]) {
    const res = await h.app.request(path, {
      method: "POST",
      headers: { "x-goog-api-key": key, origin: "http://fixture" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://fixture");
  }
  for (const route of ["/api/keys", "/v1/models", "/v1beta/models?key=fixture-client"]) {
    expect(
      (
        await h.app.request(
          route,
          { headers: route.includes("?key") ? {} : { "x-goog-api-key": "fixture-client" } },
          { remoteAddress: "127.0.0.1" },
        )
      ).status,
    ).toBe(401);
  }
  const rev = createApiKey(h.db, "Rev");
  revokeApiKey(h.db, rev.id);
  expect((await h.request(path, body, "POST", rev.key)).status).toBe(401);
  expect(
    (await createApp({ db: h.db }).request(path, { method: "POST", body: JSON.stringify(body) }))
      .status,
  ).toBe(401);

  const ipKey = createApiKey(h.db, "IP");
  writeIPPolicy(h.db, ipKey.id, { enabled: true, ranges: ["192.0.2.1"] });
  expect((await h.request(path, body, "POST", ipKey.key)).status).toBe(403);
  state.ipWhitelistEnabled = true;
  state.ipWhitelistRanges = parseRules(["192.0.2.1"]);
  expect((await h.request(path, body)).status).toBe(403);
  state.ipWhitelistEnabled = false;

  // Non-Chat Completions Copilot model rejects Gemini, Chat Completions passes
  h.copilot([{ id: model, supported_endpoints: ["/responses"] }]);
  expect((await h.request(path, body)).status).toBe(400);
  h.copilot([{ id: model, supported_endpoints: ["/chat/completions"] }]);

  state.rateLimitSeconds = 60;
  state.rateLimitWait = false;
  state.lastRequestTimestamp = Date.now();
  expect((await h.request(path, body)).status).toBe(429);
  state.rateLimitSeconds = null;

  expect((await h.request(path, { ...body, generationConfig: { topK: 64 } })).status).toBe(400);
  expect(
    (await h.request(`/v1beta/models/${model}:streamGenerateContent?alt=json`, body)).status,
  ).toBe(400);
  expect((await h.request(`/v1beta/models/${model}:unknown`, body)).status).toBe(404);
  expect(
    (
      await h.app.request(path, {
        method: "POST",
        headers: { Authorization: "Bearer fixture-client" },
        body: "{",
      })
    ).status,
  ).toBe(400);
  expect(network).not.toHaveBeenCalled();

  // Upstream HTTP status redaction, malformed JSON -> 502, transport fail -> 502, cancel -> 499
  for (const status of [401, 403, 429, 500]) {
    network.mockResolvedValueOnce(
      jsonResponse({ error: { message: "fixture-copilot-token fail" } }, status),
    );
    const r = await h.request(path, body);
    expect(r.status).toBe(status);
    expect(await r.text()).not.toContain("fixture-copilot-token");
  }
  for (const bad of [
    jsonResponse({ error: { message: "p" } }),
    jsonResponse({}),
    new Response("{", { headers: { "content-type": "application/json" } }),
  ]) {
    network.mockResolvedValueOnce(bad);
    expect((await h.request(path, body)).status).toBe(502);
  }
  network.mockRejectedValueOnce(new Error("conn failed"));
  expect((await h.request(path, body)).status).toBe(502);

  const ctrl = new AbortController();
  network.mockImplementationOnce(
    (_u: unknown, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        ctrl.abort();
      }),
  );
  const cRes = await h.app.request(
    new Request(`http://fixture${path}`, {
      method: "POST",
      headers: { "x-goog-api-key": "fixture-client" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    }),
  );
  expect(cRes.status).toBe(499);
  expect(await cRes.json()).toMatchObject({ error: { status: "CANCELLED" } });
});
