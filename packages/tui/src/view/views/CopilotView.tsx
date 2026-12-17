/** @jsxImportSource @opentui/react */
import { formatAge, formatCompact, padTrunc } from "../../viewmodel/format.ts";
import { filterCopilotModels, type TuiState } from "../../viewmodel/store.ts";
import { THEME } from "../../viewmodel/theme.ts";
import { BigKpiStrip, ChipButton, SectionHeader, SegmentedBar } from "../components/Primitives.tsx";

export function CopilotView({
  state,
  onRefreshAccount,
  onRefreshCatalog,
  onSelectVendor,
  onSelectModel,
  onCopyModel,
}: {
  state: TuiState;
  onRefreshAccount: () => void;
  onRefreshCatalog: () => void;
  onSelectVendor: (vendor: string) => void;
  onSelectModel: (id: string) => void;
  onCopyModel: (id: string) => void;
}) {
  const user = state.copilotUser;
  const sentinel = state.sentinel;
  const counters = sentinel?.counters;

  const vendors = ["all", ...new Set(state.copilotModels.map((m) => m.vendor ?? "Unknown"))];
  const filteredModels = filterCopilotModels(
    state.copilotModels,
    state.copilotVendorFilter,
    state.copilotSearch,
  );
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

  return (
    <box flexDirection="column" flexGrow={1} gap={1}>
      <box flexDirection="row" gap={3}>
        {/* 00 / ACCOUNT & QUOTA */}
        <box flexGrow={1} flexDirection="column">
          <SectionHeader
            index="00"
            title="ACCOUNT & QUOTA"
            right={<ChipButton label="[r] Refresh Account" onClick={onRefreshAccount} />}
          />
          <box flexDirection="row" justifyContent="space-between">
            <text>
              <span fg={THEME.fgDim}>Login </span>
              <span fg={THEME.accent}>
                <strong>{user?.login ?? "—"}</strong>
              </span>
            </text>
            <text>
              <span fg={THEME.fgDim}>Plan </span>
              <span fg={THEME.fg}>{user?.copilot_plan ?? "—"}</span>
            </text>
            <text>
              <span fg={THEME.fgDim}>Reset </span>
              <span fg={THEME.fg}>{user?.quota_reset_date ?? "—"}</span>
            </text>
          </box>
          <box flexDirection="column" marginTop={0}>
            {Object.entries(user?.quota_snapshots ?? {}).map(([k, q]) => {
              const ratio = q.unlimited ? 1 : q.percent_remaining / 100;
              const quotaLabel = q.unlimited
                ? "∞ Unlimited"
                : `${q.remaining}/${q.entitlement} (${q.percent_remaining.toFixed(1)}%)`;
              return (
                <box key={k} flexShrink={0} flexDirection="row" justifyContent="space-between">
                  <text fg={THEME.fgDim} wrapMode="none">
                    {padTrunc(k, 22)}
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
          <box flexDirection="row" gap={1} marginTop={0}>
            <text fg={user?.chat_enabled ? THEME.ok : THEME.fgMuted}>
              [Chat:{user?.chat_enabled ? "ON" : "OFF"}]
            </text>
            <text fg={user?.is_mcp_enabled ? THEME.ok : THEME.fgMuted}>
              [MCP:{user?.is_mcp_enabled ? "ON" : "OFF"}]
            </text>
            <text fg={user?.copilotignore_enabled ? THEME.ok : THEME.fgMuted}>
              [Ignore:{user?.copilotignore_enabled ? "ON" : "OFF"}]
            </text>
          </box>
        </box>

        {/* 01 / TOKEN SENTINEL */}
        <box flexGrow={1} flexDirection="column">
          <SectionHeader
            index="01"
            title="TOKEN SENTINEL"
            right={
              <text fg={inCooldown ? THEME.warn : THEME.ok}>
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
            <box flexDirection="row" justifyContent="space-between">
              <text fg={THEME.warn}>Backoff</text>
              <SegmentedBar
                ratio={(sentinel?.cooldownRemainingMs ?? 0) / 300_000}
                slots={26}
                warnBelow={1}
              />
            </box>
          )}
          <box flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim}>Last Refresh</text>
            <text fg={THEME.fg}>{formatAge(sentinel?.lastSuccessAt)}</text>
          </box>
          <box flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim}>Tokens Updated</text>
            <text fg={THEME.fg}>{counters?.refreshSucceededTokenUpdated ?? 0}</text>
          </box>
          <box flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim}>401 Handled / Failures</text>
            <text>
              <span fg={THEME.fg}>{total401} / </span>
              <span fg={(counters?.refreshFailed ?? 0) > 0 ? THEME.err : THEME.ok}>
                {counters?.refreshFailed ?? 0}
              </span>
            </text>
          </box>
          <box flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim}>Upstream Refresh Calls</text>
            <text fg={THEME.fg}>{counters?.refreshUpstreamCalls ?? 0}</text>
          </box>
        </box>
      </box>

      {/* 02 / COPILOT MODEL CATALOG */}
      <box flexDirection="column" flexGrow={1}>
        <SectionHeader
          index="02"
          title="COPILOT MODEL CATALOG"
          right={
            <box flexDirection="row" gap={1} alignItems="center">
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
            { label: "MODELS", value: String(state.copilotModels.length) },
            { label: "VENDORS", value: String(Math.max(0, vendors.length - 1)) },
            { label: "MAX CONTEXT", value: maxCtx > 0 ? formatCompact(maxCtx) : "—" },
            { label: "PICKER / PREV", value: `${pickerCount}/${previewCount}` },
          ]}
        />
        {state.copilotSearch && (
          <text fg={THEME.accent}>
            Search: "{state.copilotSearch}" ({filteredModels.length})
          </text>
        )}
        <text fg={THEME.fgMuted} wrapMode="none">
          {padTrunc("MODEL ID", 28)} {padTrunc("NAME", 24)} {padTrunc("VENDOR", 12)}{" "}
          {padTrunc("TYPE", 12)} {padTrunc("CONTEXT", 10, "right")}{" "}
          {padTrunc("MAX OUT", 9, "right")} {padTrunc("PICK", 5)} {padTrunc("STATE", 14)}
        </text>
        <scrollbox flexGrow={1} scrollY>
          {filteredModels.map((m) => {
            const sel = state.selectedCopilotModelId === m.id;
            const bg = sel ? THEME.surfaceSel : THEME.bg;
            return (
              <box
                key={m.id}
                backgroundColor={bg}
                onMouseDown={() => {
                  onSelectModel(m.id);
                  onCopyModel(m.id);
                }}
              >
                <text wrapMode="none" bg={bg}>
                  <span fg={THEME.accent}>{padTrunc(m.id, 28)} </span>
                  <span fg={THEME.fg}>{padTrunc(m.name ?? "—", 24)} </span>
                  <span fg={THEME.fgDim}>{padTrunc(m.vendor ?? "—", 12)} </span>
                  <span fg={THEME.fgMuted}>{padTrunc(m.capabilities?.type ?? "—", 12)} </span>
                  <span fg={THEME.fg}>
                    {padTrunc(
                      m.capabilities?.limits?.max_context_window_tokens?.toLocaleString() ?? "—",
                      10,
                      "right",
                    )}{" "}
                  </span>
                  <span fg={THEME.fgDim}>
                    {padTrunc(
                      m.capabilities?.limits?.max_output_tokens?.toLocaleString() ?? "—",
                      9,
                      "right",
                    )}{" "}
                  </span>
                  <span fg={m.model_picker_enabled ? THEME.ok : THEME.fgMuted}>
                    {padTrunc(m.model_picker_enabled ? "Yes" : "No", 5)}{" "}
                  </span>
                  <span fg={m.preview_state ? THEME.accent : THEME.fgMuted}>
                    {padTrunc(m.preview_state ?? "ga", 14)}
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
