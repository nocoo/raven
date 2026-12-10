"use client";

import { Button, LayerCard, Tabs, TabsContent, TabsList, TabsTrigger } from "@nocoo/basalt";
import { Globe, LockKeyhole, RefreshCw, Trash2 } from "@nocoo/basalt/icons";
import { useState } from "react";
import { OperationFeedback } from "@/components/routing/operation-feedback";
import { QuotaEditor, QuotaStatusView } from "@/components/routing/quota-editor";
import {
  ConfigurationHeader,
  type EditorClock,
  RoutingWorkbenchShell,
  useEditorClock,
} from "@/components/routing/routing-ui";
import { UpstreamCatalog } from "@/components/routing/upstream-catalog";
import { UpstreamConnection } from "@/components/routing/upstream-connection";
import { SectionIcon } from "@/components/section-icon";
import { useUpstreams } from "@/hooks/use-upstreams";
import { FORMATS } from "@/lib/routing-model";
import type { ProviderPublic } from "@/lib/routing-types";

export function UpstreamsContent({ upstreams }: { upstreams: ProviderPublic[] }) {
  const clock = useEditorClock();
  if (!clock) return <LayerCard.Loading label="Preparing upstream workbench" />;
  return <UpstreamsWorkbench upstreams={upstreams} clock={clock} />;
}

function UpstreamsWorkbench({
  upstreams,
  clock,
}: {
  upstreams: ProviderPublic[];
  clock: EditorClock;
}) {
  const state = useUpstreams(upstreams, clock.offset, clock.now);
  const [tab, setTab] = useState("connection");

  return (
    <RoutingWorkbenchShell
      title="Upstreams"
      description="Provider connections, models and quotas."
      newLabel="New upstream"
      directoryHeading="UPSTREAMS"
      navLabel="Upstreams"
      untitledLabel="Untitled upstream"
      legend="Upstream editor"
      sectionLabel="Upstream configuration"
      discardEntity="upstream"
      items={state.upstreams}
      active={state.active}
      draftName={state.draft.name}
      dirty={state.dirty}
      busy={state.busy !== null}
      onSelect={(upstream) => {
        state.load(upstream);
        setTab("connection");
      }}
      renderItem={(upstream, isActive) => (
        <>
          <SectionIcon
            icon={upstream.kind === "copilot" ? LockKeyhole : Globe}
            tone={upstream.kind === "copilot" ? "teal" : "blue"}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">
              {isActive ? state.draft.name.trim() || upstream.name : upstream.name}
            </span>
            <span className="mt-0.5 block text-xs font-normal text-basalt-muted-foreground">
              {upstream.kind === "copilot"
                ? "Built-in · protected"
                : `${FORMATS.find((f) => f.value === upstream.format)?.short}${upstream.is_enabled ? "" : " · disabled"}`}
            </span>
          </span>
        </>
      )}
    >
      {(confirm) => (
        <Tabs value={tab} onValueChange={setTab} className="min-w-0 space-y-3">
          <LayerCard className="space-y-3 [&>header]:pb-0">
            <ConfigurationHeader
              name={state.draft.name}
              label="Upstream name"
              placeholder="Name this upstream"
              onNameChange={
                state.active?.kind === "copilot"
                  ? undefined
                  : (name) => state.change({ ...state.draft, name })
              }
              isNew={!state.active}
              dirty={state.dirty}
              busy={state.busy !== null}
              saving={state.busy === "save"}
              onSave={() => void state.save()}
              onDiscard={state.discard}
            >
              {state.active?.kind === "custom" && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Delete"
                  title="Delete upstream"
                  onClick={async () => {
                    if (
                      await confirm({
                        title: "Delete upstream?",
                        description: `Delete ${state.active?.name}? Referenced upstreams must first be removed from all routing-rule chains.`,
                        confirmLabel: "Delete upstream",
                        variant: "destructive",
                      })
                    )
                      await state.remove();
                  }}
                  disabled={state.busy !== null}
                  className="size-8 text-basalt-muted-foreground hover:text-basalt-destructive"
                >
                  <Trash2 className="size-3.5" />
                </Button>
              )}
            </ConfigurationHeader>
            <OperationFeedback
              feedback={
                state.feedback?.action === "save" || state.feedback?.action === "delete"
                  ? state.feedback
                  : null
              }
              inlineSuccess
            />
            <TabsList>
              <TabsTrigger value="connection">Connection</TabsTrigger>
              <TabsTrigger value="models">Models</TabsTrigger>
              <TabsTrigger value="quota">Quota</TabsTrigger>
            </TabsList>
          </LayerCard>
          <TabsContent value="connection">
            <UpstreamConnection
              upstream={state.active}
              value={state.draft}
              onChange={state.change}
            />
          </TabsContent>
          <TabsContent value="models">
            <UpstreamCatalog
              upstream={state.active}
              manual={state.draft.manual}
              onManualChange={(manual) => state.change({ ...state.draft, manual })}
              busy={state.busy}
              dirty={state.dirty}
              refresh={() => void state.refresh()}
              test={() => void state.test()}
              testModel={state.testModel}
              onTestModelChange={state.setTestModel}
              refreshFeedback={state.feedback?.action === "refresh" ? state.feedback : null}
              testFeedback={state.feedback?.action === "test" ? state.feedback : null}
            />
          </TabsContent>
          <TabsContent value="quota" className="space-y-3">
            <QuotaEditor
              value={state.draft.quota}
              onChange={(quota) => state.change({ ...state.draft, quota })}
              clock={clock}
            />
            {state.active && (state.active.quota || !state.active.quota_status.healthy) && (
              <LayerCard role="region" aria-label="Saved quota status">
                <LayerCard.Header className="flex-wrap items-center gap-3">
                  <h3 className="text-sm font-semibold text-basalt-foreground">Current usage</h3>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={state.dirty || state.busy !== null}
                    onClick={() => void state.reload()}
                    loading={state.busy === "status"}
                  >
                    <RefreshCw className="size-3.5" /> Reload status
                  </Button>
                </LayerCard.Header>
                <LayerCard.Body className="space-y-3">
                  <OperationFeedback
                    feedback={state.feedback?.action === "status" ? state.feedback : null}
                    inlineSuccess
                  />
                  <QuotaStatusView upstream={state.active} />
                </LayerCard.Body>
              </LayerCard>
            )}
          </TabsContent>
        </Tabs>
      )}
    </RoutingWorkbenchShell>
  );
}
