"use client";

import { LayerCard, Skeleton } from "@nocoo/basalt";
import { PageHeader } from "@nocoo/basalt/components/page-header";
import type { ReactNode } from "react";

export { Skeleton };

const repeat = (n: number) => Array.from({ length: n }, (_, i) => i);

function LoadingPage({
  title,
  filters = false,
  children,
}: {
  title: string;
  filters?: boolean;
  children: ReactNode;
}) {
  return (
    <section role="status" aria-label={`Loading ${title}`} aria-busy="true" className="space-y-4">
      <div aria-hidden="true" className="space-y-4">
        <PageHeader
          title={title}
          description={<Skeleton className="h-4 w-full max-w-lg" />}
          filters={
            filters ? (
              <div className="flex flex-wrap gap-2">
                {repeat(6).map((i) => (
                  <Skeleton key={i} className="h-8 w-32" />
                ))}
              </div>
            ) : undefined
          }
        />
        {children}
      </div>
    </section>
  );
}

function SummarySkeleton() {
  return (
    <div className="grid grid-cols-1 gap-3 @min-[22rem]/page:grid-cols-2 @min-[60rem]/page:grid-cols-4">
      {repeat(4).map((i) => (
        <LayerCard key={i} padding="sm" className="min-w-0 space-y-3">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-7 w-28" />
          <Skeleton className="h-3 w-36" />
        </LayerCard>
      ))}
    </div>
  );
}

function PanelSkeleton({ children }: { children: ReactNode }) {
  return (
    <LayerCard padding="none" className="@container/panel min-w-0">
      <LayerCard.Header>
        <div className="w-full space-y-2">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-3 w-3/4" />
        </div>
      </LayerCard.Header>
      <LayerCard.Well className="space-y-4">{children}</LayerCard.Well>
    </LayerCard>
  );
}

const RowsSkeleton = ({ count = 4 }: { count?: number }) => (
  <div className="space-y-3">
    {repeat(count).map((i) => (
      <div key={i} className="space-y-2 py-1">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-1 w-full" />
      </div>
    ))}
  </div>
);

const ChartSkeleton = () => (
  <PanelSkeleton>
    <Skeleton className="h-56 w-full" />
  </PanelSkeleton>
);

const TableSkeleton = () => (
  <LayerCard padding="none">
    <div className="divide-y divide-basalt-border/50">
      {repeat(8).map((i) => (
        <div key={i} className="grid grid-cols-4 items-center gap-4 p-4">
          {repeat(4).map((j) => (
            <Skeleton key={j} className="h-4 w-3/4" />
          ))}
        </div>
      ))}
    </div>
  </LayerCard>
);

const FormSkeleton = () => (
  <PanelSkeleton>
    <div className="grid grid-cols-1 gap-4 @min-[26rem]/panel:grid-cols-2">
      {repeat(4).map((i) => (
        <div key={i} className="min-w-0 space-y-2">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-9 w-full" />
        </div>
      ))}
    </div>
    <Skeleton className="h-8 w-24" />
  </PanelSkeleton>
);

export const OverviewLoading = () => (
  <LoadingPage title="Overview" filters>
    <SummarySkeleton />
    <div className="grid grid-cols-1 gap-3 @min-[60rem]/page:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]">
      <ChartSkeleton />
      <PanelSkeleton>
        <RowsSkeleton count={3} />
      </PanelSkeleton>
    </div>
    <div className="grid grid-cols-1 gap-3 @min-[48rem]/page:grid-cols-2">
      <PanelSkeleton>
        <RowsSkeleton />
      </PanelSkeleton>
      <PanelSkeleton>
        <RowsSkeleton />
      </PanelSkeleton>
    </div>
  </LoadingPage>
);

export const UsageStatsSkeleton = ({ selected = false }: { selected?: boolean }) => (
  <div role="status" aria-label="Loading usage statistics" aria-busy="true">
    <div className="space-y-4" aria-hidden="true">
      <SummarySkeleton />
      <div className="grid grid-cols-1 gap-3 @min-[60rem]/page:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
        <PanelSkeleton>
          <Skeleton className="mx-auto size-44 rounded-full" />
        </PanelSkeleton>
        <PanelSkeleton>
          <RowsSkeleton />
        </PanelSkeleton>
      </div>
      <ChartSkeleton />
      {selected && <ChartSkeleton />}
    </div>
  </div>
);

const UsageLoading = ({ title }: { title: string }) => (
  <LoadingPage title={title} filters>
    <UsageStatsSkeleton />
  </LoadingPage>
);

const RoutingLoading = ({ title }: { title: string }) => (
  <LoadingPage title={title}>
    <div className="space-y-4">
      <LayerCard>
        <RowsSkeleton count={2} />
      </LayerCard>
      <FormSkeleton />
    </div>
  </LoadingPage>
);

export const ModelsLoading = () => <UsageLoading title="Models" />;
export const KeysLoading = () => <UsageLoading title="API Keys" />;
export const UpstreamsLoading = () => <RoutingLoading title="Upstreams" />;
export const RoutingRulesLoading = () => <RoutingLoading title="Routing Rules" />;
export const RequestsLoading = () => (
  <LoadingPage title="Requests" filters>
    <TableSkeleton />
  </LoadingPage>
);
export const CopilotModelsLoading = () => (
  <LoadingPage title="Models">
    <SummarySkeleton />
    <TableSkeleton />
  </LoadingPage>
);
export const CopilotAccountLoading = () => (
  <LoadingPage title="Account">
    <SummarySkeleton />
    <div className="settings-grid">
      <PanelSkeleton>
        <RowsSkeleton />
      </PanelSkeleton>
      <PanelSkeleton>
        <Skeleton className="h-8 w-full" />
      </PanelSkeleton>
    </div>
  </LoadingPage>
);
export const SettingsLoading = () => (
  <LoadingPage title="General">
    <div className="settings-grid">
      <FormSkeleton />
      <FormSkeleton />
    </div>
  </LoadingPage>
);
export const ProxyLoading = () => (
  <LoadingPage title="Proxy">
    <div className="settings-grid">
      <FormSkeleton />
      <PanelSkeleton>
        <Skeleton className="h-8 w-full" />
      </PanelSkeleton>
    </div>
  </LoadingPage>
);
export const ServerToolsLoading = () => (
  <LoadingPage title="Server Tools">
    <div className="settings-grid">
      <FormSkeleton />
      <PanelSkeleton>
        <RowsSkeleton count={2} />
      </PanelSkeleton>
    </div>
  </LoadingPage>
);
export const ConnectLoading = () => (
  <LoadingPage title="Connect">
    <Skeleton className="h-9 w-64" />
    <TableSkeleton />
  </LoadingPage>
);
export const LoginLoading = () => (
  <div className="flex min-h-dvh items-center justify-center p-4">
    <div className="w-full max-w-sm">
      <LoadingPage title="Sign in">
        <Skeleton className="h-12 w-full" />
      </LoadingPage>
    </div>
  </div>
);
