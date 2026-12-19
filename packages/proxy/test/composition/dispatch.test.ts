import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { state } from "../../src/lib/state";
import { type LogEvent, logEmitter } from "../../src/util/logger";
import {
  chatResponse,
  generationEvents,
  jsonResponse,
  proxyHarness,
  sseResponse,
} from "../helpers/proxy-harness";

let h: ReturnType<typeof proxyHarness>;
let saved: typeof state;
let events: LogEvent[];
const listen = (e: LogEvent) => events.push(e);
const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  h = proxyHarness();
  saved = { ...state };
  Object.assign(state, {
    copilotToken: "fixture-token",
    rateLimitSeconds: null,
    stWebSearchEnabled: false,
  });
  events = [];
  logEmitter.on("log", listen);
  fetcher.mockReset().mockRejectedValue(new Error("Unexpected upstream request"));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  logEmitter.off("log", listen);
  Object.assign(state, saved);
  vi.unstubAllGlobals();
  h.close();
});

const chat = { model: "chosen-model", messages: [{ role: "user", content: "hello" }] };
const ends = () => events.filter((e) => e.type === "request_end");

describe("generation composition", () => {
  test("handles invalid inputs, prepare/upstream errors, and success telemetry", async () => {
    for (const body of ["{", "null", "{}", '{"model":" "}']) {
      events = [];
      const r = await h.app.request("/v1/chat/completions", {
        method: "POST",
        headers: { authorization: "Bearer fixture-client", "content-type": "application/json" },
        body,
      });
      expect(r.status).toBe(400);
      expect(ends()).toHaveLength(1);
    }

    // Converter prepare error -> 400 without upstream send
    events = [];
    h.copilot([{ id: "Resolved.Raw-ID", supported_endpoints: ["/chat/completions"] }]);
    expect(
      (
        await h.request("/v1/responses", {
          model: "Resolved.Raw-ID",
          input: "n",
          previous_response_id: "x",
        })
      ).status,
    ).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();

    // Upstream 503 -> logged with upstreamStatus
    events = [];
    fetcher.mockResolvedValueOnce(jsonResponse({ error: { message: "down" } }, 503));
    expect((await h.request("/v1/chat/completions", chat)).status).toBe(503);
    expect(ends()[0]?.data).toMatchObject({
      status: "error",
      statusCode: 503,
      upstreamStatus: 503,
      upstream: "copilot",
    });

    // Success -> records model & token usage
    events = [];
    fetcher.mockResolvedValueOnce(jsonResponse(chatResponse("Resolved.Raw-ID")));
    expect(
      (await h.request("/v1/chat/completions", { ...chat, model: "Resolved.Raw-ID" })).status,
    ).toBe(200);
    expect(ends()[0]?.data).toMatchObject({
      model: "Resolved.Raw-ID",
      resolvedModel: "Resolved.Raw-ID",
      upstream: "copilot",
      upstreamFormat: "openai",
      inputTokens: 6,
      outputTokens: 2,
    });
  });

  test.each(
    [false, true].flatMap((stream) =>
      [undefined, false, true].map((includeUsage) => ({
        stream,
        includeUsage,
      })),
    ),
  )(
    "Chat usage injection preserves client stream_options: stream=$stream opt=$includeUsage",
    async ({ stream, includeUsage }) => {
      h.copilot([{ id: "chosen-model", supported_endpoints: ["/chat/completions"] }]);
      const payload = {
        ...chat,
        stream,
        stream_options: { include_usage: includeUsage, extra: "preserved" },
      };
      fetcher.mockImplementationOnce((async (_i: URL | RequestInfo, init?: RequestInit) => {
        expect(JSON.parse(String(init?.body)).stream_options).toEqual({
          extra: "preserved",
          ...(includeUsage === undefined ? {} : { include_usage: includeUsage }),
        });
        return stream ? sseResponse(generationEvents("openai")) : jsonResponse(chatResponse());
      }) as typeof fetch);
      const res = await h.request("/v1/chat/completions", payload);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("pong");
      expect(payload.stream_options.include_usage).toBe(includeUsage);
    },
  );

  test("translated Chat and converted Chat -> Responses / Messages handle stream usage", async () => {
    h.copilot([{ id: "chosen-model", supported_endpoints: ["/chat/completions"] }]);
    for (const proto of ["messages", "responses"] as const) {
      fetcher.mockImplementationOnce((async (_i: URL | RequestInfo, init?: RequestInit) => {
        expect(JSON.parse(String(init?.body)).stream_options).toBeUndefined();
        return sseResponse(generationEvents("openai"));
      }) as typeof fetch);
      const res = await h.request(
        `/v1/${proto}`,
        proto === "messages"
          ? { ...chat, stream: true, max_tokens: 32 }
          : { model: "chosen-model", input: "hello", stream: true },
      );
      expect(await res.text()).toContain("pong");
    }

    for (const endpoint of ["/responses", "/v1/messages"] as const) {
      for (const includeUsage of [undefined, false, true]) {
        const proto = endpoint === "/v1/messages" ? "anthropic" : "responses";
        h.copilot([{ id: "chosen-model", supported_endpoints: [endpoint] }]);
        fetcher.mockResolvedValueOnce(sseResponse(generationEvents(proto), proto));
        const body = await (
          await h.request("/v1/chat/completions", {
            ...chat,
            stream: true,
            stream_options: { include_usage: includeUsage },
          })
        ).text();
        expect(body).toContain("pong");
        expect(body.includes('"usage":')).toBe(Boolean(includeUsage));
        expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).not.toHaveProperty(
          "stream_options",
        );
      }
    }
  });
});
