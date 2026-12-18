/** @jsxImportSource @opentui/react */
import { useMemo } from "react";
import { renderBrailleAreaChart, renderDivergingCurve } from "../../viewmodel/braille.ts";
import { computeOverviewReqColumns } from "../../viewmodel/columns.ts";
import {
  computeRangeWindow,
  formatCompact,
  formatDeltaP50,
  formatLatency,
  formatTimeHms,
  padTrunc,
} from "../../viewmodel/format.ts";
import { filterRequests, type TuiState } from "../../viewmodel/store.ts";
import { computeLayoutMetrics, THEME } from "../../viewmodel/theme.ts";
import {
  BigKpiStrip,
  BrailleCanvas,
  ChipButton,
  SectionHeader,
  SegmentedBar,
  SolidPill,
} from "../components/Primitives.tsx";

export function OverviewView({
  state,
  width,
  height,
  onToggleLeftChart,
  onSelectTrafficMetric,
  onSelectRequest,
  onInspectRequest,
  onJumpModel,
  onJumpKey,
  onCycleSort,
  onToggleErrors,
  onTogglePause,
}: {
  state: TuiState;
  width: number;
  height: number;
  onToggleLeftChart: () => void;
  onSelectTrafficMetric: (m: "requests" | "tokens" | "latency") => void;
  onSelectRequest: (id: string) => void;
  onInspectRequest: (id: string) => void;
  onJumpModel: (model: string) => void;
  onJumpKey: (keyId: string) => void;
  onCycleSort: () => void;
  onToggleErrors: () => void;
  onTogglePause: () => void;
}) {
  const layout = computeLayoutMetrics(width, height);
  const sum = state.summary;
  const host = state.host;
  const rangeWin = computeRangeWindow(state.timeRange);

  const totalReq = sum?.total_requests ?? 0;
  const errReq = sum?.error_count ?? 0;
  const okReq = Math.max(0, totalReq - errReq);
  const totalTok = sum?.total_tokens ?? 0;
  const totalIn = sum?.total_input_tokens ?? 0;
  const totalCache = sum?.total_cache_read_tokens ?? 0;
  const totalOut = sum?.total_output_tokens ?? 0;
  const cacheHitPct = totalIn > 0 ? Math.min(99.9, (totalCache / totalIn) * 100) : 0;

  const nativePct = totalReq > 0 ? ((sum?.native_count ?? 0) / totalReq) * 100 : 0;
  const translatedPct = totalReq > 0 ? ((sum?.translated_count ?? 0) / totalReq) * 100 : 0;
  const streamPct = totalReq > 0 ? ((sum?.stream_count ?? 0) / totalReq) * 100 : 0;

  const waveValues = useMemo(
    () =>
      state.timeseries.map((b) => {
        if (state.trafficMetric === "tokens") return b.total_tokens;
        if (state.trafficMetric === "latency") return b.avg_latency_ms;
        return b.count;
      }),
    [state.timeseries, state.trafficMetric],
  );
  const peakTraffic = waveValues.length > 0 ? Math.max(...waveValues) : 0;
  const peakLabel =
    state.trafficMetric === "tokens"
      ? `${formatCompact(peakTraffic)} tok`
      : state.trafficMetric === "latency"
        ? formatLatency(peakTraffic)
        : `${peakTraffic} req`;
  const trafficScaleMax = Math.max(10, peakTraffic);
  const trafficYMax =
    state.trafficMetric === "tokens"
      ? formatCompact(trafficScaleMax)
      : state.trafficMetric === "latency"
        ? formatLatency(trafficScaleMax)
        : formatCompact(trafficScaleMax);

  const trafficBraille = useMemo(
    () =>
      renderBrailleAreaChart(waveValues, layout.trafficChartCols, layout.trafficChartRows, {
        minMax: 10,
        shadowDepth: 11,
      }),
    [waveValues, layout.trafficChartCols, layout.trafficChartRows],
  );

  const leftMinMax = state.overviewLeftChart === "cpu" ? 20 : 60;
  const leftSeries = useMemo(
    () =>
      state.overviewLeftChart === "cpu"
        ? (host?.cpuHistory ?? [0])
        : state.overviewRequests
            .slice(0, 19)
            .reverse()
            .map((r) => Math.round(r.latency_ms / 100)),
    [state.overviewLeftChart, host?.cpuHistory, state.overviewRequests],
  );
  const leftScaleMax = leftSeries.length > 0 ? Math.max(leftMinMax, ...leftSeries) : leftMinMax;
  const leftYMax =
    state.overviewLeftChart === "cpu"
      ? `${Math.ceil(leftScaleMax)}%`
      : `${Math.round(leftScaleMax / 10)}s`;

  const leftBraille = useMemo(
    () =>
      renderBrailleAreaChart(leftSeries, layout.cpuChartCols, layout.cpuChartRows, {
        minMax: leftMinMax,
        shadowDepth: 8,
      }),
    [leftSeries, layout.cpuChartCols, layout.cpuChartRows, leftMinMax],
  );

  const premiumQuota = state.copilotUser?.quota_snapshots?.premium_interactions;
  const quotaRatio = premiumQuota
    ? premiumQuota.unlimited
      ? 1
      : premiumQuota.remaining / Math.max(1, premiumQuota.entitlement)
    : 0;
  const memRatio = host && host.memTotalGb > 0 ? host.memUsedGb / host.memTotalGb : 0;

  const p50 = state.latPercentiles?.p50 ?? 0;
  const visibleReqs = useMemo(
    () =>
      filterRequests(state.overviewRequests, state.overviewFilter, state.overviewErrorsOnly).slice(
        0,
        layout.visibleReqRows,
      ),
    [state.overviewRequests, state.overviewFilter, state.overviewErrorsOnly, layout.visibleReqRows],
  );

  const curveRows = useMemo(
    () =>
      renderDivergingCurve(
        visibleReqs.map((r) => formatDeltaP50(r.latency_ms, p50).pct),
        layout.curveCols,
      ),
    [visibleReqs, p50, layout.curveCols],
  );

  const topModels = state.topModels.slice(0, 4);
  const topKeys = state.topKeys.slice(0, 4);
  const maxModelCnt = Math.max(1, ...topModels.map((m) => m.count));
  const maxKeyCnt = Math.max(1, ...topKeys.map((k) => k.count));

  const bridgeLabel =
    state.socks5?.bridgeStatus === "running" ? `ON :${state.socks5.bridgePort ?? "?"}` : "OFF";

  const showTopLeft = layout.tier !== "compact";
  const inFlightCount = Object.keys(state.inFlight).length;
  const coreSlice = host?.cores.slice(0, 10) ?? [];
  const hostMaxLen = Math.max(8, layout.leftCols - 21);
  const hostBase = `${host?.chip ?? "Host"} · ${host?.coresTotal ?? 0}c`;
  const hostWithLogin = state.copilotUser?.login
    ? `${hostBase} · ${state.copilotUser.login}`
    : hostBase;
  const hostSubtitle = padTrunc(
    hostWithLogin.length <= hostMaxLen ? hostWithLogin : hostBase,
    hostMaxLen,
  ).trimEnd();
  const keyLabelWidth = Math.max(6, layout.stripCardWidths[3] - 13);
  const modelLabelWidth = Math.max(8, layout.stripCardWidths[4] - 15);
  const hostBarSlots = Math.max(10, Math.min(20, layout.leftCols - 23));
  const reqCols = computeOverviewReqColumns(Math.max(48, layout.innerWidth - layout.curveCols - 2));

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0} gap={1}>
      {/* Hero Split */}
      <box
        flexShrink={0}
        flexDirection={showTopLeft ? "row" : "column"}
        gap={showTopLeft ? layout.heroGutter : 1}
      >
        {showTopLeft && (
          <box width={layout.leftCols} flexShrink={0} flexDirection="column">
            <SectionHeader index="00" title="COPILOT & HOST" right={hostSubtitle} />
            <box flexShrink={0} flexDirection="row" justifyContent="space-between" marginTop={0}>
              <text flexShrink={0} wrapMode="none">
                <span fg={THEME.fgDim}>MEM </span>
                <span fg={THEME.fg}>
                  <strong>{`${(memRatio * 100).toFixed(1)}%`.padStart(5, " ")}</strong>
                </span>
              </text>
              <box flexShrink={0} flexDirection="row" gap={1}>
                <SegmentedBar ratio={memRatio} slots={hostBarSlots} />
                <text fg={THEME.fgDim} wrapMode="none">
                  {padTrunc(
                    host ? `${host.memUsedGb.toFixed(1)}/${host.memTotalGb.toFixed(0)}G` : "—",
                    10,
                    "right",
                  )}
                </text>
              </box>
            </box>
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                LOAD
              </text>
              <text wrapMode="none">
                <span fg={THEME.fgMuted}>1m </span>
                <span fg={THEME.fg}>{host?.load1.toFixed(2) ?? "—"} </span>
                <span fg={THEME.fgMuted}>5m </span>
                <span fg={THEME.fg}>{host?.load5.toFixed(2) ?? "—"} </span>
                <span fg={THEME.fgMuted}>15m </span>
                <span fg={THEME.fg}>{host?.load15.toFixed(2) ?? "—"}</span>
              </text>
            </box>
            <box
              flexShrink={0}
              flexDirection="row"
              justifyContent="space-between"
              alignItems="center"
              marginTop={1}
            >
              <text wrapMode="none">
                <span fg={THEME.fgDim}>
                  {state.overviewLeftChart === "cpu" ? "CPU " : "LATENCY "}
                </span>
                <span fg={THEME.fg}>
                  <strong>
                    {state.overviewLeftChart === "cpu"
                      ? `${host?.cpuPct.toFixed(1) ?? "0.0"}%`
                      : formatLatency(p50)}
                  </strong>
                </span>
              </text>
              <ChipButton
                label={state.overviewLeftChart === "cpu" ? "[t] Host CPU" : "[t] Proxy P50"}
                active
                onClick={onToggleLeftChart}
              />
            </box>
            <box flexShrink={0} flexDirection="row" gap={1}>
              <box flexShrink={0} flexDirection="column" justifyContent="space-between" width={4}>
                <text fg={THEME.fgDim} wrapMode="none">
                  {padTrunc(leftYMax, 4, "right")}
                </text>
                <text fg={THEME.fgDim} wrapMode="none">
                  {padTrunc("0", 4, "right")}
                </text>
              </box>
              <BrailleCanvas rows={leftBraille} />
            </box>
            {coreSlice.length > 0 && (
              <box
                flexShrink={0}
                flexDirection="row"
                flexWrap="wrap"
                justifyContent="space-between"
              >
                {coreSlice.map((pct, idx) => (
                  <text key={idx} fg={pct > 25 ? THEME.accent : THEME.fgDim} wrapMode="none">
                    C{String(idx + 1).padStart(2, "0")} {String(pct).padStart(2, " ")}%{" "}
                  </text>
                ))}
              </box>
            )}
            <box
              flexShrink={0}
              flexDirection="column"
              border={["top"]}
              borderStyle="single"
              borderColor={THEME.track}
              marginTop={0}
            >
              <box flexShrink={0} flexDirection="row" justifyContent="space-between">
                <text flexShrink={0} wrapMode="none">
                  <span fg={THEME.fgDim}>PREM </span>
                  <span fg={THEME.fg}>
                    <strong>{`${(quotaRatio * 100).toFixed(0)}%`.padStart(4, " ")}</strong>
                  </span>
                </text>
                <box flexShrink={0} flexDirection="row" gap={1}>
                  <SegmentedBar ratio={quotaRatio} slots={hostBarSlots} warnBelow={0.2} />
                  <text fg={THEME.fgDim} wrapMode="none">
                    {padTrunc(
                      premiumQuota
                        ? premiumQuota.unlimited
                          ? "∞"
                          : `${premiumQuota.remaining}/${premiumQuota.entitlement}`
                        : "—",
                      10,
                      "right",
                    )}
                  </text>
                </box>
              </box>
              <box flexShrink={0} flexDirection="row" justifyContent="space-between">
                <text wrapMode="none">
                  <span fg={THEME.fgDim}>CHAT </span>
                  <span fg={THEME.accent}>∞</span>
                </text>
                <text fg={THEME.fgDim} wrapMode="none">
                  {state.copilotUser?.copilot_plan ?? "—"} · rst{" "}
                  {state.copilotUser?.quota_reset_date ?? "—"}
                </text>
              </box>
            </box>
          </box>
        )}

        {/* Right Hero: 01 / TRAFFIC */}
        <box width={showTopLeft ? layout.rightCols : "100%"} flexShrink={0} flexDirection="column">
          <SectionHeader
            index="01"
            title="TRAFFIC"
            right={
              <text fg={THEME.fgDim} wrapMode="none">
                <span fg={THEME.accent}>{rangeWin.label}</span>
                <span fg={THEME.fgMuted}> · </span>
                <span>{rangeWin.binsLabel}</span>
              </text>
            }
          />
          <BigKpiStrip
            items={[
              { label: "REQUESTS", value: formatCompact(totalReq) },
              { label: "TOKENS", value: formatCompact(totalTok) },
              { label: "SUCCESS", value: formatCompact(okReq) },
              {
                label: "ERRORS",
                value: formatCompact(errReq),
                fg: errReq > 0 ? THEME.err : THEME.pillBg,
              },
            ]}
          />
          <box
            flexShrink={0}
            flexDirection="row"
            justifyContent="space-between"
            alignItems="center"
            marginTop={1}
          >
            <box flexShrink={0} flexDirection="row" gap={1} alignItems="center">
              {(
                [
                  ["requests", "Requests"],
                  ["tokens", "Tokens"],
                  ["latency", "Latency"],
                ] as const
              ).map(([metric, label]) => {
                const active = state.trafficMetric === metric;
                return (
                  <box
                    key={metric}
                    flexShrink={0}
                    backgroundColor={active ? THEME.pillBg : THEME.bg}
                    paddingX={1}
                    onMouseDown={() => onSelectTrafficMetric(metric)}
                  >
                    <text
                      fg={active ? THEME.pillFg : THEME.fgMuted}
                      bg={active ? THEME.pillBg : THEME.bg}
                      wrapMode="none"
                    >
                      {active ? <strong>{label}</strong> : label}
                    </text>
                  </box>
                );
              })}
            </box>
            <text fg={THEME.fgDim} wrapMode="none">
              Peak{" "}
              <span fg={THEME.fg}>
                <strong>{peakLabel}</strong>
              </span>
            </text>
          </box>
          <box flexShrink={0} flexDirection="row" gap={1}>
            <box flexShrink={0} flexDirection="column" justifyContent="space-between" width={5}>
              <text fg={THEME.fgDim} wrapMode="none">
                {padTrunc(trafficYMax, 5, "right")}
              </text>
              <text fg={THEME.fgDim} wrapMode="none">
                {padTrunc("0", 5, "right")}
              </text>
            </box>
            <BrailleCanvas rows={trafficBraille} />
          </box>
          <box flexShrink={0} flexDirection="row" justifyContent="space-between" paddingLeft={6}>
            {rangeWin.ticks.map((t) => (
              <text key={t} fg={THEME.fgMuted} wrapMode="none">
                {t}
              </text>
            ))}
          </box>
        </box>
      </box>

      {/* Middle 5-Card Strip */}
      {layout.tier !== "compact" && (
        <box flexShrink={0} flexDirection="row" gap={2} width="100%">
          {/* 02 / PROTOCOL */}
          <box width={layout.stripCardWidths[0]} flexShrink={0} flexDirection="column">
            <SectionHeader
              index="02"
              title="PROTOCOL"
              right={`${state.copilotModels.length} cat`}
            />
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                {padTrunc("Native", 10)}
              </text>
              <box flexShrink={0} flexDirection="row" gap={1}>
                <SegmentedBar ratio={nativePct / 100} slots={10} />
                <text fg={THEME.fg} wrapMode="none">
                  {padTrunc(`${nativePct.toFixed(0)}%`, 4, "right")}
                </text>
              </box>
            </box>
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                {padTrunc("Translated", 10)}
              </text>
              <box flexShrink={0} flexDirection="row" gap={1}>
                <SegmentedBar ratio={translatedPct / 100} slots={10} />
                <text fg={THEME.fg} wrapMode="none">
                  {padTrunc(`${translatedPct.toFixed(0)}%`, 4, "right")}
                </text>
              </box>
            </box>
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                {padTrunc("Stream", 10)}
              </text>
              <box flexShrink={0} flexDirection="row" gap={1}>
                <SegmentedBar ratio={streamPct / 100} slots={10} />
                <text fg={THEME.fg} wrapMode="none">
                  {padTrunc(`${streamPct.toFixed(0)}%`, 4, "right")}
                </text>
              </box>
            </box>
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgMuted} wrapMode="none">
                Sync {formatCompact(sum?.sync_count ?? 0)}
              </text>
              <text
                fg={state.socks5?.bridgeStatus === "running" ? THEME.ok : THEME.fgMuted}
                wrapMode="none"
              >
                Bridge {bridgeLabel}
              </text>
            </box>
          </box>

          {/* 03 / LATENCY */}
          <box width={layout.stripCardWidths[1]} flexShrink={0} flexDirection="column">
            <SectionHeader index="03" title="LATENCY" />
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                TTFT P50
              </text>
              <text fg={THEME.fg} wrapMode="none">
                {formatLatency(state.ttftPercentiles?.p50)}
              </text>
            </box>
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                Total P50
              </text>
              <text fg={THEME.fg} wrapMode="none">
                {formatLatency(state.latPercentiles?.p50)}
              </text>
            </box>
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                Total P90
              </text>
              <text fg={THEME.fg} wrapMode="none">
                {formatLatency(state.latPercentiles?.p90)}
              </text>
            </box>
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                Total P99
              </text>
              <text fg={THEME.fg} wrapMode="none">
                {formatLatency(state.latPercentiles?.p99)}
              </text>
            </box>
          </box>

          {/* 04 / USAGE */}
          <box width={layout.stripCardWidths[2]} flexShrink={0} flexDirection="column">
            <SectionHeader index="04" title="USAGE" />
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                Input
              </text>
              <text fg={THEME.fg} wrapMode="none">
                {formatCompact(totalIn)}
              </text>
            </box>
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                Cached
              </text>
              <text fg={THEME.fg} wrapMode="none">
                {formatCompact(totalCache)}
              </text>
            </box>
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                Output
              </text>
              <text fg={THEME.fg} wrapMode="none">
                {formatCompact(totalOut)}
              </text>
            </box>
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim} wrapMode="none">
                Cache Hit
              </text>
              <text fg={THEME.accent} wrapMode="none">
                {cacheHitPct.toFixed(1)}%
              </text>
            </box>
          </box>

          {/* 05 / CLIENTS */}
          <box width={layout.stripCardWidths[3]} flexShrink={0} flexDirection="column">
            <SectionHeader index="05" title="CLIENTS" />
            {topKeys.map((k) => {
              const label = k.account_name || k.key;
              return (
                <box
                  key={k.key}
                  flexShrink={0}
                  flexDirection="row"
                  justifyContent="space-between"
                  onMouseDown={() => onJumpKey(k.key)}
                >
                  <text fg={THEME.fgDim} wrapMode="none">
                    {padTrunc(label, keyLabelWidth)}
                  </text>
                  <box flexShrink={0} flexDirection="row" gap={1}>
                    <SegmentedBar ratio={k.count / maxKeyCnt} slots={6} />
                    <text fg={THEME.fg} wrapMode="none">
                      {padTrunc(formatCompact(k.count), 5, "right")}
                    </text>
                  </box>
                </box>
              );
            })}
          </box>

          {/* 06 / MODELS */}
          <box width={layout.stripCardWidths[4]} flexShrink={0} flexDirection="column">
            <SectionHeader index="06" title="MODELS" />
            {topModels.map((m) => (
              <box
                key={m.key}
                flexShrink={0}
                flexDirection="row"
                justifyContent="space-between"
                onMouseDown={() => onJumpModel(m.key)}
              >
                <text fg={THEME.fgDim} wrapMode="none">
                  {padTrunc(m.key, modelLabelWidth)}
                </text>
                <box flexShrink={0} flexDirection="row" gap={1}>
                  <SegmentedBar ratio={m.count / maxModelCnt} slots={8} />
                  <text fg={THEME.fg} wrapMode="none">
                    {padTrunc(formatCompact(m.count), 5, "right")}
                  </text>
                </box>
              </box>
            ))}
          </box>
        </box>
      )}

      {/* Bottom RAVEN LOG / Requests + Continuous Diverging Curve */}
      <box flexDirection="column" flexGrow={1} minHeight={0}>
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
            <SolidPill label="RAVEN" />
            <text wrapMode="none">
              <span fg={THEME.fg}>
                <strong>L O G</strong>
              </span>
              <span fg={THEME.fgMuted}> / </span>
              <span fg={THEME.fgDim}>Requests</span>
            </text>
            <ChipButton label={`Sort:${state.overviewSort}`} onClick={onCycleSort} />
            <ChipButton
              label="Errors"
              tone={state.overviewErrorsOnly ? "err" : "default"}
              onClick={onToggleErrors}
            />
            <ChipButton
              label={state.paused ? "Paused" : "Live"}
              tone={state.paused ? "warn" : "default"}
              onClick={onTogglePause}
            />
            {state.overviewFilter && (
              <text fg={THEME.accent} wrapMode="none">
                Filter: "{state.overviewFilter}"
              </text>
            )}
          </box>
          <text wrapMode="none">
            <span fg={THEME.fgDim}>Active </span>
            <span fg={THEME.fg}>{inFlightCount} </span>
            <span fg={THEME.fgDim}>Showing </span>
            <span fg={THEME.fg}>1–{visibleReqs.length}</span>
            <span fg={THEME.fgDim}> / {totalReq.toLocaleString()}</span>
          </text>
        </box>

        {/* Table + Curve Header */}
        <box flexShrink={0} flexDirection="row" gap={2}>
          <box flexGrow={1} flexBasis={0} minWidth={0} overflow="hidden">
            <text fg={THEME.fgMuted} wrapMode="none">
              {padTrunc("TIME", 9)} {padTrunc("STAT", 5)} {padTrunc("MODEL", reqCols.modelCols)}{" "}
              {reqCols.showKey ? `${padTrunc("KEY", reqCols.keyCols)} ` : ""}
              {reqCols.showFmt ? `${padTrunc("FMT", 6)} ` : ""}
              {reqCols.showTokens ? `${padTrunc("TOKENS", 7, "right")} ` : ""}
              {reqCols.showTtft ? `${padTrunc("TTFT", 6, "right")} ` : ""}
              {padTrunc("TOTAL", 7, "right")} {padTrunc("Δ P50", 8, "right")}
            </text>
          </box>
          <box
            width={layout.curveCols}
            flexShrink={0}
            flexDirection="row"
            justifyContent="space-between"
          >
            <text fg={THEME.fgDim} wrapMode="none">
              Faster
            </text>
            <text fg={THEME.fg} wrapMode="none">
              0
            </text>
            <text fg={THEME.fgDim} wrapMode="none">
              Slower
            </text>
          </box>
        </box>

        {/* Synchronized Rows + Diverging Braille Curve */}
        <scrollbox flexGrow={1} scrollY>
          {visibleReqs.length === 0 ? (
            <text fg={THEME.fgMuted}>No requests match current filter.</text>
          ) : (
            visibleReqs.map((r, idx) => {
              const selected = state.selectedOverviewReqId === r.id;
              const delta = formatDeltaP50(r.latency_ms, p50);
              const tokens = (r.input_tokens ?? 0) + (r.output_tokens ?? 0);
              const bg = selected ? THEME.surfaceSel : THEME.bg;
              const statFg = r.status === "error" ? THEME.err : THEME.fgDim;
              const curveRow = curveRows[idx] ?? [];

              return (
                <box
                  key={r.id}
                  flexShrink={0}
                  flexDirection="row"
                  gap={2}
                  backgroundColor={bg}
                  onMouseDown={() => {
                    onSelectRequest(r.id);
                    onInspectRequest(r.id);
                  }}
                >
                  <box
                    flexGrow={1}
                    flexBasis={0}
                    minWidth={0}
                    overflow="hidden"
                    backgroundColor={bg}
                  >
                    <text wrapMode="none" bg={bg}>
                      <span fg={THEME.fgDim}>{padTrunc(formatTimeHms(r.timestamp), 9)} </span>
                      <span fg={statFg}>{padTrunc(String(r.status_code), 5)} </span>
                      <span fg={THEME.fg}>{padTrunc(r.model, reqCols.modelCols)} </span>
                      {reqCols.showKey && (
                        <span fg={THEME.fgDim}>{padTrunc(r.account_name, reqCols.keyCols)} </span>
                      )}
                      {reqCols.showFmt && (
                        <span fg={THEME.fgMuted}>{padTrunc(r.client_format.slice(0, 5), 6)} </span>
                      )}
                      {reqCols.showTokens && (
                        <span fg={THEME.fgDim}>{padTrunc(formatCompact(tokens), 7, "right")} </span>
                      )}
                      {reqCols.showTtft && (
                        <span fg={THEME.fgMuted}>
                          {padTrunc(formatLatency(r.ttft_ms), 6, "right")}{" "}
                        </span>
                      )}
                      <span fg={THEME.fg}>
                        {padTrunc(formatLatency(r.latency_ms), 7, "right")}{" "}
                      </span>
                      <span fg={delta.fg}>{padTrunc(delta.text, 8, "right")}</span>
                    </text>
                  </box>
                  <box width={layout.curveCols} flexShrink={0}>
                    <text wrapMode="none">
                      {curveRow.map((run, rIdx) => (
                        <span key={rIdx} fg={run.fg}>
                          {run.text}
                        </span>
                      ))}
                    </text>
                  </box>
                </box>
              );
            })
          )}
        </scrollbox>
      </box>
    </box>
  );
}
