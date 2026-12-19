import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import {
  disableTerminalSink,
  enableTerminalSink,
  LEVEL_ORDER,
  type LogEvent,
  logEmitter,
  logger,
  setLogLevel,
} from "../../src/util/logger";

const makeEvent = (overrides: Partial<LogEvent> = {}): LogEvent => ({
  ts: Date.now(),
  level: "info",
  type: "system",
  requestId: null,
  msg: "test event",
  ...overrides,
});

describe("LogEmitter & LEVEL_ORDER", () => {
  beforeEach(() => {
    logEmitter.clearBuffer();
    logEmitter.removeAllListeners("log");
  });

  test("orders log levels, buffers up to 200 items, returns copies, and notifies/removes listeners synchronously", () => {
    expect(LEVEL_ORDER.debug).toBeLessThan(LEVEL_ORDER.info);
    expect(LEVEL_ORDER.info).toBeLessThan(LEVEL_ORDER.warn);
    expect(LEVEL_ORDER.warn).toBeLessThan(LEVEL_ORDER.error);

    const a: string[] = [];
    const b: string[] = [];
    const listenerA = (e: LogEvent) => a.push(e.msg);
    logEmitter.on("log", listenerA);
    logEmitter.on("log", (e: LogEvent) => b.push(e.msg));

    const rich = makeEvent({
      ts: 1700000000000,
      level: "error",
      type: "upstream_error",
      requestId: "req-123",
      msg: "first",
      data: { statusCode: 502, body: "bad gateway" },
    });
    logEmitter.emitLog(rich);
    logEmitter.off("log", listenerA);
    logEmitter.emitLog(makeEvent({ msg: "second" }));

    expect(a).toEqual(["first"]);
    expect(b).toEqual(["first", "second"]);
    expect(logEmitter.bufferSize).toBe(2);
    const snap1 = logEmitter.getRecent();
    const snap2 = logEmitter.getRecent();
    expect(snap1).not.toBe(snap2);
    expect(snap1[0]).toEqual(rich);

    // Ring buffer caps at 200 and evicts oldest
    logEmitter.clearBuffer();
    expect(logEmitter.bufferSize).toBe(0);
    for (let i = 0; i < 210; i++) logEmitter.emitLog(makeEvent({ msg: `event-${i}` }));
    expect(logEmitter.bufferSize).toBe(200);
    const recent = logEmitter.getRecent();
    expect([recent[0]?.msg, recent[199]?.msg]).toEqual(["event-10", "event-209"]);
  });
});

describe("terminal sink & logger convenience API", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    disableTerminalSink();
    setLogLevel("info");
    vi.restoreAllMocks();
  });

  test("routes levels to console methods, enforces idempotency and log-level filtering", () => {
    disableTerminalSink();
    enableTerminalSink();
    enableTerminalSink(); // idempotent

    logEmitter.emitLog(makeEvent({ level: "info", msg: "i" }));
    logEmitter.emitLog(makeEvent({ level: "warn", msg: "w" }));
    logEmitter.emitLog(makeEvent({ level: "error", msg: "e" }));
    logEmitter.emitLog(makeEvent({ level: "debug", msg: "d-hidden" }));
    expect([
      logSpy.mock.calls.length,
      warnSpy.mock.calls.length,
      errorSpy.mock.calls.length,
    ]).toEqual([1, 1, 1]);

    setLogLevel("debug");
    logEmitter.emitLog(makeEvent({ level: "debug", msg: "d-shown" }));
    expect(logSpy).toHaveBeenCalledTimes(2);

    logEmitter.emitLog(
      makeEvent({
        type: "request_end",
        requestId: "r1",
        data: {
          model: "gpt-4o",
          latencyMs: 100,
          statusCode: 200,
          status: "success",
          inputTokens: 50,
          outputTokens: 20,
        },
      }),
    );
    expect(String(logSpy.mock.calls.at(-1)?.[0])).toContain("50→20 tok");

    disableTerminalSink();
    logEmitter.emitLog(makeEvent({ level: "info", msg: "after-stop" }));
    expect(logSpy).toHaveBeenCalledTimes(3);
  });

  test("logger.{debug,info,warn,error} emit system events", () => {
    const events: LogEvent[] = [];
    const h = (e: LogEvent) => events.push(e);
    logEmitter.on("log", h);
    try {
      logger.debug("d");
      logger.info("i");
      logger.warn("w");
      logger.error("e");
      expect(events.map((e) => e.level)).toEqual(["debug", "info", "warn", "error"]);
    } finally {
      logEmitter.off("log", h);
    }
  });
});
