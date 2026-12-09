"use client";

import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@nocoo/basalt";
import { Settings2 } from "@nocoo/basalt/icons";

export interface ColumnDef {
  key: string;
  label: string;
  defaultVisible: boolean;
}

export const ALL_COLUMNS: ColumnDef[] = [
  { key: "timestamp", label: "Time", defaultVisible: true },
  { key: "model", label: "Model", defaultVisible: true },
  { key: "protocol_mode", label: "Protocol", defaultVisible: true },
  { key: "account_name", label: "API Key", defaultVisible: true },
  { key: "status", label: "Status", defaultVisible: true },
  { key: "latency_ms", label: "Latency", defaultVisible: true },
  { key: "ttft_ms", label: "TTFT", defaultVisible: true },
  { key: "tokens", label: "Tokens", defaultVisible: true },
  { key: "stream", label: "Stream", defaultVisible: false },
  { key: "path", label: "Path", defaultVisible: false },
  { key: "client_format", label: "Format", defaultVisible: false },
  { key: "strategy", label: "Strategy", defaultVisible: false },
  { key: "upstream", label: "Upstream", defaultVisible: false },
  { key: "client_name", label: "Client", defaultVisible: false },
  { key: "session_id", label: "Session", defaultVisible: false },
  { key: "status_code", label: "Status Code", defaultVisible: false },
  { key: "processing_ms", label: "Processing", defaultVisible: false },
  { key: "stop_reason", label: "Stop Reason", defaultVisible: false },
  { key: "tool_call_count", label: "Tool Calls", defaultVisible: false },
  { key: "routing_path", label: "Routing", defaultVisible: false },
  { key: "translated_model", label: "Translated Model", defaultVisible: false },
  { key: "error_message", label: "Error", defaultVisible: false },
];

export function getDefaultVisibleColumns(): Set<string> {
  return new Set(ALL_COLUMNS.filter((c) => c.defaultVisible).map((c) => c.key));
}

export function ColumnConfig({
  visibleColumns,
  onToggle,
}: {
  visibleColumns: Set<string>;
  onToggle: (key: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" aria-label="Configure columns">
          <Settings2 className="size-3.5 mr-1.5" />
          Columns
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs">Toggle columns</DropdownMenuLabel>
        {ALL_COLUMNS.map((col) => (
          <DropdownMenuCheckboxItem
            key={col.key}
            checked={visibleColumns.has(col.key)}
            onSelect={(e) => {
              e.preventDefault();
              onToggle(col.key);
            }}
            className="text-xs"
          >
            {col.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
