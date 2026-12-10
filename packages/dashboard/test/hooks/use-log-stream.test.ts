// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { LogEvent } from "@/hooks/use-log-stream";

type ESListener = (e: MessageEvent) => void;

class MockEventSource {
  static instances: MockEventSource[] = [];
  readyState = 0;
  close = vi.fn(() => {
    this.readyState = 2;
  });
  private listeners: Record<string, ESListener[]> = {};

  constructor(public url: string) {
    MockEventSource.instances.push(this);
  }
  addEventListener(type: string, handler: ESListener) {
    this.listeners[type] ??= [];
    this.listeners[type].push(handler);
  }
  removeEventListener(type: string, handler: ESListener) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((h) => h !== handler);
  }
  emit(type: string, data?: string) {
    for (const h of this.listeners[type] ?? []) h(new MessageEvent(type, { data }));
  }
}

beforeEach(() => {
  MockEventSource.instances = [];
  vi.stubGlobal("EventSource", MockEventSource);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const importHook = async () => (await import("@/hooks/use-log-stream")).useLogStream;
const lastES = () => {
  const es = MockEventSource.instances.at(-1);
  if (!es) throw new Error("No MockEventSource instance found");
  return es;
};
const logData = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ ts: Date.now(), level: "info", type: "request_start", msg: "m", ...overrides });
const emitLogs = (items: Array<Record<string, unknown>>) =>
  act(() => {
    for (const item of items) lastES().emit("log", logData(item));
  });

describe("useLogStream", () => {
  it("builds EventSource URL from options and skips when disabled", async () => {
    const useLogStream = await importHook();
    renderHook(() => useLogStream());
    expect(lastES().url).toBe("/api/logs/stream?level=info");

    renderHook(() => useLogStream({ level: "debug", requestId: "req-abc" }));
    const params = new URL(lastES().url, "http://localhost").searchParams;
    expect(params.get("level")).toBe("debug");
    expect(params.get("requestId")).toBe("req-abc");

    const before = MockEventSource.instances.length;
    renderHook(() => useLogStream({ enabled: false }));
    expect(MockEventSource.instances).toHaveLength(before);
  });

  it("appends events with monotonic _seq, ignores malformed JSON, caps at maxEvents, and advances eventSeq", async () => {
    const useLogStream = await importHook();
    const { result } = renderHook(() => useLogStream({ maxEvents: 3 }));
    expect(result.current.connected).toBe(false);
    expect(result.current.eventSeq).toBe(0);

    act(() => {
      lastES().emit("connected");
      lastES().emit("log", "not-json{{{");
    });
    expect(result.current.connected).toBe(true);
    expect(result.current.events).toHaveLength(0);

    emitLogs([0, 1, 2, 3, 4].map((i) => ({ msg: `msg-${i}`, ts: 1000 + i })));
    expect(result.current.events.map((e) => e.msg)).toEqual(["msg-2", "msg-3", "msg-4"]);
    expect(result.current.events.map((e) => e._seq)).toEqual([3, 4, 5]);
    expect(result.current.eventSeq).toBe(5);

    emitLogs([
      { msg: "twin-a", ts: 42 },
      { msg: "twin-b", ts: 42 },
    ]);
    expect(result.current.events.slice(-2).map((e) => e._seq)).toEqual([6, 7]);
    expect(result.current.eventSeq).toBe(7);

    act(() => result.current.clear());
    expect(result.current.events).toHaveLength(0);
    expect(result.current.eventSeq).toBe(8);
  });

  it("invokes onBeforeAppend before state updates, swallows exceptions, and fires once on unpause flush", async () => {
    const useLogStream = await importHook();
    const seenLengths: number[] = [];
    let latest: LogEvent[] = [];
    const { result } = renderHook(() =>
      useLogStream({
        onBeforeAppend: () => {
          seenLengths.push(latest.length);
        },
      }),
    );
    latest = result.current.events;
    emitLogs([{ msg: "first" }]);
    latest = result.current.events;
    emitLogs([{ msg: "second" }]);
    expect(seenLengths).toEqual([0, 1]);

    act(() => result.current.setPaused(true));
    emitLogs([{ msg: "b1" }, { msg: "b2" }, { msg: "b3" }]);
    expect(seenLengths).toHaveLength(2);
    expect(result.current.events).toHaveLength(2);

    act(() => result.current.setPaused(false));
    expect(seenLengths).toHaveLength(3);
    expect(result.current.events).toHaveLength(5);

    const throwing = renderHook(() =>
      useLogStream({
        onBeforeAppend: () => {
          throw new Error("boom");
        },
      }),
    );
    emitLogs([{ msg: "still-arrives" }]);
    expect(throwing.result.current.events.map((e) => e.msg)).toEqual(["still-arrives"]);
  });

  it("buffers while paused, respects maxEvents and eventSeq on flush, and clears buffer on clear()", async () => {
    const useLogStream = await importHook();
    const { result } = renderHook(() => useLogStream({ maxEvents: 2 }));
    emitLogs([{ msg: "pre" }]);
    act(() => result.current.setPaused(true));
    const seqBefore = result.current.eventSeq;
    emitLogs([{ msg: "buf-1" }, { msg: "buf-2" }, { msg: "buf-3" }]);
    expect(result.current.eventSeq).toBe(seqBefore);
    expect(result.current.events.map((e) => e.msg)).toEqual(["pre"]);

    act(() => result.current.setPaused(false));
    expect(result.current.events.map((e) => e.msg)).toEqual(["buf-2", "buf-3"]);
    expect(result.current.eventSeq).toBe(seqBefore + 3);

    act(() => result.current.setPaused(true));
    emitLogs([{ msg: "dropped" }]);
    act(() => result.current.clear());
    act(() => result.current.setPaused(false));
    expect(result.current.events).toHaveLength(0);
  });

  it("reconnects on disconnected/error with dedup, exponential backoff, and reset on connected", async () => {
    const useLogStream = await importHook();
    const { result } = renderHook(() => useLogStream());

    const first = lastES();
    act(() => {
      first.emit("disconnected");
      first.emit("error");
    });
    expect(first.close).toHaveBeenCalled();

    const after0 = MockEventSource.instances.length;
    act(() => vi.advanceTimersByTime(1000));
    expect(MockEventSource.instances).toHaveLength(after0 + 1);

    for (const delay of [2000, 4000]) {
      act(() => lastES().emit("error"));
      const before = MockEventSource.instances.length;
      act(() => vi.advanceTimersByTime(delay - 1));
      expect(MockEventSource.instances).toHaveLength(before);
      act(() => vi.advanceTimersByTime(1));
      expect(MockEventSource.instances).toHaveLength(before + 1);
    }

    act(() => lastES().emit("connected"));
    expect(result.current.connected).toBe(true);
    act(() => lastES().emit("disconnected"));
    const beforeReset = MockEventSource.instances.length;
    act(() => vi.advanceTimersByTime(1000));
    expect(MockEventSource.instances).toHaveLength(beforeReset + 1);
  });

  it("reconnects on level change and cleans up EventSource + timers on unmount", async () => {
    const useLogStream = await importHook();
    const { result, unmount } = renderHook(() => useLogStream());
    const first = lastES();

    act(() => result.current.setLevel("debug"));
    expect(first.close).toHaveBeenCalled();
    expect(new URL(lastES().url, "http://localhost").searchParams.get("level")).toBe("debug");

    const current = lastES();
    act(() => current.emit("disconnected"));
    const count = MockEventSource.instances.length;
    unmount();
    expect(current.close).toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(5000));
    expect(MockEventSource.instances).toHaveLength(count);
  });
});
