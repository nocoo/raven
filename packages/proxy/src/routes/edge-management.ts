import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { getEdgeConfig, listEdgeGroups } from "../db/edge";
import type {
  AddOriginRequest,
  CreateGroupRequest,
  EdgeService,
  UpdateGroupRequest,
  UpdateOriginRequest,
} from "../edge/service";
import type { EdgeStatusSnapshot } from "../edge/types";
import { ApiError } from "../lib/error";
import { RAVEN_VERSION, type RuntimeMode } from "../lib/version";

export interface EdgeManagementRouteOptions {
  db: Database;
  runtimeMode?: RuntimeMode;
  edgeService?: EdgeService | null;
}

function disabledStatus(db: Database, runtimeMode: RuntimeMode): EdgeStatusSnapshot {
  return {
    runtime_mode: runtimeMode,
    edge_version: RAVEN_VERSION,
    enabled: false,
    ready: false,
    config: getEdgeConfig(db),
    origins: [],
    active_sessions: 0,
    compression_stats: {
      requests: 0,
      plain_bytes: 0,
      wire_bytes: 0,
      saved_pct: 0,
      cas_requests: 0,
      cas_reused_refs: 0,
      cas_total_refs: 0,
      cas_hit_rate: 0,
    },
  };
}

export function createEdgeManagementRoutes(opts: EdgeManagementRouteOptions): Hono {
  const { db } = opts;
  const runtimeMode: RuntimeMode = opts.runtimeMode ?? "proxy";
  const edgeService = opts.edgeService ?? null;
  const route = new Hono();

  const requireEdgeService = (): EdgeService => {
    if (!edgeService || !edgeService.enabled) {
      throw new ApiError(
        "Raven Edge is disabled in proxy mode. Restart with --mode hybrid or --mode edge.",
        "mode_unsupported",
        409,
      );
    }
    return edgeService;
  };

  route.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json({ error: { type: error.type, message: error.message } }, error.status);
    }
    if (error instanceof SyntaxError) {
      return c.json({ error: { type: "validation_error", message: "Invalid JSON body" } }, 400);
    }
    return c.json({ error: { type: "internal_error", message: "Edge management failed" } }, 500);
  });

  route.get("/edge/status", (c) =>
    c.json(edgeService ? edgeService.getStatus() : disabledStatus(db, runtimeMode)),
  );

  route.get("/edge/config", (c) =>
    c.json(edgeService ? edgeService.getConfig() : getEdgeConfig(db)),
  );

  route.put("/edge/config", async (c) => {
    const svc = requireEdgeService();
    const body = await c.req.json();
    return c.json(await svc.updateConfig(body));
  });

  route.get("/edge/origins", (c) =>
    c.json({ origins: edgeService ? edgeService.listOrigins() : [] }),
  );

  route.post("/edge/origins", async (c) => {
    const svc = requireEdgeService();
    const body = (await c.req.json()) as AddOriginRequest;
    const created = await svc.addOrigin(body);
    return c.json(created, 201);
  });

  route.post("/edge/origins/local/reconnect", async (c) => {
    const svc = requireEdgeService();
    return c.json(await svc.reconnectLocal());
  });

  route.put("/edge/origins/:id", async (c) => {
    const svc = requireEdgeService();
    const body = (await c.req.json()) as UpdateOriginRequest;
    return c.json(await svc.updateOrigin(c.req.param("id"), body));
  });

  route.delete("/edge/origins/:id", async (c) => {
    const svc = requireEdgeService();
    const id = c.req.param("id");
    await svc.removeOrigin(id);
    return c.json({ deleted: true, id });
  });

  route.post("/edge/origins/:id/probe", async (c) => {
    const svc = requireEdgeService();
    return c.json(await svc.probeOrigin(c.req.param("id")));
  });

  route.post("/edge/origins/:id/reset", async (c) => {
    const svc = requireEdgeService();
    return c.json(await svc.resetOrigin(c.req.param("id")));
  });

  route.get("/edge/models", (c) =>
    c.json({ models: edgeService ? edgeService.listAggregatedModels() : [] }),
  );

  route.post("/edge/models/refresh", async (c) => {
    const svc = requireEdgeService();
    return c.json({ models: await svc.refreshModels() });
  });

  route.get("/edge/groups", (c) =>
    c.json({ groups: edgeService ? edgeService.listGroups() : listEdgeGroups(db) }),
  );

  route.post("/edge/groups", async (c) => {
    const svc = requireEdgeService();
    const body = (await c.req.json()) as CreateGroupRequest;
    return c.json(await svc.createGroup(body), 201);
  });

  route.put("/edge/groups/:id", async (c) => {
    const svc = requireEdgeService();
    const body = (await c.req.json()) as UpdateGroupRequest;
    return c.json(await svc.updateGroup(c.req.param("id"), body));
  });

  route.delete("/edge/groups/:id", async (c) => {
    const svc = requireEdgeService();
    const id = c.req.param("id");
    await svc.deleteGroup(id);
    return c.json({ deleted: true, id });
  });

  route.get("/edge/sessions", (c) =>
    c.json({ sessions: edgeService ? edgeService.listSessions() : [] }),
  );

  route.delete("/edge/sessions", (c) => {
    const svc = requireEdgeService();
    return c.json({ cleared: svc.clearSessions() });
  });

  return route;
}
