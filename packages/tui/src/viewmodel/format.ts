import { THEME } from "./theme.ts";

export type TimeRange = "1h" | "6h" | "24h" | "7d" | "30d";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export function formatCompact(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return "—";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 100e3 ? 0 : 1)}k`;
  return String(Math.round(n));
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms == null || Number.isNaN(ms)) return "—";
  if (ms >= 60_000) {
    const m = Math.floor(ms / 60_000);
    const s = Math.round((ms % 60_000) / 1000);
    return `${m}m${String(s).padStart(2, "0")}`;
  }
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

export function formatTimeHms(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function formatDateYmd(ts: number | null | undefined, dotSep = false): string {
  if (!ts) return "Never";
  const d = new Date(ts);
  const sep = dotSep ? "." : "-";
  return `${d.getFullYear()}${sep}${String(d.getMonth() + 1).padStart(2, "0")}${sep}${String(d.getDate()).padStart(2, "0")}`;
}

export function formatAge(ts: number | null | undefined, nowMs = Date.now()): string {
  if (!ts) return "never";
  const s = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < DAY_MS / 1000) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

export function formatUptime(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const d = Math.floor(safe / 86_400);
  const h = Math.floor((safe % 86_400) / 3600);
  const m = Math.floor((safe % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  return `${h}h ${m}m`;
}

export function formatDeltaP50(ms: number, p50: number): { text: string; pct: number; fg: string } {
  if (!p50 || p50 <= 0) return { text: "0.0%", pct: 0, fg: THEME.fgDim };
  const pct = ((ms - p50) / p50) * 100;
  const sign = pct > 0 ? "+" : "";
  const fg = pct < 0 ? THEME.accent : pct > 60 ? THEME.fg : THEME.fgDim;
  return { text: `${sign}${pct.toFixed(1)}%`, pct, fg };
}

export function computeSegmentedBar(
  ratio: number,
  slots: number,
  warnBelow = -1,
): { filled: string; empty: string; fg: string } {
  const safeSlots = Math.max(1, Math.floor(slots));
  const clamped = Math.max(0, Math.min(1, ratio));
  const filledCount = Math.round(clamped * safeSlots);
  const emptyCount = Math.max(0, safeSlots - filledCount);
  const fg = warnBelow >= 0 && clamped < warnBelow ? THEME.warn : THEME.accent;
  return {
    filled: "▪".repeat(filledCount),
    empty: "▪".repeat(emptyCount),
    fg,
  };
}

export interface RangeWindow {
  from: number;
  to: number;
  interval: "minute" | "5min" | "hour" | "day";
  label: string;
  binsLabel: string;
  ticks: [string, string, string, string, string];
}

export function computeRangeWindow(range: TimeRange, nowMs = Date.now()): RangeWindow {
  switch (range) {
    case "1h":
      return {
        from: nowMs - HOUR_MS,
        to: nowMs,
        interval: "minute",
        label: "1H",
        binsLabel: "~1m bins",
        ticks: ["-60m", "-45m", "-30m", "-15m", "Now"],
      };
    case "6h":
      return {
        from: nowMs - 6 * HOUR_MS,
        to: nowMs,
        interval: "5min",
        label: "6H",
        binsLabel: "~5m bins",
        ticks: ["-6h", "-4.5h", "-3h", "-1.5h", "Now"],
      };
    case "24h":
      return {
        from: nowMs - DAY_MS,
        to: nowMs,
        interval: "hour",
        label: "24H",
        binsLabel: "~1h bins",
        ticks: ["-24h", "-18h", "-12h", "-6h", "Now"],
      };
    case "7d":
      return {
        from: nowMs - 7 * DAY_MS,
        to: nowMs,
        interval: "hour",
        label: "7D",
        binsLabel: "~1h bins",
        ticks: ["-7d", "-5d", "-3d", "-1d", "Now"],
      };
    case "30d":
      return {
        from: nowMs - 30 * DAY_MS,
        to: nowMs,
        interval: "day",
        label: "30D",
        binsLabel: "~1d bins",
        ticks: ["-30d", "-22d", "-15d", "-7d", "Now"],
      };
  }
}

export function buildCodeSnippet(
  lang: "curl" | "python" | "typescript",
  baseUrl: string,
  model: string,
): string {
  const safeBase = baseUrl.replace(/\/+$/, "");
  const safeModel = model.trim() || "claude-sonnet-4";
  const escapedShellModel = JSON.stringify(safeModel).replace(/'/g, "'\\''");
  if (lang === "curl") {
    return [
      `curl ${safeBase}/v1/chat/completions \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -H "Authorization: Bearer rk-..." \\`,
      `  -d '{"model": ${escapedShellModel}, "stream": true, "messages": [{"role": "user", "content": "Hello!"}]}'`,
    ].join("\n");
  }
  if (lang === "python") {
    return [
      `from openai import OpenAI`,
      ``,
      `client = OpenAI(base_url="${safeBase}/v1", api_key="rk-...")`,
      `res = client.chat.completions.create(model=${JSON.stringify(safeModel)}, messages=[{"role": "user", "content": "Hello!"}])`,
      `print(res.choices[0].message.content)`,
    ].join("\n");
  }
  return [
    `import Anthropic from "@anthropic-ai/sdk";`,
    ``,
    `const client = new Anthropic({ baseURL: "${safeBase}", apiKey: "rk-..." });`,
    `const msg = await client.messages.create({ model: ${JSON.stringify(safeModel)}, max_tokens: 1024, messages: [{ role: "user", content: "Hello!" }] });`,
    `console.log(msg.content);`,
  ].join("\n");
}

export function buildSetupGuide(
  client: "claude-code" | "codex" | "cc-switch",
  baseUrl: string,
  model: string,
): string {
  const safeBase = baseUrl.replace(/\/+$/, "");
  const safeModel = model.trim() || "claude-sonnet-4";
  if (client === "claude-code") {
    return [
      `// ~/.claude/settings.json -> "env"`,
      `{`,
      `  "ANTHROPIC_AUTH_TOKEN": "rk-...",`,
      `  "ANTHROPIC_BASE_URL": "${safeBase}",`,
      `  "ANTHROPIC_MODEL": "${safeModel}"`,
      `}`,
    ].join("\n");
  }
  if (client === "codex") {
    return [
      `export OPENAI_BASE_URL="${safeBase}/v1"`,
      `export OPENAI_API_KEY="rk-..."`,
      `codex "Explain this codebase"`,
    ].join("\n");
  }
  return [
    `brew install farion1231/tap/cc-switch`,
    `cc-switch raven`,
    `# Tip: use hyphenated ID (e.g. claude-opus-4-6)`,
  ].join("\n");
}

// 3-row tall crisp rounded vector numerals using box-drawing strokes
const BIG_GLYPHS: Record<string, [string, string, string]> = {
  "0": ["╭─╮", "│ │", "╰─╯"],
  "1": [" ╮ ", " │ ", "╶┴╴"],
  "2": ["╭─╮", "╭─╯", "╰──"],
  "3": ["╭─╮", " ─┤", "╰─╯"],
  "4": ["╷ ╷", "╰─┤", "  ╵"],
  "5": ["╭──", "╰─╮", "──╯"],
  "6": ["╭──", "├─╮", "╰─╯"],
  "7": ["──╮", "  │", "  ╵"],
  "8": ["╭─╮", "├─┤", "╰─╯"],
  "9": ["╭─╮", "╰─┤", "──╯"],
  ".": [" ", " ", "▪"],
  ",": [" ", " ", ","],
  "/": ["  ╱", " ╱ ", "╱  "],
  "-": ["   ", "───", "   "],
  "—": ["   ", "───", "   "],
  " ": [" ", " ", " "],
  k: ["│ ", "├╱", "│╲"],
  M: ["│╲╱│", "│  │", "╵  ╵"],
  B: ["┌─╮", "├─┤", "└─╯"],
  "%": ["°╱", "╱ ", "╱°"],
  s: ["   ", "╭─ ", "─╯ "],
  m: ["   ", "╭┬╮", "╵╵╵"],
};

export function renderBigNumber(text: string): [string, string, string] {
  const r0: string[] = [];
  const r1: string[] = [];
  const r2: string[] = [];
  for (const ch of text) {
    const triple = BIG_GLYPHS[ch];
    if (triple) {
      r0.push(triple[0]);
      r1.push(triple[1]);
      r2.push(triple[2]);
    } else {
      r0.push(" ");
      r1.push(ch);
      r2.push(" ");
    }
  }
  return [r0.join(" "), r1.join(" "), r2.join(" ")];
}

export function padTrunc(value: string, width: number, align: "left" | "right" = "left"): string {
  const safeW = Math.max(1, Math.floor(width));
  const clipped = value.length > safeW ? `${value.slice(0, Math.max(1, safeW - 1))}…` : value;
  return align === "right" ? clipped.padStart(safeW, " ") : clipped.padEnd(safeW, " ");
}
