import { afterEach, describe, expect, test, vi } from "bun:test";
import type { LogEvent } from "../../src/util/logger";
import {
  formatDuration,
  formatEvent,
  formatTime,
  shortenModel,
  shortenSession,
} from "../../src/util/terminal-format";

const ev = (overrides: Partial<LogEvent> = {}): LogEvent => ({
  ts: Date.now(),
  level: "info",
  type: "system",
  requestId: null,
  msg: "msg",
  ...overrides,
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("terminal-format helpers", () => {
  test("formatTime, shortenModel, shortenSession, formatDuration", () => {
    const d1 = new Date();
    d1.setHours(9, 7, 58, 0);
    expect(formatTime(d1.getTime())).toBe("09:07:58");
    d1.setHours(1, 5, 3, 0);
    expect(formatTime(d1.getTime())).toBe("01:05:03");

    expect(shortenModel("claude-3-5-sonnet-20241022")).toBe("claude-3-5-sonnet");
    expect(shortenModel("gpt-5.4-2026-03-05")).toBe("gpt-5.4");
    expect(shortenModel("gpt-4o")).toBe("gpt-4o");

    for (const [input, expected] of [
      ["user_abc_a885da1234567890", "a885da"],
      ["abcdef1234567890", "abcdef"],
      ["abc", "abc"],
      ["user123::Claude Code::default", "user12"],
      ["Cursor::default", "Cursor"],
      ["550e8400-e29b-41d4-a716-446655440000", "550e84"],
      ["::Claude Code::default", "unknown"],
      ["::", "unknown"],
      ["", "unknown"],
    ] as const) {
      expect(shortenSession(input)).toBe(expected);
    }

    expect([
      formatDuration(7500),
      formatDuration(1000),
      formatDuration(2400),
      formatDuration(350),
      formatDuration(0),
      formatDuration(999),
      formatDuration(350.7),
    ]).toEqual(["7.5s", "1s", "2.4s", "350ms", "0ms", "999ms", "351ms"]);
  });
});

describe("formatEvent", () => {
  test("formats system, request_start, request_end (success/cancelled/error), upstream_error, suppressed, and unknown", () => {
    for (const [level, tag] of [
      ["info", "INF"],
      ["warn", "WRN"],
      ["error", "ERR"],
      ["debug", "DBG"],
    ] as const) {
      const line = formatEvent(ev({ level, msg: `sys-${level}` }))!;
      expect(line).toContain(tag);
      expect(line).toContain(`sys-${level}`);
    }

    const startStream = formatEvent(
      ev({
        type: "request_start",
        requestId: "r1",
        data: {
          model: "claude-sonnet-4-20250514",
          stream: true,
          clientName: "Claude Code",
          sessionId: "user_abc_a885da1234",
        },
      }),
    )!;
    expect(startStream).toContain("──▶");
    expect(startStream).toContain("claude-sonnet-4");
    expect(startStream).not.toContain("20250514");
    expect(startStream).toContain("stream");
    expect(startStream).toContain("a885da");
    expect(
      formatEvent(ev({ type: "request_start", data: { model: "gpt-4o", stream: false } }))!,
    ).toContain("sync");

    const ok = formatEvent(
      ev({
        type: "request_end",
        data: {
          model: "gpt-5-mini",
          resolvedModel: "gpt-5.4-2026-03-05",
          statusCode: 200,
          status: "success",
          latencyMs: 7500,
          ttftMs: 2400,
          inputTokens: 243,
          outputTokens: 315,
          clientName: "Claude Code",
          sessionId: "user_abc_a885da1234",
        },
      }),
    )!;
    expect(ok).toContain("◀──");
    expect(ok).toContain("gpt-5.4");
    expect(ok).not.toContain("gpt-5-mini");
    expect(ok).toContain("ttft 2.4s");
    expect(ok).toContain("243→315 tok");

    const edgeRoute = formatEvent(
      ev({
        type: "request_end",
        data: {
          model: "gpt-5.6-sol",
          statusCode: 200,
          status: "success",
          latencyMs: 1200,
          originId: "jp4",
          routeHost: "jp4.tigon-royal.ts.net",
          clientName: "pi/1.12.0",
        },
      }),
    )!;
    expect(edgeRoute).toContain("jp4@jp4.tigon-royal.ts.net");
    const edgeLocal = formatEvent(
      ev({
        type: "request_end",
        data: {
          model: "gpt-5.6-sol",
          statusCode: 200,
          status: "success",
          latencyMs: 500,
          originId: "local",
        },
      }),
    )!;
    expect(edgeLocal).toContain("local");
    expect(edgeLocal).not.toContain("local@");
    expect(
      formatEvent(
        ev({
          type: "request_end",
          data: {
            model: "gpt-4o",
            statusCode: 200,
            status: "success",
            latencyMs: 100,
            ttftMs: null,
          },
        }),
      )!,
    ).not.toContain("ttft");

    for (const statusCode of [499, 200]) {
      const c = formatEvent(
        ev({
          level: "warn",
          type: "request_end",
          data: {
            model: "gpt-6-sol",
            status: "cancelled",
            statusCode,
            latencyMs: 40,
            error: "client cancelled",
          },
        }),
      )!;
      expect(c).toContain("—");
      expect(c).toContain(String(statusCode));
      expect(c).not.toContain("✗──");
      expect(c).not.toContain("◀──");
    }

    // Error extraction & truncation
    const errCases: Array<[string, string, string?]> = [
      ["upstream timeout", "upstream timeout"],
      [
        "The socket connection was closed unexpectedly. For more information, pass `verbose: true`",
        "socket connection was closed unexpectedly",
        "For more information",
      ],
      ['Failed: {"error":{"message":"Model missing"}}', "Model missing", '{"error"'],
      ['Rate limit: {"message":"Too many requests"}', "Too many requests", '{"message"'],
      ["Connection failed: {invalid json", "Connection failed"],
      [`prefix: {"error":{"message":"${"x".repeat(120)}"}}`, "…"],
      [`prefix: {"message":"${"y".repeat(120)}"}`, "…"],
      ["z".repeat(200), "…"],
    ];
    for (const [error, mustHave, mustNot] of errCases) {
      const line = formatEvent(
        ev({
          level: "error",
          type: "request_end",
          data: { model: "gpt-4o", statusCode: 500, status: "error", latencyMs: 500, error },
        }),
      )!;
      expect(line).toContain("✗──");
      expect(line).toContain(mustHave);
      if (mustNot) expect(line).not.toContain(mustNot);
    }

    const upErr = formatEvent(
      ev({ level: "error", type: "upstream_error", msg: "up fail", data: { error: "refused" } }),
    )!;
    expect(upErr).toContain("ERR");
    expect(upErr).toContain("refused");
    expect(formatEvent(ev({ level: "debug", type: "sse_chunk" }))).toBeNull();
    expect(formatEvent(ev({ level: "debug", type: "upstream_raw_sse" }))).toBeNull();
    expect(
      formatEvent(ev({ type: "totally-unknown" as LogEvent["type"], msg: "fallback" })),
    ).toContain("fallback");
  });

  test.each([true, false])("formats sparse events with NO_COLOR=%s", async (noColor) => {
    vi.stubEnv("NO_COLOR", noColor ? "1" : undefined);
    vi.resetModules();
    const mod = await import("../../src/util/terminal-format");
    const base = ev({ ts: 0, type: "request_start", msg: "fixture" });
    const start = mod.formatEvent(base)!;
    expect(start).toContain("unknown");
    expect(start.includes("\u001b[")).toBe(!noColor);
    const ok = mod.formatEvent({ ...base, type: "request_end", data: { statusCode: null } })!;
    expect(ok).toContain("200");
    expect(ok).toContain("0→0 tok");
    expect(ok).not.toContain("undefined");
    const fail = mod.formatEvent({ ...base, type: "request_end", data: { status: "error" } })!;
    expect(fail).toContain("err");
    expect(fail).not.toContain("undefined");
    expect(mod.formatEvent({ ...base, type: "upstream_error" })).toContain("fixture");
    expect(
      mod.formatEvent({ ...base, type: "system", level: "trace" as LogEvent["level"] }),
    ).toContain("TRACE");
  });
});
