import { describe, expect, test } from "bun:test";
import {
  checkOriginModelEligibility,
  classifyOriginRunnability,
  computeCooldown,
  computeSessionKey,
  EdgeSessionStore,
  type EligibleCandidate,
  extractSessionSignal,
  parseRetryAfterSec,
  rendezvousScore,
  selectCandidate,
  updateEwmaTtft,
} from "../../src/edge/scheduler";
import { emptyCapabilities, type OriginRuntimeSnapshot } from "../../src/edge/types";

function makeOrigin(overrides: Partial<OriginRuntimeSnapshot> = {}): OriginRuntimeSnapshot {
  return {
    id: "jp4",
    name: "JP4",
    url: "https://jp4.via.mt",
    transport: "http",
    enabled: true,
    key_prefix: "rk-1111...2222",
    revision: 1,
    state: "ready",
    last_error: null,
    cooldown_until: null,
    cooldown_is_retry_after: false,
    consecutive_failures: 0,
    inflight: 0,
    ewma_ttft_ms: 100,
    last_probed_at: 1000,
    models: [],
    capabilities: emptyCapabilities(),
    ...overrides,
  };
}

describe("EdgeSessionStore & signal extraction", () => {
  test("extracts signals by priority, ignores plain OpenAI user, and fingerprints long prefixes", () => {
    const h1 = new Headers({
      "X-Session-Id": "x-id",
      "Session-Id": "primary-id",
    });
    expect(extractSessionSignal(h1, {}, "chat")).toBe("hdr:session-id:primary-id");

    expect(
      extractSessionSignal(
        new Headers(),
        { prompt_cache_key: "cache-42", user: "ignored" },
        "chat",
      ),
    ).toBe("cache:cache-42");

    expect(
      extractSessionSignal(
        new Headers(),
        { metadata: { user_id: "user_abc_session_s99" } },
        "anthropic",
      ),
    ).toBe("anth:s99");

    // Plain OpenAI user must NOT produce a session signal
    expect(
      extractSessionSignal(
        new Headers(),
        { user: "user-123", messages: [{ role: "user", content: "hi" }] },
        "chat",
      ),
    ).toBeNull();

    // Long enough prefix fingerprint produces stable signal
    const chatSig = extractSessionSignal(
      new Headers(),
      {
        messages: [
          { role: "system", content: "You are an expert code assistant." },
          { role: "user", content: "Refactor the scheduler." },
        ],
      },
      "chat",
    );
    expect(chatSig).toContain("prefix:");

    const respSig = extractSessionSignal(
      new Headers(),
      {
        instructions: "System prompt for responses API.",
        input: [{ role: "user", content: [{ text: "Analyze this trace." }] }],
      },
      "responses",
    );
    expect(respSig).toContain("prefix:");

    const gemSig = extractSessionSignal(
      new Headers(),
      {
        systemInstruction: { parts: [{ text: "Gemini system instruction" }] },
        contents: [{ role: "user", parts: [{ text: "Hello Gemini world" }] }],
      },
      "gemini",
    );
    expect(gemSig).toContain("prefix:");

    const k1 = computeSessionKey("key1", "chat", "gpt-5.6-sol", chatSig ?? "");
    const k2 = computeSessionKey("key2", "chat", "gpt-5.6-sol", chatSig ?? "");
    expect(k1).not.toBe(k2);
  });

  test("enforces bounded LRU, sliding TTL, origin invalidation, and truncated listing", () => {
    const store = new EdgeSessionStore(2);
    store.set(
      "aaaaaaaaaaaaaaaaaaaa",
      { originId: "jp4", model: "m1", protocol: "chat", target: "m1" },
      1000,
      100,
    );
    store.set(
      "bbbbbbbbbbbbbbbbbbbb",
      { originId: "jp6", model: "m1", protocol: "chat", target: "m1" },
      1000,
      100,
    );

    // Promote aaaa via sliding get
    expect(store.get("aaaaaaaaaaaaaaaaaaaa", 500, 1000)).toEqual({ originId: "jp4", model: "m1" });
    // Inserting cccc evicts bbbb (oldest)
    store.set(
      "cccccccccccccccccccc",
      { originId: "jp4", model: "m2", protocol: "chat", target: "m2" },
      1000,
      500,
    );
    expect(store.size).toBe(2);
    expect(store.get("bbbbbbbbbbbbbbbbbbbb", 500)).toBeNull();
    expect(store.get("aaaaaaaaaaaaaaaaaaaa", 1400)).toEqual({ originId: "jp4", model: "m1" });
    expect(store.get("aaaaaaaaaaaaaaaaaaaa", 1600)).toBeNull();

    const list = store.list(600);
    expect(list).toHaveLength(1);
    expect(list[0]?.key_hash).toBe("cccccccccccc");

    expect(store.invalidateOrigin("jp4")).toBe(1);
    expect(store.size).toBe(0);
    store.set(
      "dddddddddddddddddddd",
      { originId: "jp6", model: "m1", protocol: "chat", target: "m1" },
      1000,
      600,
    );
    expect(store.clear()).toBe(1);
  });
});

describe("checkOriginModelEligibility", () => {
  test("enforces exact catalog membership, embeddings isolation, and native endpoints", () => {
    // Even though gpt-5.6-sol is in static nativeProtocolEvidence, missing from origin catalog MUST eliminate it!
    const emptyOrigin = makeOrigin({ id: "jp4", models: [] });
    expect(
      checkOriginModelEligibility({
        origin: emptyOrigin,
        candidateModel: "gpt-5.6-sol",
        routeKind: "responses",
        stream: false,
      }),
    ).toEqual({ eligible: false, reason: "model_not_in_catalog" });

    // Embeddings model rejected for chat, accepted for embeddings
    const embedOrigin = makeOrigin({
      id: "jp4",
      models: [
        {
          id: "text-embedding-3-small",
          capabilities: { type: "embeddings" },
          supported_endpoints: ["/embeddings"],
        },
        {
          id: "gpt-image-1",
          supported_endpoints: ["/v1/images/generations"],
        },
      ],
    });
    expect(
      checkOriginModelEligibility({
        origin: embedOrigin,
        candidateModel: "text-embedding-3-small",
        routeKind: "chat",
        stream: false,
      }).eligible,
    ).toBe(false);
    expect(
      checkOriginModelEligibility({
        origin: embedOrigin,
        candidateModel: "text-embedding-3-small",
        routeKind: "embeddings",
        stream: false,
      }).eligible,
    ).toBe(true);
    expect(
      checkOriginModelEligibility({
        origin: embedOrigin,
        candidateModel: "gpt-image-1",
        routeKind: "images_generations",
        stream: false,
      }).eligible,
    ).toBe(true);
    expect(
      checkOriginModelEligibility({
        origin: embedOrigin,
        candidateModel: "gpt-image-1",
        routeKind: "images_edits",
        stream: false,
      }).eligible,
    ).toBe(false);
  });

  test("runs pure conversion preflight (stop_sequences rejected on messages-to-responses; response_format allowed on chat-to-responses)", () => {
    const responsesOnlyOrigin = makeOrigin({
      id: "jp4",
      models: [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }],
    });
    const nativeAnthropicOrigin = makeOrigin({
      id: "jp6",
      models: [{ id: "gpt-5.6-sol", supported_endpoints: ["/v1/messages"] }],
    });

    // Anthropic request with stop_sequences fails conversion on responses-only origin, passes on native origin
    const anthBodyWithStop = {
      model: "gpt-5.6-sol",
      max_tokens: 128,
      stop_sequences: ["END"],
      messages: [{ role: "user", content: "hello" }],
    };
    const rResp = checkOriginModelEligibility({
      origin: responsesOnlyOrigin,
      candidateModel: "gpt-5.6-sol",
      routeKind: "anthropic",
      stream: false,
      parsedBody: anthBodyWithStop,
    });
    expect(rResp.eligible).toBe(false);
    if (!rResp.eligible) expect(rResp.reason).toBe("conversion_incompatible");

    const rNative = checkOriginModelEligibility({
      origin: nativeAnthropicOrigin,
      candidateModel: "gpt-5.6-sol",
      routeKind: "anthropic",
      stream: false,
      parsedBody: anthBodyWithStop,
    });
    expect(rNative.eligible).toBe(true);

    // Chat-via-responses supports response_format json_object, rejects non-empty stop & n !== 1
    const chatWithFormat = {
      model: "gpt-5.6-sol",
      messages: [{ role: "user", content: "hi" }],
      response_format: { type: "json_object" },
    };
    expect(
      checkOriginModelEligibility({
        origin: responsesOnlyOrigin,
        candidateModel: "gpt-5.6-sol",
        routeKind: "chat",
        stream: false,
        parsedBody: chatWithFormat,
      }).eligible,
    ).toBe(true);

    const chatWithStop = {
      model: "gpt-5.6-sol",
      messages: [{ role: "user", content: "hi" }],
      stop: ["DONE"],
    };
    expect(
      checkOriginModelEligibility({
        origin: responsesOnlyOrigin,
        candidateModel: "gpt-5.6-sol",
        routeKind: "chat",
        stream: false,
        parsedBody: chatWithStop,
      }).eligible,
    ).toBe(false);
  });
});

describe("selectCandidate & cooldown breaker", () => {
  const local = makeOrigin({ id: "local", transport: "in-process", url: null, ewma_ttft_ms: 500 });
  const jp4 = makeOrigin({ id: "jp4", inflight: 0, ewma_ttft_ms: 120 });
  const jp6 = makeOrigin({ id: "jp6", inflight: 1, ewma_ttft_ms: 80 });

  test("auto mode strictly prefers ready local over every remote even on group [remoteOnlyA, localEligibleB]", () => {
    const candidates: EligibleCandidate[] = [
      {
        origin: jp4,
        runnability: "ready",
        modelIndex: 0,
        candidateModel: "model-a",
        resolvedModel: "model-a",
      },
      {
        origin: local,
        runnability: "ready",
        modelIndex: 1,
        candidateModel: "model-b",
        resolvedModel: "model-b",
      },
    ];
    const picked = selectCandidate({
      candidates,
      strategy: "auto",
      originOrder: ["jp4", "local"],
      routeKind: "chat",
      sticky: { originId: "jp4", model: "model-a" },
    });
    expect(picked.kind).toBe("selected");
    if (picked.kind === "selected") {
      expect(picked.candidate.origin.id).toBe("local");
      expect(picked.candidate.candidateModel).toBe("model-b");
    }
  });

  test("auto falls back to sticky remote, then balanced remotes when local is cooling or absent", () => {
    const coolingLocal = makeOrigin({
      id: "local",
      transport: "in-process",
      url: null,
      state: "cooling",
      cooldown_until: 50_000,
    });
    const candidates: EligibleCandidate[] = [
      {
        origin: coolingLocal,
        runnability: "cooling",
        modelIndex: 0,
        candidateModel: "m1",
        resolvedModel: "m1",
      },
      {
        origin: jp4,
        runnability: "ready",
        modelIndex: 0,
        candidateModel: "m1",
        resolvedModel: "m1",
      },
      {
        origin: jp6,
        runnability: "ready",
        modelIndex: 0,
        candidateModel: "m1",
        resolvedModel: "m1",
      },
    ];

    const withSticky = selectCandidate({
      candidates,
      strategy: "auto",
      originOrder: ["local", "jp4", "jp6"],
      routeKind: "chat",
      sticky: { originId: "jp6", model: "m1" },
      now: 1000,
    });
    expect(withSticky.kind).toBe("selected");
    if (withSticky.kind === "selected") {
      expect(withSticky.candidate.origin.id).toBe("jp6");
      expect(withSticky.stickyHit).toBe(true);
    }

    // Without sticky, lower inflight wins (jp4 inflight=0 < jp6 inflight=1)
    const balanced = selectCandidate({
      candidates,
      strategy: "auto",
      originOrder: ["local", "jp6", "jp4"],
      routeKind: "chat",
      sticky: null,
      now: 1000,
    });
    expect(balanced.kind).toBe("selected");
    if (balanced.kind === "selected") expect(balanced.candidate.origin.id).toBe("jp4");

    // Once local cooldown expires, classifyOriginRunnability returns "ready" and local retakes priority!
    expect(classifyOriginRunnability(coolingLocal, 50_000)).toBe("ready");
  });

  test("order & balanced strategies respect origin_order and cooling/rate-limit fallbacks", () => {
    const candidates: EligibleCandidate[] = [
      {
        origin: jp4,
        runnability: "ready",
        modelIndex: 0,
        candidateModel: "m1",
        resolvedModel: "m1",
      },
      {
        origin: jp6,
        runnability: "ready",
        modelIndex: 0,
        candidateModel: "m1",
        resolvedModel: "m1",
      },
    ];
    const ordered = selectCandidate({
      candidates,
      strategy: "order",
      originOrder: ["jp6", "jp4"],
      routeKind: "chat",
      sticky: null,
    });
    expect(ordered.kind).toBe("selected");
    if (ordered.kind === "selected") expect(ordered.candidate.origin.id).toBe("jp6");

    // Cooling fallback picks earliest cooldown_until on conversational routes, none on native routes
    const c1 = makeOrigin({ id: "jp4", state: "cooling", cooldown_until: 20_000 });
    const c2 = makeOrigin({ id: "jp6", state: "cooling", cooldown_until: 12_000 });
    const coolingCandidates: EligibleCandidate[] = [
      {
        origin: c1,
        runnability: "cooling",
        modelIndex: 0,
        candidateModel: "m1",
        resolvedModel: "m1",
      },
      {
        origin: c2,
        runnability: "cooling",
        modelIndex: 0,
        candidateModel: "m1",
        resolvedModel: "m1",
      },
    ];
    const fallback = selectCandidate({
      candidates: coolingCandidates,
      strategy: "auto",
      originOrder: ["jp4", "jp6"],
      routeKind: "chat",
      sticky: null,
      now: 10_000,
    });
    expect(fallback.kind).toBe("selected");
    if (fallback.kind === "selected") {
      expect(fallback.candidate.origin.id).toBe("jp6");
      expect(fallback.isCoolingFallback).toBe(true);
    }

    expect(
      selectCandidate({
        candidates: coolingCandidates,
        strategy: "auto",
        originOrder: ["jp4", "jp6"],
        routeKind: "systemone",
        sticky: null,
        now: 10_000,
      }),
    ).toEqual({ kind: "none" });

    // Explicit Retry-After returns all_rate_limited
    const rlOrigin = makeOrigin({
      id: "jp4",
      state: "cooling",
      cooldown_until: 25_000,
      cooldown_is_retry_after: true,
    });
    expect(
      selectCandidate({
        candidates: [
          {
            origin: rlOrigin,
            runnability: "cooling_retry_after",
            modelIndex: 0,
            candidateModel: "m1",
            resolvedModel: "m1",
          },
        ],
        strategy: "auto",
        originOrder: ["jp4"],
        routeKind: "chat",
        sticky: null,
        now: 10_000,
      }),
    ).toEqual({ kind: "all_rate_limited", retryAfterSec: 15 });
  });

  test("computes exponential backoff, Retry-After capping, and EWMA TTFT", () => {
    expect(parseRetryAfterSec("45")).toBe(45);
    expect(parseRetryAfterSec("9999")).toBe(600);
    expect(parseRetryAfterSec("invalid")).toBeNull();

    expect(
      computeCooldown({ consecutiveFailures: 1, cooldownSec: 30, rateLimitCooldownSec: 60 }),
    ).toEqual({ cooldownMs: 30_000, isRetryAfter: false });
    expect(
      computeCooldown({ consecutiveFailures: 4, cooldownSec: 30, rateLimitCooldownSec: 60 }),
    ).toEqual({ cooldownMs: 240_000, isRetryAfter: false });
    expect(
      computeCooldown({ consecutiveFailures: 6, cooldownSec: 30, rateLimitCooldownSec: 60 }),
    ).toEqual({ cooldownMs: 300_000, isRetryAfter: false });
    expect(
      computeCooldown({
        consecutiveFailures: 1,
        cooldownSec: 30,
        rateLimitCooldownSec: 60,
        status: 429,
        retryAfterHeader: "120",
      }),
    ).toEqual({ cooldownMs: 120_000, isRetryAfter: true });

    expect(updateEwmaTtft(null, 200)).toBe(200);
    expect(updateEwmaTtft(200, 100)).toBe(170);
  });

  test("auto mode uses rendezvous hashing by sessionKey across healthy remotes while yielding to inflight or severe degradation", () => {
    const jp4 = makeOrigin({ id: "jp4", inflight: 0, ewma_ttft_ms: 6800 });
    const jp6 = makeOrigin({ id: "jp6", inflight: 0, ewma_ttft_ms: 6200 });
    const makeCandidates = (o4 = jp4, o6 = jp6): EligibleCandidate[] => [
      {
        origin: o4,
        runnability: "ready",
        modelIndex: 0,
        candidateModel: "m1",
        resolvedModel: "m1",
      },
      {
        origin: o6,
        runnability: "ready",
        modelIndex: 0,
        candidateModel: "m1",
        resolvedModel: "m1",
      },
    ];

    // Pick a sessionKey that deterministically prefers jp4 despite slightly higher ewma_ttft_ms
    let keyForJp4 = "";
    let keyForJp6 = "";
    for (let i = 0; i < 64 && (!keyForJp4 || !keyForJp6); i++) {
      const k = computeSessionKey("k1", "chat", "m1", `sess-${i}`);
      if (rendezvousScore(k, "jp4") > rendezvousScore(k, "jp6") && !keyForJp4) keyForJp4 = k;
      if (rendezvousScore(k, "jp6") > rendezvousScore(k, "jp4") && !keyForJp6) keyForJp6 = k;
    }
    expect(keyForJp4).toBeTruthy();
    expect(keyForJp6).toBeTruthy();

    // Stable across minor TTFT jitter (6800ms vs 6200ms) when sticky expired
    const pick1 = selectCandidate({
      candidates: makeCandidates(),
      strategy: "auto",
      originOrder: ["jp4", "jp6"],
      routeKind: "chat",
      sticky: null,
      sessionKey: keyForJp4,
    });
    expect(pick1.kind).toBe("selected");
    if (pick1.kind === "selected") expect(pick1.candidate.origin.id).toBe("jp4");

    const pick2 = selectCandidate({
      candidates: makeCandidates(),
      strategy: "auto",
      originOrder: ["jp4", "jp6"],
      routeKind: "chat",
      sticky: null,
      sessionKey: keyForJp6,
    });
    expect(pick2.kind).toBe("selected");
    if (pick2.kind === "selected") expect(pick2.candidate.origin.id).toBe("jp6");

    // Yields to idle peer when preferred origin has higher inflight
    const pickBusy = selectCandidate({
      candidates: makeCandidates(makeOrigin({ id: "jp4", inflight: 1, ewma_ttft_ms: 6800 }), jp6),
      strategy: "auto",
      originOrder: ["jp4", "jp6"],
      routeKind: "chat",
      sticky: null,
      sessionKey: keyForJp4,
    });
    expect(pickBusy.kind).toBe("selected");
    if (pickBusy.kind === "selected") expect(pickBusy.candidate.origin.id).toBe("jp6");

    // Yields to healthy peer when preferred origin is severely degraded (>2x AND >2000ms slower)
    const pickDegraded = selectCandidate({
      candidates: makeCandidates(
        makeOrigin({ id: "jp4", inflight: 0, ewma_ttft_ms: 15_000 }),
        makeOrigin({ id: "jp6", inflight: 0, ewma_ttft_ms: 3000 }),
      ),
      strategy: "auto",
      originOrder: ["jp4", "jp6"],
      routeKind: "chat",
      sticky: null,
      sessionKey: keyForJp4,
    });
    expect(pickDegraded.kind).toBe("selected");
    if (pickDegraded.kind === "selected") expect(pickDegraded.candidate.origin.id).toBe("jp6");
  });
});
