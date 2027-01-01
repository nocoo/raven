/** @jsxImportSource @opentui/react */
import type { LiveInfo } from "../../model/types.ts";
import { isCopilotLiveEnabled, type TuiState } from "../../viewmodel/store.ts";
import { THEME } from "../../viewmodel/theme.ts";
import { ChipButton, SectionHeader } from "../components/Primitives.tsx";

export interface SettingRowItem {
  id:
    | "retention"
    | "vscode_version"
    | "copilot_chat_version"
    | "opt_sanitize"
    | "opt_reorder"
    | "tool_call_debug"
    | "global_ip"
    | "cors_enabled"
    | "cors_add_origin"
    | "cors_clear_origins"
    | "socks5_enabled"
    | "socks5_host"
    | "socks5_port"
    | "socks5_user"
    | "socks5_pass"
    | "socks5_policy"
    | "socks5_test"
    | "tavily_enabled"
    | "tavily_key";
  section: string;
  label: string;
}

export const SETTING_ROWS: readonly SettingRowItem[] = [
  { id: "retention", section: "00 / GENERAL & VERSIONS", label: "History Retention (Cycle days)" },
  { id: "vscode_version", section: "00 / GENERAL & VERSIONS", label: "VS Code Version Override" },
  {
    id: "copilot_chat_version",
    section: "00 / GENERAL & VERSIONS",
    label: "Copilot Chat Version Override",
  },
  {
    id: "opt_sanitize",
    section: "01 / OPTIMIZATIONS & DEBUG",
    label: "Sanitize Orphaned Tool Results",
  },
  { id: "opt_reorder", section: "01 / OPTIMIZATIONS & DEBUG", label: "Reorder Tool Results" },
  { id: "tool_call_debug", section: "01 / OPTIMIZATIONS & DEBUG", label: "Tool Call Debug Logs" },
  { id: "global_ip", section: "02 / ACCESS CONTROL & CORS", label: "Global IP Access Policy" },
  { id: "cors_enabled", section: "02 / ACCESS CONTROL & CORS", label: "CORS Origin Restriction" },
  {
    id: "cors_add_origin",
    section: "02 / ACCESS CONTROL & CORS",
    label: "Add CORS Allowed Origin",
  },
  {
    id: "cors_clear_origins",
    section: "02 / ACCESS CONTROL & CORS",
    label: "Remove Last Allowed Origin",
  },
  { id: "socks5_enabled", section: "03 / SOCKS5 OUTBOUND PROXY", label: "SOCKS5 Bridge Enabled" },
  { id: "socks5_host", section: "03 / SOCKS5 OUTBOUND PROXY", label: "SOCKS5 Host" },
  { id: "socks5_port", section: "03 / SOCKS5 OUTBOUND PROXY", label: "SOCKS5 Port" },
  { id: "socks5_user", section: "03 / SOCKS5 OUTBOUND PROXY", label: "SOCKS5 Username" },
  { id: "socks5_pass", section: "03 / SOCKS5 OUTBOUND PROXY", label: "SOCKS5 Password" },
  { id: "socks5_policy", section: "03 / SOCKS5 OUTBOUND PROXY", label: "Copilot Proxy Policy" },
  { id: "socks5_test", section: "03 / SOCKS5 OUTBOUND PROXY", label: "Test SOCKS5 Connection" },
  {
    id: "tavily_enabled",
    section: "04 / SERVER TOOLS (TAVILY)",
    label: "Web Search Enabled",
  },
  { id: "tavily_key", section: "04 / SERVER TOOLS (TAVILY)", label: "Update Tavily API Key" },
];

const EDGE_ONLY_SETTING_IDS = new Set<SettingRowItem["id"]>([
  "retention",
  "global_ip",
  "cors_enabled",
  "cors_add_origin",
  "cors_clear_origins",
]);

export function getVisibleSettingRows(live: LiveInfo | null): readonly SettingRowItem[] {
  if (!isCopilotLiveEnabled(live)) {
    return SETTING_ROWS.filter((row) => EDGE_ONLY_SETTING_IDS.has(row.id));
  }
  return SETTING_ROWS;
}

export function SettingsView({
  state,
  onActivateRow,
  onResetVersion,
}: {
  state: TuiState;
  onActivateRow: (id: SettingRowItem["id"]) => void;
  onResetVersion: (key: "vscode_version" | "copilot_chat_version") => void;
}) {
  const st = state.settings;
  const s5 = state.socks5;
  const gp = state.globalIpPolicy;
  const copilotEnabled = isCopilotLiveEnabled(state.live);
  const rows = getVisibleSettingRows(state.live);

  const valueFor = (id: SettingRowItem["id"]): { text: string; fg: string } => {
    switch (id) {
      case "retention":
        return { text: `${st?.history_retention_days ?? "—"} days`, fg: THEME.fg };
      case "vscode_version":
        return {
          text: `${st?.vscode_version.effective ?? "—"} [${(st?.vscode_version.source ?? "fallback").toUpperCase()}]`,
          fg: st?.vscode_version.override ? THEME.accent : THEME.fg,
        };
      case "copilot_chat_version":
        return {
          text: `${st?.copilot_chat_version.effective ?? "—"} [${(st?.copilot_chat_version.source ?? "fallback").toUpperCase()}]`,
          fg: st?.copilot_chat_version.override ? THEME.accent : THEME.fg,
        };
      case "opt_sanitize":
        return st?.optimizations.sanitize_orphaned_tool_results.enabled
          ? { text: "ON", fg: THEME.accent }
          : { text: "OFF", fg: THEME.fgMuted };
      case "opt_reorder":
        return st?.optimizations.reorder_tool_results.enabled
          ? { text: "ON", fg: THEME.accent }
          : { text: "OFF", fg: THEME.fgMuted };
      case "tool_call_debug":
        return st?.optimizations.tool_call_debug.enabled
          ? { text: "ON", fg: THEME.accent }
          : { text: "OFF", fg: THEME.fgMuted };
      case "global_ip":
        return {
          text: gp?.enabled
            ? `Whitelist (${gp.ranges.length} rules, ${gp.trusted_proxies?.length ?? 0} proxies)`
            : `Unrestricted (${gp?.trusted_proxies?.length ?? 0} proxies)`,
          fg: gp?.enabled ? THEME.accent : THEME.fgDim,
        };
      case "cors_enabled":
        return st?.cors.enabled
          ? { text: "ON", fg: THEME.accent }
          : { text: "OFF", fg: THEME.fgMuted };
      case "cors_add_origin":
        return {
          text: st?.cors.allowed_origins.length
            ? `${st.cors.allowed_origins.length}: ${st.cors.allowed_origins.join(", ")}`
            : "Empty (allows all)",
          fg: THEME.fgDim,
        };
      case "cors_clear_origins":
        return {
          text: st?.cors.allowed_origins.length ? "[Remove last]" : "None",
          fg: st?.cors.allowed_origins.length ? THEME.err : THEME.fgMuted,
        };
      case "socks5_enabled":
        return s5?.enabled
          ? {
              text: `ON · Bridge ${s5.bridgeStatus.toUpperCase()}${s5.bridgePort ? ` :${s5.bridgePort}` : ""}`,
              fg: THEME.ok,
            }
          : { text: "OFF · Bridge STOPPED", fg: THEME.fgMuted };
      case "socks5_host":
        return { text: s5?.host ?? "(not set)", fg: THEME.fg };
      case "socks5_port":
        return { text: s5?.port ? String(s5.port) : "(not set)", fg: THEME.fg };
      case "socks5_user":
        return { text: s5?.username ?? "(none)", fg: THEME.fgDim };
      case "socks5_pass":
        return { text: s5?.hasPassword ? "•••••••• (stored)" : "(none)", fg: THEME.fgDim };
      case "socks5_policy":
        return { text: s5?.copilotPolicy ?? "default", fg: THEME.accent };
      case "socks5_test":
        if (state.socks5Testing) return { text: "Testing…", fg: THEME.warn };
        if (state.socks5TestResult) {
          return state.socks5TestResult.success
            ? {
                text: `Connected${state.socks5TestResult.ip ? ` via ${state.socks5TestResult.ip}` : ""} (${state.socks5TestResult.latencyMs ?? 0}ms)`,
                fg: THEME.ok,
              }
            : { text: `Error: ${state.socks5TestResult.error ?? "failed"}`, fg: THEME.err };
        }
        return { text: "[Run egress test]", fg: THEME.fgDim };
      case "tavily_enabled":
        return st?.server_tools.web_search.enabled
          ? { text: "ON", fg: THEME.accent }
          : { text: "OFF", fg: THEME.fgMuted };
      case "tavily_key":
        return st?.server_tools.web_search.has_api_key
          ? { text: "CONFIGURED (click / Enter to update)", fg: THEME.ok }
          : { text: "NOT CONFIGURED", fg: THEME.warn };
    }
  };

  let lastSection = "";

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0} gap={1}>
      <box flexShrink={0} flexDirection="row" justifyContent="space-between" alignItems="center">
        <text fg={THEME.fgDim} wrapMode="none">
          {!copilotEnabled
            ? state.live === null
              ? "Detecting runtime mode… Copilot and SOCKS5 controls stay locked until /api/live resolves."
              : "Edge-only mode: Copilot, SOCKS5, and server tools are disabled. Use ↑↓ and Enter."
            : "Use ↑↓ to select row, Enter to edit/toggle, R to reset version override, t to test SOCKS5."}
        </text>
        {copilotEnabled && <BoxQuickReset st={st} onResetVersion={onResetVersion} />}
      </box>
      <scrollbox flexGrow={1} scrollY>
        {rows.map((row, idx) => {
          const showHeader = row.section !== lastSection;
          lastSection = row.section;
          const [secIdx = "", secTitle = ""] = row.section.split(" / ");
          const selected = state.selectedSettingRow === idx;
          const bg = selected ? THEME.surfaceSel : THEME.bg;
          const val = valueFor(row.id);

          return (
            <box key={row.id} flexShrink={0} flexDirection="column">
              {showHeader && (
                <box flexShrink={0} marginTop={idx === 0 ? 0 : 1}>
                  <SectionHeader index={secIdx} title={secTitle} />
                </box>
              )}
              <box
                flexShrink={0}
                flexDirection="row"
                justifyContent="space-between"
                backgroundColor={bg}
                paddingX={1}
                onMouseDown={() => onActivateRow(row.id)}
              >
                <text fg={selected ? THEME.fg : THEME.fgDim} bg={bg} wrapMode="none">
                  {selected ? "▸ " : "  "}
                  {row.label}
                </text>
                <text fg={val.fg} bg={bg} wrapMode="none">
                  {val.text}
                </text>
              </box>
            </box>
          );
        })}
      </scrollbox>
    </box>
  );
}

function BoxQuickReset({
  st,
  onResetVersion,
}: {
  st: TuiState["settings"];
  onResetVersion: (key: "vscode_version" | "copilot_chat_version") => void;
}) {
  return (
    <box flexDirection="row" gap={1}>
      {st?.vscode_version.override && (
        <ChipButton
          label="Reset VSCode"
          tone="warn"
          onClick={() => onResetVersion("vscode_version")}
        />
      )}
      {st?.copilot_chat_version.override && (
        <ChipButton
          label="Reset ChatVer"
          tone="warn"
          onClick={() => onResetVersion("copilot_chat_version")}
        />
      )}
    </box>
  );
}
