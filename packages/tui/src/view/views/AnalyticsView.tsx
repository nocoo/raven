/** @jsxImportSource @opentui/react */
import { renderBrailleAreaChart, renderDivergingCurve } from "../../viewmodel/braille.ts";
import {
  formatAge,
  formatCompact,
  formatDeltaP50,
  formatLatency,
  formatTimeHms,
  padTrunc,
} from "../../viewmodel/format.ts";
import {
  type AnalyticsSubTab,
  isPrivateOrLoopbackIP,
  type TuiState,
} from "../../viewmodel/store.ts";
import { computeLayoutMetrics, THEME } from "../../viewmodel/theme.ts";
import {
  BrailleCanvas,
  ChipButton,
  SectionHeader,
  SegmentedBar,
} from "../components/Primitives.tsx";

export function AnalyticsView({
  state,
  width,
  height,
  onSelectSubTab,
  onSelectModel,
  onSelectKey,
  onInspectRequest,
  onSelectRequest,
  onLookupIP,
  onEditKeyIP,
  onChangePage,
  onFilterRequestsByModel,
}: {
  state: TuiState;
  width: number;
  height: number;
  onSelectSubTab: (sub: AnalyticsSubTab) => void;
  onSelectModel: (model: string) => void;
  onSelectKey: (keyId: string) => void;
  onInspectRequest: (id: string) => void;
  onSelectRequest: (id: string) => void;
  onLookupIP: (ip: string) => void;
  onEditKeyIP: (keyId: string, name: string) => void;
  onChangePage: (delta: number) => void;
  onFilterRequestsByModel: (model: string) => void;
}) {
  const layout = computeLayoutMetrics(width, height);
  const waveValues = state.drillTimeseries.map((b) => b.count);
  const chartRows = renderBrailleAreaChart(
    waveValues,
    Math.max(32, Math.floor(layout.innerWidth * 0.36)),
    7,
    {
      minMax: 5,
    },
  );

  const subTabs: ReadonlyArray<[AnalyticsSubTab, string, string]> = [
    ["models", "m", "Models"],
    ["keys", "k", "API Keys"],
    ["requests", "a", "All Requests"],
  ];

  return (
    <box flexDirection="column" flexGrow={1} gap={1}>
      <box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        border={["bottom"]}
        borderStyle="single"
        borderColor={THEME.hairline}
      >
        <box flexDirection="row" gap={1}>
          {subTabs.map(([id, key, label]) => (
            <ChipButton
              key={id}
              label={`[${key}] ${label}`}
              tone={state.analyticsSubTab === id ? "primary" : "default"}
              onClick={() => onSelectSubTab(id)}
            />
          ))}
        </box>
        <text fg={THEME.fgDim}>Window: {state.timeRange.toUpperCase()}</text>
      </box>

      {state.analyticsSubTab === "models" && (
        <box flexDirection="row" gap={3} flexGrow={1}>
          <box flexGrow={3} flexDirection="column">
            <SectionHeader
              index="00"
              title="MODEL WORKLOAD"
              right={`${state.allModelsBreakdown.length} active models`}
            />
            <text fg={THEME.fgMuted} wrapMode="none">
              {padTrunc("MODEL", 24)} {padTrunc("REQS", 7, "right")} {padTrunc("SHARE", 12)}{" "}
              {padTrunc("TOKENS", 8, "right")} {padTrunc("P95", 7, "right")}{" "}
              {padTrunc("ERR", 5, "right")}
            </text>
            <scrollbox flexGrow={1} scrollY>
              {(() => {
                const maxCnt = Math.max(1, ...state.allModelsBreakdown.map((m) => m.count));
                return state.allModelsBreakdown.map((m) => {
                  const sel = state.selectedModelKey === m.key;
                  const bg = sel ? THEME.surfaceSel : THEME.bg;
                  return (
                    <box
                      key={m.key}
                      flexDirection="row"
                      gap={1}
                      backgroundColor={bg}
                      onMouseDown={() => onSelectModel(m.key)}
                    >
                      <text wrapMode="none" bg={bg}>
                        <span fg={THEME.fg}>{padTrunc(m.key, 24)} </span>
                        <span fg={THEME.fgDim}>
                          {padTrunc(formatCompact(m.count), 7, "right")}{" "}
                        </span>
                      </text>
                      <SegmentedBar ratio={m.count / maxCnt} slots={10} />
                      <text wrapMode="none" bg={bg}>
                        <span fg={THEME.fgDim}>
                          {" "}
                          {padTrunc(formatCompact(m.total_tokens), 8, "right")}{" "}
                        </span>
                        <span fg={THEME.fg}>
                          {padTrunc(formatLatency(m.p95_latency_ms), 7, "right")}{" "}
                        </span>
                        <span fg={m.error_count > 0 ? THEME.err : THEME.fgMuted}>
                          {padTrunc(String(m.error_count), 5, "right")}
                        </span>
                      </text>
                    </box>
                  );
                });
              })()}
            </scrollbox>
          </box>

          <box flexGrow={2} flexDirection="column" gap={1}>
            <SectionHeader
              index="01"
              title={(state.selectedModelKey ?? "SELECT MODEL").toUpperCase()}
              right={
                state.selectedModelKey ? (
                  <ChipButton
                    label="Inspect Reqs →"
                    onClick={() => onFilterRequestsByModel(state.selectedModelKey ?? "")}
                  />
                ) : undefined
              }
            />
            <BrailleCanvas rows={chartRows} />
            {(() => {
              const entry = state.allModelsBreakdown.find((m) => m.key === state.selectedModelKey);
              if (!entry) return null;
              const hitPct =
                entry.input_tokens > 0
                  ? Math.min(99.9, (entry.cache_read_tokens / entry.input_tokens) * 100)
                  : 0;
              const nativePct = entry.count > 0 ? (entry.native_count / entry.count) * 100 : 0;
              return (
                <box flexDirection="column">
                  <box flexDirection="row" justifyContent="space-between">
                    <text fg={THEME.fgDim}>Avg TTFT / Latency</text>
                    <text fg={THEME.fg}>
                      {formatLatency(entry.avg_ttft_ms)} / {formatLatency(entry.avg_latency_ms)}
                    </text>
                  </box>
                  <box flexDirection="row" justifyContent="space-between">
                    <text fg={THEME.fgDim}>Cache Hit / Native</text>
                    <text fg={THEME.accent}>
                      {hitPct.toFixed(1)}% / {nativePct.toFixed(0)}%
                    </text>
                  </box>
                </box>
              );
            })()}
          </box>
        </box>
      )}

      {state.analyticsSubTab === "keys" && (
        <box flexDirection="row" gap={3} flexGrow={1}>
          <box flexGrow={3} flexDirection="column">
            <SectionHeader
              index="00"
              title="KEY USAGE ANALYTICS"
              right={`${state.allKeysBreakdown.length} keys`}
            />
            <text fg={THEME.fgMuted} wrapMode="none">
              {padTrunc("KEY NAME", 20)} {padTrunc("REQS", 7, "right")} {padTrunc("ACTIVITY", 12)}{" "}
              {padTrunc("TOKENS", 8, "right")} {padTrunc("LAST", 8, "right")}
            </text>
            <scrollbox flexGrow={1} scrollY>
              {(() => {
                const maxCnt = Math.max(1, ...state.allKeysBreakdown.map((k) => k.count));
                return state.allKeysBreakdown.map((k) => {
                  const sel = state.selectedKeyId === k.key;
                  const bg = sel ? THEME.surfaceSel : THEME.bg;
                  const label = k.account_name || k.key;
                  return (
                    <box
                      key={k.key}
                      flexDirection="row"
                      gap={1}
                      backgroundColor={bg}
                      onMouseDown={() => onSelectKey(k.key)}
                    >
                      <text wrapMode="none" bg={bg}>
                        <span fg={THEME.fg}>{padTrunc(label, 20)} </span>
                        <span fg={THEME.fgDim}>
                          {padTrunc(formatCompact(k.count), 7, "right")}{" "}
                        </span>
                      </text>
                      <SegmentedBar ratio={k.count / maxCnt} slots={10} />
                      <text wrapMode="none" bg={bg}>
                        <span fg={THEME.fgDim}>
                          {" "}
                          {padTrunc(formatCompact(k.total_tokens), 8, "right")}{" "}
                        </span>
                        <span fg={THEME.fgMuted}>
                          {padTrunc(formatAge(k.last_seen), 8, "right")}
                        </span>
                      </text>
                    </box>
                  );
                });
              })()}
            </scrollbox>
          </box>

          <box flexGrow={2} flexDirection="column" gap={1}>
            <SectionHeader
              index="01"
              title="KEY IP ACTIVITY"
              right={
                state.selectedKeyId ? (
                  <ChipButton
                    label="[i] IP Policy"
                    onClick={() => {
                      const entry = state.allKeysBreakdown.find(
                        (k) => k.key === state.selectedKeyId,
                      );
                      onEditKeyIP(
                        state.selectedKeyId ?? "",
                        entry?.account_name ?? state.selectedKeyId ?? "",
                      );
                    }}
                  />
                ) : undefined
              }
            />
            <scrollbox height={10} scrollY>
              {state.keyIpBreakdown.length === 0 ? (
                <text fg={THEME.fgMuted}>No IP records in selected window.</text>
              ) : (
                state.keyIpBreakdown.map((ipEntry) => {
                  const ip = ipEntry.key || "unknown";
                  const geo = state.ipLocations[ip];
                  const isPriv = isPrivateOrLoopbackIP(ip);
                  return (
                    <box key={ip} flexDirection="row" justifyContent="space-between" gap={1}>
                      <text fg={THEME.fg}>{padTrunc(ip, 18)}</text>
                      <text fg={THEME.fgDim}>{ipEntry.count} hits</text>
                      {isPriv ? (
                        <text fg={THEME.fgMuted}>Local/Priv</text>
                      ) : geo?.location ? (
                        <text fg={THEME.accent}>
                          {padTrunc(
                            [geo.location.city, geo.location.country].filter(Boolean).join(", "),
                            20,
                          )}
                        </text>
                      ) : (
                        <ChipButton label="Locate" onClick={() => onLookupIP(ip)} />
                      )}
                    </box>
                  );
                })
              )}
            </scrollbox>
            <SectionHeader index="02" title="KEY THROUGHPUT" />
            <BrailleCanvas rows={chartRows} />
          </box>
        </box>
      )}

      {state.analyticsSubTab === "requests" && (
        <box flexDirection="column" flexGrow={1} gap={1}>
          <box flexDirection="row" justifyContent="space-between" alignItems="center">
            <text fg={THEME.fgDim}>
              {state.analyticsModelFilter ? `Model: ${state.analyticsModelFilter} · ` : ""}
              {state.analyticsKeyFilter ? `Key: ${state.analyticsKeyFilter} · ` : ""}
              Total {state.analyticsRequestsTotal.toLocaleString()} · Page {state.analyticsPage + 1}
            </text>
            <box flexDirection="row" gap={1}>
              <ChipButton label="Prev" onClick={() => onChangePage(-1)} />
              <ChipButton label="Next" onClick={() => onChangePage(1)} />
            </box>
          </box>
          <box flexDirection="row" gap={2}>
            <box flexGrow={1}>
              <text fg={THEME.fgMuted} wrapMode="none">
                {padTrunc("TIME", 9)} {padTrunc("STAT", 5)} {padTrunc("MODEL", 22)}{" "}
                {padTrunc("KEY", 14)} {padTrunc("TOKENS", 7, "right")}{" "}
                {padTrunc("TOTAL", 7, "right")} {padTrunc("Δ P50", 8, "right")}
              </text>
            </box>
            <box width={layout.curveCols} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.fgDim}>Faster</text>
              <text fg={THEME.fg}>0</text>
              <text fg={THEME.fgDim}>Slower</text>
            </box>
          </box>
          <scrollbox flexGrow={1} scrollY>
            {(() => {
              const p50 = state.latPercentiles?.p50 ?? 0;
              const curves = renderDivergingCurve(
                state.analyticsRequests.map((r) => formatDeltaP50(r.latency_ms, p50).pct),
                layout.curveCols,
              );
              return state.analyticsRequests.map((r, idx) => {
                const sel = state.selectedAnalyticsReqId === r.id;
                const bg = sel ? THEME.surfaceSel : THEME.bg;
                const d = formatDeltaP50(r.latency_ms, p50);
                const tokens = (r.input_tokens ?? 0) + (r.output_tokens ?? 0);
                const cRow = curves[idx] ?? [];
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
                        <span fg={r.status === "error" ? THEME.err : THEME.fgDim}>
                          {padTrunc(String(r.status_code), 5)}{" "}
                        </span>
                        <span fg={THEME.fg}>{padTrunc(r.model, 22)} </span>
                        <span fg={THEME.fgDim}>{padTrunc(r.account_name, 14)} </span>
                        <span fg={THEME.fgDim}>{padTrunc(formatCompact(tokens), 7, "right")} </span>
                        <span fg={THEME.fg}>
                          {padTrunc(formatLatency(r.latency_ms), 7, "right")}{" "}
                        </span>
                        <span fg={d.fg}>{padTrunc(d.text, 8, "right")}</span>
                      </text>
                    </box>
                    <box width={layout.curveCols}>
                      <text wrapMode="none">
                        {cRow.map((run, rIdx) => (
                          <span key={rIdx} fg={run.fg}>
                            {run.text}
                          </span>
                        ))}
                      </text>
                    </box>
                  </box>
                );
              });
            })()}
          </scrollbox>
        </box>
      )}
    </box>
  );
}
