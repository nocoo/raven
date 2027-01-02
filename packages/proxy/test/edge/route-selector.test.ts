import { describe, expect, test } from "bun:test";
import {
  createRouteRuntime,
  isRouteUsable,
  orderRoutesForSend,
  recordRouteFailure,
  recordRouteSuccess,
  selectBestRoute,
  updateRouteRtt,
} from "../../src/edge/route-selector";

describe("route-selector pure hysteresis and failover ordering", () => {
  test("updates EWMA RTT and handles route success/failure cooldown lifecycle", () => {
    expect(updateRouteRtt(null, 80)).toBe(80);
    expect(updateRouteRtt(80, 180)).toBe(110);
    expect(updateRouteRtt(null, 0)).toBe(1);
    expect(updateRouteRtt(10, 0)).toBe(7);

    const route = createRouteRuntime("https://jp4.via.mt");
    expect(isRouteUsable(route, 1000)).toBe(false);

    recordRouteFailure(route, "connect refused", 30, 1000);
    expect(route.state).toBe("error");
    expect(route.cooldown_until).toBe(31_000);
    expect(isRouteUsable(route, 10_000)).toBe(false);

    recordRouteSuccess(route, 170, 32_000);
    expect(route.state).toBe("ready");
    expect(route.ewma_rtt_ms).toBe(170);
    expect(route.consecutive_failures).toBe(0);
    expect(isRouteUsable(route, 32_000)).toBe(true);

    // Subsequent failure cools route exponentially and becomes usable again after expiry
    recordRouteFailure(route, "ping timeout", 30, 40_000);
    expect(route.state).toBe("cooling");
    expect(route.cooldown_until).toBe(70_000);
    expect(isRouteUsable(route, 50_000)).toBe(false);
    expect(isRouteUsable(route, 70_000)).toBe(true);
  });

  test("applies hysteresis (>=30ms AND >=20% faster) to prevent route flapping", () => {
    const cf = createRouteRuntime("https://jp4.via.mt");
    const ts = createRouteRuntime("https://jp4.tigon-royal.ts.net");
    recordRouteSuccess(cf, 100, 1000);
    recordRouteSuccess(ts, 82, 1000);

    // 18ms faster (<30ms & <20%) -> stays on active cf
    expect(selectBestRoute([cf, ts], cf.url, 1000)?.url).toBe(cf.url);

    // 35ms faster (170ms -> 135ms = 20.6% & >=30ms) -> switches to ts
    cf.ewma_rtt_ms = 170;
    ts.ewma_rtt_ms = 135;
    expect(selectBestRoute([cf, ts], cf.url, 1000)?.url).toBe(ts.url);

    // Small jitter when active is ts (135ms vs 120ms) -> stays on ts
    cf.ewma_rtt_ms = 120;
    expect(selectBestRoute([cf, ts], ts.url, 1000)?.url).toBe(ts.url);
  });

  test("immediately fails over when active route enters cooldown and orders backups by RTT", () => {
    const cf = createRouteRuntime("https://jp4.via.mt");
    const ts = createRouteRuntime("https://jp4.tigon-royal.ts.net");
    const direct = createRouteRuntime("https://jp4-direct.via.mt");
    recordRouteSuccess(cf, 170, 1000);
    recordRouteSuccess(ts, 65, 1000);
    recordRouteSuccess(direct, 110, 1000);

    expect(orderRoutesForSend([cf, ts, direct], cf.url, 1000)).toEqual([
      ts.url,
      direct.url,
      cf.url,
    ]);

    // Tailscale route drops -> immediately demoted behind direct & cf
    recordRouteFailure(ts, "ping timeout", 30, 2000);
    expect(orderRoutesForSend([cf, ts, direct], ts.url, 3000)).toEqual([
      direct.url,
      cf.url,
      ts.url,
    ]);

    // When all routes are cooling, picks earliest expiring cooldown
    recordRouteFailure(direct, "timeout", 60, 3000);
    recordRouteFailure(cf, "timeout", 10, 3000);
    expect(selectBestRoute([cf, ts, direct], ts.url, 4000)?.url).toBe(cf.url);
    expect(selectBestRoute([], null, 4000)).toBeNull();
    expect(orderRoutesForSend([], null, 4000)).toEqual([]);
  });
});
