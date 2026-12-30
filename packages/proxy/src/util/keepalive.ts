import type { Server } from "bun";

export const DEFAULT_SSE_KEEPALIVE_MS = 15_000;
const MIN_ENV_SSE_KEEPALIVE_MS = 1_000;

export interface IdleTimeoutEnv {
  disableIdleTimeout?: () => void;
}

export function resolveSseKeepaliveMs(raw?: string): number {
  const trimmed = raw?.trim();
  if (trimmed !== undefined && /^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    if (parsed === 0) return 0;
    return Math.max(MIN_ENV_SSE_KEEPALIVE_MS, parsed);
  }
  return DEFAULT_SSE_KEEPALIVE_MS;
}

export function disableRequestIdleTimeout(env: unknown): void {
  if (
    env &&
    typeof env === "object" &&
    typeof (env as IdleTimeoutEnv).disableIdleTimeout === "function"
  ) {
    (env as IdleTimeoutEnv).disableIdleTimeout?.();
  }
}

export async function preserveSseConnection(
  request: Request,
  server: Pick<Server<unknown>, "timeout">,
  handler: (disableIdleTimeout: () => void) => Response | Promise<Response>,
): Promise<Response> {
  let cleared = false;
  const disableIdleTimeout = () => {
    if (cleared) return;
    cleared = true;
    server.timeout(request, 0);
  };
  const response = await handler(disableIdleTimeout);
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!cleared && response.body && mediaType === "text/event-stream") {
    disableIdleTimeout();
  }
  return response;
}
