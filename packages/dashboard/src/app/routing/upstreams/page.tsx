import { PageHeader } from "@nocoo/basalt/components/page-header";
import { FetchError } from "@/components/fetch-error";
import { safeFetch } from "@/lib/proxy";
import type { ProviderPublic } from "@/lib/routing-types";
import { UpstreamsContent } from "./upstreams-content";

export const metadata = { title: "Upstreams" };
export default async function UpstreamsPage() {
  const upstreams = await safeFetch<ProviderPublic[]>("/api/upstreams");
  if (!upstreams.ok) {
    return (
      <div className="space-y-4">
        <PageHeader title="Upstreams" description="Provider connections, models and quotas." />
        <FetchError title="Failed to load upstreams" message={upstreams.error} />
      </div>
    );
  }
  return <UpstreamsContent upstreams={upstreams.data} />;
}
