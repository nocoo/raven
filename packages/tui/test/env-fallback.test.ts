import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import {
  ALLOWED_FALLBACK_KEYS,
  getDefaultEnvCandidates,
  parseEnvFile,
  resolveEnvWithFallback,
} from "../src/model/env-fallback.ts";

describe("env-fallback", () => {
  it("parses standard, quoted, exported, and equals-containing env lines", () => {
    const parsed = parseEnvFile(
      [
        "# comment line",
        "",
        "   ",
        "RAVEN_PORT=7024",
        'export RAVEN_INTERNAL_KEY="rk-internal=abc=123"',
        "RAVEN_PROXY_URL='http://127.0.0.1:7024'",
        "MALFORMED_LINE_WITHOUT_EQ",
        "=empty_key",
      ].join("\n"),
    );

    expect(parsed).toEqual({
      RAVEN_PORT: "7024",
      RAVEN_INTERNAL_KEY: "rk-internal=abc=123",
      RAVEN_PROXY_URL: "http://127.0.0.1:7024",
    });
  });

  it("applies allowlist and preserves baseEnv & candidate precedence", () => {
    const dir = mkdtempSync(join(tmpdir(), "raven-env-test-"));
    try {
      const f1 = join(dir, "first.env");
      const f2 = join(dir, "second.env");
      const unreadable = join(dir, "unreadable.env");
      const missing = join(dir, "missing.env");

      writeFileSync(
        f1,
        [
          "RAVEN_INTERNAL_KEY=from-first",
          "RAVEN_API_KEY=should-never-load",
          "UNRELATED_VAR=ignored",
        ].join("\n"),
      );
      writeFileSync(
        f2,
        [
          "RAVEN_INTERNAL_KEY=from-second",
          "RAVEN_PROXY_URL=http://127.0.0.1:7099",
          "RAVEN_PORT=7099",
        ].join("\n"),
      );
      writeFileSync(unreadable, "RAVEN_PORT=9999\n");
      chmodSync(unreadable, 0o000);

      const resolved = resolveEnvWithFallback({ RAVEN_PORT: "7024" }, [
        missing,
        unreadable,
        f1,
        f2,
      ]);

      expect(resolved.RAVEN_PORT).toBe("7024");
      expect(resolved.RAVEN_INTERNAL_KEY).toBe("from-first");
      expect(resolved.RAVEN_PROXY_URL).toBe("http://127.0.0.1:7099");
      expect(resolved.RAVEN_API_KEY).toBeUndefined();
      expect(resolved.UNRELATED_VAR).toBeUndefined();
      expect(ALLOWED_FALLBACK_KEYS).toEqual([
        "RAVEN_INTERNAL_KEY",
        "RAVEN_PROXY_URL",
        "RAVEN_PORT",
      ]);
    } finally {
      chmodSync(join(dir, "unreadable.env"), 0o600);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns ordered default env candidate paths", () => {
    const baseDir = "/repo/packages/tui/src/model";
    expect(getDefaultEnvCandidates(baseDir)).toEqual([
      resolve(baseDir, "../.env.local"),
      resolve(baseDir, "../../dashboard/.env.local"),
      resolve(baseDir, "../../proxy/.env.local"),
      resolve(baseDir, "../../../.env.local"),
    ]);
  });
});
