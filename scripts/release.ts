#!/usr/bin/env bun
/** Automated monorepo release: bump versions, sync bun.lock, update CHANGELOG, commit, tag, push, gh release. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { preserveLockfileSources } from "./lib/release-lockfile.ts";

const ROOT = resolve(import.meta.dir, "..");
const VERSION_FILES = ["package.json", "packages/dashboard/package.json"];
const CHANGELOG = resolve(ROOT, "CHANGELOG.md");
const BUN_LOCK = resolve(ROOT, "bun.lock");
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const CONVENTIONAL_RE = /^(\w+)(?:\(.+?\))?!?:\s*(.+)$/;
const SECTION_BY_TYPE: Record<string, "added" | "fixed" | "changed"> = {
  feat: "added",
  fix: "fixed",
};

function exec(
  cmd: string[],
  opts?: { inherit?: boolean; die?: string },
): { code: number; out: string } {
  const proc = Bun.spawnSync(cmd, {
    cwd: ROOT,
    stdio: opts?.inherit ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
  });
  const out = proc.stdout ? proc.stdout.toString().trim() : "";
  const err = proc.stderr ? proc.stderr.toString().trim() : "";
  if (proc.exitCode !== 0 && opts?.die) {
    console.error(`❌ ${opts.die}${err ? `\n${err}` : ""}`);
    process.exit(1);
  }
  return { code: proc.exitCode ?? 1, out };
}

function nextVersion(current: string, arg: string): string {
  const parts = current.split(".").map(Number) as [number, number, number];
  if (SEMVER_RE.test(arg)) {
    if (Bun.semver.order(arg, current) <= 0) {
      console.error(`❌ Explicit version ${arg} must be > ${current}`);
      process.exit(1);
    }
    return arg;
  }
  if (arg === "major") return `${parts[0] + 1}.0.0`;
  if (arg === "minor") return `${parts[0]}.${parts[1] + 1}.0`;
  if (arg === "patch") return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  console.error(`❌ Invalid bump "${arg}". Use: patch | minor | major | x.y.z`);
  process.exit(1);
}

function buildChangelog(version: string, lastTag?: string): string {
  const range = lastTag ? `${lastTag}..HEAD` : "HEAD";
  const raw = exec(["git", "log", range, "--format=%s"], { die: "Failed to read git log" }).out;
  const buckets = {
    added: [] as string[],
    changed: [] as string[],
    fixed: [] as string[],
    removed: [] as string[],
  };
  for (const subject of raw ? raw.split("\n") : []) {
    if (
      !subject ||
      subject.startsWith("Merge ") ||
      /^(?:release|chore): release v\d+\.\d+\.\d+$/i.test(subject)
    ) {
      continue;
    }
    const m = CONVENTIONAL_RE.exec(subject);
    const body = (m?.[2] ?? subject).trim();
    const desc = body ? body[0]?.toUpperCase() + body.slice(1) : body;
    let bucket: keyof typeof buckets = m?.[1]
      ? (SECTION_BY_TYPE[m[1].toLowerCase()] ?? "changed")
      : "changed";
    if (bucket === "changed" && /\b(remove|delete|drop)\b/i.test(subject)) bucket = "removed";
    if (!buckets[bucket].includes(desc)) buckets[bucket].push(desc);
  }
  const lines = [`## v${version}`];
  for (const [key, title] of [
    ["added", "Added"],
    ["changed", "Changed"],
    ["fixed", "Fixed"],
    ["removed", "Removed"],
  ] as const) {
    if (buckets[key].length > 0)
      lines.push("", `### ${title}`, ...buckets[key].map((x) => `- ${x}`));
  }
  return lines.join("\n");
}

function writeChangelog(section: string): void {
  if (!existsSync(CHANGELOG)) {
    writeFileSync(CHANGELOG, `# Changelog\n\n${section}\n`, "utf8");
    return;
  }
  const content = readFileSync(CHANGELOG, "utf8");
  const idx = content.indexOf("## v");
  const updated =
    idx === -1
      ? `${content.trimEnd()}\n\n${section}\n`
      : `${content.slice(0, idx)}${section}\n\n${content.slice(idx)}`;
  writeFileSync(CHANGELOG, updated, "utf8");
}

const args = process.argv.slice(2).filter((a) => a !== "--");
const dryRun = args.includes("--dry-run");
const bumpArg = args.find((a) => a !== "--dry-run") ?? "patch";

const dirty = exec(["git", "status", "--porcelain"], { die: "Failed to check git status" }).out;
if (dirty) {
  console.error(`❌ Working tree is not clean:\n${dirty}`);
  process.exit(1);
}
const branch = exec(["git", "symbolic-ref", "--short", "HEAD"], { die: "Detached HEAD" }).out;
const ghAuthed = exec(["gh", "auth", "status"]).code === 0;
const current = (
  JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as { version: string }
).version;
const version = nextVersion(current, bumpArg);
const lastTag = exec(["git", "describe", "--tags", "--abbrev=0"]).out || undefined;
const changelog = buildChangelog(version, lastTag);

console.log(
  `📦 raven release ${current} → ${version} (${bumpArg}, branch=${branch}, lastTag=${lastTag ?? "none"})`,
);
console.log(`\n${changelog}\n`);
if (dryRun) {
  console.log(`🏜️  Dry-run complete for v${version}`);
  process.exit(0);
}

for (const rel of VERSION_FILES) {
  const abs = resolve(ROOT, rel);
  const text = readFileSync(abs, "utf8");
  const pkg = JSON.parse(text) as { version?: string | null };
  const from = pkg.version == null ? `"version": null` : `"version": "${pkg.version}"`;
  const updated = text.replace(from, `"version": "${version}"`);
  if (updated === text) {
    console.error(`❌ Could not update version in ${rel}`);
    process.exit(1);
  }
  writeFileSync(abs, updated, "utf8");
}

const lockBefore = readFileSync(BUN_LOCK, "utf8");
exec(["bun", "install"], { inherit: true, die: "bun install failed" });
writeFileSync(BUN_LOCK, preserveLockfileSources(lockBefore, readFileSync(BUN_LOCK, "utf8")));
writeChangelog(changelog);

exec(["git", "add", ...VERSION_FILES, "bun.lock", "CHANGELOG.md"], { die: "git add failed" });
exec(["git", "commit", "-m", `chore: release v${version}`], { die: "git commit failed" });
exec(["git", "push"], { inherit: true, die: "git push failed" });
exec(["git", "tag", "-a", `v${version}`, "-m", `v${version}`], { die: "git tag failed" });
exec(["git", "push", "--tags"], { inherit: true, die: "git push --tags failed" });

if (ghAuthed) {
  const rel = exec([
    "gh",
    "release",
    "create",
    `v${version}`,
    "--title",
    `v${version}`,
    "--notes",
    changelog,
  ]);
  if (rel.code !== 0) console.error(`⚠️  gh release failed (tag pushed): v${version}`);
  else if (rel.out) console.log(`🔗 ${rel.out}`);
}
console.log(`✅ Released v${version}`);
