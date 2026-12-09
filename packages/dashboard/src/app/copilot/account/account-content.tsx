"use client";

import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  LayerCard,
} from "@nocoo/basalt";
import { PageHeader } from "@nocoo/basalt/components/page-header";
import { SectionRule } from "@nocoo/basalt/components/section-rule";
import {
  Braces,
  Building2,
  Calendar,
  CheckCircle2,
  CreditCard,
  Infinity as InfinityIcon,
  RefreshCw,
  Sparkles,
  User,
  XCircle,
} from "@nocoo/basalt/icons";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import { LocalTime } from "@/components/local-time";
import { SectionIcon } from "@/components/section-icon";
import type { CopilotQuotaSnapshot, CopilotUser } from "@/lib/types";

const KNOWN_KEYS = new Set([
  "login",
  "copilot_plan",
  "access_type_sku",
  "chat_enabled",
  "copilotignore_enabled",
  "is_mcp_enabled",
  "restricted_telemetry",
  "can_signup_for_limited",
  "assigned_date",
  "organization_login_list",
  "organization_list",
  "endpoints",
  "quota_snapshots",
  "quota_reset_date",
  "quota_reset_date_utc",
  "analytics_tracking_id",
]);

const CAPABILITIES: ReadonlyArray<[keyof CopilotUser, string]> = [
  ["chat_enabled", "Chat"],
  ["copilotignore_enabled", "Copilot Ignore"],
  ["is_mcp_enabled", "MCP"],
  ["restricted_telemetry", "Restricted Telemetry"],
  ["can_signup_for_limited", "Can Signup for Limited"],
];

const RING_CIRCUMFERENCE = 2 * Math.PI * 37;

const BoolBadge = ({ value }: { value: boolean }) =>
  value ? (
    <Badge tone="success" className="gap-1">
      <CheckCircle2 className="h-3 w-3" /> Enabled
    </Badge>
  ) : (
    <Badge tone="neutral" className="gap-1">
      <XCircle className="h-3 w-3" /> Disabled
    </Badge>
  );

function QuotaCard({ id, snapshot }: { id: string; snapshot: CopilotQuotaSnapshot }) {
  const clamped = Math.min(Math.max(snapshot.percent_remaining, 0), 100);
  const label = id.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return (
    <LayerCard className="flex items-center gap-4">
      <div className="relative flex size-20 items-center justify-center">
        <svg
          width={80}
          height={80}
          className="-rotate-90"
          role="img"
          aria-label={snapshot.unlimited ? "Unlimited quota" : `Quota usage ${clamped.toFixed(0)}%`}
        >
          <title>
            {snapshot.unlimited ? "Unlimited quota" : `Quota usage ${clamped.toFixed(0)}%`}
          </title>
          <circle
            cx={40}
            cy={40}
            r={37}
            fill="none"
            stroke="currentColor"
            strokeWidth={6}
            className="text-basalt-muted/40"
          />
          <circle
            cx={40}
            cy={40}
            r={37}
            fill="none"
            stroke="currentColor"
            strokeWidth={6}
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={snapshot.unlimited ? 0 : RING_CIRCUMFERENCE * (1 - clamped / 100)}
            className={
              snapshot.unlimited || clamped > 20 ? "text-basalt-primary" : "text-basalt-destructive"
            }
          />
        </svg>
        <span className="absolute inset-0 flex items-center justify-center">
          {snapshot.unlimited ? (
            <InfinityIcon className="h-5 w-5 text-basalt-primary" strokeWidth={2} />
          ) : (
            <span className="text-sm font-semibold tabular-nums">{Math.round(clamped)}%</span>
          )}
        </span>
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-basalt-muted-foreground">
          {snapshot.unlimited
            ? "Unlimited usage"
            : `${snapshot.remaining.toLocaleString()} / ${snapshot.entitlement.toLocaleString()} remaining`}
        </p>
        {snapshot.overage_count > 0 && (
          <p className="text-xs text-basalt-destructive">
            {snapshot.overage_count} overage{snapshot.overage_count !== 1 ? "s" : ""}
          </p>
        )}
      </div>
    </LayerCard>
  );
}

function renderValue(value: unknown): ReactNode {
  if (value == null) return <span className="text-basalt-muted-foreground">—</span>;
  if (typeof value === "boolean") return <BoolBadge value={value} />;
  if (typeof value === "string" || typeof value === "number")
    return <span className="font-mono text-xs break-all">{String(value)}</span>;
  if (Array.isArray(value) && value.every((v) => typeof v === "string" || typeof v === "number"))
    return (
      <span className="font-mono text-xs break-all">{value.length ? value.join(", ") : "[]"}</span>
    );
  return (
    <pre className="font-mono text-xs whitespace-pre-wrap break-all max-h-40 overflow-y-auto">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

export function AccountContent({ data }: { data: CopilotUser }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const loading = isPending || isRefreshing;

  async function handleRefresh() {
    setIsRefreshing(true);
    setRefreshError(null);
    try {
      await fetch("/api/copilot/user?refresh=true");
      startTransition(() => router.refresh());
    } catch (err) {
      setRefreshError(err instanceof Error ? err.message : "Refresh failed");
    } finally {
      setIsRefreshing(false);
    }
  }

  const orgs = data.organization_list ?? [];
  const quotas = data.quota_snapshots ? Object.entries(data.quota_snapshots) : [];
  const caps = CAPABILITIES.filter(([k]) => data[k] != null);
  const extraEntries = Object.entries(data).filter(([k]) => !KNOWN_KEYS.has(k));

  return (
    <>
      <PageHeader
        title="Account"
        description="GitHub Copilot subscription and quota."
        actions={
          <Button variant="outline" size="sm" onClick={handleRefresh} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
        }
      />
      {refreshError && <p className="text-xs text-basalt-destructive">{refreshError}</p>}

      <div className="grid grid-cols-1 @min-[32rem]/page:grid-cols-2 @min-[48rem]/page:grid-cols-3 gap-3">
        {[
          data.login != null && {
            icon: User,
            tone: "purple" as const,
            label: "GitHub Login",
            body: <p className="text-sm font-medium">{data.login}</p>,
          },
          data.copilot_plan != null && {
            icon: CreditCard,
            tone: "blue" as const,
            label: "Plan",
            body: (
              <>
                <Badge tone="info">{data.copilot_plan}</Badge>
                {data.access_type_sku && (
                  <p className="text-xs text-basalt-muted-foreground mt-0.5 font-mono">
                    {data.access_type_sku}
                  </p>
                )}
              </>
            ),
          },
          orgs.length > 0 && {
            icon: Building2,
            tone: "teal" as const,
            label: "Organization",
            body: orgs.map((o) => (
              <p key={o.login} className="text-sm font-medium">
                {o.name ?? o.login}
                {o.name && (
                  <span className="text-xs text-basalt-muted-foreground ml-1">({o.login})</span>
                )}
              </p>
            )),
          },
          data.assigned_date != null && {
            icon: Calendar,
            tone: "orange" as const,
            label: "Assigned Date",
            body: (
              <p className="text-sm font-medium">
                <LocalTime timestamp={new Date(data.assigned_date).getTime()} precision="day" />
              </p>
            ),
          },
        ]
          .filter((item): item is Exclude<typeof item, false> => Boolean(item))
          .map((item) => (
            <LayerCard key={item.label} padding="sm" className="flex items-center gap-3">
              <SectionIcon icon={item.icon} tone={item.tone} />
              <div className="min-w-0 flex-1">
                <p className="text-xs text-basalt-muted-foreground">{item.label}</p>
                <div className="mt-0.5">{item.body}</div>
              </div>
            </LayerCard>
          ))}
      </div>

      {quotas.length > 0 && (
        <SectionRule
          title="Quota"
          hint={data.quota_reset_date ? `Resets ${data.quota_reset_date}` : undefined}
        >
          <div className="grid grid-cols-1 @min-[32rem]/page:grid-cols-2 @min-[48rem]/page:grid-cols-3 gap-3">
            {quotas.map(([id, snapshot]) => (
              <QuotaCard key={id} id={id} snapshot={snapshot} />
            ))}
          </div>
        </SectionRule>
      )}

      <div className="settings-grid">
        {caps.length > 0 && (
          <LayerCard padding="none" className="overflow-hidden">
            <LayerCard.Header>
              <h2 className="flex items-center gap-2.5 text-sm font-semibold text-basalt-foreground">
                <SectionIcon icon={Sparkles} tone="teal" /> Capabilities
              </h2>
            </LayerCard.Header>
            <div className="max-w-3xl divide-y divide-basalt-border/50">
              {caps.map(([k, label]) => (
                <div
                  key={String(k)}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <span className="text-sm">{label}</span>
                  <BoolBadge value={Boolean(data[k])} />
                </div>
              ))}
            </div>
          </LayerCard>
        )}

        {(data.analytics_tracking_id != null ||
          (data.endpoints && Object.keys(data.endpoints).length > 0) ||
          extraEntries.length > 0) && (
          <Collapsible asChild>
            <LayerCard padding="none">
              <h2>
                <LayerCard.Header asChild>
                  <CollapsibleTrigger className="border-solid text-sm font-semibold data-[state=open]:rounded-b-none">
                    <span className="flex items-center gap-2.5">
                      <SectionIcon icon={Braces} tone="blue" /> Endpoints and properties
                    </span>
                  </CollapsibleTrigger>
                </LayerCard.Header>
              </h2>
              <CollapsibleContent unstyled>
                <LayerCard.Body className="space-y-4">
                  {data.analytics_tracking_id != null && (
                    <div className="space-y-1">
                      <p className="text-xs text-basalt-muted-foreground">Tracking ID</p>
                      <p className="break-all font-mono text-xs">{data.analytics_tracking_id}</p>
                    </div>
                  )}
                  {data.endpoints && Object.keys(data.endpoints).length > 0 && (
                    <section aria-label="Endpoints" className="divide-y divide-basalt-border/50">
                      {Object.entries(data.endpoints).map(([name, url]) => (
                        <div key={name} className="space-y-1 py-2 text-sm">
                          <span className="block font-mono text-xs text-basalt-muted-foreground">
                            {name}
                          </span>
                          <span className="block break-all font-mono text-xs">{url}</span>
                        </div>
                      ))}
                    </section>
                  )}
                  {extraEntries.length > 0 && (
                    <section
                      aria-label="Other properties"
                      className="divide-y divide-basalt-border/50"
                    >
                      {extraEntries.map(([k, v]) => (
                        <div key={k} className="space-y-1 py-2 text-sm">
                          <span className="block break-all font-mono text-xs text-basalt-muted-foreground">
                            {k}
                          </span>
                          <div>{renderValue(v)}</div>
                        </div>
                      ))}
                    </section>
                  )}
                </LayerCard.Body>
              </CollapsibleContent>
            </LayerCard>
          </Collapsible>
        )}
      </div>
    </>
  );
}
