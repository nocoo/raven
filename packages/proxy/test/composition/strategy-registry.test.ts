import { Hono } from "hono";
import { afterEach, describe, expect, test, vi } from "bun:test";
import { buildStrategy } from "../../src/composition";
import { buildContext } from "../../src/core/context";
import { type ClientProtocol, pickStrategy } from "../../src/core/router";
import { state } from "../../src/lib/state";
import { jsonResponse, messageResponse } from "../helpers/proxy-harness";

const protocols: [ClientProtocol, string][] = [
  ["anthropic", "/v1/messages"],
  ["openai", "/chat/completions"],
  ["responses", "/responses"],
];

afterEach(() => vi.restoreAllMocks());

describe("strategy registry", () => {
  test("builds all 3x3 Copilot protocol combinations and rejects invalid decisions", () => {
    for (const [source] of protocols) {
      for (const [, endpoint] of protocols) {
        const models = [{ id: "model", supported_endpoints: [endpoint] }];
        const decision = pickStrategy({
          protocol: source,
          model: "model",
          models,
        });
        if (decision.kind !== "ok") throw new Error("Expected ok");
        const s = buildStrategy(decision, { toolCallDebug: false, models });
        expect(s.name).toBe(decision.name);
        expect(s.adaptStreamError).toBeTypeOf("function");
        expect(s.describeEndLog).toBeTypeOf("function");
      }
    }

    expect(() =>
      buildStrategy(
        { kind: "reject", status: 400, errorType: "protocol_mismatch", message: "mismatch" },
        { toolCallDebug: false },
      ),
    ).toThrow("accepted endpoint decision");
    expect(() =>
      buildStrategy(
        {
          kind: "ok",
          name: "protocol-converted",
          upstreamProtocol: "openai",
          clientProtocol: "gemini",
          model: "m",
        },
        { toolCallDebug: false },
      ),
    ).toThrow("Gemini requires its Chat conversion strategy");
  });

  test.each([undefined, "prompt-caching-2024-07-31"])(
    "converted Chat reaches Copilot Messages with anthropicBeta=%s",
    async (anthropicBeta) => {
      const model = "Raw.Native-ID";
      const models = [{ id: model, supported_endpoints: ["/v1/messages"] }];
      const decision = pickStrategy({
        protocol: "openai",
        model,
        models,
      });
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse(messageResponse(model)));
      const saved = { tok: state.copilotToken, url: state.copilotApiBaseUrl };
      state.copilotToken = "fixture-token";
      state.copilotApiBaseUrl = "https://copilot.invalid";
      try {
        const s = buildStrategy(decision, {
          toolCallDebug: false,
          models,
          ...(anthropicBeta ? { anthropicBeta } : {}),
          transport: { fetch: fetcher as unknown as typeof fetch, allowReplay: false },
        });
        const signal = new AbortController().signal;
        const app = new Hono().post("/chat", async (c) => {
          const ctx = buildContext(c, "openai");
          ctx.signal = signal;
          const wire = s.prepare(
            { model, stream: false, messages: [{ role: "user", content: "hello" }] },
            ctx,
          );
          const result = await s.dispatch(wire, ctx);
          if (result.kind !== "json") throw new Error("Expected json");
          return Response.json(s.adaptJson(result.body, wire, ctx));
        });
        const res = await app.request("/chat", { method: "POST" });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({
          model,
          choices: [{ message: { role: "assistant", content: "pong" } }],
        });
        expect(fetcher.mock.calls[0]?.[0]).toBe("https://copilot.invalid/v1/messages");
        expect(fetcher.mock.calls[0]?.[1]?.signal).toBe(signal);
        const h = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
        expect([h.get("authorization"), h.get("anthropic-beta"), h.get("x-initiator")]).toEqual([
          "Bearer fixture-token",
          anthropicBeta ?? null,
          "user",
        ]);
      } finally {
        state.copilotToken = saved.tok;
        state.copilotApiBaseUrl = saved.url;
      }
    },
  );
});
