import { mkdirSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Server, Subprocess } from "bun";
import { feature } from "bun:bundle";
import { Database } from "bun:sqlite";
import { createApp, createInternalApiApp } from "./app";
import { restoreCopilotCatalog, startCopilotCatalogRefresh } from "./composition/catalog";
import { type Config, loadConfig } from "./config";
import { getCopilotCatalog } from "./db/copilot-catalog";
import { startRequestSink } from "./db/request-sink";
import { initDatabase } from "./db/requests";
import { initSchema } from "./db/schema";
import { EdgeService } from "./edge/service";
import { EdgeSecretStore } from "./lib/edge-secrets";
import { DIR_MODE, ensureConfigDir, ensureGitHubTokenFile } from "./lib/paths";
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
import { closeEdgeHttp2Pool } from "./upstream/edge-client";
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

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

setLogLevel(config.logLevel);
await ensureConfigDir();
await ensureConfigDir(path.dirname(config.edgeSecretsPath));
if (config.runtimeMode !== "edge") {
  await ensureGitHubTokenFile(config.tokenPath);
}

const dbDir = path.dirname(config.dbPath);
mkdirSync(dbDir || "data", { recursive: true, mode: DIR_MODE });
const db = new Database(config.dbPath);
logger.info(`Database opened: ${config.dbPath} (mode: ${config.runtimeMode})`);
initDatabase(db);
initSchema(db);
const stopHistoryRetention = startHistoryRetention(db);
startRequestSink(db);
logger.info("Database ready (WAL mode)");

cacheIPWhitelist(db);
cacheCorsSettings(db);

let stopCatalogRefresh: (() => void) | null = null;
let hybridBootstrapAborted = false;
let hybridRetryTimer: ReturnType<typeof setTimeout> | null = null;
let hybridBootstrapRunning = false;

async function startSocks5IfEnabled(strict: boolean): Promise<void> {
  if (!state.socks5Enabled) return;
  if (!state.socks5Host || !state.socks5Port) {
    const msg = "SOCKS5 is enabled but host/port not configured";
    if (strict) {
      logger.error(`${msg}. Exiting.`);
      process.exit(1);
    }
    throw new Error(msg);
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
    const msg = `Failed to start SOCKS5 bridge: ${err instanceof Error ? err.message : String(err)}`;
    if (strict) {
      logger.error(msg);
      logger.error("SOCKS5 is enabled but bridge cannot start. Exiting.");
      process.exit(1);
    }
    throw new Error(msg, { cause: err });
  }
}

async function runHybridLocalBootstrap(service: EdgeService, attempt = 0): Promise<void> {
  if (hybridBootstrapAborted || hybridBootstrapRunning) return;
  hybridBootstrapRunning = true;
  if (hybridRetryTimer) {
    clearTimeout(hybridRetryTimer);
    hybridRetryTimer = null;
  }
  try {
    await cacheVersions(db);
    cacheOptimizations(db);
    restoreCopilotCatalog(db);
    cacheServerTools(db);
    cacheSocks5Settings(db);
    await startSocks5IfEnabled(false);

    const tokenRaw = (await fs.readFile(config.tokenPath, "utf8").catch(() => "")).trim();
    if (!tokenRaw) {
      throw new Error(
        "Local GitHub token missing; authenticate in proxy mode or provide github_token",
      );
    }
    await setupGitHubToken();
    if (!state.githubToken) throw new Error("GitHub token missing after setupGitHubToken()");
    await setupCopilotToken();

    stopCatalogRefresh?.();
    stopCatalogRefresh = startCopilotCatalogRefresh(db, undefined, (models) => {
      service.syncLocalModels(models);
    });
    const localModels = getCopilotCatalog(db).models;
    service.setLocalState({ ready: true, error: null, models: localModels });
    logger.info("Local Copilot ready in hybrid mode");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    service.setLocalState({ ready: false, error: msg });
    logger.warn(`Hybrid local Copilot bootstrap deferred: ${msg}`);
    if (!hybridBootstrapAborted) {
      const backoffMs = Math.min(30_000 * 2 ** Math.min(attempt, 4), 300_000);
      hybridRetryTimer = setTimeout(() => {
        hybridRetryTimer = null;
        void runHybridLocalBootstrap(service, attempt + 1);
      }, backoffMs);
      hybridRetryTimer.unref?.();
    }
  } finally {
    hybridBootstrapRunning = false;
  }
}

const secretStore = new EdgeSecretStore(config.edgeSecretsPath);
let edgeService: EdgeService | null = null;

if (config.runtimeMode === "proxy") {
  await cacheVersions(db);
  cacheOptimizations(db);
  restoreCopilotCatalog(db);
  cacheServerTools(db);
  cacheSocks5Settings(db);
  await startSocks5IfEnabled(true);

  await setupGitHubToken();
  if (!state.githubToken) throw new Error("GitHub token missing after setupGitHubToken()");
  logger.info("GitHub token loaded");

  await setupCopilotToken();
  logger.info("Copilot JWT acquired, auto-refresh started");
  stopCatalogRefresh = startCopilotCatalogRefresh(db);
} else if (config.runtimeMode === "hybrid") {
  restoreCopilotCatalog(db);
  edgeService = new EdgeService({
    db,
    secretStore,
    runtimeMode: "hybrid",
    getLocalModels: () => getCopilotCatalog(db).models,
    reconnectLocal: async () => {
      if (edgeService) await runHybridLocalBootstrap(edgeService, 0);
    },
  });
  await edgeService.start();
  void runHybridLocalBootstrap(edgeService, 0);
} else {
  // Edge-only mode: skip GitHub/Copilot auth, local catalog, and SOCKS5 completely
  edgeService = new EdgeService({
    db,
    secretStore,
    runtimeMode: "edge",
  });
  await edgeService.start();
}

const envInternalKey = config.internalKey ?? null;
const app = createApp({
  db,
  apiKey: config.apiKey ?? null,
  internalKey: envInternalKey,
  port: config.port ?? null,
  baseUrl: config.baseUrl ?? null,
  runtimeMode: config.runtimeMode,
  edgeService,
});
logger.info(
  `Raven ${config.runtimeMode} listening on ${config.host ? `${config.host}:${config.port}` : `port ${config.port}`}`,
);

const server = Bun.serve<WsData>({
  port: config.port,
  ...(config.host ? { hostname: config.host } : {}),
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

let webChild: Subprocess | null = null;
if (config.webEnabled && !feature("RAVEN_CONTAINER_AOT")) {
  const repoRoot = path.resolve(import.meta.dir, "../../..");
  webChild = Bun.spawn(["bun", "run", "--filter", "dashboard", "start"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      RAVEN_PROXY_URL: process.env.RAVEN_PROXY_URL || `http://127.0.0.1:${config.port}`,
      ...(config.internalKey ? { RAVEN_INTERNAL_KEY: config.internalKey } : {}),
    },
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  logger.info("Web Dashboard process spawned (--web / RAVEN_WEB=1)");
}

export { app, config, edgeService, server };

let stopTui: (() => void) | null = null;
let shuttingDown = false;

const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  hybridBootstrapAborted = true;
  if (hybridRetryTimer) {
    clearTimeout(hybridRetryTimer);
    hybridRetryTimer = null;
  }
  stopTui?.();
  stopTui = null;
  if (webChild) {
    try {
      webChild.kill("SIGTERM");
    } catch {
      /* already exited */
    }
    webChild = null;
  }
  edgeService?.stop();
  closeEdgeHttp2Pool();
  stopTokenizerWorker();
  server.stop(true);
  stopHistoryRetention();
  stopCatalogRefresh?.();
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
      runtimeMode: config.runtimeMode,
      edgeService,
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
