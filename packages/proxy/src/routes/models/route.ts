import { Hono } from "hono";
import { buildContext } from "../../core/context";
import { logRequestError, logRequestStart, logRequestSuccess } from "../../core/request-log";
import { projectCopilotModels } from "../../db/copilot-catalog";
import { forwardError } from "../../lib/error";

export const modelRoutes = new Hono();

modelRoutes.get("/", async (c) => {
  const ctx = buildContext(c, "openai");
  logRequestStart(ctx, "models", {}, "GET");
  try {
    const models = projectCopilotModels(c.get("db"));
    logRequestSuccess(ctx, "200 models", { model: "models", modelCount: models.length });
    return c.json({
      object: "list",
      data: models,
      first_id: models[0]?.id,
      last_id: models.at(-1)?.id,
      has_more: false,
    });
  } catch (error) {
    logRequestError(ctx, error, { model: "models" });
    return forwardError(c, error);
  }
});
