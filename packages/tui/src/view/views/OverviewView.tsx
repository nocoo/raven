/** @jsxImportSource @opentui/react */
import { renderBrailleAreaChart, renderDivergingCurve } from "../../viewmodel/braille.ts";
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

  const waveValues = state.timeseries.map((b) => {
    if (state.trafficMetric === "tokens") return b.total_tokens;
    if (state.trafficMetric === "latency") return b.avg_latency_ms;
    return b.count;
  });
  const peakTraffic = waveValues.length > 0 ? Math.max(...waveValues) : 0;
  const peakLabel =
    state.trafficMetric === "tokens"
      ? `${formatCompact(peakTraffic)} tok`
      : state.trafficMetric === "latency"
        ? formatLatency(peakTraffic)
        : `${peakTraffic} req`;
  const trafficYMax =
    state.trafficMetric === "tokens"
      ? formatCompact(peakTraffic)
      : state.trafficMetric === "latency"
        ? formatLatency(peakTraffic)
        : String(peakTraffic);

  const trafficBraille = renderBrailleAreaChart(
    waveValues,
    layout.trafficChartCols,
    layout.trafficChartRows,
    { minMax: 10, shadowDepth: 11 },
  );

  const leftSeries =
    state.overviewLeftChart === "cpu"
      ? (host?.cpuHistory ?? [0])
      : state.overviewRequests
          .slice(0, 19)
          .reverse()
          .map((r) => Math.round(r.latency_ms / 100));
  const leftBraille = renderBrailleAreaChart(leftSeries, layout.cpuChartCols, layout.cpuChartRows, {
    minMax: state.overviewLeftChart === "cpu" ? 20 : 60,
    shadowDepth: 8,
  });

  const premiumQuota = state.copilotUser?.quota_snapshots?.premium_interactions;
  const quotaRatio = premiumQuota
    ? premiumQuota.unlimited
      ? 1
      : premiumQuota.remaining / Math.max(1, premiumQuota.entitlement)
    : 0;
  const memRatio = host && host.memTotalGb > 0 ? host.memUsedGb / host.memTotalGb : 0;

  const p50 = state.latPercentiles?.p50 ?? 0;
  const visibleReqs = filterRequests(
    state.overviewRequests,
    state.overviewFilter,
    state.overviewErrorsOnly,
  ).slice(0, layout.visibleReqRows);

  const curveRows = renderDivergingCurve(
    visibleReqs.map((r) => formatDeltaP50(r.latency_ms, p50).pct),
    layout.curveCols,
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

  return (
    <box flexDirection="column" flexGrow={1} gap={1}>
      {/* Hero Split */}
      <box flexDirection={showTopLeft ? "row" : "column"} gap={showTopLeft ? 3 : 1}>
        {showTopLeft && (
          <box width={layout.leftCols} flexDirection="column">
            <SectionHeader
              index="00"
              title="COPILOT & HOST"
              right={`${host?.chip ?? "Host"} / ${host?.coresTotal ?? 0}c · ${state.copilotUser?.login ?? "—"}`}
            />
            <box flexDirection="row" justifyContent="space-between" marginTop={0}>
              <text>
                <span fg={THEME.fgDim}>MEM </span>
                <span fg={THEME.fg}>
                  <strong>{(memRatio * 100).toFixed(1)}%</strong>
                </span>
              </text>
              <SegmentedBar
                ratio={memRatio}
                slots={Math.max(12, Math.min(24, layout.leftCols - 32))}
              />
              <text fg={THEME.fgDim}>
                {host ? `${host.memUsedGb.toFixed(1)}/${host.memTotalGb.toFixed(0)}G` : "—"}
              </text>
            </box>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>LOAD</text>
              <text>
                <span fg={THEME.fgMuted}>1m </span>
                <span fg={THEME.fg}>{host?.load1.toFixed(2) ?? "—"} </span>
                <span fg={THEME.fgMuted}>5m </span>
                <span fg={THEME.fg}>{host?.load5.toFixed(2) ?? "—"} </span>
                <span fg={THEME.fgMuted}>15m </span>
                <span fg={THEME.fg}>{host?.load15.toFixed(2) ?? "—"}</span>
              </text>
            </box>
            <box flexDirection="row" justifyContent="space-between" alignItems="center">
              <text>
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
                label={state.overviewLeftChart === "cpu" ? "Host CPU" : "Proxy P50"}
                onClick={onToggleLeftChart}
              />
            </box>
            <box flexDirection="row" gap={1}>
              <box flexDirection="column" justifyContent="space-between" width={4}>
                <text fg={THEME.fgDim}>{state.overviewLeftChart === "cpu" ? "20%" : "6s"}</text>
                <text fg={THEME.fgDim}>0</text>
              </box>
              <BrailleCanvas rows={leftBraille} />
            </box>
            {coreSlice.length > 0 && (
              <box flexDirection="row" flexWrap="wrap" justifyContent="space-between">
                {coreSlice.map((pct, idx) => (
                  <text key={idx} fg={pct > 25 ? THEME.accent : THEME.fgDim}>
                    C{String(idx + 1).padStart(2, "0")} {String(pct).padStart(2, " ")}%{" "}
                  </text>
                ))}
              </box>
            )}
            <box
              flexDirection="column"
              border={["top"]}
              borderStyle="single"
              borderColor={THEME.track}
              marginTop={0}
            >
              <box flexDirection="row" justifyContent="space-between">
                <text>
                  <span fg={THEME.fgDim}>PREM </span>
                  <span fg={THEME.fg}>
                    <strong>{(quotaRatio * 100).toFixed(0)}%</strong>
                  </span>
                </text>
                <SegmentedBar
                  ratio={quotaRatio}
                  slots={Math.max(10, Math.min(20, layout.leftCols - 30))}
                  warnBelow={0.2}
                />
                <text fg={THEME.fgDim}>
                  {premiumQuota
                    ? premiumQuota.unlimited
                      ? "∞"
                      : `${premiumQuota.remaining}/${premiumQuota.entitlement}`
                    : "—"}
                </text>
              </box>
              <box flexDirection="row" justifyContent="space-between">
                <text>
                  <span fg={THEME.fgDim}>CHAT </span>
                  <span fg={THEME.accent}>∞</span>
                </text>
                <text fg={THEME.fgDim}>
                  {state.copilotUser?.copilot_plan ?? "—"} · rst{" "}
                  {state.copilotUser?.quota_reset_date ?? "—"}
                </text>
              </box>
            </box>
          </box>
        )}

        {/* Right Hero: 01 / TRAFFIC */}
        <box width={showTopLeft ? layout.rightCols : "100%"} flexDirection="column">
          <SectionHeader
            index="01"
            title="TRAFFIC"
            right={
              <box flexDirection="row" gap={1} alignItems="center">
                {(["requests", "tokens", "latency"] as const).map((m) => (
                  <box
                    key={m}
                    backgroundColor={state.trafficMetric === m ? THEME.surfaceSel : THEME.bg}
                    paddingX={1}
                    onMouseDown={() => onSelectTrafficMetric(m)}
                  >
                    <text fg={state.trafficMetric === m ? THEME.accent : THEME.fgMuted}>
                      {m.toUpperCase()}
                    </text>
                  </box>
                ))}
                <text fg={THEME.fgDim}>
                  Peak <strong fg={THEME.fg}>{peakLabel}</strong> / {rangeWin.binsLabel}
                </text>
              </box>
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
          <box flexDirection="row" gap={1}>
            <box flexDirection="column" justifyContent="space-between" width={5}>
              <text fg={THEME.fgDim}>{trafficYMax}</text>
              <text fg={THEME.fgDim}>0</text>
            </box>
            <BrailleCanvas rows={trafficBraille} />
          </box>
          <box flexDirection="row" justifyContent="space-between" paddingLeft={6}>
            {rangeWin.ticks.map((t) => (
              <text key={t} fg={THEME.fgMuted}>
                {t}
              </text>
            ))}
          </box>
        </box>
      </box>

      {/* Middle 5-Card Strip */}
      {layout.tier !== "compact" && (
        <box flexDirection="row" gap={2} width="100%">
          {/* 02 / PROTOCOL */}
          <box width={layout.stripCardWidths[0]} flexDirection="column">
            <SectionHeader
              index="02"
              title="PROTOCOL"
              right={`${state.copilotModels.length} cat`}
            />
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>Native</text>
              <SegmentedBar ratio={nativePct / 100} slots={10} />
              <text fg={THEME.fg}>{nativePct.toFixed(0)}%</text>
            </box>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>Translated</text>
              <SegmentedBar ratio={translatedPct / 100} slots={10} />
              <text fg={THEME.fg}>{translatedPct.toFixed(0)}%</text>
            </box>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>Stream</text>
              <SegmentedBar ratio={streamPct / 100} slots={10} />
              <text fg={THEME.fg}>{streamPct.toFixed(0)}%</text>
            </box>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgMuted}>Sync {formatCompact(sum?.sync_count ?? 0)}</text>
              <text fg={state.socks5?.bridgeStatus === "running" ? THEME.ok : THEME.fgMuted}>
                Bridge {bridgeLabel}
              </text>
            </box>
          </box>

          {/* 03 / LATENCY */}
          <box width={layout.stripCardWidths[1]} flexDirection="column">
            <SectionHeader index="03" title="LATENCY" />
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>TTFT P50</text>
              <text fg={THEME.fg}>{formatLatency(state.ttftPercentiles?.p50)}</text>
            </box>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>Total P50</text>
              <text fg={THEME.fg}>{formatLatency(state.latPercentiles?.p50)}</text>
            </box>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>Total P90</text>
              <text fg={THEME.fg}>{formatLatency(state.latPercentiles?.p90)}</text>
            </box>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>Total P99</text>
              <text fg={THEME.fg}>{formatLatency(state.latPercentiles?.p99)}</text>
            </box>
          </box>

          {/* 04 / USAGE */}
          <box width={layout.stripCardWidths[2]} flexDirection="column">
            <SectionHeader index="04" title="USAGE" />
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>Input</text>
              <text fg={THEME.fg}>{formatCompact(totalIn)}</text>
            </box>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>Cached</text>
              <text fg={THEME.fg}>{formatCompact(totalCache)}</text>
            </box>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>Output</text>
              <text fg={THEME.fg}>{formatCompact(totalOut)}</text>
            </box>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>Cache Hit</text>
              <text fg={THEME.accent}>{cacheHitPct.toFixed(1)}%</text>
            </box>
          </box>

          {/* 05 / CLIENTS */}
          <box width={layout.stripCardWidths[3]} flexDirection="column">
            <SectionHeader index="05" title="CLIENTS" />
            {topKeys.map((k) => {
              const label = k.account_name || k.key;
              return (
                <box
                  key={k.key}
                  flexDirection="row"
                  justifyContent="space-between"
                  onMouseDown={() => onJumpKey(k.key)}
                >
                  <text fg={THEME.fgDim}>{padTrunc(label, 12)}</text>
                  <SegmentedBar ratio={k.count / maxKeyCnt} slots={6} />
                  <text fg={THEME.fg}>{formatCompact(k.count)}</text>
                </box>
              );
            })}
          </box>

          {/* 06 / MODELS */}
          <box width={layout.stripCardWidths[4]} flexDirection="column">
            <SectionHeader index="06" title="MODELS" />
            {topModels.map((m) => (
              <box
                key={m.key}
                flexDirection="row"
                justifyContent="space-between"
                onMouseDown={() => onJumpModel(m.key)}
              >
                <text fg={THEME.fgDim}>{padTrunc(m.key, 17)}</text>
                <SegmentedBar ratio={m.count / maxModelCnt} slots={8} />
                <text fg={THEME.fg}>{formatCompact(m.count)}</text>
              </box>
            ))}
          </box>
        </box>
      )}

      {/* Bottom RAVEN LOG / Requests + Continuous Diverging Curve */}
      <box flexDirection="column" flexGrow={1}>
        <box
          flexDirection="row"
          justifyContent="space-between"
          alignItems="center"
          border={["bottom"]}
          borderStyle="single"
          borderColor={THEME.hairline}
        >
          <box flexDirection="row" gap={1} alignItems="center">
            <SolidPill label="RAVEN" />
            <text>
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
              <text fg={THEME.accent}>Filter: "{state.overviewFilter}"</text>
            )}
          </box>
          <text>
            <span fg={THEME.fgDim}>Active </span>
            <span fg={THEME.fg}>{inFlightCount} </span>
            <span fg={THEME.fgDim}>Showing </span>
            <span fg={THEME.fg}>1–{visibleReqs.length}</span>
            <span fg={THEME.fgDim}> / {totalReq.toLocaleString()}</span>
          </text>
        </box>

        {/* Table + Curve Header */}
        <box flexDirection="row" gap={2}>
          <box flexGrow={1}>
            <text fg={THEME.fgMuted} wrapMode="none">
              {padTrunc("TIME", 9)} {padTrunc("STAT", 5)} {padTrunc("MODEL", 22)}{" "}
              {padTrunc("KEY", 14)} {padTrunc("FMT", 6)} {padTrunc("TOKENS", 7, "right")}{" "}
              {padTrunc("TTFT", 6, "right")} {padTrunc("TOTAL", 7, "right")}{" "}
              {padTrunc("Δ P50", 8, "right")}
            </text>
          </box>
          <box width={layout.curveCols} flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim}>Faster</text>
            <text fg={THEME.fg}>0</text>
            <text fg={THEME.fgDim}>Slower</text>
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
                  flexDirection="row"
                  gap={2}
                  backgroundColor={bg}
                  onMouseDown={() => {
                    onSelectRequest(r.id);
                    onInspectRequest(r.id);
                  }}
                >
                  <box flexGrow={1} backgroundColor={bg}>
                    <text wrapMode="none" bg={bg}>
                      <span fg={THEME.fgDim}>{padTrunc(formatTimeHms(r.timestamp), 9)} </span>
                      <span fg={statFg}>{padTrunc(String(r.status_code), 5)} </span>
                      <span fg={THEME.fg}>{padTrunc(r.model, 22)} </span>
                      <span fg={THEME.fgDim}>{padTrunc(r.account_name, 14)} </span>
                      <span fg={THEME.fgMuted}>{padTrunc(r.client_format.slice(0, 5), 6)} </span>
                      <span fg={THEME.fgDim}>{padTrunc(formatCompact(tokens), 7, "right")} </span>
                      <span fg={THEME.fgMuted}>
                        {padTrunc(formatLatency(r.ttft_ms), 6, "right")}{" "}
                      </span>
                      <span fg={THEME.fg}>
                        {padTrunc(formatLatency(r.latency_ms), 7, "right")}{" "}
                      </span>
                      <span fg={delta.fg}>{padTrunc(delta.text, 8, "right")}</span>
                    </text>
                  </box>
                  <box width={layout.curveCols}>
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
