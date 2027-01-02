import { timingSafeEqual as cryptoTimingSafeEqual } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { readIPPolicy } from "./db/ip-policy";
import { validateApiKey } from "./db/keys";
import { allowsIP, isLoopback, normalizeIP, parseRules, resolveClientIP } from "./lib/ip-access";
import { state } from "./lib/state.ts";
import { generateRequestId } from "./util/id";
import { logEmitter } from "./util/logger";

declare module "hono" {
  interface ContextVariableMap {
    clientIP: string | null;
    peerIP: string | null;
    ipSource: string;
    keyName: string;
    keyId: string;
    db: Database;
    ravenHop?: number;
    originalContentEncoding?: string | null;
    inboundCodec?: string | null;
    inboundWireBytes?: number;
    inboundPlainBytes?: number;
    internalTransportBypass?: boolean;
  }
}

export function timingSafeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && cryptoTimingSafeEqual(bufA, bufB);
}

function extractToken(c: Context, googleApiKey = false): string | null {
  const auth = c.req.header("Authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7);
  return (
    c.req.header("x-api-key") ?? (googleApiKey ? (c.req.header("x-goog-api-key") ?? null) : null)
  );
}

const unauthorized = (c: Context, message: string) => {
  c.header("X-Raven-Pre-Dispatch", "1");
  return c.json({ error: { type: "authentication_error", message } }, 401);
};

export interface ApiKeyAuthOpts {
  db: Database;
  envApiKey: string | null;
  googleApiKey?: boolean;
}

export function apiKeyAuth(opts: ApiKeyAuthOpts) {
  const { db, envApiKey } = opts;
  return createMiddleware(async (c, next) => {
    const token = extractToken(c, opts.googleApiKey === true);
    if (!token) return unauthorized(c, "Missing or invalid authentication credentials");

    let keyName: string;
    let keyId: string;
    if (token.startsWith("rk-")) {
      const rec = validateApiKey(db, token);
      if (!rec) return unauthorized(c, "Invalid API key");
      ({ name: keyName, id: keyId } = rec);
    } else if (envApiKey && timingSafeEqual(token, envApiKey)) {
      keyName = keyId = "env:default";
    } else {
      return unauthorized(c, "Invalid API key");
    }

    const peer = normalizeIP(c.env?.remoteAddress ?? null);
    const client = resolveClientIP(c.req.raw.headers, peer, state.trustedProxyRanges);
    c.set("clientIP", client.ip);
    c.set("peerIP", peer);
    c.set("ipSource", client.source);

    const policy =
      keyId === "env:default" ? { enabled: false, ranges: [] } : readIPPolicy(db, keyId);
    const scope = !allowsIP(state.ipWhitelistEnabled, state.ipWhitelistRanges, client.ip)
      ? "global"
      : !allowsIP(policy.enabled, parseRules(policy.ranges), client.ip)
        ? "key"
        : null;
    if (scope) {
      logEmitter.emitLog({
        ts: Date.now(),
        level: "warn",
        type: "request_end",
        requestId: generateRequestId(),
        msg: "IP access denied",
        data: {
          path: c.req.path,
          accountName: keyName,
          apiKeyId: keyId,
          clientIP: client.ip,
          peerIP: peer,
          ipSource: client.source,
          status: "denied",
          statusCode: 403,
          error: `IP denied by ${scope} whitelist`,
          latencyMs: 0,
        },
      });
      c.header("X-Raven-Pre-Dispatch", "1");
      return c.json(
        { error: { type: "ip_access_denied", message: "Source IP is not allowed" } },
        403,
      );
    }

    c.set("keyName", keyName);
    c.set("keyId", keyId);
    c.set("db", db);
    await next();
  });
}

export function checkManagementAccess(
  peer: string | null,
  token: string | null,
  internalKey: string | null,
): Response | null {
  if (!isLoopback(peer))
    return Response.json(
      { error: { type: "access_denied", message: "Management requires a local connection" } },
      { status: 403 },
    );
  if (!internalKey || !token || !timingSafeEqual(token, internalKey))
    return Response.json(
      { error: { type: "authentication_error", message: "Internal credential required" } },
      { status: 401 },
    );
  return null;
}

export function dashboardAuth(opts: { internalKey: string | null }) {
  return createMiddleware(async (c, next) => {
    const denied = checkManagementAccess(
      c.env?.remoteAddress ?? null,
      extractToken(c),
      opts.internalKey,
    );
    if (denied) return denied;
    c.set("keyName", "internal");
    c.set("keyId", "internal");
    await next();
  });
}
