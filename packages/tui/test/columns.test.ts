import { describe, expect, test } from "bun:test";
import {
  computeAnalyticsKeysColumns,
  computeAnalyticsLayout,
  computeAnalyticsModelsColumns,
  computeAnalyticsReqColumns,
  computeConnectKeysColumns,
  computeCopilotCatalogColumns,
  computeLogsColumns,
  computeOverviewReqColumns,
} from "../src/viewmodel/columns.ts";

const TEST_WIDTHS = [80, 100, 120, 140, 170, 200];

describe("adaptive table columns", () => {
  test("computeLogsColumns hides sidebar/optional columns when narrow and stretches to fill usable width", () => {
    const ultraNarrow = computeLogsColumns(40);
    expect(ultraNarrow.showSidebar).toBe(false);
    expect(ultraNarrow.mainCols).toBe(52);
    expect(ultraNarrow.showEndpoint).toBe(false);
    expect(ultraNarrow.showTokens).toBe(false);
    expect(ultraNarrow.showKey).toBe(false);
    expect(ultraNarrow.showTtft).toBe(false);

    const noSidebar = computeLogsColumns(84);
    expect(noSidebar.showSidebar).toBe(false);
    expect(noSidebar.showEndpoint).toBe(true);
    expect(noSidebar.showTokens).toBe(true);
    expect(noSidebar.showKey).toBe(false);
    expect(noSidebar.showTtft).toBe(false);
    expect(noSidebar.modelCols).toBeGreaterThan(20);

    const withSidebarNoTtft = computeLogsColumns(126);
    expect(withSidebarNoTtft.showSidebar).toBe(true);
    expect(withSidebarNoTtft.mainCols).toBeLessThan(100);
    expect(withSidebarNoTtft.showKey).toBe(true);
    expect(withSidebarNoTtft.showTtft).toBe(false);

    const wide = computeLogsColumns(170);
    expect(wide.showSidebar).toBe(true);
    expect(wide.showEndpoint).toBe(true);
    expect(wide.showTokens).toBe(true);
    expect(wide.showKey).toBe(true);
    expect(wide.showTtft).toBe(true);
    expect(wide.modelCols).toBeGreaterThan(20);
    expect(wide.keyCols).toBeGreaterThan(12);

    for (const w of TEST_WIDTHS) {
      const c = computeLogsColumns(w);
      const total =
        30 +
        c.modelCols +
        (c.showTokens ? 16 : 0) +
        (c.showKey ? 2 + c.keyCols : c.showTokens && c.showEndpoint ? 1 : 0) +
        (c.showEndpoint ? 13 : 0) +
        (c.showTtft ? 8 : 0);
      expect(total).toBe(c.mainCols - 1);
    }
  });

  test("computeOverviewReqColumns progressively drops FMT/TTFT/KEY/TOKENS and stretches MODEL+KEY", () => {
    const min = computeOverviewReqColumns(40);
    expect(min.showTokens).toBe(false);
    expect(min.showKey).toBe(false);
    expect(min.showTtft).toBe(false);
    expect(min.showFmt).toBe(false);
    expect(min.modelCols).toBe(16);
    expect(min.keyCols).toBe(14);

    const mid = computeOverviewReqColumns(80);
    expect(mid.showTokens).toBe(true);
    expect(mid.showKey).toBe(true);
    expect(mid.showTtft).toBe(false);
    expect(mid.showFmt).toBe(false);

    const wide = computeOverviewReqColumns(166);
    expect(wide.showTokens).toBe(true);
    expect(wide.showKey).toBe(true);
    expect(wide.showTtft).toBe(true);
    expect(wide.showFmt).toBe(true);
    expect(wide.modelCols).toBeGreaterThan(50);
    expect(wide.keyCols).toBeGreaterThan(20);

    for (const w of TEST_WIDTHS) {
      const c = computeOverviewReqColumns(w);
      const total =
        33 +
        c.modelCols +
        (c.showKey ? c.keyCols + 1 : 0) +
        (c.showFmt ? 7 : 0) +
        (c.showTokens ? 8 : 0) +
        (c.showTtft ? 7 : 0);
      expect(total).toBe(w - 1);
    }
  });

  test("computeAnalyticsLayout splits side pane >= 100 and stacks below 100", () => {
    const narrow = computeAnalyticsLayout(84);
    expect(narrow.showSide).toBe(false);
    expect(narrow.sideCols).toBe(0);
    expect(narrow.splitTableCols).toBe(84);

    const wide = computeAnalyticsLayout(166);
    expect(wide.showSide).toBe(true);
    expect(wide.sideCols).toBe(54);
    expect(wide.splitTableCols).toBe(166 - 54 - 3);
  });

  test("computeAnalyticsModelsColumns and computeAnalyticsKeysColumns scale barSlots and name cols", () => {
    const minModels = computeAnalyticsModelsColumns(40);
    expect(minModels.showP95).toBe(false);
    expect(minModels.showTokens).toBe(false);
    expect(minModels.showShare).toBe(false);
    expect(minModels.barSlots).toBe(10);

    const wideModels = computeAnalyticsModelsColumns(140);
    expect(wideModels.showP95).toBe(true);
    expect(wideModels.showTokens).toBe(true);
    expect(wideModels.showShare).toBe(true);
    expect(wideModels.barSlots).toBeGreaterThan(10);
    expect(wideModels.modelCols).toBeGreaterThan(40);

    for (const w of TEST_WIDTHS) {
      const m = computeAnalyticsModelsColumns(w);
      const mTotal =
        14 +
        m.modelCols +
        (m.showShare ? m.barSlots + 1 : 0) +
        (m.showTokens ? 9 : 0) +
        (m.showP95 ? 8 : 0);
      expect(mTotal).toBe(w - 1);

      const k = computeAnalyticsKeysColumns(w);
      const kTotal =
        8 +
        k.keyCols +
        (k.showActivity ? k.barSlots + 1 : 0) +
        (k.showTokens ? 9 : 0) +
        (k.showLast ? 9 : 0);
      expect(kTotal).toBe(w - 1);
    }

    const minKeys = computeAnalyticsKeysColumns(36);
    expect(minKeys.showTokens).toBe(false);
    expect(minKeys.showLast).toBe(false);
    expect(minKeys.showActivity).toBe(false);
    expect(minKeys.barSlots).toBe(10);
  });

  test("computeAnalyticsReqColumns drops KEY before TOKENS and fills full width", () => {
    const min = computeAnalyticsReqColumns(50);
    expect(min.showTokens).toBe(false);
    expect(min.showKey).toBe(false);

    const mid = computeAnalyticsReqColumns(70);
    expect(mid.showTokens).toBe(true);
    expect(mid.showKey).toBe(false);

    for (const w of TEST_WIDTHS) {
      const c = computeAnalyticsReqColumns(w);
      const total = 33 + c.modelCols + (c.showKey ? c.keyCols + 1 : 0) + (c.showTokens ? 8 : 0);
      expect(total).toBe(w - 1);
    }
  });

  test("computeCopilotCatalogColumns drops PICK/TYPE/NAME/MAX OUT progressively and fills usable width", () => {
    const narrow = computeCopilotCatalogColumns(60);
    expect(narrow.showMaxOut).toBe(false);
    expect(narrow.showName).toBe(false);
    expect(narrow.showType).toBe(false);
    expect(narrow.showPick).toBe(false);

    const mid = computeCopilotCatalogColumns(100);
    expect(mid.showMaxOut).toBe(true);
    expect(mid.showName).toBe(true);
    expect(mid.showType).toBe(false);
    expect(mid.showPick).toBe(false);

    const wide = computeCopilotCatalogColumns(166);
    expect(wide.showMaxOut).toBe(true);
    expect(wide.showName).toBe(true);
    expect(wide.showType).toBe(true);
    expect(wide.showPick).toBe(true);
    expect(wide.idCols).toBeGreaterThan(28);
    expect(wide.nameCols).toBeGreaterThan(22);
    expect(wide.vendorCols).toBeGreaterThan(12);

    for (const w of TEST_WIDTHS) {
      const c = computeCopilotCatalogColumns(w);
      const total =
        25 +
        c.idCols +
        c.vendorCols +
        (c.showName ? c.nameCols + 1 : 0) +
        (c.showType ? 11 : 0) +
        (c.showMaxOut ? 10 : 0) +
        (c.showPick ? 6 : 0);
      expect(total).toBe(w - 1);
    }
  });

  test("computeConnectKeysColumns drops CREATED/LAST USED/IP POLICY/PREFIX progressively and fills leftAvail", () => {
    const narrow = computeConnectKeysColumns(64);
    expect(narrow.showPrefix).toBe(false);
    expect(narrow.showIpPolicy).toBe(false);
    expect(narrow.showLastUsed).toBe(false);
    expect(narrow.showCreated).toBe(false);

    const mid = computeConnectKeysColumns(84);
    expect(mid.showPrefix).toBe(true);
    expect(mid.showIpPolicy).toBe(false);
    expect(mid.showLastUsed).toBe(false);
    expect(mid.showCreated).toBe(false);

    const wide = computeConnectKeysColumns(166);
    expect(wide.showPrefix).toBe(true);
    expect(wide.showIpPolicy).toBe(true);
    expect(wide.showLastUsed).toBe(true);
    expect(wide.showCreated).toBe(true);
    expect(wide.nameCols).toBeGreaterThan(20);
    expect(wide.ipPolicyCols).toBeGreaterThan(15);

    for (const w of TEST_WIDTHS) {
      const c = computeConnectKeysColumns(w);
      const leftAvail = Math.max(26, w - 38);
      const totalLeft =
        10 +
        c.nameCols +
        (c.showPrefix ? 15 : 0) +
        (c.showIpPolicy ? c.ipPolicyCols + 1 : 0) +
        (c.showLastUsed ? 12 : 0) +
        (c.showCreated ? 12 : 0);
      expect(totalLeft).toBe(leftAvail);
    }
  });
});
