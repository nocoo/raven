import type { Context } from "hono";
import { deriveClientIdentity } from "../util/client-identity";
import { generateRequestId } from "../util/id";

export type RequestFormat =
  "openai" | "anthropic" | "responses" | "systemone" | "decisions" | "images" | "gemini";

export interface RequestOutcome {
  level: "info" | "error";
  msg: string;
  data: Record<string, unknown>;
}

export interface RequestContext {
  clientIP?: string | null;
  peerIP?: string | null;
  ipSource?: string | null;
  signal?: AbortSignal;
  requestedModel?: string;
  upstreamProtocol?: Exclude<RequestFormat, "gemini">;
  emitLogs?: boolean;
  onComplete?: (outcome: RequestOutcome) => void;
  requestId: string;
  startTime: number;
  format: RequestFormat;
  path: string;
  stream: boolean;
  accountName: string;
  keyId: string;
  userAgent: string | null;
  anthropicBeta: string | null;
  sessionId: string;
  clientName: string;
  clientVersion: string | null;
  inboundCodec?: string | null;
  inboundPlainBytes?: number | null;
  inboundWireBytes?: number | null;
}

export interface IdentitySignals {
  anthropicUserId?: string | null;
  openaiUser?: string | null;
}

export function buildContext(
  c: Context,
  format: RequestFormat,
  signals: IdentitySignals = {},
  stream = false,
): RequestContext {
  const accountName = c.get("keyName") ?? "default";
  const keyId = c.get("keyId") ?? "default";
  const userAgent = c.req.header("user-agent") ?? null;
  const anthropicBeta = c.req.header("anthropic-beta") ?? null;
  const { sessionId, clientName, clientVersion } = deriveClientIdentity(
    signals.anthropicUserId ?? null,
    userAgent,
    accountName,
    signals.openaiUser ?? null,
  );
  return {
    clientIP: c.get("clientIP") ?? null,
    peerIP: c.get("peerIP") ?? null,
    ipSource: c.get("ipSource") ?? null,
    requestId: generateRequestId(),
    startTime: performance.now(),
    format,
    path: c.req.path,
    stream,
    accountName,
    keyId,
    userAgent,
    anthropicBeta,
    sessionId,
    clientName,
    clientVersion,
    inboundCodec: c.get("inboundCodec") ?? null,
    inboundPlainBytes: c.get("inboundPlainBytes") ?? null,
    inboundWireBytes: c.get("inboundWireBytes") ?? null,
  };
}
