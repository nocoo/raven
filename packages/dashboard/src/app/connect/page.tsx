import { FetchError } from "@/components/fetch-error";
import { safeFetch } from "@/lib/proxy";
import type { ApiKeyPublic, ConnectionInfo } from "@/lib/types";
import { ConnectContent } from "./connect-content";
import { PageHeader } from "@nocoo/basalt/components/page-header";

export const metadata = { title: "Connect" };

export default async function ConnectPage() {
  const [keysResult, connResult] = await Promise.all([
    safeFetch<ApiKeyPublic[]>("/api/keys"),
    safeFetch<ConnectionInfo>("/api/connection-info"),
  ]);

  if (!keysResult.ok || !connResult.ok) {
    const errorMsg = !keysResult.ok
      ? keysResult.error
      : !connResult.ok
        ? connResult.error
        : "Unknown error";
    return (
      <div className="space-y-4">
        <PageHeader
          title="Connect"
          description="API keys and the proxy endpoints to wire into your client."
        />
        <FetchError title="Failed to load connection info" message={errorMsg} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Connect"
        description="API keys and the proxy endpoints to wire into your client."
      />
      <ConnectContent keys={keysResult.data} connectionInfo={connResult.data} />
    </div>
  );
}
