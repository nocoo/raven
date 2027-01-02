"use client";

import { ChartTooltip, ChartTooltipRow } from "@nocoo/basalt/components/chart";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { IdentityHint } from "@/components/identity-hint";
import {
  ANIMATION_PROPS,
  CHART_COLORS,
  formatCompact,
  formatPercent,
  getChartColor,
  RESPONSIVE_CONTAINER_PROPS,
} from "@/lib/chart-config";
import { keyIdentity, keyLabel, type UsageDimension, usageDistribution } from "@/lib/monitor";
import type { BreakdownEntry } from "@/lib/types";
import { MonitorPanel } from "./monitor-panels";

export function UsageDistribution({
  entries,
  total,
  dimension,
  selected,
}: {
  entries: BreakdownEntry[];
  total: number | null;
  dimension: UsageDimension;
  selected: string | undefined;
}) {
  const isKey = dimension === "key_id";
  const distribution = usageDistribution(entries, total);
  const slices = distribution.slices.map((slice, index) => {
    const entry = entries.find((item) => item.key === slice.key);
    const label =
      slice.key === null
        ? "Others"
        : isKey && entry
          ? keyLabel(entry)
          : slice.key || "Unattributed";
    return {
      ...slice,
      label,
      color: slice.key === null ? CHART_COLORS.muted : getChartColor(index),
    };
  });

  return (
    <MonitorPanel
      title={isKey ? "Key distribution" : "Model distribution"}
      description={`All ${isKey ? "keys" : "models"}`}
      help="Time and other filters are retained. Top five by requests; Others includes every remaining identity."
    >
      <div className="grid grid-cols-1 items-center gap-3 @min-[26rem]/panel:grid-cols-2">
        <div
          className="relative mx-auto size-44 min-w-0 max-w-full"
          role="img"
          aria-label={`${formatCompact(distribution.total)} requests across ${isKey ? "keys" : "models"}`}
        >
          {distribution.total > 0 ? (
            <ResponsiveContainer {...RESPONSIVE_CONTAINER_PROPS}>
              <PieChart>
                <Pie
                  {...ANIMATION_PROPS}
                  data={slices}
                  dataKey="count"
                  nameKey="label"
                  innerRadius="68%"
                  outerRadius="95%"
                  startAngle={90}
                  endAngle={-270}
                  stroke="hsl(var(--basalt-card))"
                  strokeWidth={2}
                >
                  {slices.map((slice) => (
                    <Cell
                      key={slice.key === null ? "others" : `entry:${slice.key}`}
                      fill={slice.color}
                    />
                  ))}
                </Pie>
                <Tooltip
                  content={({ active, payload }) => {
                    const slice = payload?.[0]?.payload as (typeof slices)[number] | undefined;
                    return active && slice ? (
                      <ChartTooltip>
                        <p className="mb-1 font-medium text-basalt-popover-foreground">
                          {slice.label}
                        </p>
                        <ChartTooltipRow
                          color={slice.color}
                          label="Requests"
                          value={`${formatCompact(slice.count)} · ${formatPercent(slice.count / distribution.total)}`}
                        />
                      </ChartTooltip>
                    ) : null;
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <div className="absolute inset-3 rounded-full border-[20px] border-basalt-muted" />
          )}
          <div
            className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
            aria-hidden="true"
          >
            <strong className="text-2xl font-semibold tabular-nums">
              {formatCompact(distribution.total)}
            </strong>
            <span className="text-xs text-basalt-muted-foreground">requests</span>
          </div>
        </div>
        <div className="min-w-0 space-y-1">
          {slices.map((slice) => {
            const row = (
              <div
                key={slice.key === null ? "others" : `entry:${slice.key}`}
                tabIndex={isKey && slice.key ? 0 : undefined}
                className={`flex min-h-8 items-center gap-2 rounded-basalt-md px-2 py-2 text-xs ${selected === slice.key ? "bg-basalt-accent" : ""}`}
              >
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: slice.color }}
                />
                <span className="min-w-0 flex-1 truncate text-left" title={slice.label}>
                  {slice.label}
                </span>
                <span className="shrink-0 tabular-nums">{formatCompact(slice.count)}</span>
                <span className="w-12 shrink-0 text-right tabular-nums text-basalt-muted-foreground">
                  {distribution.total ? formatPercent(slice.count / distribution.total) : "—"}
                </span>
              </div>
            );
            return isKey && slice.key ? (
              <IdentityHint key={slice.key} identity={keyIdentity(slice.key)}>
                {row}
              </IdentityHint>
            ) : (
              row
            );
          })}
          {entries.length === 0 && (
            <p className="text-xs text-basalt-muted-foreground">No distribution available</p>
          )}
        </div>
      </div>
      {total === null && (
        <p className="mt-2 text-xs text-basalt-warning">
          Available breakdown only · full total unavailable
        </p>
      )}
    </MonitorPanel>
  );
}
