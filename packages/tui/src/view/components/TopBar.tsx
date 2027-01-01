/** @jsxImportSource @opentui/react */
import { formatDateYmd, formatTimeHms, formatUptime } from "../../viewmodel/format.ts";
import type { TimeRange } from "../../viewmodel/format.ts";
import { formatVersionBadge } from "../../model/version.ts";
import type { TuiTab } from "../../viewmodel/store.ts";
import { THEME } from "../../viewmodel/theme.ts";
import { SolidPill } from "./Primitives.tsx";

const TABS: ReadonlyArray<[TuiTab, string, string]> = [
  ["overview", "1", "Overview"],
  ["analytics", "2", "Analytics"],
  ["copilot", "3", "Copilot"],
  ["connect", "4", "Connect"],
  ["settings", "5", "Settings"],
  ["logs", "6", "Logs"],
  ["edge", "7", "Edge"],
];

const RANGES: readonly TimeRange[] = ["1h", "6h", "24h", "7d", "30d"];

export function TopBar({
  activeTab,
  timeRange,
  uptimeSec,
  version,
  nowMs,
  width,
  onSelectTab,
  onSelectRange,
}: {
  activeTab: TuiTab;
  timeRange: TimeRange;
  uptimeSec: number;
  version: string;
  nowMs: number;
  width: number;
  onSelectTab: (tab: TuiTab) => void;
  onSelectRange: (range: TimeRange) => void;
}) {
  const showRanges = width >= 146;
  const showClock = width >= 100;
  const compactClock = width < 158;
  const versionBadge = formatVersionBadge(version);

  return (
    <box
      flexShrink={0}
      flexDirection="row"
      justifyContent="space-between"
      alignItems="center"
      width="100%"
    >
      {/* 3-compartment framed hairline logo box — only framed box on main canvas */}
      <box flexShrink={0} flexDirection="row" alignItems="center" gap={1}>
        <box
          flexShrink={0}
          flexDirection="row"
          border
          borderStyle="single"
          borderColor={THEME.hairline}
          height={3}
        >
          <box
            flexShrink={0}
            border={["right"]}
            borderStyle="single"
            borderColor={THEME.hairline}
            paddingX={1}
            justifyContent="center"
          >
            <text fg={THEME.pillBg} wrapMode="none">
              ▄█▄
            </text>
          </box>
          <box
            flexShrink={0}
            border={["right"]}
            borderStyle="single"
            borderColor={THEME.hairline}
            justifyContent="center"
          >
            <SolidPill label="RAVEN" />
          </box>
          <box flexShrink={0} paddingX={1} justifyContent="center">
            <text fg={THEME.accent} wrapMode="none">
              <strong>{versionBadge}</strong>
            </text>
          </box>
        </box>

        <box flexShrink={0} flexDirection="row" gap={0} alignItems="center">
          {TABS.map(([id, key, label]) => {
            const active = activeTab === id;
            return (
              <box
                key={id}
                flexShrink={0}
                backgroundColor={active ? THEME.pillBg : THEME.bg}
                paddingX={1}
                onMouseDown={() => onSelectTab(id)}
              >
                <text
                  fg={active ? THEME.pillFg : THEME.fgDim}
                  bg={active ? THEME.pillBg : THEME.bg}
                  wrapMode="none"
                >
                  <span fg={active ? THEME.pillFg : THEME.fgMuted}>{key} </span>
                  {active ? <strong>{label}</strong> : label}
                </text>
              </box>
            );
          })}
        </box>

        {showRanges && (
          <box
            flexShrink={0}
            flexDirection="row"
            border={["left"]}
            borderStyle="single"
            borderColor={THEME.hairline}
            paddingLeft={1}
            gap={0}
          >
            {RANGES.map((r) => {
              const active = timeRange === r;
              return (
                <box
                  key={r}
                  flexShrink={0}
                  backgroundColor={active ? THEME.surfaceSel : THEME.bg}
                  paddingX={1}
                  onMouseDown={() => onSelectRange(r)}
                >
                  <text fg={active ? THEME.accent : THEME.fgMuted} wrapMode="none">
                    {active ? <strong>{r.toUpperCase()}</strong> : r.toUpperCase()}
                  </text>
                </box>
              );
            })}
          </box>
        )}
      </box>

      {showClock && (
        <text flexShrink={0} wrapMode="none">
          {!compactClock && <span fg={THEME.fgDim}>{formatDateYmd(nowMs, true)} </span>}
          <span fg={THEME.fg}>
            <strong>{formatTimeHms(nowMs)}</strong>
          </span>
          <span fg={THEME.hairline}> │ </span>
          <span fg={THEME.fgDim}>{compactClock ? "UP " : "UPTIME "}</span>
          <span fg={THEME.fg}>
            <strong>{formatUptime(uptimeSec)}</strong>
          </span>
        </text>
      )}
    </box>
  );
}
