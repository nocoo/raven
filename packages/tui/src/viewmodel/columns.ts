export interface LogsColumnLayout {
  showSidebar: boolean;
  sideCols: number;
  mainCols: number;
  modelCols: number;
  keyCols: number;
  showEndpoint: boolean;
  showTokens: boolean;
  showKey: boolean;
  showTtft: boolean;
}

export interface OverviewReqColumnLayout {
  modelCols: number;
  keyCols: number;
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
  barSlots: number;
  showP95: boolean;
  showTokens: boolean;
  showShare: boolean;
}

export interface AnalyticsKeysColumnLayout {
  keyCols: number;
  barSlots: number;
  showTokens: boolean;
  showLast: boolean;
  showActivity: boolean;
}

export interface AnalyticsReqColumnLayout {
  modelCols: number;
  keyCols: number;
  showTokens: boolean;
  showKey: boolean;
}

export interface CopilotCatalogColumnLayout {
  idCols: number;
  nameCols: number;
  vendorCols: number;
  showMaxOut: boolean;
  showName: boolean;
  showType: boolean;
  showPick: boolean;
}

export interface ConnectKeysColumnLayout {
  nameCols: number;
  ipPolicyCols: number;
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
  // Reserve 1 column for <scrollbox> vertical scrollbar.
  const usable = Math.max(46, mainCols - 1);

  const showEndpoint = mainCols >= 56;
  const showTokens = mainCols >= 74;
  const showKey = mainCols >= 90;
  const showTtft = mainCols >= 100;

  // Base fixed widths + separators: TIME(8) + " " + LVL(5) + " " + STATUS(5) + " " + "  " + TOTAL(7) = 30
  const fixed =
    30 +
    (showTokens ? 16 : 0) +
    (showKey ? 2 : showTokens && showEndpoint ? 1 : 0) +
    (showEndpoint ? 13 : 0) +
    (showTtft ? 8 : 0);

  const pool = Math.max(16, usable - fixed);
  const keyCols = showKey
    ? Math.max(12, Math.min(28, 12 + Math.floor(Math.max(0, pool - 32) * 0.35)))
    : 12;
  const modelCols = showKey ? Math.max(16, pool - keyCols) : pool;

  return {
    showSidebar,
    sideCols,
    mainCols,
    modelCols,
    keyCols,
    showEndpoint,
    showTokens,
    showKey,
    showTtft,
  };
}

export function computeOverviewReqColumns(tableCols: number): OverviewReqColumnLayout {
  const safeW = Math.max(50, Math.floor(tableCols));
  const usable = safeW - 1;

  const showTokens = safeW >= 62;
  const showKey = safeW >= 78;
  const showTtft = safeW >= 88;
  const showFmt = safeW >= 96;

  // Base: TIME(9) + STAT(5) + TOTAL(7) + ΔP50(8) + 4 separators = 33
  const fixed =
    33 + (showKey ? 1 : 0) + (showFmt ? 7 : 0) + (showTokens ? 8 : 0) + (showTtft ? 7 : 0);
  const pool = Math.max(16, usable - fixed);
  const keyCols = showKey
    ? Math.max(14, Math.min(28, 14 + Math.floor(Math.max(0, pool - 34) * 0.35)))
    : 14;
  const modelCols = showKey ? Math.max(16, pool - keyCols) : pool;

  return {
    modelCols,
    keyCols,
    showTokens,
    showKey,
    showTtft,
    showFmt,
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
  const usable = safeW - 1;

  const showP95 = safeW >= 48;
  const showTokens = safeW >= 58;
  const showShare = safeW >= 70;

  // Base: REQS(7) + ERR(5) + 2 separators = 14
  const nonBarFixed = 14 + (showShare ? 1 : 0) + (showTokens ? 9 : 0) + (showP95 ? 8 : 0);
  const barPool = Math.max(16, usable - nonBarFixed);
  const barSlots = showShare
    ? Math.max(10, Math.min(28, 10 + Math.floor(Math.max(0, barPool - 36) * 0.35)))
    : 10;
  const modelCols = Math.max(16, usable - (nonBarFixed + (showShare ? barSlots : 0)));

  return {
    modelCols,
    barSlots,
    showP95,
    showTokens,
    showShare,
  };
}

export function computeAnalyticsKeysColumns(tableCols: number): AnalyticsKeysColumnLayout {
  const safeW = Math.max(36, Math.floor(tableCols));
  const usable = safeW - 1;

  const showTokens = safeW >= 42;
  const showLast = safeW >= 52;
  const showActivity = safeW >= 64;

  // Base: REQS(7) + 1 separator = 8
  const nonBarFixed = 8 + (showActivity ? 1 : 0) + (showTokens ? 9 : 0) + (showLast ? 9 : 0);
  const barPool = Math.max(16, usable - nonBarFixed);
  const barSlots = showActivity
    ? Math.max(10, Math.min(28, 10 + Math.floor(Math.max(0, barPool - 34) * 0.35)))
    : 10;
  const keyCols = Math.max(16, usable - (nonBarFixed + (showActivity ? barSlots : 0)));

  return {
    keyCols,
    barSlots,
    showTokens,
    showLast,
    showActivity,
  };
}

export function computeAnalyticsReqColumns(tableCols: number): AnalyticsReqColumnLayout {
  const safeW = Math.max(50, Math.floor(tableCols));
  const usable = safeW - 1;

  const showTokens = safeW >= 62;
  const showKey = safeW >= 78;

  // Base: TIME(9) + STAT(5) + TOTAL(7) + ΔP50(8) + 4 separators = 33
  const fixed = 33 + (showKey ? 1 : 0) + (showTokens ? 8 : 0);
  const pool = Math.max(16, usable - fixed);
  const keyCols = showKey
    ? Math.max(14, Math.min(28, 14 + Math.floor(Math.max(0, pool - 34) * 0.35)))
    : 14;
  const modelCols = showKey ? Math.max(16, pool - keyCols) : pool;

  return {
    modelCols,
    keyCols,
    showTokens,
    showKey,
  };
}

export function computeCopilotCatalogColumns(tableCols: number): CopilotCatalogColumnLayout {
  const safeW = Math.max(58, Math.floor(tableCols));
  const usable = safeW - 1;

  const showMaxOut = safeW >= 74;
  const showName = safeW >= 96;
  const showType = safeW >= 112;
  const showPick = safeW >= 122;

  // Base: CONTEXT(10) + STATE(12) + 3 separators = 25
  const nonFlex =
    25 + (showName ? 1 : 0) + (showType ? 11 : 0) + (showMaxOut ? 10 : 0) + (showPick ? 6 : 0);
  const totalFlex = Math.max(32, usable - nonFlex);
  const vendorCols = Math.max(
    12,
    Math.min(22, 12 + Math.floor(Math.max(0, totalFlex - 52) * 0.18)),
  );
  const remPool = Math.max(20, totalFlex - vendorCols);

  const idCols = showName ? Math.max(20, Math.round(remPool * 0.55)) : remPool;
  const nameCols = showName ? Math.max(16, remPool - idCols) : 18;

  return {
    idCols,
    nameCols,
    vendorCols,
    showMaxOut,
    showName,
    showType,
    showPick,
  };
}

export function computeConnectKeysColumns(tableCols: number): ConnectKeysColumnLayout {
  const leftAvail = Math.max(26, Math.floor(tableCols) - 38);

  const showPrefix = leftAvail >= 42;
  const showIpPolicy = leftAvail >= 58;
  const showLastUsed = leftAvail >= 76;
  const showCreated = leftAvail >= 88;

  // Base left: STATUS(9) + 1 separator = 10
  const fixed =
    10 +
    (showPrefix ? 15 : 0) +
    (showIpPolicy ? 1 : 0) +
    (showCreated ? 12 : 0) +
    (showLastUsed ? 12 : 0);
  const pool = Math.max(16, leftAvail - fixed);
  const ipPolicyCols = showIpPolicy
    ? Math.max(15, Math.min(26, 15 + Math.floor(Math.max(0, pool - 36) * 0.35)))
    : 15;
  const nameCols = showIpPolicy ? Math.max(16, pool - ipPolicyCols) : pool;

  return {
    nameCols,
    ipPolicyCols,
    showPrefix,
    showIpPolicy,
    showLastUsed,
    showCreated,
  };
}
