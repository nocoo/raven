/** @jsxImportSource @opentui/react */
import type { LogLevel } from "../../model/types.ts";
import { renderBrailleAreaChart } from "../../viewmodel/braille.ts";
import { formatAge, formatTimeHms, padTrunc } from "../../viewmodel/format.ts";
import { groupLogEvents, type TuiState } from "../../viewmodel/store.ts";
import { computeLayoutMetrics, THEME } from "../../viewmodel/theme.ts";
import {
  BrailleCanvas,
  ChipButton,
  SectionHeader,
  SegmentedBar,
} from "../components/Primitives.tsx";

const LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

export function LogsView({
  state,
  width,
  height,
  onSelectLevel,
  onClearRequestFilter,
  onTogglePause,
  onClearLogs,
  onInspectGroup,
}: {
  state: TuiState;
  width: number;
  height: number;
  onSelectLevel: (level: LogLevel) => void;
  onClearRequestFilter: () => void;
  onTogglePause: () => void;
  onClearLogs: () => void;
  onInspectGroup: (groupKey: string) => void;
}) {
  const layout = computeLayoutMetrics(width, height);
  const groups = groupLogEvents(
    state.logs,
    state.logLevelFilter,
    state.logSearch,
    state.logRequestIdFilter,
  );

  const counts: Record<LogLevel, number> = { debug: 0, info: 0, warn: 0, error: 0 };
  const buckets = new Array<number>(18).fill(0);
  const now = Date.now();
  for (const ev of state.logs) {
    counts[ev.level]++;
    const secAgo = Math.floor((now - ev.ts) / 2000);
    if (secAgo >= 0 && secAgo < buckets.length) {
      const idx = buckets.length - 1 - secAgo;
      buckets[idx] = (buckets[idx] ?? 0) + 1;
    }
  }
  const maxLvlCnt = Math.max(1, ...Object.values(counts));
  const sideCols = Math.max(26, Math.min(34, Math.floor(layout.innerWidth * 0.25)));
  const rateChart = renderBrailleAreaChart(buckets, sideCols, 6, {
    minMax: 5,
  });
  const inFlightList = Object.values(state.inFlight);

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0} gap={1}>
      <box
        flexShrink={0}
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        border={["bottom"]}
        borderStyle="single"
        borderColor={THEME.hairline}
      >
        <box flexShrink={0} flexDirection="row" gap={1} alignItems="center">
          {LEVELS.map((l) => (
            <ChipButton
              key={l}
              label={l.toUpperCase()}
              active={state.logLevelFilter === l}
              onClick={() => onSelectLevel(l)}
            />
          ))}
          {state.logSearch && (
            <text fg={THEME.accent} wrapMode="none">
              Search: "{state.logSearch}"
            </text>
          )}
          {state.logRequestIdFilter && (
            <ChipButton
              label={`req:${state.logRequestIdFilter.slice(0, 12)} ✕`}
              active
              onClick={onClearRequestFilter}
            />
          )}
        </box>
        <box flexShrink={0} flexDirection="row" gap={1}>
          <ChipButton
            label={state.paused ? "Paused" : "Pause"}
            tone={state.paused ? "warn" : "default"}
            onClick={onTogglePause}
          />
          <ChipButton label="[c] Clear" onClick={onClearLogs} />
        </box>
      </box>

      <box flexDirection="row" gap={3} flexGrow={1} minHeight={0}>
        <box flexGrow={1} flexBasis={0} minWidth={0} flexDirection="column" minHeight={0}>
          <SectionHeader
            index="00"
            title="LIVE EVENT STREAM"
            right={
              <text wrapMode="none">
                <span fg={state.logsConnected ? THEME.ok : THEME.err}>
                  {state.logsConnected ? "● Connected" : "● Reconnecting"}
                </span>
                <span fg={THEME.fgDim}> · {groups.length} groups</span>
              </text>
            }
          />
          <scrollbox flexGrow={1} scrollY>
            {groups.length === 0 ? (
              <text fg={THEME.fgMuted}>Waiting for log events...</text>
            ) : (
              groups.slice(0, 120).map((g) => {
                const head = g.events[0];
                if (!head) return null;
                const sel = state.selectedLogGroupKey === g.key;
                const bg = sel ? THEME.surfaceSel : THEME.bg;
                const lvlFg =
                  g.maxLevel === "error"
                    ? THEME.err
                    : g.maxLevel === "warn"
                      ? THEME.warn
                      : g.maxLevel === "debug"
                        ? THEME.fgMuted
                        : THEME.accent;
                return (
                  <box
                    key={g.key}
                    flexShrink={0}
                    flexDirection="column"
                    backgroundColor={bg}
                    onMouseDown={() => onInspectGroup(g.key)}
                  >
                    <box
                      flexDirection="row"
                      justifyContent="space-between"
                      gap={1}
                      backgroundColor={bg}
                    >
                      <box
                        flexGrow={1}
                        flexBasis={0}
                        minWidth={0}
                        overflow="hidden"
                        backgroundColor={bg}
                      >
                        <text wrapMode="none" bg={bg}>
                          <span fg={THEME.fgMuted}>{formatTimeHms(g.ts)} </span>
                          <span fg={lvlFg}>[{g.maxLevel.toUpperCase()}] </span>
                          <span fg={THEME.fg}>{padTrunc(head.msg, 64)}</span>
                        </text>
                      </box>
                      <text flexShrink={0} wrapMode="none" fg={THEME.fgMuted} bg={bg}>
                        {g.requestId ? padTrunc(g.requestId, 16) : "system"} ({g.events.length})
                      </text>
                    </box>
                    {g.events.slice(1, 3).map((sub, sIdx) => (
                      <text key={sIdx} fg={THEME.fgDim} bg={bg} wrapMode="none">
                        {"  "}
                        {formatTimeHms(sub.ts)} · {padTrunc(sub.msg, 72)}
                      </text>
                    ))}
                  </box>
                );
              })
            )}
          </scrollbox>
        </box>

        <box width={sideCols} flexShrink={0} flexDirection="column" gap={1} minHeight={0}>
          <box flexShrink={0} flexDirection="column">
            <SectionHeader index="01" title="STREAM RATE" />
            <BrailleCanvas rows={rateChart} />
          </box>

          <box flexShrink={0} flexDirection="column">
            <SectionHeader index="02" title="LEVEL MIX" />
            {(["info", "debug", "warn", "error"] as const).map((l) => (
              <box key={l} flexShrink={0} flexDirection="row" justifyContent="space-between">
                <text fg={THEME.fgDim} wrapMode="none">
                  {padTrunc(l.toUpperCase(), 5)}
                </text>
                <box flexShrink={0} flexDirection="row" gap={1}>
                  <SegmentedBar ratio={counts[l] / maxLvlCnt} slots={10} />
                  <text fg={THEME.fg} wrapMode="none">
                    {padTrunc(String(counts[l]), 4, "right")}
                  </text>
                </box>
              </box>
            ))}
          </box>

          <box flexDirection="column" flexGrow={1} minHeight={0}>
            <SectionHeader index="03" title={`IN-FLIGHT (${inFlightList.length})`} />
            {inFlightList.length === 0 ? (
              <text fg={THEME.fgMuted} wrapMode="none">
                No active requests
              </text>
            ) : (
              inFlightList.slice(0, 6).map((req) => (
                <box
                  key={req.requestId}
                  flexShrink={0}
                  flexDirection="row"
                  justifyContent="space-between"
                >
                  <text fg={THEME.fg} wrapMode="none">
                    {padTrunc(req.model, 16)}
                  </text>
                  <text fg={THEME.accent} wrapMode="none">
                    {formatAge(req.startedAt)}
                  </text>
                </box>
              ))
            )}
          </box>
        </box>
      </box>
    </box>
  );
}
