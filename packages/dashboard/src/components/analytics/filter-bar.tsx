"use client";

import { Button, Input } from "@nocoo/basalt";
import { FilterChip } from "@nocoo/basalt/components/filter-bar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nocoo/basalt/components/select";
import { Filter, RefreshCw, RotateCcw } from "@nocoo/basalt/icons";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState, useTransition } from "react";
import { LocalTime } from "@/components/local-time";
import { useAutoRefresh } from "@/hooks/use-auto-refresh";
import {
  type AnalyticsFilters,
  DEFAULT_FILTERS,
  filterLabel,
  filtersToSearchParams,
  searchParamsToFilters,
  type TimeRange,
} from "@/lib/analytics-filters";
import { useAppPathname } from "@/lib/app-navigation";
import { keyIdentity, PROTOCOL_META, PROTOCOL_MODES, type UsageDimension } from "@/lib/monitor";
import { TimeRangePicker } from "./time-range-picker";

const SKIP_CHIPS = new Set(["range", "from", "to"]);

const INVESTIGATION_FIELDS = [
  ["client_ip", "monitor-ip", "Source IP", "Source IP", "Exact IPv4 / IPv6 address", "w-64"],
  ["client", "monitor-client", "Client", "Client name", "Exact client name", "w-44"],
  ["session", "monitor-session", "Session", "Session ID", "Exact session ID", "w-64"],
  ["upstream", "monitor-upstream", "Upstream", "Upstream name", "Exact upstream name", "w-44"],
] as const;

function FilterSelect({
  value,
  onChange,
  ariaLabel,
  placeholder,
  options,
  className = "w-auto text-xs min-w-[140px]",
  title,
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder: string;
  options: ReadonlyArray<{ value: string; label: string; title?: string; ariaLabel?: string }>;
  className?: string;
  title?: string | undefined;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" className={className} aria-label={ariaLabel} title={title}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="__all__">{placeholder}</SelectItem>
        {options.map((opt) => (
          <SelectItem
            key={opt.value}
            value={opt.value}
            title={opt.title}
            aria-label={opt.ariaLabel}
          >
            {opt.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function FilterBar({
  models = [],
  strategies = [],
  upstreams = [],
  keys = [],
  investigation = false,
  compact = false,
  tabDimension,
  autoRefresh = false,
}: {
  models?: string[];
  strategies?: string[];
  upstreams?: string[];
  keys?: { id: string; label: string }[];
  investigation?: boolean;
  compact?: boolean;
  tabDimension?: UsageDimension | undefined;
  autoRefresh?: boolean;
}) {
  const router = useRouter();
  const pathname = useAppPathname();
  const searchParams = useSearchParams();
  const [refreshing, startRefresh] = useTransition();
  const [refreshInterval, setRefreshInterval] = useState("3000");
  const refresh = useCallback(() => startRefresh(() => router.refresh()), [router]);
  useAutoRefresh(autoRefresh ? Number(refreshInterval) : 0, refresh, refreshing);

  const filters = useMemo(() => searchParamsToFilters(searchParams), [searchParams]);

  const pushFilters = useCallback(
    (next: AnalyticsFilters) => {
      const qs = filtersToSearchParams(next).toString();
      router.push(qs ? `${pathname}?${qs}` : pathname);
    },
    [pathname, router],
  );

  const updateFilters = useCallback(
    (patch: Record<string, string | number | boolean | undefined>) => {
      const base = { ...filters } as unknown as Record<string, unknown>;
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) Reflect.deleteProperty(base, k);
        else base[k] = v;
      }
      pushFilters(base as unknown as AnalyticsFilters);
    },
    [filters, pushFilters],
  );

  const setDim = (key: string, value: string) =>
    updateFilters({ [key]: value === "__all__" ? undefined : value });

  const resetFilters = () =>
    pushFilters({
      ...DEFAULT_FILTERS,
      ...(tabDimension === "model" ? { model: filters.model } : {}),
      ...(tabDimension === "key_id" ? { key_id: filters.key_id, account: filters.account } : {}),
    });

  const handleRangeChange = (range: TimeRange) => {
    const next: AnalyticsFilters = { ...filters, range };
    if (range !== "custom") {
      delete next.from;
      delete next.to;
    }
    pushFilters(next);
  };

  const activeChips = useMemo(
    () =>
      Object.entries(filters)
        .filter(
          ([k, v]) =>
            !SKIP_CHIPS.has(k) &&
            v !== undefined &&
            v !== "" &&
            k !== tabDimension &&
            !(tabDimension === "key_id" && k === "account"),
        )
        .map(([key, value]) => ({
          key,
          value:
            key === "min_latency" || key === "max_latency"
              ? `${value}ms`
              : typeof value === "boolean"
                ? value
                  ? "Yes"
                  : "No"
                : key === "key_id"
                  ? (keys.find((k) => k.id === value)?.label ?? "Selected key")
                  : String(value),
        })),
    [filters, tabDimension, keys],
  );

  const strOpts = (items: string[]) => items.filter(Boolean).map((v) => ({ value: v, label: v }));

  return (
    <div className="w-full space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <TimeRangePicker value={filters.range} onChange={handleRangeChange} />

        {!compact && (
          <>
            <FilterSelect
              value={filters.protocol_mode ?? "__all__"}
              onChange={(v) => setDim("protocol_mode", v)}
              ariaLabel="Filter by protocol"
              placeholder="All protocols"
              options={PROTOCOL_MODES.map((m) => ({ value: m, label: PROTOCOL_META[m].label }))}
            />
            {keys.length > 0 && (
              <FilterSelect
                value={filters.key_id ?? "__all__"}
                onChange={(v) =>
                  updateFilters({ key_id: v === "__all__" ? undefined : v, account: undefined })
                }
                ariaLabel="Filter by API key"
                placeholder="All keys"
                className="w-auto min-w-[140px] max-w-64 text-xs"
                title={filters.key_id ? keyIdentity(filters.key_id) : undefined}
                options={keys.map((k) => ({
                  value: k.id,
                  label: k.label,
                  title: keyIdentity(k.id),
                  ariaLabel: `${k.label} · ${k.id.startsWith("legacy:") ? "historical" : k.id}`,
                }))}
              />
            )}
            {models.length > 0 && (
              <FilterSelect
                value={filters.model ?? "__all__"}
                onChange={(v) => setDim("model", v)}
                ariaLabel="Filter by model"
                placeholder="All models"
                options={strOpts(models)}
              />
            )}
            {strategies.length > 0 && (
              <FilterSelect
                value={filters.strategy ?? "__all__"}
                onChange={(v) => setDim("strategy", v)}
                ariaLabel="Filter by strategy"
                placeholder="All strategies"
                options={strOpts(strategies)}
              />
            )}
            {upstreams.length > 0 && (
              <FilterSelect
                value={filters.upstream ?? "__all__"}
                onChange={(v) => setDim("upstream", v)}
                ariaLabel="Filter by upstream"
                placeholder="All upstreams"
                options={strOpts(upstreams)}
              />
            )}
            <FilterSelect
              value={filters.status ?? "__all__"}
              onChange={(v) => setDim("status", v)}
              ariaLabel="Filter by status"
              placeholder="All statuses"
              className="w-auto text-xs min-w-[120px]"
              options={strOpts(["success", "error", "cancelled", "denied"])}
            />
            <FilterSelect
              value={filters.stream === undefined ? "__all__" : String(filters.stream)}
              onChange={(v) =>
                updateFilters({ stream: v === "__all__" ? undefined : v === "true" })
              }
              ariaLabel="Filter by stream"
              placeholder="All modes"
              className="w-auto text-xs min-w-[130px]"
              options={[
                { value: "true", label: "Streaming" },
                { value: "false", label: "Synchronous" },
              ]}
            />
          </>
        )}

        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            disabled={refreshing}
            onClick={refresh}
            aria-label="Refresh monitoring data"
          >
            <RefreshCw className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {autoRefresh && (
            <Select value={refreshInterval} onValueChange={setRefreshInterval}>
              <SelectTrigger
                size="sm"
                className="w-auto text-xs"
                aria-label="Auto-refresh interval"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="0">Auto: off</SelectItem>
                <SelectItem value="1000">Every 1s</SelectItem>
                <SelectItem value="3000">Every 3s</SelectItem>
                <SelectItem value="5000">Every 5s</SelectItem>
              </SelectContent>
            </Select>
          )}
        </div>

        {activeChips.length > 0 && (
          <div className="flex items-center gap-1.5 ml-auto">
            <span className="text-xs text-basalt-muted-foreground">
              <Filter className="inline size-3 mr-0.5" />
              {activeChips.length} active
            </span>
            <Button variant="ghost" size="sm" onClick={resetFilters}>
              <RotateCcw className="size-3" />
              Reset
            </Button>
          </div>
        )}
      </div>

      {filters.range === "custom" && filters.from !== undefined && filters.to !== undefined && (
        <p className="text-xs text-basalt-muted-foreground">
          Selected interval: <LocalTime timestamp={filters.from} /> –{" "}
          <LocalTime timestamp={filters.to} />
        </p>
      )}

      {investigation && (
        <details className="text-xs text-basalt-muted-foreground">
          <summary className="cursor-pointer py-1">IP, client & session filters</summary>
          <form
            className="mt-2 flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const fd = new FormData(event.currentTarget);
              updateFilters(
                Object.fromEntries(
                  INVESTIGATION_FIELDS.map(([name]) => [
                    name,
                    String(fd.get(name) ?? "").trim() || undefined,
                  ]),
                ),
              );
            }}
          >
            {INVESTIGATION_FIELDS.map(([name, id, label, ariaLabel, placeholder, width]) => (
              <label key={name} htmlFor={id} className="space-y-1">
                {label}
                <Input
                  id={id}
                  key={`${name}-${filters[name]}`}
                  name={name}
                  aria-label={ariaLabel}
                  defaultValue={filters[name] ?? ""}
                  placeholder={placeholder}
                  className={`h-8 ${width} text-xs`}
                />
              </label>
            ))}
            <Button type="submit" variant="outline" size="sm">
              Apply
            </Button>
          </form>
        </details>
      )}

      {activeChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {activeChips.map((chip) => (
            <FilterChip
              key={chip.key}
              label={filterLabel(chip.key)}
              value={chip.value}
              removeLabel={`Remove ${filterLabel(chip.key)} filter`}
              onRemove={() => updateFilters({ [chip.key]: undefined })}
            />
          ))}
        </div>
      )}
    </div>
  );
}
