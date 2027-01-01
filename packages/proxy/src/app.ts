import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { state } from "./lib/state";
import { formatCapabilitiesHeader, RAVEN_VERSION, type RuntimeMode } from "./lib/version";
import { apiKeyAuth, dashboardAuth } from "./middleware";
import { type CasBlobStore, casDecodeMiddleware } from "./middleware/cas-decode";
import { decompressMiddleware } from "./middleware/decompress";
import { hopGuardMiddleware } from "./middleware/hop-guard";
import { createAnalyticsRoute } from "./routes/analytics";
import { embeddingRoutes } from "./routes/embeddings/route";
import { geminiErrorResponses, geminiRoutes } from "./routes/gemini/route";
import { handleGeneration } from "./routes/generation";
import { createManagementRoutes } from "./routes/management";
import { handleCountTokens } from "./routes/messages/count-tokens-handler";
import { modelRoutes } from "./routes/models/route";
import { createSettingsRoute } from "./routes/settings";
import { createSocks5SettingsRoute } from "./routes/settings-socks5";

export interface AppDeps {
  db: Database;
  apiKey?: string | null;
  internalKey?: string | null;
  port?: number | null;
  baseUrl?: string | null;
  runtimeMode?: RuntimeMode;
  casStore?: CasBlobStore;
  maxBodyBytes?: number;
}

export function createInternalApiApp(deps: Pick<AppDeps, "db" | "port" | "baseUrl">): Hono {
  const { db, port, baseUrl } = deps;
  const internal = new Hono();
  internal.route("/api", createAnalyticsRoute(db));
  internal.route(
    "/api",
    createManagementRoutes({ db, port: port ?? 7024, baseUrl: baseUrl ?? null }),
  );
  internal.route("/api", createSettingsRoute(db));
  internal.route("/api", createSocks5SettingsRoute(db));
  return internal;
}

export function createApp(deps: AppDeps): Hono {
  const { db, apiKey, internalKey, port, baseUrl } = deps;
  const runtimeMode: RuntimeMode = deps.runtimeMode ?? "proxy";
  const capabilitiesHeader = formatCapabilitiesHeader(runtimeMode);
  const app = new Hono();

  app.use(
    "*",
    cors({
      origin: (origin) => {
        if (!state.corsEnabled || state.corsAllowedOrigins.length === 0) return origin;
        return state.corsAllowedOrigins.includes(origin) ? origin : "";
      },
    }),
  );

  const aiAuth = apiKeyAuth({ db, envApiKey: apiKey ?? null });
  const hopGuard = hopGuardMiddleware(runtimeMode);
  const decompress = decompressMiddleware(
    deps.maxBodyBytes !== undefined ? { maxBodyBytes: deps.maxBodyBytes } : {},
  );
  const casDecode = casDecodeMiddleware({
    runtimeMode,
    ...(deps.casStore ? { store: deps.casStore } : {}),
    ...(deps.maxBodyBytes !== undefined ? { maxBodyBytes: deps.maxBodyBytes } : {}),
  });

  const capabilityHeaders = async (c: Parameters<typeof aiAuth>[0], next: () => Promise<void>) => {
    await next();
    c.res.headers.set("X-Raven-Version", RAVEN_VERSION);
    c.res.headers.set("X-Raven-Capabilities", capabilitiesHeader);
  };

  for (const path of ["/v1/*", "/chat/*", "/embeddings"]) {
    app.use(path, aiAuth);
    app.use(path, hopGuard);
    app.use(path, decompress);
    app.use(path, casDecode);
  }
  app.use("/v1/models", capabilityHeaders);
  app.use("/v1/models/*", capabilityHeaders);

  app.use("/v1beta/*", geminiErrorResponses);
  app.use("/v1beta/*", apiKeyAuth({ db, envApiKey: apiKey ?? null, googleApiKey: true }));
  app.use("/v1beta/*", hopGuard);
  app.use("/v1beta/*", decompress);
  app.use("/v1beta/*", casDecode);
  app.use("/api/*", dashboardAuth({ internalKey: internalKey ?? null }));

  app.get("/health", (c) => {
    c.header("X-Raven-Version", RAVEN_VERSION);
    c.header("X-Raven-Capabilities", capabilitiesHeader);
    return c.json({
      status: "ok",
      version: RAVEN_VERSION,
      runtime_mode: runtimeMode,
      capabilities: capabilitiesHeader,
    });
  });

  app.post("/v1/chat/completions", (c) => handleGeneration(c, "openai"));
  app.post("/chat/completions", (c) => handleGeneration(c, "openai"));
  app.post("/v1/messages", (c) => handleGeneration(c, "anthropic"));
  app.post("/v1/messages/count_tokens", handleCountTokens);
  app.post("/v1/responses", (c) => handleGeneration(c, "responses"));
  app.post("/v1/systemone", (c) => handleGeneration(c, "systemone"));
  app.post("/v1/decisions", (c) => handleGeneration(c, "decisions"));
  app.post("/v1/images/generations", (c) =>
    handleGeneration(c, "images", "/v1/images/generations"),
  );
  app.post("/v1/images/edits", (c) => handleGeneration(c, "images", "/v1/images/edits"));
  app.route("/v1/models", modelRoutes);
  app.route("/v1beta/models", geminiRoutes);
  app.route("/v1/embeddings", embeddingRoutes);
  app.route("/embeddings", embeddingRoutes);

  app.route("/api", createAnalyticsRoute(db));
  app.route("/api", createManagementRoutes({ db, port: port ?? 7024, baseUrl: baseUrl ?? null }));
  app.route("/api", createSettingsRoute(db));
  app.route("/api", createSocks5SettingsRoute(db));

  return app;
}
