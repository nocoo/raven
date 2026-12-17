/** @jsxImportSource @opentui/react */
import {
  buildCodeSnippet,
  buildSetupGuide,
  formatAge,
  formatDateYmd,
  padTrunc,
} from "../../viewmodel/format.ts";
import type {
  ConnectSubTab,
  SetupGuideClient,
  SnippetLang,
  TuiState,
} from "../../viewmodel/store.ts";
import { THEME } from "../../viewmodel/theme.ts";
import { ChipButton, SectionHeader } from "../components/Primitives.tsx";

export function ConnectView({
  state,
  onSelectSubTab,
  onSelectKey,
  onOpenCreateKey,
  onOpenGlobalIP,
  onOpenKeyIP,
  onJumpKeyActivity,
  onRevokeKey,
  onDeleteKey,
  onSelectSnippetLang,
  onSelectGuide,
  onCopy,
}: {
  state: TuiState;
  onSelectSubTab: (sub: ConnectSubTab) => void;
  onSelectKey: (id: string) => void;
  onOpenCreateKey: () => void;
  onOpenGlobalIP: () => void;
  onOpenKeyIP: (keyId: string, name: string) => void;
  onJumpKeyActivity: (keyId: string) => void;
  onRevokeKey: (keyId: string) => void;
  onDeleteKey: (keyId: string, name: string) => void;
  onSelectSnippetLang: (lang: SnippetLang) => void;
  onSelectGuide: (guide: SetupGuideClient) => void;
  onCopy: (text: string, label: string) => void;
}) {
  const activeCount = state.keys.filter((k) => !k.revoked_at).length;
  const gp = state.globalIpPolicy;
  const info = state.connectionInfo;
  const baseUrl = info?.base_url ?? "http://localhost:7024";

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
          <ChipButton
            label="[k] API Keys & IP Policies"
            tone={state.connectSubTab === "keys" ? "primary" : "default"}
            onClick={() => onSelectSubTab("keys")}
          />
          <ChipButton
            label="[p] Endpoints & Setup"
            tone={state.connectSubTab === "snippets" ? "primary" : "default"}
            onClick={() => onSelectSubTab("snippets")}
          />
        </box>
        <text fg={THEME.fgDim}>
          {activeCount} active keys · {baseUrl}
        </text>
      </box>

      {state.connectSubTab === "keys" ? (
        <box flexDirection="column" flexGrow={1} gap={1}>
          <SectionHeader
            index="00"
            title="API KEYS MANAGEMENT"
            right={
              <box flexDirection="row" gap={1} alignItems="center">
                <text fg={gp?.enabled ? THEME.accent : THEME.fgDim}>
                  Global IP: {gp?.enabled ? `Whitelist (${gp.ranges.length})` : "Unrestricted"}
                </text>
                <ChipButton label="[g] Global IP" onClick={onOpenGlobalIP} />
                <ChipButton label="[n] + Create Key" tone="primary" onClick={onOpenCreateKey} />
              </box>
            }
          />
          <text fg={THEME.fgMuted} wrapMode="none">
            {padTrunc("NAME", 20)} {padTrunc("PREFIX", 14)} {padTrunc("CREATED", 12)}{" "}
            {padTrunc("LAST USED", 12)} {padTrunc("STATUS", 9)} {padTrunc("IP POLICY", 16)} ACTIONS
          </text>
          <scrollbox flexGrow={1} scrollY>
            {state.keys.length === 0 ? (
              <text fg={THEME.fgMuted}>No API keys yet. Press [n] to create one.</text>
            ) : (
              state.keys.map((k) => {
                const sel = state.selectedConnectKeyId === k.id;
                const bg = sel ? THEME.surfaceSel : THEME.bg;
                const kp = state.keyIpPolicies[k.id];
                const ipLabel = kp
                  ? kp.enabled
                    ? `Whitelist(${kp.ranges.length})`
                    : "Unrestricted"
                  : "Press [i]";
                return (
                  <box
                    key={k.id}
                    flexDirection="row"
                    justifyContent="space-between"
                    alignItems="center"
                    backgroundColor={bg}
                    onMouseDown={() => onSelectKey(k.id)}
                  >
                    <text wrapMode="none" bg={bg}>
                      <span fg={THEME.fg}>{padTrunc(k.name, 20)} </span>
                      <span fg={THEME.fgDim}>{padTrunc(`${k.key_prefix}...`, 14)} </span>
                      <span fg={THEME.fgMuted}>{padTrunc(formatDateYmd(k.created_at), 12)} </span>
                      <span fg={THEME.fgDim}>
                        {padTrunc(k.last_used_at ? formatAge(k.last_used_at) : "Never", 12)}{" "}
                      </span>
                      <span fg={k.revoked_at ? THEME.err : THEME.ok}>
                        {padTrunc(k.revoked_at ? "REVOKED" : "ACTIVE", 9)}{" "}
                      </span>
                      <span fg={kp?.enabled ? THEME.accent : THEME.fgDim}>
                        {padTrunc(ipLabel, 16)}
                      </span>
                    </text>
                    <box flexDirection="row" gap={1}>
                      <ChipButton label="[i] IP" onClick={() => onOpenKeyIP(k.id, k.name)} />
                      <ChipButton label="[a] Activity" onClick={() => onJumpKeyActivity(k.id)} />
                      {k.revoked_at ? (
                        <ChipButton
                          label="[d] Del"
                          tone="err"
                          onClick={() => onDeleteKey(k.id, k.name)}
                        />
                      ) : (
                        <ChipButton
                          label="[x] Revoke"
                          tone="warn"
                          onClick={() => onRevokeKey(k.id)}
                        />
                      )}
                    </box>
                  </box>
                );
              })
            )}
          </scrollbox>
        </box>
      ) : (
        <box flexDirection="column" flexGrow={1} gap={1}>
          <box flexDirection="row" gap={3}>
            {/* 00 / ENDPOINTS */}
            <box flexGrow={1} flexDirection="column">
              <SectionHeader index="00" title="ENDPOINTS" right="Click Copy" />
              {(
                [
                  ["Base URL", baseUrl],
                  [
                    "Chat",
                    `${baseUrl}${info?.endpoints.chat_completions ?? "/v1/chat/completions"}`,
                  ],
                  ["Responses", `${baseUrl}${info?.endpoints.responses ?? "/v1/responses"}`],
                  ["Messages", `${baseUrl}${info?.endpoints.messages ?? "/v1/messages"}`],
                  ["Models", `${baseUrl}${info?.endpoints.models ?? "/v1/models"}`],
                  ["Embeddings", `${baseUrl}${info?.endpoints.embeddings ?? "/v1/embeddings"}`],
                ] as const
              ).map(([lbl, url]) => (
                <box
                  key={lbl}
                  flexDirection="row"
                  justifyContent="space-between"
                  alignItems="center"
                >
                  <text>
                    <span fg={THEME.fgDim}>{padTrunc(lbl, 11)} </span>
                    <span fg={THEME.fg}>{url}</span>
                  </text>
                  <ChipButton label="Copy" onClick={() => onCopy(url, lbl)} />
                </box>
              ))}
            </box>

            {/* 01 / CODE EXAMPLES */}
            <box flexGrow={1} flexDirection="column">
              <SectionHeader
                index="01"
                title={`CODE (${state.snippetModel})`}
                right={
                  <box flexDirection="row" gap={1}>
                    {(["curl", "python", "typescript"] as const).map((l) => (
                      <ChipButton
                        key={l}
                        label={l}
                        active={state.snippetLang === l}
                        onClick={() => onSelectSnippetLang(l)}
                      />
                    ))}
                    <ChipButton
                      label="Copy"
                      onClick={() =>
                        onCopy(
                          buildCodeSnippet(state.snippetLang, baseUrl, state.snippetModel),
                          state.snippetLang,
                        )
                      }
                    />
                  </box>
                }
              />
              <box
                backgroundColor="#0c0a14"
                border
                borderStyle="single"
                borderColor={THEME.track}
                padding={1}
              >
                <text fg={THEME.fg}>
                  {buildCodeSnippet(state.snippetLang, baseUrl, state.snippetModel)}
                </text>
              </box>
            </box>
          </box>

          {/* 02 / CLIENT SETUP GUIDES */}
          <box flexDirection="column">
            <SectionHeader
              index="02"
              title="CLIENT SETUP GUIDES"
              right={
                <box flexDirection="row" gap={1}>
                  {(
                    [
                      ["claude-code", "Claude Code"],
                      ["codex", "Codex CLI"],
                      ["cc-switch", "CC Switch"],
                    ] as const
                  ).map(([id, lbl]) => (
                    <ChipButton
                      key={id}
                      label={lbl}
                      active={state.setupGuide === id}
                      onClick={() => onSelectGuide(id)}
                    />
                  ))}
                  <ChipButton
                    label="Copy"
                    onClick={() =>
                      onCopy(
                        buildSetupGuide(state.setupGuide, baseUrl, state.snippetModel),
                        state.setupGuide,
                      )
                    }
                  />
                </box>
              }
            />
            <box
              backgroundColor="#0c0a14"
              border
              borderStyle="single"
              borderColor={THEME.track}
              padding={1}
            >
              <text fg={THEME.fg}>
                {buildSetupGuide(state.setupGuide, baseUrl, state.snippetModel)}
              </text>
            </box>
          </box>
        </box>
      )}
    </box>
  );
}
