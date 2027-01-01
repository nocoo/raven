/** @jsxImportSource @opentui/react */
import type { SentinelStatus } from "../../model/types.ts";
import { computeRangeWindow, type TimeRange } from "../../viewmodel/format.ts";
import type { TuiTab } from "../../viewmodel/store.ts";
import { THEME } from "../../viewmodel/theme.ts";

export function FooterBar({
  activeTab,
  timeRange,
  inFlightCount,
  sentinel,
  paused,
  errorsOnly,
  targetLabel,
  mode,
}: {
  activeTab: TuiTab;
  timeRange: TimeRange;
  inFlightCount: number;
  sentinel: SentinelStatus | null;
  paused: boolean;
  errorsOnly: boolean;
  targetLabel: string;
  mode: "in-process" | "attach";
}) {
  const hints: Array<[string, string]> = (() => {
    switch (activeTab) {
      case "overview":
        return [
          ["Tab", "Range"],
          ["1-6", "View"],
          ["↑↓", "Row"],
          ["↵", "Inspect"],
          ["s", "Sort"],
          ["e", errorsOnly ? "Err:ON" : "Errors"],
          ["/", "Filter"],
          ["Space", paused ? "Resume" : "Pause"],
          ["?", "Help"],
          ["q", "Quit"],
        ];
      case "analytics":
        return [
          ["1-6", "View"],
          ["m/k/a", "Models/Keys/Req"],
          ["↑↓", "Select"],
          ["↵", "Inspect"],
          ["l", "Locate IP"],
          ["?", "Help"],
          ["q", "Quit"],
        ];
      case "copilot":
        return [
          ["1-6", "View"],
          ["r", "Refresh Quota"],
          ["f", "Refresh Catalog"],
          ["v", "Vendor"],
          ["/", "Search"],
          ["c", "Copy ID"],
          ["?", "Help"],
          ["q", "Quit"],
        ];
      case "connect":
        return [
          ["1-6", "View"],
          ["k/p", "Keys/Setup"],
          ["n", "New Key"],
          ["x/d", "Revoke/Del"],
          ["i/g", "Key/Global IP"],
          ["c", "Copy"],
          ["?", "Help"],
          ["q", "Quit"],
        ];
      case "settings":
        return [
          ["1-6", "View"],
          ["↑↓", "Row"],
          ["↵", "Toggle/Edit"],
          ["R", "Reset Ver"],
          ["t", "Test SOCKS5"],
          ["g", "Global IP"],
          ["?", "Help"],
          ["q", "Quit"],
        ];
      case "logs":
        return [
          ["1-7", "View"],
          ["Space", paused ? "Resume" : "Pause"],
          ["l", "Level"],
          ["/", "Search"],
          ["c", "Clear"],
          ["↑↓", "Select"],
          ["↵", "JSON"],
          ["?", "Help"],
          ["q", "Quit"],
        ];
      case "edge":
        return [
          ["1-7", "View"],
          ["o/m/g/v", "Pane"],
          ["s", "Strategy"],
          ["K/J", "Order"],
          ["a/e/d", "CRUD"],
          ["t/r", "Probe/Reset"],
          ["c", "Config"],
          ["?", "Help"],
          ["q", "Quit"],
        ];
    }
  })();

  const sentinelLabel = !sentinel
    ? "—"
    : sentinel.cooldownRemainingMs > 0
      ? `Cooldown ${Math.ceil(sentinel.cooldownRemainingMs / 1000)}s`
      : sentinel.active
        ? "Steady"
        : "Idle";
  const sentinelFg = !sentinel
    ? THEME.fgMuted
    : sentinel.cooldownRemainingMs > 0
      ? THEME.warn
      : THEME.accent;

  return (
    <box
      flexShrink={0}
      flexDirection="row"
      justifyContent="space-between"
      alignItems="center"
      width="100%"
      border={["top"]}
      borderStyle="single"
      borderColor={THEME.hairline}
      paddingTop={0}
    >
      <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
        {hints.map(([k, lbl]) => (
          <text key={k + lbl} flexShrink={0} wrapMode="none">
            <span fg={THEME.fg}>
              <strong>{k}</strong>
            </span>
            <span fg={THEME.fgDim}> {lbl}</span>
          </text>
        ))}
      </box>
      <text flexShrink={0} wrapMode="none">
        <span fg={THEME.fgDim}>{computeRangeWindow(timeRange).label} · </span>
        <span fg={THEME.fgDim}>In-flight </span>
        <span fg={THEME.fg}>
          <strong>{inFlightCount}</strong>
        </span>
        <span fg={THEME.fgDim}> · Sentinel </span>
        <span fg={sentinelFg}>{sentinelLabel}</span>
        <span fg={THEME.hairline}> │ </span>
        <span fg={THEME.fgDim}>{mode === "in-process" ? "IN-PROC" : "ATTACH"} </span>
        <span fg={THEME.fg}>{targetLabel}</span>
      </text>
    </box>
  );
}
