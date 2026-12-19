import { describe, expect, it } from "bun:test";
import { copyToClipboard } from "../src/model/clipboard.ts";

describe("copyToClipboard", () => {
  it("writes OSC 52 on TTY and uses platform clipboard utility when available", () => {
    const chunks: string[] = [];
    const cmds: string[][] = [];

    const ok = copyToClipboard("rk-secret", {
      isTTY: true,
      writeStdout: (s) => chunks.push(s),
      platform: "darwin",
      which: (bin) => (bin === "pbcopy" ? "/usr/bin/pbcopy" : null),
      spawnPipe: (cmd) => {
        cmds.push(cmd);
        return true;
      },
    });

    expect(ok).toBe(true);
    expect(chunks[0]).toBe(`\x1b]52;c;${Buffer.from("rk-secret").toString("base64")}\x07`);
    expect(cmds).toEqual([["/usr/bin/pbcopy"]]);

    const linuxFallback = copyToClipboard("hello", {
      isTTY: false,
      platform: "linux",
      which: () => null,
      spawnPipe: () => false,
    });
    expect(linuxFallback).toBe(false);

    // Real spawn failure + default dependency path when non-TTY
    const linuxFailCmd = copyToClipboard("hello", {
      isTTY: false,
      platform: "linux",
      which: (b) => (b === "wl-copy" ? "/usr/bin/wl-copy" : null),
      spawnPipe: () => false,
    });
    expect(linuxFailCmd).toBe(false);

    expect(copyToClipboard("default-non-tty", { isTTY: false, which: () => "true" })).toBe(true);
    expect(
      copyToClipboard("missing-bin", { isTTY: false, which: () => "__nonexistent_bin__" }),
    ).toBe(false);
  });
});
