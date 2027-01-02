import { getDefaultDbPath, getDefaultEdgeSecretsPath, getDefaultTokenPath } from "./lib/paths";
import type { RuntimeMode } from "./lib/version";

const VALID_RUNTIME_MODES = new Set<RuntimeMode>(["proxy", "hybrid", "edge"]);

export interface Config {
  port: number;
  host: string | undefined;
  apiKey: string;
  internalKey: string;
  tokenPath: string;
  dbPath: string;
  edgeSecretsPath: string;
  logLevel: "debug" | "info" | "warn" | "error";
  baseUrl: string;
  runtimeMode: RuntimeMode;
  webEnabled: boolean;
}

export function parseHost(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  let cliHost: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--host") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error('Missing value for "--host"');
      }
      cliHost = next;
      i++;
    } else if (arg?.startsWith("--host=")) {
      cliHost = arg.slice("--host=".length);
      if (!cliHost.trim()) {
        throw new Error('Missing value for "--host"');
      }
    }
  }

  const raw = (cliHost ?? env.RAVEN_HOST ?? "").trim();
  return raw === "" ? undefined : raw;
}

export function parseRuntimeMode(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): RuntimeMode {
  let cliMode: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mode") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error('Missing value for "--mode" (expected proxy, hybrid, or edge)');
      }
      cliMode = next;
      i++;
    } else if (arg?.startsWith("--mode=")) {
      cliMode = arg.slice("--mode=".length);
    }
  }

  const raw = (cliMode ?? env.RAVEN_MODE ?? "proxy").trim().toLowerCase();
  if (!VALID_RUNTIME_MODES.has(raw as RuntimeMode)) {
    throw new Error(`Invalid Raven mode "${raw}" (expected proxy, hybrid, or edge)`);
  }
  return raw as RuntimeMode;
}

export function parseWebEnabled(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  defaultEnabled = false,
): boolean {
  let cliValue: boolean | undefined;
  for (const arg of argv) {
    if (arg === "--web") cliValue = true;
    else if (arg === "--no-web") cliValue = false;
  }
  if (cliValue !== undefined) return cliValue;

  const rawEnv = env.RAVEN_WEB?.trim().toLowerCase();
  if (rawEnv === undefined || rawEnv === "") return defaultEnabled;
  if (rawEnv === "1" || rawEnv === "true") return true;
  if (rawEnv === "0" || rawEnv === "false") return false;
  throw new Error(`Invalid RAVEN_WEB value "${env.RAVEN_WEB}" (expected 0, 1, false, or true)`);
}

export function loadConfig(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): Config {
  const port = parseInt(env.RAVEN_PORT ?? "7024", 10);
  const host = parseHost(argv, env);
  const apiKey = env.RAVEN_API_KEY ?? "";
  const internalKey = env.RAVEN_INTERNAL_KEY ?? "";
  const tokenPath = getDefaultTokenPath();
  const dbPath = getDefaultDbPath();
  const edgeSecretsPath = getDefaultEdgeSecretsPath();
  const logLevel = (env.RAVEN_LOG_LEVEL ?? "info") as Config["logLevel"];
  const baseUrl = env.RAVEN_BASE_URL ?? "";
  const runtimeMode = parseRuntimeMode(argv, env);
  const webEnabled = parseWebEnabled(argv, env, false);

  return {
    port,
    host,
    apiKey,
    internalKey,
    tokenPath,
    dbPath,
    edgeSecretsPath,
    logLevel,
    baseUrl,
    runtimeMode,
    webEnabled,
  };
}
