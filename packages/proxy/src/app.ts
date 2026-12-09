import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { state } from "./lib/state";
import { apiKeyAuth, dashboardAuth } from "./middleware";
import { createAnalyticsRoute } from "./routes/analytics";
import { completionRoutes } from "./routes/chat-completions/route";
import { decisionsRoutes } from "./routes/decisions/route";
import { embeddingRoutes } from "./routes/embeddings/route";
import { geminiErrorResponses, geminiRoutes } from "./routes/gemini/route";
import { imageEditsRoutes, imagesRoutes } from "./routes/images/route";
import { createManagementRoutes } from "./routes/management";
import { messageRoutes } from "./routes/messages/route";
import { modelRoutes } from "./routes/models/route";
import { responsesRoutes } from "./routes/responses/route";
import { createSettingsRoute } from "./routes/settings";
import { createSocks5SettingsRoute } from "./routes/settings-socks5";
import { systemoneRoutes } from "./routes/systemone/route";

export interface AppDeps {
  db: Database;
  apiKey?: string | null;
  internalKey?: string | null;
  port?: number | null;
  baseUrl?: string | null;
}

export function createApp(deps: AppDeps): Hono {
  const { db, apiKey, internalKey, port, baseUrl } = deps;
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
  app.use("/v1/*", aiAuth);
  app.use("/chat/*", aiAuth);
  app.use("/embeddings", aiAuth);
  app.use("/v1beta/*", geminiErrorResponses);
  app.use("/v1beta/*", apiKeyAuth({ db, envApiKey: apiKey ?? null, googleApiKey: true }));
  app.use("/api/*", dashboardAuth({ internalKey: internalKey ?? null }));

  app.get("/health", (c) => c.json({ status: "ok" }));

  app.route("/v1/chat/completions", completionRoutes);
  app.route("/chat/completions", completionRoutes);
  app.route("/v1/messages", messageRoutes);
  app.route("/v1/responses", responsesRoutes);
  app.route("/v1/systemone", systemoneRoutes);
  app.route("/v1/decisions", decisionsRoutes);
  app.route("/v1/images/generations", imagesRoutes);
  app.route("/v1/images/edits", imageEditsRoutes);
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
