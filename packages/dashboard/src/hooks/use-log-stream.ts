"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type LogLevel = "debug" | "info" | "warn" | "error";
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
  requestId?: string | null;
  msg: string;
  data?: Record<string, unknown> | null;
  _seq?: number;
}

interface UseLogStreamOptions {
  level?: LogLevel;
  requestId?: string;
  maxEvents?: number;
  enabled?: boolean;
  onBeforeAppend?: () => void;
}

interface UseLogStreamReturn {
  events: LogEvent[];
  eventSeq: number;
  connected: boolean;
  paused: boolean;
  setPaused: (paused: boolean) => void;
  clear: () => void;
  setLevel: (level: LogLevel) => void;
}

const MAX_EVENTS_DEFAULT = 500;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30000;

export function useLogStream(options: UseLogStreamOptions = {}): UseLogStreamReturn {
  const {
    level: initialLevel = "info",
    requestId,
    maxEvents = MAX_EVENTS_DEFAULT,
    enabled = true,
    onBeforeAppend,
  } = options;

  const [events, setEvents] = useState<LogEvent[]>([]);
  const [eventSeq, setEventSeq] = useState(0);
  const [connected, setConnected] = useState(false);
  const [paused, setPaused] = useState(false);
  const [level, setLevel] = useState<LogLevel>(initialLevel);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const onBeforeAppendRef = useRef(onBeforeAppend);
  onBeforeAppendRef.current = onBeforeAppend;

  const pauseBufferRef = useRef<LogEvent[]>([]);
  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqCounterRef = useRef(0);

  const appendEvents = useCallback(
    (incoming: LogEvent[]) => {
      try {
        onBeforeAppendRef.current?.();
      } catch {
        // Ignore consumer-side pre-commit snapshot errors
      }
      setEvents((prev) => {
        const next = [...prev, ...incoming];
        return next.length > maxEvents ? next.slice(-maxEvents) : next;
      });
      setEventSeq((n) => n + incoming.length);
    },
    [maxEvents],
  );

  const clear = useCallback(() => {
    setEvents([]);
    setEventSeq((n) => n + 1);
    pauseBufferRef.current = [];
  }, []);

  useEffect(() => {
    if (!paused && pauseBufferRef.current.length > 0) {
      const buffered = pauseBufferRef.current;
      pauseBufferRef.current = [];
      appendEvents(buffered);
    }
  }, [paused, appendEvents]);

  useEffect(() => {
    if (!enabled) return;

    function scheduleReconnect() {
      if (reconnectTimerRef.current) return;
      const delay = Math.min(
        RECONNECT_BASE_MS * 2 ** reconnectAttemptRef.current++,
        RECONNECT_MAX_MS,
      );
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        connect();
      }, delay);
    }

    function connect() {
      const params = new URLSearchParams({ level });
      if (requestId) params.set("requestId", requestId);
      const es = new EventSource(`/api/logs/stream?${params}`);
      eventSourceRef.current = es;

      const onDisconnect = () => {
        setConnected(false);
        es.close();
        scheduleReconnect();
      };

      es.addEventListener("connected", () => {
        setConnected(true);
        reconnectAttemptRef.current = 0;
      });
      es.addEventListener("log", (e) => {
        try {
          const event: LogEvent = { ...JSON.parse(e.data), _seq: ++seqCounterRef.current };
          if (pausedRef.current) pauseBufferRef.current.push(event);
          else appendEvents([event]);
        } catch {
          // Ignore malformed events
        }
      });
      es.addEventListener("disconnected", onDisconnect);
      es.addEventListener("error", onDisconnect);
    }

    connect();

    return () => {
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      setConnected(false);
    };
  }, [enabled, level, requestId, appendEvents]);

  return { events, eventSeq, connected, paused, setPaused, clear, setLevel };
}
