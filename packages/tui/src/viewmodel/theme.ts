export const THEME = {
  bg: "#07060b",
  surfaceSel: "#161224",
  surfaceModal: "#0d0b16",
  hairline: "#3a3548",
  track: "#4a4263",
  pillBg: "#e4dcff",
  pillFg: "#07060b",
  accent: "#b9a4f8",
  accentMid: "#7f6bb8",
  accentDeep: "#3d335c",
  fg: "#f6f4ff",
  fgDim: "#a39cb8",
  fgMuted: "#6b6480",
  warn: "#e7cb8c",
  err: "#f08c99",
  ok: "#9adbb8",
} as const;

// 6-layer sub-pixel Braille palette (empty, grid, s3, s2, s1, edge, peak)
export const BRAILLE_LAYER_FG: readonly string[] = [
  "",
  "#38314b",
  "#392f57",
  "#675599",
  "#a894ea",
  "#e4dcff",
  "#ffffff",
];

export type LayoutTier = "wide" | "medium" | "compact";

export interface LayoutMetrics {
  tier: LayoutTier;
  width: number;
  height: number;
  innerWidth: number;
  leftCols: number;
  rightCols: number;
  heroGutter: number;
  cpuChartCols: number;
  cpuChartRows: number;
  trafficChartCols: number;
  trafficChartRows: number;
  curveCols: number;
  visibleReqRows: number;
  stripCardWidths: [number, number, number, number, number];
}

export function computeLayoutMetrics(width: number, height: number): LayoutMetrics {
  const safeW = Math.max(80, Math.floor(width));
  const safeH = Math.max(24, Math.floor(height));
  const innerWidth = Math.max(76, safeW - 4);
  const tier: LayoutTier = safeW >= 150 ? "wide" : safeW >= 115 ? "medium" : "compact";

  const heroGutter = tier === "wide" ? 4 : 3;
  const leftCols =
    tier === "compact" ? innerWidth : Math.max(38, Math.floor((innerWidth - heroGutter) * 0.35));
  const rightCols =
    tier === "compact" ? innerWidth : Math.max(40, innerWidth - heroGutter - leftCols);

  const cpuChartCols = Math.max(24, leftCols - 6);
  const cpuChartRows = safeH >= 48 ? 6 : 4;

  const trafficChartCols = Math.max(30, rightCols - 7);
  const trafficChartRows = safeH >= 48 ? 10 : safeH >= 40 ? 8 : 5;

  const curveCols = tier === "wide" ? 34 : tier === "medium" ? 26 : 18;

  // Reserve ~31 rows for top/hero/strip/header/footer in wide/medium mode
  const overhead = tier === "compact" ? 36 : cpuChartRows + trafficChartRows > 14 ? 27 : 23;
  const visibleReqRows = Math.max(4, Math.min(28, safeH - overhead));

  const cardGaps = 4 * 2;
  const availCards = Math.max(60, innerWidth - cardGaps);
  const unit = availCards / 186;
  const c0 = Math.floor(45 * unit);
  const c1 = Math.floor(31 * unit);
  const c2 = Math.floor(31 * unit);
  const c3 = Math.floor(31 * unit);
  const c4 = Math.max(18, availCards - (c0 + c1 + c2 + c3));

  return {
    tier,
    width: safeW,
    height: safeH,
    innerWidth,
    leftCols,
    rightCols,
    heroGutter,
    cpuChartCols,
    cpuChartRows,
    trafficChartCols,
    trafficChartRows,
    curveCols,
    visibleReqRows,
    stripCardWidths: [c0, c1, c2, c3, c4],
  };
}
