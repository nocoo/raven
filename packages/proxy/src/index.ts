import { mkdirSync } from "node:fs";
import type { Server } from "bun";
import { feature } from "bun:bundle";
import { Database } from "bun:sqlite";
import { createApp, createInternalApiApp } from "./app";
import { restoreCopilotCatalog, startCopilotCatalogRefresh } from "./composition/catalog";
import { loadConfig } from "./config";
import { startRequestSink } from "./db/request-sink";
import { initDatabase } from "./db/requests";
import { initSchema } from "./db/schema";
import { DIR_MODE, ensurePaths } from "./lib/paths";
import { startBridge, stopBridge } from "./lib/socks5-bridge";
import {
  cacheCorsSettings,
  cacheIPWhitelist,
  cacheOptimizations,
  cacheServerTools,
  cacheSocks5Settings,
  cacheVersions,
  state,
} from "./lib/state";
import { stopTokenizerWorker } from "./lib/tokenizer";
import { setupCopilotToken, setupGitHubToken } from "./lib/token";
import { checkManagementAccess } from "./middleware";
import { startHistoryRetention } from "./services/history-retention";
import { preserveSseConnection } from "./util/keepalive";
import {
  disableTerminalSink,
  LEVEL_ORDER,
  logEmitter,
  type LogLevel,
  logger,
  setLogLevel,
} from "./util/logger";
import { type WsData, wsHandler } from "./ws/logs";

const config = loadConfig();
setLogLevel(config.logLevel);
await ensurePaths();

const dbDir = config.dbPath.substring(0, config.dbPath.lastIndexOf("/"));
mkdirSync(dbDir || "data", { recursive: true, mode: DIR_MODE });
const db = new Database(config.dbPath);
logger.info(`Database opened: ${config.dbPath}`);
initDatabase(db);
initSchema(db);
const stopHistoryRetention = startHistoryRetention(db);
startRequestSink(db);
logger.info("Database ready (WAL mode)");

await cacheVersions(db);
cacheOptimizations(db);
restoreCopilotCatalog(db);
cacheServerTools(db);
cacheIPWhitelist(db);
cacheCorsSettings(db);
cacheSocks5Settings(db);

if (state.socks5Enabled) {
  if (!state.socks5Host || !state.socks5Port) {
    logger.error("SOCKS5 is enabled but host/port not configured. Exiting.");
    process.exit(1);
  }
  try {
    state.socks5BridgePort = await startBridge({
      host: state.socks5Host,
      port: state.socks5Port,
      ...(state.socks5Username ? { userId: state.socks5Username } : {}),
      ...(state.socks5Password ? { password: state.socks5Password } : {}),
    });
    logger.info(`SOCKS5 bridge started on 127.0.0.1:${state.socks5BridgePort}`);
  } catch (err) {
    logger.error(
      `Failed to start SOCKS5 bridge: ${err instanceof Error ? err.message : String(err)}`,
    );
    logger.error("SOCKS5 is enabled but bridge cannot start. Exiting.");
    process.exit(1);
  }
}

await setupGitHubToken();
if (!state.githubToken) throw new Error("GitHub token missing after setupGitHubToken()");
logger.info("GitHub token loaded");

await setupCopilotToken();
logger.info("Copilot JWT acquired, auto-refresh started");
const stopCatalogRefresh = startCopilotCatalogRefresh(db);

const envInternalKey = config.internalKey ?? null;
const app = createApp({
  db,
  apiKey: config.apiKey ?? null,
  internalKey: envInternalKey,
  port: config.port ?? null,
  baseUrl: config.baseUrl ?? null,
});
logger.info(`Raven proxy listening on port ${config.port}`);

const server = Bun.serve<WsData>({
  port: config.port,
  fetch(req: Request, srv: Server<WsData>) {
    const url = new URL(req.url);
    if (url.pathname === "/ws/logs") {
      const denied = checkManagementAccess(
        srv.requestIP(req)?.address ?? null,
        url.searchParams.get("token"),
        envInternalKey,
      );
      if (denied) return denied;
      const levelParam = url.searchParams.get("level") ?? "info";
      const minLevel: LogLevel = levelParam in LEVEL_ORDER ? (levelParam as LogLevel) : "info";
      const upgraded = srv.upgrade(req, {
        data: { minLevel, filterRequestId: url.searchParams.get("requestId") },
      });
      return upgraded ? undefined : new Response("WebSocket upgrade failed", { status: 400 });
    }
    return preserveSseConnection(req, srv, (disableIdleTimeout) =>
      app.fetch(req, {
        remoteAddress: srv.requestIP(req)?.address ?? null,
        disableIdleTimeout,
      }),
    );
  },
  websocket: wsHandler,
  idleTimeout: 255,
});

export { app, config, server };

let stopTui: (() => void) | null = null;
let shuttingDown = false;

const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  stopTui?.();
  stopTui = null;
  stopTokenizerWorker();
  server.stop(true);
  stopHistoryRetention();
  stopCatalogRefresh();
  await stopBridge();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

if (!feature("RAVEN_NO_TUI")) {
  const { createInProcessTuiSource, shouldStartTui } = await import("./composition/tui-source");
  if (
    shouldStartTui(
      process.argv,
      process.env,
      Boolean(process.stdout.isTTY),
      Boolean(process.stdin.isTTY),
    )
  ) {
    disableTerminalSink();
    const { startRavenTui } = await import("@raven/tui");
    const internalApiApp = createInternalApiApp({
      db,
      port: config.port ?? null,
      baseUrl: config.baseUrl ?? null,
    });
    stopTui = await startRavenTui({
      source: createInProcessTuiSource({
        apiApp: internalApiApp,
        logEmitter,
        port: config.port,
        baseUrl: config.baseUrl ?? null,
      }),
      onQuit: shutdown,
    });
  }
}
