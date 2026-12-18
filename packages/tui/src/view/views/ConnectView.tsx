/** @jsxImportSource @opentui/react */
import { computeConnectKeysColumns } from "../../viewmodel/columns.ts";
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
  width,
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
  width: number;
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
  const keyCols = computeConnectKeysColumns(Math.max(60, width - 4));
  const activeCount = state.keys.filter((k) => !k.revoked_at).length;
  const gp = state.globalIpPolicy;
  const info = state.connectionInfo;
  const baseUrl = info?.base_url ?? "http://localhost:7024";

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
        <text fg={THEME.fgDim} wrapMode="none">
          {activeCount} active keys · {baseUrl}
        </text>
      </box>

      {state.connectSubTab === "keys" ? (
        <box flexDirection="column" flexGrow={1} minHeight={0}>
          <SectionHeader
            index="00"
            title="API KEYS MANAGEMENT"
            right={
              <box flexShrink={0} flexDirection="row" gap={1} alignItems="center">
                <text fg={gp?.enabled ? THEME.accent : THEME.fgDim} wrapMode="none">
                  Global IP: {gp?.enabled ? `Whitelist (${gp.ranges.length})` : "Unrestricted"}
                </text>
                <ChipButton label="[g] Global IP" onClick={onOpenGlobalIP} />
                <ChipButton label="[n] + Create Key" tone="primary" onClick={onOpenCreateKey} />
              </box>
            }
          />
          <box
            flexShrink={0}
            flexDirection="row"
            justifyContent="space-between"
            alignItems="center"
          >
            <text fg={THEME.fgMuted} wrapMode="none">
              {padTrunc("NAME", keyCols.nameCols)}{" "}
              {keyCols.showPrefix ? `${padTrunc("PREFIX", 14)} ` : ""}
              {keyCols.showCreated ? `${padTrunc("CREATED", 11)} ` : ""}
              {keyCols.showLastUsed ? `${padTrunc("LAST USED", 11)} ` : ""}
              {padTrunc("STATUS", 9)}
              {keyCols.showIpPolicy ? ` ${padTrunc("IP POLICY", keyCols.ipPolicyCols)}` : ""}
            </text>
            <text fg={THEME.fgMuted} wrapMode="none">
              ACTIONS
            </text>
          </box>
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
                    flexShrink={0}
                    flexDirection="row"
                    justifyContent="space-between"
                    alignItems="center"
                    backgroundColor={bg}
                    onMouseDown={() => onSelectKey(k.id)}
                  >
                    <text wrapMode="none" bg={bg}>
                      <span fg={THEME.fg}>{padTrunc(k.name, keyCols.nameCols)} </span>
                      {keyCols.showPrefix && (
                        <span fg={THEME.fgDim}>{padTrunc(`${k.key_prefix}...`, 14)} </span>
                      )}
                      {keyCols.showCreated && (
                        <span fg={THEME.fgMuted}>{padTrunc(formatDateYmd(k.created_at), 11)} </span>
                      )}
                      {keyCols.showLastUsed && (
                        <span fg={THEME.fgDim}>
                          {padTrunc(k.last_used_at ? formatAge(k.last_used_at) : "Never", 11)}{" "}
                        </span>
                      )}
                      <span fg={k.revoked_at ? THEME.err : THEME.ok}>
                        {padTrunc(k.revoked_at ? "REVOKED" : "ACTIVE", 9)}
                      </span>
                      {keyCols.showIpPolicy && (
                        <span fg={kp?.enabled ? THEME.accent : THEME.fgDim}>
                          {" "}
                          {padTrunc(ipLabel, keyCols.ipPolicyCols)}
                        </span>
                      )}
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
        <box flexDirection="column" flexGrow={1} minHeight={0} gap={1}>
          <box flexShrink={0} flexDirection="row" gap={3}>
            {/* 00 / ENDPOINTS */}
            <box flexGrow={2} flexBasis={0} minWidth={0} flexShrink={0} flexDirection="column">
              <SectionHeader index="00" title="ENDPOINTS" right="Click Copy" />
              {(
                [
                  ["Base URL", baseUrl, baseUrl],
                  [
                    "Chat",
                    info?.endpoints.chat_completions ?? "/v1/chat/completions",
                    `${baseUrl}${info?.endpoints.chat_completions ?? "/v1/chat/completions"}`,
                  ],
                  [
                    "Responses",
                    info?.endpoints.responses ?? "/v1/responses",
                    `${baseUrl}${info?.endpoints.responses ?? "/v1/responses"}`,
                  ],
                  [
                    "Messages",
                    info?.endpoints.messages ?? "/v1/messages",
                    `${baseUrl}${info?.endpoints.messages ?? "/v1/messages"}`,
                  ],
                  [
                    "Models",
                    info?.endpoints.models ?? "/v1/models",
                    `${baseUrl}${info?.endpoints.models ?? "/v1/models"}`,
                  ],
                  [
                    "Embeddings",
                    info?.endpoints.embeddings ?? "/v1/embeddings",
                    `${baseUrl}${info?.endpoints.embeddings ?? "/v1/embeddings"}`,
                  ],
                ] as const
              ).map(([lbl, display, copyTarget]) => (
                <box
                  key={lbl}
                  flexShrink={0}
                  flexDirection="row"
                  justifyContent="space-between"
                  alignItems="center"
                  gap={1}
                >
                  <text wrapMode="none">
                    <span fg={THEME.fgDim}>{padTrunc(lbl, 11)} </span>
                    <span fg={THEME.fg}>{display}</span>
                  </text>
                  <ChipButton label="Copy" onClick={() => onCopy(copyTarget, lbl)} />
                </box>
              ))}
            </box>

            {/* 01 / CODE EXAMPLES */}
            <box flexGrow={3} flexBasis={0} minWidth={0} flexShrink={0} flexDirection="column">
              <SectionHeader
                index="01"
                title={`CODE (${state.snippetModel})`}
                right={
                  <box flexShrink={0} flexDirection="row" gap={1}>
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
                flexShrink={0}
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
          <box flexDirection="column" flexGrow={1} minHeight={0}>
            <SectionHeader
              index="02"
              title="CLIENT SETUP GUIDES"
              right={
                <box flexShrink={0} flexDirection="row" gap={1}>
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
              flexGrow={1}
              minHeight={0}
              backgroundColor="#0c0a14"
              border
              borderStyle="single"
              borderColor={THEME.track}
              paddingX={1}
            >
              <scrollbox flexGrow={1} scrollY>
                <text fg={THEME.fg}>
                  {buildSetupGuide(state.setupGuide, baseUrl, state.snippetModel)}
                </text>
              </scrollbox>
            </box>
          </box>
        </box>
      )}
    </box>
  );
}
