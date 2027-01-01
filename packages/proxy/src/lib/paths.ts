import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const APP_NAME = "raven";

export type Platform = "darwin" | "linux" | "win32" | "other";
export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;

export function getPlatform(): Platform {
  const p = process.platform;
  return p === "darwin" || p === "linux" || p === "win32" ? p : "other";
}

function resolveDir(kind: "config" | "data"): string {
  const env = kind === "config" ? process.env.RAVEN_CONFIG_DIR : process.env.RAVEN_DATA_DIR;
  if (env) return env;
  const home = os.homedir();
  const p = getPlatform();
  if (p === "darwin") return path.join(home, "Library", "Application Support", APP_NAME);
  if (p === "win32") {
    const base =
      kind === "config"
        ? process.env.APPDATA || path.join(home, "AppData", "Roaming")
        : process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return path.join(base, APP_NAME);
  }
  const xdg =
    kind === "config"
      ? (p === "linux" && process.env.XDG_CONFIG_HOME) || path.join(home, ".config")
      : (p === "linux" && process.env.XDG_DATA_HOME) || path.join(home, ".local", "share");
  return path.join(xdg, APP_NAME);
}

export const getConfigDir = (): string => resolveDir("config");
export const getDataDir = (): string => resolveDir("data");
export const getDefaultTokenPath = (): string =>
  process.env.RAVEN_TOKEN_PATH || path.join(getConfigDir(), "github_token");
export const getDefaultDbPath = (): string =>
  process.env.RAVEN_DB_PATH || path.join(getDataDir(), "raven.db");
export const getDefaultEdgeSecretsPath = (): string =>
  process.env.RAVEN_EDGE_SECRETS_PATH || path.join(getConfigDir(), "edge_secrets.json");

export const PATHS = {
  APP_DIR: getConfigDir(),
  GITHUB_TOKEN_PATH: getDefaultTokenPath(),
};

export async function ensureConfigDir(dir = getConfigDir()): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
}

export async function ensureGitHubTokenFile(tokenPath = getDefaultTokenPath()): Promise<void> {
  await ensureConfigDir(path.dirname(tokenPath));
  try {
    await fs.access(tokenPath, fs.constants.W_OK);
  } catch {
    await fs.writeFile(tokenPath, "");
    await fs.chmod(tokenPath, FILE_MODE);
  }
}

export async function ensurePaths(): Promise<void> {
  await ensureConfigDir(PATHS.APP_DIR);
  await ensureGitHubTokenFile(PATHS.GITHUB_TOKEN_PATH);
}
