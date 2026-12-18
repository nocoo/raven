/** @jsxImportSource @opentui/react */
import type { LogLevel } from "../../model/types.ts";
import { renderBrailleAreaChart } from "../../viewmodel/braille.ts";
import { computeLogsColumns } from "../../viewmodel/columns.ts";
import { formatLatency, formatTimeHms, padTrunc } from "../../viewmodel/format.ts";
import {
  groupLogEvents,
  type LogGroupSummary,
  summarizeLogGroup,
  type TuiState,
} from "../../viewmodel/store.ts";
import { computeLayoutMetrics, THEME } from "../../viewmodel/theme.ts";
import {
  BrailleCanvas,
  ChipButton,
  SectionHeader,
  SegmentedBar,
} from "../components/Primitives.tsx";

const LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

const STATUS_FG: Record<LogGroupSummary["statusTone"], string> = {
  ok: THEME.ok,
  err: THEME.err,
  warn: THEME.warn,
  accent: THEME.accent,
  dim: THEME.fgDim,
  muted: THEME.fgMuted,
};

const LATENCY_FG: Record<LogGroupSummary["latencyTone"], string> = {
  warn: THEME.warn,
  accent: THEME.accent,
  fg: THEME.fg,
  muted: THEME.fgMuted,
};

const DETAIL_FG: Record<LogGroupSummary["detailTone"], string> = {
  err: THEME.err,
  warn: THEME.warn,
  dim: THEME.fgDim,
};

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
  const cols = computeLogsColumns(layout.innerWidth);
  const rateChart = cols.showSidebar
    ? renderBrailleAreaChart(buckets, cols.sideCols, 6, { minMax: 5 })
    : [];
  const inFlightList = Object.values(state.inFlight);
  const errGroupCount = groups.filter((g) => g.maxLevel === "error").length;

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
              tone={state.logLevelFilter === l ? "primary" : "default"}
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
                {errGroupCount > 0 && <span fg={THEME.err}> · {errGroupCount} err</span>}
              </text>
            }
          />
          <box flexShrink={0}>
            <text fg={THEME.fgMuted} wrapMode="none">
              {padTrunc("TIME", 8)} {padTrunc("STATUS", 6)} {padTrunc("MODEL", cols.modelCols)}{" "}
              {padTrunc("LATENCY", 7, "right")}
              {cols.showTtft ? ` ${padTrunc("TTFT", 6, "right")}` : ""}
              {cols.showTokens
                ? ` ${padTrunc("IN TOK", 6, "right")} ${padTrunc("OUT TOK", 7, "right")}`
                : ""}
              {cols.showKey
                ? `  ${padTrunc("KEY", cols.keyCols)}`
                : cols.showTokens && cols.showEndpoint
                  ? " "
                  : ""}
              {cols.showEndpoint ? " ENDPOINT" : ""}
            </text>
          </box>
          <scrollbox flexGrow={1} scrollY>
            {groups.length === 0 ? (
              <text fg={THEME.fgMuted}>Waiting for log events...</text>
            ) : (
              groups.slice(0, 120).map((g) => {
                const head = g.events[0];
                if (!head) return null;
                const sel = state.selectedLogGroupKey === g.key;
                const bg = sel ? THEME.surfaceSel : THEME.bg;
                const s = summarizeLogGroup(g, state.inFlight, now);
                const statusFg = STATUS_FG[s.statusTone];
                const latFg = LATENCY_FG[s.latencyTone];
                const detailFg = DETAIL_FG[s.detailTone];
                const latPad = padTrunc(s.latencyText, 7, "right");
                return (
                  <box
                    key={g.key}
                    flexShrink={0}
                    flexDirection="column"
                    backgroundColor={bg}
                    onMouseDown={() => onInspectGroup(g.key)}
                  >
                    {s.kind === "system" ? (
                      <box flexDirection="row" gap={1} backgroundColor={bg}>
                        <text flexShrink={0} wrapMode="none" bg={bg}>
                          <span fg={THEME.fgMuted}>{padTrunc(formatTimeHms(g.ts), 8)} </span>
                          <span fg={statusFg}>
                            <strong>{padTrunc(s.statusText, 6)}</strong>{" "}
                          </span>
                          <span fg={THEME.fgMuted}>{padTrunc("system", cols.modelCols)}</span>
                        </text>
                        <box
                          flexGrow={1}
                          flexBasis={0}
                          minWidth={0}
                          overflow="hidden"
                          backgroundColor={bg}
                        >
                          <text fg={detailFg} bg={bg} wrapMode="none">
                            {s.detailText}
                          </text>
                        </box>
                      </box>
                    ) : (
                      <box flexDirection="row" gap={cols.showEndpoint ? 1 : 0} backgroundColor={bg}>
                        <text flexShrink={0} wrapMode="none" bg={bg}>
                          <span fg={THEME.fgMuted}>{padTrunc(formatTimeHms(g.ts), 8)} </span>
                          <span fg={statusFg}>
                            <strong>{padTrunc(s.statusText, 6)}</strong>{" "}
                          </span>
                          <span fg={THEME.fg}>
                            <strong>{padTrunc(s.model, cols.modelCols)}</strong>{" "}
                          </span>
                          <span fg={latFg}>
                            {s.latencyMs !== null ? <strong>{latPad}</strong> : latPad}
                          </span>
                          {cols.showTtft && (
                            <span fg={s.ttftText === "—" ? THEME.fgMuted : THEME.fgDim}>
                              {" "}
                              {padTrunc(s.ttftText, 6, "right")}
                            </span>
                          )}
                          {cols.showTokens && (
                            <>
                              <span fg={s.inTokText === "—" ? THEME.fgMuted : THEME.fgDim}>
                                {" "}
                                {padTrunc(s.inTokText, 6, "right")}
                              </span>
                              <span fg={s.outTokText === "—" ? THEME.fgMuted : THEME.fgDim}>
                                {" "}
                                {padTrunc(s.outTokText, 7, "right")}
                              </span>
                            </>
                          )}
                          {cols.showKey ? (
                            <span fg={s.clientText === "—" ? THEME.fgMuted : THEME.fgDim}>
                              {"  "}
                              {padTrunc(s.clientText, cols.keyCols)}
                            </span>
                          ) : (
                            cols.showTokens && cols.showEndpoint && " "
                          )}
                        </text>
                        {cols.showEndpoint && (
                          <box
                            flexGrow={1}
                            flexBasis={0}
                            minWidth={0}
                            overflow="hidden"
                            backgroundColor={bg}
                          >
                            <text fg={THEME.fgDim} bg={bg} wrapMode="none">
                              {s.endpointText}
                            </text>
                          </box>
                        )}
                      </box>
                    )}
                    {s.extraNote && (
                      <box flexShrink={0} overflow="hidden" backgroundColor={bg}>
                        <text
                          fg={s.extraTone === "err" ? THEME.err : THEME.warn}
                          bg={bg}
                          wrapMode="none"
                        >
                          {"         ↳ "}
                          {s.extraNote}
                        </text>
                      </box>
                    )}
                  </box>
                );
              })
            )}
          </scrollbox>
        </box>

        {cols.showSidebar && (
          <box width={cols.sideCols} flexShrink={0} flexDirection="column" gap={1} minHeight={0}>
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
                      <strong>{padTrunc(req.model, Math.max(10, cols.sideCols - 9))}</strong>
                    </text>
                    <text fg={THEME.accent} wrapMode="none">
                      <strong>{formatLatency(Math.max(0, now - req.startedAt))}</strong>
                    </text>
                  </box>
                ))
              )}
            </box>
          </box>
        )}
      </box>
    </box>
  );
}
