import { BRAILLE_LAYER_FG } from "./theme.ts";

const BRAILLE_BASE = 0x2800;
const LEFT_BITS = [0x01, 0x02, 0x04, 0x40] as const;
const RIGHT_BITS = [0x08, 0x10, 0x20, 0x80] as const;

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

export interface BrailleRun {
  text: string;
  fg: string;
}

export type BrailleRow = BrailleRun[];

export interface AreaChartOptions {
  minMax?: number;
  shadowDepth?: number;
}

export function resampleValues(values: readonly number[], count: number): number[] {
  if (count <= 0) return [];
  if (values.length === 0) return new Array<number>(count).fill(0);
  if (values.length === 1) return new Array<number>(count).fill(values[0] ?? 0);
  if (values.length === count) return [...values];

  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const pos = (i / Math.max(1, count - 1)) * (values.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(values.length - 1, lo + 1);
    const t = pos - lo;
    const vLo = values[lo] ?? 0;
    const vHi = values[hi] ?? vLo;
    out.push(vLo * (1 - t) + vHi * t);
  }
  return out;
}

function plotLayer(
  buf: Uint8Array[],
  x: number,
  y: number,
  val: number,
  pxW: number,
  pxH: number,
): void {
  if (x < 0 || x >= pxW || y < 0 || y >= pxH) return;
  const row = buf[y];
  if (!row) return;
  const cur = row[x] ?? 0;
  if (val > cur) row[x] = val;
}

function drawBresenham(
  buf: Uint8Array[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  val: number,
  pxW: number,
  pxH: number,
): void {
  let cx = Math.round(x0);
  let cy = Math.round(y0);
  const tx = Math.round(x1);
  const ty = Math.round(y1);
  const dx = Math.abs(tx - cx);
  const dy = -Math.abs(ty - cy);
  const sx = cx < tx ? 1 : -1;
  const sy = cy < ty ? 1 : -1;
  let err = dx + dy;

  for (;;) {
    plotLayer(buf, cx, cy, val, pxW, pxH);
    if (cx === tx && cy === ty) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      cx += sx;
    }
    if (e2 <= dx) {
      err += dx;
      cy += sy;
    }
  }
}

function bayerAt(y: number, x: number): number {
  const row = BAYER4[y & 3];
  return row?.[x & 3] ?? 0;
}

function packBrailleRow(
  buf: Uint8Array[],
  rowIdx: number,
  cols: number,
  overflowRight = false,
): BrailleRow {
  const pxH = buf.length;
  const yBase = rowIdx * 4;
  const runs: BrailleRow = [];
  let curFg = "";
  let curText = "";

  const flush = () => {
    if (!curText) return;
    runs.push({ text: curText, fg: curFg || "#ffffff" });
    curText = "";
  };

  for (let c = 0; c < cols; c++) {
    if (overflowRight && c === cols - 1) {
      const peakFg = BRAILLE_LAYER_FG[6] ?? "#ffffff";
      if (curFg !== peakFg) {
        flush();
        curFg = peakFg;
      }
      curText += ">";
      continue;
    }

    let bits = 0;
    let maxLayer = 0;
    for (let subY = 0; subY < 4; subY++) {
      const y = yBase + subY;
      if (y >= pxH) continue;
      const row = buf[y];
      if (!row) continue;
      const lx = c * 2;
      const rx = lx + 1;
      const lv = row[lx] ?? 0;
      const rv = row[rx] ?? 0;
      if (lv > 0) {
        bits |= LEFT_BITS[subY] ?? 0;
        if (lv > maxLayer) maxLayer = lv;
      }
      if (rv > 0) {
        bits |= RIGHT_BITS[subY] ?? 0;
        if (rv > maxLayer) maxLayer = rv;
      }
    }

    if (bits === 0) {
      const emptyFg = BRAILLE_LAYER_FG[1] ?? "#38314b";
      if (curFg !== emptyFg) {
        flush();
        curFg = emptyFg;
      }
      curText += " ";
    } else {
      const fg = BRAILLE_LAYER_FG[maxLayer] ?? BRAILLE_LAYER_FG[1] ?? "#38314b";
      if (fg !== curFg) {
        flush();
        curFg = fg;
      }
      curText += String.fromCharCode(BRAILLE_BASE + bits);
    }
  }
  flush();
  return runs;
}

export function renderBrailleAreaChart(
  values: readonly number[],
  cols: number,
  rows: number,
  opts: AreaChartOptions = {},
): BrailleRow[] {
  const safeCols = Math.max(2, Math.floor(cols));
  const safeRows = Math.max(1, Math.floor(rows));
  const pxW = safeCols * 2;
  const pxH = safeRows * 4;
  const maxVal = Math.max(opts.minMax ?? 1, ...values, 0.001);
  const shadowMax = opts.shadowDepth ?? 10;

  const sampled = resampleValues(values, pxW);
  const curveY = sampled.map((v) => {
    const norm = Math.max(0, Math.min(1, v / maxVal));
    return Math.round((1 - norm) * (pxH - 1));
  });

  const buf = Array.from({ length: pxH }, () => new Uint8Array(pxW));

  // 1. Subtle sparse background grid dots
  const gridStep = Math.max(12, Math.floor(pxW / 4));
  for (let x = 0; x < pxW; x += gridStep) {
    for (let y = 0; y < pxH; y += 4) plotLayer(buf, x, y, 1, pxW, pxH);
  }
  plotLayer(buf, pxW - 2, 0, 1, pxW, pxH);
  for (const gy of [0, Math.floor(pxH / 2), pxH - 1]) {
    for (let x = 0; x < pxW; x += 4) plotLayer(buf, x, gy, 1, pxW, pxH);
  }

  // 2. Shallow trailing stippled shadow beneath active ridge
  for (let x = 0; x < pxW; x++) {
    const val = sampled[x] ?? 0;
    if (val <= 0.001) continue;
    const topY = curveY[x] ?? pxH - 1;
    const depth = Math.min(pxH - 1 - topY, shadowMax);
    for (let dy = 1; dy <= depth; dy++) {
      const y = topY + dy;
      if (dy <= 2) {
        if (dy === 1 || ((x + y) & 1) === 0) plotLayer(buf, x, y, 4, pxW, pxH);
      } else if (dy <= 6) {
        if (bayerAt(y, x) < 7) plotLayer(buf, x, y, 3, pxW, pxH);
      } else if (bayerAt(y, x) < 4) {
        plotLayer(buf, x, y, 2, pxW, pxH);
      }
    }
  }

  // 3. Continuous Bresenham white ridge + dotted quiet baseline
  if ((sampled[0] ?? 0) > 0.001) {
    plotLayer(buf, 0, curveY[0] ?? pxH - 1, 6, pxW, pxH);
  }
  for (let x = 1; x < pxW; x++) {
    const quietPrev = (sampled[x - 1] ?? 0) <= 0.001;
    const quietCurr = (sampled[x] ?? 0) <= 0.001;
    if (quietPrev && quietCurr) {
      if ((x & 1) === 0) plotLayer(buf, x, pxH - 1, 5, pxW, pxH);
    } else {
      drawBresenham(buf, x - 1, curveY[x - 1] ?? pxH - 1, x, curveY[x] ?? pxH - 1, 6, pxW, pxH);
    }
  }

  const out: BrailleRow[] = [];
  for (let r = 0; r < safeRows; r++) {
    out.push(packBrailleRow(buf, r, safeCols));
  }
  return out;
}

export function renderDivergingCurve(deltasPct: readonly number[], cols = 34): BrailleRow[] {
  if (deltasPct.length === 0) return [];
  const safeCols = Math.max(10, Math.floor(cols));
  const pxW = safeCols * 2;
  const pxH = deltasPct.length * 4;
  const centerX = Math.floor(safeCols / 2) * 2;
  const maxSpan = Math.max(4, pxW - 4 - centerX);

  const toX = (pct: number) => {
    const clamped = Math.max(-100, Math.min(100, pct));
    return Math.round(centerX + (clamped / 100) * maxSpan);
  };

  const ax = deltasPct.map(toX);
  const ay = deltasPct.map((_, i) => i * 4 + 2);
  const buf = Array.from({ length: pxH }, () => new Uint8Array(pxW));

  // 1. Center dotted 0 axis + sparse background grid
  for (let y = 0; y < pxH; y += 2) plotLayer(buf, centerX, y, 1, pxW, pxH);
  const refCols = [4, Math.floor(centerX / 2), centerX + Math.floor(maxSpan / 2), pxW - 5];
  for (let i = 0; i < deltasPct.length; i += 2) {
    const y = i * 4 + 2;
    for (const rx of refCols) plotLayer(buf, rx, y, 1, pxW, pxH);
  }

  // 2. Shallow inner lobe shadow on clustered lobes
  for (let i = 0; i < deltasPct.length - 1; i++) {
    const x0 = ax[i] ?? centerX;
    const x1 = ax[i + 1] ?? centerX;
    if (Math.abs(x1 - x0) > 18) continue;
    const yStart = ay[i] ?? 0;
    const yEnd = ay[i + 1] ?? yStart;
    for (let y = yStart; y <= yEnd; y++) {
      const t = (y - yStart) / Math.max(1, yEnd - yStart);
      const cx = Math.round(x0 + (x1 - x0) * t);
      const dirToCenter = cx < centerX ? 1 : cx > centerX ? -1 : 0;
      if (dirToCenter === 0) continue;
      const maxD = Math.min(Math.abs(cx - centerX) - 2, 10);
      for (let d = 1; d <= maxD; d++) {
        const px = cx + dirToCenter * d;
        if (d <= 2) {
          if (((cx + y) & 1) === 0) plotLayer(buf, px, y, 4, pxW, pxH);
        } else if (d <= 6) {
          if (bayerAt(y, px) < 6) plotLayer(buf, px, y, 3, pxW, pxH);
        } else if (bayerAt(y, px) < 3) {
          plotLayer(buf, px, y, 2, pxW, pxH);
        }
      }
    }
  }

  // 3. Continuous Bresenham trace + bright 2x2 vertices
  for (let i = 0; i < deltasPct.length - 1; i++) {
    const x0 = ax[i] ?? centerX;
    const x1 = ax[i + 1] ?? centerX;
    const y0 = ay[i] ?? 0;
    const y1 = ay[i + 1] ?? y0;
    const segLayer = Math.abs(x1 - x0) <= 10 ? 6 : 5;
    drawBresenham(buf, x0, y0, x1, y1, segLayer, pxW, pxH);
  }
  for (let i = 0; i < deltasPct.length; i++) {
    const vx = ax[i] ?? centerX;
    const vy = ay[i] ?? 0;
    plotLayer(buf, vx, vy, 6, pxW, pxH);
    plotLayer(buf, vx + (vx < centerX ? -1 : 1), vy, 6, pxW, pxH);
    plotLayer(buf, vx, vy - 1, 6, pxW, pxH);
  }

  const out: BrailleRow[] = [];
  for (let i = 0; i < deltasPct.length; i++) {
    const delta = deltasPct[i] ?? 0;
    out.push(packBrailleRow(buf, i, safeCols, delta > 100));
  }
  return out;
}
