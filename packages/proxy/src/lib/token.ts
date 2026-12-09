import fs from "node:fs/promises";
import { getCopilotToken, getDeviceCode, getGitHubUser, pollAccessToken } from "../services/github";
import { logger } from "../util/logger";
import { HTTPError } from "./error";
import { PATHS } from "./paths";
import { state } from "./state";
import { bootstrap as sentinelBootstrap, type SentinelHandle } from "./token-sentinel";

export interface TimerFactory {
  setTimeout: typeof globalThis.setTimeout;
  clearTimeout: typeof globalThis.clearTimeout;
}

const defaultTimers: TimerFactory = {
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
};

let sentinelHandle: SentinelHandle | null = null;

export const setupCopilotToken = async (timers: TimerFactory = defaultTimers) => {
  stopCopilotTokenSentinel();
  const { token, refresh_in, api_base_url } = await getCopilotToken();
  sentinelHandle = sentinelBootstrap({
    token,
    apiBaseUrl: api_base_url,
    refreshInSeconds: refresh_in,
    timers,
  });
  logger.debug("GitHub Copilot Token fetched successfully!");
};

export const stopCopilotTokenSentinel = (): void => {
  if (!sentinelHandle) return;
  sentinelHandle.stop();
  sentinelHandle = null;
};

export async function setupGitHubToken(options?: { force: boolean | null }): Promise<void> {
  try {
    const githubToken = await fs.readFile(PATHS.GITHUB_TOKEN_PATH, "utf8");
    if (githubToken && !options?.force) {
      state.githubToken = githubToken;
      logger.info(`Logged in as ${(await getGitHubUser()).login}`);
      return;
    }
    logger.info("Not logged in, getting new access token");
    const response = await getDeviceCode();
    logger.info(`Please enter the code "${response.user_code}" in ${response.verification_uri}`);
    const token = await pollAccessToken(response);
    await fs.writeFile(PATHS.GITHUB_TOKEN_PATH, token);
    state.githubToken = token;
    logger.info(`Logged in as ${(await getGitHubUser()).login}`);
  } catch (error) {
    logger.error(
      error instanceof HTTPError
        ? "Failed to get GitHub token (HTTP)"
        : "Failed to get GitHub token",
      {
        error: String(error),
      },
    );
    throw error;
  }
}
