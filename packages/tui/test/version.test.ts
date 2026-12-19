import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "bun:test";
import { formatVersionBadge, readRootVersion, TUI_VERSION } from "../src/model/version.ts";

describe("version", () => {
  it("reads the monorepo root package.json version", () => {
    const rootPkg = JSON.parse(
      readFileSync(
        resolve(dirname(fileURLToPath(import.meta.url)), "../../../package.json"),
        "utf8",
      ),
    ) as { version: string };
    expect(TUI_VERSION).toBe(rootPkg.version);
    expect(TUI_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("falls back cleanly when root manifest is missing and normalizes badges", () => {
    expect(readRootVersion("/nonexistent/path/package.json")).toBe("0.0.0");
    expect(formatVersionBadge("4.0.0")).toBe("v4.0.0");
    expect(formatVersionBadge("v4.0.0")).toBe("v4.0.0");
    expect(formatVersionBadge("V4.1.2")).toBe("v4.1.2");
    expect(formatVersionBadge(undefined, "4.0.0")).toBe("v4.0.0");
    expect(formatVersionBadge("", "4.0.0")).toBe("v4.0.0");
  });
});
