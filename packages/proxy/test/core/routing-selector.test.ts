import { describe, expect, test } from "vitest";
import { getRoutingChain, selectRoutingTarget } from "../../src/core/routing-selector.ts";
import {
  type QuotaStatus,
  RoutingError,
  type RoutingSelectionInput,
  type UpstreamRecord,
} from "../../src/core/routing-types.ts";
import { NOW, quotaPolicy } from "../db/routing-fixture.ts";

const upstream = (id: string, limited = false): UpstreamRecord => ({
  id,
  name: id,
  kind: "custom",
  base_url: "https://fixture.invalid",
  api_key: "fixture-only",
  format: "responses",
  is_enabled: true,
  supports_reasoning: false,
  auth_style: null,
  use_socks5: null,
  manual_models: [],
  models: [],
  last_refreshed_at: null,
  last_refresh_error: null,
  quota: limited ? quotaPolicy() : null,
  created_at: NOW,
  updated_at: NOW,
});

const status = (used_tokens = 0): QuotaStatus => ({
  window_id: "window",
  starts_at: NOW,
  ends_at: NOW + 3600000,
  used_tokens,
  remaining_tokens: Math.max(0, 100 - used_tokens),
  limit_tokens: 100,
  multiplier: 0.5,
  healthy: true,
  usage_complete: true,
});

const makeInput = (): RoutingSelectionInput => ({
  rule: {
    id: "rule",
    name: "Rule",
    allow_conversion: false,
    is_builtin: false,
    mode: "all_day",
    periods: [],
    default_chain: [
      { upstream_id: "first", model: "first-configured" },
      { upstream_id: "last", model: "terminal-configured" },
    ],
    created_at: NOW,
    updated_at: NOW,
  },
  now: NOW,
  requested_model: "auto",
  upstreams: [upstream("first", true), upstream("last")],
  quota_status: new Map([["first", status()]]),
});

describe("pure key/time/quota target selection", () => {
  test("auto substitution, explicit raw passthrough, exhaustion fallback, terminal quota 429, and snapshot isolation", () => {
    const snap = makeInput();
    const selected = selectRoutingTarget(snap);
    expect(selected).toMatchObject({
      rule_id: "rule",
      period_id: null,
      upstream: { id: "first" },
      requested_model: "auto",
      resolved_model: "first-configured",
      allow_conversion: false,
      quota: { window_id: "window", multiplier: 0.5, captured_at: NOW },
    });
    for (const model of ["raw/not-in-catalog", "AUTO", " auto", "Auto"]) {
      expect(selectRoutingTarget({ ...snap, requested_model: model })).toMatchObject({
        upstream: { id: "first" },
        resolved_model: model,
      });
    }

    // Exhaustion skips to fallback; 99.5 stays on first; all exhausted -> 429
    expect(
      selectRoutingTarget({ ...snap, quota_status: new Map([["first", status(100)]]) }),
    ).toMatchObject({
      upstream: { id: "last" },
      resolved_model: "terminal-configured",
      skipped: [{ upstream_id: "first", reason: "quota_exhausted" }],
      quota: { window_id: null, multiplier: 1 },
    });
    expect(
      selectRoutingTarget({ ...snap, quota_status: new Map([["first", status(99.5)]]) }).upstream
        .id,
    ).toBe("first");
    expect(() =>
      selectRoutingTarget({
        ...snap,
        upstreams: [upstream("first", true), upstream("last", true), upstream("builtin:copilot")],
        quota_status: new Map([
          ["first", status(100)],
          ["last", status(150)],
        ]),
      }),
    ).toThrow(expect.objectContaining({ status: 429, type: "quota_exhausted" }));

    // Mutating caller inputs does not affect previously returned snapshot
    snap.rule!.id = "new-binding";
    snap.rule!.default_chain[0]!.model = "edited-model";
    snap.upstreams[0]!.api_key = "edited-fixture";
    snap.upstreams[0]!.quota!.limit_tokens = 1;
    snap.quota_status = new Map([
      ["first", { ...status(), window_id: "new-window", multiplier: 2 }],
    ]);
    expect(selected).toMatchObject({
      rule_id: "rule",
      resolved_model: "first-configured",
      upstream: { api_key: "fixture-only", quota: { limit_tokens: 100 } },
      quota: { window_id: "window", multiplier: 0.5 },
    });
    expect(selectRoutingTarget(snap)).toMatchObject({
      rule_id: "new-binding",
      resolved_model: "edited-model",
      quota: { window_id: "new-window", multiplier: 2 },
    });
  });

  test("selects daily/weekly period chains, half-open boundaries, overnight rollover, and default gaps", () => {
    const snap = makeInput();
    snap.rule = {
      ...snap.rule!,
      mode: "daily",
      periods: [
        {
          id: "p1",
          start_minute: 0,
          end_minute: 30,
          targets: [{ upstream_id: "last", model: "pm" }],
        },
        {
          id: "p2",
          start_minute: 30,
          end_minute: 60,
          targets: [{ upstream_id: "last", model: "pm" }],
        },
      ],
    };
    expect(selectRoutingTarget(snap)).toMatchObject({
      period_id: "p1",
      resolved_model: "pm",
      upstream: { id: "last" },
    });
    expect(selectRoutingTarget({ ...snap, now: NOW + 30 * 60000 }).period_id).toBe("p2");
    expect(selectRoutingTarget({ ...snap, now: NOW + 60 * 60000 })).toMatchObject({
      period_id: null,
      upstream: { id: "first" },
    });

    snap.rule = {
      ...snap.rule,
      mode: "weekly",
      periods: [
        {
          id: "sun",
          start_minute: 10020,
          end_minute: 30,
          targets: [{ upstream_id: "last", model: "night" }],
        },
      ],
    };
    expect(selectRoutingTarget(snap).period_id).toBe("sun");
    expect(selectRoutingTarget({ ...snap, now: NOW - 30 * 60000 }).period_id).toBe("sun");
  });

  test("fails closed on unavailable quota accounting, missing/disabled upstreams, and corrupt config; admits soft incomplete/disabled quotas", () => {
    for (const quota of [
      undefined,
      { ...status(), healthy: false },
      { ...status(200), healthy: false },
      { ...status(), window_id: null },
      { ...status(), used_tokens: Number.NaN },
      { ...status(), used_tokens: -1 },
      { ...status(), multiplier: 0 },
      { ...status(), multiplier: Number.POSITIVE_INFINITY },
    ]) {
      const snap = makeInput();
      snap.quota_status = quota ? new Map([["first", quota]]) : new Map();
      expect(() => selectRoutingTarget(snap)).toThrow(
        expect.objectContaining({ status: 503, type: "quota_accounting_unavailable" }),
      );
    }

    // Soft incomplete usage & disabled quota ignore ledger health
    const ok = makeInput();
    ok.quota_status = new Map([["first", { ...status(), usage_complete: false }]]);
    expect(selectRoutingTarget(ok).upstream.id).toBe("first");
    ok.upstreams[0]!.quota = null;
    ok.quota_status = new Map([["first", { ...status(), healthy: false }]]);
    expect(selectRoutingTarget(ok)).toMatchObject({
      upstream: { id: "first" },
      quota: { window_id: null, multiplier: 1 },
    });

    // Missing / disabled upstreams -> config error (unless skipped by quota)
    const dis = makeInput();
    expect(() => selectRoutingTarget({ ...dis, upstreams: [upstream("last")] })).toThrow(
      expect.objectContaining({ type: "routing_configuration_error" }),
    );
    dis.upstreams[0]!.is_enabled = false;
    expect(() => selectRoutingTarget(dis)).toThrow(
      expect.objectContaining({ type: "routing_configuration_error" }),
    );
    dis.quota_status = new Map([["first", status(100)]]);
    expect(selectRoutingTarget(dis).upstream.id).toBe("last");
    dis.upstreams[1]!.is_enabled = false;
    expect(() => selectRoutingTarget(dis)).toThrow("disabled");

    // Corrupt rule/chain/limit validation
    expect(() => getRoutingChain(null, NOW)).toThrow(
      expect.objectContaining({ type: "routing_configuration_error" }),
    );
    expect(() => selectRoutingTarget({ ...makeInput(), rule: null })).toThrow(
      expect.objectContaining({ type: "routing_configuration_error" }),
    );
    expect(() => selectRoutingTarget({ ...makeInput(), requested_model: " " })).toThrow(
      "Model ID is required",
    );
    for (const chain of [
      [],
      null,
      [null],
      [{ upstream_id: "", model: "m" }],
      [{ upstream_id: "first", model: "auto" }],
      [{ upstream_id: "first", model: "" }],
    ]) {
      const s = makeInput();
      s.rule!.default_chain = chain as never;
      expect(() => selectRoutingTarget(s)).toThrow(RoutingError);
    }
    const badMode = makeInput();
    badMode.rule!.mode = "invalid" as never;
    expect(() => getRoutingChain(badMode.rule, NOW)).toThrow("invalid schedule");
    for (const limit of [0, -1, Number.POSITIVE_INFINITY]) {
      const s = makeInput();
      s.upstreams[0]!.quota!.limit_tokens = limit;
      expect(() => selectRoutingTarget(s)).toThrow("accounting is unavailable");
    }
  });
});
