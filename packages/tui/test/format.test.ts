import { describe, expect, it } from "bun:test";
import {
  buildCodeSnippet,
  buildSetupGuide,
  computeRangeWindow,
  computeSegmentedBar,
  formatAge,
  formatCompact,
  formatDateYmd,
  formatDeltaP50,
  formatLatency,
  formatQuotaLabel,
  formatTimeHms,
  formatUptime,
  padTrunc,
  sortQuotaEntries,
} from "../src/viewmodel/format.ts";
import { THEME } from "../src/viewmodel/theme.ts";

describe("formatters and helpers", () => {
  it("formats compact numbers, latencies, dates, ages, and uptimes", () => {
    expect(formatCompact(null)).toBe("—");
    expect(formatCompact(420)).toBe("420");
    expect(formatCompact(1_392)).toBe("1.4k");
    expect(formatCompact(125_000)).toBe("125k");
    expect(formatCompact(22_300_000)).toBe("22.3M");
    expect(formatCompact(1_500_000_000)).toBe("1.5B");

    expect(formatLatency(null)).toBe("—");
    expect(formatLatency(420)).toBe("420ms");
    expect(formatLatency(2400)).toBe("2.4s");
    expect(formatLatency(125_000)).toBe("2m05");

    const ts = new Date(2026, 11, 17, 9, 5, 4).getTime();
    expect(formatTimeHms(ts)).toBe("09:05:04");
    expect(formatDateYmd(ts)).toBe("2026-12-17");
    expect(formatDateYmd(ts, true)).toBe("2026.12.17");
    expect(formatDateYmd(null)).toBe("Never");

    const base = 1_000_000_000;
    expect(formatAge(null, base)).toBe("never");
    expect(formatAge(base - 12_000, base)).toBe("12s ago");
    expect(formatAge(base - 180_000, base)).toBe("3m ago");
    expect(formatAge(base - 7_200_000, base)).toBe("2h ago");
    expect(formatAge(base - 172_800_000, base)).toBe("2d ago");

    expect(formatUptime(3660)).toBe("1h 1m");
    expect(formatUptime(90_000)).toBe("1d 1h");
  });

  it("computes delta P50, segmented bars, big numbers, and padded strings", () => {
    expect(formatDeltaP50(1000, 0)).toEqual({ text: "0.0%", pct: 0, fg: THEME.fgDim });
    expect(formatDeltaP50(500, 1000).fg).toBe(THEME.accent);
    expect(formatDeltaP50(2000, 1000).fg).toBe(THEME.fg);
    expect(formatDeltaP50(1100, 1000).fg).toBe(THEME.fgDim);

    const bar = computeSegmentedBar(0.5, 10);
    expect(bar.filled).toBe("▪▪▪▪▪");
    expect(bar.empty).toBe("▫▫▫▫▫");
    expect(bar.fg).toBe(THEME.accent);
    expect(computeSegmentedBar(0.1, 10, 0.2).fg).toBe(THEME.warn);

    expect(padTrunc("abcdef", 4)).toBe("abc…");
    expect(padTrunc("ab", 4, "right")).toBe("  ab");
  });

  it("builds time windows, code snippets, and setup guides", () => {
    const now = 1_700_000_000_000;
    expect(computeRangeWindow("1h", now).interval).toBe("minute");
    expect(computeRangeWindow("6h", now).interval).toBe("5min");
    expect(computeRangeWindow("24h", now).interval).toBe("hour");
    expect(computeRangeWindow("7d", now).label).toBe("7D");
    expect(computeRangeWindow("30d", now).interval).toBe("day");

    expect(buildCodeSnippet("curl", "http://127.0.0.1:7024/", "gpt-5.4")).toContain("gpt-5.4");
    expect(buildCodeSnippet("python", "http://127.0.0.1:7024", "claude-sonnet-4")).toContain(
      "OpenAI",
    );
    expect(buildCodeSnippet("typescript", "http://127.0.0.1:7024", "claude-sonnet-4")).toContain(
      "Anthropic",
    );

    expect(buildSetupGuide("claude-code", "http://127.0.0.1:7024/", "claude-sonnet-4")).toContain(
      "ANTHROPIC_BASE_URL",
    );
    expect(buildSetupGuide("codex", "http://127.0.0.1:7024", "gpt-5.4")).toContain(
      "OPENAI_BASE_URL",
    );
    expect(buildSetupGuide("cc-switch", "http://127.0.0.1:7024", "gpt-5.4")).toContain("cc-switch");
  });

  it("formats and sorts quota keys cleanly", () => {
    expect(formatQuotaLabel("premium_interactions")).toBe("Premium");
    expect(formatQuotaLabel("chat")).toBe("Chat");
    expect(formatQuotaLabel("completions")).toBe("Completions");
    expect(formatQuotaLabel("custom_agent_pool")).toBe("Custom Agent Pool");
    expect(formatQuotaLabel("")).toBe("");

    const sorted = sortQuotaEntries([
      ["zebra_pool", 1],
      ["completions", 2],
      ["alpha_pool", 3],
      ["premium_interactions", 4],
      ["chat", 5],
    ]);
    expect(sorted.map(([k]) => k)).toEqual([
      "premium_interactions",
      "chat",
      "completions",
      "alpha_pool",
      "zebra_pool",
    ]);
  });
});
