"use client";

import {
  Badge,
  Button,
  LayerCard,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@nocoo/basalt";
import { Banner } from "@nocoo/basalt/components/banner";
import { CodeHighlighted } from "@nocoo/basalt/components/code";
import { Copy, Terminal, TriangleAlert, X } from "@nocoo/basalt/icons";
import Link from "next/link";
import type { ReactNode } from "react";
import { IPLookup } from "@/components/analytics/panels/ip-management";
import { IdentityHint } from "@/components/identity-hint";
import { LocalTime } from "@/components/local-time";
import { useLogDock } from "@/components/logs/log-dock-context";
import { type AnalyticsFilters, DEFAULT_FILTERS } from "@/lib/analytics-filters";
import { formatLatency } from "@/lib/chart-config";
import {
  dimensionHref,
  keyIdentity,
  monitorHref,
  PROTOCOL_META,
  protocolLabel,
  requestProtocolRoute,
  requestTranslationWarning,
} from "@/lib/monitor";
import type { ExtendedRequestRecord } from "@/lib/types";

type RowSpec = [label: string, value: ReactNode, mono?: boolean];

function formatJson(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

function DetailRows({ rows }: { rows: RowSpec[] }) {
  return (
    <>
      {rows.map(([label, value, mono]) =>
        value === null || value === undefined || value === "" ? null : (
          <div
            key={label}
            className="flex justify-between items-start gap-4 py-1.5 border-b border-basalt-border/30 last:border-0"
          >
            <span className="text-xs text-basalt-muted-foreground shrink-0">{label}</span>
            <span className={`min-w-0 break-words text-xs text-right ${mono ? "font-mono" : ""}`}>
              {value}
            </span>
          </div>
        ),
      )}
    </>
  );
}

const fmtNum = (n: number | null | undefined) => (n != null ? n.toLocaleString() : "—");

export function RequestDetailDrawer({
  request,
  open,
  onOpenChange,
  filters = DEFAULT_FILTERS,
}: {
  request: ExtendedRequestRecord | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filters?: AnalyticsFilters;
}) {
  const { openLogs } = useLogDock();
  if (!request) return null;

  const safeLatency = Math.max(request.latency_ms, 1);
  const ttftPct =
    request.ttft_ms != null && request.ttft_ms > 0
      ? Math.min((request.ttft_ms / safeLatency) * 100, 100)
      : 0;
  const procPct =
    request.processing_ms != null && request.processing_ms > 0
      ? Math.min((request.processing_ms / safeLatency) * 100, 100 - ttftPct)
      : 0;
  const warning = requestTranslationWarning(request);
  const isJsonSession =
    request.session_id.trimStart().startsWith("{") ||
    request.session_id.trimStart().startsWith("[");

  const sections: Array<{ title: string; rows: RowSpec[]; extra?: ReactNode }> = [
    {
      title: "Request",
      rows: [
        ["Path", request.path, true],
        [
          "Model",
          <Link
            key="m"
            className="text-basalt-primary underline underline-offset-2"
            href={dimensionHref("model", request.model, filters)}
          >
            Analyze {request.model}
          </Link>,
          true,
        ],
        ["Resolved Model", request.routing?.resolved_model ?? request.resolved_model, true],
        ["Translated Model", request.translated_model || null, true],
        ["Format", request.client_format],
        ["Stream", request.stream ? "Yes" : "No"],
        ["Status Code", request.status_code, true],
        ["Upstream Status", request.upstream_status, true],
      ],
    },
    {
      title: "Tokens",
      rows: [
        ["Input", fmtNum(request.input_tokens), true],
        ["Output", fmtNum(request.output_tokens), true],
        [
          "Total",
          request.input_tokens != null && request.output_tokens != null
            ? (request.input_tokens + request.output_tokens).toLocaleString()
            : "—",
          true,
        ],
        ["Cache Read", fmtNum(request.cache_read_tokens), true],
        ["Cache Write", fmtNum(request.cache_write_tokens), true],
      ],
    },
    {
      title: "Routing",
      rows: [
        ["Strategy", request.strategy || null],
        ["Upstream", request.upstream || null],
        ["Upstream Format", request.upstream_format || null],
        ["Routing Path", request.routing_path || null],
        ["Copilot Model", request.copilot_model || null, true],
      ],
    },
  ];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
        <SheetClose
          aria-label="Close"
          className="absolute top-3 right-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-basalt-muted-foreground hover:bg-basalt-accent hover:text-basalt-foreground"
        >
          <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
        </SheetClose>
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2 pr-8">
            <Badge
              tone={
                request.status === "success"
                  ? "success"
                  : request.status === "cancelled"
                    ? "neutral"
                    : "danger"
              }
              variant={
                request.status !== "success" && request.status !== "cancelled" ? "solid" : "soft"
              }
            >
              {request.status}
            </Badge>{" "}
            <span className="truncate font-mono text-sm">{request.model}</span>
          </SheetTitle>
          <SheetDescription>
            <LocalTime timestamp={request.timestamp} precision="millisecond" />
          </SheetDescription>
        </SheetHeader>

        <div className="px-4 pb-4 space-y-4">
          <LayerCard padding="sm" className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                tone={
                  request.protocol_mode === "native"
                    ? "success"
                    : request.protocol_mode === "translated"
                      ? "warning"
                      : "neutral"
                }
              >
                {protocolLabel(request.protocol_mode)}
              </Badge>
              {request.server_tools_used > 0 && <Badge tone="neutral">Server tools</Badge>}
            </div>
            {warning ? (
              <Banner
                tone="warning"
                size="sm"
                icon={<TriangleAlert className="size-4" aria-hidden="true" />}
                {...warning}
              />
            ) : (
              <>
                <p className="text-sm font-medium">{requestProtocolRoute(request)}</p>
                <p className="text-xs leading-relaxed text-basalt-muted-foreground">
                  {PROTOCOL_META[request.protocol_mode].description}
                </p>
              </>
            )}
          </LayerCard>

          {request.routing && (
            <section
              aria-label="Routing details"
              className="rounded-widget border border-basalt-border p-3"
            >
              <div className="mb-2 flex items-center gap-2">
                <h4 className="text-sm font-medium">Routing</h4>
                {request.routing.diagnostic && (
                  <Badge tone="info" className="text-xs">
                    Diagnostic · quota accounted
                  </Badge>
                )}
              </div>
              <DetailRows
                rows={[
                  ["Chosen target", request.routing.upstream_name],
                  ["Upstream ID", request.routing.upstream_id, true],
                  ["Rule ID", request.routing.rule_id, true],
                  ["Period", request.routing.period_id ?? "Default chain", true],
                  ["Requested model", request.routing.requested_model, true],
                  ["Resolved model", request.routing.resolved_model, true],
                  ["Quota window", request.routing.quota_window_id ?? "No quota", true],
                  ["Multiplier", `${request.routing.multiplier}×`, true],
                  [
                    "Weighted usage",
                    `${request.routing.weighted_tokens.toLocaleString(undefined, { maximumFractionDigits: 6 })} tokens`,
                    true,
                  ],
                  [
                    "Usage completeness",
                    request.routing.usage_complete ? "Complete" : "Incomplete",
                  ],
                  ["Accounting", request.routing.accounting_healthy ? "Healthy" : "Blocked"],
                  [
                    "Admitted at",
                    <LocalTime
                      key="a"
                      timestamp={request.routing.admitted_at}
                      precision="millisecond"
                    />,
                    true,
                  ],
                  [
                    "Skipped candidates",
                    request.routing.skipped.map((s) => `${s.upstream_id} · ${s.reason}`).join("; "),
                    true,
                  ],
                ]}
              />
            </section>
          )}

          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-basalt-muted-foreground truncate flex-1">
              {request.id}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void navigator.clipboard?.writeText(request.id).catch(() => undefined)}
              aria-label="Copy request ID"
            >
              <Copy className="size-3" />
            </Button>
          </div>

          <section>
            <h4 className="text-xs font-medium text-basalt-foreground mb-2">Timing</h4>
            <div className="h-6 flex rounded overflow-hidden bg-basalt-muted text-xs mb-1">
              {request.ttft_ms != null && ttftPct > 0 && (
                <div
                  className="flex items-center justify-center bg-basalt-chart-2 text-white"
                  style={{ width: `${ttftPct}%` }}
                  title={`TTFT: ${formatLatency(request.ttft_ms)}`}
                >
                  {ttftPct > 15 && "TTFT"}
                </div>
              )}
              {request.processing_ms != null && procPct > 0 && (
                <div
                  className="flex items-center justify-center bg-basalt-chart-3 text-white"
                  style={{ width: `${procPct}%` }}
                  title={`Processing: ${formatLatency(request.processing_ms)}`}
                >
                  {procPct > 15 && "Proc"}
                </div>
              )}
              <div
                className="flex flex-1 items-center justify-center bg-basalt-chart-1 text-white"
                title={`Total: ${formatLatency(request.latency_ms)}`}
              >
                {formatLatency(request.latency_ms)}
              </div>
            </div>
            <DetailRows
              rows={[
                ["Total Latency", formatLatency(request.latency_ms), true],
                ["TTFT", request.ttft_ms != null ? formatLatency(request.ttft_ms) : null, true],
                [
                  "Processing",
                  request.processing_ms != null ? formatLatency(request.processing_ms) : null,
                  true,
                ],
              ]}
            />
          </section>

          {sections.map((sec) => (
            <section key={sec.title}>
              <h4 className="text-xs font-medium text-basalt-foreground mb-2">{sec.title}</h4>
              <DetailRows rows={sec.rows} />
            </section>
          ))}

          <section>
            <h4 className="text-xs font-medium text-basalt-foreground mb-2">Client</h4>
            <IPLookup ip={request.client_ip ?? ""} />
            <DetailRows
              rows={[
                ["Peer IP", request.peer_ip, true],
                ["IP source", request.ip_source],
                [
                  "API Key",
                  <IdentityHint key="k" identity={keyIdentity(request.key_id)}>
                    <Link
                      className="text-basalt-primary underline underline-offset-2"
                      href={dimensionHref("key_id", request.key_id, filters)}
                    >
                      {request.account_name || "Unattributed"}
                    </Link>
                  </IdentityHint>,
                ],
                [
                  "Client",
                  request.client_name ? (
                    <Link
                      key="c"
                      className="text-basalt-primary underline underline-offset-2"
                      href={dimensionHref("client", request.client_name, filters)}
                    >
                      {request.client_name}
                    </Link>
                  ) : null,
                ],
                ["Version", request.client_version],
                ...(!request.session_id || isJsonSession
                  ? []
                  : ([
                      [
                        "Session",
                        <Link
                          key="s"
                          className="text-basalt-primary underline underline-offset-2 break-all"
                          href={monitorHref("/requests", filters, { session: request.session_id })}
                        >
                          {request.session_id}
                        </Link>,
                        true,
                      ],
                    ] as RowSpec[])),
              ]}
            />
            {request.session_id && isJsonSession && (
              <div className="py-1.5">
                <div className="text-xs text-basalt-muted-foreground mb-1">Session</div>
                <CodeHighlighted
                  code={formatJson(request.session_id)}
                  className="max-h-48 overflow-auto"
                />
              </div>
            )}
          </section>

          <section>
            <h4 className="text-xs font-medium text-basalt-foreground mb-2">Response</h4>
            <DetailRows
              rows={[
                ["Stop Reason", request.stop_reason || null],
                ["Tool Calls", request.tool_call_count > 0 ? request.tool_call_count : null, true],
              ]}
            />
            {request.error_message && (
              <div className="mt-2 p-2 rounded bg-basalt-destructive/10 border border-basalt-destructive/20">
                <p className="text-xs font-medium text-basalt-destructive mb-1">Error</p>
                <p className="text-xs text-basalt-destructive/80 font-mono whitespace-pre-wrap break-all">
                  {request.error_message}
                </p>
              </div>
            )}
          </section>

          <div className="pt-2">
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => {
                onOpenChange(false);
                openLogs(request.id);
              }}
            >
              <Terminal className="size-3 mr-1.5" />
              View in Live Logs
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
