import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dispatch } from "../../src/composition";
import { buildContext } from "../../src/core/context";
import { updateProvider } from "../../src/db/providers";
import { getQuotaStatus, settleQuota } from "../../src/db/quota";
import { forwardError } from "../../src/lib/error";
import { state } from "../../src/lib/state";
import { type LogEvent, logEmitter } from "../../src/util/logger";
import { quotaPolicy } from "../db/routing-fixture";
import {
  chatResponse,
  generationEvents,
  jsonResponse,
  routingHarness,
  sseResponse,
} from "../helpers/routing";

let h: ReturnType<typeof routingHarness>;
let saved: typeof state;
let events: LogEvent[];
const listen = (e: LogEvent) => events.push(e);
const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  h = routingHarness();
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

const chat = { model: "auto", messages: [{ role: "user", content: "hello" }] };
const ends = () => events.filter((e) => e.type === "request_end");

describe("generation composition", () => {
  test("handles protocol rejection, absent routing context, invalid inputs, prepare/upstream errors, and success telemetry", async () => {
    const ant = h.upstream({ format: "anthropic_messages" });
    h.bind(ant.id, "chosen", { allow_conversion: false });
    for (const stream of [false, true]) {
      events = [];
      const r = await h.request("/v1/chat/completions", { ...chat, stream, user: "u1" });
      expect(r.status).toBe(400);
      expect((await r.json()).error.type).toBe("protocol_mismatch");
      expect(ends()[0]?.data).toMatchObject({
        status: "error",
        statusCode: 400,
        stream,
        routing: { requested_model: "auto", resolved_model: "chosen", upstream_id: ant.id },
      });
    }

    // Absent routing context -> 503
    events = [];
    const bare = new Hono().post("/x", async (c) => {
      try {
        return await dispatch(c, buildContext(c, "openai"), { model: "x", messages: [] }, "openai");
      } catch (e) {
        return forwardError(c, e);
      }
    });
    expect((await bare.request("/x", { method: "POST" })).status).toBe(503);
    expect(ends()[0]?.data).toMatchObject({ status: "error", statusCode: 503 });

    // Invalid JSON/model bodies -> 400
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
    const up = h.upstream();
    h.bind(up.id, "Resolved.Raw-ID");
    expect(
      (await h.request("/v1/responses", { model: "auto", input: "n", previous_response_id: "x" }))
        .status,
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
    });

    // Success -> records finalized quota usage & resolved identity
    events = [];
    fetcher.mockResolvedValueOnce(jsonResponse(chatResponse("Resolved.Raw-ID")));
    expect((await h.request("/v1/chat/completions", chat)).status).toBe(200);
    expect(ends()[0]?.data).toMatchObject({
      model: "auto",
      inputTokens: 6,
      outputTokens: 2,
      routing: {
        requested_model: "auto",
        resolved_model: "Resolved.Raw-ID",
        weighted_tokens: 12,
        usage_complete: true,
        accounting_healthy: true,
      },
    });
  });

  test.each(
    [false, true].flatMap((copilot) =>
      [false, true].flatMap((quota) =>
        [false, true].flatMap((stream) =>
          [undefined, false, true].map((includeUsage) => ({
            copilot,
            quota,
            stream,
            includeUsage,
          })),
        ),
      ),
    ),
  )(
    "Chat usage injection: copilot=$copilot quota=$quota stream=$stream opt=$includeUsage",
    async ({ copilot, quota, stream, includeUsage }) => {
      const up = copilot
        ? h.copilot([{ id: "chosen-model", supported_endpoints: ["/chat/completions"] }])
        : h.upstream();
      updateProvider(h.db, up.id, { quota: quota ? quotaPolicy() : null });
      h.bind(up.id);
      const payload = {
        ...chat,
        stream,
        stream_options: { include_usage: includeUsage, extra: "preserved" },
      };
      fetcher.mockImplementationOnce(async (_i, init) => {
        expect(JSON.parse(String(init?.body)).stream_options).toEqual({
          extra: "preserved",
          ...(includeUsage === undefined && !(quota && stream)
            ? {}
            : { include_usage: includeUsage ?? true }),
        });
        return stream ? sseResponse(generationEvents("openai")) : jsonResponse(chatResponse());
      });
      const res = await h.request("/v1/chat/completions", payload);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("pong");
      expect(payload.stream_options.include_usage).toBe(includeUsage);
      expect(ends()[0]?.data?.routing).toMatchObject({ weighted_tokens: 12, usage_complete: true });
    },
  );

  test("translated Chat, fallback control, explicit include_usage=false, and converted Chat downstream usage", async () => {
    // Translated Chat from messages/responses
    for (const copilot of [false, true]) {
      for (const quota of [false, true]) {
        for (const proto of ["messages", "responses"] as const) {
          const up = copilot
            ? h.copilot([{ id: "chosen-model", supported_endpoints: ["/chat/completions"] }])
            : h.upstream();
          updateProvider(h.db, up.id, { quota: quota ? quotaPolicy() : null });
          h.bind(up.id);
          fetcher.mockImplementationOnce(async (_i, init) => {
            expect(JSON.parse(String(init?.body)).stream_options).toEqual(
              quota ? { include_usage: true } : undefined,
            );
            return sseResponse(generationEvents("openai"));
          });
          const res = await h.request(
            `/v1/${proto}`,
            proto === "messages"
              ? { ...chat, stream: true, max_tokens: 32 }
              : { model: "auto", input: "hello", stream: true },
          );
          expect(await res.text()).toContain("pong");
        }
      }
    }

    // Selected fallback controls injection
    for (const quota of [false, true]) {
      events = [];
      const exh = h.upstream({ quota: quotaPolicy({ limit_tokens: 1 }) });
      const sel = h.upstream({ quota: quota ? quotaPolicy() : null });
      const st = getQuotaStatus(h.db, exh.id, Date.now());
      settleQuota(h.db, {
        request_id: `exh-${quota}`,
        attempt_ordinal: 0,
        capture: {
          upstream_id: exh.id,
          window_id: st.window_id,
          multiplier: 1,
          captured_at: Date.now(),
        },
        usage: {
          input_tokens: 1,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          complete: true,
        },
      });
      h.bind(exh.id, "chosen-model", {
        default_chain: [
          { upstream_id: exh.id, model: "chosen-model" },
          { upstream_id: sel.id, model: "chosen-model" },
        ],
      });
      fetcher.mockImplementationOnce(async (_i, init) => {
        expect(JSON.parse(String(init?.body)).stream_options).toEqual(
          quota ? { include_usage: true } : undefined,
        );
        return sseResponse(generationEvents("openai"));
      });
      expect(
        await (await h.request("/v1/chat/completions", { ...chat, stream: true })).text(),
      ).toContain("pong");
      expect(ends()[0]?.data?.routing).toMatchObject({
        upstream_id: sel.id,
        skipped: [{ upstream_id: exh.id, reason: "quota_exhausted" }],
      });
    }

    // Explicit include_usage=false permits incomplete accounting
    events = [];
    const upInc = h.upstream({ quota: quotaPolicy() });
    h.bind(upInc.id);
    fetcher.mockResolvedValueOnce(
      sseResponse(
        generationEvents("openai").map((f) =>
          typeof f === "string" ? f : { ...f, usage: undefined },
        ),
      ),
    );
    expect(
      await (
        await h.request("/v1/chat/completions", {
          ...chat,
          stream: true,
          stream_options: { include_usage: false },
        })
      ).text(),
    ).toContain("pong");
    expect(ends()[0]?.data?.routing).toMatchObject({
      usage_complete: false,
      accounting_healthy: true,
      weighted_tokens: 0,
    });
    expect(getQuotaStatus(h.db, upInc.id, Date.now())).toMatchObject({
      healthy: true,
      usage_complete: false,
    });

    // Converted Chat -> Responses / Messages
    for (const target of ["copilot-responses", "custom-responses", "custom-messages"] as const) {
      for (const quota of [false, true]) {
        for (const includeUsage of [undefined, false, true]) {
          events = [];
          const proto = target === "custom-messages" ? "anthropic" : "responses";
          const up =
            target === "copilot-responses"
              ? h.copilot([{ id: "chosen-model", supported_endpoints: ["/responses"] }])
              : h.upstream({ format: proto === "anthropic" ? "anthropic_messages" : "responses" });
          updateProvider(h.db, up.id, { quota: quota ? quotaPolicy() : null });
          h.bind(up.id);
          fetcher.mockResolvedValueOnce(sseResponse(generationEvents(proto), proto));
          const body = await (
            await h.request("/v1/chat/completions", {
              ...chat,
              stream: true,
              stream_options: { include_usage: includeUsage },
            })
          ).text();
          expect(body).toContain("pong");
          expect(body.includes('"usage":')).toBe(includeUsage ?? quota);
          expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).not.toHaveProperty(
            "stream_options",
          );
        }
      }
    }
  });

  test("quota storage failure emits correlated operational error and preserves generation result", async () => {
    const up = h.upstream();
    h.bind(up.id);
    h.db.exec(
      "CREATE TRIGGER fail_q BEFORE INSERT ON quota_settlements BEGIN SELECT RAISE(ABORT, 'storage failure'); END",
    );
    fetcher.mockResolvedValueOnce(jsonResponse(chatResponse()));
    const res = await h.request("/v1/chat/completions", chat);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(chatResponse());
    expect(ends()[0]?.data?.routing).toMatchObject({
      weighted_tokens: 12,
      accounting_healthy: false,
    });
    const op = events.filter((e) => e.type === "system" && e.level === "error");
    expect(op).toHaveLength(1);
    expect(op[0]).toMatchObject({
      requestId: ends()[0]!.requestId,
      msg: "Quota settlement failed",
      data: { upstreamId: up.id, attemptOrdinal: 0, weightedDebit: 12, error: "storage failure" },
    });
  });
});
