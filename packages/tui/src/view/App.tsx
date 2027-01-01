/** @jsxImportSource @opentui/react */
import type { KeyEvent } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { copyToClipboard } from "../model/clipboard.ts";
import { SystemMonitor } from "../model/system-monitor.ts";
import type { AnalyticsQuery, LogLevel, TuiDataSource } from "../model/types.ts";
import { TUI_VERSION } from "../model/version.ts";
import { buildCodeSnippet, computeRangeWindow, type TimeRange } from "../viewmodel/format.ts";
import {
  createInitialState,
  filterCopilotModels,
  groupLogEvents,
  isCopilotLiveEnabled,
  isPrivateOrLoopbackIP,
  type ModalState,
  parseNonEmptyLines,
  reduceState,
  shouldAcceptTuiLogEvent,
  type TuiTab,
  validateOriginUrl,
  validateSemver,
} from "../viewmodel/store.ts";
import { THEME } from "../viewmodel/theme.ts";
import { FooterBar } from "./components/FooterBar.tsx";
import { TopBar } from "./components/TopBar.tsx";
import { AnalyticsView } from "./views/AnalyticsView.tsx";
import { ConnectView } from "./views/ConnectView.tsx";
import { CopilotView } from "./views/CopilotView.tsx";
import { EdgeView } from "./views/EdgeView.tsx";
import { LogsView } from "./views/LogsView.tsx";
import { ModalLayer } from "./views/Modals.tsx";
import { OverviewView } from "./views/OverviewView.tsx";
import { getVisibleSettingRows, type SettingRowItem, SettingsView } from "./views/SettingsView.tsx";

const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];
const RETENTION_OPTIONS = [7, 14, 30, 60, 90, 180, 365] as const;

export function App({
  source,
  onQuit,
}: {
  source: TuiDataSource;
  onQuit: () => void | Promise<void>;
}) {
  const { width, height } = useTerminalDimensions();
  const [state, dispatch] = useReducer(reduceState, undefined, createInitialState);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const monitorRef = useRef<SystemMonitor | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  const showToast = useCallback((msg: string) => {
    dispatch({ type: "SET_TOAST", msg });
    setTimeout(() => dispatch({ type: "SET_TOAST", msg: null }), 2200);
  }, []);

  const copyWithToast = useCallback(
    (text: string, label: string) => {
      const ok = copyToClipboard(text);
      showToast(ok ? `Copied ${label}` : `${label} ready`);
    },
    [showToast],
  );

  const loadTabData = useCallback(
    async (tabOverride?: TuiTab, rangeOverride?: TimeRange) => {
      const s = stateRef.current;
      const tab = tabOverride ?? s.activeTab;
      const range = rangeOverride ?? s.timeRange;
      const win = computeRangeWindow(range);
      const q: AnalyticsQuery = { from: win.from, to: win.to };

      try {
        if (tab === "overview") {
          const live = await source.getLive();
          const copilotEnabled = isCopilotLiveEnabled(live);
          const needSettings = !s.settings;
          const needSocks5 = copilotEnabled && !s.socks5;
          const [sentinel, summary, timeseries, latP, ttftP, models, keys, reqs, settings, socks5] =
            await Promise.all([
              copilotEnabled ? source.getSentinelStatus() : Promise.resolve(null),
              source.getSummary(q),
              source.getTimeseries({ ...q, interval: win.interval }),
              source.getPercentiles("latency_ms", q),
              source.getPercentiles("ttft_ms", q),
              source.getBreakdown("model", { ...q, limit: 8 }),
              source.getBreakdown("key_id", { ...q, limit: 8 }),
              source.getRequests({ ...q, sort: s.overviewSort, order: "desc", limit: 40 }),
              needSettings ? source.getSettings() : Promise.resolve(undefined),
              needSocks5 ? source.getSocks5() : Promise.resolve(undefined),
            ]);
          dispatch({
            type: "SET_OVERVIEW_SNAPSHOT",
            live,
            sentinel,
            summary,
            timeseries,
            latPercentiles: latP,
            ttftPercentiles: ttftP,
            topModels: models,
            topKeys: keys,
            requests: reqs.data,
            ...(settings ? { settings } : {}),
            ...(socks5 ? { socks5 } : {}),
          });
          if (copilotEnabled && !s.copilotUser) {
            source
              .getCopilotUser(false)
              .then((user) =>
                dispatch({
                  type: "SET_COPILOT_DATA",
                  user,
                  sentinel,
                  models: stateRef.current.copilotModels,
                }),
              )
              .catch(() => {
                /* optional initial fetch */
              });
          }
          if (copilotEnabled && s.copilotModels.length === 0) {
            source
              .getCopilotModels()
              .then((res) =>
                dispatch({
                  type: "SET_COPILOT_DATA",
                  user: stateRef.current.copilotUser,
                  sentinel: stateRef.current.sentinel,
                  models: res.data,
                }),
              )
              .catch(() => {
                /* optional initial fetch */
              });
          }
        } else if (tab === "analytics") {
          const latP = await source.getPercentiles("latency_ms", q);
          dispatch({
            type: "SET_OVERVIEW_DATA",
            summary: s.summary ?? (await source.getSummary(q)),
            timeseries: s.timeseries,
            latPercentiles: latP,
            ttftPercentiles: s.ttftPercentiles ?? latP,
            topModels: s.topModels,
            topKeys: s.topKeys,
            requests: s.overviewRequests,
          });
          if (s.analyticsSubTab === "models") {
            const models = await source.getBreakdown("model", { ...q, limit: 50 });
            const selModel = models.some((m) => m.key === s.selectedModelKey)
              ? s.selectedModelKey
              : (models[0]?.key ?? null);
            const drill = selModel
              ? await source.getTimeseries({ ...q, model: selModel, interval: win.interval })
              : [];
            dispatch({
              type: "SET_ANALYTICS_MODELS",
              models,
              selectedKey: selModel,
              drillTimeseries: drill,
            });
          } else if (s.analyticsSubTab === "keys") {
            const keys = await source.getBreakdown("key_id", { ...q, limit: 50 });
            const selKey = keys.some((k) => k.key === s.selectedKeyId)
              ? s.selectedKeyId
              : (keys[0]?.key ?? null);
            const [drill, ipBreak] = selKey
              ? await Promise.all([
                  source.getTimeseries({ ...q, key_id: selKey, interval: win.interval }),
                  source.getBreakdown("client_ip", { ...q, key_id: selKey, limit: 20 }),
                ])
              : [[], []];
            dispatch({
              type: "SET_ANALYTICS_KEYS",
              keys,
              selectedKeyId: selKey,
              drillTimeseries: drill,
              keyIpBreakdown: ipBreak,
            });
          } else {
            const pageSize = 20;
            const res = await source.getRequests({
              ...q,
              ...(s.analyticsModelFilter ? { model: s.analyticsModelFilter } : {}),
              ...(s.analyticsKeyFilter ? { key_id: s.analyticsKeyFilter } : {}),
              ...(s.analyticsStatusFilter ? { status: s.analyticsStatusFilter } : {}),
              sort: "timestamp",
              order: "desc",
              offset: s.analyticsPage * pageSize,
              limit: pageSize,
            });
            dispatch({
              type: "SET_ANALYTICS_REQUESTS",
              rows: res.data,
              total: res.total ?? res.data.length,
            });
          }
        } else if (tab === "copilot") {
          const live = s.live ?? (await source.getLive());
          if (!s.live) dispatch({ type: "SET_LIVE", live });
          if (!isCopilotLiveEnabled(live)) return;
          const [sentinel, modelsRes] = await Promise.all([
            source.getSentinelStatus(),
            source.getCopilotModels(),
          ]);
          let user = s.copilotUser;
          try {
            user = await source.getCopilotUser(false);
          } catch {
            // Preserve previous user if upstream usage lookup fails transiently
          }
          dispatch({
            type: "SET_COPILOT_DATA",
            user,
            sentinel,
            models: modelsRes.data,
          });
        } else if (tab === "connect") {
          const [keys, globalIp, connectionInfo] = await Promise.all([
            source.listKeys(),
            source.getGlobalIPPolicy(),
            source.getConnectionInfo(),
          ]);
          dispatch({ type: "SET_CONNECT_DATA", keys, globalIp, connectionInfo });
        } else if (tab === "settings") {
          const live = s.live ?? (await source.getLive());
          if (!s.live) dispatch({ type: "SET_LIVE", live });
          const copilotEnabled = isCopilotLiveEnabled(live);
          const [settings, socks5, globalIp] = await Promise.all([
            source.getSettings(),
            copilotEnabled ? source.getSocks5() : Promise.resolve(null),
            source.getGlobalIPPolicy(),
          ]);
          dispatch({ type: "SET_SETTINGS_DATA", settings, socks5, globalIp });
        } else if (tab === "logs") {
          const live = s.live ?? (await source.getLive());
          if (!s.live) dispatch({ type: "SET_LIVE", live });
          if (isCopilotLiveEnabled(live)) {
            const sentinel = await source.getSentinelStatus();
            dispatch({ type: "SET_SENTINEL", sentinel });
          }
        } else if (tab === "edge") {
          const [status, modelsRes, groupsRes, sessionsRes] = await Promise.all([
            source.getEdgeStatus(),
            source.getEdgeModels(),
            source.getEdgeGroups(),
            source.getEdgeSessions(),
          ]);
          dispatch({
            type: "SET_EDGE_DATA",
            status,
            models: modelsRes.models,
            groups: groupsRes.groups,
            sessions: sessionsRes.sessions,
          });
        }
        if (stateRef.current.errorBanner !== null) {
          dispatch({ type: "SET_ERROR", msg: null });
        }
      } catch (err) {
        dispatch({
          type: "SET_ERROR",
          msg: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [source],
  );

  // System host monitor + 1s clock tick
  useEffect(() => {
    const mon = new SystemMonitor();
    monitorRef.current = mon;
    dispatch({ type: "SET_HOST", host: mon.sample() });
    const id = setInterval(() => {
      setNowMs(Date.now());
      const cur = stateRef.current;
      if (cur.activeTab === "overview" && !cur.paused) {
        dispatch({ type: "SET_HOST", host: mon.sample() });
      }
    }, 1000);
    return () => clearInterval(id);
  }, []);

  // Subscribe to real-time logs
  useEffect(() => {
    return source.subscribeLogs(
      (event) => {
        if (!shouldAcceptTuiLogEvent(event, stateRef.current.logLevelFilter)) return;
        dispatch({ type: "PUSH_LOG_EVENT", event });
      },
      (connected) => dispatch({ type: "SET_LOGS_CONNECTED", connected }),
    );
  }, [source]);

  // Initial load + 2s refresh loop when active & unpaused
  useEffect(() => {
    void loadTabData();
    const id = setInterval(() => {
      const cur = stateRef.current;
      if (!cur.paused && !cur.modal) {
        void loadTabData();
      }
    }, 2000);
    return () => clearInterval(id);
  }, [loadTabData]);

  // Actions wired to backend data source
  const handleLookupIP = useCallback(
    async (ip: string) => {
      if (!ip || isPrivateOrLoopbackIP(ip)) return;
      try {
        const loc = await source.lookupIP(ip);
        dispatch({ type: "SET_IP_LOCATION", ip, location: loc });
        showToast(`Located ${ip}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "IP lookup failed");
      }
    },
    [source, showToast],
  );

  const handleOpenGlobalIP = useCallback(async () => {
    try {
      const policy = await source.getGlobalIPPolicy();
      dispatch({
        type: "OPEN_MODAL",
        modal: {
          type: "ip-policy",
          keyId: null,
          keyName: "Global",
          enabled: policy.enabled,
          rangesText: policy.ranges.join("\n"),
          trustedText: (policy.trusted_proxies ?? []).join("\n"),
          focusField: "ranges",
        },
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load global IP policy");
    }
  }, [source, showToast]);

  const handleOpenKeyIP = useCallback(
    async (keyId: string, keyName: string) => {
      try {
        const policy = await source.getKeyIPPolicy(keyId);
        dispatch({ type: "SET_KEY_IP_POLICY", keyId, policy });
        dispatch({
          type: "OPEN_MODAL",
          modal: {
            type: "ip-policy",
            keyId,
            keyName,
            enabled: policy.enabled,
            rangesText: policy.ranges.join("\n"),
            trustedText: "",
            focusField: "ranges",
          },
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to load key IP policy");
      }
    },
    [source, showToast],
  );

  const handleSaveIpPolicy = useCallback(
    async (modal: Extract<ModalState, { type: "ip-policy" }>) => {
      try {
        const ranges = parseNonEmptyLines(modal.rangesText);
        if (modal.keyId) {
          const saved = await source.saveKeyIPPolicy(modal.keyId, {
            enabled: modal.enabled,
            ranges,
          });
          dispatch({ type: "SET_KEY_IP_POLICY", keyId: modal.keyId, policy: saved });
        } else {
          const trusted = parseNonEmptyLines(modal.trustedText);
          await source.saveGlobalIPPolicy({
            enabled: modal.enabled,
            ranges,
            trusted_proxies: trusted,
          });
        }
        dispatch({ type: "CLOSE_MODAL" });
        showToast("IP access policy saved");
        await loadTabData();
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Invalid IP policy");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleCreateKey = useCallback(
    async (rawName: string) => {
      const name = rawName.trim();
      if (!name) {
        showToast("Key name is required");
        return;
      }
      try {
        const created = await source.createKey(name);
        dispatch({
          type: "OPEN_MODAL",
          modal: { type: "create-key", draftName: name, createdSecret: created.key },
        });
        showToast(`Created ${created.name}`);
        await loadTabData("connect");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Create key failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleRevokeKey = useCallback(
    async (keyId: string) => {
      try {
        await source.revokeKey(keyId);
        showToast("API key revoked");
        await loadTabData("connect");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Revoke failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleDeleteKey = useCallback(
    async (keyId: string) => {
      try {
        await source.deleteKey(keyId);
        dispatch({ type: "CLOSE_MODAL" });
        showToast("API key deleted");
        await loadTabData("connect");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Delete failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleTestSocks5 = useCallback(async () => {
    const s5 = stateRef.current.socks5;
    if (!s5?.host || !s5.port) {
      showToast("Set SOCKS5 host and port first");
      return;
    }
    dispatch({ type: "SET_SOCKS5_TEST", testing: true, result: null });
    try {
      const res = await source.testSocks5({
        host: s5.host,
        port: s5.port,
        ...(s5.username ? { username: s5.username } : {}),
        ...(s5.hasPassword ? { useStoredCredentials: true } : {}),
      });
      dispatch({ type: "SET_SOCKS5_TEST", testing: false, result: res });
      showToast(res.success ? `SOCKS5 OK (${res.latencyMs ?? 0}ms)` : "SOCKS5 test failed");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "SOCKS5 test failed";
      dispatch({ type: "SET_SOCKS5_TEST", testing: false, result: { success: false, error: msg } });
      showToast(msg);
    }
  }, [source, showToast]);

  const handleActivateSettingRow = useCallback(
    async (id: SettingRowItem["id"]) => {
      const s = stateRef.current;
      if (!getVisibleSettingRows(s.live).some((r) => r.id === id)) {
        showToast(
          s.live === null ? "Waiting for runtime mode discovery" : "Disabled in edge-only mode",
        );
        return;
      }
      const st = s.settings;
      const s5 = s.socks5;
      try {
        switch (id) {
          case "retention": {
            const cur = st?.history_retention_days ?? 90;
            const next =
              RETENTION_OPTIONS[
                (RETENTION_OPTIONS.indexOf(cur as (typeof RETENTION_OPTIONS)[number]) + 1) %
                  RETENTION_OPTIONS.length
              ] ?? 90;
            await source.updateSetting("history_retention_days", String(next));
            showToast(`Retention: ${next} days`);
            await loadTabData("settings");
            return;
          }
          case "vscode_version":
            dispatch({
              type: "OPEN_MODAL",
              modal: {
                type: "edit-value",
                target: "vscode_version",
                title: "EDIT VS CODE VERSION",
                value: st?.vscode_version.override ?? st?.vscode_version.effective ?? "",
                placeholder: "1.117.0",
              },
            });
            return;
          case "copilot_chat_version":
            dispatch({
              type: "OPEN_MODAL",
              modal: {
                type: "edit-value",
                target: "copilot_chat_version",
                title: "EDIT COPILOT CHAT VERSION",
                value:
                  st?.copilot_chat_version.override ?? st?.copilot_chat_version.effective ?? "",
                placeholder: "0.41.2",
              },
            });
            return;
          case "opt_sanitize":
            await source.updateSetting(
              "opt_sanitize_orphaned_tool_results",
              String(!(st?.optimizations.sanitize_orphaned_tool_results.enabled ?? false)),
            );
            await loadTabData("settings");
            return;
          case "opt_reorder":
            await source.updateSetting(
              "opt_reorder_tool_results",
              String(!(st?.optimizations.reorder_tool_results.enabled ?? false)),
            );
            await loadTabData("settings");
            return;
          case "tool_call_debug":
            await source.updateSetting(
              "tool_call_debug",
              String(!(st?.optimizations.tool_call_debug.enabled ?? false)),
            );
            await loadTabData("settings");
            return;
          case "global_ip":
            await handleOpenGlobalIP();
            return;
          case "cors_enabled":
            await source.updateSetting("cors_enabled", String(!(st?.cors.enabled ?? false)));
            await loadTabData("settings");
            return;
          case "cors_add_origin":
            dispatch({
              type: "OPEN_MODAL",
              modal: {
                type: "edit-value",
                target: "cors_add_origin",
                title: "ADD CORS ALLOWED ORIGIN",
                value: "",
                placeholder: "https://raven.dev.hexly.ai",
              },
            });
            return;
          case "cors_clear_origins": {
            const list = st?.cors.allowed_origins ?? [];
            if (list.length === 0) return;
            await source.updateSetting("cors_allowed_origins", JSON.stringify(list.slice(0, -1)));
            showToast("Removed last origin");
            await loadTabData("settings");
            return;
          }
          case "socks5_enabled":
            await source.saveSocks5({ enabled: !(s5?.enabled ?? false) });
            await loadTabData("settings");
            return;
          case "socks5_host":
            dispatch({
              type: "OPEN_MODAL",
              modal: {
                type: "edit-value",
                target: "socks5_host",
                title: "EDIT SOCKS5 HOST",
                value: s5?.host ?? "127.0.0.1",
                placeholder: "127.0.0.1",
              },
            });
            return;
          case "socks5_port":
            dispatch({
              type: "OPEN_MODAL",
              modal: {
                type: "edit-value",
                target: "socks5_port",
                title: "EDIT SOCKS5 PORT",
                value: s5?.port ? String(s5.port) : "1080",
                placeholder: "1080",
              },
            });
            return;
          case "socks5_user":
            dispatch({
              type: "OPEN_MODAL",
              modal: {
                type: "edit-value",
                target: "socks5_user",
                title: "EDIT SOCKS5 USERNAME",
                value: s5?.username ?? "",
                placeholder: "optional username",
              },
            });
            return;
          case "socks5_pass":
            dispatch({
              type: "OPEN_MODAL",
              modal: {
                type: "edit-value",
                target: "socks5_pass",
                title: "EDIT SOCKS5 PASSWORD (EMPTY CLEARS)",
                value: "",
                placeholder: "password",
              },
            });
            return;
          case "socks5_policy": {
            const policies: Array<"default" | "on" | "off"> = ["default", "on", "off"];
            const cur = s5?.copilotPolicy ?? "default";
            const next = policies[(policies.indexOf(cur) + 1) % policies.length] ?? "default";
            await source.saveSocks5({ copilotPolicy: next });
            showToast(`Copilot proxy policy: ${next}`);
            await loadTabData("settings");
            return;
          }
          case "socks5_test":
            await handleTestSocks5();
            return;
          case "tavily_enabled":
            await source.updateSetting(
              "st_web_search_enabled",
              String(!(st?.server_tools.web_search.enabled ?? false)),
            );
            await loadTabData("settings");
            return;
          case "tavily_key":
            dispatch({
              type: "OPEN_MODAL",
              modal: {
                type: "edit-value",
                target: "tavily_key",
                title: "SET TAVILY API KEY",
                value: "",
                placeholder: "tvly-...",
              },
            });
            return;
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Update failed");
      }
    },
    [source, showToast, loadTabData, handleOpenGlobalIP, handleTestSocks5],
  );

  const handleSubmitEditValue = useCallback(
    async (modal: Extract<ModalState, { type: "edit-value" }>) => {
      const s = stateRef.current;
      const val = modal.value.trim();
      try {
        switch (modal.target) {
          case "vscode_version":
          case "copilot_chat_version":
            if (!validateSemver(val)) {
              showToast("Expected semver e.g. 1.117.0");
              return;
            }
            await source.updateSetting(modal.target, val);
            break;
          case "cors_add_origin": {
            const origin = validateOriginUrl(val);
            if (!origin) {
              showToast("Must be http:// or https:// URL");
              return;
            }
            const next = [...new Set([...(s.settings?.cors.allowed_origins ?? []), origin])];
            await source.updateSetting("cors_allowed_origins", JSON.stringify(next));
            break;
          }
          case "socks5_host":
            if (!val) {
              showToast("Host required");
              return;
            }
            await source.saveSocks5({ host: val });
            break;
          case "socks5_port": {
            const port = Number.parseInt(val, 10);
            if (!Number.isInteger(port) || port < 1 || port > 65535) {
              showToast("Port must be 1..65535");
              return;
            }
            await source.saveSocks5({ port });
            break;
          }
          case "socks5_user":
            await source.saveSocks5({ username: val || null });
            break;
          case "socks5_pass":
            await source.saveSocks5({ password: val || null });
            break;
          case "tavily_key":
            if (!val) {
              showToast("API key required");
              return;
            }
            await source.updateSetting("st_web_search_api_key", val);
            break;
        }
        dispatch({ type: "CLOSE_MODAL" });
        showToast("Saved");
        await loadTabData("settings");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Save failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleCycleEdgeStrategy = useCallback(async () => {
    const cur = stateRef.current.edgeStatus?.config.strategy ?? "auto";
    const order: Array<"auto" | "order" | "balanced"> = ["auto", "order", "balanced"];
    const next = order[(order.indexOf(cur) + 1) % order.length] ?? "auto";
    try {
      await source.updateEdgeConfig({ strategy: next });
      showToast(`Edge strategy: ${next}`);
      await loadTabData("edge");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Strategy update failed");
    }
  }, [source, showToast, loadTabData]);

  const handleMoveEdgeOrigin = useCallback(
    async (originId: string, dir: -1 | 1) => {
      const origins = stateRef.current.edgeStatus?.origins;
      if (!origins) return;
      const list = origins.map((o) => o.id);
      const idx = list.indexOf(originId);
      const swap = idx + dir;
      if (idx < 0 || swap < 0 || swap >= list.length) return;
      const target = list[swap];
      const moving = list[idx];
      if (!target || !moving) return;
      list[swap] = moving;
      list[idx] = target;
      try {
        await source.updateEdgeConfig({ origin_order: list });
        showToast(`Reordered ${originId}`);
        await loadTabData("edge");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Reorder failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleToggleEdgeOrigin = useCallback(
    async (id: string, enabled: boolean) => {
      try {
        await source.updateEdgeOrigin(id, { enabled });
        showToast(`Origin ${id} ${enabled ? "enabled" : "disabled"}`);
        await loadTabData("edge");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Toggle failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleProbeEdgeOrigin = useCallback(
    async (id: string) => {
      try {
        const res = await source.probeEdgeOrigin(id);
        showToast(`Probe ${id}: ${res.state} (${res.model_count} models)`);
        await loadTabData("edge");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Probe failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleResetEdgeOrigin = useCallback(
    async (id: string) => {
      try {
        const res = await source.resetEdgeOrigin(id);
        showToast(`Reset ${id}: ${res.state}`);
        await loadTabData("edge");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Reset failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleReconnectEdgeLocal = useCallback(async () => {
    try {
      const res = await source.reconnectEdgeLocal();
      showToast(`Local reconnect: ${res.state}`);
      await loadTabData("edge");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Local reconnect failed");
    }
  }, [source, showToast, loadTabData]);

  const handleRefreshEdgeModels = useCallback(async () => {
    try {
      const res = await source.refreshEdgeModels();
      showToast(`Refreshed ${res.models.length} Edge models`);
      await loadTabData("edge");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Refresh failed");
    }
  }, [source, showToast, loadTabData]);

  const handleClearEdgeSessions = useCallback(async () => {
    try {
      const res = await source.clearEdgeSessions();
      showToast(`Cleared ${res.cleared} sticky sessions`);
      await loadTabData("edge");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Clear failed");
    }
  }, [source, showToast, loadTabData]);

  const handleOpenAddEdgeOrigin = useCallback(() => {
    dispatch({
      type: "OPEN_MODAL",
      modal: {
        type: "edge-origin-form",
        mode: "add",
        id: "",
        name: "",
        url: "https://",
        apiKey: "",
        focusField: "id",
      },
    });
  }, []);

  const handleOpenEditEdgeOrigin = useCallback((id: string) => {
    const cur = stateRef.current.edgeStatus?.origins.find((o) => o.id === id);
    if (!cur || cur.id === "local") return;
    dispatch({
      type: "OPEN_MODAL",
      modal: {
        type: "edge-origin-form",
        mode: "edit",
        id: cur.id,
        name: cur.name,
        url: cur.url ?? "",
        apiKey: "",
        focusField: "name",
      },
    });
  }, []);

  const handleSubmitEdgeOrigin = useCallback(
    async (modal: Extract<ModalState, { type: "edge-origin-form" }>) => {
      try {
        if (modal.mode === "add") {
          await source.addEdgeOrigin({
            id: modal.id.trim(),
            name: modal.name.trim() || modal.id.trim(),
            url: modal.url.trim(),
            api_key: modal.apiKey.trim(),
          });
          showToast(`Added origin ${modal.id.trim()}`);
        } else {
          await source.updateEdgeOrigin(modal.id, {
            name: modal.name.trim(),
            url: modal.url.trim(),
            ...(modal.apiKey.trim() ? { api_key: modal.apiKey.trim() } : {}),
          });
          showToast(`Updated origin ${modal.id}`);
        }
        dispatch({ type: "CLOSE_MODAL" });
        await loadTabData("edge");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Origin save failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleDeleteEdgeOrigin = useCallback(
    async (originId: string) => {
      try {
        await source.deleteEdgeOrigin(originId);
        dispatch({ type: "CLOSE_MODAL" });
        showToast(`Deleted origin ${originId}`);
        await loadTabData("edge");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Delete failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleOpenAddEdgeGroup = useCallback(() => {
    dispatch({
      type: "OPEN_MODAL",
      modal: {
        type: "edge-group-form",
        mode: "add",
        id: "",
        name: "",
        modelsText: "",
        focusField: "id",
      },
    });
  }, []);

  const handleOpenEditEdgeGroup = useCallback((id: string) => {
    const cur = stateRef.current.edgeGroups.find((g) => g.id === id);
    if (!cur) return;
    dispatch({
      type: "OPEN_MODAL",
      modal: {
        type: "edge-group-form",
        mode: "edit",
        id: cur.id,
        name: cur.name,
        modelsText: cur.models.join(", "),
        focusField: "name",
      },
    });
  }, []);

  const handleSubmitEdgeGroup = useCallback(
    async (modal: Extract<ModalState, { type: "edge-group-form" }>) => {
      const models = parseNonEmptyLines(modal.modelsText);
      try {
        if (modal.mode === "add") {
          await source.createEdgeGroup({
            id: modal.id.trim(),
            name: modal.name.trim() || modal.id.trim(),
            models,
          });
          showToast(`Created group/${modal.id.trim()}`);
        } else {
          await source.updateEdgeGroup(modal.id, {
            name: modal.name.trim(),
            models,
          });
          showToast(`Updated group/${modal.id}`);
        }
        dispatch({ type: "CLOSE_MODAL" });
        await loadTabData("edge");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Group save failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleToggleEdgeGroup = useCallback(
    async (id: string, enabled: boolean) => {
      try {
        await source.updateEdgeGroup(id, { enabled });
        showToast(`Group ${id} ${enabled ? "enabled" : "disabled"}`);
        await loadTabData("edge");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Toggle failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleDeleteEdgeGroup = useCallback(
    async (groupId: string) => {
      try {
        await source.deleteEdgeGroup(groupId);
        dispatch({ type: "CLOSE_MODAL" });
        showToast(`Deleted group/${groupId}`);
        await loadTabData("edge");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Delete failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleResetVersionSetting = useCallback(
    async (key: "vscode_version" | "copilot_chat_version") => {
      if (!isCopilotLiveEnabled(stateRef.current.live)) {
        showToast(
          stateRef.current.live === null
            ? "Waiting for runtime mode discovery"
            : "Disabled in edge-only mode",
        );
        return;
      }
      try {
        await source.deleteSetting(key);
        await loadTabData("settings");
        showToast(`Reset ${key}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Reset failed");
      }
    },
    [source, showToast, loadTabData],
  );

  const handleOpenEdgeConfig = useCallback(() => {
    const cfg = stateRef.current.edgeStatus?.config;
    if (!cfg) return;
    dispatch({
      type: "OPEN_MODAL",
      modal: {
        type: "edge-config-form",
        strategy: cfg.strategy,
        compression: cfg.compression,
        sessionTtlSec: String(cfg.session_ttl_sec),
        cooldownSec: String(cfg.cooldown_sec),
        rateLimitCooldownSec: String(cfg.rate_limit_cooldown_sec),
        connectTimeoutMs: String(cfg.connect_timeout_ms),
        requestDeadlineMs: String(cfg.request_deadline_ms),
        streamIdleTimeoutMs: String(cfg.stream_idle_timeout_ms),
        focusField: "sessionTtlSec",
      },
    });
  }, []);

  const handleSubmitEdgeConfig = useCallback(
    async (modal: Extract<ModalState, { type: "edge-config-form" }>) => {
      const parseStrictInt = (raw: string): number | null => {
        const trimmed = raw.trim();
        if (!/^\d+$/.test(trimmed)) return null;
        return Number.parseInt(trimmed, 10);
      };
      const ttl = parseStrictInt(modal.sessionTtlSec);
      const cooldown = parseStrictInt(modal.cooldownSec);
      const rateLimitCooldown = parseStrictInt(modal.rateLimitCooldownSec);
      const connectTimeout = parseStrictInt(modal.connectTimeoutMs);
      const requestDeadline = parseStrictInt(modal.requestDeadlineMs);
      const streamIdle = parseStrictInt(modal.streamIdleTimeoutMs);
      if (
        ttl === null ||
        cooldown === null ||
        rateLimitCooldown === null ||
        connectTimeout === null ||
        requestDeadline === null ||
        streamIdle === null
      ) {
        showToast("All Edge numeric fields must be valid integers");
        return;
      }
      try {
        await source.updateEdgeConfig({
          strategy: modal.strategy,
          compression: modal.compression,
          session_ttl_sec: ttl,
          cooldown_sec: cooldown,
          rate_limit_cooldown_sec: rateLimitCooldown,
          connect_timeout_ms: connectTimeout,
          request_deadline_ms: requestDeadline,
          stream_idle_timeout_ms: streamIdle,
        });
        dispatch({ type: "CLOSE_MODAL" });
        showToast("Edge config saved");
        await loadTabData("edge");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Config save failed");
      }
    },
    [source, showToast, loadTabData],
  );

  // Global keyboard handler
  useKeyboard((key: KeyEvent) => {
    const s = stateRef.current;

    if (key.ctrl && key.name === "c") {
      void onQuit();
      return;
    }

    // Active modal shortcuts (when input is focused inside modal, only Esc/Tab/special work)
    if (s.modal) {
      if (key.name === "escape") {
        dispatch({ type: "CLOSE_MODAL" });
        return;
      }
      if (s.modal.type === "ip-policy") {
        if (key.name === "tab" && !s.modal.keyId) {
          dispatch({
            type: "OPEN_MODAL",
            modal: {
              ...s.modal,
              focusField: s.modal.focusField === "ranges" ? "trusted" : "ranges",
            },
          });
        } else if (key.ctrl && key.name === "t") {
          dispatch({ type: "OPEN_MODAL", modal: { ...s.modal, enabled: !s.modal.enabled } });
        }
        return;
      }
      if (
        s.modal.type === "confirm-delete-key" &&
        (key.name === "return" || key.name === "enter")
      ) {
        void handleDeleteKey(s.modal.keyId);
        return;
      }
      if (
        s.modal.type === "confirm-delete-edge-origin" &&
        (key.name === "return" || key.name === "enter")
      ) {
        void handleDeleteEdgeOrigin(s.modal.originId);
        return;
      }
      if (
        s.modal.type === "confirm-delete-edge-group" &&
        (key.name === "return" || key.name === "enter")
      ) {
        void handleDeleteEdgeGroup(s.modal.groupId);
        return;
      }
      if (s.modal.type === "edge-origin-form" && key.name === "tab") {
        const order: Array<"id" | "name" | "url" | "apiKey"> =
          s.modal.mode === "add" ? ["id", "name", "url", "apiKey"] : ["name", "url", "apiKey"];
        const idx = order.indexOf(s.modal.focusField);
        dispatch({
          type: "OPEN_MODAL",
          modal: { ...s.modal, focusField: order[(idx + 1) % order.length] ?? "name" },
        });
        return;
      }
      if (s.modal.type === "edge-group-form" && key.name === "tab") {
        const order: Array<"id" | "name" | "modelsText"> =
          s.modal.mode === "add" ? ["id", "name", "modelsText"] : ["name", "modelsText"];
        const idx = order.indexOf(s.modal.focusField);
        dispatch({
          type: "OPEN_MODAL",
          modal: { ...s.modal, focusField: order[(idx + 1) % order.length] ?? "name" },
        });
        return;
      }
      if (s.modal.type === "edge-config-form") {
        if (key.name === "tab") {
          const order = [
            "sessionTtlSec",
            "cooldownSec",
            "rateLimitCooldownSec",
            "connectTimeoutMs",
            "requestDeadlineMs",
            "streamIdleTimeoutMs",
          ] as const;
          const idx = order.indexOf(s.modal.focusField);
          const nextField = order[(idx + 1) % order.length] ?? "sessionTtlSec";
          dispatch({
            type: "OPEN_MODAL",
            modal: {
              ...s.modal,
              focusField: nextField,
            },
          });
        } else if (key.ctrl && key.name === "s") {
          const strategies: Array<"auto" | "order" | "balanced"> = ["auto", "order", "balanced"];
          const next =
            strategies[(strategies.indexOf(s.modal.strategy) + 1) % strategies.length] ?? "auto";
          dispatch({ type: "OPEN_MODAL", modal: { ...s.modal, strategy: next } });
        } else if (key.ctrl && key.name === "z") {
          const comps: Array<"auto" | "cas-zstd" | "zstd" | "off"> = [
            "auto",
            "cas-zstd",
            "zstd",
            "off",
          ];
          const next = comps[(comps.indexOf(s.modal.compression) + 1) % comps.length] ?? "auto";
          dispatch({ type: "OPEN_MODAL", modal: { ...s.modal, compression: next } });
        }
        return;
      }
      if (s.modal.type === "create-key" && s.modal.createdSecret) {
        if (key.name === "c") copyWithToast(s.modal.createdSecret, "API key");
        return;
      }
      if (s.modal.type === "request-inspect") {
        const inspectId = s.modal.requestId;
        const req =
          s.overviewRequests.find((r) => r.id === inspectId) ??
          s.analyticsRequests.find((r) => r.id === inspectId);
        if (key.name === "l" && req?.client_ip) {
          void handleLookupIP(req.client_ip);
        } else if (key.name === "w" && req) {
          dispatch({ type: "SET_LOG_FILTERS", requestId: req.id });
          dispatch({ type: "SET_TAB", tab: "logs" });
          dispatch({ type: "CLOSE_MODAL" });
        }
      }
      return;
    }

    // Filter prompt active -> Esc/Enter closes prompt; input component captures text
    if (s.filterPromptOpen) {
      if (key.name === "escape" || key.name === "return" || key.name === "enter") {
        dispatch({ type: "SET_FILTER_PROMPT", open: false });
      }
      return;
    }

    if (key.name === "q" && !key.shift && !key.ctrl) {
      void onQuit();
      return;
    }
    if (key.sequence === "?" || (key.shift && key.name === "/")) {
      dispatch({ type: "OPEN_MODAL", modal: { type: "help" } });
      return;
    }

    const tabMap: Record<string, TuiTab> = {
      "1": "overview",
      "2": "analytics",
      "3": "copilot",
      "4": "connect",
      "5": "settings",
      "6": "logs",
      "7": "edge",
    };
    const nextTab = tabMap[key.name];
    if (nextTab) {
      dispatch({ type: "SET_TAB", tab: nextTab });
      if (nextTab === "overview" && monitorRef.current) {
        dispatch({ type: "SET_HOST", host: monitorRef.current.sample() });
      }
      void loadTabData(nextTab);
      return;
    }

    if (key.name === "tab") {
      dispatch({ type: "CYCLE_RANGE" });
      const ranges: readonly TimeRange[] = ["1h", "6h", "24h", "7d", "30d"];
      const nextRange = ranges[(ranges.indexOf(s.timeRange) + 1) % ranges.length] ?? "24h";
      void loadTabData(s.activeTab, nextRange);
      return;
    }
    if (key.name === "space") {
      if (s.activeTab === "edge" && s.edgeStatus?.enabled) {
        if (s.edgeSubTab === "origins") {
          const cur = s.edgeStatus.origins.find((o) => o.id === s.selectedEdgeOriginId);
          if (cur) void handleToggleEdgeOrigin(cur.id, !cur.enabled);
        } else if (s.edgeSubTab === "groups") {
          const cur = s.edgeGroups.find((g) => g.id === s.selectedEdgeGroupId);
          if (cur) void handleToggleEdgeGroup(cur.id, !cur.enabled);
        }
        return;
      }
      dispatch({ type: "TOGGLE_PAUSE" });
      return;
    }
    if (key.name === "/") {
      dispatch({ type: "SET_FILTER_PROMPT", open: true });
      return;
    }

    if (s.activeTab === "overview") {
      if (key.name === "down" || key.name === "j")
        dispatch({ type: "MOVE_OVERVIEW_REQ", delta: 1 });
      else if (key.name === "up" || key.name === "k")
        dispatch({ type: "MOVE_OVERVIEW_REQ", delta: -1 });
      else if ((key.name === "return" || key.name === "enter") && s.selectedOverviewReqId) {
        dispatch({
          type: "OPEN_MODAL",
          modal: { type: "request-inspect", requestId: s.selectedOverviewReqId },
        });
      } else if (key.name === "s") {
        dispatch({ type: "CYCLE_OVERVIEW_SORT" });
        void loadTabData("overview");
      } else if (key.name === "e") {
        dispatch({ type: "TOGGLE_OVERVIEW_ERRORS" });
      } else if (key.name === "t") {
        dispatch({ type: "TOGGLE_LEFT_CHART" });
      } else if (key.name === "r") {
        void loadTabData("overview");
      } else if (key.name === "escape" && s.overviewFilter) {
        dispatch({ type: "SET_OVERVIEW_FILTER", value: "" });
      }
      return;
    }

    if (s.activeTab === "analytics") {
      if (key.name === "m") {
        dispatch({ type: "SET_ANALYTICS_SUB", sub: "models" });
        void loadTabData("analytics");
      } else if (key.name === "k") {
        dispatch({ type: "SET_ANALYTICS_SUB", sub: "keys" });
        void loadTabData("analytics");
      } else if (key.name === "a") {
        dispatch({ type: "SET_ANALYTICS_SUB", sub: "requests" });
        void loadTabData("analytics");
      } else if (key.name === "down" || key.name === "up") {
        const delta = key.name === "down" ? 1 : -1;
        if (s.analyticsSubTab === "models" && s.allModelsBreakdown.length > 0) {
          const idx = s.allModelsBreakdown.findIndex((m) => m.key === s.selectedModelKey);
          const next =
            s.allModelsBreakdown[
              Math.max(0, Math.min(s.allModelsBreakdown.length - 1, idx + delta))
            ];
          if (next) {
            dispatch({
              type: "SET_ANALYTICS_MODELS",
              models: s.allModelsBreakdown,
              selectedKey: next.key,
              drillTimeseries: s.drillTimeseries,
            });
            void loadTabData("analytics");
          }
        } else if (s.analyticsSubTab === "keys" && s.allKeysBreakdown.length > 0) {
          const idx = s.allKeysBreakdown.findIndex((k) => k.key === s.selectedKeyId);
          const next =
            s.allKeysBreakdown[Math.max(0, Math.min(s.allKeysBreakdown.length - 1, idx + delta))];
          if (next) {
            dispatch({
              type: "SET_ANALYTICS_KEYS",
              keys: s.allKeysBreakdown,
              selectedKeyId: next.key,
              drillTimeseries: s.drillTimeseries,
              keyIpBreakdown: s.keyIpBreakdown,
            });
            void loadTabData("analytics");
          }
        } else if (s.analyticsSubTab === "requests" && s.analyticsRequests.length > 0) {
          const idx = s.analyticsRequests.findIndex((r) => r.id === s.selectedAnalyticsReqId);
          const next =
            s.analyticsRequests[Math.max(0, Math.min(s.analyticsRequests.length - 1, idx + delta))];
          if (next) dispatch({ type: "SELECT_ANALYTICS_REQ", id: next.id });
        }
      } else if (
        (key.name === "return" || key.name === "enter") &&
        s.selectedAnalyticsReqId &&
        s.analyticsSubTab === "requests"
      ) {
        dispatch({
          type: "OPEN_MODAL",
          modal: { type: "request-inspect", requestId: s.selectedAnalyticsReqId },
        });
      } else if (key.name === "i" && s.analyticsSubTab === "keys" && s.selectedKeyId) {
        const entry = s.allKeysBreakdown.find((k) => k.key === s.selectedKeyId);
        void handleOpenKeyIP(s.selectedKeyId, entry?.account_name ?? s.selectedKeyId);
      } else if (key.name === "l" && s.analyticsSubTab === "keys") {
        const firstPub = s.keyIpBreakdown.find((e) => !isPrivateOrLoopbackIP(e.key));
        if (firstPub?.key) void handleLookupIP(firstPub.key);
      }
      return;
    }

    if (s.activeTab === "copilot") {
      if (!isCopilotLiveEnabled(s.live)) return;
      const visible = filterCopilotModels(s.copilotModels, s.copilotVendorFilter, s.copilotSearch);
      if (key.name === "r") {
        source
          .getCopilotUser(true)
          .then((user) => {
            dispatch({
              type: "SET_COPILOT_DATA",
              user,
              sentinel: s.sentinel,
              models: s.copilotModels,
            });
            showToast("Copilot account refreshed");
          })
          .catch((err) => showToast(err instanceof Error ? err.message : "Refresh failed"));
      } else if (key.name === "f") {
        source
          .refreshCopilotModels()
          .then((res) => {
            dispatch({
              type: "SET_COPILOT_DATA",
              user: s.copilotUser,
              sentinel: s.sentinel,
              models: res.data,
            });
            showToast(`Refreshed ${res.data.length} models`);
          })
          .catch((err) => showToast(err instanceof Error ? err.message : "Refresh failed"));
      } else if (key.name === "v") {
        const vendors = ["all", ...new Set(s.copilotModels.map((m) => m.vendor ?? "Unknown"))];
        const next =
          vendors[(vendors.indexOf(s.copilotVendorFilter) + 1) % vendors.length] ?? "all";
        dispatch({ type: "SET_COPILOT_FILTER", vendor: next });
      } else if (key.name === "down" || key.name === "up") {
        if (visible.length === 0) return;
        const idx = visible.findIndex((m) => m.id === s.selectedCopilotModelId);
        const delta = key.name === "down" ? 1 : -1;
        const next = visible[Math.max(0, Math.min(visible.length - 1, idx + delta))];
        if (next) dispatch({ type: "SELECT_COPILOT_MODEL", id: next.id });
      } else if (key.name === "c" && s.selectedCopilotModelId) {
        copyWithToast(s.selectedCopilotModelId, s.selectedCopilotModelId);
      }
      return;
    }

    if (s.activeTab === "connect") {
      if (key.name === "k") {
        dispatch({ type: "SET_CONNECT_SUB", sub: "keys" });
      } else if (key.name === "p") {
        dispatch({ type: "SET_CONNECT_SUB", sub: "snippets" });
      } else if (key.name === "n") {
        dispatch({
          type: "OPEN_MODAL",
          modal: { type: "create-key", draftName: "", createdSecret: null },
        });
      } else if (key.name === "g") {
        void handleOpenGlobalIP();
      } else if (key.name === "down" || key.name === "up") {
        if (s.keys.length === 0) return;
        const idx = s.keys.findIndex((k) => k.id === s.selectedConnectKeyId);
        const delta = key.name === "down" ? 1 : -1;
        const next = s.keys[Math.max(0, Math.min(s.keys.length - 1, idx + delta))];
        if (next) dispatch({ type: "SELECT_CONNECT_KEY", id: next.id });
      } else if (key.name === "i" && s.selectedConnectKeyId) {
        const k = s.keys.find((x) => x.id === s.selectedConnectKeyId);
        if (k) void handleOpenKeyIP(k.id, k.name);
      } else if (key.name === "a" && s.selectedConnectKeyId) {
        dispatch({
          type: "SET_ANALYTICS_KEYS",
          keys: s.allKeysBreakdown,
          selectedKeyId: s.selectedConnectKeyId,
          drillTimeseries: [],
          keyIpBreakdown: [],
        });
        dispatch({ type: "SET_ANALYTICS_SUB", sub: "keys" });
        dispatch({ type: "SET_TAB", tab: "analytics" });
        void loadTabData("analytics");
      } else if (key.name === "x" && s.selectedConnectKeyId) {
        const k = s.keys.find((x) => x.id === s.selectedConnectKeyId);
        if (k && !k.revoked_at) void handleRevokeKey(k.id);
      } else if (key.name === "d" && s.selectedConnectKeyId) {
        const k = s.keys.find((x) => x.id === s.selectedConnectKeyId);
        if (k?.revoked_at) {
          dispatch({
            type: "OPEN_MODAL",
            modal: { type: "confirm-delete-key", keyId: k.id, keyName: k.name },
          });
        }
      } else if (key.name === "c" && s.connectSubTab === "snippets") {
        const base = s.connectionInfo?.base_url ?? "http://localhost:7024";
        copyWithToast(buildCodeSnippet(s.snippetLang, base, s.snippetModel), s.snippetLang);
      }
      return;
    }

    if (s.activeTab === "settings") {
      const copilotEnabled = isCopilotLiveEnabled(s.live);
      const visibleRows = getVisibleSettingRows(s.live);
      if (key.name === "down" || key.name === "j") {
        dispatch({ type: "MOVE_SETTING_ROW", delta: 1, maxRows: visibleRows.length });
      } else if (key.name === "up" || key.name === "k") {
        dispatch({ type: "MOVE_SETTING_ROW", delta: -1, maxRows: visibleRows.length });
      } else if (key.name === "return" || key.name === "enter") {
        const row = visibleRows[s.selectedSettingRow];
        if (row) void handleActivateSettingRow(row.id);
      } else if (key.name === "t") {
        if (copilotEnabled) void handleTestSocks5();
      } else if (key.name === "g") {
        void handleOpenGlobalIP();
      } else if (key.shift && key.name === "r") {
        if (!copilotEnabled) return;
        const row = visibleRows[s.selectedSettingRow];
        if (row?.id === "vscode_version" || row?.id === "copilot_chat_version") {
          void handleResetVersionSetting(row.id);
        }
      }
      return;
    }

    if (s.activeTab === "logs") {
      const groups = groupLogEvents(s.logs, s.logLevelFilter, s.logSearch, s.logRequestIdFilter);
      if (key.name === "l") {
        const next =
          LOG_LEVELS[(LOG_LEVELS.indexOf(s.logLevelFilter) + 1) % LOG_LEVELS.length] ?? "info";
        dispatch({ type: "SET_LOG_FILTERS", level: next });
      } else if (key.name === "c") {
        dispatch({ type: "CLEAR_LOGS" });
      } else if (key.name === "down" || key.name === "up") {
        if (groups.length === 0) return;
        const idx = groups.findIndex((g) => g.key === s.selectedLogGroupKey);
        const delta = key.name === "down" ? 1 : -1;
        const next = groups[Math.max(0, Math.min(groups.length - 1, idx + delta))];
        if (next) dispatch({ type: "SELECT_LOG_GROUP", groupKey: next.key });
      } else if ((key.name === "return" || key.name === "enter") && s.selectedLogGroupKey) {
        dispatch({
          type: "OPEN_MODAL",
          modal: { type: "log-json", groupKey: s.selectedLogGroupKey },
        });
      } else if (key.name === "escape" && s.logRequestIdFilter) {
        dispatch({ type: "SET_LOG_FILTERS", requestId: null });
      }
      return;
    }

    if (s.activeTab === "edge") {
      if (key.name === "o") {
        dispatch({ type: "SET_EDGE_SUB", sub: "origins" });
      } else if (key.name === "m") {
        dispatch({ type: "SET_EDGE_SUB", sub: "models" });
      } else if (key.name === "g") {
        dispatch({ type: "SET_EDGE_SUB", sub: "groups" });
      } else if (key.name === "v") {
        dispatch({ type: "SET_EDGE_SUB", sub: "sessions" });
      } else if (!s.edgeStatus?.enabled) {
        return;
      } else if (key.name === "s") {
        void handleCycleEdgeStrategy();
      } else if (key.name === "c") {
        handleOpenEdgeConfig();
      } else if (key.shift && key.name === "l") {
        void handleReconnectEdgeLocal();
      } else if (key.shift && key.name === "r") {
        void handleRefreshEdgeModels();
      } else if (key.name === "x" && s.edgeSubTab === "sessions") {
        void handleClearEdgeSessions();
      } else if (s.edgeSubTab === "origins") {
        const origins = s.edgeStatus.origins;
        const idx = origins.findIndex((o) => o.id === s.selectedEdgeOriginId);
        const cur = origins[idx] ?? origins[0] ?? null;
        if (key.shift && key.name === "k" && cur) {
          void handleMoveEdgeOrigin(cur.id, -1);
        } else if (key.shift && key.name === "j" && cur) {
          void handleMoveEdgeOrigin(cur.id, 1);
        } else if (key.name === "down" || key.name === "j") {
          const next = origins[Math.min(origins.length - 1, idx + 1)];
          if (next) dispatch({ type: "SELECT_EDGE_ORIGIN", id: next.id });
        } else if (key.name === "up" || key.name === "k") {
          const prev = origins[Math.max(0, idx - 1)];
          if (prev) dispatch({ type: "SELECT_EDGE_ORIGIN", id: prev.id });
        } else if (key.name === "a") {
          handleOpenAddEdgeOrigin();
        } else if (key.name === "e" && cur && cur.id !== "local") {
          handleOpenEditEdgeOrigin(cur.id);
        } else if (key.name === "d" && cur && cur.id !== "local") {
          dispatch({
            type: "OPEN_MODAL",
            modal: { type: "confirm-delete-edge-origin", originId: cur.id, originName: cur.name },
          });
        } else if (key.name === "t" && cur) {
          void handleProbeEdgeOrigin(cur.id);
        } else if (key.name === "r" && cur) {
          void handleResetEdgeOrigin(cur.id);
        }
      } else if (s.edgeSubTab === "groups") {
        const groups = s.edgeGroups;
        const idx = groups.findIndex((g) => g.id === s.selectedEdgeGroupId);
        const cur = groups[idx] ?? groups[0] ?? null;
        if (key.name === "down" || key.name === "j") {
          const next = groups[Math.min(groups.length - 1, idx + 1)];
          if (next) dispatch({ type: "SELECT_EDGE_GROUP", id: next.id });
        } else if (key.name === "up" || key.name === "k") {
          const prev = groups[Math.max(0, idx - 1)];
          if (prev) dispatch({ type: "SELECT_EDGE_GROUP", id: prev.id });
        } else if (key.name === "a") {
          handleOpenAddEdgeGroup();
        } else if (key.name === "e" && cur) {
          handleOpenEditEdgeGroup(cur.id);
        } else if (key.name === "d" && cur) {
          dispatch({
            type: "OPEN_MODAL",
            modal: { type: "confirm-delete-edge-group", groupId: cur.id, groupName: cur.name },
          });
        }
      }
    }
  });

  const activeFilterValue =
    state.activeTab === "overview"
      ? state.overviewFilter
      : state.activeTab === "copilot"
        ? state.copilotSearch
        : state.activeTab === "logs"
          ? state.logSearch
          : state.analyticsSearch;

  const setActiveFilterValue = (v: string) => {
    if (state.activeTab === "overview") dispatch({ type: "SET_OVERVIEW_FILTER", value: v });
    else if (state.activeTab === "copilot") dispatch({ type: "SET_COPILOT_FILTER", search: v });
    else if (state.activeTab === "logs") dispatch({ type: "SET_LOG_FILTERS", search: v });
    else dispatch({ type: "SET_ANALYTICS_FILTER", search: v, page: 0 });
  };

  return (
    <box
      width="100%"
      height="100%"
      backgroundColor={THEME.bg}
      paddingX={2}
      paddingY={1}
      flexDirection="column"
      gap={1}
    >
      <TopBar
        activeTab={state.activeTab}
        timeRange={state.timeRange}
        uptimeSec={state.live?.uptime ?? 0}
        version={state.live?.version || TUI_VERSION}
        nowMs={nowMs}
        width={width}
        onSelectTab={(tab) => {
          dispatch({ type: "SET_TAB", tab });
          if (tab === "overview" && monitorRef.current) {
            dispatch({ type: "SET_HOST", host: monitorRef.current.sample() });
          }
          void loadTabData(tab);
        }}
        onSelectRange={(range) => {
          dispatch({ type: "SET_RANGE", range });
          void loadTabData(state.activeTab, range);
        }}
      />

      {state.errorBanner && (
        <box backgroundColor="#241016" paddingX={1}>
          <text fg={THEME.err}>API Error: {state.errorBanner}</text>
        </box>
      )}

      <box flexDirection="column" flexGrow={1} minHeight={0}>
        {state.activeTab === "overview" && (
          <OverviewView
            state={state}
            width={width}
            height={height}
            onToggleLeftChart={() => dispatch({ type: "TOGGLE_LEFT_CHART" })}
            onSelectTrafficMetric={(metric) => dispatch({ type: "SET_TRAFFIC_METRIC", metric })}
            onSelectRequest={(id) => dispatch({ type: "SELECT_OVERVIEW_REQ", id })}
            onInspectRequest={(id) =>
              dispatch({ type: "OPEN_MODAL", modal: { type: "request-inspect", requestId: id } })
            }
            onJumpModel={(model) => {
              dispatch({
                type: "SET_ANALYTICS_MODELS",
                models: state.allModelsBreakdown,
                selectedKey: model,
                drillTimeseries: [],
              });
              dispatch({ type: "SET_ANALYTICS_SUB", sub: "models" });
              dispatch({ type: "SET_TAB", tab: "analytics" });
              void loadTabData("analytics");
            }}
            onJumpKey={(keyId) => {
              dispatch({
                type: "SET_ANALYTICS_KEYS",
                keys: state.allKeysBreakdown,
                selectedKeyId: keyId,
                drillTimeseries: [],
                keyIpBreakdown: [],
              });
              dispatch({ type: "SET_ANALYTICS_SUB", sub: "keys" });
              dispatch({ type: "SET_TAB", tab: "analytics" });
              void loadTabData("analytics");
            }}
            onCycleSort={() => {
              dispatch({ type: "CYCLE_OVERVIEW_SORT" });
              void loadTabData("overview");
            }}
            onToggleErrors={() => dispatch({ type: "TOGGLE_OVERVIEW_ERRORS" })}
            onTogglePause={() => dispatch({ type: "TOGGLE_PAUSE" })}
          />
        )}

        {state.activeTab === "analytics" && (
          <AnalyticsView
            state={state}
            width={width}
            height={height}
            onSelectSubTab={(sub) => {
              dispatch({ type: "SET_ANALYTICS_SUB", sub });
              void loadTabData("analytics");
            }}
            onSelectModel={(model) => {
              dispatch({
                type: "SET_ANALYTICS_MODELS",
                models: state.allModelsBreakdown,
                selectedKey: model,
                drillTimeseries: state.drillTimeseries,
              });
              void loadTabData("analytics");
            }}
            onSelectKey={(keyId) => {
              dispatch({
                type: "SET_ANALYTICS_KEYS",
                keys: state.allKeysBreakdown,
                selectedKeyId: keyId,
                drillTimeseries: state.drillTimeseries,
                keyIpBreakdown: state.keyIpBreakdown,
              });
              void loadTabData("analytics");
            }}
            onSelectRequest={(id) => dispatch({ type: "SELECT_ANALYTICS_REQ", id })}
            onInspectRequest={(id) =>
              dispatch({ type: "OPEN_MODAL", modal: { type: "request-inspect", requestId: id } })
            }
            onLookupIP={(ip) => void handleLookupIP(ip)}
            onEditKeyIP={(keyId, name) => void handleOpenKeyIP(keyId, name)}
            onChangePage={(delta) => {
              dispatch({
                type: "SET_ANALYTICS_FILTER",
                page: Math.max(0, state.analyticsPage + delta),
              });
              void loadTabData("analytics");
            }}
            onFilterRequestsByModel={(model) => {
              dispatch({ type: "SET_ANALYTICS_FILTER", model, page: 0 });
              dispatch({ type: "SET_ANALYTICS_SUB", sub: "requests" });
              void loadTabData("analytics");
            }}
          />
        )}

        {state.activeTab === "copilot" && (
          <CopilotView
            state={state}
            width={width}
            onRefreshAccount={() => {
              if (!isCopilotLiveEnabled(stateRef.current.live)) return;
              void source
                .getCopilotUser(true)
                .then((user) => {
                  dispatch({
                    type: "SET_COPILOT_DATA",
                    user,
                    sentinel: state.sentinel,
                    models: state.copilotModels,
                  });
                  showToast("Copilot account refreshed");
                })
                .catch((err) => showToast(err instanceof Error ? err.message : "Refresh failed"));
            }}
            onRefreshCatalog={() => {
              if (!isCopilotLiveEnabled(stateRef.current.live)) return;
              void source
                .refreshCopilotModels()
                .then((res) => {
                  dispatch({
                    type: "SET_COPILOT_DATA",
                    user: state.copilotUser,
                    sentinel: state.sentinel,
                    models: res.data,
                  });
                  showToast(`Refreshed ${res.data.length} models`);
                })
                .catch((err) => showToast(err instanceof Error ? err.message : "Refresh failed"));
            }}
            onSelectVendor={(vendor) => dispatch({ type: "SET_COPILOT_FILTER", vendor })}
            onSelectModel={(id) => dispatch({ type: "SELECT_COPILOT_MODEL", id })}
            onCopyModel={(id) => copyWithToast(id, id)}
          />
        )}

        {state.activeTab === "connect" && (
          <ConnectView
            state={state}
            width={width}
            onSelectSubTab={(sub) => dispatch({ type: "SET_CONNECT_SUB", sub })}
            onSelectKey={(id) => dispatch({ type: "SELECT_CONNECT_KEY", id })}
            onOpenCreateKey={() =>
              dispatch({
                type: "OPEN_MODAL",
                modal: { type: "create-key", draftName: "", createdSecret: null },
              })
            }
            onOpenGlobalIP={() => void handleOpenGlobalIP()}
            onOpenKeyIP={(keyId, name) => void handleOpenKeyIP(keyId, name)}
            onJumpKeyActivity={(keyId) => {
              dispatch({
                type: "SET_ANALYTICS_KEYS",
                keys: state.allKeysBreakdown,
                selectedKeyId: keyId,
                drillTimeseries: [],
                keyIpBreakdown: [],
              });
              dispatch({ type: "SET_ANALYTICS_SUB", sub: "keys" });
              dispatch({ type: "SET_TAB", tab: "analytics" });
              void loadTabData("analytics");
            }}
            onRevokeKey={(id) => void handleRevokeKey(id)}
            onDeleteKey={(keyId, keyName) =>
              dispatch({
                type: "OPEN_MODAL",
                modal: { type: "confirm-delete-key", keyId, keyName },
              })
            }
            onSelectSnippetLang={(lang) => dispatch({ type: "SET_SNIPPET_OPTS", lang })}
            onSelectGuide={(guide) => dispatch({ type: "SET_SNIPPET_OPTS", guide })}
            onCopy={(text, label) => copyWithToast(text, label)}
          />
        )}

        {state.activeTab === "settings" && (
          <SettingsView
            state={state}
            onActivateRow={(id) => void handleActivateSettingRow(id)}
            onResetVersion={(key) => void handleResetVersionSetting(key)}
          />
        )}

        {state.activeTab === "logs" && (
          <LogsView
            state={state}
            width={width}
            height={height}
            onSelectLevel={(level) => dispatch({ type: "SET_LOG_FILTERS", level })}
            onClearRequestFilter={() => dispatch({ type: "SET_LOG_FILTERS", requestId: null })}
            onTogglePause={() => dispatch({ type: "TOGGLE_PAUSE" })}
            onClearLogs={() => dispatch({ type: "CLEAR_LOGS" })}
            onInspectGroup={(groupKey) => {
              dispatch({ type: "SELECT_LOG_GROUP", groupKey });
              dispatch({ type: "OPEN_MODAL", modal: { type: "log-json", groupKey } });
            }}
          />
        )}

        {state.activeTab === "edge" && (
          <EdgeView
            state={state}
            width={width}
            onSelectSubTab={(sub) => dispatch({ type: "SET_EDGE_SUB", sub })}
            onSelectOrigin={(id) => dispatch({ type: "SELECT_EDGE_ORIGIN", id })}
            onSelectGroup={(id) => dispatch({ type: "SELECT_EDGE_GROUP", id })}
            onCycleStrategy={() => void handleCycleEdgeStrategy()}
            onMoveOrigin={(id, dir) => void handleMoveEdgeOrigin(id, dir)}
            onToggleOrigin={(id, enabled) => void handleToggleEdgeOrigin(id, enabled)}
            onProbeOrigin={(id) => void handleProbeEdgeOrigin(id)}
            onResetOrigin={(id) => void handleResetEdgeOrigin(id)}
            onReconnectLocal={() => void handleReconnectEdgeLocal()}
            onOpenAddOrigin={handleOpenAddEdgeOrigin}
            onOpenEditOrigin={handleOpenEditEdgeOrigin}
            onDeleteOrigin={(originId, originName) =>
              dispatch({
                type: "OPEN_MODAL",
                modal: { type: "confirm-delete-edge-origin", originId, originName },
              })
            }
            onOpenConfig={handleOpenEdgeConfig}
            onRefreshModels={() => void handleRefreshEdgeModels()}
            onOpenAddGroup={handleOpenAddEdgeGroup}
            onOpenEditGroup={handleOpenEditEdgeGroup}
            onToggleGroup={(id, enabled) => void handleToggleEdgeGroup(id, enabled)}
            onDeleteGroup={(groupId, groupName) =>
              dispatch({
                type: "OPEN_MODAL",
                modal: { type: "confirm-delete-edge-group", groupId, groupName },
              })
            }
            onClearSessions={() => void handleClearEdgeSessions()}
          />
        )}
      </box>

      {state.filterPromptOpen && (
        <box
          flexDirection="row"
          gap={1}
          border
          borderStyle="single"
          borderColor={THEME.accent}
          paddingX={1}
        >
          <text fg={THEME.accent}>/</text>
          <box flexGrow={1}>
            <input
              focused
              value={activeFilterValue}
              placeholder="Type filter text (Enter / Esc to close)..."
              onInput={setActiveFilterValue}
              onSubmit={() => dispatch({ type: "SET_FILTER_PROMPT", open: false })}
            />
          </box>
        </box>
      )}

      {state.toast && (
        <box
          position="absolute"
          bottom={2}
          right={3}
          zIndex={70}
          backgroundColor={THEME.pillBg}
          paddingX={1}
        >
          <text fg={THEME.pillFg} bg={THEME.pillBg}>
            <strong>{state.toast}</strong>
          </text>
        </box>
      )}

      <FooterBar
        activeTab={state.activeTab}
        timeRange={state.timeRange}
        inFlightCount={Object.keys(state.inFlight).length}
        sentinel={state.sentinel}
        paused={state.paused}
        errorsOnly={state.overviewErrorsOnly}
        targetLabel={source.targetLabel}
        mode={source.mode}
      />

      <ModalLayer
        state={state}
        onClose={() => dispatch({ type: "CLOSE_MODAL" })}
        onLookupIP={(ip) => void handleLookupIP(ip)}
        onJumpRequestLogs={(requestId) => {
          dispatch({ type: "SET_LOG_FILTERS", requestId });
          dispatch({ type: "SET_TAB", tab: "logs" });
          dispatch({ type: "CLOSE_MODAL" });
        }}
        onUpdateModal={(modal) => dispatch({ type: "OPEN_MODAL", modal })}
        onSubmitCreateKey={(name) => void handleCreateKey(name)}
        onSaveIpPolicy={(modal) => void handleSaveIpPolicy(modal)}
        onConfirmDeleteKey={(keyId) => void handleDeleteKey(keyId)}
        onSubmitEditValue={(modal) => void handleSubmitEditValue(modal)}
        onSubmitEdgeOrigin={(modal) => void handleSubmitEdgeOrigin(modal)}
        onSubmitEdgeGroup={(modal) => void handleSubmitEdgeGroup(modal)}
        onSubmitEdgeConfig={(modal) => void handleSubmitEdgeConfig(modal)}
        onConfirmDeleteEdgeOrigin={(originId) => void handleDeleteEdgeOrigin(originId)}
        onConfirmDeleteEdgeGroup={(groupId) => void handleDeleteEdgeGroup(groupId)}
        onCopy={(text, label) => copyWithToast(text, label)}
      />
    </box>
  );
}
