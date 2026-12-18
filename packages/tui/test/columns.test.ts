import { describe, expect, it } from "vitest";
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

describe("responsive table columns", () => {
  it("progressively hides LogsView columns and sidebar as width shrinks", () => {
    const narrow = computeLogsColumns(54);
    expect(narrow.showSidebar).toBe(false);
    expect(narrow.showEndpoint).toBe(false);
    expect(narrow.showTokens).toBe(false);
    expect(narrow.showKey).toBe(false);
    expect(narrow.showTtft).toBe(false);

    const compact = computeLogsColumns(84);
    expect(compact.showSidebar).toBe(false);
    expect(compact.showEndpoint).toBe(true);
    expect(compact.showTokens).toBe(true);
    expect(compact.showKey).toBe(false);
    expect(compact.showTtft).toBe(false);

    const medium = computeLogsColumns(136);
    expect(medium.showSidebar).toBe(true);
    expect(medium.showEndpoint).toBe(true);
    expect(medium.showTokens).toBe(true);
    expect(medium.showKey).toBe(true);
    expect(medium.showTtft).toBe(true);
    expect(medium.modelCols).toBe(18);

    const wide = computeLogsColumns(166);
    expect(wide.modelCols).toBe(20);
  });

  it("progressively hides Overview request columns", () => {
    expect(computeOverviewReqColumns(54)).toEqual({
      modelCols: 16,
      showTokens: false,
      showKey: false,
      showTtft: false,
      showFmt: false,
    });
    expect(computeOverviewReqColumns(80)).toEqual({
      modelCols: 18,
      showTokens: true,
      showKey: true,
      showTtft: false,
      showFmt: false,
    });
    expect(computeOverviewReqColumns(104)).toEqual({
      modelCols: 22,
      showTokens: true,
      showKey: true,
      showTtft: true,
      showFmt: true,
    });
  });

  it("computes Analytics split layout and subtab columns", () => {
    const noSide = computeAnalyticsLayout(90);
    expect(noSide.showSide).toBe(false);
    expect(noSide.sideCols).toBe(0);
    expect(noSide.splitTableCols).toBe(90);

    const withSide = computeAnalyticsLayout(136);
    expect(withSide.showSide).toBe(true);
    expect(withSide.splitTableCols).toBe(136 - withSide.sideCols - 3);

    expect(computeAnalyticsModelsColumns(44)).toEqual({
      modelCols: 16,
      showP95: false,
      showTokens: false,
      showShare: false,
    });
    expect(computeAnalyticsModelsColumns(62)).toEqual({
      modelCols: 20,
      showP95: true,
      showTokens: true,
      showShare: false,
    });
    expect(computeAnalyticsModelsColumns(80)).toEqual({
      modelCols: 24,
      showP95: true,
      showTokens: true,
      showShare: true,
    });

    expect(computeAnalyticsKeysColumns(38)).toEqual({
      keyCols: 16,
      showTokens: false,
      showLast: false,
      showActivity: false,
    });
    expect(computeAnalyticsKeysColumns(54)).toEqual({
      keyCols: 16,
      showTokens: true,
      showLast: true,
      showActivity: false,
    });
    expect(computeAnalyticsKeysColumns(72)).toEqual({
      keyCols: 20,
      showTokens: true,
      showLast: true,
      showActivity: true,
    });

    expect(computeAnalyticsReqColumns(56)).toEqual({
      modelCols: 16,
      showTokens: false,
      showKey: false,
    });
    expect(computeAnalyticsReqColumns(70)).toEqual({
      modelCols: 18,
      showTokens: true,
      showKey: false,
    });
    expect(computeAnalyticsReqColumns(90)).toEqual({
      modelCols: 22,
      showTokens: true,
      showKey: true,
    });
  });

  it("progressively hides Copilot Catalog and Connect Keys columns", () => {
    expect(computeCopilotCatalogColumns(70)).toEqual({
      idCols: 20,
      nameCols: 18,
      showMaxOut: false,
      showName: false,
      showType: false,
      showPick: false,
    });
    expect(computeCopilotCatalogColumns(100)).toEqual({
      idCols: 24,
      nameCols: 18,
      showMaxOut: true,
      showName: true,
      showType: false,
      showPick: false,
    });
    expect(computeCopilotCatalogColumns(136)).toEqual({
      idCols: 28,
      nameCols: 22,
      showMaxOut: true,
      showName: true,
      showType: true,
      showPick: true,
    });

    expect(computeConnectKeysColumns(70)).toEqual({
      nameCols: 16,
      showPrefix: false,
      showIpPolicy: false,
      showLastUsed: false,
      showCreated: false,
    });
    expect(computeConnectKeysColumns(98)).toEqual({
      nameCols: 16,
      showPrefix: true,
      showIpPolicy: true,
      showLastUsed: false,
      showCreated: false,
    });
    expect(computeConnectKeysColumns(136)).toEqual({
      nameCols: 20,
      showPrefix: true,
      showIpPolicy: true,
      showLastUsed: true,
      showCreated: true,
    });
  });
});
