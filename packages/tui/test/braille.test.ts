import { describe, expect, it } from "bun:test";
import {
  renderBrailleAreaChart,
  renderDivergingCurve,
  resampleValues,
} from "../src/viewmodel/braille.ts";
import { BRAILLE_LAYER_FG } from "../src/viewmodel/theme.ts";

describe("braille chart renderer", () => {
  it("resamples empty, single, exact, and interpolated arrays", () => {
    expect(resampleValues([], 4)).toEqual([0, 0, 0, 0]);
    expect(resampleValues([10], 3)).toEqual([10, 10, 10]);
    expect(resampleValues([1, 2, 3], 3)).toEqual([1, 2, 3]);
    expect(resampleValues([0, 10], 3)).toEqual([0, 5, 10]);
    expect(resampleValues([1, 2], 0)).toEqual([]);
  });

  it("renders area chart with hollow peak shadow and dotted quiet baseline", () => {
    const rows = renderBrailleAreaChart([0, 0, 0, 12, 28, 34, 10, 0, 0], 24, 6, {
      minMax: 10,
      shadowDepth: 8,
    });
    expect(rows).toHaveLength(6);
    const totalCols = (row: (typeof rows)[number]) =>
      row.reduce((sum, run) => sum + run.text.length, 0);
    for (const row of rows) {
      expect(totalCols(row)).toBe(24);
    }

    const peakColor = BRAILLE_LAYER_FG[6];
    const hasPeakStroke = rows.some((row) => row.some((run) => run.fg === peakColor));
    expect(hasPeakStroke).toBe(true);

    // Bottom row should include quiet dotted baseline or peak characters
    const bottomRow = rows[rows.length - 1] ?? [];
    expect(bottomRow.some((run) => run.text.trim().length > 0)).toBe(true);
  });

  it("renders diverging curve with left faster, right slower, and > overflow marker", () => {
    expect(renderDivergingCurve([])).toEqual([]);

    const rows = renderDivergingCurve([-85, -72, 0, 45, 145, 180, -35], 30);
    expect(rows).toHaveLength(7);

    // Rows > 100% must end with ">"
    expect(
      rows[4]
        ?.map((r) => r.text)
        .join("")
        .endsWith(">"),
    ).toBe(true);
    expect(
      rows[5]
        ?.map((r) => r.text)
        .join("")
        .endsWith(">"),
    ).toBe(true);
    expect(
      rows[0]
        ?.map((r) => r.text)
        .join("")
        .endsWith(">"),
    ).toBe(false);

    // Tall multi-peak curve exercising descending slopes and deep shadow bands
    const tall = renderBrailleAreaChart([0, 20, 45, 30, 50, 15, 0], 26, 8, {
      minMax: 50,
      shadowDepth: 12,
    });
    expect(tall).toHaveLength(8);

    // Wide cross-zero diverging curve + overflow when prior cell is empty/grid color
    const wideDiv = renderDivergingCurve([-95, 95, -90, 90, 0], 24);
    expect(wideDiv).toHaveLength(5);
    const overDiv = renderDivergingCurve([120, 120], 14);
    expect(
      overDiv[0]
        ?.map((r) => r.text)
        .join("")
        .endsWith(">"),
    ).toBe(true);

    for (const row of rows) {
      const len = row.reduce((sum, r) => sum + r.text.length, 0);
      expect(len).toBe(30);
    }
  });
});
