export const ROUTE_RTT_EWMA_ALPHA = 0.3;
export const ROUTE_SWITCH_MIN_DELTA_MS = 30;
export const ROUTE_SWITCH_MIN_RATIO = 0.2;
const MAX_ROUTE_COOLDOWN_SEC = 300;

export type OriginRouteState = "ready" | "cooling" | "error";

export interface OriginRouteRuntime {
  url: string;
  state: OriginRouteState;
  ewma_rtt_ms: number | null;
  consecutive_failures: number;
  cooldown_until: number | null;
  last_error: string | null;
  last_probed_at: number | null;
}

export function createRouteRuntime(url: string): OriginRouteRuntime {
  return {
    url,
    state: "error",
    ewma_rtt_ms: null,
    consecutive_failures: 0,
    cooldown_until: null,
    last_error: "Pending probe",
    last_probed_at: null,
  };
}

export function updateRouteRtt(previous: number | null, sampleMs: number): number {
  const clamped = Math.max(1, Math.round(sampleMs));
  if (previous === null) return clamped;
  return Math.max(
    1,
    Math.round(ROUTE_RTT_EWMA_ALPHA * clamped + (1 - ROUTE_RTT_EWMA_ALPHA) * previous),
  );
}

export function recordRouteSuccess(
  route: OriginRouteRuntime,
  rttMs: number | null,
  now = Date.now(),
): void {
  route.state = "ready";
  route.consecutive_failures = 0;
  route.cooldown_until = null;
  route.last_error = null;
  route.last_probed_at = now;
  if (rttMs !== null && Number.isFinite(rttMs) && rttMs >= 0) {
    route.ewma_rtt_ms = updateRouteRtt(route.ewma_rtt_ms, rttMs);
  }
}

export function recordRouteFailure(
  route: OriginRouteRuntime,
  errorMessage: string,
  cooldownSec = 30,
  now = Date.now(),
): void {
  route.consecutive_failures++;
  const backoffSec = Math.min(
    MAX_ROUTE_COOLDOWN_SEC,
    Math.max(5, cooldownSec) * 2 ** Math.min(route.consecutive_failures - 1, 5),
  );
  route.cooldown_until = now + backoffSec * 1000;
  route.last_error = errorMessage;
  route.last_probed_at = now;
  route.state = route.ewma_rtt_ms === null ? "error" : "cooling";
}

export function isRouteUsable(route: OriginRouteRuntime, now = Date.now()): boolean {
  if (route.state === "ready") return true;
  if (route.state === "cooling") {
    return route.cooldown_until === null || route.cooldown_until <= now;
  }
  return false;
}

export function selectBestRoute(
  routes: readonly OriginRouteRuntime[],
  currentActiveUrl: string | null,
  now = Date.now(),
): OriginRouteRuntime | null {
  if (routes.length === 0) return null;

  const usable = routes.filter((r) => isRouteUsable(r, now));
  if (usable.length === 0) {
    const sorted = [...routes].sort((a, b) => {
      const aUntil = a.cooldown_until ?? Number.POSITIVE_INFINITY;
      const bUntil = b.cooldown_until ?? Number.POSITIVE_INFINITY;
      if (aUntil !== bUntil) return aUntil - bUntil;
      return (
        (a.ewma_rtt_ms ?? Number.POSITIVE_INFINITY) - (b.ewma_rtt_ms ?? Number.POSITIVE_INFINITY)
      );
    });
    return sorted[0] ?? null;
  }

  if (usable.length === 1) return usable[0] ?? null;

  let fastest: OriginRouteRuntime | null = null;
  for (const r of usable) {
    if (r.ewma_rtt_ms === null) continue;
    if (fastest === null || r.ewma_rtt_ms < (fastest.ewma_rtt_ms ?? Number.POSITIVE_INFINITY)) {
      fastest = r;
    }
  }

  const current = currentActiveUrl
    ? (usable.find((r) => r.url === currentActiveUrl) ?? null)
    : null;
  if (!fastest || fastest.ewma_rtt_ms === null) return current ?? usable[0] ?? null;
  if (!current || current.ewma_rtt_ms === null) return fastest;
  if (fastest.url === current.url) return current;

  const delta = current.ewma_rtt_ms - fastest.ewma_rtt_ms;
  const threshold = Math.max(
    ROUTE_SWITCH_MIN_DELTA_MS,
    current.ewma_rtt_ms * ROUTE_SWITCH_MIN_RATIO,
  );
  return delta >= threshold ? fastest : current;
}

export function orderRoutesForSend(
  routes: readonly OriginRouteRuntime[],
  activeUrl: string | null,
  now = Date.now(),
): string[] {
  if (routes.length === 0) return [];
  const best = selectBestRoute(routes, activeUrl, now);
  if (!best) return [];

  const rest = routes
    .filter((r) => r.url !== best.url)
    .sort((a, b) => {
      const aUsable = isRouteUsable(a, now) ? 0 : 1;
      const bUsable = isRouteUsable(b, now) ? 0 : 1;
      if (aUsable !== bUsable) return aUsable - bUsable;
      const aRtt = a.ewma_rtt_ms ?? Number.POSITIVE_INFINITY;
      const bRtt = b.ewma_rtt_ms ?? Number.POSITIVE_INFINITY;
      if (aRtt !== bRtt) return aRtt - bRtt;
      const aUntil = a.cooldown_until ?? Number.POSITIVE_INFINITY;
      const bUntil = b.cooldown_until ?? Number.POSITIVE_INFINITY;
      return aUntil - bUntil;
    });

  return [best.url, ...rest.map((r) => r.url)];
}
