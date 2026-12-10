import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApp } from "../../src/app";
import { COPILOT_RULE_ID, COPILOT_UPSTREAM_ID } from "../../src/core/routing-types";
import { writeIPPolicy } from "../../src/db/ip-policy";
import { createApiKey, revokeApiKey } from "../../src/db/keys";
import { getQuotaStatus, saveQuotaPolicy } from "../../src/db/quota";
import { startRequestSink } from "../../src/db/request-sink";
import { createRoutingRule } from "../../src/db/routing-rules";
import { parseRules } from "../../src/lib/ip-access";
import { state } from "../../src/lib/state";
import type { LogEvent } from "../../src/util/logger";
import { logEmitter } from "../../src/util/logger";
import { quotaPolicy, ruleInput } from "../db/routing-fixture";
import { jsonResponse, routingHarness } from "../helpers/routing";

const PNG_BYTES = new Uint8Array([0, 255, 13, 10, 128, 42]);
const localFetch = globalThis.fetch;

interface JsonEndpointCase {
  path: string;
  model: string;
  format: "systemone" | "decisions" | "images";
  strategy: string;
  capType: string;
  payload: Record<string, unknown>;
  responseRaw: string;
  usageTokens: number;
  invalidEnvelopes: unknown[];
  semanticFailures: unknown[];
  rawNumbersBody: string;
  missingUsageBody: unknown;
  secretHint: string;
}

const JSON_CASES: JsonEndpointCase[] = [
  {
    path: "/v1/systemone",
    model: "microsoft-decision-1",
    format: "systemone",
    strategy: "copilot-systemone",
    capType: "decisions",
    payload: {
      model: "microsoft-decision-1",
      state: "A small code change has not been tested.",
      questions: {
        next_step: {
          type: "choice",
          instructions: "Choose the next step.",
          criteria: { test: "Run tests", merge: "Merge" },
        },
      },
    },
    responseRaw:
      '{"answers":{"next_step":{"type":"choice","choice":"test","probabilities":{"test":0.9999999999999999999,"merge":1e-19}}},"usage":{"input_tokens":45,"output_tokens":1},"extension":true}\n',
    usageTokens: 46,
    invalidEnvelopes: [
      null,
      [],
      {},
      { model: "", state: "x", questions: { a: { type: "noul" } } },
      { model: "microsoft-decision-1", questions: { a: { type: "noul" } } },
      { model: "microsoft-decision-1", state: "x", questions: [] },
      { model: "microsoft-decision-1", state: "x", questions: {} },
      { model: "microsoft-decision-1", state: "x", questions: { x: null } },
      { model: "microsoft-decision-1", state: "x", questions: { x: { type: 1 } } },
      { model: "microsoft-decision-1", state: "x", questions: { x: { type: "" } } },
      {
        model: "microsoft-decision-1",
        state: "x",
        questions: { a: { type: "noul" } },
        stream: true,
      },
      {
        model: "microsoft-decision-1",
        state: "x",
        questions: { a: { type: "noul" } },
        stream: "false",
      },
    ],
    semanticFailures: [
      { error: { message: "refused" } },
      { answers: { gate: { type: "refusal" } } },
      { answers: [{ type: "refusal" }] },
    ],
    rawNumbersBody:
      '{"model":"microsoft-decision-1","state":{"id":9007199254740993,"decimal":0.123456789012345678901,"huge":1e400,"negative":-0},"questions":{"gate":{"type":"noul","extra":[1e-400,{"rawJSON":"literal"}]}}}',
    missingUsageBody: { answers: { gate: { type: "noul", noul: 0.4 } } },
    secretHint: "A small code change has not been tested.",
  },
  {
    path: "/v1/decisions",
    model: "gpt-6-luna-decisions",
    format: "decisions",
    strategy: "copilot-decisions",
    capType: "decisions",
    payload: {
      model: "gpt-6-luna-decisions",
      input: "A small code change has not been tested.",
      questions: [
        {
          name: "next_step",
          instructions: "Choose the next step.",
          type: "choice",
          choices: [{ value: "test" }, { value: "merge" }],
        },
      ],
    },
    responseRaw: JSON.stringify({
      model: "gpt-6-luna-decisions",
      answers: [{ name: "next_step", choice: "test", confidence: 0.997 }],
      usage: { input_tokens: 45, output_tokens: 1 },
    }),
    usageTokens: 46,
    invalidEnvelopes: [
      { model: "gpt-6-luna-decisions" },
      { model: "gpt-6-luna-decisions", input: "x", questions: [] },
      { model: "gpt-6-luna-decisions", input: "x", questions: [{ name: "g", type: 1 }] },
      {
        model: "gpt-6-luna-decisions",
        input: "x",
        questions: [{ name: "g", type: "noul" }],
        stream: true,
      },
    ],
    semanticFailures: [
      { error: { message: "refused" } },
      { answers: [{ name: "gate", type: "refusal" }] },
    ],
    rawNumbersBody:
      '{"model":"gpt-6-luna-decisions","input":{"id":9007199254740993,"decimal":0.123456789012345678901},"questions":[{"name":"gate","type":"noul","extra":1e-400}],"metadata":{"keep":true}}',
    missingUsageBody: { answers: [{ name: "next_step", choice: "test" }] },
    secretHint: "fixture-copilot-token",
  },
  {
    path: "/v1/images/generations",
    model: "gpt-image-2.5-flare",
    format: "images",
    strategy: "copilot-images",
    capType: "image",
    payload: {
      model: "gpt-image-2.5-flare",
      prompt: "A single red circle on a white background.",
      n: 1,
      size: "1024x1024",
    },
    responseRaw: JSON.stringify({
      created: 123,
      data: [{ b64_json: "AA==", extra: true }],
      usage: { input_tokens: 4, output_tokens: 1 },
    }),
    usageTokens: 5,
    invalidEnvelopes: [
      { model: "gpt-image-2.5-flare" },
      { model: "gpt-image-2.5-flare", prompt: "" },
      { model: "gpt-image-2.5-flare", prompt: "ok", stream: true },
    ],
    semanticFailures: [{ error: { message: "refused" } }],
    rawNumbersBody:
      '{"model":"gpt-image-2.5-flare","prompt":"fixture","n":1,"unknown":1e-400,"metadata":{"keep":true}}',
    missingUsageBody: { created: 123, data: [{ b64_json: "AA==" }] },
    secretHint: "AA==",
  },
];

let h: ReturnType<typeof routingHarness>;
let network: ReturnType<typeof vi.spyOn>;
let saved: typeof state;
let events: LogEvent[];
let stop: () => void;
const listener = (event: LogEvent) => events.push(event);

const editPath = "/v1/images/edits";
const editModel = "gpt-image-2.5-flare";
const editResponse = {
  created: 123,
  data: [{ b64_json: "synthetic-image-output" }],
  usage: { input_tokens: 4, output_tokens: 1 },
};

function editForm(imageName = "image") {
  const body = new FormData();
  body.append("model", editModel);
  body.append("prompt", "Replace the background.");
  body.append(imageName, new File([PNG_BYTES], "source.png", { type: "image/png" }));
  return body;
}

function editReq(body: FormData = editForm(), token = "fixture-client", signal?: AbortSignal) {
  return h.app.request(
    editPath,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body,
      ...(signal ? { signal } : {}),
    },
    { remoteAddress: "127.0.0.1" },
  );
}

beforeEach(() => {
  h = routingHarness();
  saved = { ...state };
  Object.assign(state, {
    copilotToken: "fixture-copilot-token",
    copilotApiBaseUrl: "https://api.enterprise.githubcopilot.com",
    rateLimitSeconds: null,
    socks5Enabled: false,
    ipWhitelistEnabled: false,
  });
  events = [];
  logEmitter.on("log", listener);
  stop = startRequestSink(h.db);
  network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected upstream call"));
});

afterEach(() => {
  stop();
  logEmitter.off("log", listener);
  h.close();
  Object.assign(state, saved);
  vi.restoreAllMocks();
});

for (const entry of JSON_CASES) {
  test(`${entry.path}: native passthrough, auth/IP/quota/rate-limit admission, auto resolution and exact numbers`, async () => {
    h.copilot([
      { id: entry.model, capabilities: { type: entry.capType }, supported_endpoints: [entry.path] },
    ]);
    network.mockResolvedValueOnce(
      new Response(entry.responseRaw, {
        headers: {
          "content-type": "application/json",
          "set-cookie": "private",
          authorization: "private",
        },
      }),
    );
    const reqBody = { ...entry.payload, extra: { keep: [null, true] } };
    const res = await h.request(entry.path, reqBody);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(entry.responseRaw);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("authorization")).toBeNull();
    const [url, init] = network.mock.calls[0]!;
    expect(url).toBe(`https://api.enterprise.githubcopilot.com${entry.path}`);
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    expect(JSON.parse(String(init.body))).toEqual(reqBody);
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer fixture-copilot-token");
    expect(headers.get("x-initiator")).toBe("user");
    expect(JSON.stringify([...headers])).not.toContain("fixture-client");
    expect(JSON.stringify(events)).not.toContain("fixture-copilot-token");
    expect(JSON.stringify(events)).not.toContain(entry.secretHint);
    expect(
      h.db
        .query("SELECT path, client_format, upstream_format, model, status, strategy FROM requests")
        .get(),
    ).toEqual({
      path: entry.path,
      client_format: entry.format,
      upstream_format: entry.format,
      model: entry.model,
      status: "success",
      strategy: entry.strategy,
    });

    // DB key binding + auto resolution + quota settlement
    const rule = createRoutingRule(
      h.db,
      ruleInput({ default_chain: [{ upstream_id: COPILOT_UPSTREAM_ID, model: entry.model }] }),
    );
    const key = createApiKey(h.db, `${entry.strategy} client`, rule.id);
    saveQuotaPolicy(
      h.db,
      COPILOT_UPSTREAM_ID,
      quotaPolicy({ next_reset_at: Date.now() + 3600000 }),
    );
    network.mockResolvedValueOnce(
      new Response(entry.responseRaw, { headers: { "content-type": "application/json" } }),
    );
    expect(
      (
        await h.request(
          entry.path,
          { ...entry.payload, model: "auto", upstream_id: "not-an-override" },
          "POST",
          key.key,
        )
      ).status,
    ).toBe(200);
    expect(JSON.parse(String(network.mock.calls[1]![1].body))).toMatchObject({
      model: entry.model,
      upstream_id: "not-an-override",
    });
    expect(getQuotaStatus(h.db, COPILOT_UPSTREAM_ID).used_tokens).toBe(entry.usageTokens);

    // Exact raw number preservation
    h.bind(COPILOT_UPSTREAM_ID, entry.model);
    network.mockResolvedValueOnce(
      new Response(entry.responseRaw, { headers: { "content-type": "application/json" } }),
    );
    const rawRes = await h.app.request(entry.path, {
      method: "POST",
      headers: { Authorization: "Bearer fixture-client", "content-type": "application/json" },
      body: entry.rawNumbersBody,
    });
    expect(rawRes.status).toBe(200);
    expect(network.mock.calls[2]![1].body).toBe(entry.rawNumbersBody);
  });

  test(`${entry.path}: rejects unauthorized, IP-blocked, custom-only, uncapable, throttled, exhausted and invalid requests`, async () => {
    h.copilot([{ id: entry.model, supported_endpoints: [entry.path] }]);
    for (const token of ["", "wrong", "fixture-internal"]) {
      expect((await h.request(entry.path, entry.payload, "POST", token)).status).toBe(401);
    }
    const revoked = createApiKey(h.db, "Revoked", COPILOT_RULE_ID);
    revokeApiKey(h.db, revoked.id);
    expect((await h.request(entry.path, entry.payload, "POST", revoked.key)).status).toBe(401);
    expect(
      (
        await createApp({ db: h.db }).request(entry.path, {
          method: "POST",
          body: JSON.stringify(entry.payload),
        })
      ).status,
    ).toBe(401);

    const ipKey = createApiKey(h.db, "Restricted", COPILOT_RULE_ID);
    writeIPPolicy(h.db, ipKey.id, { enabled: true, ranges: ["192.0.2.1"] });
    expect((await h.request(entry.path, entry.payload, "POST", ipKey.key)).status).toBe(403);
    state.ipWhitelistEnabled = true;
    state.ipWhitelistRanges = parseRules(["192.0.2.1"]);
    expect((await h.request(entry.path, entry.payload)).status).toBe(403);
    state.ipWhitelistEnabled = false;

    const custom = h.upstream();
    const customRule = createRoutingRule(
      h.db,
      ruleInput({
        allow_conversion: true,
        default_chain: [{ upstream_id: custom.id, model: entry.model }],
      }),
    );
    const customKey = createApiKey(h.db, "Custom", customRule.id);
    expect((await h.request(entry.path, entry.payload, "POST", customKey.key)).status).toBe(400);

    for (const invalid of entry.invalidEnvelopes) {
      expect((await h.request(entry.path, invalid)).status).toBe(400);
    }
    expect(
      (
        await h.app.request(entry.path, {
          method: "POST",
          headers: { Authorization: "Bearer fixture-client" },
          body: "{",
        })
      ).status,
    ).toBe(400);

    h.copilot([]);
    expect((await h.request(entry.path, entry.payload)).status).toBe(503);
    h.copilot([{ id: entry.model, supported_endpoints: [entry.path] }]);
    state.rateLimitSeconds = 60;
    state.rateLimitWait = false;
    state.lastRequestTimestamp = Date.now();
    expect((await h.request(entry.path, entry.payload)).status).toBe(429);
    state.rateLimitSeconds = null;
    saveQuotaPolicy(
      h.db,
      COPILOT_UPSTREAM_ID,
      quotaPolicy({ next_reset_at: Date.now() + 3600000 }),
    );
    h.db.query("UPDATE quota_windows SET charged = 100").run();
    expect((await h.request(entry.path, entry.payload)).status).toBe(429);
    expect(network).not.toHaveBeenCalled();
  });

  test(`${entry.path}: error handling, redaction, cancellation, semantic failures and missing usage`, async () => {
    h.copilot([{ id: entry.model, supported_endpoints: [entry.path] }]);

    // Upstream HTTP errors pass through with no retries or redirects
    for (const status of [301, 401, 403, 404, 422, 429, 500, 529]) {
      const errBody = '{"error":{"code":"fixture_error","message":"fixture-copilot-token"}}';
      network.mockResolvedValueOnce(
        new Response(errBody, {
          status,
          headers: { "content-type": "application/json", location: "https://other.invalid" },
        }),
      );
      const res = await h.request(entry.path, entry.payload);
      expect(res.status).toBe(status);
      expect(res.headers.get("location")).toBeNull();
      expect(await res.text()).not.toContain("fixture-copilot-token");
    }

    // Malformed 200 JSON & non-JSON content type -> 502
    network.mockResolvedValueOnce(
      new Response("garbage", { headers: { "content-type": "application/json" } }),
    );
    expect((await h.request(entry.path, entry.payload)).status).toBe(502);
    network.mockResolvedValueOnce(
      new Response("<html>", { headers: { "content-type": "text/html" } }),
    );
    expect((await h.request(entry.path, entry.payload)).status).toBe(502);

    // Transport failure -> 502 & credential redaction
    network.mockRejectedValueOnce(new Error("fixture-copilot-token boom"));
    const netFail = await h.request(entry.path, entry.payload);
    expect(netFail.status).toBe(502);
    expect(await netFail.text()).not.toContain("fixture-copilot-token");

    // Client cancellation -> 499
    const controller = new AbortController();
    network.mockImplementationOnce(
      (_u: unknown, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
          controller.abort();
        }),
    );
    const cancelled = await h.app.request(
      new Request(`http://fixture${entry.path}`, {
        method: "POST",
        headers: { Authorization: "Bearer fixture-client", "content-type": "application/json" },
        body: JSON.stringify(entry.payload),
        signal: controller.signal,
      }),
    );
    expect(cancelled.status).toBe(499);

    // Semantic 200 failures record error
    for (const raw of entry.semanticFailures) {
      events.length = 0;
      network.mockResolvedValueOnce(jsonResponse(raw));
      expect(await (await h.request(entry.path, entry.payload)).json()).toEqual(raw);
      expect(events.find((e) => e.type === "request_end")?.data).toMatchObject({
        status: "error",
        statusCode: 200,
      });
    }

    // Missing usage does not invent tokens
    h.db.query("DELETE FROM quota_settlements").run();
    network.mockResolvedValueOnce(jsonResponse(entry.missingUsageBody));
    expect(await (await h.request(entry.path, entry.payload)).json()).toEqual(
      entry.missingUsageBody,
    );
    expect(
      h.db
        .query(
          "SELECT input_tokens, output_tokens, usage_present, usage_complete FROM quota_settlements",
        )
        .get(),
    ).toEqual({ input_tokens: null, output_tokens: null, usage_present: 0, usage_complete: 0 });
    expect(JSON.stringify(events)).not.toContain("fixture-copilot-token");
  });
}

test("systemone usage strictness, decision diagnostic rejection and unsupported /v1/completions", async () => {
  const sys = JSON_CASES[0]!;
  h.copilot([{ id: sys.model, supported_endpoints: ["/v1/systemone"] }]);
  saveQuotaPolicy(h.db, COPILOT_UPSTREAM_ID, quotaPolicy({ next_reset_at: Date.now() + 3600000 }));
  network.mockResolvedValueOnce(
    jsonResponse({ answers: {}, usage: { prompt_tokens: 100, completion_tokens: 1 } }),
  );
  expect((await h.request("/v1/systemone", sys.payload)).status).toBe(200);
  expect(getQuotaStatus(h.db, COPILOT_UPSTREAM_ID).used_tokens).toBe(0);

  for (const field of ["usage", "response", "message"] as const) {
    h.db.query("DELETE FROM quota_settlements").run();
    network.mockResolvedValueOnce(
      jsonResponse({
        answers: {},
        [field]: field === "usage" ? null : { usage: { input_tokens: 12, output_tokens: 3 } },
      }),
    );
    expect((await h.request("/v1/systemone", sys.payload)).status).toBe(200);
    expect(h.db.query("SELECT usage_present, usage_complete FROM quota_settlements").get()).toEqual(
      {
        usage_present: 0,
        usage_complete: 0,
      },
    );
  }

  expect(
    (await h.request(`/api/upstreams/${COPILOT_UPSTREAM_ID}/test`, { model: sys.model })).status,
  ).toBe(400);
  expect(
    (await h.request("/v1/completions", { model: "gpt-41-copilot", prompt: "x" })).status,
  ).toBe(404);
});

test.each(["image", "image[]"])(
  "/v1/images/edits preserves %s files, mask, repeated fields and native response",
  async (imageName) => {
    h.copilot([{ id: editModel, supported_endpoints: [editPath] }]);
    const body = editForm(imageName);
    body.append(imageName, new File([PNG_BYTES], "second.webp", { type: "image/webp" }));
    body.append("mask", new File([PNG_BYTES], "mask.png", { type: "image/png" }));
    body.append("extra", "9007199254740993");
    body.append("extra", "0.123456789012345678901");
    body.append(
      "unknown_file",
      new File([PNG_BYTES], "extra.bin", { type: "application/octet-stream" }),
    );
    const raw = JSON.stringify(editResponse);
    network.mockResolvedValueOnce(
      new Response(raw, {
        headers: { "content-type": "application/json", "set-cookie": "private" },
      }),
    );
    const res = await editReq(body);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(raw);
    expect(res.headers.get("set-cookie")).toBeNull();
    const [url, init] = network.mock.calls[0]!;
    expect(url).toBe(`https://api.enterprise.githubcopilot.com${editPath}`);
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    const sent = await new Request(String(url), init).formData();
    expect([...sent.keys()]).toEqual([...body.keys()]);
    const files = sent.getAll(imageName);
    expect(files).toHaveLength(2);
    expect(new Uint8Array(await (files[0] as File).arrayBuffer())).toEqual(PNG_BYTES);
    expect(JSON.stringify(events)).not.toContain("synthetic-image-output");
    expect(JSON.stringify(events)).not.toContain("source.png");
  },
);

test("/v1/images/edits: auto resolution, validation, auth/IP/quota guards, error redaction and loopback HTTP", async () => {
  h.copilot([{ id: editModel, supported_endpoints: [editPath] }]);
  const rule = createRoutingRule(
    h.db,
    ruleInput({ default_chain: [{ upstream_id: COPILOT_UPSTREAM_ID, model: editModel }] }),
  );
  const key = createApiKey(h.db, "Edit client", rule.id);
  saveQuotaPolicy(h.db, COPILOT_UPSTREAM_ID, quotaPolicy({ next_reset_at: Date.now() + 3600000 }));
  const autoForm = editForm();
  autoForm.set("model", "auto");
  network.mockResolvedValueOnce(jsonResponse(editResponse));
  expect((await editReq(autoForm, key.key)).status).toBe(200);
  expect((network.mock.calls[0]![1].body as FormData).getAll("model")).toEqual([editModel]);
  expect(getQuotaStatus(h.db, COPILOT_UPSTREAM_ID).used_tokens).toBe(5);

  // Validation & non-multipart rejection
  for (const field of ["model", "prompt", "image"]) {
    const f = editForm();
    f.delete(field);
    expect((await editReq(f)).status).toBe(400);
  }
  for (const [field, val] of [
    ["model", ""],
    ["prompt", new File([PNG_BYTES], "x.bin")],
    ["image", "not-a-file"],
    ["image", new File([], "empty.png")],
    ["stream", "true"],
  ] as const) {
    const f = editForm();
    f.set(field, val);
    expect((await editReq(f)).status).toBe(400);
  }
  const dup = editForm();
  dup.append("model", "dup");
  expect((await editReq(dup)).status).toBe(400);
  for (const ct of [undefined, "application/json", "multipart/form-data; boundary=broken"]) {
    const res = await h.app.request(editPath, {
      method: "POST",
      headers: { Authorization: "Bearer fixture-client", ...(ct ? { "content-type": ct } : {}) },
      body: "private-upload",
    });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("private-upload");
  }

  // Auth, capability, custom rule & IP guards
  for (const token of ["", "wrong", "fixture-internal"]) {
    expect((await editReq(editForm(), token)).status).toBe(401);
  }
  h.copilot([{ id: editModel, supported_endpoints: ["/v1/images/generations"] }]);
  expect((await editReq()).status).toBe(503);
  h.copilot([{ id: editModel, supported_endpoints: [editPath] }]);
  const custom = h.upstream();
  const cKey = createApiKey(
    h.db,
    "Custom",
    createRoutingRule(
      h.db,
      ruleInput({
        allow_conversion: true,
        default_chain: [{ upstream_id: custom.id, model: editModel }],
      }),
    ).id,
  );
  expect((await editReq(editForm(), cKey.key)).status).toBe(400);

  // Upstream error redaction, transport failure & cancellation
  network.mockResolvedValueOnce(
    new Response('{"error":{"message":"fixture-copilot-token secret"}}', {
      status: 403,
      headers: { "content-type": "application/json", location: "https://other.invalid" },
    }),
  );
  const errRes = await editReq();
  expect(errRes.status).toBe(403);
  expect(errRes.headers.get("location")).toBeNull();
  expect(await errRes.text()).not.toContain("fixture-copilot-token");

  network.mockRejectedValueOnce(new Error("fixture-copilot-token"));
  expect((await editReq()).status).toBe(502);
  const controller = new AbortController();
  network.mockImplementationOnce(
    (_u: unknown, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        controller.abort();
      }),
  );
  expect((await editReq(editForm(), "fixture-client", controller.signal)).status).toBe(499);

  // Real loopback HTTP multipart boundary check
  let wireCt = "";
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      wireCt = req.headers.get("content-type") ?? "";
      const f = await req.formData();
      expect(f.get("model")).toBe(editModel);
      return jsonResponse(editResponse);
    },
  });
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => h.app.fetch(req, { remoteAddress: "127.0.0.1" }),
  });
  try {
    network.mockImplementationOnce((_u: unknown, init: RequestInit) =>
      localFetch(upstream.url, init),
    );
    const res = await localFetch(new URL(editPath, proxy.url), {
      method: "POST",
      headers: { Authorization: "Bearer fixture-client" },
      body: editForm(),
    });
    expect(res.status).toBe(200);
    expect(wireCt).toMatch(/^multipart\/form-data; boundary=/);
  } finally {
    await Promise.all([proxy.stop(true), upstream.stop(true)]);
  }
});

test.each([true, false])(
  "/v1/images/edits routes across quota reset when window already advanced=%s",
  async (advanced) => {
    h.copilot([{ id: editModel, supported_endpoints: [editPath] }]);
    const initial = Date.now();
    let now = initial;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    saveQuotaPolicy(
      h.db,
      COPILOT_UPSTREAM_ID,
      quotaPolicy({ next_reset_at: initial + 1000 }),
      initial,
    );
    const oldWindow = getQuotaStatus(h.db, COPILOT_UPSTREAM_ID, initial).window_id;
    h.db.query("UPDATE quota_windows SET charged = 100 WHERE id = ?").run(oldWindow);
    const encoded = new Request("http://localhost", { method: "POST", body: editForm() });
    const contentType = encoded.headers.get("content-type")!;
    const bytes = new Uint8Array(await encoded.arrayBuffer());
    let release!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>((r) => {
      release = r;
    });
    const parsing = new Promise<void>((r) => {
      entered = r;
    });
    const orig = Request.prototype.formData;
    vi.spyOn(Request.prototype, "formData").mockImplementation(function (this: Request) {
      entered();
      return orig.call(this);
    });
    const body = new ReadableStream<Uint8Array>({
      async start(ctrl) {
        ctrl.enqueue(bytes.slice(0, 10));
        await blocked;
        ctrl.enqueue(bytes.slice(10));
        ctrl.close();
      },
    });
    network.mockResolvedValueOnce(jsonResponse(editResponse));
    const pending = h.app.request(
      editPath,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer fixture-client",
          "content-type": contentType,
        },
        body,
      },
      { remoteAddress: "127.0.0.1" },
    );
    try {
      await parsing;
      now = initial + 1001;
      if (advanced)
        expect(getQuotaStatus(h.db, COPILOT_UPSTREAM_ID, now).window_id).not.toBe(oldWindow);
      release();
      expect((await pending).status).toBe(200);
      expect(getQuotaStatus(h.db, COPILOT_UPSTREAM_ID, now)).toMatchObject({
        healthy: true,
        used_tokens: 5,
      });
    } finally {
      release();
    }
  },
);
