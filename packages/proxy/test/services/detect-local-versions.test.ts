import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  mockPlatform: "darwin",
  mockHomedir: "/Users/testuser",
  readFileImpl: (async () => {
    throw new Error("ENOENT");
  }) as (path: string, enc: string) => Promise<string>,
}));

vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  platform: () => mocks.mockPlatform,
  homedir: () => mocks.mockHomedir,
}));

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  readFile: (path: string, enc: string) => mocks.readFileImpl(path, enc),
}));

const { detectLocalVSCodeVersion, detectLocalCopilotVersion } = await import(
  "../../src/services/versions.ts"
);

beforeEach(() => {
  mocks.mockPlatform = "darwin";
  mocks.mockHomedir = "/Users/testuser";
  mocks.readFileImpl = async () => {
    throw new Error("ENOENT");
  };
});

describe("detectLocalVSCodeVersion", () => {
  test.each([
    ["darwin", "/Users/testuser", undefined, "Visual Studio Code.app", "1.92.0"],
    ["darwin", "/Users/testuser", undefined, "Cursor.app", "0.40.0"],
    ["linux", "/home/u", undefined, "/usr/share/code/resources/app/package.json", "1.91.0"],
    ["linux", "/home/u", undefined, "/snap/code/", "1.91.1"],
    ["linux", "/home/u", undefined, "/opt/Cursor/", "0.39.0"],
    ["linux", "/home/u", undefined, "/usr/share/codium/", "1.90.0"],
    ["win32", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Local", "Microsoft VS Code", "1.93.0"],
    ["win32", "C:\\Users\\u", undefined, "Microsoft VS Code", "1.93.1"],
    ["win32", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Local", "cursor", "0.41.0"],
    ["win32", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Local", "VSCodium", "1.89.0"],
  ] as const)(
    "detects %s editor matching %s",
    async (platform, home, localAppData, match, version) => {
      mocks.mockPlatform = platform;
      mocks.mockHomedir = home;
      if (localAppData) process.env.LOCALAPPDATA = localAppData;
      else delete process.env.LOCALAPPDATA;
      mocks.readFileImpl = async (p) => {
        if (p.includes(match) && !p.includes("Insiders")) return JSON.stringify({ version });
        throw new Error("ENOENT");
      };
      try {
        expect(await detectLocalVSCodeVersion()).toBe(version);
      } finally {
        delete process.env.LOCALAPPDATA;
      }
    },
  );

  test("returns null when absent, unknown platform, missing version, or invalid JSON", async () => {
    expect(await detectLocalVSCodeVersion()).toBeNull();
    mocks.mockPlatform = "freebsd";
    expect(await detectLocalVSCodeVersion()).toBeNull();

    mocks.mockPlatform = "darwin";
    for (const content of [JSON.stringify({ name: "code-oss" }), "not-json{{{"]) {
      mocks.readFileImpl = async (p) => {
        if (p.includes("Visual Studio Code.app")) return content;
        throw new Error("ENOENT");
      };
      expect(await detectLocalVSCodeVersion()).toBeNull();
    }
  });
});

describe("detectLocalCopilotVersion", () => {
  let tmpDir: string;
  const setupExt = async (rel: string, entries: Array<{ dir: string; pkg: object }>) => {
    for (const e of entries) {
      const d = join(tmpDir, rel, e.dir);
      await mkdir(d, { recursive: true });
      await writeFile(join(d, "package.json"), JSON.stringify(e.pkg));
    }
  };

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "dlv-test-"));
    mocks.mockHomedir = tmpDir;
    mocks.readFileImpl = async (p) => {
      const f = Bun.file(p);
      if (!(await f.exists())) throw new Error("ENOENT");
      return f.text();
    };
  });

  afterEach(async () => rm(tmpDir, { recursive: true, force: true }));

  test("picks highest semver across extension dirs, handles ties/missing/unreadable/unknown platform", async () => {
    expect(await detectLocalCopilotVersion()).toBeNull();
    mocks.mockPlatform = "freebsd";
    expect(await detectLocalCopilotVersion()).toBeNull();
    mocks.mockPlatform = "darwin";

    // Non-semver & missing version field
    await setupExt(".vscode/extensions", [
      { dir: "github.copilot-chat-nightly", pkg: { version: "0.0.1" } },
    ]);
    expect(await detectLocalCopilotVersion()).toBeNull();
    await setupExt(".vscode/extensions", [
      { dir: "github.copilot-chat-0.21.0", pkg: { name: "x" } },
    ]);
    expect(await detectLocalCopilotVersion()).toBeNull();

    // Highest across multiple dirs + equal tie stability
    await setupExt(".vscode/extensions", [
      { dir: "github.copilot-chat-0.22.0", pkg: { version: "0.22.0" } },
    ]);
    await setupExt(".cursor/extensions", [
      { dir: "github.copilot-chat-0.23.0", pkg: { version: "0.23.0" } },
    ]);
    expect(await detectLocalCopilotVersion()).toBe("0.23.0");
    await setupExt(".vscode/extensions", [
      { dir: "github.copilot-chat-0.23.0", pkg: { version: "0.23.0" } },
    ]);
    expect(await detectLocalCopilotVersion()).toBe("0.23.0");

    // Read error on highest candidate
    await setupExt(".vscode/extensions", [
      { dir: "github.copilot-chat-0.99.0", pkg: { version: "0.99.0" } },
    ]);
    mocks.readFileImpl = async (p) => {
      if (p.includes("0.99.0")) throw new Error("EACCES");
      return Bun.file(p).text();
    };
    expect(await detectLocalCopilotVersion()).toBeNull();
  }, 30000);
});
