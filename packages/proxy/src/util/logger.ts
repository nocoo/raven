import { EventEmitter } from "node:events";
import { formatEvent } from "./terminal-format.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";

export const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export type LogEventType =
  | "system"
  | "request_start"
  | "request_end"
  | "sse_chunk"
  | "upstream_raw_sse"
  | "upstream_error";

export interface LogEvent {
  ts: number;
  level: LogLevel;
  type: LogEventType;
  requestId: string | null;
  msg: string;
  data?: Record<string, unknown> | null;
}

class LogEmitter extends EventEmitter {
  private ringBuffer: LogEvent[] = [];
  private maxBufferSize: number;

  constructor(bufferSize: number | null) {
    super();
    this.maxBufferSize = bufferSize ?? 200;
    this.setMaxListeners(100);
  }

  emitLog(event: LogEvent): void {
    this.ringBuffer.push(event);
    if (this.ringBuffer.length > this.maxBufferSize) this.ringBuffer.shift();
    this.emit("log", event);
  }

  getRecent(): LogEvent[] {
    return [...this.ringBuffer];
  }

  get bufferSize(): number {
    return this.ringBuffer.length;
  }

  clearBuffer(): void {
    this.ringBuffer.length = 0;
  }
}

const configuredSize = Number.parseInt(process.env.RAVEN_LOG_BUFFER_SIZE ?? "", 10);
export const logEmitter = new LogEmitter(
  Number.isFinite(configuredSize) && configuredSize > 0 ? configuredSize : null,
);

let currentLevel: LogLevel = "info";
let terminalSinkEnabled = false;

export function setLogLevel(level: LogLevel): void {
  currentLevel = level;
}

function terminalSinkListener(event: LogEvent): void {
  if (LEVEL_ORDER[event.level] < LEVEL_ORDER[currentLevel]) return;
  const line = formatEvent(event);
  if (!line) return;
  if (event.level === "error") console.error(line);
  else if (event.level === "warn") console.warn(line);
  else console.log(line);
}

export function enableTerminalSink(): void {
  if (terminalSinkEnabled) return;
  logEmitter.on("log", terminalSinkListener);
  terminalSinkEnabled = true;
}

export function disableTerminalSink(): void {
  if (!terminalSinkEnabled) return;
  logEmitter.off("log", terminalSinkListener);
  terminalSinkEnabled = false;
}

if (!process.env.BUN_TEST && process.env.NODE_ENV !== "test") {
  enableTerminalSink();
}

const emitSystem = (level: LogLevel) => (msg: string, data?: Record<string, unknown>) =>
  logEmitter.emitLog({
    ts: Date.now(),
    level,
    type: "system",
    msg,
    requestId: null,
    ...(data !== undefined && { data }),
  });

export const logger = {
  debug: emitSystem("debug"),
  info: emitSystem("info"),
  warn: emitSystem("warn"),
  error: emitSystem("error"),
};

export function emitUpstreamRawSse(
  requestId: string,
  ev: { event?: string | null; data: string },
): void {
  logEmitter.emitLog({
    ts: Date.now(),
    level: "debug",
    type: "upstream_raw_sse",
    requestId,
    msg: ev.event ? `upstream ${ev.event}` : "upstream data",
    data: { event: ev.event ?? null, data: ev.data },
  });
}
