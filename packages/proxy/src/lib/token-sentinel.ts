/**
 * Single-writer Copilot token refresh sentinel (steady timer + single-flight 401 refresh).
 * Invariants: I-1 sole state.copilotToken writer; I-2 single-flight refreshNow; I-4 tick never dies.
 */
import { getCopilotToken, getModels } from "../services/github";
import { logger } from "../util/logger";
import { HTTPError } from "./error";
import { state } from "./state";
import type { TimerFactory } from "./token";

const MIN_REFRESH_MS = 30_000;
const DEFAULT_STEADY_INTERVAL_MS = 25 * 60_000;
const MIN_REFRESH_INTERVAL_MS = 30_000;
const REFRESH_INITIAL_BACKOFF_MS = 5_000;
const REFRESH_MAX_BACKOFF_MS = 5 * 60_000;

export type RefreshReason = "llm-401" | "sentinel-401" | "scheduled" | "manual";
export type RefreshResult =
  | { ok: true; tokenWasUpdated: boolean; refreshInSeconds: number | null }
  | { ok: false; error: unknown; cooldownMs: number };

export interface RefreshNowOptions {
  fromSentinelTick?: boolean;
}
export interface BootstrapOptions {
  apiBaseUrl?: string | null;
  token: string;
  refreshInSeconds: number;
  timers?: TimerFactory;
}
export interface SentinelHandle {
  stop(): void;
}

type ReasonBucketKey = "llm401" | "sentinel401" | "scheduled" | "manual";
type ReasonBuckets = Record<ReasonBucketKey, number>;
const REASON_MAP: Record<RefreshReason, ReasonBucketKey> = {
  "llm-401": "llm401",
  "sentinel-401": "sentinel401",
  scheduled: "scheduled",
  manual: "manual",
};
const zeroBuckets = (): ReasonBuckets => ({ llm401: 0, sentinel401: 0, scheduled: 0, manual: 0 });
const sumBuckets = (b: ReasonBuckets): number => b.llm401 + b.sentinel401 + b.scheduled + b.manual;

type MetricKey =
  | "requested"
  | "shortCircuit"
  | "cooldown"
  | "minInterval"
  | "upstream"
  | "updated"
  | "same"
  | "failed";

const metrics: Record<MetricKey, ReasonBuckets> = {
  requested: zeroBuckets(),
  shortCircuit: zeroBuckets(),
  cooldown: zeroBuckets(),
  minInterval: zeroBuckets(),
  upstream: zeroBuckets(),
  updated: zeroBuckets(),
  same: zeroBuckets(),
  failed: zeroBuckets(),
};
const singles = { discardedStale: 0, llm401TokenExpired: 0, llm401Other: 0, cacheModels401: 0 };

const bump = (m: MetricKey, reason: RefreshReason) => {
  metrics[m][REASON_MAP[reason]] += 1;
};

export function isTokenExpiredBody(status: number, body: string): boolean {
  if (status !== 401) return false;
  const lower = body.toLowerCase();
  return lower.includes("token") && lower.includes("expired");
}

export function noteLlm401(kind: "token-expired" | "other-401"): void {
  if (kind === "token-expired") singles.llm401TokenExpired += 1;
  else singles.llm401Other += 1;
}

let inflight: Promise<RefreshResult> | null = null;
let lastSuccessAt = 0;
let lastRefreshInSeconds: number | null = null;
let failureCooldownUntil = 0;
let consecutiveFailures = 0;
let activeTimers: TimerFactory | null = null;
let pendingTimeout: ReturnType<TimerFactory["setTimeout"]> | null = null;
let activeLoopToken: object | null = null;
let generation = 0;

export const getRefreshCooldownRemaining = (): number =>
  Math.max(0, failureCooldownUntil - Date.now());
export const getLastRefreshInSeconds = (): number | null => lastRefreshInSeconds;

export function getSentinelStatus() {
  return {
    generation,
    active: activeLoopToken !== null,
    cooldownRemainingMs: getRefreshCooldownRemaining(),
    consecutiveFailures,
    lastRefreshInSeconds,
    lastSuccessAt,
    hasInflight: inflight !== null,
    pendingTimer: pendingTimeout !== null,
    counters: {
      refreshRequested: { ...metrics.requested },
      refreshShortCircuit: sumBuckets(metrics.shortCircuit),
      refreshBlockedByCooldown: sumBuckets(metrics.cooldown),
      refreshBlockedByMinInterval: sumBuckets(metrics.minInterval),
      refreshUpstreamCalls: sumBuckets(metrics.upstream),
      refreshSucceededTokenUpdated: sumBuckets(metrics.updated),
      refreshSucceededTokenSame: sumBuckets(metrics.same),
      refreshFailed: sumBuckets(metrics.failed),
      refreshDiscardedStale: singles.discardedStale,
      llm401TokenExpired: singles.llm401TokenExpired,
      llm401Other: singles.llm401Other,
      cacheModels401: singles.cacheModels401,
    },
  };
}

export function _resetSentinelCountersForTest(): void {
  for (const key of Object.keys(metrics) as MetricKey[]) metrics[key] = zeroBuckets();
  singles.discardedStale =
    singles.llm401TokenExpired =
    singles.llm401Other =
    singles.cacheModels401 =
      0;
}

const steadyDelayMs = (): number => {
  const cd = getRefreshCooldownRemaining();
  if (cd > 0) return cd;
  return lastRefreshInSeconds != null
    ? Math.max((lastRefreshInSeconds - 60) * 1000, MIN_REFRESH_MS)
    : DEFAULT_STEADY_INTERVAL_MS;
};

const isStale = (loop: object, timers: TimerFactory) =>
  loop !== activeLoopToken || timers !== activeTimers;

function scheduleNext(loop: object, timers: TimerFactory): void {
  if (isStale(loop, timers)) return;
  if (pendingTimeout) timers.clearTimeout(pendingTimeout);
  pendingTimeout = timers.setTimeout(
    () => sentinelTick(loop, timers),
    steadyDelayMs(),
  ) as ReturnType<TimerFactory["setTimeout"]>;
}

async function sentinelTick(loop: object, timers: TimerFactory): Promise<void> {
  if (isStale(loop, timers)) return;
  pendingTimeout = null;
  const inCooldown = getRefreshCooldownRemaining() > 0;
  try {
    if (!inCooldown) {
      const res = await refreshNow("scheduled", undefined, { fromSentinelTick: true });
      if (isStale(loop, timers)) return;
      if (!res.ok) {
        logger.warn("scheduled refresh failed", {
          error: String(res.error),
          cooldownMs: res.cooldownMs,
        });
        scheduleNext(loop, timers);
        return;
      }
      try {
        await getModels();
        if (isStale(loop, timers)) return;
      } catch (e) {
        if (isStale(loop, timers)) return;
        if (e instanceof HTTPError && e.status === 401) {
          singles.cacheModels401 += 1;
          await refreshNow("sentinel-401", undefined, { fromSentinelTick: true });
          if (isStale(loop, timers)) return;
        } else {
          logger.warn("sentinel /models failed (non-auth)", { error: String(e) });
        }
      }
    }
    scheduleNext(loop, timers);
  } catch (fatal) {
    logger.error("sentinel tick fatal", { error: String(fatal) });
    if (!isStale(loop, timers)) scheduleNext(loop, timers);
  }
}

export async function refreshNow(
  reason: RefreshReason,
  attemptedToken?: string,
  opts: RefreshNowOptions = {},
): Promise<RefreshResult> {
  bump("requested", reason);
  if (attemptedToken && state.copilotToken !== attemptedToken) {
    bump("shortCircuit", reason);
    return { ok: true, tokenWasUpdated: true, refreshInSeconds: null };
  }
  if (inflight) return inflight;

  const cooldownLeft = getRefreshCooldownRemaining();
  if (cooldownLeft > 0) {
    bump("cooldown", reason);
    return { ok: false, error: new Error("refresh in cooldown"), cooldownMs: cooldownLeft };
  }
  if (
    reason !== "sentinel-401" &&
    lastSuccessAt > 0 &&
    Date.now() - lastSuccessAt < MIN_REFRESH_INTERVAL_MS
  ) {
    bump("minInterval", reason);
    return { ok: true, tokenWasUpdated: false, refreshInSeconds: null };
  }

  const myGen = generation;
  const fromTick = opts.fromSentinelTick === true;
  inflight = (async (): Promise<RefreshResult> => {
    try {
      const oldToken = state.copilotToken;
      bump("upstream", reason);
      const { token, refresh_in, api_base_url } = await getCopilotToken();
      if (myGen !== generation) {
        singles.discardedStale += 1;
        return { ok: true, tokenWasUpdated: false, refreshInSeconds: null };
      }
      state.copilotToken = token;
      state.copilotApiBaseUrl = api_base_url ?? null;
      consecutiveFailures = 0;
      failureCooldownUntil = 0;
      lastSuccessAt = Date.now();
      lastRefreshInSeconds = refresh_in;
      const updated = token !== oldToken;
      bump(updated ? "updated" : "same", reason);
      return { ok: true, tokenWasUpdated: updated, refreshInSeconds: refresh_in };
    } catch (error) {
      if (myGen !== generation) {
        singles.discardedStale += 1;
        return { ok: false, error: new Error("stale generation"), cooldownMs: 0 };
      }
      bump("failed", reason);
      consecutiveFailures += 1;
      const cooldownMs = Math.min(
        REFRESH_INITIAL_BACKOFF_MS * 2 ** (consecutiveFailures - 1),
        REFRESH_MAX_BACKOFF_MS,
      );
      failureCooldownUntil = Date.now() + cooldownMs;
      logger.error("refreshNow failed", {
        reason,
        consecutiveFailures,
        cooldownMs,
        error: String(error),
      });
      return { ok: false, error, cooldownMs };
    } finally {
      if (myGen === generation) {
        inflight = null;
        if (!fromTick && activeLoopToken && activeTimers) {
          scheduleNext(activeLoopToken, activeTimers);
        }
      }
    }
  })();
  return inflight;
}

function teardown(): void {
  if (activeTimers && pendingTimeout) activeTimers.clearTimeout(pendingTimeout);
  pendingTimeout = null;
  activeLoopToken = null;
  activeTimers = null;
  generation += 1;
  failureCooldownUntil = 0;
  consecutiveFailures = 0;
  lastSuccessAt = 0;
  lastRefreshInSeconds = null;
  inflight = null;
}

const defaultTimers = (): TimerFactory => ({
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
});

export function bootstrap(opts: BootstrapOptions): SentinelHandle {
  const timers = opts.timers ?? defaultTimers();
  if (activeLoopToken || pendingTimeout) {
    logger.warn("sentinel.bootstrap called while loop is active; resetting");
    teardown();
  } else {
    generation += 1;
    inflight = null;
  }
  state.copilotToken = opts.token;
  state.copilotApiBaseUrl = opts.apiBaseUrl ?? null;
  consecutiveFailures = 0;
  failureCooldownUntil = 0;
  lastSuccessAt = Date.now();
  lastRefreshInSeconds = opts.refreshInSeconds;

  const loop = {};
  activeLoopToken = loop;
  activeTimers = timers;
  scheduleNext(loop, timers);
  return { stop: teardown };
}
