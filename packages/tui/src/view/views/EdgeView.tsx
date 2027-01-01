/** @jsxImportSource @opentui/react */
import type { EdgeOriginStatus } from "../../model/types.ts";
import { formatCompact, formatLatency, padTrunc } from "../../viewmodel/format.ts";
import type { EdgeSubTab, TuiState } from "../../viewmodel/store.ts";
import { THEME } from "../../viewmodel/theme.ts";
import { ChipButton, SectionHeader } from "../components/Primitives.tsx";

function stateTone(state: EdgeOriginStatus["state"]): string {
  if (state === "ready") return THEME.ok;
  if (state === "cooling") return THEME.warn;
  if (state === "error") return THEME.err;
  return THEME.fgMuted;
}

export function EdgeView({
  state,
  width,
  onSelectSubTab,
  onSelectOrigin,
  onSelectGroup,
  onCycleStrategy,
  onMoveOrigin,
  onToggleOrigin,
  onProbeOrigin,
  onResetOrigin,
  onReconnectLocal,
  onOpenAddOrigin,
  onOpenEditOrigin,
  onDeleteOrigin,
  onOpenConfig,
  onRefreshModels,
  onOpenAddGroup,
  onOpenEditGroup,
  onToggleGroup,
  onDeleteGroup,
  onClearSessions,
}: {
  state: TuiState;
  width: number;
  onSelectSubTab: (sub: EdgeSubTab) => void;
  onSelectOrigin: (id: string) => void;
  onSelectGroup: (id: string) => void;
  onCycleStrategy: () => void;
  onMoveOrigin: (id: string, dir: -1 | 1) => void;
  onToggleOrigin: (id: string, enabled: boolean) => void;
  onProbeOrigin: (id: string) => void;
  onResetOrigin: (id: string) => void;
  onReconnectLocal: () => void;
  onOpenAddOrigin: () => void;
  onOpenEditOrigin: (id: string) => void;
  onDeleteOrigin: (id: string, name: string) => void;
  onOpenConfig: () => void;
  onRefreshModels: () => void;
  onOpenAddGroup: () => void;
  onOpenEditGroup: (id: string) => void;
  onToggleGroup: (id: string, enabled: boolean) => void;
  onDeleteGroup: (id: string, name: string) => void;
  onClearSessions: () => void;
}) {
  const status = state.edgeStatus;
  const sub = state.edgeSubTab;

  if (!status) {
    return (
      <box flexDirection="column" flexGrow={1} paddingTop={1}>
        <text fg={THEME.fgDim}>Loading Raven Edge status...</text>
      </box>
    );
  }

  if (!status.enabled) {
    return (
      <box flexDirection="column" flexGrow={1} gap={1} paddingTop={1}>
        <SectionHeader index="00" title="RAVEN EDGE" right={`mode=${status.runtime_mode}`} />
        <box border borderStyle="single" borderColor={THEME.warn} padding={1}>
          <text fg={THEME.warn}>
            Raven Edge is disabled in proxy mode (read-only). Restart with --mode hybrid or --mode
            edge to manage multi-origin scheduling, groups, and compression.
          </text>
        </box>
      </box>
    );
  }

  const cs = status.compression_stats;
  const selectedOrigin =
    status.origins.find((o) => o.id === state.selectedEdgeOriginId) ?? status.origins[0] ?? null;
  const selectedGroup =
    state.edgeGroups.find((g) => g.id === state.selectedEdgeGroupId) ?? state.edgeGroups[0] ?? null;
  const usableW = Math.max(70, width - 4);

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0} gap={1}>
      <box flexShrink={0} flexDirection="column" gap={0}>
        <SectionHeader
          index="00"
          title="RAVEN EDGE"
          right={`mode=${status.runtime_mode} · ${status.ready ? "READY" : "NOT READY"} · strategy=${status.config.strategy} · compression=${status.config.compression}`}
        />
        <box flexDirection="row" justifyContent="space-between" alignItems="center">
          <text fg={THEME.fgDim} wrapMode="none">
            Saved{" "}
            <span fg={THEME.ok}>
              <strong>{cs.saved_pct.toFixed(1)}%</strong>
            </span>{" "}
            ({formatCompact(cs.wire_bytes)}/{formatCompact(cs.plain_bytes)} B) · CAS Hit{" "}
            <span fg={THEME.accent}>
              <strong>{cs.cas_hit_rate.toFixed(1)}%</strong>
            </span>{" "}
            · Sessions <span fg={THEME.fg}>{status.active_sessions}</span> · Order{" "}
            <span fg={THEME.fg}>[{status.config.origin_order.join(" → ")}]</span>
          </text>
          <box flexDirection="row" gap={1}>
            <ChipButton label="[s] Strategy" onClick={onCycleStrategy} />
            <ChipButton label="[c] Config" onClick={onOpenConfig} />
            {status.runtime_mode === "hybrid" && (
              <ChipButton label="[L] Reconnect Local" onClick={onReconnectLocal} />
            )}
          </box>
        </box>
      </box>

      <box flexShrink={0} flexDirection="row" justifyContent="space-between" alignItems="center">
        <box flexDirection="row" gap={1}>
          {(
            [
              ["origins", `[o] Origins (${status.origins.length})`],
              ["models", `[m] Models (${state.edgeModels.length})`],
              ["groups", `[g] Groups (${state.edgeGroups.length})`],
              ["sessions", `[v] Sessions (${state.edgeSessions.length})`],
            ] as const
          ).map(([id, label]) => (
            <ChipButton
              key={id}
              label={label}
              tone={sub === id ? "primary" : "default"}
              onClick={() => onSelectSubTab(id)}
            />
          ))}
        </box>
        <box flexDirection="row" gap={1}>
          {sub === "origins" && (
            <>
              <ChipButton label="[a] Add" tone="primary" onClick={onOpenAddOrigin} />
              {selectedOrigin && (
                <>
                  <ChipButton
                    label="[Space] Toggle"
                    onClick={() => onToggleOrigin(selectedOrigin.id, !selectedOrigin.enabled)}
                  />
                  <ChipButton label="[t] Probe" onClick={() => onProbeOrigin(selectedOrigin.id)} />
                  <ChipButton label="[r] Reset" onClick={() => onResetOrigin(selectedOrigin.id)} />
                  <ChipButton label="[K] Up" onClick={() => onMoveOrigin(selectedOrigin.id, -1)} />
                  <ChipButton label="[J] Down" onClick={() => onMoveOrigin(selectedOrigin.id, 1)} />
                  {selectedOrigin.id !== "local" && (
                    <>
                      <ChipButton
                        label="[e] Edit"
                        onClick={() => onOpenEditOrigin(selectedOrigin.id)}
                      />
                      <ChipButton
                        label="[d] Del"
                        tone="err"
                        onClick={() => onDeleteOrigin(selectedOrigin.id, selectedOrigin.name)}
                      />
                    </>
                  )}
                </>
              )}
            </>
          )}
          {sub === "models" && (
            <ChipButton label="[R] Refresh Models" tone="primary" onClick={onRefreshModels} />
          )}
          {sub === "groups" && (
            <>
              <ChipButton label="[a] Add Group" tone="primary" onClick={onOpenAddGroup} />
              {selectedGroup && (
                <>
                  <ChipButton
                    label="[Space] Toggle"
                    onClick={() => onToggleGroup(selectedGroup.id, !selectedGroup.enabled)}
                  />
                  <ChipButton label="[e] Edit" onClick={() => onOpenEditGroup(selectedGroup.id)} />
                  <ChipButton
                    label="[d] Del"
                    tone="err"
                    onClick={() => onDeleteGroup(selectedGroup.id, selectedGroup.name)}
                  />
                </>
              )}
            </>
          )}
          {sub === "sessions" && (
            <ChipButton label="[x] Clear All" tone="err" onClick={onClearSessions} />
          )}
        </box>
      </box>

      {sub === "origins" && (
        <box flexDirection="column" flexGrow={1} minHeight={0}>
          <text fg={THEME.fgMuted} wrapMode="none">
            {`${padTrunc("ORIGIN", 14)} ${padTrunc("STATE", 9)} ${padTrunc("VER", 8)} ${padTrunc("CODEC", 24)} ${padTrunc("MODELS", 7)} ${padTrunc("INFL", 5)} ${padTrunc("TTFT", 8)} ${padTrunc("ENDPOINT / NOTE", Math.max(12, usableW - 82))}`}
          </text>
          <scrollbox flexGrow={1} scrollY>
            {status.origins.length === 0 ? (
              <text fg={THEME.fgDim}>No origins configured. Press [a] to add a remote origin.</text>
            ) : (
              status.origins.map((o) => {
                const sel = o.id === selectedOrigin?.id;
                const codecLabel = o.legacy_no_compression
                  ? "legacy (no compression)"
                  : o.negotiated_codec;
                const note = o.last_error
                  ? `ERR: ${o.last_error}`
                  : (o.url ?? "in-process local Copilot");
                return (
                  <box
                    key={o.id}
                    backgroundColor={sel ? THEME.surfaceSel : THEME.bg}
                    onMouseDown={() => onSelectOrigin(o.id)}
                  >
                    <text fg={sel ? THEME.fg : THEME.fgDim} wrapMode="none">
                      <span fg={THEME.accent}>{padTrunc(o.id, 14)} </span>
                      <span fg={stateTone(o.state)}>{padTrunc(o.state, 9)} </span>
                      <span>{padTrunc(o.server_version ?? "legacy", 8)} </span>
                      <span fg={o.legacy_no_compression ? THEME.warn : THEME.fg}>
                        {padTrunc(codecLabel, 24)}{" "}
                      </span>
                      <span>{padTrunc(String(o.model_count), 7)} </span>
                      <span>{padTrunc(String(o.inflight), 5)} </span>
                      <span>{padTrunc(formatLatency(o.ewma_ttft_ms), 8)} </span>
                      <span fg={o.last_error ? THEME.err : THEME.fgMuted}>
                        {padTrunc(note, Math.max(12, usableW - 82))}
                      </span>
                    </text>
                  </box>
                );
              })
            )}
          </scrollbox>
        </box>
      )}

      {sub === "models" && (
        <box flexDirection="column" flexGrow={1} minHeight={0}>
          <text fg={THEME.fgMuted} wrapMode="none">
            {`${padTrunc("MODEL ID", 38)} ${padTrunc("TYPE", 8)} ${padTrunc("ORIGINS", Math.max(20, usableW - 48))}`}
          </text>
          <scrollbox flexGrow={1} scrollY>
            {state.edgeModels.length === 0 ? (
              <text fg={THEME.fgDim}>No models loaded yet. Press [R] to refresh.</text>
            ) : (
              state.edgeModels.map((m) => (
                <text key={m.id} fg={THEME.fgDim} wrapMode="none">
                  <span fg={m.is_group ? THEME.accent : THEME.fg}>{padTrunc(m.id, 38)} </span>
                  <span fg={m.is_group ? THEME.accent : THEME.fgMuted}>
                    {padTrunc(m.is_group ? "group" : "raw", 8)}{" "}
                  </span>
                  <span>{padTrunc(m.origins.join(", "), Math.max(20, usableW - 48))}</span>
                </text>
              ))
            )}
          </scrollbox>
        </box>
      )}

      {sub === "groups" && (
        <box flexDirection="column" flexGrow={1} minHeight={0}>
          <text fg={THEME.fgMuted} wrapMode="none">
            {`${padTrunc("GROUP", 24)} ${padTrunc("STATE", 9)} ${padTrunc("MODELS", Math.max(20, usableW - 35))}`}
          </text>
          <scrollbox flexGrow={1} scrollY>
            {state.edgeGroups.length === 0 ? (
              <text fg={THEME.fgDim}>No Edge groups. Press [a] to create one.</text>
            ) : (
              state.edgeGroups.map((g) => {
                const sel = g.id === selectedGroup?.id;
                return (
                  <box
                    key={g.id}
                    backgroundColor={sel ? THEME.surfaceSel : THEME.bg}
                    onMouseDown={() => onSelectGroup(g.id)}
                  >
                    <text fg={sel ? THEME.fg : THEME.fgDim} wrapMode="none">
                      <span fg={THEME.accent}>{padTrunc(`group/${g.id}`, 24)} </span>
                      <span fg={g.enabled ? THEME.ok : THEME.fgMuted}>
                        {padTrunc(g.enabled ? "enabled" : "disabled", 9)}{" "}
                      </span>
                      <span>{padTrunc(g.models.join(", "), Math.max(20, usableW - 35))}</span>
                    </text>
                  </box>
                );
              })
            )}
          </scrollbox>
        </box>
      )}

      {sub === "sessions" && (
        <box flexDirection="column" flexGrow={1} minHeight={0}>
          <text fg={THEME.fgMuted} wrapMode="none">
            {`${padTrunc("SESSION HASH", 15)} ${padTrunc("ORIGIN", 12)} ${padTrunc("PROTOCOL", 11)} ${padTrunc("MODEL", 30)}`}
          </text>
          <scrollbox flexGrow={1} scrollY>
            {state.edgeSessions.length === 0 ? (
              <text fg={THEME.fgDim}>No active sticky sessions.</text>
            ) : (
              state.edgeSessions.map((sess) => (
                <text key={sess.key_hash} fg={THEME.fgDim} wrapMode="none">
                  <span fg={THEME.accent}>{padTrunc(sess.key_hash, 15)} </span>
                  <span fg={THEME.fg}>{padTrunc(sess.origin_id, 12)} </span>
                  <span>{padTrunc(sess.protocol, 11)} </span>
                  <span>{padTrunc(sess.model, 30)}</span>
                </text>
              ))
            )}
          </scrollbox>
        </box>
      )}
    </box>
  );
}
