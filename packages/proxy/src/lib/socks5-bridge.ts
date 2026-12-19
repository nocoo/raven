import { createServer, type AddressInfo, type Server } from "node:net";
import type { SocksClient } from "socks";
import type { State } from "./state";

let socksClientPromise: Promise<typeof SocksClient> | null = null;
async function getSocksClient() {
  socksClientPromise ??= import("socks").then((m) => m.SocksClient);
  return socksClientPromise;
}

export interface Socks5BridgeConfig {
  host: string;
  port: number;
  userId?: string;
  password?: string;
}

export class Socks5BridgeUnavailableError extends Error {
  constructor() {
    super("SOCKS5 proxy is enabled but the bridge is not running. Check proxy settings.");
    this.name = "Socks5BridgeUnavailableError";
  }
}

let bridgeServer: Server | null = null;
let bridgePort: number | null = null;
let currentConfig: Socks5BridgeConfig | null = null;

export const getBridgePort = (): number | null => bridgePort;

export function createBridgeServer(config: Socks5BridgeConfig): Server {
  return createServer((client) => {
    client.once("data", async (buf) => {
      const m = buf.toString().match(/^CONNECT\s+([^:\s]+):(\d+)\s+HTTP\/\d\.\d/);
      if (!m?.[1] || !m[2]) {
        client.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        client.destroy();
        return;
      }
      try {
        const SocksClient = await getSocksClient();
        const { socket: upstream } = await SocksClient.createConnection({
          proxy: {
            host: config.host,
            port: config.port,
            type: 5,
            ...(config.userId ? { userId: config.userId } : {}),
            ...(config.password ? { password: config.password } : {}),
          },
          command: "connect",
          destination: { host: m[1], port: Number.parseInt(m[2], 10) },
          timeout: 10_000,
        });
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.pipe(client);
        client.pipe(upstream);
        const destroyClient = () => client.destroy();
        const destroyUpstream = () => upstream.destroy();
        upstream.on("error", destroyClient).on("close", destroyClient);
        client.on("error", destroyUpstream).on("close", destroyUpstream);
      } catch {
        client.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
        client.destroy();
      }
    });
  });
}

export async function startBridge(config: Socks5BridgeConfig): Promise<number> {
  if (
    bridgeServer &&
    bridgePort &&
    currentConfig &&
    currentConfig.host === config.host &&
    currentConfig.port === config.port &&
    currentConfig.userId === config.userId &&
    currentConfig.password === config.password
  ) {
    return bridgePort;
  }
  const oldServer = bridgeServer;
  const server = createBridgeServer(config);
  return new Promise<number>((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      bridgeServer = server;
      bridgePort = port;
      currentConfig = { ...config };
      oldServer?.close();
      resolve(port);
    });
  });
}

export async function stopBridge(): Promise<void> {
  if (!bridgeServer) return;
  const server = bridgeServer;
  bridgeServer = bridgePort = currentConfig = null;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

export function getProxyUrl(_upstream: "copilot" | "github", state: State): string | undefined {
  if (!state.socks5Enabled || state.socks5CopilotPolicy === "off") return undefined;
  if (!bridgePort) throw new Socks5BridgeUnavailableError();
  return `http://127.0.0.1:${bridgePort}`;
}
