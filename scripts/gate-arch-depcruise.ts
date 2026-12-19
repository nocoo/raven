#!/usr/bin/env bun
/** Depcruise runner with TS-6 bun-store shim + empty-cruise guard. */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, symlinkSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..");
const bunStore = join(REPO_ROOT, "node_modules", ".bun");
if (!existsSync(bunStore)) {
  console.error("✗ node_modules/.bun not found — run bun install");
  process.exit(1);
}
const entries = readdirSync(bunStore);
const ts6 = entries.find((n) => n === "typescript@6.0.3");
const depStores = entries
  .filter((n) => n.startsWith("dependency-cruiser@"))
  .map((n) => join(bunStore, n, "node_modules"));
if (!ts6 || depStores.length === 0) {
  console.error("✗ missing dependency-cruiser or typescript@6.0.3 in node_modules/.bun");
  process.exit(1);
}
const ts6Real = join(bunStore, ts6, "node_modules", "typescript");
for (const depStore of depStores) {
  const shim = join(depStore, "typescript");
  if (!existsSync(shim)) symlinkSync(relative(depStore, ts6Real), shim, "dir");
}

const proc = spawnSync(
  "bunx",
  ["--bun", "depcruise", "--config", "dependency-cruiser.config.cjs", "packages/proxy/src"],
  { cwd: REPO_ROOT, stdio: ["inherit", "pipe", "inherit"] },
);
const output = proc.stdout?.toString() ?? "";
process.stdout.write(output);
if (proc.status !== 0) process.exit(proc.status ?? 1);

const match = output.match(/\((\d+) modules,\s*(\d+) dependencies cruised\)/);
const modules = match?.[1] ? Number.parseInt(match[1], 10) : 0;
const deps = match?.[2] ? Number.parseInt(match[2], 10) : 0;
if (modules === 0 || deps === 0) {
  console.error(`✗ depcruise cruised ${modules} modules / ${deps} deps — TS parser disabled`);
  process.exit(1);
}
