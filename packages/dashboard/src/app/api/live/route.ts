import { APP_VERSION } from "@/lib/version";
import { safeFetch } from "@/lib/proxy";

export const dynamic = "force-dynamic";

interface ProxyLive {
  status: string;
  runtime_mode?: "proxy" | "hybrid" | "edge";
  edge_enabled?: boolean;
  database?: { connected: boolean; error?: string };
}

export async function GET() {
  const timestamp = new Date().toISOString();
  const uptime = Math.floor(process.uptime());

  let database: { connected: boolean; error?: string };
  let runtimeMode: "proxy" | "hybrid" | "edge" = "proxy";
  let edgeEnabled = false;
  try {
    const result = await safeFetch<ProxyLive>("/api/live");
    if (result.ok) {
      database = result.data.database ?? { connected: true };
      runtimeMode = result.data.runtime_mode ?? "proxy";
      edgeEnabled = result.data.edge_enabled ?? false;
    } else {
      database = {
        connected: false,
        error: result.error.replace(/\bok\b/gi, "***"),
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    database = { connected: false, error: msg.replace(/\bok\b/gi, "***") };
  }

  const healthy = database.connected;
  return Response.json(
    {
      status: healthy ? "ok" : "error",
      version: APP_VERSION,
      component: "dashboard",
      runtime_mode: runtimeMode,
      edge_enabled: edgeEnabled,
      timestamp,
      uptime,
      database,
    },
    {
      status: healthy ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
