import { readFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { Glob } from "bun";
import { VSCODE_VERSION_FALLBACK } from "../lib/api-config";

function editorCandidates(): [string, string][] {
  const home = homedir();
  const os = platform();
  if (os === "darwin") {
    return [
      [
        "/Applications/Visual Studio Code.app/Contents/Resources/app/package.json",
        join(home, ".vscode", "extensions"),
      ],
      [
        "/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/package.json",
        join(home, ".vscode-insiders", "extensions"),
      ],
      [
        "/Applications/Cursor.app/Contents/Resources/app/package.json",
        join(home, ".cursor", "extensions"),
      ],
      [
        "/Applications/VSCodium.app/Contents/Resources/app/package.json",
        join(home, ".vscode-oss", "extensions"),
      ],
    ];
  }
  if (os === "linux") {
    return [
      ["/usr/share/code/resources/app/package.json", join(home, ".vscode", "extensions")],
      [
        "/snap/code/current/usr/share/code/resources/app/package.json",
        join(home, ".vscode", "extensions"),
      ],
      [
        "/usr/share/code-insiders/resources/app/package.json",
        join(home, ".vscode-insiders", "extensions"),
      ],
      [
        join(home, ".local", "share", "cursor", "resources", "app", "package.json"),
        join(home, ".cursor", "extensions"),
      ],
      ["/opt/Cursor/resources/app/package.json", join(home, ".cursor", "extensions")],
      ["/usr/share/codium/resources/app/package.json", join(home, ".vscode-oss", "extensions")],
    ];
  }
  if (os === "win32") {
    const base = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    return [
      [
        join(base, "Programs", "Microsoft VS Code", "resources", "app", "package.json"),
        join(home, ".vscode", "extensions"),
      ],
      [
        join(base, "Programs", "Microsoft VS Code Insiders", "resources", "app", "package.json"),
        join(home, ".vscode-insiders", "extensions"),
      ],
      [
        join(base, "Programs", "cursor", "resources", "app", "package.json"),
        join(home, ".cursor", "extensions"),
      ],
      [
        join(base, "Programs", "VSCodium", "resources", "app", "package.json"),
        join(home, ".vscode-oss", "extensions"),
      ],
    ];
  }
  return [];
}

export async function detectLocalVSCodeVersion(): Promise<string | null> {
  for (const [pkgPath] of editorCandidates()) {
    try {
      const pkg = JSON.parse(await readFile(pkgPath, "utf-8")) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch {
      /* not installed here */
    }
  }
  return null;
}

export async function detectLocalCopilotVersion(): Promise<string | null> {
  const dirs = [...new Set(editorCandidates().map(([, dir]) => dir))];
  const glob = new Glob("github.copilot-chat-*/package.json");
  const found: { dir: string; path: string; version: string }[] = [];
  for (const dir of dirs) {
    try {
      for await (const rel of glob.scan({ cwd: dir })) {
        const m = rel.match(/github\.copilot-chat-(\d+\.\d+\.\d+)/);
        if (m?.[1]) found.push({ dir, path: rel, version: m[1] });
      }
    } catch {
      /* dir missing */
    }
  }
  found.sort((a, b) => Bun.semver.order(b.version, a.version));
  const best = found[0];
  if (!best) return null;
  try {
    const pkg = JSON.parse(await readFile(join(best.dir, best.path), "utf-8")) as {
      version?: string;
    };
    return pkg.version ?? null;
  } catch {
    return null;
  }
}

export async function getVSCodeVersion(): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      "https://aur.archlinux.org/cgit/aur.git/plain/PKGBUILD?h=visual-studio-code-bin",
      { signal: controller.signal },
    );
    const match = (await res.text()).match(/pkgver=([0-9.]+)/);
    return match?.[1] ?? VSCODE_VERSION_FALLBACK;
  } catch {
    return VSCODE_VERSION_FALLBACK;
  } finally {
    clearTimeout(timer);
  }
}
