import { Database } from "bun:sqlite";
import { once } from "node:events";
import net from "node:net";
import { Hono } from "hono";
import { SocksClient } from "socks";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { initProviders } from "../../src/db/providers";
import { getSetting, initSettings, setSetting } from "../../src/db/settings";
import * as socks5Bridge from "../../src/lib/socks5-bridge";
import { cacheSocks5Settings, state } from "../../src/lib/state";
import { createSocks5SettingsRoute } from "../../src/routes/settings-socks5";

const { stopBridge, getBridgePort } = socks5Bridge;

const netMocks = vi.hoisted(() => ({
  createServerImpl: null as ((...args: unknown[]) => unknown) | null,
}));

vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>();
  return {
    ...actual,
    createServer: ((...args: unknown[]) =>
      netMocks.createServerImpl
        ? netMocks.createServerImpl(...args)
        : (actual.createServer as (...a: unknown[]) => unknown)(
            ...args,
          )) as typeof actual.createServer,
  };
});

let db: Database;
let outboundFetch: ReturnType<typeof vi.spyOn>;
const savedState = { ...state };

const makeApp = () => new Hono().route("/api", createSocks5SettingsRoute(db));
const req = (path: string, method: "PUT" | "POST", body: unknown) =>
  makeApp().request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function sendTunnelRequest(proxy: string, request: string): Promise<string> {
  const ep = new URL(proxy);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: ep.hostname, port: Number(ep.port) });
    const chunks: Buffer[] = [];
    socket.setTimeout(1000, () => socket.destroy(new Error("timeout")));
    socket.once("connect", () => socket.write(request));
    socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    socket.once("error", reject);
    socket.once("close", () => resolve(Buffer.concat(chunks).toString()));
  });
}

function insertProvider(id: string, name: string, useSocks5: number | null = null) {
  const now = Date.now();
  db.query(
    `INSERT INTO providers (id, name, kind, base_url, format, api_key, enabled, supports_reasoning, manual_models, use_socks5, created_at, updated_at)
     VALUES ($id, $name, 'custom', 'https://api.example.com', 'chat_completions', 'sk-test', 1, 0, '[]', $use_socks5, $now, $now)`,
  ).run({ $id: id, $name: name, $use_socks5: useSocks5, $now: now });
}

async function withFakeSocksServer<T>(fn: (port: number) => Promise<T>): Promise<T> {
  const server = net.createServer((client) => {
    client.once("data", () => {
      client.write(Buffer.from([0x05, 0x00]));
      client.once("data", () => client.destroy());
    });
  });
  const port = await new Promise<number>((r) =>
    server.listen(0, "127.0.0.1", () => r((server.address() as net.AddressInfo).port)),
  );
  try {
    return await fn(port);
  } finally {
    server.close();
  }
}

beforeEach(() => {
  db = new Database(":memory:");
  initSettings(db);
  initProviders(db);
  outboundFetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected outbound HTTP request"));
  Object.assign(state, {
    socks5Enabled: false,
    socks5Host: null,
    socks5Port: null,
    socks5Username: null,
    socks5Password: null,
    socks5CopilotPolicy: "default",
    socks5BridgePort: null,
  });
});

afterEach(async () => {
  await stopBridge();
  db.close();
  Object.assign(state, savedState);
  netMocks.createServerImpl = null;
  vi.restoreAllMocks();
});

describe("GET & PUT /api/settings/socks5", () => {
  test("GET returns defaults, masks password, and lists provider policies", async () => {
    expect(await (await makeApp().request("/api/settings/socks5")).json()).toMatchObject({
      enabled: false,
      host: null,
      port: null,
      username: null,
      hasPassword: false,
      copilotPolicy: "default",
      bridgeStatus: "stopped",
      providerPolicies: [],
    });

    state.socks5Password = "secret";
    insertProvider("p1", "OpenRouter", null);
    insertProvider("p2", "Ollama", 0);
    const body = await (await makeApp().request("/api/settings/socks5")).json();
    expect(body.hasPassword).toBe(true);
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(body.providerPolicies).toMatchObject([
      { name: "OpenRouter", use_socks5: null },
      { name: "Ollama", use_socks5: 0 },
    ]);
    expect(body.providerPolicies[0]).not.toHaveProperty("supports_models_endpoint");
  });

  test.each([
    { enabled: "yes" },
    { host: "" },
    { host: 123 },
    { port: 99999 },
    { port: 0 },
    { port: 1.5 },
    { copilotPolicy: "invalid" },
    { enabled: true },
  ])("PUT rejects invalid payload %j", async (payload) => {
    expect((await req("/api/settings/socks5", "PUT", payload)).status).toBe(400);
  });

  test("PUT persists fields, password/username three-state, provider policies, and bridge lifecycle", async () => {
    expect(
      (
        await req("/api/settings/socks5", "PUT", {
          enabled: false,
          host: "proxy.example.com",
          port: 1080,
          username: "user1",
          password: "pw1",
          copilotPolicy: "on",
        })
      ).status,
    ).toBe(200);
    expect(getSetting(db, "socks5_host")).toBe("proxy.example.com");
    expect(getSetting(db, "socks5_password")).toBe("pw1");

    // Undefined password preserves; null clears password & username
    await req("/api/settings/socks5", "PUT", { host: "new-host" });
    expect(getSetting(db, "socks5_password")).toBe("pw1");
    await req("/api/settings/socks5", "PUT", { password: null, username: null });
    expect(getSetting(db, "socks5_password")).toBeNull();
    expect(getSetting(db, "socks5_username")).toBeNull();

    // Provider policies (set, skip empty id, clear null)
    insertProvider("p1", "P1", null);
    insertProvider("p2", "P2", null);
    await req("/api/settings/socks5", "PUT", {
      providerPolicies: [
        { id: "", use_socks5: 1 },
        { id: "p1", use_socks5: 1 },
        { id: "p2", use_socks5: 0 },
      ],
    });
    expect(
      db.query("SELECT id, use_socks5 FROM providers WHERE kind = 'custom' ORDER BY id").all(),
    ).toEqual([
      { id: "p1", use_socks5: 1 },
      { id: "p2", use_socks5: 0 },
    ]);
    await req("/api/settings/socks5", "PUT", {
      providerPolicies: [{ id: "p1", use_socks5: null }],
    });
    expect(db.query("SELECT use_socks5 FROM providers WHERE id = 'p1'").get()).toEqual({
      use_socks5: null,
    });

    // Enable starts bridge, disable stops bridge
    const started = await req("/api/settings/socks5", "PUT", {
      enabled: true,
      host: "127.0.0.1",
      port: 19999,
      username: "u",
      password: "p",
    });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ bridgeStatus: "running" });
    expect(getBridgePort()).not.toBeNull();

    expect((await req("/api/settings/socks5", "PUT", { enabled: false })).status).toBe(200);
    expect(getBridgePort()).toBeNull();

    // startBridge failure mapping (Error + non-Error)
    for (const err of [new Error("EADDRINUSE"), "string error"]) {
      const spy = vi.spyOn(socks5Bridge, "startBridge").mockRejectedValueOnce(err);
      const res = await req("/api/settings/socks5", "PUT", {
        enabled: true,
        host: "127.0.0.1",
        port: 1080,
      });
      spy.mockRestore();
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        error: {
          type: "bridge_error",
          message: expect.stringContaining(err instanceof Error ? err.message : err),
        },
      });
    }
  });
});

describe("POST /api/settings/socks5/test", () => {
  test("validates input and handles unreachable proxy with stored/explicit creds", async () => {
    expect((await req("/api/settings/socks5/test", "POST", { port: 1080 })).status).toBe(400);
    expect((await req("/api/settings/socks5/test", "POST", { host: "proxy.example" })).status).toBe(
      400,
    );

    setSetting(db, "socks5_username", "stored-u");
    setSetting(db, "socks5_password", "stored-p");
    cacheSocks5Settings(db);
    for (const payload of [
      { host: "127.0.0.1", port: 19998 },
      { host: "127.0.0.1", port: 19998, useStoredCredentials: true },
      { host: "127.0.0.1", port: 19998, username: "u", password: "p" },
    ]) {
      const res = await req("/api/settings/socks5/test", "POST", payload);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ success: false, latencyMs: expect.any(Number) });
    }
  });

  test("temp CONNECT bridge handles valid tunnel, malformed CONNECT (400), and SOCKS failure (502)", async () => {
    const echo = net.createServer((s) => s.end('{"ip":"203.0.113.42"}'));
    const echoPort = await new Promise<number>((r) =>
      echo.listen(0, "127.0.0.1", () => r((echo.address() as net.AddressInfo).port)),
    );
    try {
      const connect = vi.spyOn(SocksClient, "createConnection").mockImplementationOnce(async () => {
        const socket = net.createConnection({ host: "127.0.0.1", port: echoPort });
        await once(socket, "connect");
        return { socket };
      });
      outboundFetch.mockImplementationOnce(async (_u: unknown, init?: RequestInit) => {
        const wire = await sendTunnelRequest(
          (init as RequestInit & { proxy: string }).proxy,
          "CONNECT fixture.invalid:443 HTTP/1.1\r\n\r\n",
        );
        expect(wire).toBe('HTTP/1.1 200 Connection Established\r\n\r\n{"ip":"203.0.113.42"}');
        return new Response(wire.split("\r\n\r\n")[1], {
          headers: { "Content-Type": "application/json" },
        });
      });
      const ok = await req("/api/settings/socks5/test", "POST", {
        host: "127.0.0.1",
        port: 1080,
        username: "u",
        password: "p",
      });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ success: true, ip: "203.0.113.42" });
      expect(connect).toHaveBeenCalledWith(
        expect.objectContaining({
          proxy: { host: "127.0.0.1", port: 1080, type: 5, userId: "u", password: "p" },
        }),
      );
      expect(getBridgePort()).toBeNull();

      // Malformed CONNECT -> 400
      connect.mockRejectedValue(new Error("Unexpected SOCKS"));
      const replies400: string[] = [];
      outboundFetch.mockImplementation(async (_u: unknown, init?: RequestInit) => {
        replies400.push(
          await sendTunnelRequest(
            (init as RequestInit & { proxy: string }).proxy,
            "GET / HTTP/1.1\r\nHost: fixture.invalid\r\n\r\n",
          ),
        );
        throw new Error("rejected");
      });
      expect(
        (await req("/api/settings/socks5/test", "POST", { host: "127.0.0.1", port: 1080 })).status,
      ).toBe(400);
      expect(replies400).toEqual([
        "HTTP/1.1 400 Bad Request\r\n\r\n",
        "HTTP/1.1 400 Bad Request\r\n\r\n",
      ]);

      // SOCKS connect failure -> 502
      const replies502: string[] = [];
      outboundFetch.mockImplementation(async (_u: unknown, init?: RequestInit) => {
        replies502.push(
          await sendTunnelRequest(
            (init as RequestInit & { proxy: string }).proxy,
            "CONNECT fixture.invalid:443 HTTP/1.1\r\n\r\n",
          ),
        );
        throw new Error("failed");
      });
      expect(
        (await req("/api/settings/socks5/test", "POST", { host: "127.0.0.1", port: 1080 })).status,
      ).toBe(400);
      expect(replies502).toEqual([
        "HTTP/1.1 502 Bad Gateway\r\n\r\n",
        "HTTP/1.1 502 Bad Gateway\r\n\r\n",
      ]);
    } finally {
      await new Promise<void>((r) => echo.close(() => r()));
    }
  });

  test("handles IP echo success/failures and outer temp-server listen/throw errors", async () => {
    await withFakeSocksServer(async (port) => {
      outboundFetch.mockImplementation(async () => Response.json({ ip: "203.0.113.42" }));
      const ok = await req("/api/settings/socks5/test", "POST", { host: "127.0.0.1", port });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ success: true, ip: "203.0.113.42" });

      outboundFetch.mockImplementation(async () => new Response("err", { status: 503 }));
      expect(
        (await req("/api/settings/socks5/test", "POST", { host: "127.0.0.1", port })).status,
      ).toBe(400);

      outboundFetch.mockImplementation(async () => {
        throw new Error("Network error");
      });
      expect(
        (await req("/api/settings/socks5/test", "POST", { host: "127.0.0.1", port })).status,
      ).toBe(400);
    });

    const realNet = await vi.importActual<typeof import("node:net")>("node:net");
    netMocks.createServerImpl = (...args: unknown[]) => {
      const s = realNet.createServer(...(args as Parameters<typeof net.createServer>));
      s.listen = ((..._a: unknown[]) => {
        setTimeout(() => s.emit("error", new Error("EADDRINUSE mock")), 5);
        return s;
      }) as typeof s.listen;
      return s;
    };
    const r1 = await req("/api/settings/socks5/test", "POST", { host: "127.0.0.1", port: 19998 });
    expect(r1.status).toBe(400);
    expect((await r1.json()).error).toContain("EADDRINUSE mock");

    netMocks.createServerImpl = () => {
      throw "raw string error";
    };
    const r2 = await req("/api/settings/socks5/test", "POST", { host: "127.0.0.1", port: 19998 });
    expect(r2.status).toBe(400);
    expect((await r2.json()).error).toContain("raw string error");
  });
});
