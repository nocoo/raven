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
} from "./types.ts";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface HttpSourceOptions {
  baseUrl: string;
  internalKey: string;
  fetchFn?: FetchLike;
  wsFactory?: (url: string) => WebSocket;
}

export class ApiClientError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
  }
}

export function buildAnalyticsSearchParams(q: AnalyticsQuery): URLSearchParams {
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

function toWebSocketBase(httpBase: string): string {
  const u = new URL(httpBase);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  return u.toString().replace(/\/+$/, "");
}

async function parseErrorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string | { message?: string }; message?: string };
    if (typeof body.error === "string") return body.error;
    if (body.error && typeof body.error.message === "string") return body.error.message;
    if (typeof body.message === "string") return body.message;
  } catch {
    // Non-JSON response body
  }
  return `HTTP ${res.status}`;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function assertLoopbackBaseUrl(raw: string): { baseUrl: string; targetLabel: string } {
  const cleaned = raw.replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`Invalid TUI proxy baseUrl: "${raw}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`TUI proxy baseUrl must use http:// or https://`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`TUI attach mode requires a loopback baseUrl (got "${parsed.hostname}")`);
  }
  return { baseUrl: cleaned, targetLabel: parsed.host || cleaned };
}

export function createHttpTuiSource(opts: HttpSourceOptions): TuiDataSource {
  const { baseUrl, targetLabel } = assertLoopbackBaseUrl(opts.baseUrl);
  const fetchImpl = opts.fetchFn ?? fetch;
  const makeWs = opts.wsFactory ?? ((url: string) => new WebSocket(url));

  async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${opts.internalKey}`);
    if (init?.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const res = await fetchImpl(`${baseUrl}${path}`, {
      ...init,
      headers,
      redirect: "error",
    });
    if (!res.ok) {
      throw new ApiClientError(await parseErrorMessage(res), res.status);
    }
    return (await res.json()) as T;
  }

  return {
    mode: "attach",
    targetLabel,

    getLive: () => requestJson<LiveInfo>("/api/live"),

    getSummary(q) {
      const sp = buildAnalyticsSearchParams(q);
      const qs = sp.toString();
      return requestJson<SummaryResult>(`/api/stats/summary${qs ? `?${qs}` : ""}`);
    },

    getTimeseries(q) {
      const sp = buildAnalyticsSearchParams(q);
      sp.set("interval", q.interval);
      return requestJson<TimeseriesBucket[]>(`/api/stats/timeseries?${sp.toString()}`);
    },

    getPercentiles(metric, q) {
      const sp = buildAnalyticsSearchParams(q);
      sp.set("metric", metric);
      return requestJson<PercentilesResult>(`/api/stats/percentiles?${sp.toString()}`);
    },

    getBreakdown(by, q) {
      const sp = buildAnalyticsSearchParams(q);
      sp.set("by", by);
      if (q.limit !== undefined) sp.set("limit", String(q.limit));
      return requestJson<BreakdownEntry[]>(`/api/stats/breakdown?${sp.toString()}`);
    },

    getRequests(q: RequestsQuery) {
      const sp = buildAnalyticsSearchParams(q);
      if (q.sort) sp.set("sort", q.sort);
      if (q.order) sp.set("order", q.order);
      if (q.offset !== undefined) sp.set("offset", String(q.offset));
      if (q.limit !== undefined) sp.set("limit", String(q.limit));
      const qs = sp.toString();
      return requestJson<QueryResult>(`/api/requests${qs ? `?${qs}` : ""}`);
    },

    getSentinelStatus: () => requestJson<SentinelStatus>("/api/sentinel-status"),
    getConnectionInfo: () => requestJson<ConnectionInfo>("/api/connection-info"),
    getCopilotUser: (refresh = false) =>
      requestJson<CopilotUser>(`/api/copilot/user${refresh ? "?refresh=true" : ""}`),
    getCopilotModels: () => requestJson<{ data: CopilotModel[] }>("/api/copilot/models"),
    refreshCopilotModels: () =>
      requestJson<{ data: CopilotModel[] }>("/api/copilot/models/refresh", { method: "POST" }),

    listKeys: () => requestJson<ApiKeyPublic[]>("/api/keys"),
    createKey: (name) =>
      requestJson<ApiKeyCreated>("/api/keys", {
        method: "POST",
        body: JSON.stringify({ name }),
      }),
    revokeKey: async (id) => {
      await requestJson<{ ok: boolean }>(`/api/keys/${encodeURIComponent(id)}/revoke`, {
        method: "POST",
      });
    },
    deleteKey: async (id) => {
      await requestJson<{ success: boolean }>(`/api/keys/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },

    getGlobalIPPolicy: () => requestJson<IPPolicy>("/api/ip-policy"),
    saveGlobalIPPolicy: (policy) =>
      requestJson<IPPolicy>("/api/ip-policy", {
        method: "PUT",
        body: JSON.stringify(policy),
      }),
    getKeyIPPolicy: (keyId) =>
      requestJson<IPPolicy>(`/api/keys/${encodeURIComponent(keyId)}/ip-policy`),
    saveKeyIPPolicy: (keyId, policy) =>
      requestJson<IPPolicy>(`/api/keys/${encodeURIComponent(keyId)}/ip-policy`, {
        method: "PUT",
        body: JSON.stringify(policy),
      }),

    lookupIP: (ip) => requestJson<IPLocation>(`/api/ip-lookup?ip=${encodeURIComponent(ip)}`),

    getSettings: () => requestJson<SettingsData>("/api/settings"),
    updateSetting: (key, value) =>
      requestJson<SettingsData>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ key, value }),
      }),
    deleteSetting: (key) =>
      requestJson<SettingsData>(`/api/settings/${encodeURIComponent(key)}`, {
        method: "DELETE",
      }),

    getSocks5: () => requestJson<Socks5Data>("/api/settings/socks5"),
    saveSocks5: (payload: Socks5UpdatePayload) =>
      requestJson<Socks5Data>("/api/settings/socks5", {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    testSocks5: (payload: Socks5TestPayload) =>
      requestJson<Socks5TestResult>("/api/settings/socks5/test", {
        method: "POST",
        body: JSON.stringify(payload),
      }),

    getEdgeStatus: () => requestJson<EdgeStatusSnapshot>("/api/edge/status"),
    updateEdgeConfig: (patch) =>
      requestJson<EdgeConfig>("/api/edge/config", {
        method: "PUT",
        body: JSON.stringify(patch),
      }),
    addEdgeOrigin: (input) =>
      requestJson<EdgeOriginStatus>("/api/edge/origins", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    updateEdgeOrigin: (id, patch) =>
      requestJson<EdgeOriginStatus>(`/api/edge/origins/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(patch),
      }),
    deleteEdgeOrigin: async (id) => {
      await requestJson<{ deleted: boolean }>(`/api/edge/origins/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },
    probeEdgeOrigin: (id) =>
      requestJson<EdgeOriginStatus>(`/api/edge/origins/${encodeURIComponent(id)}/probe`, {
        method: "POST",
      }),
    resetEdgeOrigin: (id) =>
      requestJson<EdgeOriginStatus>(`/api/edge/origins/${encodeURIComponent(id)}/reset`, {
        method: "POST",
      }),
    reconnectEdgeLocal: () =>
      requestJson<EdgeOriginStatus>("/api/edge/origins/local/reconnect", {
        method: "POST",
      }),
    getEdgeModels: () => requestJson<{ models: EdgeAggregatedModel[] }>("/api/edge/models"),
    refreshEdgeModels: () =>
      requestJson<{ models: EdgeAggregatedModel[] }>("/api/edge/models/refresh", {
        method: "POST",
      }),
    getEdgeGroups: () => requestJson<{ groups: EdgeGroup[] }>("/api/edge/groups"),
    createEdgeGroup: (input) =>
      requestJson<EdgeGroup>("/api/edge/groups", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    updateEdgeGroup: (id, patch) =>
      requestJson<EdgeGroup>(`/api/edge/groups/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(patch),
      }),
    deleteEdgeGroup: async (id) => {
      await requestJson<{ deleted: boolean }>(`/api/edge/groups/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },
    getEdgeSessions: () => requestJson<{ sessions: EdgeSession[] }>("/api/edge/sessions"),
    clearEdgeSessions: () =>
      requestJson<{ cleared: number }>("/api/edge/sessions", { method: "DELETE" }),

    subscribeLogs(onEvent, onStatus) {
      let closed = false;
      let ws: WebSocket | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let backoffMs = 500;

      const connect = () => {
        if (closed) return;
        const wsBase = toWebSocketBase(baseUrl);
        const url = `${wsBase}/ws/logs?level=debug&token=${encodeURIComponent(opts.internalKey)}`;
        try {
          ws = makeWs(url);
        } catch {
          onStatus?.(false);
          scheduleReconnect();
          return;
        }

        ws.addEventListener("open", () => {
          backoffMs = 500;
          onStatus?.(true);
        });

        ws.addEventListener("message", (msg) => {
          try {
            const parsed = JSON.parse(String(msg.data)) as
              LogEvent | { type?: string; events?: LogEvent[] };
            if (
              parsed &&
              typeof parsed === "object" &&
              "type" in parsed &&
              parsed.type === "backfill" &&
              Array.isArray(parsed.events)
            ) {
              for (const ev of parsed.events) onEvent(ev);
              return;
            }
            if (parsed && typeof parsed === "object" && "msg" in parsed && "ts" in parsed) {
              onEvent(parsed as LogEvent);
            }
          } catch {
            // Ignore malformed frame
          }
        });

        ws.addEventListener("close", () => {
          onStatus?.(false);
          scheduleReconnect();
        });

        ws.addEventListener("error", () => {
          onStatus?.(false);
        });
      };

      const scheduleReconnect = () => {
        if (closed || timer !== null) return;
        const wait = backoffMs;
        backoffMs = Math.min(8_000, backoffMs * 2);
        timer = setTimeout(() => {
          timer = null;
          connect();
        }, wait);
      };

      connect();

      return () => {
        closed = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        try {
          ws?.close();
        } catch {
          // Ignore close errors
        }
      };
    },
  };
}
