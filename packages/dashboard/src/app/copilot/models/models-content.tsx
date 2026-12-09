"use client";

import { Badge, Button, LayerCard } from "@nocoo/basalt";
import { PageHeader } from "@nocoo/basalt/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@nocoo/basalt/components/table";
import { TagBadge } from "@nocoo/basalt/components/tag-badge";
import { Boxes, Brain, Building2, Eye, RefreshCw } from "@nocoo/basalt/icons";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { CopyButton } from "@/components/copy-button";
import { SectionIcon } from "@/components/section-icon";
import { StatCard } from "@/components/stats/stat-card";
import { formatCompact } from "@/lib/chart-config";
import { routingRequest } from "@/lib/routing-client";
import { COPILOT_UPSTREAM_ID } from "@/lib/routing-model";
import type { CopilotModel } from "@/lib/types";

const modelType = (m: CopilotModel) => m.capabilities?.type ?? "Unknown";

export function CopilotModelsContent({ data }: { data: CopilotModel[] }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const loading = isPending || isRefreshing;

  const groups = useMemo(() => {
    const map = new Map<string, CopilotModel[]>();
    for (const m of data) {
      const v = m.vendor ?? "Unknown";
      const list = map.get(v) ?? [];
      list.push(m);
      map.set(v, list);
    }
    return [...map.entries()]
      .map(([vendor, models]) => ({
        vendor,
        models: models.sort(
          (a, b) => modelType(a).localeCompare(modelType(b)) || a.id.localeCompare(b.id),
        ),
      }))
      .sort((a, b) => a.vendor.localeCompare(b.vendor));
  }, [data]);

  const maxContext = data.reduce(
    (m, x) => Math.max(m, x.capabilities?.limits?.max_context_window_tokens ?? 0),
    0,
  );
  const pickerCount = data.filter((m) => m.model_picker_enabled).length;
  const previewCount = data.filter((m) => Boolean(m.preview_state)).length;

  async function handleRefresh() {
    setIsRefreshing(true);
    setRefreshError(null);
    try {
      await routingRequest(
        `/api/upstreams/${encodeURIComponent(COPILOT_UPSTREAM_ID)}/models/refresh`,
        { method: "POST" },
      );
      startTransition(() => router.refresh());
    } catch (err) {
      setRefreshError(err instanceof Error ? err.message : "Refresh failed");
    } finally {
      setIsRefreshing(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Models"
        description={
          <>
            Copilot models, capabilities and limits.{" "}
            <span className="text-basalt-muted-foreground">
              {data.length} model{data.length !== 1 ? "s" : ""} across {groups.length} vendor
              {groups.length !== 1 ? "s" : ""}.
            </span>
          </>
        }
        actions={
          <Button variant="outline" size="sm" onClick={handleRefresh} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
        }
      />
      {refreshError && <p className="text-xs text-basalt-destructive">{refreshError}</p>}

      <div className="grid grid-cols-2 @min-[48rem]/page:grid-cols-4 gap-3">
        <StatCard icon={Boxes} label="Models" value={data.length.toLocaleString()} />
        <StatCard icon={Building2} label="Vendors" value={groups.length.toLocaleString()} />
        <StatCard
          icon={Brain}
          label="Max Context"
          value={maxContext > 0 ? `${formatCompact(maxContext)} tok` : "—"}
        />
        <StatCard
          icon={Eye}
          label="Picker / Preview"
          value={`${pickerCount} / ${previewCount}`}
          detail="enabled / preview state"
        />
      </div>

      {groups.map(({ vendor, models }) => (
        <LayerCard key={vendor} padding="none" className="overflow-hidden">
          <LayerCard.Header className="items-center">
            <h2 className="flex items-center gap-2.5 text-sm font-semibold text-basalt-foreground">
              <SectionIcon icon={Boxes} tone="purple" /> {vendor}
            </h2>
            <Badge tone="neutral">{models.length}</Badge>
          </LayerCard.Header>
          <div className="overflow-x-auto">
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[22%]">Model ID</TableHead>
                  <TableHead className="hidden sm:table-cell w-[13%]">Name</TableHead>
                  <TableHead className="hidden xl:table-cell w-[8%]">Version</TableHead>
                  <TableHead className="hidden xl:table-cell w-[10%]">Family</TableHead>
                  <TableHead className="hidden md:table-cell w-[10%]">Type</TableHead>
                  <TableHead className="w-[11%] text-right">Context</TableHead>
                  <TableHead className="hidden sm:table-cell w-[10%] text-right">
                    Max Output
                  </TableHead>
                  <TableHead className="hidden lg:table-cell w-[8%]">Picker</TableHead>
                  <TableHead className="hidden lg:table-cell w-[8%]">Preview</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {models.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="truncate">
                      <span className="inline-flex items-center gap-1.5 max-w-full">
                        <span className="font-mono text-xs truncate">{m.id}</span>
                        <CopyButton value={m.id} ariaLabel={`Copy ${m.id}`} className="h-5 w-5" />
                      </span>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell font-medium truncate">
                      {m.name ?? "—"}
                    </TableCell>
                    <TableCell className="hidden xl:table-cell text-basalt-muted-foreground truncate">
                      {m.version ?? "—"}
                    </TableCell>
                    <TableCell className="hidden xl:table-cell truncate">
                      {m.capabilities?.family ?? "—"}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <TagBadge name={modelType(m)} size="sm" />
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {m.capabilities?.limits?.max_context_window_tokens?.toLocaleString() ?? "—"}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell text-right font-mono text-xs">
                      {m.capabilities?.limits?.max_output_tokens?.toLocaleString() ?? "—"}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">
                      {m.model_picker_enabled === undefined ? (
                        <span className="text-basalt-muted-foreground">Unknown</span>
                      ) : (
                        <Badge tone={m.model_picker_enabled ? "success" : "neutral"}>
                          {m.model_picker_enabled ? "Yes" : "No"}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">
                      {m.preview_state ? (
                        <Badge tone="info">{m.preview_state}</Badge>
                      ) : (
                        <span className="text-basalt-muted-foreground">-</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </LayerCard>
      ))}
    </>
  );
}
