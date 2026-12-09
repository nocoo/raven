import { PageHeader } from "@nocoo/basalt/components/page-header";
import { FetchError } from "@/components/fetch-error";
import { safeFetch } from "@/lib/proxy";
import type { SettingsData } from "@/lib/types";
import { GeneralSettingsContent } from "./general-content";

export const metadata = { title: "General" };

export default async function SettingsPage() {
  const result = await safeFetch<SettingsData>("/api/settings");
  return (
    <div className="space-y-4">
      <PageHeader
        title="General"
        description="Version overrides, request optimizations and access controls."
      />
      {result.ok ? (
        <GeneralSettingsContent data={result.data} />
      ) : (
        <FetchError title="Failed to load settings" message={result.error} />
      )}
    </div>
  );
}
