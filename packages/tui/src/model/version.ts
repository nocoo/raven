import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT_PKG_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../package.json",
);

export function readRootVersion(pkgPath: string = DEFAULT_ROOT_PKG_PATH): string {
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.trim()
      ? parsed.version.trim()
      : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const TUI_VERSION: string = readRootVersion();

export function formatVersionBadge(
  liveVersion?: string | null,
  fallbackVersion: string = TUI_VERSION,
): string {
  const chosen = liveVersion?.trim() ? liveVersion.trim() : fallbackVersion;
  const clean = chosen.replace(/^[vV]/, "");
  return `v${clean || "0.0.0"}`;
}
