/** @jsxImportSource @opentui/react */
import { formatCompact, formatLatency, formatTimeHms } from "../../viewmodel/format.ts";
import { isPrivateOrLoopbackIP, type ModalState, type TuiState } from "../../viewmodel/store.ts";
import { THEME } from "../../viewmodel/theme.ts";
import { ChipButton, ModalShell } from "../components/Primitives.tsx";

export function ModalLayer({
  state,
  onClose,
  onLookupIP,
  onJumpRequestLogs,
  onUpdateModal,
  onSubmitCreateKey,
  onSaveIpPolicy,
  onConfirmDeleteKey,
  onSubmitEditValue,
  onSubmitEdgeOrigin,
  onSubmitEdgeGroup,
  onSubmitEdgeConfig,
  onConfirmDeleteEdgeOrigin,
  onConfirmDeleteEdgeGroup,
  onCopy,
}: {
  state: TuiState;
  onClose: () => void;
  onLookupIP: (ip: string) => void;
  onJumpRequestLogs: (requestId: string) => void;
  onUpdateModal: (modal: ModalState) => void;
  onSubmitCreateKey: (name: string) => void;
  onSaveIpPolicy: (modal: Extract<ModalState, { type: "ip-policy" }>) => void;
  onConfirmDeleteKey: (keyId: string) => void;
  onSubmitEditValue: (modal: Extract<ModalState, { type: "edit-value" }>) => void;
  onSubmitEdgeOrigin: (modal: Extract<ModalState, { type: "edge-origin-form" }>) => void;
  onSubmitEdgeGroup: (modal: Extract<ModalState, { type: "edge-group-form" }>) => void;
  onSubmitEdgeConfig: (modal: Extract<ModalState, { type: "edge-config-form" }>) => void;
  onConfirmDeleteEdgeOrigin: (originId: string) => void;
  onConfirmDeleteEdgeGroup: (groupId: string) => void;
  onCopy: (text: string, label: string) => void;
}) {
  const modal = state.modal;
  if (!modal) return null;

  if (modal.type === "request-inspect") {
    const req =
      state.overviewRequests.find((r) => r.id === modal.requestId) ??
      state.analyticsRequests.find((r) => r.id === modal.requestId);
    if (!req) return null;
    const ip = req.client_ip ?? "";
    const geo = ip ? state.ipLocations[ip] : undefined;
    const priv = isPrivateOrLoopbackIP(ip);
    const inTok = req.input_tokens ?? 0;
    const cacheRead = req.cache_read_tokens ?? 0;
    const cachePct = inTok > 0 ? ((cacheRead / inTok) * 100).toFixed(1) : "0.0";

    return (
      <ModalShell
        title={`REQUEST INSPECT · ${req.id}`}
        onClose={onClose}
        footer={
          <>
            <ChipButton label="[w] View Logs" onClick={() => onJumpRequestLogs(req.id)} />
            <ChipButton label="Close [Esc]" tone="primary" onClick={onClose} />
          </>
        }
      >
        <box flexDirection="row" justifyContent="space-between">
          <text fg={THEME.fgDim}>
            Time: <span fg={THEME.fg}>{formatTimeHms(req.timestamp)}</span>
          </text>
          <text fg={THEME.fgDim}>
            HTTP/Up:{" "}
            <span fg={req.status === "error" ? THEME.err : THEME.ok}>
              {req.status_code} / {req.upstream_status ?? "—"}
            </span>
          </text>
        </box>
        <box flexDirection="row" justifyContent="space-between">
          <text fg={THEME.fgDim}>
            Model: <span fg={THEME.accent}>{req.model}</span>
          </text>
          <text fg={THEME.fgDim}>
            Strategy:{" "}
            <span fg={THEME.fg}>
              {req.protocol_mode} · {req.strategy}
            </span>
          </text>
        </box>
        <box flexDirection="row" justifyContent="space-between">
          <text fg={THEME.fgDim}>
            Path: <span fg={THEME.fg}>{req.path}</span>
          </text>
          <text fg={THEME.fgDim}>
            Client:{" "}
            <span fg={THEME.fg}>
              {req.client_name} {req.client_version ?? ""}
            </span>
          </text>
        </box>
        <box flexDirection="row" justifyContent="space-between">
          <text fg={THEME.fgDim}>
            API Key:{" "}
            <span fg={THEME.fg}>
              {req.account_name} ({req.api_key_id})
            </span>
          </text>
          <text fg={THEME.fgDim}>
            Stop: <span fg={THEME.fg}>{req.stop_reason || "—"}</span>
          </text>
        </box>
        <box border={["top"]} borderStyle="single" borderColor={THEME.hairline} paddingTop={0}>
          <box flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim}>
              Input: <span fg={THEME.fg}>{formatCompact(req.input_tokens)}</span>
            </text>
            <text fg={THEME.fgDim}>
              Cache ({cachePct}%):{" "}
              <span fg={THEME.accent}>{formatCompact(req.cache_read_tokens)}</span>
            </text>
            <text fg={THEME.fgDim}>
              Output: <span fg={THEME.fg}>{formatCompact(req.output_tokens)}</span>
            </text>
          </box>
          <box flexDirection="row" justifyContent="space-between">
            <text fg={THEME.fgDim}>
              TTFT: <span fg={THEME.fg}>{formatLatency(req.ttft_ms)}</span>
            </text>
            <text fg={THEME.fgDim}>
              Total (Proc):{" "}
              <span fg={THEME.fg}>
                {formatLatency(req.latency_ms)} ({req.processing_ms ?? 0}ms)
              </span>
            </text>
            <text fg={THEME.fgDim}>
              Tools:{" "}
              <span fg={THEME.fg}>
                {req.tool_call_count}/{req.server_tools_used}
              </span>
            </text>
          </box>
        </box>
        <box flexDirection="row" justifyContent="space-between" alignItems="center">
          <text fg={THEME.fgDim}>
            Client IP: <span fg={THEME.fg}>{ip || "—"}</span> ({req.ip_source ?? "—"})
          </text>
          {priv ? (
            <text fg={THEME.fgMuted}>Private / Loopback</text>
          ) : geo?.location ? (
            <text fg={THEME.accent}>
              {[geo.location.city, geo.location.country].filter(Boolean).join(", ")} ·{" "}
              {geo.location.isp ?? ""}
            </text>
          ) : (
            <ChipButton label="[l] Lookup IP" onClick={() => onLookupIP(ip)} />
          )}
        </box>
        {req.error_message && <text fg={THEME.err}>Error: {req.error_message}</text>}
      </ModalShell>
    );
  }

  if (modal.type === "create-key") {
    if (modal.createdSecret) {
      const secret = modal.createdSecret;
      return (
        <ModalShell
          title="API KEY CREATED (ONE-TIME VIEW)"
          onClose={onClose}
          footer={
            <>
              <ChipButton label="[c] Copy Key" onClick={() => onCopy(secret, "API key")} />
              <ChipButton label="Done [Esc]" tone="primary" onClick={onClose} />
            </>
          }
        >
          <text fg={THEME.warn}>
            Copy this key now. For security, it will never be shown in full again.
          </text>
          <box border borderStyle="single" borderColor={THEME.accent} padding={1}>
            <text fg={THEME.pillBg}>
              <strong>{secret}</strong>
            </text>
          </box>
        </ModalShell>
      );
    }

    return (
      <ModalShell
        title="CREATE NEW API KEY"
        width={64}
        onClose={onClose}
        footer={
          <>
            <ChipButton label="Cancel [Esc]" onClick={onClose} />
            <ChipButton
              label="Create [Enter]"
              tone="primary"
              onClick={() => onSubmitCreateKey(modal.draftName)}
            />
          </>
        }
      >
        <text fg={THEME.fgDim}>Key Name (max 64 chars, e.g. claude-mbp, cursor-work):</text>
        <box border borderStyle="single" borderColor={THEME.accent} paddingX={1}>
          <input
            focused
            value={modal.draftName}
            maxLength={64}
            placeholder="my-client-key"
            onInput={(v) => onUpdateModal({ ...modal, draftName: v })}
            onSubmit={(v) => onSubmitCreateKey(v)}
          />
        </box>
      </ModalShell>
    );
  }

  if (modal.type === "ip-policy") {
    return (
      <ModalShell
        title={modal.keyId ? `IP POLICY · ${modal.keyName}` : "GLOBAL IP ACCESS POLICY"}
        width={74}
        onClose={onClose}
        footer={
          <>
            <ChipButton
              label="[t] Toggle Mode"
              onClick={() => onUpdateModal({ ...modal, enabled: !modal.enabled })}
            />
            {!modal.keyId && (
              <ChipButton
                label="[Tab] Switch Field"
                onClick={() =>
                  onUpdateModal({
                    ...modal,
                    focusField: modal.focusField === "ranges" ? "trusted" : "ranges",
                  })
                }
              />
            )}
            <ChipButton label="Cancel [Esc]" onClick={onClose} />
            <ChipButton label="Save [Enter]" tone="primary" onClick={() => onSaveIpPolicy(modal)} />
          </>
        }
      >
        <box flexDirection="row" justifyContent="space-between">
          <text fg={THEME.fgDim}>Mode:</text>
          <text fg={modal.enabled ? THEME.accent : THEME.fgMuted}>
            <strong>{modal.enabled ? "WHITELIST ONLY" : "UNRESTRICTED"}</strong>
          </text>
        </box>
        <text fg={THEME.fgDim}>Allowed IPs / CIDRs (comma or newline separated):</text>
        <box
          border
          borderStyle="single"
          borderColor={modal.focusField === "ranges" ? THEME.accent : THEME.hairline}
          paddingX={1}
        >
          <input
            focused={modal.focusField === "ranges"}
            value={modal.rangesText}
            placeholder="127.0.0.1/32, 100.64.0.0/10"
            onInput={(v) => onUpdateModal({ ...modal, rangesText: v })}
            onSubmit={() => onSaveIpPolicy(modal)}
          />
        </box>
        {!modal.keyId && (
          <>
            <text fg={THEME.fgDim}>Trusted Reverse Proxies (X-Forwarded-For):</text>
            <box
              border
              borderStyle="single"
              borderColor={modal.focusField === "trusted" ? THEME.accent : THEME.hairline}
              paddingX={1}
            >
              <input
                focused={modal.focusField === "trusted"}
                value={modal.trustedText}
                placeholder="127.0.0.1, ::1"
                onInput={(v) => onUpdateModal({ ...modal, trustedText: v })}
                onSubmit={() => onSaveIpPolicy(modal)}
              />
            </box>
          </>
        )}
      </ModalShell>
    );
  }

  if (modal.type === "confirm-delete-key") {
    return (
      <ModalShell
        title="DELETE REVOKED API KEY"
        width={62}
        onClose={onClose}
        footer={
          <>
            <ChipButton label="Cancel [Esc]" onClick={onClose} />
            <ChipButton
              label="Delete Forever [Enter]"
              tone="err"
              onClick={() => onConfirmDeleteKey(modal.keyId)}
            />
          </>
        }
      >
        <text fg={THEME.fg}>
          Permanently delete <span fg={THEME.err}>{modal.keyName}</span>? Historical request logs
          remain.
        </text>
      </ModalShell>
    );
  }

  if (modal.type === "edit-value") {
    return (
      <ModalShell
        title={modal.title}
        width={66}
        onClose={onClose}
        footer={
          <>
            <ChipButton label="Cancel [Esc]" onClick={onClose} />
            <ChipButton
              label="Save [Enter]"
              tone="primary"
              onClick={() => onSubmitEditValue(modal)}
            />
          </>
        }
      >
        <box border borderStyle="single" borderColor={THEME.accent} paddingX={1}>
          <input
            focused
            value={modal.value}
            placeholder={modal.placeholder}
            onInput={(v) => onUpdateModal({ ...modal, value: v })}
            onSubmit={(v) => onSubmitEditValue({ ...modal, value: v })}
          />
        </box>
      </ModalShell>
    );
  }

  if (modal.type === "edge-origin-form") {
    const nextField = () => {
      const order: Array<"id" | "name" | "url" | "apiKey"> =
        modal.mode === "add" ? ["id", "name", "url", "apiKey"] : ["name", "url", "apiKey"];
      const idx = order.indexOf(modal.focusField);
      return order[(idx + 1) % order.length] ?? "name";
    };
    return (
      <ModalShell
        title={modal.mode === "add" ? "ADD EDGE ORIGIN" : `EDIT EDGE ORIGIN · ${modal.id}`}
        width={72}
        onClose={onClose}
        footer={
          <>
            <ChipButton
              label="[Tab] Next Field"
              onClick={() => onUpdateModal({ ...modal, focusField: nextField() })}
            />
            <ChipButton label="Cancel [Esc]" onClick={onClose} />
            <ChipButton
              label="Save [Enter]"
              tone="primary"
              onClick={() => onSubmitEdgeOrigin(modal)}
            />
          </>
        }
      >
        {modal.mode === "add" && (
          <>
            <text fg={THEME.fgDim}>Origin ID (lowercase a-z, 0-9, _, -):</text>
            <box
              border
              borderStyle="single"
              borderColor={modal.focusField === "id" ? THEME.accent : THEME.hairline}
              paddingX={1}
            >
              <input
                focused={modal.focusField === "id"}
                value={modal.id}
                placeholder="jp4"
                onInput={(v) => onUpdateModal({ ...modal, id: v })}
                onSubmit={() => onSubmitEdgeOrigin(modal)}
              />
            </box>
          </>
        )}
        <text fg={THEME.fgDim}>Display Name:</text>
        <box
          border
          borderStyle="single"
          borderColor={modal.focusField === "name" ? THEME.accent : THEME.hairline}
          paddingX={1}
        >
          <input
            focused={modal.focusField === "name"}
            value={modal.name}
            placeholder="Tokyo JP4"
            onInput={(v) => onUpdateModal({ ...modal, name: v })}
            onSubmit={() => onSubmitEdgeOrigin(modal)}
          />
        </box>
        <text fg={THEME.fgDim}>Remote URL (https://... or loopback http://...):</text>
        <box
          border
          borderStyle="single"
          borderColor={modal.focusField === "url" ? THEME.accent : THEME.hairline}
          paddingX={1}
        >
          <input
            focused={modal.focusField === "url"}
            value={modal.url}
            placeholder="https://jp4.via.mt"
            onInput={(v) => onUpdateModal({ ...modal, url: v })}
            onSubmit={() => onSubmitEdgeOrigin(modal)}
          />
        </box>
        <text fg={THEME.fgDim}>
          {modal.mode === "add"
            ? "Remote API Key (stored in 0600 edge_secrets.json):"
            : "Replacement API Key (leave empty to keep unless URL changed):"}
        </text>
        <box
          border
          borderStyle="single"
          borderColor={modal.focusField === "apiKey" ? THEME.accent : THEME.hairline}
          paddingX={1}
        >
          <input
            focused={modal.focusField === "apiKey"}
            value={modal.apiKey}
            placeholder="rk-..."
            onInput={(v) => onUpdateModal({ ...modal, apiKey: v })}
            onSubmit={() => onSubmitEdgeOrigin(modal)}
          />
        </box>
      </ModalShell>
    );
  }

  if (modal.type === "edge-group-form") {
    const nextField = () => {
      const order: Array<"id" | "name" | "modelsText"> =
        modal.mode === "add" ? ["id", "name", "modelsText"] : ["name", "modelsText"];
      const idx = order.indexOf(modal.focusField);
      return order[(idx + 1) % order.length] ?? "name";
    };
    return (
      <ModalShell
        title={modal.mode === "add" ? "ADD EDGE MODEL GROUP" : `EDIT GROUP · group/${modal.id}`}
        width={72}
        onClose={onClose}
        footer={
          <>
            <ChipButton
              label="[Tab] Next Field"
              onClick={() => onUpdateModal({ ...modal, focusField: nextField() })}
            />
            <ChipButton label="Cancel [Esc]" onClick={onClose} />
            <ChipButton
              label="Save [Enter]"
              tone="primary"
              onClick={() => onSubmitEdgeGroup(modal)}
            />
          </>
        }
      >
        {modal.mode === "add" && (
          <>
            <text fg={THEME.fgDim}>Group ID (exposed as group/&lt;id&gt;):</text>
            <box
              border
              borderStyle="single"
              borderColor={modal.focusField === "id" ? THEME.accent : THEME.hairline}
              paddingX={1}
            >
              <input
                focused={modal.focusField === "id"}
                value={modal.id}
                placeholder="coding"
                onInput={(v) => onUpdateModal({ ...modal, id: v })}
                onSubmit={() => onSubmitEdgeGroup(modal)}
              />
            </box>
          </>
        )}
        <text fg={THEME.fgDim}>Display Name:</text>
        <box
          border
          borderStyle="single"
          borderColor={modal.focusField === "name" ? THEME.accent : THEME.hairline}
          paddingX={1}
        >
          <input
            focused={modal.focusField === "name"}
            value={modal.name}
            placeholder="Coding Models"
            onInput={(v) => onUpdateModal({ ...modal, name: v })}
            onSubmit={() => onSubmitEdgeGroup(modal)}
          />
        </box>
        <text fg={THEME.fgDim}>Ordered Raw Model IDs (comma separated):</text>
        <box
          border
          borderStyle="single"
          borderColor={modal.focusField === "modelsText" ? THEME.accent : THEME.hairline}
          paddingX={1}
        >
          <input
            focused={modal.focusField === "modelsText"}
            value={modal.modelsText}
            placeholder="gpt-5.6-sol, claude-sonnet-4"
            onInput={(v) => onUpdateModal({ ...modal, modelsText: v })}
            onSubmit={() => onSubmitEdgeGroup(modal)}
          />
        </box>
      </ModalShell>
    );
  }

  if (modal.type === "edge-config-form") {
    const strategies: Array<"auto" | "order" | "balanced"> = ["auto", "order", "balanced"];
    const compressions: Array<"auto" | "cas-zstd" | "zstd" | "off"> = [
      "auto",
      "cas-zstd",
      "zstd",
      "off",
    ];
    return (
      <ModalShell
        title="EDGE GLOBAL CONFIGURATION"
        width={74}
        onClose={onClose}
        footer={
          <>
            <ChipButton
              label={`[s] Strategy: ${modal.strategy}`}
              onClick={() =>
                onUpdateModal({
                  ...modal,
                  strategy:
                    strategies[(strategies.indexOf(modal.strategy) + 1) % strategies.length] ??
                    "auto",
                })
              }
            />
            <ChipButton
              label={`[z] Comp: ${modal.compression}`}
              onClick={() =>
                onUpdateModal({
                  ...modal,
                  compression:
                    compressions[
                      (compressions.indexOf(modal.compression) + 1) % compressions.length
                    ] ?? "auto",
                })
              }
            />
            <ChipButton label="Cancel [Esc]" onClick={onClose} />
            <ChipButton
              label="Save [Enter]"
              tone="primary"
              onClick={() => onSubmitEdgeConfig(modal)}
            />
          </>
        }
      >
        <box flexDirection="row" gap={2}>
          <box flexDirection="column" flexGrow={1}>
            <text fg={THEME.fgDim}>Session TTL (sec, 60..86400):</text>
            <box
              border
              borderStyle="single"
              borderColor={modal.focusField === "sessionTtlSec" ? THEME.accent : THEME.hairline}
              paddingX={1}
            >
              <input
                focused={modal.focusField === "sessionTtlSec"}
                value={modal.sessionTtlSec}
                placeholder="1800"
                onInput={(v) => onUpdateModal({ ...modal, sessionTtlSec: v })}
                onSubmit={() => onSubmitEdgeConfig(modal)}
              />
            </box>
          </box>
          <box flexDirection="column" flexGrow={1}>
            <text fg={THEME.fgDim}>Base Cooldown (sec, 5..3600):</text>
            <box
              border
              borderStyle="single"
              borderColor={modal.focusField === "cooldownSec" ? THEME.accent : THEME.hairline}
              paddingX={1}
            >
              <input
                focused={modal.focusField === "cooldownSec"}
                value={modal.cooldownSec}
                placeholder="30"
                onInput={(v) => onUpdateModal({ ...modal, cooldownSec: v })}
                onSubmit={() => onSubmitEdgeConfig(modal)}
              />
            </box>
          </box>
        </box>
        <box flexDirection="row" gap={2}>
          <box flexDirection="column" flexGrow={1}>
            <text fg={THEME.fgDim}>429 Cooldown (sec, 5..3600):</text>
            <box
              border
              borderStyle="single"
              borderColor={
                modal.focusField === "rateLimitCooldownSec" ? THEME.accent : THEME.hairline
              }
              paddingX={1}
            >
              <input
                focused={modal.focusField === "rateLimitCooldownSec"}
                value={modal.rateLimitCooldownSec}
                placeholder="60"
                onInput={(v) => onUpdateModal({ ...modal, rateLimitCooldownSec: v })}
                onSubmit={() => onSubmitEdgeConfig(modal)}
              />
            </box>
          </box>
          <box flexDirection="column" flexGrow={1}>
            <text fg={THEME.fgDim}>Connect Timeout (ms, 1000..60000):</text>
            <box
              border
              borderStyle="single"
              borderColor={modal.focusField === "connectTimeoutMs" ? THEME.accent : THEME.hairline}
              paddingX={1}
            >
              <input
                focused={modal.focusField === "connectTimeoutMs"}
                value={modal.connectTimeoutMs}
                placeholder="8000"
                onInput={(v) => onUpdateModal({ ...modal, connectTimeoutMs: v })}
                onSubmit={() => onSubmitEdgeConfig(modal)}
              />
            </box>
          </box>
        </box>
        <box flexDirection="row" gap={2}>
          <box flexDirection="column" flexGrow={1}>
            <text fg={THEME.fgDim}>Request Deadline (ms, 5000..300000):</text>
            <box
              border
              borderStyle="single"
              borderColor={modal.focusField === "requestDeadlineMs" ? THEME.accent : THEME.hairline}
              paddingX={1}
            >
              <input
                focused={modal.focusField === "requestDeadlineMs"}
                value={modal.requestDeadlineMs}
                placeholder="120000"
                onInput={(v) => onUpdateModal({ ...modal, requestDeadlineMs: v })}
                onSubmit={() => onSubmitEdgeConfig(modal)}
              />
            </box>
          </box>
          <box flexDirection="column" flexGrow={1}>
            <text fg={THEME.fgDim}>Stream Idle (ms, 10000..600000):</text>
            <box
              border
              borderStyle="single"
              borderColor={
                modal.focusField === "streamIdleTimeoutMs" ? THEME.accent : THEME.hairline
              }
              paddingX={1}
            >
              <input
                focused={modal.focusField === "streamIdleTimeoutMs"}
                value={modal.streamIdleTimeoutMs}
                placeholder="120000"
                onInput={(v) => onUpdateModal({ ...modal, streamIdleTimeoutMs: v })}
                onSubmit={() => onSubmitEdgeConfig(modal)}
              />
            </box>
          </box>
        </box>
      </ModalShell>
    );
  }

  if (modal.type === "confirm-delete-edge-origin") {
    return (
      <ModalShell
        title="DELETE EDGE ORIGIN"
        width={62}
        onClose={onClose}
        footer={
          <>
            <ChipButton label="Cancel [Esc]" onClick={onClose} />
            <ChipButton
              label="Delete [Enter]"
              tone="err"
              onClick={() => onConfirmDeleteEdgeOrigin(modal.originId)}
            />
          </>
        }
      >
        <text fg={THEME.fg}>
          Delete origin <span fg={THEME.err}>{modal.originName}</span> ({modal.originId}) and its
          stored secret?
        </text>
      </ModalShell>
    );
  }

  if (modal.type === "confirm-delete-edge-group") {
    return (
      <ModalShell
        title="DELETE EDGE MODEL GROUP"
        width={62}
        onClose={onClose}
        footer={
          <>
            <ChipButton label="Cancel [Esc]" onClick={onClose} />
            <ChipButton
              label="Delete [Enter]"
              tone="err"
              onClick={() => onConfirmDeleteEdgeGroup(modal.groupId)}
            />
          </>
        }
      >
        <text fg={THEME.fg}>
          Delete model group <span fg={THEME.err}>group/{modal.groupId}</span>?
        </text>
      </ModalShell>
    );
  }

  if (modal.type === "log-json") {
    const events = state.logs.filter(
      (ev) =>
        (ev.requestId ?? `sys_${ev.ts}`) === modal.groupKey || ev.requestId === modal.groupKey,
    );
    return (
      <ModalShell title={`LOG PAYLOAD · ${modal.groupKey}`} width={86} onClose={onClose}>
        <scrollbox height={20} scrollY>
          <text fg={THEME.fg}>{JSON.stringify(events.slice(0, 20), null, 2)}</text>
        </scrollbox>
      </ModalShell>
    );
  }

  return (
    <ModalShell title="RAVEN TOP — KEYBOARD SHORTCUTS" width={72} onClose={onClose}>
      <box flexDirection="column">
        {(
          [
            [
              "1 .. 7",
              "Switch primary view (Overview, Analytics, Copilot, Connect, Settings, Logs, Edge)",
            ],
            ["Tab", "Cycle time range (1H / 6H / 24H / 7D / 30D)"],
            ["↑ / ↓", "Move selection in active list or settings table"],
            ["Enter", "Inspect selected request/log or edit/toggle active setting"],
            ["/", "Start text filter (Overview, Copilot Catalog, Logs, Requests)"],
            ["Space", "Pause / resume live log stream updates"],
            ["Overview", "s cycle sort · e errors only · t toggle Host CPU / Proxy P50"],
            ["Analytics", "m Models · k API Keys · a All Requests · l locate IP · [ / ] page"],
            ["Copilot", "r refresh account/quota · f refresh catalog · v cycle vendor · c copy ID"],
            [
              "Connect",
              "k Keys · p Snippets · n New Key · x Revoke · d Delete · i Key IP · g Global IP",
            ],
            ["Settings", "R reset version overrides · t test SOCKS5 connection · g Global IP"],
            ["Esc / q / ?", "Close modal / clear filter · Quit · Toggle Help"],
          ] as const
        ).map(([k, desc]) => (
          <box key={k} flexDirection="row" gap={2}>
            <text fg={THEME.accent}>
              <strong>{k.padEnd(11)}</strong>
            </text>
            <text fg={THEME.fgDim}>{desc}</text>
          </box>
        ))}
      </box>
    </ModalShell>
  );
}
