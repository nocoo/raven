"use client";

import { Badge, Button, LayerCard } from "@nocoo/basalt";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@nocoo/basalt/components/table";
import { ArrowUpDown, ChevronLeft, ChevronRight } from "@nocoo/basalt/icons";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback } from "react";
import { IdentityHint } from "@/components/identity-hint";
import { LocalTime } from "@/components/local-time";
import { useAppPathname, useAppSearchParams } from "@/lib/app-navigation";
import { formatLatency } from "@/lib/chart-config";
import { keyIdentity, protocolLabel } from "@/lib/monitor";
import type { ExtendedRequestRecord } from "@/lib/types";
import { cn } from "@/lib/utils";
import { getDefaultVisibleColumns } from "./column-config";

type SortColumn = "timestamp" | "latency_ms" | "total_tokens" | "ttft_ms" | "processing_ms";

const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
const mono = "px-3 py-2.5 font-mono text-xs text-basalt-muted-foreground tabular-nums";
const muted = "px-3 py-2.5 text-xs text-basalt-muted-foreground";

const COLUMNS: ReadonlyArray<{
  key: string;
  label: string;
  sort?: SortColumn;
  cellClass: string;
  render: (req: ExtendedRequestRecord) => ReactNode;
}> = [
  {
    key: "timestamp",
    label: "Time",
    sort: "timestamp",
    cellClass: "px-3 py-2.5 text-xs text-basalt-muted-foreground tabular-nums whitespace-nowrap",
    render: (r) => (
      <Button
        variant="ghost"
        size="sm"
        className="h-auto p-0 text-xs"
        aria-label={`Inspect request ${r.id}`}
      >
        <LocalTime timestamp={r.timestamp} precision="second" />
      </Button>
    ),
  },
  {
    key: "model",
    label: "Model",
    cellClass:
      "px-3 py-2.5 font-mono text-xs font-medium text-basalt-foreground max-w-[160px] truncate",
    render: (r) => r.model,
  },
  {
    key: "path",
    label: "Path",
    cellClass: `${mono} max-w-[120px] truncate`,
    render: (r) => truncate(r.path, 24),
  },
  {
    key: "client_format",
    label: "Format",
    cellClass: "px-3 py-2.5",
    render: (r) => (
      <Badge tone="neutral" className="text-xs">
        {r.client_format}
      </Badge>
    ),
  },
  {
    key: "status",
    label: "Status",
    cellClass: "px-3 py-2.5",
    render: (r) => (
      <Badge
        tone={r.status === "success" ? "success" : r.status === "cancelled" ? "neutral" : "danger"}
        variant={r.status !== "success" && r.status !== "cancelled" ? "solid" : "soft"}
        className="text-xs"
      >
        {r.status}
      </Badge>
    ),
  },
  {
    key: "latency_ms",
    label: "Latency",
    sort: "latency_ms",
    cellClass: mono,
    render: (r) => formatLatency(r.latency_ms),
  },
  {
    key: "ttft_ms",
    label: "TTFT",
    sort: "ttft_ms",
    cellClass: mono,
    render: (r) => (r.ttft_ms != null ? formatLatency(r.ttft_ms) : "—"),
  },
  {
    key: "processing_ms",
    label: "Processing",
    sort: "processing_ms",
    cellClass: mono,
    render: (r) => (r.processing_ms != null ? formatLatency(r.processing_ms) : "—"),
  },
  {
    key: "tokens",
    label: "Tokens (in/out)",
    sort: "total_tokens",
    cellClass: mono,
    render: (r) =>
      `${(r.input_tokens ?? 0).toLocaleString()} / ${(r.output_tokens ?? 0).toLocaleString()}`,
  },
  { key: "stream", label: "Stream", cellClass: muted, render: (r) => (r.stream ? "yes" : "no") },
  { key: "strategy", label: "Strategy", cellClass: muted, render: (r) => r.strategy || "—" },
  { key: "upstream", label: "Upstream", cellClass: muted, render: (r) => r.upstream || "—" },
  {
    key: "protocol_mode",
    label: "Protocol",
    cellClass: "px-3 py-2.5",
    render: (r) => (
      <Badge
        tone={
          r.protocol_mode === "native"
            ? "success"
            : r.protocol_mode === "translated"
              ? "warning"
              : "neutral"
        }
        className="text-xs"
      >
        {protocolLabel(r.protocol_mode)}
      </Badge>
    ),
  },
  {
    key: "account_name",
    label: "API Key",
    cellClass: "max-w-44 px-3 py-2.5 text-xs",
    render: (r) => (
      <IdentityHint identity={keyIdentity(r.key_id)}>
        <Button
          variant="ghost"
          size="sm"
          className="h-auto max-w-full justify-start p-0 text-xs font-normal"
        >
          <span className="truncate">{r.account_name || "Unattributed"}</span>
        </Button>
      </IdentityHint>
    ),
  },
  { key: "client_name", label: "Client", cellClass: muted, render: (r) => r.client_name || "—" },
  {
    key: "session_id",
    label: "Session",
    cellClass: `${mono} max-w-[100px] truncate`,
    render: (r) => (r.session_id ? truncate(r.session_id, 12) : "—"),
  },
  { key: "status_code", label: "Code", cellClass: mono, render: (r) => r.status_code },
  {
    key: "stop_reason",
    label: "Stop Reason",
    cellClass: muted,
    render: (r) => r.stop_reason || "—",
  },
  {
    key: "tool_call_count",
    label: "Tools",
    cellClass: mono,
    render: (r) => (r.tool_call_count > 0 ? r.tool_call_count : "—"),
  },
  { key: "routing_path", label: "Routing", cellClass: muted, render: (r) => r.routing_path || "—" },
  {
    key: "translated_model",
    label: "Translated",
    cellClass: `${mono} max-w-[120px] truncate`,
    render: (r) => r.translated_model || "—",
  },
  {
    key: "error_message",
    label: "Error",
    cellClass: "px-3 py-2.5 text-xs text-basalt-destructive max-w-[150px] truncate",
    render: (r) => r.error_message || "—",
  },
];

const DEFAULT_VISIBLE = getDefaultVisibleColumns();

export function RequestTable({
  data,
  hasMore,
  nextCursor,
  total,
  visibleColumns = DEFAULT_VISIBLE,
  onRowClick,
}: {
  data: ExtendedRequestRecord[];
  hasMore: boolean;
  nextCursor?: string | undefined;
  total?: number | undefined;
  visibleColumns?: Set<string>;
  onRowClick?: (req: ExtendedRequestRecord) => void;
}) {
  const router = useRouter();
  const pathname = useAppPathname();
  const searchParams = useAppSearchParams();
  const currentSort = (searchParams.get("sort") ?? "timestamp") as SortColumn;
  const currentOrder = searchParams.get("order") ?? "desc";

  const pushUrl = useCallback(
    (params: URLSearchParams) => {
      const qs = params.toString();
      router.push(qs ? `${pathname}?${qs}` : pathname);
    },
    [router, pathname],
  );

  const toggleSort = useCallback(
    (column: SortColumn) => {
      const params = new URLSearchParams(searchParams.toString());
      if (currentSort === column) params.set("order", currentOrder === "desc" ? "asc" : "desc");
      else {
        params.set("sort", column);
        params.set("order", "desc");
      }
      for (const k of ["cursor", "offset", "prevCursors"]) params.delete(k);
      pushUrl(params);
    },
    [searchParams, currentSort, currentOrder, pushUrl],
  );

  const paginate = useCallback(
    (dir: "prev" | "next") => {
      const params = new URLSearchParams(searchParams.toString());
      if (currentSort === "timestamp") {
        if (dir === "next" && nextCursor) {
          const prev = params.get("prevCursors") ?? "";
          const cur = params.get("cursor") ?? "";
          params.set("prevCursors", prev ? `${prev},${cur}` : cur);
          params.set("cursor", nextCursor);
        } else {
          const stack = (params.get("prevCursors") ?? "").split(",").filter(Boolean);
          const prev = stack.pop();
          if (stack.length) params.set("prevCursors", stack.join(","));
          else params.delete("prevCursors");
          if (prev) params.set("cursor", prev);
          else params.delete("cursor");
        }
      } else {
        const offset = Number.parseInt(params.get("offset") ?? "0", 10);
        const limit = Number.parseInt(params.get("limit") ?? "50", 10);
        const next = dir === "next" ? offset + limit : Math.max(0, offset - limit);
        if (next === 0) params.delete("offset");
        else params.set("offset", String(next));
        params.delete("cursor");
      }
      pushUrl(params);
    },
    [searchParams, currentSort, nextCursor, pushUrl],
  );

  const canGoPrev =
    currentSort === "timestamp"
      ? searchParams.has("cursor")
      : Number.parseInt(searchParams.get("offset") ?? "0", 10) > 0;
  const activeCols = COLUMNS.filter((c) => visibleColumns.has(c.key));

  return (
    <div>
      <LayerCard padding="none" className="overflow-hidden">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="border-basalt-border hover:bg-transparent">
                {activeCols.map((col) => (
                  <TableHead
                    key={col.key}
                    aria-sort={
                      col.sort
                        ? currentSort !== col.sort
                          ? "none"
                          : currentOrder === "asc"
                            ? "ascending"
                            : "descending"
                        : undefined
                    }
                    className="px-3 py-2.5 h-auto text-card-label font-medium"
                  >
                    {col.sort ? (
                      <button
                        type="button"
                        onClick={() => col.sort && toggleSort(col.sort)}
                        className="inline-flex items-center gap-1 hover:text-basalt-foreground transition-colors"
                      >
                        {col.label}
                        <ArrowUpDown
                          className={`h-3 w-3 ${currentSort === col.sort ? "text-basalt-foreground" : "text-basalt-muted-foreground"}`}
                        />
                      </button>
                    ) : (
                      col.label
                    )}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.length === 0 ? (
                <TableRow className="border-basalt-border/50">
                  <TableCell
                    colSpan={activeCols.length || 1}
                    className="text-center text-basalt-muted-foreground py-8"
                  >
                    No requests found
                  </TableCell>
                </TableRow>
              ) : (
                data.map((req) => (
                  <TableRow
                    key={req.id}
                    className={cn(
                      "border-basalt-border/50 hover:bg-basalt-background/50",
                      onRowClick && "cursor-pointer",
                    )}
                    onClick={() => onRowClick?.(req)}
                  >
                    {activeCols.map((col) => (
                      <TableCell key={col.key} className={col.cellClass}>
                        {col.render(req)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </LayerCard>

      <div className="flex items-center justify-between mt-4">
        <p className="text-sm text-basalt-muted-foreground">
          {total != null ? `${total.toLocaleString()} total` : `${data.length} shown`}
        </p>
        <div className="flex items-center gap-2">
          {canGoPrev && (
            <Button variant="outline" size="sm" onClick={() => paginate("prev")}>
              <ChevronLeft className="h-4 w-4" />
              Previous
            </Button>
          )}
          {hasMore && (
            <Button variant="outline" size="sm" onClick={() => paginate("next")}>
              Next
              <ChevronRight className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
