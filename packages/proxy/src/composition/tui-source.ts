import type {
  AnalyticsQuery,
  ApiKeyCreated,
  ApiKeyPublic,
  BreakdownEntry,
  ConnectionInfo,
  CopilotModel,
  CopilotUser,
  EdgeAggregatedModel,
  EdgeConfig,
  EdgeGroup,
  EdgeOriginStatus,
  EdgeSession,
  EdgeStatusSnapshot,
  IPLocation,
  IPPolicy,
  LiveInfo,
  LogEvent,
  PercentilesResult,
  QueryResult,
  RequestsQuery,
  SentinelStatus,
  SettingsData,
  Socks5Data,
  Socks5TestPayload,
  Socks5TestResult,
  Socks5UpdatePayload,
  SummaryResult,
  TimeseriesBucket,
  TuiDataSource,
} from "@raven/tui/types";
import type { Hono } from "hono";
import type { logEmitter as defaultLogEmitter } from "../util/logger";

export function shouldStartTui(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  stdoutIsTTY: boolean,
  stdinIsTTY: boolean,
): boolean {
  if (!stdoutIsTTY || !stdinIsTTY) return false;
  if (argv.includes("--no-tui")) return false;
  const envFlag = env.RAVEN_NO_TUI?.trim().toLowerCase();
  if (envFlag === "1" || envFlag === "true") return false;
  return true;
}

function buildAnalyticsSearchParams(q: AnalyticsQuery): URLSearchParams {
  const sp = new URLSearchParams();
  if (q.from !== undefined) sp.set("from", String(q.from));
  if (q.to !== undefined) sp.set("to", String(q.to));
  if (q.model) sp.set("model", q.model);
  if (q.key_id) sp.set("key_id", q.key_id);
  if (q.format) sp.set("format", q.format);
  if (q.status) sp.set("status", q.status);
  if (q.has_error) sp.set("has_error", "true");
  return sp;
}

async function parseApiError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string | { message?: string }; message?: string };
    if (typeof body.error === "string") return body.error;
    if (body.error && typeof body.error.message === "string") return body.error.message;
    if (typeof body.message === "string") return body.message;
  } catch {
    // Non-JSON response
  }
  return `HTTP ${res.status}`;
}

export interface InProcessSourceOptions {
  apiApp: Hono;
  logEmitter: typeof defaultLogEmitter;
  port: number;
  baseUrl?: string | null;
}

export function createInProcessTuiSource(opts: InProcessSourceOptions): TuiDataSource {
  const targetLabel = opts.baseUrl ? new URL(opts.baseUrl).host : `:${opts.port}`;

  async function callApi<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    if (init?.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const req = new Request(`http://127.0.0.1${path}`, {
      ...init,
      headers,
    });
    const res = await opts.apiApp.fetch(req);
    if (!res.ok) {
      throw new Error(await parseApiError(res));
    }
    return (await res.json()) as T;
  }

  return {
    mode: "in-process",
    targetLabel,

    getLive: () => callApi<LiveInfo>("/api/live"),

    getSummary(q) {
      const sp = buildAnalyticsSearchParams(q);
      const qs = sp.toString();
      return callApi<SummaryResult>(`/api/stats/summary${qs ? `?${qs}` : ""}`);
    },

    getTimeseries(q) {
      const sp = buildAnalyticsSearchParams(q);
      sp.set("interval", q.interval);
      return callApi<TimeseriesBucket[]>(`/api/stats/timeseries?${sp.toString()}`);
    },

    getPercentiles(metric, q) {
      const sp = buildAnalyticsSearchParams(q);
      sp.set("metric", metric);
      return callApi<PercentilesResult>(`/api/stats/percentiles?${sp.toString()}`);
    },

    getBreakdown(by, q) {
      const sp = buildAnalyticsSearchParams(q);
      sp.set("by", by);
      if (q.limit !== undefined) sp.set("limit", String(q.limit));
      return callApi<BreakdownEntry[]>(`/api/stats/breakdown?${sp.toString()}`);
    },

    getRequests(q: RequestsQuery) {
      const sp = buildAnalyticsSearchParams(q);
      if (q.sort) sp.set("sort", q.sort);
      if (q.order) sp.set("order", q.order);
      if (q.offset !== undefined) sp.set("offset", String(q.offset));
      if (q.limit !== undefined) sp.set("limit", String(q.limit));
      const qs = sp.toString();
      return callApi<QueryResult>(`/api/requests${qs ? `?${qs}` : ""}`);
    },

    getSentinelStatus: () => callApi<SentinelStatus>("/api/sentinel-status"),
    getConnectionInfo: () => callApi<ConnectionInfo>("/api/connection-info"),
    getCopilotUser: (refresh = false) =>
      callApi<CopilotUser>(`/api/copilot/user${refresh ? "?refresh=true" : ""}`),
    getCopilotModels: () => callApi<{ data: CopilotModel[] }>("/api/copilot/models"),
    refreshCopilotModels: () =>
      callApi<{ data: CopilotModel[] }>("/api/copilot/models/refresh", { method: "POST" }),

    listKeys: () => callApi<ApiKeyPublic[]>("/api/keys"),
    createKey: (name) =>
      callApi<ApiKeyCreated>("/api/keys", {
        method: "POST",
        body: JSON.stringify({ name }),
      }),
    revokeKey: async (id) => {
      await callApi<{ ok: boolean }>(`/api/keys/${encodeURIComponent(id)}/revoke`, {
        method: "POST",
      });
    },
    deleteKey: async (id) => {
      await callApi<{ success: boolean }>(`/api/keys/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },

    getGlobalIPPolicy: () => callApi<IPPolicy>("/api/ip-policy"),
    saveGlobalIPPolicy: (policy) =>
      callApi<IPPolicy>("/api/ip-policy", {
        method: "PUT",
        body: JSON.stringify(policy),
      }),
    getKeyIPPolicy: (keyId) =>
      callApi<IPPolicy>(`/api/keys/${encodeURIComponent(keyId)}/ip-policy`),
    saveKeyIPPolicy: (keyId, policy) =>
      callApi<IPPolicy>(`/api/keys/${encodeURIComponent(keyId)}/ip-policy`, {
        method: "PUT",
        body: JSON.stringify(policy),
      }),

    lookupIP: (ip) => callApi<IPLocation>(`/api/ip-lookup?ip=${encodeURIComponent(ip)}`),

    getSettings: () => callApi<SettingsData>("/api/settings"),
    updateSetting: (key, value) =>
      callApi<SettingsData>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ key, value }),
      }),
    deleteSetting: (key) =>
      callApi<SettingsData>(`/api/settings/${encodeURIComponent(key)}`, {
        method: "DELETE",
      }),

    getSocks5: () => callApi<Socks5Data>("/api/settings/socks5"),
    saveSocks5: (payload: Socks5UpdatePayload) =>
      callApi<Socks5Data>("/api/settings/socks5", {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    testSocks5: (payload: Socks5TestPayload) =>
      callApi<Socks5TestResult>("/api/settings/socks5/test", {
        method: "POST",
        body: JSON.stringify(payload),
      }),

    getEdgeStatus: () => callApi<EdgeStatusSnapshot>("/api/edge/status"),
    updateEdgeConfig: (patch) =>
      callApi<EdgeConfig>("/api/edge/config", {
        method: "PUT",
        body: JSON.stringify(patch),
      }),
    addEdgeOrigin: (input) =>
      callApi<EdgeOriginStatus>("/api/edge/origins", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    updateEdgeOrigin: (id, patch) =>
      callApi<EdgeOriginStatus>(`/api/edge/origins/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(patch),
      }),
    deleteEdgeOrigin: async (id) => {
      await callApi<{ deleted: boolean }>(`/api/edge/origins/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },
    probeEdgeOrigin: (id) =>
      callApi<EdgeOriginStatus>(`/api/edge/origins/${encodeURIComponent(id)}/probe`, {
        method: "POST",
      }),
    resetEdgeOrigin: (id) =>
      callApi<EdgeOriginStatus>(`/api/edge/origins/${encodeURIComponent(id)}/reset`, {
        method: "POST",
      }),
    reconnectEdgeLocal: () =>
      callApi<EdgeOriginStatus>("/api/edge/origins/local/reconnect", {
        method: "POST",
      }),
    getEdgeModels: () => callApi<{ models: EdgeAggregatedModel[] }>("/api/edge/models"),
    refreshEdgeModels: () =>
      callApi<{ models: EdgeAggregatedModel[] }>("/api/edge/models/refresh", {
        method: "POST",
      }),
    getEdgeGroups: () => callApi<{ groups: EdgeGroup[] }>("/api/edge/groups"),
    createEdgeGroup: (input) =>
      callApi<EdgeGroup>("/api/edge/groups", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    updateEdgeGroup: (id, patch) =>
      callApi<EdgeGroup>(`/api/edge/groups/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(patch),
      }),
    deleteEdgeGroup: async (id) => {
      await callApi<{ deleted: boolean }>(`/api/edge/groups/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },
    getEdgeSessions: () => callApi<{ sessions: EdgeSession[] }>("/api/edge/sessions"),
    clearEdgeSessions: () =>
      callApi<{ cleared: number }>("/api/edge/sessions", { method: "DELETE" }),

    subscribeLogs(onEvent, onStatus) {
      onStatus?.(true);
      for (const ev of opts.logEmitter.getRecent()) {
        onEvent(ev as LogEvent);
      }
      const listener = (ev: LogEvent) => onEvent(ev);
      opts.logEmitter.on("log", listener);
      return () => {
        opts.logEmitter.off("log", listener);
        onStatus?.(false);
      };
    },
  };
}
