import { PageHeader } from "@nocoo/basalt/components/page-header";
import { EdgeModeNotice } from "@/components/edge-mode-notice";
import { FetchError } from "@/components/fetch-error";
import { safeFetch } from "@/lib/proxy";
import { getProxyRuntimeMode } from "@/lib/runtime-mode";
import type { SettingsData } from "@/lib/types";
import { GeneralSettingsContent } from "./general-content";

export const metadata = { title: "General" };

export default async function SettingsPage() {
  const mode = await getProxyRuntimeMode();
  const isEdgeOnly = mode.runtime_mode === "edge";
  const result = await safeFetch<SettingsData>("/api/settings");
  return (
    <div className="space-y-4">
      <PageHeader
        title="General"
        description={
          isEdgeOnly
            ? "Request history retention and access controls."
            : "Version overrides, request optimizations and access controls."
        }
      />
      {isEdgeOnly ? <EdgeModeNotice feature="Copilot version overrides and optimizations" /> : null}
      {result.ok ? (
        <GeneralSettingsContent data={result.data} isEdgeOnly={isEdgeOnly} />
      ) : (
        <FetchError title="Failed to load settings" message={result.error} />
      )}
    </div>
  );
}
