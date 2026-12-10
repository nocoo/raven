import { Hono } from "hono";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as composition from "../../src/composition";
import { buildStrategy } from "../../src/composition";
import { runUpstreamDiagnostic } from "../../src/composition/diagnostic";
import { buildContext } from "../../src/core/context";
import { type ClientProtocol, pickStrategy } from "../../src/core/router";
import type { UpstreamFormat } from "../../src/core/routing-types";
import { createProvider } from "../../src/db/providers";
import { forwardError } from "../../src/lib/error";
import { state } from "../../src/lib/state";
import { type LogEvent, logEmitter } from "../../src/util/logger";
import type { ServerSentEvent } from "../../src/util/sse";
import { NOW, providerInput, routingFixture } from "../db/routing-fixture";
import { jsonResponse, messageResponse, upstreamRecord } from "../helpers/routing";

const protocols: [ClientProtocol, UpstreamFormat, string][] = [
  ["anthropic", "anthropic_messages", "/v1/messages"],
  ["openai", "chat_completions", "/chat/completions"],
  ["responses", "responses", "/responses"],
];

afterEach(() => vi.restoreAllMocks());

describe("strategy registry & diagnostic boundary", () => {
  test("builds all copilot/custom 3x3 protocol combinations and rejects invalid decisions", () => {
    for (const kind of ["copilot", "custom"] as const) {
      for (const [source] of protocols) {
        for (const [, format, endpoint] of protocols) {
          const provider = upstreamRecord({
            kind,
            format: kind === "custom" ? format : null,
            models: [{ id: "model", supported_endpoints: [endpoint] }],
          });
          const decision = pickStrategy({
            protocol: source,
            model: "model",
            requestedModel: "auto",
            provider,
            allowConversion: true,
          });
          if (decision.kind !== "ok") throw new Error("Expected ok");
          const s = buildStrategy(decision, { toolCallDebug: false, provider });
          expect(s.name).toBe(decision.name);
          expect(s.adaptStreamError).toBeTypeOf("function");
          expect(s.describeEndLog).toBeTypeOf("function");
        }
      }
    }

    expect(() =>
      buildStrategy(
        { kind: "reject", status: 400, errorType: "protocol_mismatch", message: "mismatch" },
        { toolCallDebug: false, provider: upstreamRecord() },
      ),
    ).toThrow("accepted endpoint decision");
    expect(() =>
      buildStrategy(
        {
          kind: "ok",
          name: "protocol-converted",
          providerId: "p1",
          upstreamProtocol: "openai",
          clientProtocol: "gemini",
          model: "m",
        },
        { toolCallDebug: false, provider: upstreamRecord() },
      ),
    ).toThrow("Gemini requires its Chat conversion strategy");
  });

  test.each([undefined, "prompt-caching-2024-07-31"])(
    "converted Chat reaches Copilot Messages with anthropicBeta=%s",
    async (anthropicBeta) => {
      const model = "Raw.Native-ID";
      const provider = upstreamRecord({
        kind: "copilot",
        format: null,
        models: [{ id: model, supported_endpoints: ["/v1/messages"] }],
      });
      const decision = pickStrategy({
        protocol: "openai",
        model,
        requestedModel: "auto",
        provider,
        allowConversion: true,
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
          provider,
          ...(anthropicBeta ? { anthropicBeta } : {}),
          transport: { fetch: fetcher, allowReplay: false },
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

  test("diagnostic closes an unexpected stream without consuming or charging quota", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const fixture = routingFixture();
    const logs: LogEvent[] = [];
    const listen = (e: LogEvent) => logs.push(e);
    logEmitter.on("log", listen);
    try {
      vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
      const provider = createProvider(fixture.db, providerInput({ format: "chat_completions" }));
      let closed = false;
      const iterator = {
        next: vi.fn<() => Promise<IteratorResult<ServerSentEvent>>>().mockResolvedValue({
          done: false,
          value: { data: "unexpected", event: null, id: null, retry: null },
        }),
        return: vi.fn(async (): Promise<IteratorResult<ServerSentEvent>> => {
          closed = true;
          return { done: true, value: undefined };
        }),
      };
      const realBuild = composition.buildStrategy;
      const dispatch = vi.fn(async () => ({
        kind: "stream" as const,
        chunks: { [Symbol.asyncIterator]: () => iterator },
      }));
      const build = vi
        .spyOn(composition, "buildStrategy")
        .mockImplementation((d, deps) => ({ ...realBuild(d, deps), dispatch }));

      const app = new Hono().post("/test", async (c) => {
        try {
          return c.json(await runUpstreamDiagnostic(c, fixture.db, provider.id, "fixture-model"));
        } catch (e) {
          return forwardError(c, e);
        }
      });
      const res = await app.request("/test", { method: "POST" });
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({
        error: { message: "The diagnostic returned an unexpected stream", type: "error" },
      });
      expect(closed).toBe(true);
      expect(iterator.return).toHaveBeenCalledTimes(1);
      expect(iterator.next).not.toHaveBeenCalled();
      expect(build.mock.calls[0]?.[1]).toMatchObject({
        allowEffortRepair: false,
        transport: { allowReplay: false },
      });
      expect(logs.filter((e) => e.type === "request_end")[0]?.data).toMatchObject({
        status: "error",
        diagnostic: true,
      });
      expect(fixture.db.query("SELECT COUNT(*) AS count FROM quota_settlements").get()).toEqual({
        count: 0,
      });
    } finally {
      logEmitter.off("log", listen);
      fixture.close();
      vi.useRealTimers();
    }
  });
});
