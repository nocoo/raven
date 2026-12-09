"use client";

import { LayerCard } from "@nocoo/basalt";
import { SectionRule } from "@nocoo/basalt/components/section-rule";
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Coins,
  Timer,
  Users,
  Zap,
} from "@nocoo/basalt/icons";
import { useEffect, useMemo, useState } from "react";
import { StatCard } from "@/components/stats/stat-card";
import type { LogEvent } from "@/hooks/use-log-stream";
import { formatCompact, formatLatency as fmtLatency, formatPercent } from "@/lib/chart-config";
import {
  type ConcurrencyBucket,
  ConcurrencyChart,
  type MinuteBucket,
  type ModelCount,
  ModelDistribution,
  RpmChart,
  type SessionInfo,
  SessionList,
  TimingChart,
  type TimingPoint,
} from "./logs-charts";

interface RequestEndData {
  ts: number;
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  ttftMs: number | null;
  processingMs: number | null;
  stream: boolean;
  status: string;
}

export function extractRequestEnds(events: LogEvent[]): RequestEndData[] {
  const results: RequestEndData[] = [];
  const seen = new Set<string>();
  for (const e of events) {
    if (e.type !== "request_end" || !e.data) continue;
    if (e.requestId) {
      if (seen.has(e.requestId)) continue;
      seen.add(e.requestId);
    }
    const d = e.data;
    results.push({
      ts: e.ts,
      model: (d.model as string) ?? "unknown",
      inputTokens: (d.inputTokens as number) ?? 0,
      outputTokens: (d.outputTokens as number) ?? 0,
      latencyMs: (d.latencyMs as number) ?? 0,
      ttftMs: (d.ttftMs as number) ?? null,
      processingMs: (d.processingMs as number) ?? null,
      stream: !!d.stream,
      status: (d.status as string) ?? "unknown",
    });
  }
  return results;
}

export function dedupEvents(events: LogEvent[]): LogEvent[] {
  const seen = new Set<string>();
  const result: LogEvent[] = [];
  for (const e of events) {
    if (!e.requestId) {
      result.push(e);
      continue;
    }
    const key = `${e.requestId}:${e.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(e);
  }
  return result.sort((a, b) => a.ts - b.ts);
}

export function computeSessionTracker(events: LogEvent[]) {
  const sessions = new Map<string, SessionInfo>();
  const ensureSession = (e: LogEvent): SessionInfo => {
    const d = e.data ?? {};
    const sessionId = (d.sessionId as string) || "unknown";
    let s = sessions.get(sessionId);
    if (!s) {
      s = {
        sessionId,
        clientName: (d.clientName as string) || "Unknown",
        clientVersion: (d.clientVersion as string) ?? null,
        accountName: (d.accountName as string) || "default",
        activeRequests: new Set(),
        totalRequests: 0,
        errorCount: 0,
        totalTokens: 0,
        lastActiveTs: e.ts,
        firstSeenTs: e.ts,
      };
      sessions.set(sessionId, s);
    }
    s.lastActiveTs = Math.max(s.lastActiveTs, e.ts);
    return s;
  };

  for (const e of dedupEvents(events)) {
    if (e.type === "request_start") {
      const s = ensureSession(e);
      if (e.requestId) s.activeRequests.add(e.requestId);
    } else if (e.type === "request_end") {
      const s = ensureSession(e);
      const d = e.data ?? {};
      if (e.requestId) s.activeRequests.delete(e.requestId);
      s.totalRequests++;
      if ((d.status as string) === "error") s.errorCount++;
      s.totalTokens += ((d.inputTokens as number) ?? 0) + ((d.outputTokens as number) ?? 0);
    }
  }

  const allSessions = [...sessions.values()].sort((a, b) => b.lastActiveTs - a.lastActiveTs);
  const activeSessions = allSessions.filter((s) => s.activeRequests.size > 0);
  const totalActiveRequests = activeSessions.reduce((sum, s) => sum + s.activeRequests.size, 0);
  return {
    sessions: allSessions,
    activeSessions,
    activeCount: activeSessions.length,
    totalActiveRequests,
  };
}

export function useSessionTracker(events: LogEvent[]) {
  return useMemo(() => computeSessionTracker(events), [events]);
}

export function computeConcurrencyTimeline(events: LogEvent[]): ConcurrencyBucket[] {
  const intervals = new Map<string, { sessionId: string; startTs: number; endTs: number | null }>();
  for (const e of dedupEvents(events)) {
    if (!e.requestId) continue;
    if (e.type === "request_start") {
      intervals.set(e.requestId, {
        sessionId: (e.data?.sessionId as string) || "unknown",
        startTs: e.ts,
        endTs: null,
      });
    } else if (e.type === "request_end") {
      const iv = intervals.get(e.requestId);
      if (iv) iv.endTs = e.ts;
    }
  }
  const bucketMap = new Map<number, Set<string>>();
  const now = Date.now();
  for (const { sessionId, startTs, endTs } of intervals.values()) {
    const startB = Math.floor(startTs / 60_000) * 60_000;
    const endB = Math.floor((endTs ?? now) / 60_000) * 60_000;
    for (let b = startB; b <= endB; b += 60_000) {
      let set = bucketMap.get(b);
      if (!set) {
        set = new Set();
        bucketMap.set(b, set);
      }
      set.add(sessionId);
    }
  }
  return [...bucketMap.entries()]
    .map(([minute, set]) => ({ minute, sessions: set.size }))
    .sort((a, b) => a.minute - b.minute)
    .slice(-30);
}

function useMinuteTick(): number {
  const [tick, setTick] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null;
    const timeout = setTimeout(
      () => {
        setTick(Math.floor(Date.now() / 60_000) * 60_000);
        interval = setInterval(() => setTick(Math.floor(Date.now() / 60_000) * 60_000), 60_000);
      },
      60_000 - (Date.now() % 60_000),
    );
    return () => {
      clearTimeout(timeout);
      if (interval) clearInterval(interval);
    };
  }, []);
  return tick;
}

export function useConcurrencyTimeline(events: LogEvent[]): ConcurrencyBucket[] {
  const minuteTick = useMinuteTick();
  // biome-ignore lint/correctness/useExhaustiveDependencies: minuteTick forces periodic recomputation for in-progress timelines
  return useMemo(() => computeConcurrencyTimeline(events), [events, minuteTick]);
}

function useLogStats(events: LogEvent[]) {
  return useMemo(() => {
    const ends = extractRequestEnds(events);
    let errors = 0;
    let latencySum = 0;
    let totalInput = 0;
    let totalOutput = 0;
    let ttftSum = 0;
    let ttftCount = 0;
    const buckets = new Map<number, MinuteBucket>();
    const models = new Map<string, number>();

    for (const e of ends) {
      if (e.status === "error") errors++;
      latencySum += e.latencyMs;
      totalInput += e.inputTokens;
      totalOutput += e.outputTokens;
      if (e.ttftMs !== null) {
        ttftSum += e.ttftMs;
        ttftCount++;
      }
      const minute = Math.floor(e.ts / 60_000) * 60_000;
      const b = buckets.get(minute) ?? { minute, count: 0, errors: 0 };
      b.count++;
      if (e.status === "error") b.errors++;
      buckets.set(minute, b);
      models.set(e.model, (models.get(e.model) ?? 0) + 1);
    }

    const total = ends.length;
    const timingPoints: TimingPoint[] = ends.slice(-50).map((e, index) => ({ index, ...e }));
    const minuteBuckets = [...buckets.values()].sort((a, b) => a.minute - b.minute).slice(-30);
    const modelDist: ModelCount[] = [...models.entries()]
      .map(([model, count]) => ({ model, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);

    return {
      total,
      errors,
      errorRate: total > 0 ? errors / total : 0,
      avgLatency: total > 0 ? latencySum / total : 0,
      totalTokens: totalInput + totalOutput,
      totalInput,
      totalOutput,
      avgTtft: ttftCount > 0 ? ttftSum / ttftCount : 0,
      ttftCount,
      minuteBuckets,
      modelDist,
      timingPoints,
    };
  }, [events]);
}

function StatsSections({
  stats,
  sessionTracker,
  concurrencyData,
  idSuffix,
}: {
  stats: ReturnType<typeof useLogStats>;
  sessionTracker: ReturnType<typeof useSessionTracker>;
  concurrencyData: ConcurrencyBucket[];
  idSuffix: string;
}) {
  const hasData = stats.total > 0;
  const hasSessions = sessionTracker.sessions.length > 0;

  return (
    <>
      <SectionRule title="Requests">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <StatCard
              variant="compact"
              icon={Activity}
              label="Requests"
              value={formatCompact(stats.total)}
              {...(stats.errors > 0 && { detail: `${stats.errors} failed` })}
            />
            <StatCard
              variant="compact"
              icon={AlertTriangle}
              label="Error Rate"
              value={hasData ? formatPercent(stats.errorRate) : "—"}
              accent={
                stats.errorRate > 0.1 ? "danger" : stats.errorRate > 0 ? "warning" : "success"
              }
            />
            <StatCard
              variant="compact"
              icon={Zap}
              label="Avg TTFT"
              value={hasData && stats.ttftCount > 0 ? fmtLatency(stats.avgTtft) : "—"}
              {...(hasData && stats.ttftCount > 0 && { detail: `${stats.ttftCount} streaming` })}
              accent={
                stats.avgTtft > 5_000 ? "danger" : stats.avgTtft > 2_000 ? "warning" : "default"
              }
            />
            <StatCard
              variant="compact"
              icon={Timer}
              label="Avg Duration"
              value={hasData ? fmtLatency(stats.avgLatency) : "—"}
              accent={
                stats.avgLatency > 10_000
                  ? "danger"
                  : stats.avgLatency > 5_000
                    ? "warning"
                    : "default"
              }
            />
          </div>
          {hasData && (
            <>
              <RpmChart data={stats.minuteBuckets} gradientId={`logRpmFill${idSuffix}`} />
              <TimingChart data={stats.timingPoints} />
            </>
          )}
        </div>
      </SectionRule>

      {hasData && (
        <SectionRule title="Models">
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <StatCard
                variant="compact"
                icon={Coins}
                label="Tokens"
                value={formatCompact(stats.totalTokens)}
                detail={`in ${formatCompact(stats.totalInput)} · out ${formatCompact(stats.totalOutput)}`}
              />
            </div>
            <ModelDistribution data={stats.modelDist} />
          </div>
        </SectionRule>
      )}

      {hasSessions && (
        <SectionRule title="Sessions">
          <div className="space-y-3">
            <StatCard
              variant="compact"
              icon={Users}
              label="Active Sessions"
              value={String(sessionTracker.activeCount)}
              {...(sessionTracker.activeCount > 0 && {
                detail: `${sessionTracker.totalActiveRequests} in-flight`,
              })}
              accent={
                sessionTracker.activeCount > 3
                  ? "warning"
                  : sessionTracker.activeCount > 0
                    ? "success"
                    : "default"
              }
            />
            <ConcurrencyChart data={concurrencyData} gradientId={`logConcurrencyFill${idSuffix}`} />
            <SessionList sessions={sessionTracker.sessions} />
          </div>
        </SectionRule>
      )}

      {!hasData && !hasSessions && (
        <div className="flex items-center justify-center rounded-md border border-dashed py-8 text-xs text-basalt-muted-foreground">
          Stats will appear as requests arrive
        </div>
      )}
    </>
  );
}

export function LogsStats({ events }: { events: LogEvent[] }) {
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const stats = useLogStats(events);
  const sessionTracker = useSessionTracker(events);
  const concurrencyData = useConcurrencyTimeline(events);
  const hasData = stats.total > 0;
  const hasSessions = sessionTracker.sessions.length > 0;

  return (
    <>
      <section
        aria-label="Log statistics"
        className="hidden @min-[42rem]/logs:flex w-72 shrink-0 flex-col gap-6 overflow-y-auto"
      >
        <StatsSections
          stats={stats}
          sessionTracker={sessionTracker}
          concurrencyData={concurrencyData}
          idSuffix=""
        />
      </section>

      <LayerCard
        padding="none"
        className="@min-[42rem]/logs:hidden -order-1 shrink-0 overflow-y-auto max-h-[50%]"
      >
        <button
          type="button"
          onClick={() => setMobileExpanded(!mobileExpanded)}
          className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium hover:bg-basalt-background/50 transition-colors"
        >
          <span className="flex items-center gap-2">
            <Activity className="size-4 text-basalt-muted-foreground" />
            Stats
            {(hasData || hasSessions) && (
              <span className="text-xs font-normal text-basalt-muted-foreground tabular-nums">
                {stats.total} req · {hasData ? fmtLatency(stats.avgLatency) : "—"} avg ·{" "}
                {formatCompact(stats.totalTokens)} tok
                {hasSessions && ` · ${sessionTracker.activeCount} sessions`}
              </span>
            )}
          </span>
          {mobileExpanded ? (
            <ChevronUp className="size-4 text-basalt-muted-foreground" />
          ) : (
            <ChevronDown className="size-4 text-basalt-muted-foreground" />
          )}
        </button>
        {mobileExpanded && (
          <div className="border-t px-3 pb-3 pt-2 space-y-6">
            <StatsSections
              stats={stats}
              sessionTracker={sessionTracker}
              concurrencyData={concurrencyData}
              idSuffix="Mobile"
            />
          </div>
        )}
      </LayerCard>
    </>
  );
}
