import { randomUUID } from "node:crypto";
import type { UpstreamRecord } from "../core/routing-types";
import type { State } from "./state";

export const VSCODE_VERSION_FALLBACK = "1.117.0";
export const COPILOT_CHAT_VERSION_FALLBACK = "0.45.1";
const API_VERSION = "2025-10-01";
const GHE_HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ghe\.com$/;

export const standardHeaders = () => ({
  "content-type": "application/json",
  accept: "application/json",
});

export interface GitHubEndpoints {
  host: string;
  webBaseUrl: string;
  apiBaseUrl: string;
  copilotApiBaseUrl: string;
  isEnterprise: boolean;
}

export function isPlainHttpsOrigin(url: URL): boolean {
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    url.pathname === "/" &&
    !url.search &&
    !url.hash
  );
}

export function resolveGitHubEndpoints(value?: string): GitHubEndpoints {
  const configured = value?.trim();
  if (!configured) {
    return {
      host: "github.com",
      webBaseUrl: "https://github.com",
      apiBaseUrl: "https://api.github.com",
      copilotApiBaseUrl: "https://api.githubcopilot.com",
      isEnterprise: false,
    };
  }
  let url: URL;
  try {
    url = new URL(configured.includes("://") ? configured : `https://${configured}`);
  } catch {
    throw new Error("RAVEN_GITHUB_HOST must be github.com or a SUBDOMAIN.ghe.com hostname");
  }
  const host = url.hostname.toLowerCase();
  if (!isPlainHttpsOrigin(url) || (host !== "github.com" && !GHE_HOST_PATTERN.test(host))) {
    throw new Error("RAVEN_GITHUB_HOST must be github.com or a SUBDOMAIN.ghe.com hostname");
  }
  if (host === "github.com") return resolveGitHubEndpoints();
  return {
    host,
    webBaseUrl: `https://${host}`,
    apiBaseUrl: `https://api.${host}`,
    copilotApiBaseUrl: `https://copilot-api.${host}`,
    isEnterprise: true,
  };
}

export const GITHUB_ENDPOINTS = resolveGitHubEndpoints(process.env.RAVEN_GITHUB_HOST);
export const GITHUB_API_BASE_URL = GITHUB_ENDPOINTS.apiBaseUrl;
export const GITHUB_BASE_URL = GITHUB_ENDPOINTS.webBaseUrl;
export const GITHUB_CLIENT_ID = "Iv1.b507a08c87ecfe98";
export const GITHUB_APP_SCOPES = "read:user";

const editorMetaHeaders = (state: State) => {
  const ver = state.copilotChatVersion ?? COPILOT_CHAT_VERSION_FALLBACK;
  return {
    "editor-version": `vscode/${state.vsCodeVersion}`,
    "editor-plugin-version": `copilot-chat/${ver}`,
    "user-agent": `GitHubCopilotChat/${ver}`,
    "x-github-api-version": API_VERSION,
    "x-vscode-user-agent-library-version": "electron-fetch",
  };
};

export const copilotBaseUrl = (state: State, endpoints: GitHubEndpoints = GITHUB_ENDPOINTS) =>
  state.copilotApiBaseUrl ??
  (endpoints.isEnterprise || state.accountType === "individual"
    ? endpoints.copilotApiBaseUrl
    : `https://api.${state.accountType}.githubcopilot.com`);

export const copilotHeadersForToken = (state: State, token: string | null, vision = false) => ({
  Authorization: `Bearer ${token ?? ""}`,
  "content-type": "application/json",
  "copilot-integration-id": "vscode-chat",
  "openai-intent": "conversation-panel",
  "x-interaction-type": "conversation-panel",
  "x-request-id": randomUUID(),
  ...editorMetaHeaders(state),
  ...(vision ? { "copilot-vision-request": "true" } : {}),
});

export const copilotHeaders = (state: State, vision = false) =>
  copilotHeadersForToken(state, state.copilotToken, vision);

export const githubHeaders = (state: State) => ({
  ...standardHeaders(),
  authorization: `token ${state.githubToken}`,
  ...editorMetaHeaders(state),
});

export type AuthStyle = "bearer" | "x-api-key";

export function buildAuthHeaders(apiKey: string, style: AuthStyle): Record<string, string> {
  return style === "bearer"
    ? { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" }
    : {
        "x-api-key": apiKey,
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
      };
}

export function buildProviderAuthHeaders(
  provider: Pick<UpstreamRecord, "format" | "api_key" | "auth_style">,
): Record<string, string> {
  if (provider.auth_style) return buildAuthHeaders(provider.api_key, provider.auth_style);
  if (provider.format === "anthropic_messages") {
    return {
      ...buildAuthHeaders(provider.api_key, "x-api-key"),
      Authorization: `Bearer ${provider.api_key}`,
    };
  }
  return buildAuthHeaders(provider.api_key, "bearer");
}
