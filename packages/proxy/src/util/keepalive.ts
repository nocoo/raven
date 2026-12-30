import type { Server } from "bun";

const LONG_LIVED_LLM_PATH =
  /^\/(?:(?:v1\/)?chat\/completions|v1\/(?:messages|responses|images\/(?:generations|edits))|v1beta\/models\/.+:(?:streamGenerateContent|generateContent))$/;

export function isLongLivedLlmRequest(request: Request): boolean {
  if (request.method !== "POST") return false;
  try {
    return LONG_LIVED_LLM_PATH.test(new URL(request.url).pathname);
  } catch {
    return false;
  }
}

export async function preserveSseConnection(
  request: Request,
  server: Pick<Server<unknown>, "timeout">,
  pending: Response | Promise<Response>,
): Promise<Response> {
  // Disable Bun's 255s idleTimeout before awaiting upstream headers: long-thinking
  // models and image endpoints can pause >255s before the first upstream byte arrives.
  const preCleared = isLongLivedLlmRequest(request);
  if (preCleared) {
    server.timeout(request, 0);
  }
  const response = await pending;
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!preCleared && response.body && mediaType === "text/event-stream") {
    server.timeout(request, 0);
  }
  return response;
}
