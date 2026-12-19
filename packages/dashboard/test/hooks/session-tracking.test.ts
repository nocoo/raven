import { describe, it, expect } from "bun:test";
import {
  dedupEvents,
  extractRequestEnds,
  computeSessionTracker,
  computeConcurrencyTimeline,
} from "@/app/logs/logs-stats";
import type { LogEvent } from "@/hooks/use-log-stream";

let idCounter = 0;
const makeEvent = (overrides: Partial<LogEvent> = {}): LogEvent => ({
  ts: Date.now() + idCounter++,
  level: "info",
  type: "request_start",
  msg: "test",
  ...overrides,
});

const reqStart = (
  requestId: string,
  opts: {
    sessionId?: string;
    clientName?: string;
    clientVersion?: string;
    ts?: number;
  } = {},
) =>
  makeEvent({
    type: "request_start",
    requestId,
    ts: opts.ts ?? Date.now() + idCounter++,
    data: {
      sessionId: opts.sessionId ?? "session-1",
      clientName: opts.clientName ?? "Claude Code",
      clientVersion: opts.clientVersion ?? "1.0.0",
      accountName: "default",
      path: "/v1/messages",
      model: "claude-sonnet-4",
    },
  });

const reqEnd = (
  requestId: string,
  opts: {
    sessionId?: string;
    status?: string;
    inputTokens?: number;
    outputTokens?: number;
    ts?: number;
  } = {},
) =>
  makeEvent({
    type: "request_end",
    requestId,
    ts: opts.ts ?? Date.now() + idCounter++,
    data: {
      sessionId: opts.sessionId ?? "session-1",
      clientName: "Claude Code",
      clientVersion: "1.0.0",
      accountName: "default",
      status: opts.status ?? "success",
      inputTokens: opts.inputTokens ?? 100,
      outputTokens: opts.outputTokens ?? 50,
      latencyMs: 1200,
      model: "claude-sonnet-4",
    },
  });

describe("dedupEvents", () => {
  it("deduplicates by requestId:type, preserves system events, and sorts by timestamp", () => {
    expect(dedupEvents([])).toEqual([]);
    const result = dedupEvents([
      makeEvent({ requestId: "r1", type: "request_end", ts: 3000 }),
      makeEvent({ requestId: "r1", type: "request_start", ts: 1000 }),
      makeEvent({ requestId: "r1", type: "request_start", ts: 1001 }),
      makeEvent({ type: "system" as LogEvent["type"], ts: 2000, msg: "sys-1" }),
      makeEvent({ type: "system" as LogEvent["type"], ts: 2500, msg: "sys-2" }),
    ]);
    expect(result.map((e) => [e.requestId, e.type, e.ts])).toEqual([
      ["r1", "request_start", 1000],
      [undefined, "system", 2000],
      [undefined, "system", 2500],
      ["r1", "request_end", 3000],
    ]);
  });
});

describe("computeSessionTracker", () => {
  it("tracks concurrent/active sessions, tokens, errors, ordering, and replay dedup", () => {
    expect(computeSessionTracker([])).toMatchObject({
      sessions: [],
      activeCount: 0,
      totalActiveRequests: 0,
    });

    const dupStart = reqStart("r1", {
      sessionId: "sid-old",
      clientVersion: "1.2.3",
      ts: 1000,
    });
    const dupEnd = reqEnd("r1", {
      sessionId: "sid-old",
      status: "error",
      inputTokens: 100,
      outputTokens: 50,
      ts: 2000,
    });
    const res = computeSessionTracker([
      dupStart,
      dupEnd,
      { ...dupStart },
      { ...dupEnd },
      reqStart("r2", { sessionId: "sid-old", ts: 2100 }),
      reqEnd("r2", { sessionId: "sid-old", inputTokens: 200, outputTokens: 100, ts: 2200 }),
      reqStart("r3", { sessionId: "sid-new", clientName: "Cursor", ts: 5000 }),
      reqStart("r4", { sessionId: "sid-new", clientName: "Cursor", ts: 5100 }),
    ]);

    expect(res.sessions.map((s) => s.sessionId)).toEqual(["sid-new", "sid-old"]);
    expect(res.activeCount).toBe(1);
    expect(res.activeSessions.map((s) => s.sessionId)).toEqual(["sid-new"]);
    expect(res.totalActiveRequests).toBe(2);
    expect(res.sessions[1]).toMatchObject({
      clientVersion: "1.2.3",
      totalRequests: 2,
      totalTokens: 450,
      errorCount: 1,
    });
    expect(res.sessions[1]?.activeRequests.size).toBe(0);
  });

  it("handles orphan request_end and missing sessionId", () => {
    const res = computeSessionTracker([
      reqEnd("orphan", { sessionId: "sid-1", inputTokens: 50, outputTokens: 25, ts: 5000 }),
      makeEvent({ type: "request_start", requestId: "no-sid", ts: 1000, data: {} }),
    ]);
    expect(res.sessions[0]).toMatchObject({
      sessionId: "sid-1",
      totalRequests: 1,
      totalTokens: 75,
    });
    expect(res.sessions[1]?.sessionId).toBe("unknown");
  });
});

describe("computeConcurrencyTimeline", () => {
  it("counts distinct sessions per minute, spans long/in-progress requests, caps at 30 buckets, and deduplicates", () => {
    expect(computeConcurrencyTimeline([])).toEqual([]);
    const base = Math.floor(Date.now() / 60_000) * 60_000;

    const s1 = reqStart("r1", { sessionId: "sid-1", ts: base + 1000 });
    const e1 = reqEnd("r1", { sessionId: "sid-1", ts: base + 130_000 });
    const timeline = computeConcurrencyTimeline([
      s1,
      e1,
      { ...s1 },
      { ...e1 },
      reqStart("r2", { sessionId: "sid-2", ts: base + 2000 }),
    ]);
    expect(timeline.find((b) => b.minute === base)?.sessions).toBe(2);
    const spanned = timeline.filter((b) => b.minute >= base && b.minute <= base + 120_000);
    expect(spanned).toHaveLength(3);
    for (let i = 1; i < timeline.length; i++) {
      expect(timeline[i]!.minute).toBeGreaterThan(timeline[i - 1]!.minute);
    }

    const capped = computeConcurrencyTimeline([
      reqStart("long", { sessionId: "sid-1", ts: base - 60 * 60_000 }),
      reqEnd("long", { sessionId: "sid-1", ts: base + 1000 }),
    ]);
    expect(capped.length).toBeLessThanOrEqual(30);
  });
});

describe("extractRequestEnds", () => {
  it("extracts request_end events, deduplicates replays, preserves id-less events, and skips empty data", () => {
    const end1 = reqEnd("r1", { ts: 2000, inputTokens: 100, outputTokens: 50 });
    const end2 = reqEnd("r2", { ts: 3000, inputTokens: 200, outputTokens: 100 });
    const result = extractRequestEnds([
      reqStart("r1", { ts: 1000 }),
      end1,
      end2,
      { ...end1 },
      { ...end1 },
      makeEvent({ type: "request_end", requestId: "no-data", ts: 3500 }),
      makeEvent({
        type: "request_end",
        ts: 4000,
        data: { model: "m", inputTokens: 10, outputTokens: 5, latencyMs: 50, status: "success" },
      }),
      makeEvent({
        type: "request_end",
        ts: 4100,
        data: { model: "m", inputTokens: 20, outputTokens: 10, latencyMs: 60, status: "success" },
      }),
    ]);
    expect(result).toHaveLength(4);
    expect(result[0]).toMatchObject({ inputTokens: 100, outputTokens: 50 });
  });
});
