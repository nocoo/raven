import { PageHeader } from "@nocoo/basalt/components/page-header";
import { FetchError } from "@/components/fetch-error";
import type { EdgeAggregatedModel, EdgeGroup, EdgeSession, EdgeStatusSnapshot } from "@/lib/types";
import { safeFetch } from "@/lib/proxy";
import { EdgeContent } from "./edge-content";

export const metadata = { title: "Edge Router" };
export const dynamic = "force-dynamic";

export default async function EdgePage() {
  const [statusRes, modelsRes, groupsRes, sessionsRes] = await Promise.all([
    safeFetch<EdgeStatusSnapshot>("/api/edge/status"),
    safeFetch<{ models: EdgeAggregatedModel[] }>("/api/edge/models"),
    safeFetch<{ groups: EdgeGroup[] }>("/api/edge/groups"),
    safeFetch<{ sessions: EdgeSession[] }>("/api/edge/sessions"),
  ]);

  if (!statusRes.ok) {
    return (
      <div className="space-y-4">
        <PageHeader
          title="Edge Router"
          description="Local-first multi-origin scheduling, model groups, and compressed transport."
        />
        <FetchError title="Failed to load Edge status" message={statusRes.error} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Edge Router"
        description="Local-first multi-origin scheduling, model groups, and compressed transport."
      />
      <EdgeContent
        initial={{
          status: statusRes.data,
          models: modelsRes.ok ? modelsRes.data.models : [],
          groups: groupsRes.ok ? groupsRes.data.groups : [],
          sessions: sessionsRes.ok ? sessionsRes.data.sessions : [],
        }}
      />
    </div>
  );
}
