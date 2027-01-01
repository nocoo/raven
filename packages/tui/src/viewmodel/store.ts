import type {
  ApiKeyPublic,
  BreakdownEntry,
  ConnectionInfo,
  CopilotModel,
  CopilotUser,
  EdgeAggregatedModel,
  EdgeCompressionMode,
  EdgeGroup,
  EdgeSession,
  EdgeStatusSnapshot,
  EdgeStrategy,
  HostSnapshot,
  InFlightRequest,
  IPLocation,
  IPPolicy,
  LiveInfo,
  LogEvent,
  LogLevel,
  PercentilesResult,
  RequestRow,
  SentinelStatus,
  SettingsData,
  Socks5Data,
  Socks5TestResult,
  SummaryResult,
  TimeseriesBucket,
} from "../model/types.ts";
import { formatCompact, formatLatency, type TimeRange } from "./format.ts";

export type TuiTab =
  "overview" | "analytics" | "copilot" | "connect" | "settings" | "logs" | "edge";
export type EdgeSubTab = "origins" | "models" | "groups" | "sessions";
export type TrafficMetric = "requests" | "tokens" | "latency";
export type AnalyticsSubTab = "models" | "keys" | "requests";
export type ConnectSubTab = "keys" | "snippets";
export type OverviewSort = "timestamp" | "latency_ms" | "total_tokens" | "ttft_ms";
export type SnippetLang = "curl" | "python" | "typescript";
export type SetupGuideClient = "claude-code" | "codex" | "cc-switch";

export type ModalState =
  | { type: "request-inspect"; requestId: string }
  | { type: "create-key"; draftName: string; createdSecret: string | null }
  | {
      type: "ip-policy";
      keyId: string | null;
      keyName: string;
      enabled: boolean;
      rangesText: string;
      trustedText: string;
      focusField: "ranges" | "trusted";
    }
  | { type: "confirm-delete-key"; keyId: string; keyName: string }
  | {
      type: "edit-value";
      target:
        | "vscode_version"
        | "copilot_chat_version"
        | "cors_add_origin"
        | "socks5_host"
        | "socks5_port"
        | "socks5_user"
        | "socks5_pass"
        | "tavily_key";
      title: string;
      value: string;
      placeholder: string;
    }
  | {
      type: "edge-origin-form";
      mode: "add" | "edit";
      id: string;
      name: string;
      url: string;
      apiKey: string;
      focusField: "id" | "name" | "url" | "apiKey";
    }
  | {
      type: "edge-group-form";
      mode: "add" | "edit";
      id: string;
      name: string;
      modelsText: string;
      focusField: "id" | "name" | "modelsText";
    }
  | {
      type: "edge-config-form";
      strategy: EdgeStrategy;
      compression: EdgeCompressionMode;
      sessionTtlSec: string;
      cooldownSec: string;
      rateLimitCooldownSec: string;
      connectTimeoutMs: string;
      requestDeadlineMs: string;
      streamIdleTimeoutMs: string;
      focusField:
        | "sessionTtlSec"
        | "cooldownSec"
        | "rateLimitCooldownSec"
        | "connectTimeoutMs"
        | "requestDeadlineMs"
        | "streamIdleTimeoutMs";
    }
  | { type: "confirm-delete-edge-origin"; originId: string; originName: string }
  | { type: "confirm-delete-edge-group"; groupId: string; groupName: string }
  | { type: "log-json"; groupKey: string }
  | { type: "help" };

export interface LogGroup {
  key: string;
  requestId: string | null;
  ts: number;
  maxLevel: LogLevel;
  events: LogEvent[];
}

export interface TuiState {
  activeTab: TuiTab;
  timeRange: TimeRange;
  trafficMetric: TrafficMetric;
  overviewLeftChart: "cpu" | "latency";
  paused: boolean;
  mouseEnabled: boolean;
  filterPromptOpen: boolean;

  // Overview + live metrics
  live: LiveInfo | null;
  host: HostSnapshot | null;
  summary: SummaryResult | null;
  timeseries: TimeseriesBucket[];
  latPercentiles: PercentilesResult | null;
  ttftPercentiles: PercentilesResult | null;
  topModels: BreakdownEntry[];
  topKeys: BreakdownEntry[];
  overviewRequests: RequestRow[];
  overviewSort: OverviewSort;
  overviewErrorsOnly: boolean;
  overviewFilter: string;
  selectedOverviewReqId: string | null;

  // Analytics
  analyticsSubTab: AnalyticsSubTab;
  allModelsBreakdown: BreakdownEntry[];
  allKeysBreakdown: BreakdownEntry[];
  selectedModelKey: string | null;
  selectedKeyId: string | null;
  drillTimeseries: TimeseriesBucket[];
  keyIpBreakdown: BreakdownEntry[];
  analyticsRequests: RequestRow[];
  analyticsRequestsTotal: number;
  analyticsPage: number;
  analyticsModelFilter: string | null;
  analyticsKeyFilter: string | null;
  analyticsStatusFilter: string | null;
  analyticsSearch: string;
  selectedAnalyticsReqId: string | null;
  ipLocations: Record<string, IPLocation>;

  // Copilot
  copilotUser: CopilotUser | null;
  sentinel: SentinelStatus | null;
  copilotModels: CopilotModel[];
  copilotVendorFilter: string;
  copilotSearch: string;
  selectedCopilotModelId: string | null;

  // Connect
  connectSubTab: ConnectSubTab;
  keys: ApiKeyPublic[];
  selectedConnectKeyId: string | null;
  globalIpPolicy: IPPolicy | null;
  keyIpPolicies: Record<string, IPPolicy>;
  connectionInfo: ConnectionInfo | null;
  snippetLang: SnippetLang;
  setupGuide: SetupGuideClient;
  snippetModel: string;

  // Settings
  settings: SettingsData | null;
  socks5: Socks5Data | null;
  socks5TestResult: Socks5TestResult | null;
  socks5Testing: boolean;
  selectedSettingRow: number;

  // Logs & In-Flight
  logsConnected: boolean;
  logs: LogEvent[];
  logLevelFilter: LogLevel;
  logSearch: string;
  logRequestIdFilter: string | null;
  selectedLogGroupKey: string | null;
  inFlight: Record<string, InFlightRequest>;

  // Edge
  edgeSubTab: EdgeSubTab;
  edgeStatus: EdgeStatusSnapshot | null;
  edgeModels: EdgeAggregatedModel[];
  edgeGroups: EdgeGroup[];
  edgeSessions: EdgeSession[];
  selectedEdgeOriginId: string | null;
  selectedEdgeGroupId: string | null;

  // Feedback
  modal: ModalState | null;
  toast: string | null;
  errorBanner: string | null;
}

export type TuiAction =
  | { type: "SET_TAB"; tab: TuiTab }
  | { type: "CYCLE_RANGE" }
  | { type: "SET_RANGE"; range: TimeRange }
  | { type: "SET_TRAFFIC_METRIC"; metric: TrafficMetric }
  | { type: "TOGGLE_LEFT_CHART" }
  | { type: "TOGGLE_PAUSE" }
  | { type: "TOGGLE_MOUSE" }
  | { type: "SET_FILTER_PROMPT"; open: boolean }
  | { type: "SET_HOST"; host: HostSnapshot }
  | { type: "SET_LIVE"; live: LiveInfo }
  | { type: "SET_SENTINEL"; sentinel: SentinelStatus }
  | {
      type: "SET_OVERVIEW_DATA";
      summary: SummaryResult;
      timeseries: TimeseriesBucket[];
      latPercentiles: PercentilesResult;
      ttftPercentiles: PercentilesResult;
      topModels: BreakdownEntry[];
      topKeys: BreakdownEntry[];
      requests: RequestRow[];
    }
  | {
      type: "SET_OVERVIEW_SNAPSHOT";
      live: LiveInfo;
      sentinel: SentinelStatus | null;
      summary: SummaryResult;
      timeseries: TimeseriesBucket[];
      latPercentiles: PercentilesResult;
      ttftPercentiles: PercentilesResult;
      topModels: BreakdownEntry[];
      topKeys: BreakdownEntry[];
      requests: RequestRow[];
      settings?: SettingsData;
      socks5?: Socks5Data;
    }
  | { type: "CYCLE_OVERVIEW_SORT" }
  | { type: "TOGGLE_OVERVIEW_ERRORS" }
  | { type: "SET_OVERVIEW_FILTER"; value: string }
  | { type: "SELECT_OVERVIEW_REQ"; id: string | null }
  | { type: "MOVE_OVERVIEW_REQ"; delta: number }
  | { type: "SET_ANALYTICS_SUB"; sub: AnalyticsSubTab }
  | {
      type: "SET_ANALYTICS_MODELS";
      models: BreakdownEntry[];
      selectedKey: string | null;
      drillTimeseries: TimeseriesBucket[];
    }
  | {
      type: "SET_ANALYTICS_KEYS";
      keys: BreakdownEntry[];
      selectedKeyId: string | null;
      drillTimeseries: TimeseriesBucket[];
      keyIpBreakdown: BreakdownEntry[];
    }
  | { type: "SET_ANALYTICS_REQUESTS"; rows: RequestRow[]; total: number }
  | {
      type: "SET_ANALYTICS_FILTER";
      model?: string | null;
      keyId?: string | null;
      status?: string | null;
      search?: string;
      page?: number;
    }
  | { type: "SELECT_ANALYTICS_REQ"; id: string | null }
  | { type: "SET_IP_LOCATION"; ip: string; location: IPLocation }
  | {
      type: "SET_COPILOT_DATA";
      user: CopilotUser | null;
      sentinel: SentinelStatus | null;
      models: CopilotModel[];
    }
  | { type: "SET_COPILOT_FILTER"; vendor?: string; search?: string }
  | { type: "SELECT_COPILOT_MODEL"; id: string | null }
  | { type: "SET_CONNECT_SUB"; sub: ConnectSubTab }
  | {
      type: "SET_CONNECT_DATA";
      keys: ApiKeyPublic[];
      globalIp: IPPolicy;
      connectionInfo: ConnectionInfo;
    }
  | { type: "SELECT_CONNECT_KEY"; id: string | null }
  | { type: "SET_KEY_IP_POLICY"; keyId: string; policy: IPPolicy }
  | { type: "SET_SNIPPET_OPTS"; lang?: SnippetLang; guide?: SetupGuideClient; model?: string }
  | {
      type: "SET_SETTINGS_DATA";
      settings: SettingsData;
      socks5?: Socks5Data | null;
      globalIp?: IPPolicy;
    }
  | { type: "SET_EDGE_SUB"; sub: EdgeSubTab }
  | {
      type: "SET_EDGE_DATA";
      status: EdgeStatusSnapshot;
      models: EdgeAggregatedModel[];
      groups: EdgeGroup[];
      sessions: EdgeSession[];
    }
  | { type: "SELECT_EDGE_ORIGIN"; id: string | null }
  | { type: "SELECT_EDGE_GROUP"; id: string | null }
  | { type: "SET_SOCKS5_TEST"; testing: boolean; result: Socks5TestResult | null }
  | { type: "MOVE_SETTING_ROW"; delta: number; maxRows: number }
  | { type: "PUSH_LOG_EVENT"; event: LogEvent }
  | { type: "SET_LOGS_CONNECTED"; connected: boolean }
  | { type: "SET_LOG_FILTERS"; level?: LogLevel; search?: string; requestId?: string | null }
  | { type: "CLEAR_LOGS" }
  | { type: "SELECT_LOG_GROUP"; groupKey: string | null }
  | { type: "OPEN_MODAL"; modal: ModalState }
  | { type: "CLOSE_MODAL" }
  | { type: "SET_TOAST"; msg: string | null }
  | { type: "SET_ERROR"; msg: string | null };

const TIME_RANGES: readonly TimeRange[] = ["1h", "6h", "24h", "7d", "30d"];
const OVERVIEW_SORTS: readonly OverviewSort[] = [
  "timestamp",
  "latency_ms",
  "total_tokens",
  "ttft_ms",
];
const LOG_ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const MAX_LOG_EVENTS = 200;
const MAX_IP_LOCATIONS = 100;

export function shouldAcceptTuiLogEvent(event: LogEvent, logLevelFilter: LogLevel): boolean {
  if (
    (event.type === "sse_chunk" || event.type === "upstream_raw_sse") &&
    logLevelFilter !== "debug"
  ) {
    return false;
  }
  return true;
}

export function createInitialState(): TuiState {
  return {
    activeTab: "overview",
    timeRange: "24h",
    trafficMetric: "requests",
    overviewLeftChart: "cpu",
    paused: false,
    mouseEnabled: true,
    filterPromptOpen: false,

    live: null,
    host: null,
    summary: null,
    timeseries: [],
    latPercentiles: null,
    ttftPercentiles: null,
    topModels: [],
    topKeys: [],
    overviewRequests: [],
    overviewSort: "timestamp",
    overviewErrorsOnly: false,
    overviewFilter: "",
    selectedOverviewReqId: null,

    analyticsSubTab: "models",
    allModelsBreakdown: [],
    allKeysBreakdown: [],
    selectedModelKey: null,
    selectedKeyId: null,
    drillTimeseries: [],
    keyIpBreakdown: [],
    analyticsRequests: [],
    analyticsRequestsTotal: 0,
    analyticsPage: 0,
    analyticsModelFilter: null,
    analyticsKeyFilter: null,
    analyticsStatusFilter: null,
    analyticsSearch: "",
    selectedAnalyticsReqId: null,
    ipLocations: {},

    copilotUser: null,
    sentinel: null,
    copilotModels: [],
    copilotVendorFilter: "all",
    copilotSearch: "",
    selectedCopilotModelId: null,

    connectSubTab: "keys",
    keys: [],
    selectedConnectKeyId: null,
    globalIpPolicy: null,
    keyIpPolicies: {},
    connectionInfo: null,
    snippetLang: "curl",
    setupGuide: "claude-code",
    snippetModel: "claude-sonnet-4",

    settings: null,
    socks5: null,
    socks5TestResult: null,
    socks5Testing: false,
    selectedSettingRow: 0,

    logsConnected: false,
    logs: [],
    logLevelFilter: "info",
    logSearch: "",
    logRequestIdFilter: null,
    selectedLogGroupKey: null,
    inFlight: {},

    edgeSubTab: "origins",
    edgeStatus: null,
    edgeModels: [],
    edgeGroups: [],
    edgeSessions: [],
    selectedEdgeOriginId: null,
    selectedEdgeGroupId: null,

    modal: null,
    toast: null,
    errorBanner: null,
  };
}

function updateInFlight(
  inFlight: Record<string, InFlightRequest>,
  ev: LogEvent,
): Record<string, InFlightRequest> {
  if (!ev.requestId) return inFlight;
  if (ev.type === "request_start") {
    const data = ev.data ?? {};
    return {
      ...inFlight,
      [ev.requestId]: {
        requestId: ev.requestId,
        startedAt: ev.ts,
        model: typeof data.model === "string" ? data.model : "copilot",
        keyName: typeof data.accountName === "string" ? data.accountName : "key",
        path: typeof data.path === "string" ? data.path : "/v1",
      },
    };
  }
  if (ev.type === "request_end" || ev.type === "upstream_error") {
    if (!(ev.requestId in inFlight)) return inFlight;
    const next = { ...inFlight };
    delete next[ev.requestId];
    return next;
  }
  return inFlight;
}

export function reduceState(state: TuiState, action: TuiAction): TuiState {
  switch (action.type) {
    case "SET_TAB":
      return { ...state, activeTab: action.tab, filterPromptOpen: false };
    case "CYCLE_RANGE": {
      const idx = TIME_RANGES.indexOf(state.timeRange);
      const next = TIME_RANGES[(idx + 1) % TIME_RANGES.length] ?? "24h";
      return { ...state, timeRange: next };
    }
    case "SET_RANGE":
      return { ...state, timeRange: action.range };
    case "SET_TRAFFIC_METRIC":
      return { ...state, trafficMetric: action.metric };
    case "TOGGLE_LEFT_CHART":
      return {
        ...state,
        overviewLeftChart: state.overviewLeftChart === "cpu" ? "latency" : "cpu",
      };
    case "TOGGLE_PAUSE":
      return { ...state, paused: !state.paused };
    case "TOGGLE_MOUSE":
      return { ...state, mouseEnabled: !state.mouseEnabled };
    case "SET_FILTER_PROMPT":
      return { ...state, filterPromptOpen: action.open };
    case "SET_HOST":
      return { ...state, host: action.host };
    case "SET_LIVE":
      return { ...state, live: action.live };
    case "SET_SENTINEL":
      return { ...state, sentinel: action.sentinel };
    case "SET_OVERVIEW_DATA": {
      const selectedStillExists = action.requests.some((r) => r.id === state.selectedOverviewReqId);
      const nextSel = selectedStillExists
        ? state.selectedOverviewReqId
        : (action.requests[0]?.id ?? null);
      return {
        ...state,
        summary: action.summary,
        timeseries: action.timeseries,
        latPercentiles: action.latPercentiles,
        ttftPercentiles: action.ttftPercentiles,
        topModels: action.topModels,
        topKeys: action.topKeys,
        overviewRequests: action.requests,
        selectedOverviewReqId: nextSel,
      };
    }
    case "SET_OVERVIEW_SNAPSHOT": {
      const selectedStillExists = action.requests.some((r) => r.id === state.selectedOverviewReqId);
      const nextSel = selectedStillExists
        ? state.selectedOverviewReqId
        : (action.requests[0]?.id ?? null);
      return {
        ...state,
        live: action.live,
        sentinel: action.sentinel,
        summary: action.summary,
        timeseries: action.timeseries,
        latPercentiles: action.latPercentiles,
        ttftPercentiles: action.ttftPercentiles,
        topModels: action.topModels,
        topKeys: action.topKeys,
        overviewRequests: action.requests,
        selectedOverviewReqId: nextSel,
        ...(action.settings ? { settings: action.settings } : {}),
        ...(action.socks5 ? { socks5: action.socks5 } : {}),
      };
    }
    case "CYCLE_OVERVIEW_SORT": {
      const idx = OVERVIEW_SORTS.indexOf(state.overviewSort);
      const next = OVERVIEW_SORTS[(idx + 1) % OVERVIEW_SORTS.length] ?? "timestamp";
      return { ...state, overviewSort: next };
    }
    case "TOGGLE_OVERVIEW_ERRORS":
      return { ...state, overviewErrorsOnly: !state.overviewErrorsOnly };
    case "SET_OVERVIEW_FILTER":
      return { ...state, overviewFilter: action.value };
    case "SELECT_OVERVIEW_REQ":
      return { ...state, selectedOverviewReqId: action.id };
    case "MOVE_OVERVIEW_REQ": {
      const visible = filterRequests(
        state.overviewRequests,
        state.overviewFilter,
        state.overviewErrorsOnly,
      );
      if (visible.length === 0) return state;
      const curIdx = visible.findIndex((r) => r.id === state.selectedOverviewReqId);
      const base = Math.max(0, curIdx);
      const nextIdx = Math.max(0, Math.min(visible.length - 1, base + action.delta));
      return { ...state, selectedOverviewReqId: visible[nextIdx]?.id ?? null };
    }
    case "SET_ANALYTICS_SUB":
      return { ...state, analyticsSubTab: action.sub, filterPromptOpen: false };
    case "SET_ANALYTICS_MODELS":
      return {
        ...state,
        allModelsBreakdown: action.models,
        selectedModelKey: action.selectedKey,
        drillTimeseries: action.drillTimeseries,
      };
    case "SET_ANALYTICS_KEYS":
      return {
        ...state,
        allKeysBreakdown: action.keys,
        selectedKeyId: action.selectedKeyId,
        drillTimeseries: action.drillTimeseries,
        keyIpBreakdown: action.keyIpBreakdown,
      };
    case "SET_ANALYTICS_REQUESTS":
      return {
        ...state,
        analyticsRequests: action.rows,
        analyticsRequestsTotal: action.total,
        selectedAnalyticsReqId: action.rows.some((r) => r.id === state.selectedAnalyticsReqId)
          ? state.selectedAnalyticsReqId
          : (action.rows[0]?.id ?? null),
      };
    case "SET_ANALYTICS_FILTER":
      return {
        ...state,
        analyticsModelFilter:
          action.model !== undefined ? action.model : state.analyticsModelFilter,
        analyticsKeyFilter: action.keyId !== undefined ? action.keyId : state.analyticsKeyFilter,
        analyticsStatusFilter:
          action.status !== undefined ? action.status : state.analyticsStatusFilter,
        analyticsSearch: action.search !== undefined ? action.search : state.analyticsSearch,
        analyticsPage: action.page !== undefined ? action.page : state.analyticsPage,
      };
    case "SELECT_ANALYTICS_REQ":
      return { ...state, selectedAnalyticsReqId: action.id };
    case "SET_IP_LOCATION": {
      const next: Record<string, IPLocation> = {
        ...state.ipLocations,
        [action.ip]: action.location,
      };
      const keys = Object.keys(next);
      if (keys.length > MAX_IP_LOCATIONS && keys[0]) {
        delete next[keys[0]];
      }
      return { ...state, ipLocations: next };
    }
    case "SET_COPILOT_DATA":
      return {
        ...state,
        copilotUser: action.user ?? state.copilotUser,
        sentinel: action.sentinel ?? state.sentinel,
        copilotModels: action.models,
        selectedCopilotModelId: action.models.some((m) => m.id === state.selectedCopilotModelId)
          ? state.selectedCopilotModelId
          : (action.models[0]?.id ?? null),
      };
    case "SET_COPILOT_FILTER":
      return {
        ...state,
        copilotVendorFilter: action.vendor ?? state.copilotVendorFilter,
        copilotSearch: action.search ?? state.copilotSearch,
      };
    case "SELECT_COPILOT_MODEL":
      return { ...state, selectedCopilotModelId: action.id };
    case "SET_CONNECT_SUB":
      return { ...state, connectSubTab: action.sub };
    case "SET_CONNECT_DATA":
      return {
        ...state,
        keys: action.keys,
        globalIpPolicy: action.globalIp,
        connectionInfo: action.connectionInfo,
        selectedConnectKeyId: action.keys.some((k) => k.id === state.selectedConnectKeyId)
          ? state.selectedConnectKeyId
          : (action.keys[0]?.id ?? null),
        snippetModel: action.connectionInfo.models[0] ?? state.snippetModel,
      };
    case "SELECT_CONNECT_KEY":
      return { ...state, selectedConnectKeyId: action.id };
    case "SET_KEY_IP_POLICY":
      return {
        ...state,
        keyIpPolicies: { ...state.keyIpPolicies, [action.keyId]: action.policy },
      };
    case "SET_SNIPPET_OPTS":
      return {
        ...state,
        snippetLang: action.lang ?? state.snippetLang,
        setupGuide: action.guide ?? state.setupGuide,
        snippetModel: action.model ?? state.snippetModel,
      };
    case "SET_SETTINGS_DATA":
      return {
        ...state,
        settings: action.settings,
        socks5: action.socks5 !== undefined ? action.socks5 : state.socks5,
        globalIpPolicy: action.globalIp ?? state.globalIpPolicy,
      };
    case "SET_EDGE_SUB":
      return { ...state, edgeSubTab: action.sub };
    case "SET_EDGE_DATA":
      return {
        ...state,
        edgeStatus: action.status,
        edgeModels: action.models,
        edgeGroups: action.groups,
        edgeSessions: action.sessions,
        selectedEdgeOriginId: action.status.origins.some((o) => o.id === state.selectedEdgeOriginId)
          ? state.selectedEdgeOriginId
          : (action.status.origins[0]?.id ?? null),
        selectedEdgeGroupId: action.groups.some((g) => g.id === state.selectedEdgeGroupId)
          ? state.selectedEdgeGroupId
          : (action.groups[0]?.id ?? null),
      };
    case "SELECT_EDGE_ORIGIN":
      return { ...state, selectedEdgeOriginId: action.id };
    case "SELECT_EDGE_GROUP":
      return { ...state, selectedEdgeGroupId: action.id };
    case "SET_SOCKS5_TEST":
      return { ...state, socks5Testing: action.testing, socks5TestResult: action.result };
    case "MOVE_SETTING_ROW": {
      const next = Math.max(
        0,
        Math.min(Math.max(0, action.maxRows - 1), state.selectedSettingRow + action.delta),
      );
      return { ...state, selectedSettingRow: next };
    }
    case "PUSH_LOG_EVENT": {
      const nextInFlight = updateInFlight(state.inFlight, action.event);
      if (state.paused) return { ...state, inFlight: nextInFlight };
      const logs = [action.event, ...state.logs];
      if (logs.length > MAX_LOG_EVENTS) logs.length = MAX_LOG_EVENTS;
      return { ...state, logs, inFlight: nextInFlight };
    }
    case "SET_LOGS_CONNECTED":
      return { ...state, logsConnected: action.connected };
    case "SET_LOG_FILTERS":
      return {
        ...state,
        logLevelFilter: action.level ?? state.logLevelFilter,
        logSearch: action.search ?? state.logSearch,
        logRequestIdFilter:
          action.requestId !== undefined ? action.requestId : state.logRequestIdFilter,
      };
    case "CLEAR_LOGS":
      return { ...state, logs: [], selectedLogGroupKey: null };
    case "SELECT_LOG_GROUP":
      return { ...state, selectedLogGroupKey: action.groupKey };
    case "OPEN_MODAL":
      return { ...state, modal: action.modal, filterPromptOpen: false };
    case "CLOSE_MODAL":
      return { ...state, modal: null };
    case "SET_TOAST":
      return { ...state, toast: action.msg };
    case "SET_ERROR":
      return { ...state, errorBanner: action.msg };
  }
}

export function filterRequests(
  rows: readonly RequestRow[],
  search: string,
  errorsOnly = false,
): RequestRow[] {
  const q = search.trim().toLowerCase();
  return rows.filter((r) => {
    if (errorsOnly && r.status !== "error") return false;
    if (!q) return true;
    const hay =
      `${r.id} ${r.model} ${r.account_name} ${r.client_format} ${r.client_ip ?? ""} ${r.path}`.toLowerCase();
    return hay.includes(q);
  });
}

export const NEW_MODEL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function isNewModel(firstSeenAt: number | null | undefined, now = Date.now()): boolean {
  return (
    typeof firstSeenAt === "number" &&
    Number.isFinite(firstSeenAt) &&
    firstSeenAt > 0 &&
    now - firstSeenAt < NEW_MODEL_WINDOW_MS
  );
}

export function filterCopilotModels(
  models: readonly CopilotModel[],
  vendor: string,
  search: string,
  now = Date.now(),
): CopilotModel[] {
  const q = search.trim().toLowerCase();
  const filtered = models.filter((m) => {
    if (vendor !== "all" && (m.vendor ?? "Unknown") !== vendor) return false;
    if (!q) return true;
    const hay =
      `${m.id} ${m.name ?? ""} ${m.vendor ?? ""} ${m.capabilities?.family ?? ""}`.toLowerCase();
    return hay.includes(q);
  });
  return filtered.sort(
    (a, b) => Number(isNewModel(b.first_seen_at, now)) - Number(isNewModel(a.first_seen_at, now)),
  );
}

export function groupLogEvents(
  events: readonly LogEvent[],
  minLevel: LogLevel,
  search: string,
  requestIdFilter: string | null,
): LogGroup[] {
  const threshold = LOG_ORDER[minLevel];
  const q = search.trim().toLowerCase();

  const groups: LogGroup[] = [];
  const byKey = new Map<string, LogGroup>();

  for (const ev of events) {
    if (LOG_ORDER[ev.level] < threshold) continue;
    if (requestIdFilter && ev.requestId !== requestIdFilter) continue;
    if (q) {
      const hay =
        `${ev.msg} ${ev.requestId ?? ""} ${ev.data ? JSON.stringify(ev.data) : ""}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    const key = ev.requestId ?? `sys_${ev.ts}_${groups.length}`;
    let grp = byKey.get(key);
    if (!grp) {
      grp = {
        key,
        requestId: ev.requestId,
        ts: ev.ts,
        maxLevel: ev.level,
        events: [],
      };
      byKey.set(key, grp);
      groups.push(grp);
    }
    grp.events.push(ev);
    if (LOG_ORDER[ev.level] > LOG_ORDER[grp.maxLevel]) {
      grp.maxLevel = ev.level;
    }
  }
  return groups;
}

export interface LogGroupSummary {
  kind: "request" | "system";
  statusText: string;
  statusTone: "ok" | "err" | "warn" | "accent" | "dim" | "muted";
  model: string;
  latencyMs: number | null;
  latencyText: string;
  latencyTone: "warn" | "accent" | "fg" | "muted";
  ttftText: string;
  inTokText: string;
  outTokText: string;
  clientText: string;
  endpointText: string;
  detailText: string;
  detailTone: "err" | "warn" | "dim";
  extraNote: string | null;
  extraTone: "err" | "warn";
}

function extractCleanError(raw: string): string {
  const clean = (s: string) =>
    s
      .replace(/\.?\s*For more information,.*$/i, "")
      .replace(/\s+/g, " ")
      .trim();
  const jsonStart = raw.indexOf("{");
  const jsonEnd = raw.lastIndexOf("}");
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart, jsonEnd + 1)) as {
        error?: { message?: unknown };
        message?: unknown;
      };
      const extracted = parsed?.error?.message ?? parsed?.message;
      if (extracted) return clean(String(extracted));
    } catch {
      // fall through
    }
  }
  return clean(raw);
}

function pickString(
  records: ReadonlyArray<Record<string, unknown> | null | undefined>,
  keys: readonly string[],
): string | null {
  for (const rec of records) {
    if (!rec) continue;
    for (const k of keys) {
      const v = rec[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
  }
  return null;
}

function pickNumber(
  records: ReadonlyArray<Record<string, unknown> | null | undefined>,
  keys: readonly string[],
): number | null {
  for (const rec of records) {
    if (!rec) continue;
    for (const k of keys) {
      const v = rec[k];
      if (typeof v === "number" && Number.isFinite(v)) return v;
    }
  }
  return null;
}

function pickBool(
  records: ReadonlyArray<Record<string, unknown> | null | undefined>,
  key: string,
): boolean | null {
  for (const rec of records) {
    if (!rec) continue;
    if (typeof rec[key] === "boolean") return rec[key] as boolean;
  }
  return null;
}

export function summarizeLogGroup(
  group: LogGroup,
  inFlight: Record<string, InFlightRequest>,
  nowMs = Date.now(),
): LogGroupSummary {
  const head = group.events[0];
  if (!group.requestId) {
    const statusMap: Record<
      LogLevel,
      {
        text: string;
        tone: LogGroupSummary["statusTone"];
        detailTone: LogGroupSummary["detailTone"];
      }
    > = {
      error: { text: "✗ ERR", tone: "err", detailTone: "err" },
      warn: { text: "! WRN", tone: "warn", detailTone: "warn" },
      debug: { text: "· DBG", tone: "muted", detailTone: "dim" },
      info: { text: "· INF", tone: "dim", detailTone: "dim" },
    };
    const meta = statusMap[group.maxLevel];
    return {
      kind: "system",
      statusText: meta.text,
      statusTone: meta.tone,
      model: "system",
      latencyMs: null,
      latencyText: "—",
      latencyTone: "muted",
      ttftText: "—",
      inTokText: "—",
      outTokText: "—",
      clientText: "—",
      endpointText: "",
      detailText: head?.msg ?? "",
      detailTone: meta.detailTone,
      extraNote: null,
      extraTone: "warn",
    };
  }

  const endEv = group.events.find((ev) => ev.type === "request_end");
  const startEv = group.events.find((ev) => ev.type === "request_start");
  const errEv = group.events.find((ev) => ev.type === "upstream_error" || ev.level === "error");
  const inFlightReq = inFlight[group.requestId];
  const records = [endEv?.data, errEv?.data, startEv?.data, head?.data];

  const statusCode = pickNumber(records, ["statusCode"]);
  const statusStr = pickString(records, ["status"]);
  const model = pickString(records, ["resolvedModel", "model"]) ?? inFlightReq?.model ?? "—";
  const recordedLatency = pickNumber(records, ["latencyMs"]);
  const latencyMs =
    recordedLatency !== null
      ? recordedLatency
      : !endEv && (inFlightReq || startEv)
        ? Math.max(0, nowMs - (inFlightReq?.startedAt ?? startEv?.ts ?? group.ts))
        : null;
  const ttftMs = pickNumber(records, ["ttftMs"]);
  const inTok = pickNumber(records, ["inputTokens"]);
  const outTok = pickNumber(records, ["outputTokens"]);
  const path = pickString(records, ["path"]) ?? inFlightReq?.path ?? null;
  const stream = pickBool(records, "stream");
  const client = pickString(records, ["accountName", "clientName"]) ?? inFlightReq?.keyName ?? null;
  const rawError = pickString(records, ["error"]);
  const errorMsg = rawError ? extractCleanError(rawError) : null;

  let statusText: string;
  let statusTone: LogGroupSummary["statusTone"];
  if (statusStr === "cancelled") {
    statusText = "─ CAN";
    statusTone = "warn";
  } else if (
    statusStr === "error" ||
    (statusCode !== null && statusCode >= 400) ||
    group.maxLevel === "error"
  ) {
    statusText = statusCode !== null ? `✗ ${statusCode}` : "✗ ERR";
    statusTone = "err";
  } else if (!endEv && (Boolean(inFlightReq) || startEv?.type === "request_start")) {
    statusText = "◌ RUN";
    statusTone = "accent";
  } else if (statusCode !== null) {
    statusText = `● ${statusCode}`;
    statusTone = "ok";
  } else if (group.maxLevel === "warn") {
    statusText = "! WRN";
    statusTone = "warn";
  } else {
    statusText = endEv ? "● 200" : "· INF";
    statusTone = endEv ? "ok" : "dim";
  }

  const latencyText = latencyMs === null ? "—" : formatLatency(latencyMs);
  const latencyTone: LogGroupSummary["latencyTone"] =
    latencyMs === null
      ? "muted"
      : !endEv
        ? "accent"
        : latencyMs >= 5000
          ? "warn"
          : latencyMs >= 2000
            ? "accent"
            : "fg";
  const ttftText = ttftMs !== null ? formatLatency(ttftMs) : "—";
  const inTokText = inTok !== null ? formatCompact(inTok) : "—";
  const outTokText = outTok !== null ? formatCompact(outTok) : "—";
  const clientText = client ?? "—";

  const modePart = !endEv && stream !== null ? (stream ? "stream" : "sync") : null;
  const endpointParts = [path, modePart].filter(Boolean);
  let endpointText = endpointParts.length > 0 ? endpointParts.join(" · ") : (head?.msg ?? "—");
  if (endpointParts.length > 0 && group.events.length > 2) {
    endpointText += ` (${group.events.length})`;
  }

  const detailTone: LogGroupSummary["detailTone"] =
    errorMsg || group.maxLevel === "error" ? "err" : group.maxLevel === "warn" ? "warn" : "dim";

  let extraNote: string | null = null;
  let extraTone: LogGroupSummary["extraTone"] = "warn";
  if (errorMsg) {
    extraNote = errorMsg;
    extraTone = "err";
  } else {
    for (const ev of group.events) {
      if (ev.type !== "upstream_error" && ev.level !== "warn") continue;
      const candidate = ev.data?.error ? extractCleanError(String(ev.data.error)) : ev.msg.trim();
      if (
        candidate &&
        !endpointText.includes(candidate) &&
        !(statusStr === "cancelled" && candidate.toLowerCase() === "cancelled")
      ) {
        extraNote = candidate;
        extraTone = ev.type === "upstream_error" ? "err" : "warn";
        break;
      }
    }
  }

  return {
    kind: "request",
    statusText,
    statusTone,
    model,
    latencyMs,
    latencyText,
    latencyTone,
    ttftText,
    inTokText,
    outTokText,
    clientText,
    endpointText,
    detailText: endpointText,
    detailTone,
    extraNote,
    extraTone,
  };
}

export function validateSemver(v: string): boolean {
  return /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(v.trim());
}

export function validateOriginUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function parseNonEmptyLines(text: string): string[] {
  return text
    .split(/\r?\n|,/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isPrivateOrLoopbackIP(ip: string | null | undefined): boolean {
  if (!ip) return true;
  if (ip === "::1" || ip.startsWith("127.") || ip.startsWith("10.")) return true;
  if (
    ip.startsWith("192.168.") ||
    ip.startsWith("fc") ||
    ip.startsWith("fd") ||
    ip.startsWith("fe80:")
  ) {
    return true;
  }
  const m172 = /^172\.(\d+)\./.exec(ip);
  if (m172?.[1]) {
    const second = Number.parseInt(m172[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  const m100 = /^100\.(\d+)\./.exec(ip);
  if (m100?.[1]) {
    const second = Number.parseInt(m100[1], 10);
    if (second >= 64 && second <= 127) return true;
  }
  return false;
}

export function isCopilotLiveEnabled(live: LiveInfo | null): boolean {
  if (!live) return false;
  const mode = live.runtime_mode ?? "proxy";
  return mode === "proxy" || mode === "hybrid";
}
