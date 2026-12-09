export interface ClientIdentity {
  sessionId: string;
  clientName: string;
  clientVersion: string | null;
}

const UA_CLIENTS: Record<string, string> = {
  "claude-code": "Claude Code",
  cursor: "Cursor",
  continue: "Continue",
  windsurf: "Windsurf",
  aider: "Aider",
  cline: "Cline",
  "anthropic-python": "Anthropic Python SDK",
  "anthropic-typescript": "Anthropic TS SDK",
  "openai-python": "OpenAI Python SDK",
  "openai-node": "OpenAI Node SDK",
};

export function parseUserAgent(ua: string | null): { name: string; version: string | null } {
  if (!ua) return { name: "Unknown", version: null };
  const slash = ua.indexOf("/");
  if (slash > 0) {
    const known = UA_CLIENTS[ua.slice(0, slash)];
    if (known) return { name: known, version: ua.slice(slash + 1).split(" ")[0] ?? null };
  }
  return { name: ua.split(" ")[0] ?? ua, version: null };
}

export function deriveClientIdentity(
  anthropicUserId: string | null,
  userAgent: string | null,
  accountName: string,
  openaiUser: string | null,
): ClientIdentity {
  const { name, version } = parseUserAgent(userAgent);
  const sessionId =
    anthropicUserId ||
    (openaiUser ? `${openaiUser}::${name}::${accountName}` : `${name}::${accountName}`);
  return { sessionId, clientName: name, clientVersion: version };
}
