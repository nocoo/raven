import { safeFetch } from "./proxy";

export type RuntimeMode = "proxy" | "hybrid" | "edge";

export interface ProxyRuntimeInfo {
  runtime_mode: RuntimeMode;
  edge_enabled: boolean;
}

export async function getProxyRuntimeMode(): Promise<ProxyRuntimeInfo> {
  const res = await safeFetch<{ runtime_mode?: RuntimeMode; edge_enabled?: boolean }>("/api/live");
  if (!res.ok) return { runtime_mode: "proxy", edge_enabled: false };
  return {
    runtime_mode: res.data.runtime_mode ?? "proxy",
    edge_enabled: res.data.edge_enabled ?? false,
  };
}
