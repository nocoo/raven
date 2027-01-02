"use client";

import useSWR from "swr";
import { Badge, LayerCard, Progress, Skeleton } from "@nocoo/basalt";
import { SectionRule } from "@nocoo/basalt/components/section-rule";
import type { SentinelStatus } from "@/lib/types";

const MAX_COOLDOWN_MS = 5 * 60_000;

async function fetchSentinel(url: string): Promise<SentinelStatus> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as SentinelStatus;
}

function formatAge(ts: number): string {
  if (!ts) return "never";
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  return `${Math.floor(sec / 3600)}h ago`;
}

export function SentinelStatusPanel({
  initialData = null,
}: {
  initialData?: SentinelStatus | null;
}) {
  const { data, error } = useSWR<SentinelStatus>("/api/sentinel-status", fetchSentinel, {
    refreshInterval: 5_000,
    ...(initialData ? { fallbackData: initialData } : {}),
  });

  if (error && !data) {
    return (
      <SectionRule title="Token Refresh Sentinel">
        <LayerCard>
          <p className="text-meta text-basalt-danger">
            Failed to load: {String(error.message ?? error)}
          </p>
        </LayerCard>
      </SectionRule>
    );
  }

  if (!data) {
    return (
      <SectionRule title="Token Refresh Sentinel">
        <LayerCard
          role="status"
          aria-label="Loading Token Refresh Sentinel"
          aria-busy="true"
          className="space-y-3"
        >
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-16 w-full" />
        </LayerCard>
      </SectionRule>
    );
  }

  if (!data.counters) {
    return (
      <SectionRule title="Token Refresh Sentinel">
        <LayerCard>
          <p className="text-meta text-basalt-muted-foreground">
            Copilot token sentinel is disabled in edge-only mode.
          </p>
        </LayerCard>
      </SectionRule>
    );
  }

  const c = data.counters;
  const inCooldown = data.cooldownRemainingMs > 0;
  const total401 = c.llm401TokenExpired + c.llm401Other + c.cacheModels401;
  const stats = [
    { label: "Status", value: data.active ? "Active" : "Idle" },
    { label: "Last Refresh", value: formatAge(data.lastSuccessAt) },
    { label: "Updated", value: String(c.refreshSucceededTokenUpdated) },
    { label: "401 Handled", value: String(total401) },
    { label: "Failures", value: String(c.refreshFailed) },
    { label: "Upstream Calls", value: String(c.refreshUpstreamCalls) },
  ];

  return (
    <SectionRule title="Token Refresh Sentinel">
      {error && (
        <p className="text-meta text-basalt-danger">Stale: {String(error.message ?? error)}</p>
      )}
      <LayerCard padding="none">
        <LayerCard.Header>
          <span className="text-sm font-semibold text-basalt-foreground">
            Copilot Token Lifecycle
          </span>
          <div className="flex items-center gap-2">
            {data.hasInflight && <Badge tone="info">Refreshing</Badge>}
            <Badge tone={inCooldown ? "warning" : data.active ? "success" : "neutral"}>
              {inCooldown
                ? `Cooldown ${Math.ceil(data.cooldownRemainingMs / 1000)}s`
                : data.active
                  ? "Steady"
                  : "Inactive"}
            </Badge>
          </div>
        </LayerCard.Header>
        <LayerCard.Body className="space-y-4">
          {inCooldown && (
            <Progress
              value={Math.min(100, Math.round((data.cooldownRemainingMs / MAX_COOLDOWN_MS) * 100))}
            />
          )}
          <dl className="grid grid-cols-2 gap-3 @min-[36rem]/page:grid-cols-3 @min-[54rem]/page:grid-cols-6">
            {stats.map((item) => (
              <div key={item.label} className="min-w-0 space-y-1">
                <dt className="text-xs text-basalt-muted-foreground">{item.label}</dt>
                <dd className="text-sm font-semibold tabular-nums text-basalt-foreground">
                  {item.value}
                </dd>
              </div>
            ))}
          </dl>
        </LayerCard.Body>
      </LayerCard>
    </SectionRule>
  );
}
