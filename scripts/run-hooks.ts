import { existsSync, readFileSync } from "node:fs";

interface Task {
  name: string;
  gate: string;
  cmd?: string[];
  run?: () => Promise<{ ok: boolean; output: string }>;
}

const LINT_PATH_RE =
  /^(packages\/(proxy|dashboard|tui)\/(src|test)\/.*\.(ts|tsx|js|jsx)|scripts\/.*\.ts)$/;
const BIOME_ARGS = [
  "bunx",
  "biome",
  "check",
  "--no-errors-on-unmatched",
  "--error-on-warnings",
  "--max-diagnostics=500",
];

async function runCmd(cmd: string[]): Promise<{ ok: boolean; output: string }> {
  try {
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { ok: (await proc.exited) === 0, output: out + err };
  } catch (err) {
    return { ok: false, output: String(err) };
  }
}

async function runStagedLint(): Promise<{ ok: boolean; output: string }> {
  const file = process.env.RAVEN_STAGED_PATHS_FILE;
  const paths = file
    ? readFileSync(file, "utf8")
        .split("\n")
        .map((s) => s.trim())
        .filter((p) => LINT_PATH_RE.test(p) && existsSync(p))
    : [];
  return paths.length === 0 ? { ok: true, output: "" } : runCmd([...BIOME_ARGS, ...paths]);
}

const HOOKS: Record<string, Task[]> = {
  "pre-commit": [
    { name: "coverage", gate: "L1", cmd: ["bun", "run", "gate:coverage"] },
    { name: "dashboard-tests", gate: "L1", cmd: ["bun", "run", "--filter", "dashboard", "test"] },
    { name: "tui-tests", gate: "L1", cmd: ["bun", "run", "--filter", "@raven/tui", "test"] },
    {
      name: "scripts-tests",
      gate: "L1",
      cmd: ["bunx", "--bun", "vitest", "run", "--project", "scripts"],
    },
    { name: "typecheck", gate: "G1", cmd: ["bun", "run", "typecheck"] },
    { name: "staged-lint", gate: "G1", run: runStagedLint },
  ],
  "pre-push": [
    { name: "security", gate: "G2", cmd: ["bun", "run", "gate:security"] },
    { name: "coverage", gate: "L1", cmd: ["bun", "run", "gate:coverage"] },
    { name: "arch", gate: "G1", cmd: ["bun", "run", "gate:arch"] },
    { name: "lint", gate: "G1", cmd: ["bun", "run", "lint"] },
  ],
};

const mode = process.argv[2] ?? "";
const tasks = HOOKS[mode];
if (!tasks) {
  console.error("Usage: run-hooks.ts <pre-commit|pre-push>");
  process.exit(1);
}
if (mode === "pre-commit" && process.env.RAVEN_HOOK_INDEX !== "1") {
  console.error(
    "❌ pre-commit: must run from .husky/pre-commit index snapshot (RAVEN_HOOK_INDEX=1)",
  );
  process.exit(1);
}

const start = performance.now();
console.log(`🚀 ${mode} (parallel)\n`);
const results = await Promise.all(
  tasks.map(async (task) => ({
    task,
    ...(task.run ? await task.run() : await runCmd(task.cmd ?? [])),
  })),
);
const failed: string[] = [];
for (const r of results) {
  console.log(`${r.ok ? "✅" : "❌"} [${r.task.gate}] ${r.task.name}`);
  if (!r.ok) {
    console.log(r.output);
    failed.push(r.task.name);
  }
}
console.log(`\n⏱  ${((performance.now() - start) / 1000).toFixed(1)}s`);
if (failed.length > 0) {
  console.log(`\n❌ Failed: ${failed.join(", ")}`);
  process.exit(1);
}
console.log("\n✅ All gates passed");
