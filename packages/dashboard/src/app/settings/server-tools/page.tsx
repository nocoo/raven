import { PageHeader } from "@nocoo/basalt/components/page-header";
import { FetchError } from "@/components/fetch-error";
import { safeFetch } from "@/lib/proxy";
import type { SettingsData } from "@/lib/types";
import { ServerToolsContent } from "../server-tools-content";

export const metadata = { title: "Server Tools" };

export default async function ServerToolsPage() {
  const result = await safeFetch<SettingsData>("/api/settings");
  return (
    <div className="space-y-4">
      <PageHeader
        title="Server Tools"
        description="Built-in MCP/server tools and request debug toggles."
      />
      {result.ok ? (
        <ServerToolsContent data={result.data.server_tools} debug={result.data.debug} />
      ) : (
        <FetchError title="Failed to load settings" message={result.error} />
      )}
    </div>
  );
}
