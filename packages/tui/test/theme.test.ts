import { describe, expect, it } from "bun:test";
import { BRAILLE_LAYER_FG, computeLayoutMetrics, THEME } from "../src/viewmodel/theme.ts";

describe("theme and responsive layout metrics", () => {
  it("exposes lavender palette tokens and 6-layer braille colors", () => {
    expect(THEME.bg).toBe("#07060b");
    expect(THEME.accent).toBe("#b9a4f8");
    expect(BRAILLE_LAYER_FG).toHaveLength(7);
  });

  it("computes wide, medium, and compact layout tiers cleanly", () => {
    const wide = computeLayoutMetrics(210, 63);
    expect(wide.tier).toBe("wide");
    expect(wide.heroGutter).toBe(4);
    expect(wide.curveCols).toBe(34);
    expect(wide.trafficChartRows).toBe(10);

    const med = computeLayoutMetrics(130, 44);
    expect(med.tier).toBe("medium");
    expect(med.heroGutter).toBe(3);
    expect(med.leftCols + med.heroGutter + med.rightCols).toBe(med.innerWidth);
    expect(med.curveCols).toBe(26);
    expect(med.trafficChartRows).toBe(8);

    const tallMed = computeLayoutMetrics(170, 48);
    expect(tallMed.cpuChartRows).toBe(6);
    expect(tallMed.trafficChartRows).toBe(10);

    const compact = computeLayoutMetrics(90, 28);
    expect(compact.tier).toBe("compact");
    expect(compact.curveCols).toBe(18);
    expect(compact.trafficChartRows).toBe(5);
    expect(compact.visibleReqRows).toBeGreaterThanOrEqual(4);
  });
});
