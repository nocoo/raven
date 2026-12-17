/** @jsxImportSource @opentui/react */
import { formatDateYmd, formatTimeHms, formatUptime } from "../../viewmodel/format.ts";
import type { TimeRange } from "../../viewmodel/format.ts";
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
];

const RANGES: readonly TimeRange[] = ["1h", "6h", "24h", "7d", "30d"];

export function TopBar({
  activeTab,
  timeRange,
  uptimeSec,
  nowMs,
  width,
  onSelectTab,
  onSelectRange,
}: {
  activeTab: TuiTab;
  timeRange: TimeRange;
  uptimeSec: number;
  nowMs: number;
  width: number;
  onSelectTab: (tab: TuiTab) => void;
  onSelectRange: (range: TimeRange) => void;
}) {
  const showRanges = width >= 120;
  const showClock = width >= 100;

  return (
    <box flexDirection="row" justifyContent="space-between" alignItems="center" width="100%">
      {/* 3-compartment framed hairline logo box — only framed box on main canvas */}
      <box flexDirection="row" alignItems="center" gap={2}>
        <box
          flexDirection="row"
          border
          borderStyle="single"
          borderColor={THEME.hairline}
          height={3}
        >
          <box
            border={["right"]}
            borderStyle="single"
            borderColor={THEME.hairline}
            paddingX={1}
            justifyContent="center"
          >
            <text fg={THEME.pillBg}>▄█▄</text>
          </box>
          <box
            border={["right"]}
            borderStyle="single"
            borderColor={THEME.hairline}
            paddingX={1}
            justifyContent="center"
          >
            <SolidPill label="RAVEN" />
          </box>
          <box paddingX={1} justifyContent="center">
            <text fg={THEME.fg}>T O P</text>
          </box>
        </box>

        <box flexDirection="row" gap={1} alignItems="center">
          {TABS.map(([id, key, label]) => {
            const active = activeTab === id;
            return (
              <box
                key={id}
                backgroundColor={active ? THEME.pillBg : THEME.bg}
                paddingX={1}
                onMouseDown={() => onSelectTab(id)}
              >
                <text
                  fg={active ? THEME.pillFg : THEME.fgDim}
                  bg={active ? THEME.pillBg : THEME.bg}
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
            flexDirection="row"
            border={["left"]}
            borderStyle="single"
            borderColor={THEME.hairline}
            paddingLeft={1}
            gap={1}
          >
            {RANGES.map((r) => {
              const active = timeRange === r;
              return (
                <box
                  key={r}
                  backgroundColor={active ? THEME.surfaceSel : THEME.bg}
                  paddingX={1}
                  onMouseDown={() => onSelectRange(r)}
                >
                  <text fg={active ? THEME.accent : THEME.fgMuted}>
                    {active ? <strong>{r.toUpperCase()}</strong> : r.toUpperCase()}
                  </text>
                </box>
              );
            })}
          </box>
        )}
      </box>

      {showClock && (
        <text>
          <span fg={THEME.fgDim}>{formatDateYmd(nowMs, true)} </span>
          <span fg={THEME.fg}>
            <strong>{formatTimeHms(nowMs)}</strong>
          </span>
          <span fg={THEME.hairline}> │ </span>
          <span fg={THEME.fgDim}>UPTIME </span>
          <span fg={THEME.fg}>
            <strong>{formatUptime(uptimeSec)}</strong>
          </span>
        </text>
      )}
    </box>
  );
}
