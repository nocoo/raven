/** @jsxImportSource @opentui/react */
import { computeCopilotCatalogColumns } from "../../viewmodel/columns.ts";
import {
  formatAge,
  formatCompact,
  formatQuotaLabel,
  padTrunc,
  sortQuotaEntries,
} from "../../viewmodel/format.ts";
import { filterCopilotModels, isNewModel, type TuiState } from "../../viewmodel/store.ts";
import { THEME } from "../../viewmodel/theme.ts";
import { BigKpiStrip, ChipButton, SectionHeader, SegmentedBar } from "../components/Primitives.tsx";

export function CopilotView({
  state,
  width,
  now = Date.now(),
  onRefreshAccount,
  onRefreshCatalog,
  onSelectVendor,
  onSelectModel,
  onCopyModel,
}: {
  state: TuiState;
  width: number;
  now?: number;
  onRefreshAccount: () => void;
  onRefreshCatalog: () => void;
  onSelectVendor: (vendor: string) => void;
  onSelectModel: (id: string) => void;
  onCopyModel: (id: string) => void;
}) {
  const catCols = computeCopilotCatalogColumns(Math.max(60, width - 4));
  if (state.live?.runtime_mode === "edge") {
    return (
      <box flexDirection="column" flexGrow={1} gap={1} paddingTop={1}>
        <SectionHeader index="00" title="COPILOT" right="Edge-only mode" />
        <box border borderStyle="single" borderColor={THEME.accent} padding={1}>
          <text fg={THEME.fgDim}>
            Edge-only mode is active. Local GitHub Copilot authentication, quota, and catalog are
            disabled. Open tab [7] Edge to manage remote origins and aggregated models.
          </text>
        </box>
      </box>
    );
  }
  const user = state.copilotUser;
  const sentinel = state.sentinel;
  const counters = sentinel?.counters;

  const vendors = ["all", ...new Set(state.copilotModels.map((m) => m.vendor ?? "Unknown"))];
  const filteredModels = filterCopilotModels(
    state.copilotModels,
    state.copilotVendorFilter,
    state.copilotSearch,
    now,
  );
  const newCount = state.copilotModels.filter((m) => isNewModel(m.first_seen_at, now)).length;
  const maxCtx = state.copilotModels.reduce(
    (mx, m) => Math.max(mx, m.capabilities?.limits?.max_context_window_tokens ?? 0),
    0,
  );
  const pickerCount = state.copilotModels.filter((m) => m.model_picker_enabled).length;
  const previewCount = state.copilotModels.filter((m) => Boolean(m.preview_state)).length;

  const inCooldown = (sentinel?.cooldownRemainingMs ?? 0) > 0;
  const total401 = counters
    ? counters.llm401TokenExpired + counters.llm401Other + counters.cacheModels401
    : 0;

  const quotaEntries = sortQuotaEntries(Object.entries(user?.quota_snapshots ?? {}));

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0} gap={1}>
      <box flexShrink={0} flexDirection="row" gap={3}>
        {/* 00 / ACCOUNT & QUOTA */}
        <box flexGrow={3} flexBasis={0} minWidth={0} flexShrink={0} flexDirection="column">
          <SectionHeader
            index="00"
            title="ACCOUNT & QUOTA"
            right={<ChipButton label="[r] Refresh Account" onClick={onRefreshAccount} />}
          />
          <box flexShrink={0} flexDirection="row" justifyContent="space-between">
            <text wrapMode="none">
              <span fg={THEME.fgDim}>Account </span>
              <span fg={THEME.accent}>
                <strong>{user?.login ?? "—"}</strong>
              </span>
              <span fg={THEME.fgMuted}> · </span>
              <span fg={THEME.fg}>{user?.copilot_plan ?? "—"}</span>
            </text>
            <text wrapMode="none">
              <span fg={THEME.fgDim}>Reset </span>
              <span fg={THEME.fg}>{user?.quota_reset_date ?? "—"}</span>
            </text>
          </box>
          <box flexShrink={0} flexDirection="column">
            {quotaEntries.map(([k, q]) => {
              const ratio = q.unlimited ? 1 : q.percent_remaining / 100;
              const quotaLabel = q.unlimited
                ? "∞ Unlimited"
                : `${q.remaining}/${q.entitlement} (${q.percent_remaining.toFixed(1)}%)`;
              return (
                <box key={k} flexShrink={0} flexDirection="row" justifyContent="space-between">
                  <text fg={THEME.fgDim} wrapMode="none">
                    {padTrunc(formatQuotaLabel(k), 14)}
                  </text>
                  <box flexShrink={0} flexDirection="row" gap={1}>
                    <SegmentedBar ratio={ratio} slots={20} warnBelow={0.2} />
                    <text fg={THEME.fg} wrapMode="none">
                      {padTrunc(quotaLabel, 18, "right")}
                    </text>
                  </box>
                </box>
              );
            })}
          </box>
          <box flexShrink={0} flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim} wrapMode="none">
              Features
            </text>
            <text wrapMode="none">
              <span fg={user?.chat_enabled ? THEME.ok : THEME.fgMuted}>
                {user?.chat_enabled ? "● Chat ON" : "○ Chat OFF"}
              </span>
              <span fg={THEME.fgMuted}>{"  ·  "}</span>
              <span fg={user?.is_mcp_enabled ? THEME.ok : THEME.fgMuted}>
                {user?.is_mcp_enabled ? "● MCP ON" : "○ MCP OFF"}
              </span>
              <span fg={THEME.fgMuted}>{"  ·  "}</span>
              <span fg={user?.copilotignore_enabled ? THEME.ok : THEME.fgMuted}>
                {user?.copilotignore_enabled ? "● Ignore ON" : "○ Ignore OFF"}
              </span>
            </text>
          </box>
        </box>

        {/* 01 / TOKEN SENTINEL */}
        <box flexGrow={2} flexBasis={0} minWidth={0} flexShrink={0} flexDirection="column">
          <SectionHeader
            index="01"
            title="TOKEN SENTINEL"
            right={
              <text fg={inCooldown ? THEME.warn : THEME.ok} wrapMode="none">
                <strong>
                  {inCooldown
                    ? `COOLDOWN ${Math.ceil((sentinel?.cooldownRemainingMs ?? 0) / 1000)}s`
                    : sentinel?.active
                      ? "STEADY"
                      : "IDLE"}
                </strong>
              </text>
            }
          />
          {inCooldown && (
            <box flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={THEME.warn} wrapMode="none">
                Backoff
              </text>
              <SegmentedBar
                ratio={(sentinel?.cooldownRemainingMs ?? 0) / 300_000}
                slots={20}
                warnBelow={1}
              />
            </box>
          )}
          <box flexShrink={0} flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim} wrapMode="none">
              Last Refresh
            </text>
            <text fg={THEME.fg} wrapMode="none">
              {formatAge(sentinel?.lastSuccessAt)}
            </text>
          </box>
          <box flexShrink={0} flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim} wrapMode="none">
              Tokens Updated
            </text>
            <text fg={THEME.fg} wrapMode="none">
              {counters?.refreshSucceededTokenUpdated ?? 0}
            </text>
          </box>
          <box flexShrink={0} flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim} wrapMode="none">
              401 Handled / Failures
            </text>
            <text wrapMode="none">
              <span fg={THEME.fg}>{total401} / </span>
              <span fg={(counters?.refreshFailed ?? 0) > 0 ? THEME.err : THEME.ok}>
                {counters?.refreshFailed ?? 0}
              </span>
            </text>
          </box>
          <box flexShrink={0} flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim} wrapMode="none">
              Upstream Refresh Calls
            </text>
            <text fg={THEME.fg} wrapMode="none">
              {counters?.refreshUpstreamCalls ?? 0}
            </text>
          </box>
        </box>
      </box>

      {/* 02 / COPILOT MODEL CATALOG */}
      <box flexDirection="column" flexGrow={1} minHeight={0}>
        <SectionHeader
          index="02"
          title="COPILOT MODEL CATALOG"
          right={
            <box flexShrink={0} flexDirection="row" gap={1} alignItems="center">
              {vendors.map((v) => (
                <ChipButton
                  key={v}
                  label={v === "all" ? "All" : v}
                  active={state.copilotVendorFilter === v}
                  onClick={() => onSelectVendor(v)}
                />
              ))}
              <ChipButton label="[f] Refresh" tone="primary" onClick={onRefreshCatalog} />
            </box>
          }
        />
        <BigKpiStrip
          items={[
            {
              label: "MODELS",
              value:
                newCount > 0
                  ? `${state.copilotModels.length} (+${newCount} NEW)`
                  : String(state.copilotModels.length),
              ...(newCount > 0 ? { fg: THEME.warn } : {}),
            },
            { label: "VENDORS", value: String(Math.max(0, vendors.length - 1)) },
            { label: "MAX CONTEXT", value: maxCtx > 0 ? formatCompact(maxCtx) : "—" },
            { label: "PICKER / PREV", value: `${pickerCount}/${previewCount}` },
          ]}
        />
        {state.copilotSearch && (
          <box flexShrink={0}>
            <text fg={THEME.accent} wrapMode="none">
              Search: "{state.copilotSearch}" ({filteredModels.length})
            </text>
          </box>
        )}
        <box flexShrink={0} marginTop={1}>
          <text fg={THEME.fgMuted} wrapMode="none">
            {padTrunc("MODEL ID", catCols.idCols)}{" "}
            {catCols.showName ? `${padTrunc("NAME", catCols.nameCols)} ` : ""}
            {padTrunc("VENDOR", catCols.vendorCols)}{" "}
            {catCols.showType ? `${padTrunc("TYPE", 10)} ` : ""}
            {padTrunc("CONTEXT", 10, "right")}{" "}
            {catCols.showMaxOut ? `${padTrunc("MAX OUT", 9, "right")} ` : ""}
            {catCols.showPick ? `${padTrunc("PICK", 5)} ` : ""}
            {padTrunc("STATE", 12)}
          </text>
        </box>
        <scrollbox flexGrow={1} scrollY>
          {filteredModels.map((m) => {
            const sel = state.selectedCopilotModelId === m.id;
            const bg = sel ? THEME.surfaceSel : THEME.bg;
            return (
              <box
                key={m.id}
                flexShrink={0}
                backgroundColor={bg}
                onMouseDown={() => {
                  onSelectModel(m.id);
                  onCopyModel(m.id);
                }}
              >
                <text wrapMode="none" bg={bg}>
                  {isNewModel(m.first_seen_at, now) ? (
                    <>
                      <span bg={THEME.warn} fg={THEME.bg}>
                        <strong> NEW </strong>
                      </span>
                      <span fg={THEME.accent}>
                        {" "}
                        {padTrunc(m.id, Math.max(8, catCols.idCols - 6))}{" "}
                      </span>
                    </>
                  ) : (
                    <span fg={THEME.accent}>{padTrunc(m.id, catCols.idCols)} </span>
                  )}
                  {catCols.showName && (
                    <span fg={THEME.fg}>{padTrunc(m.name ?? "—", catCols.nameCols)} </span>
                  )}
                  <span fg={THEME.fgDim}>{padTrunc(m.vendor ?? "—", catCols.vendorCols)} </span>
                  {catCols.showType && (
                    <span fg={THEME.fgMuted}>{padTrunc(m.capabilities?.type ?? "—", 10)} </span>
                  )}
                  <span fg={THEME.fg}>
                    {padTrunc(
                      m.capabilities?.limits?.max_context_window_tokens?.toLocaleString() ?? "—",
                      10,
                      "right",
                    )}{" "}
                  </span>
                  {catCols.showMaxOut && (
                    <span fg={THEME.fgDim}>
                      {padTrunc(
                        m.capabilities?.limits?.max_output_tokens?.toLocaleString() ?? "—",
                        9,
                        "right",
                      )}{" "}
                    </span>
                  )}
                  {catCols.showPick && (
                    <span fg={m.model_picker_enabled ? THEME.ok : THEME.fgMuted}>
                      {padTrunc(m.model_picker_enabled ? "Yes" : "No", 5)}{" "}
                    </span>
                  )}
                  <span fg={m.preview_state ? THEME.accent : THEME.fgMuted}>
                    {padTrunc(m.preview_state ?? "ga", 12)}
                  </span>
                </text>
              </box>
            );
          })}
        </scrollbox>
      </box>
    </box>
  );
}
