import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export const ALLOWED_FALLBACK_KEYS = [
  "RAVEN_INTERNAL_KEY",
  "RAVEN_PROXY_URL",
  "RAVEN_PORT",
] as const;

export function parseEnvFile(content: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const stripped = trimmed.replace(/^export\s+/, "");
    const eqIdx = stripped.indexOf("=");
    if (eqIdx <= 0) continue;

    const key = stripped.slice(0, eqIdx).trim();
    let val = stripped.slice(eqIdx + 1).trim();
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

export function resolveEnvWithFallback(
  baseEnv: NodeJS.ProcessEnv,
  candidateFiles: readonly string[],
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...baseEnv };
  for (const filePath of candidateFiles) {
    if (!existsSync(filePath)) continue;
    let raw: string;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    const parsed = parseEnvFile(raw);
    for (const key of ALLOWED_FALLBACK_KEYS) {
      if (!result[key] && parsed[key]) {
        result[key] = parsed[key];
      }
    }
  }
  return result;
}

export function getDefaultEnvCandidates(baseDir: string): string[] {
  return [
    resolve(baseDir, "../.env.local"),
    resolve(baseDir, "../../dashboard/.env.local"),
    resolve(baseDir, "../../proxy/.env.local"),
    resolve(baseDir, "../../../.env.local"),
  ];
}
