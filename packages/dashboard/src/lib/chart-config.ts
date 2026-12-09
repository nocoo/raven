import {
  ANIMATION_PROPS,
  AXIS_CONFIG,
  BAR_RADIUS,
  CHART_COLORS as PALETTE_COLORS,
  chart,
  chartMuted,
  getChartColor,
  RESPONSIVE_CONTAINER_PROPS as BASALT_RESPONSIVE_PROPS,
} from "@nocoo/basalt/components/chart";

export { ANIMATION_PROPS, AXIS_CONFIG, BAR_RADIUS, getChartColor };

export const CHART_COLORS = {
  palette: PALETTE_COLORS,
  primary: chart.primary,
  success: chart.green,
  warning: chart.amber,
  danger: chart.red,
  muted: chartMuted,
} as const;

export const TOOLTIP_STYLES = {
  container: "rounded-md border bg-basalt-popover px-3 py-2 text-sm shadow-md",
  title: "font-medium",
  value: "text-basalt-muted-foreground",
} as const;

export function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}K`;
  return value.toLocaleString();
}

export function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function cacheHitRate(cacheRead: number, cacheWrite: number, input: number): number | null {
  if (!Number.isFinite(cacheRead) || !Number.isFinite(cacheWrite) || !Number.isFinite(input))
    return null;
  const denom = cacheRead + cacheWrite + input;
  return denom > 0 ? cacheRead / denom : null;
}

export function formatLatency(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

export function formatBucketTime(bucket: number): string {
  const d = new Date(bucket);
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
}

export const RESPONSIVE_CONTAINER_PROPS = {
  ...BASALT_RESPONSIVE_PROPS,
  initialDimension: { width: 1, height: 1 },
} as const;

export const CHART_HEIGHTS = { full: 280, standard: 220, compact: 140 } as const;
