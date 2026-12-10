"use client";

import { Button, Input, LayerCard } from "@nocoo/basalt";
import { PageHeader } from "@nocoo/basalt/components/page-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nocoo/basalt/components/select";
import { Circle, Pause, Play, Rocket, Trash2, X } from "@nocoo/basalt/icons";
import { useSearchParams } from "next/navigation";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { LogItem } from "@/components/logs/log-item";
import { type LogLevel, useLogStream } from "@/hooks/use-log-stream";
import { filterLogGroups } from "@/lib/log-entry";
import { cn } from "@/lib/utils";
import { LogsStats } from "./logs-stats";

const LEVELS: LogLevel[] = ["debug", "info", "warn", "error"];

function relativeTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 1000) return "just now";
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  return `${Math.floor(diff / 3_600_000)}h ago`;
}

export function LogsContent({
  onClose,
  requestIdFilter: explicitRequestIdFilter,
  onClearRequestIdFilter,
}: {
  onClose?: () => void;
  requestIdFilter?: string | undefined;
  onClearRequestIdFilter?: () => void;
} = {}) {
  const searchParams = useSearchParams();
  const requestIdFilter = explicitRequestIdFilter ?? searchParams?.get("requestId") ?? undefined;
  const [level, setLevel] = useState<LogLevel>("info");
  const [search, setSearch] = useState("");
  const [showFab, setShowFab] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const anchorRef = useRef<{ key: string; distance: number } | null>(null);

  const captureAnchor = useCallback(() => {
    const el = scrollRef.current;
    if (!el || pinnedRef.current) {
      anchorRef.current = null;
      return;
    }
    const top = el.getBoundingClientRect().top;
    for (const node of el.querySelectorAll<HTMLElement>("[data-group-key]")) {
      const rect = node.getBoundingClientRect();
      if (rect.bottom > top) {
        anchorRef.current = { key: node.dataset.groupKey ?? "", distance: rect.top - top };
        return;
      }
    }
    anchorRef.current = null;
  }, []);

  const {
    events,
    eventSeq,
    connected,
    paused,
    setPaused,
    clear,
    setLevel: setStreamLevel,
  } = useLogStream({
    level,
    onBeforeAppend: captureAnchor,
    ...(requestIdFilter ? { requestId: requestIdFilter } : {}),
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: eventSeq triggers scroll anchoring using refs/DOM
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (pinnedRef.current) {
      el.scrollTop = 0;
      return;
    }
    const anchor = anchorRef.current;
    if (!anchor?.key) return;
    const node = el.querySelector<HTMLElement>(`[data-group-key="${CSS.escape(anchor.key)}"]`);
    if (!node) return;
    const delta =
      node.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.distance;
    if (delta !== 0) el.scrollTop += delta;
  }, [eventSeq]);

  const onScroll = useCallback(() => {
    const top = scrollRef.current?.scrollTop ?? 0;
    pinnedRef.current = top < 30;
    setShowFab(top >= 100);
  }, []);

  const groups = filterLogGroups(events, search);
  const filteredCount = groups.reduce((count, g) => count + g.events.length, 0);

  return (
    <div className="@container/logs flex h-full min-h-0 flex-col gap-3">
      <PageHeader
        title="Logs"
        description={
          <span className="inline-flex items-center gap-2">
            Live proxy event stream.
            <span className="inline-flex items-center gap-1.5 text-xs">
              <Circle
                className={cn(
                  "size-2 fill-current",
                  connected ? "text-basalt-chart-5" : "text-basalt-destructive animate-pulse",
                )}
              />
              <span className="text-basalt-muted-foreground">
                {connected ? "Connected" : "Reconnecting..."}
              </span>
            </span>
          </span>
        }
        actions={
          <>
            <Input
              placeholder="Search IP, key, model…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 w-28 text-xs md:w-48"
            />
            <Select
              value={level}
              onValueChange={(v) => {
                setLevel(v as LogLevel);
                setStreamLevel(v as LogLevel);
              }}
            >
              <SelectTrigger size="sm" className="w-auto text-xs min-w-[90px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LEVELS.map((l) => (
                  <SelectItem key={l} value={l}>
                    {l.charAt(0).toUpperCase() + l.slice(1)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1"
              onClick={() => setPaused(!paused)}
              title={paused ? "Resume" : "Pause"}
            >
              {paused ? <Play className="size-3" /> : <Pause className="size-3" />}
              <span className="hidden sm:inline">{paused ? "Resume" : "Pause"}</span>
            </Button>
            <Button variant="outline" size="sm" className="h-8 gap-1" onClick={clear} title="Clear">
              <Trash2 className="size-3" />
              <span className="hidden sm:inline">Clear</span>
            </Button>
            {onClose && (
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                onClick={onClose}
                aria-label="Close logs dock"
              >
                <X className="size-4" />
              </Button>
            )}
          </>
        }
      />

      {(paused || requestIdFilter) && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {paused && (
            <div className="flex shrink-0 items-center gap-2 rounded-md bg-basalt-warning/10 px-3 py-1.5 text-xs text-basalt-warning">
              <Pause className="size-3" /> Paused — new events are being buffered
            </div>
          )}
          {requestIdFilter && (
            <div className="flex shrink-0 items-center gap-2 rounded-md bg-basalt-info/10 px-3 py-1.5 text-xs text-basalt-info">
              <span>
                Filtered by request: <code className="font-mono">{requestIdFilter}</code>
              </span>
              {onClearRequestIdFilter && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onClearRequestIdFilter}
                  className="hover:underline ml-1 font-medium"
                >
                  Clear filter
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 flex flex-col @min-[42rem]/logs:flex-row gap-3">
        <section aria-label="Log events" className="relative min-h-0 min-w-0 flex-1 flex flex-col">
          <div ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto">
            {groups.length === 0 ? (
              <LayerCard padding="none">
                <LayerCard.Empty
                  title={connected ? "Waiting for log events..." : "Connecting to log stream..."}
                />
              </LayerCard>
            ) : (
              <div className="space-y-1 pb-2">
                {groups.map((g) => (
                  <div key={g.key} data-group-key={g.key}>
                    <LogItem events={g.events} />
                  </div>
                ))}
              </div>
            )}
          </div>
          {showFab && (
            <Button
              variant="default"
              size="icon"
              onClick={() => {
                scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                pinnedRef.current = true;
              }}
              className="absolute bottom-4 right-4 flex items-center justify-center size-10 rounded-full bg-basalt-primary text-basalt-primary-foreground shadow-lg"
              title="Back to latest"
            >
              <Rocket className="size-4" />
            </Button>
          )}
          <div className="flex shrink-0 items-center justify-between pt-2 text-meta">
            <span>
              {filteredCount} events{search && ` (filtered from ${events.length})`}
            </span>
            <span>{relativeTime(events[events.length - 1]?.ts ?? Date.now())}</span>
          </div>
        </section>
        <LogsStats events={events} />
      </div>
    </div>
  );
}
