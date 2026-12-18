/** @jsxImportSource @opentui/react */
import { renderBrailleAreaChart, renderDivergingCurve } from "../../viewmodel/braille.ts";
import {
  computeAnalyticsKeysColumns,
  computeAnalyticsLayout,
  computeAnalyticsModelsColumns,
  computeAnalyticsReqColumns,
} from "../../viewmodel/columns.ts";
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
  const aLayout = computeAnalyticsLayout(layout.innerWidth);
  const modelsCols = computeAnalyticsModelsColumns(aLayout.splitTableCols);
  const keysCols = computeAnalyticsKeysColumns(aLayout.splitTableCols);
  const reqCols = computeAnalyticsReqColumns(
    Math.max(48, layout.innerWidth - layout.curveCols - 2),
  );
  const waveValues = state.drillTimeseries.map((b) => b.count);
  const chartRows = aLayout.showSide
    ? renderBrailleAreaChart(waveValues, aLayout.sideCols, 7, { minMax: 5 })
    : [];

  const subTabs: ReadonlyArray<[AnalyticsSubTab, string, string]> = [
    ["models", "m", "Models"],
    ["keys", "k", "API Keys"],
    ["requests", "a", "All Requests"],
  ];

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
        <box flexShrink={0} flexDirection="row" gap={1}>
          {subTabs.map(([id, key, label]) => (
            <ChipButton
              key={id}
              label={`[${key}] ${label}`}
              tone={state.analyticsSubTab === id ? "primary" : "default"}
              onClick={() => onSelectSubTab(id)}
            />
          ))}
        </box>
        <text fg={THEME.fgDim} wrapMode="none">
          Window: {state.timeRange.toUpperCase()}
        </text>
      </box>

      {state.analyticsSubTab === "models" && (
        <box flexDirection="row" gap={aLayout.showSide ? 3 : 0} flexGrow={1} minHeight={0}>
          <box flexGrow={1} flexBasis={0} minWidth={0} flexDirection="column" minHeight={0}>
            <SectionHeader
              index="00"
              title="MODEL WORKLOAD"
              right={`${state.allModelsBreakdown.length} active models`}
            />
            <box flexShrink={0}>
              <text fg={THEME.fgMuted} wrapMode="none">
                {padTrunc("MODEL", modelsCols.modelCols)} {padTrunc("REQS", 7, "right")}
                {modelsCols.showShare ? ` ${padTrunc("SHARE", modelsCols.barSlots)}` : ""}
                {modelsCols.showTokens ? ` ${padTrunc("TOKENS", 8, "right")}` : ""}
                {modelsCols.showP95 ? ` ${padTrunc("P95", 7, "right")}` : ""}{" "}
                {padTrunc("ERR", 5, "right")}
              </text>
            </box>
            <scrollbox flexGrow={1} scrollY>
              {(() => {
                const maxCnt = Math.max(1, ...state.allModelsBreakdown.map((m) => m.count));
                return state.allModelsBreakdown.map((m) => {
                  const sel = state.selectedModelKey === m.key;
                  const bg = sel ? THEME.surfaceSel : THEME.bg;
                  return (
                    <box
                      key={m.key}
                      flexShrink={0}
                      flexDirection="row"
                      gap={0}
                      backgroundColor={bg}
                      onMouseDown={() => onSelectModel(m.key)}
                    >
                      <text wrapMode="none" bg={bg}>
                        <span fg={THEME.fg}>{padTrunc(m.key, modelsCols.modelCols)} </span>
                        <span fg={THEME.fgDim}>
                          {padTrunc(formatCompact(m.count), 7, "right")}
                          {modelsCols.showShare ? " " : ""}
                        </span>
                      </text>
                      {modelsCols.showShare && (
                        <SegmentedBar ratio={m.count / maxCnt} slots={modelsCols.barSlots} />
                      )}
                      <text wrapMode="none" bg={bg}>
                        {modelsCols.showTokens && (
                          <span fg={THEME.fgDim}>
                            {" "}
                            {padTrunc(formatCompact(m.total_tokens), 8, "right")}
                          </span>
                        )}
                        {modelsCols.showP95 && (
                          <span fg={THEME.fg}>
                            {" "}
                            {padTrunc(formatLatency(m.p95_latency_ms), 7, "right")}
                          </span>
                        )}
                        <span fg={m.error_count > 0 ? THEME.err : THEME.fgMuted}>
                          {" "}
                          {padTrunc(String(m.error_count), 5, "right")}
                        </span>
                      </text>
                    </box>
                  );
                });
              })()}
            </scrollbox>
          </box>

          {aLayout.showSide && (
            <box
              width={aLayout.sideCols}
              flexShrink={0}
              flexDirection="column"
              gap={1}
              minHeight={0}
            >
              <SectionHeader
                index="01"
                title={padTrunc(
                  (state.selectedModelKey ?? "SELECT MODEL").toUpperCase(),
                  Math.max(10, aLayout.sideCols - 22),
                ).trimEnd()}
                right={
                  state.selectedModelKey ? (
                    <ChipButton
                      label="Inspect Reqs →"
                      onClick={() => onFilterRequestsByModel(state.selectedModelKey ?? "")}
                    />
                  ) : undefined
                }
              />
              <box flexShrink={0}>
                <BrailleCanvas rows={chartRows} />
              </box>
              {(() => {
                const entry = state.allModelsBreakdown.find(
                  (m) => m.key === state.selectedModelKey,
                );
                if (!entry) return null;
                const hitPct =
                  entry.input_tokens > 0
                    ? Math.min(99.9, (entry.cache_read_tokens / entry.input_tokens) * 100)
                    : 0;
                const nativePct = entry.count > 0 ? (entry.native_count / entry.count) * 100 : 0;
                return (
                  <box flexShrink={0} flexDirection="column">
                    <box flexShrink={0} flexDirection="row" justifyContent="space-between">
                      <text fg={THEME.fgDim} wrapMode="none">
                        Avg TTFT / Latency
                      </text>
                      <text fg={THEME.fg} wrapMode="none">
                        {formatLatency(entry.avg_ttft_ms)} / {formatLatency(entry.avg_latency_ms)}
                      </text>
                    </box>
                    <box flexShrink={0} flexDirection="row" justifyContent="space-between">
                      <text fg={THEME.fgDim} wrapMode="none">
                        Cache Hit / Native
                      </text>
                      <text fg={THEME.accent} wrapMode="none">
                        {hitPct.toFixed(1)}% / {nativePct.toFixed(0)}%
                      </text>
                    </box>
                  </box>
                );
              })()}
            </box>
          )}
        </box>
      )}

      {state.analyticsSubTab === "keys" && (
        <box flexDirection="row" gap={aLayout.showSide ? 3 : 0} flexGrow={1} minHeight={0}>
          <box flexGrow={1} flexBasis={0} minWidth={0} flexDirection="column" minHeight={0}>
            <SectionHeader
              index="00"
              title="KEY USAGE ANALYTICS"
              right={`${state.allKeysBreakdown.length} keys`}
            />
            <box flexShrink={0}>
              <text fg={THEME.fgMuted} wrapMode="none">
                {padTrunc("KEY NAME", keysCols.keyCols)} {padTrunc("REQS", 7, "right")}
                {keysCols.showActivity ? ` ${padTrunc("ACTIVITY", keysCols.barSlots)}` : ""}
                {keysCols.showTokens ? ` ${padTrunc("TOKENS", 8, "right")}` : ""}
                {keysCols.showLast ? ` ${padTrunc("LAST", 8, "right")}` : ""}
              </text>
            </box>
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
                      flexShrink={0}
                      flexDirection="row"
                      gap={0}
                      backgroundColor={bg}
                      onMouseDown={() => onSelectKey(k.key)}
                    >
                      <text wrapMode="none" bg={bg}>
                        <span fg={THEME.fg}>{padTrunc(label, keysCols.keyCols)} </span>
                        <span fg={THEME.fgDim}>
                          {padTrunc(formatCompact(k.count), 7, "right")}
                          {keysCols.showActivity ? " " : ""}
                        </span>
                      </text>
                      {keysCols.showActivity && (
                        <SegmentedBar ratio={k.count / maxCnt} slots={keysCols.barSlots} />
                      )}
                      {(keysCols.showTokens || keysCols.showLast) && (
                        <text wrapMode="none" bg={bg}>
                          {keysCols.showTokens && (
                            <span fg={THEME.fgDim}>
                              {" "}
                              {padTrunc(formatCompact(k.total_tokens), 8, "right")}
                            </span>
                          )}
                          {keysCols.showLast && (
                            <span fg={THEME.fgMuted}>
                              {" "}
                              {padTrunc(formatAge(k.last_seen), 8, "right")}
                            </span>
                          )}
                        </text>
                      )}
                    </box>
                  );
                });
              })()}
            </scrollbox>
          </box>

          {aLayout.showSide && (
            <box
              width={aLayout.sideCols}
              flexShrink={0}
              flexDirection="column"
              gap={1}
              minHeight={0}
            >
              <box flexDirection="column" flexGrow={1} minHeight={0}>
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
                <scrollbox flexGrow={1} scrollY>
                  {state.keyIpBreakdown.length === 0 ? (
                    <text fg={THEME.fgMuted}>No IP records in selected window.</text>
                  ) : (
                    state.keyIpBreakdown.map((ipEntry) => {
                      const ip = ipEntry.key || "unknown";
                      const geo = state.ipLocations[ip];
                      const isPriv = isPrivateOrLoopbackIP(ip);
                      return (
                        <box
                          key={ip}
                          flexShrink={0}
                          flexDirection="row"
                          justifyContent="space-between"
                          gap={1}
                        >
                          <text fg={THEME.fg} wrapMode="none">
                            {padTrunc(ip, 16)}
                          </text>
                          <text fg={THEME.fgDim} wrapMode="none">
                            {ipEntry.count} hits
                          </text>
                          {isPriv ? (
                            <text fg={THEME.fgMuted} wrapMode="none">
                              Local/Priv
                            </text>
                          ) : geo?.location ? (
                            <text fg={THEME.accent} wrapMode="none">
                              {padTrunc(
                                [geo.location.city, geo.location.country]
                                  .filter(Boolean)
                                  .join(", "),
                                18,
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
              </box>
              <box flexShrink={0} flexDirection="column">
                <SectionHeader index="02" title="KEY THROUGHPUT" />
                <BrailleCanvas rows={chartRows} />
              </box>
            </box>
          )}
        </box>
      )}

      {state.analyticsSubTab === "requests" && (
        <box flexDirection="column" flexGrow={1} minHeight={0}>
          <box
            flexShrink={0}
            flexDirection="row"
            justifyContent="space-between"
            alignItems="center"
            marginBottom={1}
          >
            <text fg={THEME.fgDim} wrapMode="none">
              {state.analyticsModelFilter ? `Model: ${state.analyticsModelFilter} · ` : ""}
              {state.analyticsKeyFilter ? `Key: ${state.analyticsKeyFilter} · ` : ""}
              Total {state.analyticsRequestsTotal.toLocaleString()} · Page {state.analyticsPage + 1}
            </text>
            <box flexShrink={0} flexDirection="row" gap={1}>
              <ChipButton label="Prev" onClick={() => onChangePage(-1)} />
              <ChipButton label="Next" onClick={() => onChangePage(1)} />
            </box>
          </box>
          <box flexShrink={0} flexDirection="row" gap={2}>
            <box flexGrow={1} flexBasis={0} minWidth={0} overflow="hidden">
              <text fg={THEME.fgMuted} wrapMode="none">
                {padTrunc("TIME", 9)} {padTrunc("STAT", 5)} {padTrunc("MODEL", reqCols.modelCols)}{" "}
                {reqCols.showKey ? `${padTrunc("KEY", reqCols.keyCols)} ` : ""}
                {reqCols.showTokens ? `${padTrunc("TOKENS", 7, "right")} ` : ""}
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
                        <span fg={r.status === "error" ? THEME.err : THEME.fgDim}>
                          {padTrunc(String(r.status_code), 5)}{" "}
                        </span>
                        <span fg={THEME.fg}>{padTrunc(r.model, reqCols.modelCols)} </span>
                        {reqCols.showKey && (
                          <span fg={THEME.fgDim}>{padTrunc(r.account_name, reqCols.keyCols)} </span>
                        )}
                        {reqCols.showTokens && (
                          <span fg={THEME.fgDim}>
                            {padTrunc(formatCompact(tokens), 7, "right")}{" "}
                          </span>
                        )}
                        <span fg={THEME.fg}>
                          {padTrunc(formatLatency(r.latency_ms), 7, "right")}{" "}
                        </span>
                        <span fg={d.fg}>{padTrunc(d.text, 8, "right")}</span>
                      </text>
                    </box>
                    <box width={layout.curveCols} flexShrink={0}>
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
