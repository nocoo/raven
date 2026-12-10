import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  accountedFetch,
  type AttemptUsage,
  observeModelFetch,
  resolveRouting,
} from "../../src/composition/routing";
import { buildContext } from "../../src/core/context";
import { COPILOT_RULE_ID, type QuotaCapture } from "../../src/core/routing-types";
import { createProvider, updateProvider } from "../../src/db/providers";
import * as quota from "../../src/db/quota";
import { updateRoutingRule } from "../../src/db/routing-rules";
import { NOW, providerInput, quotaPolicy, routingFixture, ruleInput } from "../db/routing-fixture";

const fakeFetch = (cb: (i: string | URL | Request, init?: RequestInit) => Promise<Response>) =>
  Object.assign(cb, { preconnect: () => undefined }) as typeof fetch;

describe("model HTTP attempt observation", () => {
  test("retains HTTP response metadata, assigns ordinals, handles SSE/JSON/errors/malformed/empty bodies", async () => {
    const calls: AttemptUsage[] = [];
    const obs = observeModelFetch(
      "openai",
      (e) => calls.push(e),
      fakeFetch(async (_i, init) => {
        expect(init?.method).toBe("POST");
        return new Response('{"usage":{"prompt_tokens":10,"completion_tokens":2}}', {
          status: 201,
          statusText: "Created",
          headers: { "x-request-id": "id" },
        });
      }),
    );
    for (let i = 0; i < 2; i++) {
      const r = await obs("https://fixture.invalid", { method: "POST", body: "{}" });
      expect([r.status, r.statusText, r.headers.get("x-request-id")]).toEqual([
        201,
        "Created",
        "id",
      ]);
      expect(await r.json()).toEqual({ usage: { prompt_tokens: 10, completion_tokens: 2 } });
    }
    expect(calls.map((c) => c.attempt_ordinal)).toEqual([0, 1]);
    expect(calls[0]?.usage.complete).toBe(true);
    obs.preconnect("https://fixture.invalid");

    // SSE selected by header or request body
    for (const source of ["header", "request"] as const) {
      const c2: AttemptUsage[] = [];
      const raw = 'data: {"usage":{"prompt_tokens":2,"completion_tokens":3}}\n\ndata: [DONE]\n\n';
      const o2 = observeModelFetch(
        "openai",
        (e) => c2.push(e),
        fakeFetch(
          async () =>
            new Response(raw, {
              headers: source === "header" ? { "content-type": "text/event-stream" } : {},
            }),
        ),
      );
      expect(
        await (
          await o2("https://fixture.invalid", {
            body: source === "request" ? '{"stream":true}' : "invalid",
          })
        ).text(),
      ).toBe(raw);
      expect(c2[0]?.usage).toMatchObject({ input_tokens: 2, output_tokens: 3, complete: true });
    }

    // JSON error / success on streaming request, malformed request body, empty 204, network error
    for (const ct of [
      "application/json",
      "application/problem+json; charset=utf-8",
      "text/plain",
    ]) {
      const c3: AttemptUsage[] = [];
      const raw = '{"error":{"message":"rate"},"usage":{"prompt_tokens":20,"completion_tokens":3}}';
      const o3 = observeModelFetch(
        "openai",
        (e) => c3.push(e),
        fakeFetch(async () => new Response(raw, { status: 429, headers: { "content-type": ct } })),
      );
      const r3 = await o3("https://fixture.invalid", { body: '{"stream":true}' });
      expect(r3.status).toBe(429);
      expect(await r3.text()).toBe(raw);
      expect(c3[0]?.usage).toMatchObject({ input_tokens: 20, output_tokens: 3, complete: true });
    }
    const cJson: AttemptUsage[] = [];
    const oJson = observeModelFetch(
      "openai",
      (e) => cJson.push(e),
      fakeFetch(async () => Response.json({ usage: { prompt_tokens: 7, completion_tokens: 2 } })),
    );
    await (await oJson("https://fixture.invalid", { body: '{"stream":' })).json();
    expect(cJson[0]?.usage).toMatchObject({ input_tokens: 7, output_tokens: 2, complete: true });

    const cEmpty: AttemptUsage[] = [];
    const empty = new Response(null, { status: 204 });
    const oEmpty = observeModelFetch(
      "responses",
      (e) => cEmpty.push(e),
      fakeFetch(async () => empty),
    );
    expect(await oEmpty("https://fixture.invalid")).toBe(empty);
    expect(cEmpty[0]?.usage.complete).toBe(false);

    const cNet: AttemptUsage[] = [];
    const boom = new Error("connection closed");
    const oNet = observeModelFetch(
      "openai",
      (e) => cNet.push(e),
      fakeFetch(async () => {
        throw boom;
      }),
    );
    await expect(oNet("https://fixture.invalid")).rejects.toBe(boom);
    expect(cNet[0]?.usage.usage_present).toBe(false);
  });

  test("handles cancelled streams, post-EOF release with pending read, and receiver errors", async () => {
    // Mid-stream cancel
    const c1: AttemptUsage[] = [];
    let cancelled1: unknown;
    let sent = false;
    const o1 = observeModelFetch(
      "openai",
      (e) => c1.push(e),
      fakeFetch(
        async () =>
          new Response(
            new ReadableStream({
              pull(ctrl) {
                if (!sent) {
                  sent = true;
                  ctrl.enqueue(
                    new TextEncoder().encode(
                      'data: {"usage":{"prompt_tokens":20,"completion_tokens":1}}\n\n',
                    ),
                  );
                }
              },
              cancel: (r) => {
                cancelled1 = r;
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      ),
    );
    const reader1 = (await o1("https://fixture.invalid")).body!.getReader();
    await reader1.read();
    await reader1.cancel("client disconnected");
    expect(cancelled1).toBe("client disconnected");
    expect(c1[0]?.usage).toMatchObject({ input_tokens: 20, complete: false });

    // Normal release after semantic EOF with pending read
    const c2: AttemptUsage[] = [];
    const raw = 'data: {"usage":{"prompt_tokens":20,"completion_tokens":3}}\n\ndata: [DONE]\n\n';
    let cancelled2: unknown;
    const orig2 = new Response(
      new ReadableStream({
        start: (ctrl) => ctrl.enqueue(new TextEncoder().encode(raw)),
        cancel: (r) => {
          cancelled2 = r;
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
    const o2 = observeModelFetch(
      "openai",
      (e) => c2.push(e),
      fakeFetch(async () => orig2),
    );
    const reader2 = (await o2("https://fixture.invalid")).body!.getReader();
    expect(new TextDecoder().decode((await reader2.read()).value)).toBe(raw);
    const pending = reader2.read();
    await reader2.cancel("protocol finished");
    expect(await pending).toEqual({ done: true, value: undefined });
    expect(cancelled2).toBe("protocol finished");
    expect(c2[0]?.usage).toMatchObject({ input_tokens: 20, output_tokens: 3, complete: true });
    expect(orig2.body!.locked).toBe(false);

    // Receiver stream error
    const c3: AttemptUsage[] = [];
    const fail = new Error("stream interrupted");
    const o3 = observeModelFetch(
      "responses",
      (e) => c3.push(e),
      fakeFetch(async () => new Response(new ReadableStream({ pull: (ctrl) => ctrl.error(fail) }))),
    );
    await expect((await o3("https://fixture.invalid")).text()).rejects.toBe(fail);
    expect(c3).toHaveLength(1);
    expect(c3[0]?.usage.complete).toBe(false);
  });
});

describe("routing accounting admission", () => {
  let fixture: ReturnType<typeof routingFixture>;
  const usage = {
    input_tokens: 10,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    output_tokens: 2,
    complete: true,
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    fixture = routingFixture();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected upstream request"));
  });
  afterEach(() => {
    fixture.close();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const capture = (upstreamId: string): QuotaCapture => {
    const s = quota.getQuotaStatus(fixture.db, upstreamId, NOW);
    return {
      upstream_id: upstreamId,
      window_id: s.window_id,
      multiplier: s.multiplier,
      captured_at: NOW,
    };
  };
  const admitApp = () =>
    new Hono().get("/admit", (c) => {
      c.set("routingDb", fixture.db);
      c.set("ruleId", COPILOT_RULE_ID);
      const ctx = buildContext(c, "openai");
      return c.json({ selected: resolveRouting(c, ctx, "auto"), admittedAt: ctx.admittedAt });
    });

  test("recovers retained debits once per candidate and skips exhausted upstream; disabled quota still admits", async () => {
    const up = createProvider(
      fixture.db,
      providerInput({ quota: quotaPolicy({ limit_tokens: 12 }) }),
    );
    const term = createProvider(fixture.db, providerInput({ name: "Terminal" }));
    updateRoutingRule(
      fixture.db,
      COPILOT_RULE_ID,
      ruleInput({
        default_chain: [
          { upstream_id: up.id, model: "first" },
          { upstream_id: up.id, model: "second" },
          { upstream_id: term.id, model: "terminal" },
        ],
      }),
    );
    const retained = { request_id: "retained", attempt_ordinal: 0, capture: capture(up.id), usage };
    fixture.db.exec(
      "CREATE TRIGGER fail_s BEFORE INSERT ON quota_settlements BEGIN SELECT RAISE(ABORT, 'fail'); END",
    );
    expect(quota.settleQuota(fixture.db, retained).committed).toBe(false);
    fixture.db.exec("DROP TRIGGER fail_s");
    const recSpy = vi.spyOn(quota, "recoverQuotaSettlements");
    const stSpy = vi.spyOn(quota, "getQuotaStatus");

    const res = await admitApp().request("/admit");
    expect(await res.json()).toMatchObject({
      admittedAt: NOW,
      selected: {
        upstream: { id: term.id },
        resolved_model: "terminal",
        skipped: [
          { upstream_id: up.id, reason: "quota_exhausted" },
          { upstream_id: up.id, reason: "quota_exhausted" },
        ],
      },
    });
    expect(recSpy.mock.calls.map((c) => c[1])).toEqual([up.id, term.id]);
    expect(stSpy.mock.calls.map((c) => c[1])).toEqual([up.id, term.id]);

    // Disabled quota still attempts recovery while admitting
    const up2 = createProvider(fixture.db, providerInput({ name: "Dis", quota: quotaPolicy() }));
    updateRoutingRule(
      fixture.db,
      COPILOT_RULE_ID,
      ruleInput({ default_chain: [{ upstream_id: up2.id, model: "m" }] }),
    );
    const ret2 = { request_id: "ret2", attempt_ordinal: 0, capture: capture(up2.id), usage };
    fixture.db.exec(
      "CREATE TRIGGER fail_s2 BEFORE INSERT ON quota_settlements BEGIN SELECT RAISE(ABORT, 'fail'); END",
    );
    quota.settleQuota(fixture.db, ret2);
    updateProvider(fixture.db, up2.id, { quota: null });
    expect(await (await admitApp().request("/admit")).json()).toMatchObject({
      selected: { upstream: { id: up2.id }, quota: { window_id: null }, skipped: [] },
    });
    expect(quota.getQuotaStatus(fixture.db, up2.id, NOW).healthy).toBe(false);
    fixture.db.exec("DROP TRIGGER fail_s2");
    expect(quota.recoverQuotaSettlements(fixture.db, up2.id)).toBe(true);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test("accountedFetch deduplicates committed attempts and fails closed without routing capture", async () => {
    const up = createProvider(fixture.db, providerInput({ quota: quotaPolicy() }));
    updateRoutingRule(
      fixture.db,
      COPILOT_RULE_ID,
      ruleInput({ default_chain: [{ upstream_id: up.id, model: "m" }] }),
    );
    const raw = { usage: { prompt_tokens: 10, completion_tokens: 2 } };

    for (const telemetry of [true, false]) {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(Response.json(raw));
      const app = new Hono().get("/attempt", async (c) => {
        c.set("routingDb", fixture.db);
        c.set("ruleId", COPILOT_RULE_ID);
        const ctx = buildContext(c, "openai");
        const selected = resolveRouting(c, ctx, "auto");
        quota.settleQuota(fixture.db, {
          request_id: ctx.requestId,
          attempt_ordinal: 0,
          capture: selected.quota,
          usage,
        });
        ctx.quotaUsage!.weighted_tokens = 12;
        if (!telemetry) delete ctx.quotaUsage;
        const obs = accountedFetch(c, ctx, "openai");
        expect(
          await (await obs("https://fixture.invalid", { method: "POST", body: "{}" })).json(),
        ).toEqual(raw);
        expect(ctx.quotaUsage?.weighted_tokens).toBe(telemetry ? 12 : undefined);
        return c.json({ ok: true });
      });
      expect((await app.request("/attempt")).status).toBe(200);
    }
    expect(fixture.db.query("SELECT COUNT(*) AS count FROM quota_settlements").get()).toEqual({
      count: 2,
    });

    const missingApp = new Hono().get("/missing", (c) => {
      c.set("routingDb", fixture.db);
      expect(() => accountedFetch(c, buildContext(c, "openai"), "openai")).toThrow(
        "Missing routing quota capture on accounted request context",
      );
      return c.json({ ok: true });
    });
    expect((await missingApp.request("/missing")).status).toBe(200);
  });
});
