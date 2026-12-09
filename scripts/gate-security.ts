import { $ } from "bun";

async function scan(name: string, cmd: () => ReturnType<typeof $>, failMsg: string) {
  if (!Bun.which(name)) {
    return { name, ok: false, msg: `❌ ${name} not found. Install: brew install ${name}` };
  }
  const res = await cmd().quiet().nothrow();
  if (res.exitCode === 0) return { name, ok: true, msg: `✅ ${name}: clean` };
  return { name, ok: false, msg: `❌ ${name}: ${failMsg} (exit ${res.exitCode})\n${res.text()}` };
}

console.log("🔒 G2 Security Gate\n");
const results = await Promise.all([
  scan(
    "osv-scanner",
    () => $`osv-scanner scan --lockfile=bun.lock 2>&1`,
    "vulnerabilities or error",
  ),
  scan("gitleaks", () => $`gitleaks detect --source=. --no-banner 2>&1`, "secrets detected"),
]);
for (const r of results) console.log(r.msg);
const failed = results.filter((r) => !r.ok);
if (failed.length > 0) {
  console.log(`\n❌ G2 failed: ${failed.map((r) => r.name).join(", ")}`);
  process.exit(1);
}
console.log("\n✅ G2 passed");
