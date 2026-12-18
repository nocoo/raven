export interface LogsColumnLayout {
  showSidebar: boolean;
  sideCols: number;
  mainCols: number;
  modelCols: number;
  showEndpoint: boolean;
  showTokens: boolean;
  showKey: boolean;
  showTtft: boolean;
}

export interface OverviewReqColumnLayout {
  modelCols: number;
  showTokens: boolean;
  showKey: boolean;
  showTtft: boolean;
  showFmt: boolean;
}

export interface AnalyticsSplitLayout {
  showSide: boolean;
  sideCols: number;
  splitTableCols: number;
}

export interface AnalyticsModelsColumnLayout {
  modelCols: number;
  showP95: boolean;
  showTokens: boolean;
  showShare: boolean;
}

export interface AnalyticsKeysColumnLayout {
  keyCols: number;
  showTokens: boolean;
  showLast: boolean;
  showActivity: boolean;
}

export interface AnalyticsReqColumnLayout {
  modelCols: number;
  showTokens: boolean;
  showKey: boolean;
}

export interface CopilotCatalogColumnLayout {
  idCols: number;
  nameCols: number;
  showMaxOut: boolean;
  showName: boolean;
  showType: boolean;
  showPick: boolean;
}

export interface ConnectKeysColumnLayout {
  nameCols: number;
  showPrefix: boolean;
  showIpPolicy: boolean;
  showLastUsed: boolean;
  showCreated: boolean;
}

export function computeLogsColumns(innerWidth: number): LogsColumnLayout {
  const safeW = Math.max(52, Math.floor(innerWidth));
  const showSidebar = safeW >= 96;
  const sideCols = showSidebar ? Math.max(26, Math.min(30, Math.floor(safeW * 0.22))) : 0;
  const mainCols = Math.max(52, showSidebar ? safeW - sideCols - 3 : safeW);
  const modelCols = mainCols >= 120 ? 20 : mainCols >= 88 ? 18 : 16;

  return {
    showSidebar,
    sideCols,
    mainCols,
    modelCols,
    showEndpoint: mainCols >= 56,
    showTokens: mainCols >= 74,
    showKey: mainCols >= 90,
    showTtft: mainCols >= 100,
  };
}

export function computeOverviewReqColumns(tableCols: number): OverviewReqColumnLayout {
  const safeW = Math.max(48, Math.floor(tableCols));
  const modelCols = safeW >= 92 ? 22 : safeW >= 74 ? 18 : 16;

  return {
    modelCols,
    showTokens: safeW >= 62,
    showKey: safeW >= 78,
    showTtft: safeW >= 88,
    showFmt: safeW >= 96,
  };
}

export function computeAnalyticsLayout(innerWidth: number): AnalyticsSplitLayout {
  const safeW = Math.max(48, Math.floor(innerWidth));
  const showSide = safeW >= 100;
  const sideCols = showSide ? Math.max(36, Math.min(54, Math.floor(safeW * 0.36))) : 0;
  const splitTableCols = Math.max(48, showSide ? safeW - sideCols - 3 : safeW);
  return { showSide, sideCols, splitTableCols };
}

export function computeAnalyticsModelsColumns(tableCols: number): AnalyticsModelsColumnLayout {
  const safeW = Math.max(40, Math.floor(tableCols));
  const modelCols = safeW >= 72 ? 24 : safeW >= 58 ? 20 : 16;

  return {
    modelCols,
    showP95: safeW >= 48,
    showTokens: safeW >= 58,
    showShare: safeW >= 70,
  };
}

export function computeAnalyticsKeysColumns(tableCols: number): AnalyticsKeysColumnLayout {
  const safeW = Math.max(36, Math.floor(tableCols));
  const keyCols = safeW >= 60 ? 20 : 16;

  return {
    keyCols,
    showTokens: safeW >= 42,
    showLast: safeW >= 52,
    showActivity: safeW >= 64,
  };
}

export function computeAnalyticsReqColumns(tableCols: number): AnalyticsReqColumnLayout {
  const safeW = Math.max(48, Math.floor(tableCols));
  const modelCols = safeW >= 82 ? 22 : safeW >= 68 ? 18 : 16;

  return {
    modelCols,
    showTokens: safeW >= 62,
    showKey: safeW >= 78,
  };
}

export function computeCopilotCatalogColumns(tableCols: number): CopilotCatalogColumnLayout {
  const safeW = Math.max(56, Math.floor(tableCols));
  const idCols = safeW >= 108 ? 28 : safeW >= 86 ? 24 : 20;
  const nameCols = safeW >= 118 ? 22 : 18;

  return {
    idCols,
    nameCols,
    showMaxOut: safeW >= 74,
    showName: safeW >= 96,
    showType: safeW >= 112,
    showPick: safeW >= 122,
  };
}

export function computeConnectKeysColumns(tableCols: number): ConnectKeysColumnLayout {
  const leftAvail = Math.max(25, Math.floor(tableCols) - 35);
  const nameCols = leftAvail >= 68 ? 20 : 16;

  return {
    nameCols,
    showPrefix: leftAvail >= 42,
    showIpPolicy: leftAvail >= 58,
    showLastUsed: leftAvail >= 76,
    showCreated: leftAvail >= 88,
  };
}
