#!/usr/bin/env bun
/** Asserts the built image's Next app-paths-manifest covers every source app entry. */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const APP_DIR = "packages/dashboard/src/app";
const ENTRY_RE = /\/(route|page)\.(ts|tsx|js|jsx)$/;

const manifestPath = process.argv[2];
if (!manifestPath) {
  console.error("Usage: docker-publish-verify-image-routes.ts <app-paths-manifest.json>");
  process.exit(1);
}
const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
const missing = files
  .flatMap((file) => {
    if (!file.startsWith(`${APP_DIR}/`)) return [];
    const m = ENTRY_RE.exec(file);
    return m ? [`${file.slice(APP_DIR.length, m.index)}/${m[1]}`] : [];
  })
  .filter((key) => !(key in manifest))
  .sort();

if (missing.length > 0) {
  for (const key of missing) console.error(`✗ Image app-paths-manifest is missing ${key}`);
  process.exit(1);
}
console.log(
  `✓ Image app-paths-manifest covers all source app entries (${Object.keys(manifest).length} keys)`,
);
