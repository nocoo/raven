import {
  copilotBaseUrl,
  copilotHeaders,
  GITHUB_API_BASE_URL,
  GITHUB_APP_SCOPES,
  GITHUB_BASE_URL,
  GITHUB_CLIENT_ID,
  GITHUB_ENDPOINTS,
  githubHeaders,
  isPlainHttpsOrigin,
  standardHeaders,
  type GitHubEndpoints,
} from "../lib/api-config";
import { HTTPError } from "../lib/error";
import { getProxyUrl } from "../lib/socks5-bridge";
import { state } from "../lib/state";
import { logger } from "../util/logger";

export interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

export interface Model {
  capabilities: {
    family: string;
    limits: {
      max_context_window_tokens: number | null;
      max_output_tokens: number | null;
      max_prompt_tokens: number | null;
      max_inputs: number | null;
    };
    object: string;
    supports: {
      tool_calls: boolean | null;
      parallel_tool_calls: boolean | null;
      dimensions: boolean | null;
      reasoning_effort?: string[];
      adaptive_thinking?: boolean;
      max_thinking_budget?: number;
    };
    tokenizer: string;
    type: string;
  };
  id: string;
  model_picker_enabled: boolean;
  name: string;
  object: string;
  preview: boolean;
  vendor: string;
  version: string;
  policy: { state: string; terms: string } | null;
  supported_endpoints?: string[];
}

export interface ModelsResponse {
  data: Model[];
  object: string;
}

async function fetchJson<T>(
  upstream: "github" | "copilot",
  url: string,
  errorMsg: string,
  init: RequestInit,
): Promise<T> {
  const proxyUrl = getProxyUrl(upstream, state);
  const res = await fetch(url, {
    ...init,
    ...(proxyUrl ? { proxy: proxyUrl } : {}),
  } as RequestInit);
  if (!res.ok) throw await HTTPError.fromResponse(errorMsg, res);
  return (await res.json()) as T;
}

export function parseCopilotApiBaseUrl(
  value: unknown,
  githubEndpoints: GitHubEndpoints = GITHUB_ENDPOINTS,
): string | null {
  if (value === undefined) return null;
  if (typeof value === "string") {
    try {
      const url = new URL(value);
      const allowed = githubEndpoints.isEnterprise
        ? url.hostname === new URL(githubEndpoints.copilotApiBaseUrl).hostname
        : /^api(?:\.[a-z0-9-]+)*\.githubcopilot\.com$/.test(url.hostname);
      if (isPlainHttpsOrigin(url) && allowed) return url.origin;
    } catch {
      /* reject malformed destinations without echoing them */
    }
  }
  throw new Error("Invalid Copilot API endpoint in token response");
}

export const getCopilotToken = async () => {
  const grant = await fetchJson<{
    expires_at: number;
    refresh_in: number;
    token: string;
    endpoints?: { api?: string };
  }>("github", `${GITHUB_API_BASE_URL}/copilot_internal/v2/token`, "Failed to get Copilot token", {
    headers: githubHeaders(state),
    redirect: "manual",
  });
  return { ...grant, api_base_url: parseCopilotApiBaseUrl(grant.endpoints?.api) };
};

export const getCopilotUsage = () =>
  fetchJson<Record<string, unknown>>(
    "github",
    `${GITHUB_API_BASE_URL}/copilot_internal/user`,
    "Failed to get Copilot usage",
    { headers: githubHeaders(state) },
  );

export const getDeviceCode = () =>
  fetchJson<DeviceCodeResponse>(
    "github",
    `${GITHUB_BASE_URL}/login/device/code`,
    "Failed to get device code",
    {
      method: "POST",
      headers: standardHeaders(),
      body: JSON.stringify({ client_id: GITHUB_CLIENT_ID, scope: GITHUB_APP_SCOPES }),
    },
  );

export const getGitHubUser = () =>
  fetchJson<{ login: string }>(
    "github",
    `${GITHUB_API_BASE_URL}/user`,
    "Failed to get GitHub user",
    {
      headers: { authorization: `token ${state.githubToken}`, ...standardHeaders() },
    },
  );

export const getModels = () =>
  fetchJson<ModelsResponse>("copilot", `${copilotBaseUrl(state)}/models`, "Failed to get models", {
    headers: copilotHeaders(state),
    signal: AbortSignal.timeout(10_000),
  });

export async function pollAccessToken(deviceCode: DeviceCodeResponse): Promise<string> {
  const sleepMs = (deviceCode.interval + 1) * 1000;
  logger.debug(`Polling access token with interval of ${sleepMs}ms`);
  while (true) {
    const proxyUrl = getProxyUrl("github", state);
    const res = await fetch(`${GITHUB_BASE_URL}/login/oauth/access_token`, {
      method: "POST",
      headers: standardHeaders(),
      body: JSON.stringify({
        client_id: GITHUB_CLIENT_ID,
        device_code: deviceCode.device_code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }),
      ...(proxyUrl ? { proxy: proxyUrl } : {}),
    } as RequestInit);
    if (!res.ok) {
      await Bun.sleep(sleepMs);
      logger.error("Failed to poll access token", { status: res.status });
      continue;
    }
    const { access_token } = (await res.json()) as { access_token?: string };
    if (access_token) return access_token;
    await Bun.sleep(sleepMs);
  }
}
