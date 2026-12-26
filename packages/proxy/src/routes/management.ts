import type { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { refreshCopilotCatalog } from "../composition/catalog";
import {
  enrichCopilotModelsWithFirstSeen,
  getCopilotCatalog,
  projectCopilotModels,
} from "../db/copilot-catalog";
import {
  readGlobalIPPolicy,
  readIPPolicy,
  writeGlobalIPPolicy,
  writeIPPolicy,
} from "../db/ip-policy";
import { createApiKey, deleteApiKey, listApiKeys, parseKeyName, revokeApiKey } from "../db/keys";
import { ApiError, forwardError, HTTPError } from "../lib/error";
import { isPublicIP, normalizeIP } from "../lib/ip-access";
import { cacheIPWhitelist, state } from "../lib/state";
import { getSentinelStatus } from "../lib/token-sentinel";
import { getCopilotUsage } from "../services/github";

declare const RAVEN_BUILD_VERSION: string | undefined;

const bootedAt = Date.now();
const VERSION = (() => {
  if (typeof RAVEN_BUILD_VERSION === "string") return RAVEN_BUILD_VERSION;
  try {
    const pkg = JSON.parse(
      readFileSync(join(import.meta.dir, "../../../../package.json"), "utf-8"),
    );
    return (pkg.version as string) ?? "unknown";
  } catch {
    return "unknown";
  }
})();

const IP_TTL = 86_400_000;
const ipResponseSchema = z.object({
  ip: z.string(),
  location: z
    .object({
      country: z.string().optional(),
      countryCode: z.string().optional(),
      province: z.string().optional(),
      city: z.string().optional(),
      isp: z.string().optional(),
      asn: z.number().nullable().optional(),
      asOrg: z.string().optional(),
    })
    .nullable(),
});

function requireFound<T>(val: T | null | false | undefined, label: string): T {
  if (!val) throw new ApiError(`${label} not found`, "not_found", 404);
  return val;
}

export interface ManagementRouteOptions {
  db: Database;
  port?: number;
  baseUrl?: string | null;
  ipLookupApiKey?: string | undefined;
}

export function createManagementRoutes(opts: ManagementRouteOptions): Hono {
  const { db, port = 7024, baseUrl = null } = opts;
  const ipLookupApiKey =
    "ipLookupApiKey" in opts ? opts.ipLookupApiKey : process.env.RAVEN_IP_LOOKUP_API_KEY;
  let ipTableReady = false;
  const route = new Hono();
  let cachedUser: unknown = null;

  route.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json(
        {
          error: {
            type: error.type,
            message: error.message,
          },
        },
        error.status,
      );
    }
    if (error instanceof HTTPError) {
      return forwardError(c, error);
    }
    if (error instanceof SyntaxError) {
      return c.json({ error: { type: "validation_error", message: "Invalid JSON body" } }, 400);
    }
    const label = c.req.path.includes("/keys") ? "Key" : "Management";
    return c.json({ error: { type: "internal_error", message: `${label} operation failed` } }, 500);
  });

  // --- Health & observability ---
  route.get("/live", (c) => {
    let database: { connected: boolean; error?: string };
    try {
      db.query("SELECT 1 AS probe").get();
      database = { connected: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      database = { connected: false, error: msg.replace(/\bok\b/gi, "***") };
    }
    const healthy = database.connected;
    return c.json(
      {
        status: healthy ? "ok" : "error",
        version: VERSION,
        component: "proxy",
        timestamp: new Date().toISOString(),
        uptime: Math.round((Date.now() - bootedAt) / 1000),
        database,
      },
      healthy ? 200 : 503,
      { "Cache-Control": "no-store" },
    );
  });

  route.get("/sentinel-status", (c) => c.json(getSentinelStatus()));

  route.get("/connection-info", (c) => {
    const models = projectCopilotModels(db);
    return c.json({
      base_url: baseUrl || `http://localhost:${port}`,
      endpoints: {
        chat_completions: "/v1/chat/completions",
        messages: "/v1/messages",
        responses: "/v1/responses",
        models: "/v1/models",
        embeddings: "/v1/embeddings",
      },
      models: models.map((m) => m.id),
      model_list: models.map((m) => ({ id: m.id, owned_by: m.owned_by })),
    });
  });

  // --- Copilot info ---
  const copilotModelsResponse = () => {
    const data: ReadonlyArray<{ id: string }> = state.models?.data ?? getCopilotCatalog(db).models;
    return {
      object: state.models?.object ?? "list",
      data: enrichCopilotModelsWithFirstSeen(db, data),
    };
  };
  route.get("/copilot/models", (c) => c.json(copilotModelsResponse()));
  route.post("/copilot/models/refresh", async (c) => {
    await refreshCopilotCatalog(db);
    return c.json(copilotModelsResponse());
  });
  route.get("/copilot/user", async (c) => {
    try {
      if (c.req.query("refresh") === "true" || cachedUser === null)
        cachedUser = await getCopilotUsage();
      return c.json(cachedUser);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Unknown error" }, 502);
    }
  });

  // --- Keys & IP policies ---
  route.get("/ip-policy", (c) => c.json(readGlobalIPPolicy(db)));
  route.put("/ip-policy", async (c) => {
    const policy = writeGlobalIPPolicy(db, await c.req.json());
    cacheIPWhitelist(db);
    return c.json(policy);
  });
  route.get("/keys/:id/ip-policy", (c) => c.json(readIPPolicy(db, c.req.param("id"))));
  route.put("/keys/:id/ip-policy", async (c) =>
    c.json(writeIPPolicy(db, c.req.param("id"), await c.req.json())),
  );
  route.get("/keys", (c) => c.json(listApiKeys(db)));
  route.post("/keys", async (c) => {
    const name = parseKeyName(await c.req.json());
    return c.json(createApiKey(db, name), 201);
  });
  route.post("/keys/:id/revoke", (c) => {
    if (!revokeApiKey(db, c.req.param("id")))
      throw new ApiError("Key not found or already revoked", "not_found", 404);
    return c.json({ ok: true });
  });
  route.delete("/keys/:id", (c) => {
    requireFound(deleteApiKey(db, c.req.param("id")), "Key");
    return c.json({ success: true });
  });

  // --- On-demand Echo IP lookup (Dashboard-only) ---
  route.get("/ip-lookup", async (c) => {
    if (!ipTableReady) {
      db.exec(
        "CREATE TABLE IF NOT EXISTS ip_locations (ip TEXT PRIMARY KEY, location TEXT NOT NULL, fetched_at INTEGER NOT NULL)",
      );
      ipTableReady = true;
    }
    const ip = normalizeIP(c.req.query("ip") ?? null);
    if (!ip || !isPublicIP(ip)) {
      return c.json(
        { error: { message: "Only public IPv4 or IPv6 addresses can be located" } },
        400,
      );
    }
    const cached = db
      .query("SELECT location, fetched_at FROM ip_locations WHERE ip = ? AND fetched_at > ?")
      .get(ip, Date.now() - IP_TTL) as { location: string; fetched_at: number } | null;
    if (cached) {
      return c.json({
        ip,
        location: JSON.parse(cached.location),
        fetched_at: cached.fetched_at,
        cached: true,
      });
    }
    if (!ipLookupApiKey) {
      return c.json(
        { error: { message: "Set RAVEN_IP_LOOKUP_API_KEY on the proxy to enable Echo lookup" } },
        503,
      );
    }
    try {
      const res = await fetch(`https://echo.nocoo.cloud/api/ip?ip=${encodeURIComponent(ip)}`, {
        headers: { "X-Api-Key": ipLookupApiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      if (!res.ok) throw new Error("Echo request failed");
      const result = ipResponseSchema.parse(await res.json());
      if (normalizeIP(result.ip) !== ip) throw new Error("Echo returned a different IP");
      const now = Date.now();
      db.query("DELETE FROM ip_locations WHERE fetched_at <= ?").run(now - IP_TTL);
      db.query(
        "INSERT INTO ip_locations (ip, location, fetched_at) VALUES (?, ?, ?) ON CONFLICT(ip) DO UPDATE SET location = excluded.location, fetched_at = excluded.fetched_at",
      ).run(ip, JSON.stringify(result.location), now);
      return c.json({ ip, location: result.location, fetched_at: now, cached: false });
    } catch {
      return c.json(
        { error: { message: "Echo lookup failed or returned an unexpected address" } },
        502,
      );
    }
  });

  return route;
}
