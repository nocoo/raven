"use client";
import type { LogEvent } from "@/hooks/use-log-stream";
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@nocoo/basalt";
import { ChevronRight } from "@nocoo/basalt/icons";
import { logEntry } from "@/lib/log-entry";
import { formatCompact, formatLatency } from "@/lib/chart-config";
import { CopyButton } from "@/components/copy-button";
import { IPLookup } from "@/components/analytics/panels/ip-management";
import { LocalTime } from "@/components/local-time";
import { cn } from "@/lib/utils";

export function LogItem({ events }: { events: LogEvent[] }) {
  const entry = logEntry(events);
  const tone =
    entry.status === "success"
      ? "success"
      : entry.status === "error"
        ? "danger"
        : entry.status === "denied" || entry.status === "warn"
          ? "warning"
          : "neutral";
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="secondary"
          aria-label={`View log details: ${entry.model}`}
          className="h-auto w-full min-w-0 shrink flex-col items-stretch gap-1 whitespace-normal text-left font-normal"
        >
          <span className="flex min-w-0 items-center gap-2">
            <time
              dateTime={new Date(entry.timestamp).toISOString()}
              className="shrink-0 font-mono text-xs tabular-nums text-basalt-muted-foreground"
            >
              {new Date(entry.timestamp).toLocaleTimeString("en-GB", { hour12: false })}
            </time>
            <Badge
              tone={tone}
              variant={entry.status === "error" ? "solid" : "soft"}
              className="shrink-0"
            >
              {entry.status}
            </Badge>
            <span className="min-w-0 flex-1 truncate text-sm font-medium" title={entry.model}>
              {entry.model}
            </span>
            {entry.latencyMs !== null && (
              <span className="shrink-0 text-xs tabular-nums">
                {formatLatency(entry.latencyMs)}
              </span>
            )}
            <ChevronRight className="size-basalt-icon shrink-0 text-basalt-muted-foreground" />
          </span>
          <span className="flex min-w-0 items-center gap-2 text-xs text-basalt-muted-foreground">
            {!entry.system && (
              <>
                <Badge
                  tone={entry.protocol.variant === "secondary" ? "neutral" : entry.protocol.variant}
                  title={entry.protocol.title}
                >
                  {entry.protocol.label}
                </Badge>
                <span className="truncate font-mono" title={entry.clientIP}>
                  {entry.clientIP || "Unknown IP"}
                </span>
              </>
            )}
            <span className="min-w-0 flex-1 truncate" title={entry.account}>
              {entry.account}
            </span>
            {entry.tokens !== null && (
              <span className="shrink-0 tabular-nums">{formatCompact(entry.tokens)} tok</span>
            )}
          </span>
          {entry.error && (
            <span
              className={cn(
                "truncate text-xs",
                entry.status === "cancelled"
                  ? "text-basalt-muted-foreground"
                  : "text-basalt-danger",
              )}
            >
              {entry.error}
            </span>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent size="xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <DialogTitle className="min-w-0 flex-1 break-all">{entry.model}</DialogTitle>
            <CopyButton value={JSON.stringify(events, null, 2)} />
          </div>
          <DialogDescription>
            <LocalTime timestamp={entry.timestamp} /> · {entry.requestId || "System event"}
          </DialogDescription>
        </DialogHeader>
        {!entry.system && <IPLookup ip={entry.clientIP} />}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">
          {Object.entries(entry.data).map(([key, value]) => (
            <div key={key} className="contents">
              <dt className="text-basalt-muted-foreground">{key === "peerIP" ? "Peer IP" : key}</dt>
              <dd className="min-w-0 whitespace-pre-wrap break-all font-mono">
                {typeof value === "object" ? JSON.stringify(value, null, 2) : String(value)}
              </dd>
            </div>
          ))}
        </dl>
        <Collapsible>
          <CollapsibleTrigger className="text-sm">Raw events · {events.length}</CollapsibleTrigger>
          <CollapsibleContent unstyled>
            <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-basalt-md bg-basalt-secondary p-3 font-mono text-xs">
              {JSON.stringify(events, null, 2)}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      </DialogContent>
    </Dialog>
  );
}
