"use client";

import { Badge, LayerCard } from "@nocoo/basalt";
import { ChartTooltip, ChartTooltipRow, GRID_PROPS } from "@nocoo/basalt/components/chart";
import { Circle } from "@nocoo/basalt/icons";
import type { ReactNode } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ANIMATION_PROPS,
  AXIS_CONFIG,
  BAR_RADIUS,
  CHART_COLORS,
  CHART_HEIGHTS,
  formatBucketTime,
  formatCompact,
  formatLatency,
  formatPercent,
  getChartColor,
  RESPONSIVE_CONTAINER_PROPS,
} from "@/lib/chart-config";
import { cn } from "@/lib/utils";

export interface MinuteBucket {
  minute: number;
  count: number;
  errors: number;
}
export interface ModelCount {
  model: string;
  count: number;
}
export interface TimingPoint {
  index: number;
  latencyMs: number;
  ttftMs: number | null;
  processingMs: number | null;
  model: string;
  stream: boolean;
  ts: number;
}
export interface ConcurrencyBucket {
  minute: number;
  sessions: number;
}
export interface SessionInfo {
  sessionId: string;
  clientName: string;
  clientVersion: string | null;
  accountName: string;
  activeRequests: Set<string>;
  totalRequests: number;
  errorCount: number;
  totalTokens: number;
  lastActiveTs: number;
  firstSeenTs: number;
}

function ChartCard({
  title,
  height,
  ariaLabel,
  children,
}: {
  title: ReactNode;
  height: number;
  ariaLabel: string;
  children: ReactNode;
}) {
  return (
    <LayerCard padding="none">
      <LayerCard.Header>
        <span className="text-sm font-semibold text-basalt-foreground">{title}</span>
      </LayerCard.Header>
      <LayerCard.Body>
        <div style={{ height }} role="img" aria-label={ariaLabel}>
          <ResponsiveContainer {...RESPONSIVE_CONTAINER_PROPS}>{children}</ResponsiveContainer>
        </div>
      </LayerCard.Body>
    </LayerCard>
  );
}

function MiniAreaChart<T extends { minute: number }>({
  title,
  data,
  dataKey,
  color,
  gradientId,
  type,
  ariaLabel,
  tooltip,
}: {
  title: string;
  data: T[];
  dataKey: string;
  color: string;
  gradientId: string;
  type: "monotone" | "stepAfter";
  ariaLabel: string;
  tooltip: (label: number | undefined, row: T) => ReactNode;
}) {
  if (data.length < 2) return null;
  return (
    <ChartCard title={title} height={CHART_HEIGHTS.compact} ariaLabel={ariaLabel}>
      <AreaChart data={data}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor={color} stopOpacity={0.3} />
            <stop offset="95%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid {...GRID_PROPS} />
        <XAxis dataKey="minute" tickFormatter={formatBucketTime} {...AXIS_CONFIG} />
        <YAxis allowDecimals={false} {...AXIS_CONFIG} width={30} />
        <Tooltip
          content={({ active, payload, label }) => {
            const row = payload?.[0]?.payload as T | undefined;
            return active && row ? (
              <ChartTooltip>{tooltip(Number(label), row)}</ChartTooltip>
            ) : null;
          }}
        />
        <Area
          type={type}
          dataKey={dataKey}
          stroke={color}
          fill={`url(#${gradientId})`}
          strokeWidth={2}
          {...ANIMATION_PROPS}
        />
      </AreaChart>
    </ChartCard>
  );
}

export function RpmChart({
  data,
  gradientId = "rpmFill",
}: {
  data: MinuteBucket[];
  gradientId?: string;
}) {
  const total = data.reduce((s, b) => s + b.count, 0);
  const peak = data.length ? Math.max(...data.map((b) => b.count)) : 0;
  return (
    <MiniAreaChart
      title="Requests / min"
      data={data}
      dataKey="count"
      color={CHART_COLORS.primary}
      gradientId={gradientId}
      type="monotone"
      ariaLabel={`Requests per minute chart. ${total} total requests over ${data.length} minutes. Peak: ${peak} requests/min.`}
      tooltip={(label, row) => (
        <>
          {label ? <p className="mb-1 font-medium">{formatBucketTime(label)}</p> : null}
          <ChartTooltipRow color={CHART_COLORS.primary} label="Requests" value={row.count} />
          {row.errors > 0 && (
            <ChartTooltipRow color={CHART_COLORS.danger} label="Errors" value={row.errors} />
          )}
        </>
      )}
    />
  );
}

export function ConcurrencyChart({
  data,
  gradientId = "concurrencyFill",
}: {
  data: ConcurrencyBucket[];
  gradientId?: string;
}) {
  const peak = data.length ? Math.max(...data.map((b) => b.sessions)) : 0;
  const color = getChartColor(1);
  return (
    <MiniAreaChart
      title="Concurrent sessions"
      data={data}
      dataKey="sessions"
      color={color}
      gradientId={gradientId}
      type="stepAfter"
      ariaLabel={`Concurrent sessions chart over ${data.length} minutes. Peak: ${peak} sessions.`}
      tooltip={(label, row) => (
        <>
          {label ? <p className="mb-1 font-medium">{formatBucketTime(label)}</p> : null}
          <ChartTooltipRow color={color} label="Sessions" value={row.sessions} />
        </>
      )}
    />
  );
}

export function ModelDistribution({ data }: { data: ModelCount[] }) {
  if (data.length === 0) return null;
  return (
    <ChartCard
      title="Models"
      height={Math.max(100, data.length * 28)}
      ariaLabel={`Model distribution across ${data.length} models.`}
    >
      <BarChart data={data} layout="vertical" margin={{ left: 0, right: 8 }}>
        <XAxis type="number" hide />
        <YAxis type="category" dataKey="model" width={110} {...AXIS_CONFIG} />
        <Tooltip
          content={({ active, payload }) => {
            const d = payload?.[0]?.payload as ModelCount | undefined;
            return active && d ? (
              <ChartTooltip>
                <p className="mb-1 font-medium">{d.model}</p>
                <ChartTooltipRow label="Requests" value={d.count} />
              </ChartTooltip>
            ) : null;
          }}
        />
        <Bar dataKey="count" radius={BAR_RADIUS.horizontal} barSize={16} {...ANIMATION_PROPS}>
          {data.map((entry, idx) => (
            <Cell key={entry.model} fill={getChartColor(idx)} />
          ))}
        </Bar>
      </BarChart>
    </ChartCard>
  );
}

export function TimingChart({ data }: { data: TimingPoint[] }) {
  if (data.length < 2) return null;
  return (
    <ChartCard
      title="Timing (recent)"
      height={CHART_HEIGHTS.compact}
      ariaLabel={`Timing chart for ${data.length} recent requests.`}
    >
      <LineChart data={data}>
        <CartesianGrid {...GRID_PROPS} />
        <XAxis dataKey="index" hide />
        <YAxis tickFormatter={(v) => formatLatency(Number(v))} {...AXIS_CONFIG} width={45} />
        <Tooltip
          content={({ active, payload }) => {
            const d = payload?.[0]?.payload as TimingPoint | undefined;
            return active && d ? (
              <ChartTooltip>
                <p className="mb-1 font-medium">{d.model}</p>
                <ChartTooltipRow
                  color={CHART_COLORS.primary}
                  label="Duration"
                  value={formatLatency(d.latencyMs)}
                />
                {d.ttftMs !== null && (
                  <ChartTooltipRow
                    color={getChartColor(1)}
                    label="TTFT"
                    value={formatLatency(d.ttftMs)}
                  />
                )}
                {d.processingMs !== null && (
                  <ChartTooltipRow
                    color={getChartColor(2)}
                    label="Processing"
                    value={formatLatency(d.processingMs)}
                  />
                )}
              </ChartTooltip>
            ) : null;
          }}
        />
        <Line
          type="monotone"
          dataKey="latencyMs"
          stroke={CHART_COLORS.primary}
          strokeWidth={1.5}
          dot={false}
          {...ANIMATION_PROPS}
        />
        <Line
          type="monotone"
          dataKey="ttftMs"
          stroke={getChartColor(1)}
          strokeWidth={1.5}
          dot={false}
          connectNulls
          strokeDasharray="4 2"
          {...ANIMATION_PROPS}
        />
      </LineChart>
    </ChartCard>
  );
}

export function SessionList({ sessions }: { sessions: SessionInfo[] }) {
  if (sessions.length === 0) return null;
  return (
    <LayerCard padding="none">
      <LayerCard.Header>
        <span className="text-sm font-semibold text-basalt-foreground">
          Sessions
          <span className="ml-1 font-normal text-basalt-muted-foreground/60">
            ({sessions.length})
          </span>
        </span>
      </LayerCard.Header>
      <LayerCard.Body className="space-y-1.5 max-h-[200px] overflow-y-auto">
        {sessions.map((s) => {
          const isActive = s.activeRequests.size > 0;
          const errorRate = s.totalRequests > 0 ? s.errorCount / s.totalRequests : 0;
          return (
            <LayerCard.Well
              key={s.sessionId}
              className={cn(
                "flex items-center gap-2 rounded-md px-2 py-1.5 text-xs",
                isActive && "bg-basalt-chart-5/5 border border-basalt-chart-5/20",
              )}
            >
              <Circle
                className={cn(
                  "size-2 shrink-0 fill-current",
                  isActive ? "text-basalt-chart-5" : "text-basalt-muted-foreground/30",
                )}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium truncate">{s.clientName}</span>
                  {s.clientVersion && (
                    <span className="text-[10px] text-basalt-muted-foreground">
                      v{s.clientVersion}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[10px] text-basalt-muted-foreground tabular-nums">
                  <span>{s.totalRequests} req</span>
                  <span>{formatCompact(s.totalTokens)} tok</span>
                  {errorRate > 0 && (
                    <span className="text-basalt-destructive">{formatPercent(errorRate)} err</span>
                  )}
                  {isActive && (
                    <span className="text-basalt-chart-5 font-medium">
                      {s.activeRequests.size} active
                    </span>
                  )}
                </div>
              </div>
              {s.accountName !== "default" && s.accountName !== "dev" && (
                <Badge variant="outline" className="px-1 py-0 text-[9px] shrink-0">
                  {s.accountName}
                </Badge>
              )}
            </LayerCard.Well>
          );
        })}
      </LayerCard.Body>
    </LayerCard>
  );
}
