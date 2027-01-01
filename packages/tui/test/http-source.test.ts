import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  ApiClientError,
  buildAnalyticsSearchParams,
  createHttpTuiSource,
} from "../src/model/http-source.ts";
import type { LogEvent } from "../src/model/types.ts";

class MockWebSocket extends EventTarget {
  static lastInstance: MockWebSocket | null = null;
  readonly url: string;
  closed = false;

  constructor(url: string) {
    super();
    this.url = url;
    MockWebSocket.lastInstance = this;
  }

  close() {
    this.closed = true;
  }

  emitOpen() {
    this.dispatchEvent(new Event("open"));
  }

  emitMessage(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
  }

  emitClose() {
    this.dispatchEvent(new Event("close"));
  }
}

describe("http-source", () => {
  it("builds analytics params and attaches auth headers on REST calls", async () => {
    const calls: Array<{ url: string; method: string; auth: string | null; body: string | null }> =
      [];
    const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        auth: headers.get("Authorization"),
        body: typeof init?.body === "string" ? init.body : null,
      });
      return new Response(JSON.stringify({ ok: true, data: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const src = createHttpTuiSource({
      baseUrl: "http://127.0.0.1:7024/",
      internalKey: "internal-secret",
      fetchFn: mockFetch,
    });

    expect(src.mode).toBe("attach");
    expect(src.targetLabel).toBe("127.0.0.1:7024");
    expect(
      buildAnalyticsSearchParams({
        from: 10,
        to: 20,
        model: "gpt-5.4",
        key_id: "k1",
        format: "anthropic",
        status: "error",
        has_error: true,
      }).toString(),
    ).toBe("from=10&to=20&model=gpt-5.4&key_id=k1&format=anthropic&status=error&has_error=true");

    await src.getLive();
    await src.getSummary({});
    await src.getTimeseries({ interval: "hour", model: "claude-sonnet-4" });
    await src.getPercentiles("latency_ms", {});
    await src.getBreakdown("model", {});
    await src.getRequests({});
    await src.getSentinelStatus();
    await src.getConnectionInfo();
    await src.getCopilotUser(false);
    await src.getCopilotModels();
    await src.refreshCopilotModels();
    await src.listKeys();
    await src.createKey("dev");
    await src.revokeKey("k1");
    await src.deleteKey("k1");
    await src.getGlobalIPPolicy();
    await src.saveGlobalIPPolicy({ enabled: true, ranges: ["127.0.0.1/32"], trusted_proxies: [] });
    await src.getKeyIPPolicy("k1");
    await src.saveKeyIPPolicy("k1", { enabled: false, ranges: [] });
    await src.lookupIP("203.0.113.42");
    await src.getSettings();
    await src.updateSetting("cors_enabled", "true");
    await src.deleteSetting("vscode_version");
    await src.getSocks5();
    await src.saveSocks5({ enabled: false });
    await src.testSocks5({ host: "127.0.0.1", port: 1080 });
    await src.getEdgeStatus();
    await src.updateEdgeConfig({ strategy: "balanced" });
    await src.addEdgeOrigin({ id: "jp4", name: "JP4", url: "https://jp4.via.mt", api_key: "rk-1" });
    await src.updateEdgeOrigin("jp4", { enabled: false });
    await src.probeEdgeOrigin("jp4");
    await src.resetEdgeOrigin("jp4");
    await src.reconnectEdgeLocal();
    await src.deleteEdgeOrigin("jp4");
    await src.getEdgeModels();
    await src.refreshEdgeModels();
    await src.getEdgeGroups();
    await src.createEdgeGroup({ id: "coding", name: "Coding", models: ["gpt-5.6-sol"] });
    await src.updateEdgeGroup("coding", { enabled: false });
    await src.deleteEdgeGroup("coding");
    await src.getEdgeSessions();
    await src.clearEdgeSessions();

    expect(calls.length).toBe(42);
    for (const c of calls) {
      expect(c.auth).toBe("Bearer internal-secret");
    }
    expect(() =>
      createHttpTuiSource({ baseUrl: "https://remote.example.com", internalKey: "k" }),
    ).toThrow(/loopback/);
    expect(calls[12]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ name: "dev" }),
    });
  });

  it("parses JSON object, string, and plain-text HTTP errors cleanly", async () => {
    const mk = (body: string, status: number) =>
      createHttpTuiSource({
        baseUrl: "http://127.0.0.1:7024",
        internalKey: "k",
        fetchFn: async () => new Response(body, { status }),
      });

    await expect(
      mk(JSON.stringify({ error: { message: "bad key" } }), 400).listKeys(),
    ).rejects.toThrow(ApiClientError);
    await expect(mk(JSON.stringify({ error: "denied" }), 403).getLive()).rejects.toThrow("denied");
    await expect(mk(JSON.stringify({ message: "top msg" }), 422).getLive()).rejects.toThrow(
      "top msg",
    );
    await expect(mk("gateway error", 502).getLive()).rejects.toThrow("HTTP 502");
  });

  it("streams backfill and live WebSocket log events and cleans up on unsubscribe", () => {
    const src = createHttpTuiSource({
      baseUrl: "https://127.0.0.1:7024",
      internalKey: "tok",
      fetchFn: async () => new Response("{}"),
      wsFactory: (url) => new MockWebSocket(url) as unknown as WebSocket,
    });

    const received: LogEvent[] = [];
    const statuses: boolean[] = [];
    const unsub = src.subscribeLogs(
      (ev) => received.push(ev),
      (ok) => statuses.push(ok),
    );

    const ws = MockWebSocket.lastInstance!;
    expect(ws.url).toContain("wss://127.0.0.1:7024/ws/logs");
    ws.emitOpen();
    ws.emitMessage({
      type: "backfill",
      events: [{ ts: 1, level: "info", type: "system", requestId: null, msg: "boot" }],
    });
    ws.emitMessage({ ts: 2, level: "warn", type: "system", requestId: null, msg: "warn" });
    ws.emitMessage({ ping: true });
    ws.dispatchEvent(new MessageEvent("message", { data: "not-json" }));
    ws.dispatchEvent(new Event("error"));
    ws.emitClose();

    expect(statuses).toEqual([true, false, false]);
    expect(received.map((e) => e.msg)).toEqual(["boot", "warn"]);

    unsub();
    expect(ws.closed).toBe(true);

    // Reconnect scheduling when wsFactory throws synchronously -> advance fake timer
    vi.useFakeTimers();
    let wsAttempts = 0;
    const throwSrc = createHttpTuiSource({
      baseUrl: "http://127.0.0.1:7024",
      internalKey: "tok",
      fetchFn: async () => new Response("{}"),
      wsFactory: () => {
        wsAttempts++;
        throw new Error("ws fail");
      },
    });
    const throwStatuses: boolean[] = [];
    const unsub2 = throwSrc.subscribeLogs(
      () => {},
      (ok) => throwStatuses.push(ok),
    );
    vi.advanceTimersByTime(600);
    expect(wsAttempts).toBe(2);
    expect(throwStatuses).toEqual([false, false]);
    unsub2();
    vi.useRealTimers();
  });
});

afterEach(() => {
  vi.useRealTimers();
});
