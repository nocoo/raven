import { readFileSync } from "node:fs";
import { join } from "node:path";

declare const RAVEN_BUILD_VERSION: string | undefined;

export const RAVEN_VERSION: string = (() => {
  if (typeof RAVEN_BUILD_VERSION === "string") return RAVEN_BUILD_VERSION;
  try {
    const pkg = JSON.parse(
      readFileSync(join(import.meta.dir, "../../../../package.json"), "utf-8"),
    ) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : "unknown";
  } catch {
    return "unknown";
  }
})();

export type RuntimeMode = "proxy" | "hybrid" | "edge";

export function formatCapabilitiesHeader(mode: RuntimeMode): string {
  const parts = ["decompress=gzip,deflate,zstd"];
  if (mode === "proxy") parts.push("codec=cas-v1");
  parts.push("pre_dispatch=1");
  return parts.join("; ");
}
