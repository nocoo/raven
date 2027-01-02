import type { LogEvent } from "./logger.ts";

const useColor = !process.env.NO_COLOR;
const ansi = (open: number, close: number) => (s: string) =>
  useColor ? `\x1b[${open}m${s}\x1b[${close}m` : s;
const dim = ansi(2, 22);
const bold = ansi(1, 22);
const green = ansi(32, 39);
const red = ansi(31, 39);
const yellow = ansi(33, 39);
const cyan = ansi(36, 39);

const LEVEL_TAGS: Record<string, string> = {
  debug: dim("DBG"),
  info: green("INF"),
  warn: yellow("WRN"),
  error: red("ERR"),
};

export const formatTime = (ts: number): string => new Date(ts).toTimeString().slice(0, 8);
export const shortenModel = (model: string): string =>
  model.replace(/-\d{8}$/, "").replace(/-\d{4}-\d{2}-\d{2}$/, "");

export function shortenSession(id: string): string {
  const part = id.includes("::") ? id.split("::")[0] : id.split("_").at(-1);
  return part ? part.slice(0, 6) : "unknown";
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  return `${sec % 1 === 0 ? sec.toFixed(0) : sec.toFixed(1)}s`;
}

function truncateError(msg: string, maxLen = 80): string {
  const clamp = (s: string) => (s.length <= maxLen ? s : `${s.slice(0, maxLen)}…`);
  const jsonStart = msg.indexOf("{");
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(msg.slice(jsonStart)) as {
        error?: { message?: unknown };
        message?: unknown;
      };
      const extracted = parsed?.error?.message ?? parsed?.message;
      if (extracted) return clamp(String(extracted));
    } catch {
      // fall through
    }
  }
  return clamp(msg.replace(/\.?\s*For more information,.*$/i, ""));
}

function originTrail(data: Record<string, unknown>): string[] {
  if (typeof data.originId !== "string" || !data.originId) return [];
  const label =
    typeof data.routeHost === "string" && data.routeHost
      ? `${data.originId}@${data.routeHost}`
      : data.originId;
  return [dim(label)];
}

function clientTrail(data: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (data.clientName) out.push(dim(String(data.clientName)));
  if (data.sessionId) out.push(dim(`(${shortenSession(String(data.sessionId))})`));
  return out;
}

export function formatEvent(event: LogEvent): string | null {
  const time = dim(formatTime(event.ts));
  const data = event.data ?? {};
  switch (event.type) {
    case "system":
      return `${time} ${LEVEL_TAGS[event.level] ?? event.level.toUpperCase()}  ${event.msg}`;
    case "request_start": {
      const model = cyan(bold(shortenModel(String(data.model ?? "unknown"))));
      return [
        time,
        green("──▶"),
        model,
        dim(data.stream ? "stream" : "sync"),
        ...clientTrail(data),
      ].join("  ");
    }
    case "request_end": {
      const code = data.statusCode as number | null | undefined;
      const model = cyan(bold(shortenModel(String(data.resolvedModel ?? data.model ?? "unknown"))));
      const dur = dim(formatDuration(Number(data.latencyMs ?? 0)));
      const parts = [time];
      if (data.status === "cancelled") {
        parts.push(dim("—"), model, dim(String(code ?? "cancelled")), dur);
        if (data.error) parts.push(dim(truncateError(String(data.error))));
      } else if (data.status === "error" || (code != null && code >= 400)) {
        parts.push(red("✗──"), model, red(String(code ?? "err")), dur);
        if (data.error) parts.push(dim(truncateError(String(data.error))));
      } else {
        parts.push(green("◀──"), model, green(String(code ?? 200)), dur);
        if (data.ttftMs != null) parts.push(dim(`ttft ${formatDuration(Number(data.ttftMs))}`));
        parts.push(dim(`${data.inputTokens ?? 0}→${data.outputTokens ?? 0} tok`));
      }
      return [...parts, ...originTrail(data), ...clientTrail(data)].join("  ");
    }
    case "upstream_error":
      return `${time} ${red("ERR")}  ${event.msg}${data.error ? `: ${data.error}` : ""}`;
    case "sse_chunk":
    case "upstream_raw_sse":
      return null;
    default:
      return `${time} ${event.msg}`;
  }
}
