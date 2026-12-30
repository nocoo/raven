import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { state } from "../../src/lib/state";
import {
  DEFAULT_SSE_KEEPALIVE_MS,
  disableRequestIdleTimeout,
  preserveSseConnection,
  resolveSseKeepaliveMs,
} from "../../src/util/keepalive";
import {
  chatResponse,
  generationEvents,
  jsonResponse,
  messageResponse,
  proxyHarness,
  responsesResponse,
  sseResponse,
} from "../helpers/proxy-harness";

describe("keepalive utilities", () => {
  test("resolveSseKeepaliveMs parses 0, clamps positive values to >=1000, and falls back to default", () => {
    expect(resolveSseKeepaliveMs(undefined)).toBe(DEFAULT_SSE_KEEPALIVE_MS);
    expect(resolveSseKeepaliveMs("")).toBe(DEFAULT_SSE_KEEPALIVE_MS);
    expect(resolveSseKeepaliveMs("   ")).toBe(DEFAULT_SSE_KEEPALIVE_MS);
    expect(resolveSseKeepaliveMs("15abc")).toBe(DEFAULT_SSE_KEEPALIVE_MS);
    expect(resolveSseKeepaliveMs("-1")).toBe(DEFAULT_SSE_KEEPALIVE_MS);
    expect(resolveSseKeepaliveMs("0")).toBe(0);
    expect(resolveSseKeepaliveMs(" 0 ")).toBe(0);
    expect(resolveSseKeepaliveMs("5")).toBe(1_000);
    expect(resolveSseKeepaliveMs("999")).toBe(1_000);
    expect(resolveSseKeepaliveMs("1000")).toBe(1_000);
    expect(resolveSseKeepaliveMs("25000")).toBe(25_000);
  });

  test("disableRequestIdleTimeout tolerates non-object or missing callbacks and invokes valid ones", () => {
    expect(() => disableRequestIdleTimeout(undefined)).not.toThrow();
    expect(() => disableRequestIdleTimeout(null)).not.toThrow();
    expect(() => disableRequestIdleTimeout("env")).not.toThrow();
    expect(() => disableRequestIdleTimeout({})).not.toThrow();

    let called = 0;
    disableRequestIdleTimeout({
      disableIdleTimeout: () => {
        called++;
      },
    });
    expect(called).toBe(1);
  });

  test("preserveSseConnection keeps timeout active until explicitly cleared or SSE fallback triggers", async () => {
    const req = new Request("http://127.0.0.1:7024/custom/events", { method: "GET" });
    const calls: Array<{ req: Request; sec: number }> = [];
    const server = {
      timeout(r: Request, sec: number) {
        calls.push({ req: r, sec });
      },
    };

    await preserveSseConnection(
      req,
      server,
      () => new Response("{}", { headers: { "content-type": "application/json" } }),
    );
    expect(calls).toEqual([]);

    await preserveSseConnection(
      req,
      server,
      () =>
        new Response(new ReadableStream(), {
          headers: { "content-type": " Text/Event-Stream ; charset=utf-8" },
        }),
    );
    expect(calls).toEqual([{ req, sec: 0 }]);

    calls.length = 0;
    await preserveSseConnection(req, server, (disableIdleTimeout) => {
      disableIdleTimeout();
      disableIdleTimeout();
      return new Response(new ReadableStream(), {
        headers: { "content-type": "text/event-stream" },
      });
    });
    expect(calls).toEqual([{ req, sec: 0 }]);
  });
});

const realFetch = globalThis.fetch;

describe("preserveSseConnection with createApp admission lifecycle", () => {
  let h: ReturnType<typeof proxyHarness>;
  let saved: typeof state;
  const fetcher = vi.fn<(...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>>();

  beforeEach(() => {
    h = proxyHarness();
    saved = { ...state };
    Object.assign(state, {
      copilotToken: "fixture-token",
      copilotApiBaseUrl: "https://api.enterprise.githubcopilot.com",
      rateLimitSeconds: null,
      stWebSearchEnabled: false,
    });
    h.copilot([
      {
        id: "chosen-model",
        supported_endpoints: ["/chat/completions", "/v1/messages", "/responses"],
      },
      { id: "gemini-4-neon", supported_endpoints: ["/chat/completions"] },
      { id: "microsoft-decision-1", supported_endpoints: ["/v1/systemone"] },
      { id: "gpt-6-luna-decisions", supported_endpoints: ["/v1/decisions"] },
      {
        id: "gpt-image-2.5-flare",
        supported_endpoints: ["/v1/images/generations", "/v1/images/edits"],
      },
    ]);
    fetcher.mockReset();
    vi.stubGlobal("fetch", fetcher);
  });

  afterEach(() => {
    Object.assign(state, saved);
    vi.unstubAllGlobals();
    h.close();
  });

  const dispatchViaPreserve = async (req: Request) => {
    const timeoutCalls: number[] = [];
    const server = {
      timeout(_r: Request, sec: number) {
        timeoutCalls.push(sec);
      },
    };
    const res = await preserveSseConnection(req, server, (disableIdleTimeout) =>
      h.app.fetch(req, { remoteAddress: "127.0.0.1", disableIdleTimeout }),
    );
    return { res, timeoutCalls };
  };

  test("does not clear Bun idleTimeout for unauthenticated, invalid-body, or rejected requests", async () => {
    const unauth = await dispatchViaPreserve(
      new Request("http://127.0.0.1:7024/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "chosen-model", messages: [] }),
      }),
    );
    expect(unauth.res.status).toBe(401);
    expect(unauth.timeoutCalls).toEqual([]);

    const badJson = await dispatchViaPreserve(
      new Request("http://127.0.0.1:7024/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: "Bearer fixture-client",
          "Content-Type": "application/json",
        },
        body: "{bad",
      }),
    );
    expect(badJson.res.status).toBe(400);
    expect(badJson.timeoutCalls).toEqual([]);

    const unknownImg = await dispatchViaPreserve(
      new Request("http://127.0.0.1:7024/v1/images/generations", {
        method: "POST",
        headers: {
          Authorization: "Bearer fixture-client",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model: "unknown-img", prompt: "hi" }),
      }),
    );
    expect(unknownImg.res.status).toBe(503);
    expect(unknownImg.timeoutCalls).toEqual([]);
  });

  test("clears Bun idleTimeout before upstream fetch across all generation routes including systemone, decisions, images, and percent-encoded Gemini", async () => {
    const makeEditForm = () => {
      const form = new FormData();
      form.append("model", "gpt-image-2.5-flare");
      form.append("prompt", "refine");
      form.append(
        "image[]",
        new File([new Uint8Array([1, 2, 3])], "ref.png", { type: "image/png" }),
      );
      return form;
    };

    const cases: Array<{
      name: string;
      req: () => Request;
      upstream: () => Response;
    }> = [
      {
        name: "openai /v1/chat/completions",
        req: () =>
          new Request("http://127.0.0.1:7024/v1/chat/completions", {
            method: "POST",
            headers: {
              Authorization: "Bearer fixture-client",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: "chosen-model",
              messages: [{ role: "user", content: "hi" }],
            }),
          }),
        upstream: () => jsonResponse(chatResponse()),
      },
      {
        name: "openai /chat/completions",
        req: () =>
          new Request("http://127.0.0.1:7024/chat/completions", {
            method: "POST",
            headers: {
              Authorization: "Bearer fixture-client",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: "chosen-model",
              messages: [{ role: "user", content: "hi" }],
            }),
          }),
        upstream: () => jsonResponse(chatResponse()),
      },
      {
        name: "anthropic /v1/messages",
        req: () =>
          new Request("http://127.0.0.1:7024/v1/messages", {
            method: "POST",
            headers: {
              Authorization: "Bearer fixture-client",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: "chosen-model",
              max_tokens: 16,
              messages: [{ role: "user", content: "hi" }],
            }),
          }),
        upstream: () => jsonResponse(messageResponse()),
      },
      {
        name: "responses /v1/responses",
        req: () =>
          new Request("http://127.0.0.1:7024/v1/responses", {
            method: "POST",
            headers: {
              Authorization: "Bearer fixture-client",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ model: "chosen-model", input: "hi" }),
          }),
        upstream: () => jsonResponse(responsesResponse()),
      },
      {
        name: "systemone /v1/systemone",
        req: () =>
          new Request("http://127.0.0.1:7024/v1/systemone", {
            method: "POST",
            headers: {
              Authorization: "Bearer fixture-client",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: "microsoft-decision-1",
              state: "ok",
              questions: { q: { type: "choice" } },
            }),
          }),
        upstream: () => jsonResponse({ model: "microsoft-decision-1", answers: {} }),
      },
      {
        name: "decisions /v1/decisions",
        req: () =>
          new Request("http://127.0.0.1:7024/v1/decisions", {
            method: "POST",
            headers: {
              Authorization: "Bearer fixture-client",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: "gpt-6-luna-decisions",
              input: "ok",
              questions: [{ name: "q", type: "choice" }],
            }),
          }),
        upstream: () => jsonResponse({ model: "gpt-6-luna-decisions", answers: [] }),
      },
      {
        name: "images /v1/images/generations",
        req: () =>
          new Request("http://127.0.0.1:7024/v1/images/generations", {
            method: "POST",
            headers: {
              Authorization: "Bearer fixture-client",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ model: "gpt-image-2.5-flare", prompt: "hi" }),
          }),
        upstream: () => jsonResponse({ data: [{ b64_json: "AQID" }] }),
      },
      {
        name: "images /v1/images/edits",
        req: () =>
          new Request("http://127.0.0.1:7024/v1/images/edits", {
            method: "POST",
            headers: { Authorization: "Bearer fixture-client" },
            body: makeEditForm(),
          }),
        upstream: () => jsonResponse({ data: [{ b64_json: "AQID" }] }),
      },
      {
        name: "gemini literal :generateContent",
        req: () =>
          new Request("http://127.0.0.1:7024/v1beta/models/gemini-4-neon:generateContent", {
            method: "POST",
            headers: {
              Authorization: "Bearer fixture-client",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
          }),
        upstream: () => jsonResponse(chatResponse("gemini-4-neon")),
      },
      {
        name: "gemini percent-encoded %3AstreamGenerateContent",
        req: () =>
          new Request(
            "http://127.0.0.1:7024/v1beta/models/gemini-4-neon%3AstreamGenerateContent?alt=sse",
            {
              method: "POST",
              headers: {
                Authorization: "Bearer fixture-client",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
            },
          ),
        upstream: () => sseResponse(generationEvents("openai", "gemini-4-neon"), "openai"),
      },
    ];

    for (const entry of cases) {
      let clearedBeforeUpstream = false;
      const timeoutCalls: number[] = [];
      const server = {
        timeout(_r: Request, sec: number) {
          timeoutCalls.push(sec);
        },
      };
      fetcher.mockImplementationOnce(async () => {
        clearedBeforeUpstream = timeoutCalls.length === 1 && timeoutCalls[0] === 0;
        return entry.upstream();
      });
      const req = entry.req();
      const res = await preserveSseConnection(req, server, (disableIdleTimeout) =>
        h.app.fetch(req, { remoteAddress: "127.0.0.1", disableIdleTimeout }),
      );
      await res.text();
      expect(res.status, entry.name).toBe(200);
      expect(clearedBeforeUpstream, `${entry.name} cleared before upstream fetch`).toBe(true);
      expect(timeoutCalls, entry.name).toEqual([0]);
    }
  });

  test("wires preserveSseConnection cleanly through real Bun.serve HTTP loopback", async () => {
    fetcher.mockResolvedValueOnce(sseResponse(generationEvents("openai"), "openai"));
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 255,
      fetch(req, server) {
        return preserveSseConnection(req, server, (disableIdleTimeout) =>
          h.app.fetch(req, {
            remoteAddress: server.requestIP(req)?.address ?? null,
            disableIdleTimeout,
          }),
        );
      },
    });
    try {
      const res = await realFetch(`${srv.url}v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: "Bearer fixture-client",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "chosen-model",
          stream: true,
          messages: [{ role: "user", content: "hi" }],
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("data: [DONE]");
    } finally {
      srv.stop(true);
    }
  });
});
