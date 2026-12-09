import type { Database } from "bun:sqlite";
import type net from "node:net";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { deleteSetting, setSetting } from "../db/settings";
import {
  createBridgeServer,
  getBridgePort,
  startBridge,
  stopBridge,
  type Socks5BridgeConfig,
} from "../lib/socks5-bridge";
import { cacheSocks5Settings, state } from "../lib/state";

const IP_ECHO_URLS = ["https://api.ipify.org?format=json", "https://httpbin.org/ip"];

const putSchema = z.object({
  enabled: z.boolean({ message: "enabled must be a boolean" }).optional(),
  host: z
    .string({ message: "host must be a non-empty string" })
    .refine((s) => s.trim().length > 0, "host must be a non-empty string")
    .optional(),
  port: z
    .number({ message: "port must be an integer between 1 and 65535" })
    .int("port must be an integer between 1 and 65535")
    .min(1, "port must be an integer between 1 and 65535")
    .max(65535, "port must be an integer between 1 and 65535")
    .optional(),
  username: z.string().nullable().optional(),
  password: z.string().nullable().optional(),
  copilotPolicy: z
    .enum(["default", "on", "off"], { message: 'copilotPolicy must be "default", "on", or "off"' })
    .optional(),
  providerPolicies: z
    .array(z.object({ id: z.string(), use_socks5: z.number().nullable() }))
    .optional(),
});

const testSchema = z.object({
  host: z.string({ message: "host is required" }).min(1, "host is required"),
  port: z.number({ message: "port is required" }).refine((n) => n !== 0, "port is required"),
  username: z.string().nullable().optional(),
  password: z.string().nullable().optional(),
  useStoredCredentials: z.boolean().optional(),
});

const validationError = (c: Context, message: string) =>
  c.json({ error: { type: "validation_error", message } }, 400);

function buildResponse(db: Database) {
  const providerPolicies = db
    .query(
      "SELECT id, name, use_socks5 FROM providers WHERE kind = 'custom' ORDER BY created_at ASC, id",
    )
    .all() as { id: string; name: string; use_socks5: number | null }[];
  const bridgePort = getBridgePort();
  return {
    enabled: state.socks5Enabled,
    host: state.socks5Host,
    port: state.socks5Port,
    username: state.socks5Username,
    hasPassword: state.socks5Password !== null,
    copilotPolicy: state.socks5CopilotPolicy,
    bridgeStatus: bridgePort !== null ? ("running" as const) : ("stopped" as const),
    bridgePort,
    providerPolicies,
  };
}

export function createSocks5SettingsRoute(db: Database): Hono {
  const route = new Hono();
  route.get("/settings/socks5", (c) => c.json(buildResponse(db)));

  route.put("/settings/socks5", async (c) => {
    const parsed = putSchema.safeParse(await c.req.json());
    if (!parsed.success)
      return validationError(c, parsed.error.issues[0]?.message ?? "Invalid input");
    const body = parsed.data;

    const newEnabled = body.enabled ?? state.socks5Enabled;
    const newHost = body.host ?? state.socks5Host;
    const newPort = body.port ?? state.socks5Port;
    const newUsername = body.username === null ? null : (body.username ?? state.socks5Username);
    const newPassword =
      body.password === null
        ? null
        : body.password !== undefined
          ? body.password
          : state.socks5Password;
    const newCopilotPolicy = body.copilotPolicy ?? state.socks5CopilotPolicy;

    if (newEnabled) {
      if (!newHost || !newPort)
        return validationError(c, "host and port are required when enabling SOCKS5");
      const config: Socks5BridgeConfig = {
        host: newHost,
        port: newPort,
        ...(newUsername ? { userId: newUsername } : {}),
        ...(newPassword ? { password: newPassword } : {}),
      };
      try {
        await startBridge(config);
      } catch (err) {
        return c.json(
          {
            error: {
              type: "bridge_error",
              message: `Failed to start SOCKS5 bridge: ${err instanceof Error ? err.message : String(err)}`,
            },
          },
          400,
        );
      }
    } else if (state.socks5Enabled) {
      await stopBridge();
    }

    setSetting(db, "socks5_enabled", String(newEnabled));
    if (newHost) setSetting(db, "socks5_host", newHost);
    if (newPort) setSetting(db, "socks5_port", String(newPort));
    if (body.username === null) deleteSetting(db, "socks5_username");
    else if (body.username !== undefined) setSetting(db, "socks5_username", body.username);
    if (body.password === null) deleteSetting(db, "socks5_password");
    else if (body.password !== undefined) setSetting(db, "socks5_password", body.password);
    setSetting(db, "socks5_copilot", newCopilotPolicy);

    for (const pp of body.providerPolicies ?? []) {
      if (!pp.id) continue;
      db.query("UPDATE providers SET use_socks5 = ?, updated_at = ? WHERE id = ?").run(
        pp.use_socks5 === null ? null : pp.use_socks5 === 1 ? 1 : 0,
        Date.now(),
        pp.id,
      );
    }

    cacheSocks5Settings(db);
    state.socks5BridgePort = getBridgePort();
    return c.json(buildResponse(db));
  });

  route.post("/settings/socks5/test", async (c) => {
    const parsed = testSchema.safeParse(await c.req.json());
    if (!parsed.success)
      return validationError(c, parsed.error.issues[0]?.message ?? "Invalid input");
    const body = parsed.data;
    const startTime = Date.now();
    const userId =
      body.username !== undefined
        ? body.username
        : body.useStoredCredentials
          ? state.socks5Username
          : null;
    const password =
      body.password !== undefined
        ? body.password
        : body.useStoredCredentials
          ? state.socks5Password
          : null;

    try {
      const server = createBridgeServer({
        host: body.host,
        port: body.port,
        ...(userId ? { userId } : {}),
        ...(password ? { password } : {}),
      });
      const port = await new Promise<number>((resolve, reject) => {
        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
      });
      try {
        let ip: string | null = null;
        for (const url of IP_ECHO_URLS) {
          try {
            const res = await fetch(url, {
              proxy: `http://127.0.0.1:${port}`,
              signal: AbortSignal.timeout(10_000),
            } as RequestInit);
            if (res.ok) {
              const json = (await res.json()) as { ip?: string; origin?: string };
              ip = json.ip ?? json.origin ?? null;
              if (ip) break;
            }
          } catch {
            /* try next echo service */
          }
        }
        const latencyMs = Date.now() - startTime;
        if (!ip) {
          return c.json(
            {
              success: false,
              error:
                "Connected to SOCKS5 proxy but could not verify egress IP (all IP echo services failed)",
              latencyMs,
            },
            400,
          );
        }
        return c.json({ success: true, ip, latencyMs });
      } finally {
        server.close();
      }
    } catch (err) {
      return c.json(
        {
          success: false,
          error: err instanceof Error ? err.message : String(err),
          latencyMs: Date.now() - startTime,
        },
        400,
      );
    }
  });

  return route;
}
