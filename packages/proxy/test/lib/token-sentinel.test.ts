import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { HTTPError } from "../../src/lib/error";
import { state } from "../../src/lib/state";
import type { TimerFactory } from "../../src/lib/token";
import {
  _resetSentinelCountersForTest,
  bootstrap,
  getLastRefreshInSeconds,
  getRefreshCooldownRemaining,
  getSentinelStatus,
  isTokenExpiredBody,
  noteLlm401,
  refreshNow,
  type SentinelHandle,
} from "../../src/lib/token-sentinel";
import * as github from "../../src/services/github";

interface PendingTimer {
  id: number;
  cb: () => unknown;
  delay: number;
  cleared: boolean;
}

function makeFakeTimers() {
  let nextId = 1;
  const timers: PendingTimer[] = [];
  const factory: TimerFactory = {
    setTimeout: ((cb: () => unknown, delay = 0) => {
      const t: PendingTimer = { id: nextId++, cb, delay, cleared: false };
      timers.push(t);
      return t.id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout,
    clearTimeout: ((id: unknown) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    }) as typeof clearTimeout,
  };
  const fireNext = async () => {
    const t = timers.find((x) => !x.cleared);
    if (!t) throw new Error("no pending timer");
    t.cleared = true;
    await t.cb();
  };
  return { factory, timers, fireNext };
}

describe("token-sentinel", () => {
  let handle: SentinelHandle | null = null;
  let tokenSpy: ReturnType<typeof vi.spyOn>;
  let modelsSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    state.copilotToken = null;
    state.copilotApiBaseUrl = null;
    _resetSentinelCountersForTest();
    tokenSpy = vi.spyOn(github, "getCopilotToken");
    modelsSpy = vi.spyOn(github, "getModels").mockResolvedValue({ data: [], object: "list" });
  });

  afterEach(() => {
    handle?.stop();
    handle = null;
    vi.restoreAllMocks();
  });

  test("isTokenExpiredBody detects 401 token expired variants only", () => {
    expect(isTokenExpiredBody(401, "Token expired")).toBe(true);
    expect(isTokenExpiredBody(401, "expired JWT token")).toBe(true);
    expect(isTokenExpiredBody(401, "unauthorized")).toBe(false);
    expect(isTokenExpiredBody(403, "token expired")).toBe(false);
  });

  test("bootstrap sets token, schedules steady tick, and supports re-entry reset", async () => {
    const t1 = makeFakeTimers();
    handle = bootstrap({
      token: "tok-1",
      apiBaseUrl: "https://api.example.com",
      refreshInSeconds: 600,
      timers: t1.factory,
    });
    expect(state.copilotToken).toBe("tok-1");
    expect(state.copilotApiBaseUrl).toBe("https://api.example.com");
    expect(getLastRefreshInSeconds()).toBe(600);
    expect(getSentinelStatus().active).toBe(true);
    expect(t1.timers[0]?.delay).toBe(540_000);

    const t2 = makeFakeTimers();
    handle = bootstrap({ token: "tok-2", refreshInSeconds: 20, timers: t2.factory });
    expect(t1.timers[0]?.cleared).toBe(true);
    expect(t2.timers[0]?.delay).toBe(30_000);
    expect(state.copilotToken).toBe("tok-2");
  });

  test("steady tick refreshes token, validates /models, and handles /models 401 or non-auth errors", async () => {
    const { factory, fireNext } = makeFakeTimers();
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    handle = bootstrap({ token: "tok-0", refreshInSeconds: 600, timers: factory });

    vi.spyOn(Date, "now").mockReturnValue(2_000_000);
    tokenSpy.mockResolvedValueOnce({
      token: "tok-1",
      refresh_in: 600,
      expires_at: 0,
      api_base_url: null,
    });
    modelsSpy.mockRejectedValueOnce(new HTTPError("unauth", 401, "expired"));
    tokenSpy.mockResolvedValueOnce({
      token: "tok-2",
      refresh_in: 600,
      expires_at: 0,
      api_base_url: null,
    });
    await fireNext();

    expect(state.copilotToken).toBe("tok-2");
    expect(getSentinelStatus().counters.cacheModels401).toBe(1);
    expect(getSentinelStatus().counters.refreshSucceededTokenUpdated).toBe(2);

    vi.spyOn(Date, "now").mockReturnValue(3_000_000);
    tokenSpy.mockResolvedValueOnce({
      token: "tok-2",
      refresh_in: 600,
      expires_at: 0,
      api_base_url: null,
    });
    modelsSpy.mockRejectedValueOnce(new Error("transient 500"));
    await fireNext();
    expect(getSentinelStatus().counters.refreshSucceededTokenSame).toBe(1);
    expect(getSentinelStatus().pendingTimer).toBe(true);
  });

  test("refreshNow enforces single-flight, short-circuit, min-interval, cooldown backoff, and stale generation guard", async () => {
    const { factory, fireNext } = makeFakeTimers();
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    handle = bootstrap({ token: "tok-old", refreshInSeconds: 600, timers: factory });

    // short-circuit when attemptedToken differs from current state
    const sc = await refreshNow("llm-401", "tok-stale");
    expect(sc).toEqual({ ok: true, tokenWasUpdated: true, refreshInSeconds: null });
    expect(getSentinelStatus().counters.refreshShortCircuit).toBe(1);

    // min-interval blocks immediate refresh
    const mi = await refreshNow("manual");
    expect(mi).toEqual({ ok: true, tokenWasUpdated: false, refreshInSeconds: null });
    expect(getSentinelStatus().counters.refreshBlockedByMinInterval).toBe(1);

    // advance past min-interval -> single-flight deduplicates concurrent callers
    now += 60_000;
    let resolveFetch!: (v: {
      token: string;
      refresh_in: number;
      expires_at: number;
      api_base_url: null;
    }) => void;
    tokenSpy.mockReturnValueOnce(
      new Promise((r) => {
        resolveFetch = r;
      }),
    );
    const p1 = refreshNow("llm-401", "tok-old");
    const p2 = refreshNow("llm-401", "tok-old");
    expect(getSentinelStatus().hasInflight).toBe(true);
    resolveFetch({ token: "tok-new", refresh_in: 600, expires_at: 0, api_base_url: null });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(tokenSpy).toHaveBeenCalledTimes(1);
    expect(state.copilotToken).toBe("tok-new");

    // failure activates exponential cooldown and blocks subsequent refreshes
    now += 60_000;
    tokenSpy.mockRejectedValueOnce(new Error("boom"));
    const fail1 = await refreshNow("manual");
    expect(fail1.ok).toBe(false);
    expect(getRefreshCooldownRemaining()).toBe(5_000);
    const blocked = await refreshNow("llm-401", "tok-new");
    expect(blocked.ok).toBe(false);
    expect(getSentinelStatus().counters.refreshBlockedByCooldown).toBe(1);

    // scheduled tick during failure schedules cooldown retry
    now += 10_000;
    tokenSpy.mockRejectedValueOnce(new Error("boom2"));
    await fireNext();
    expect(getRefreshCooldownRemaining()).toBe(10_000);

    // stale generation discards inflight result & failure
    now += 60_000;
    let resolveStale!: (v: {
      token: string;
      refresh_in: number;
      expires_at: number;
      api_base_url: null;
    }) => void;
    tokenSpy.mockReturnValueOnce(
      new Promise((r) => {
        resolveStale = r;
      }),
    );
    const staleOk = refreshNow("manual");
    handle.stop();
    resolveStale({ token: "tok-ghost", refresh_in: 600, expires_at: 0, api_base_url: null });
    expect((await staleOk).ok).toBe(true);
    expect(state.copilotToken).toBe("tok-new");
    expect(getSentinelStatus().counters.refreshDiscardedStale).toBe(1);

    let rejectStale!: (e: Error) => void;
    tokenSpy.mockReturnValueOnce(
      new Promise((_r, rej) => {
        rejectStale = rej;
      }),
    );
    const staleErr = refreshNow("manual");
    handle = bootstrap({ token: "tok-fresh", refreshInSeconds: 600, timers: factory });
    rejectStale(new Error("late"));
    expect((await staleErr).ok).toBe(false);
    expect(getSentinelStatus().counters.refreshDiscardedStale).toBe(2);
  });

  test("noteLlm401 increments observability buckets", () => {
    noteLlm401("token-expired");
    noteLlm401("other-401");
    expect(getSentinelStatus().counters.llm401TokenExpired).toBe(1);
    expect(getSentinelStatus().counters.llm401Other).toBe(1);
  });
});
