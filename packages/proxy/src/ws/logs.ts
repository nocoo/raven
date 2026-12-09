import type { ServerWebSocket } from "bun";
import { LEVEL_ORDER, logEmitter, type LogEvent, type LogLevel } from "../util/logger.ts";

export interface WsData {
  minLevel: LogLevel;
  filterRequestId: string | null;
}

const listeners = new WeakMap<ServerWebSocket<WsData>, (event: LogEvent) => void>();

function sendIfMatched(ws: ServerWebSocket<WsData>, event: LogEvent): void {
  if (LEVEL_ORDER[event.level] < LEVEL_ORDER[ws.data.minLevel]) return;
  if (ws.data.filterRequestId && event.requestId !== ws.data.filterRequestId) return;
  ws.send(JSON.stringify(event));
}

export const wsHandler = {
  open(ws: ServerWebSocket<WsData>) {
    for (const event of logEmitter.getRecent()) sendIfMatched(ws, event);
    const listener = (event: LogEvent) => sendIfMatched(ws, event);
    logEmitter.on("log", listener);
    listeners.set(ws, listener);
  },
  close(ws: ServerWebSocket<WsData>) {
    const listener = listeners.get(ws);
    if (!listener) return;
    logEmitter.off("log", listener);
    listeners.delete(ws);
  },
  message(ws: ServerWebSocket<WsData>, msg: string | Buffer) {
    try {
      const cmd = JSON.parse(typeof msg === "string" ? msg : msg.toString());
      if (cmd.type === "set_level" && cmd.level in LEVEL_ORDER) ws.data.minLevel = cmd.level;
      if (cmd.type === "set_filter") ws.data.filterRequestId = cmd.requestId ?? null;
    } catch {
      // ignore malformed messages
    }
  },
};
