import { Hono } from "hono";
import { dispatchEmbedding } from "../../composition/embeddings";
import { buildContext } from "../../core/context";
import { logRequestError, logRequestStart, logRequestSuccess } from "../../core/request-log";
import { ClientInputError, forwardError } from "../../lib/error";
import type { EmbeddingRequest } from "../../upstream/copilot-embeddings";

export const embeddingRoutes = new Hono();

embeddingRoutes.post("/", async (c) => {
  const ctx = buildContext(c, "openai");
  try {
    let payload: EmbeddingRequest;
    try {
      payload = await c.req.json<EmbeddingRequest>();
    } catch {
      throw new ClientInputError("Invalid JSON");
    }
    if (!payload || typeof payload.model !== "string" || !payload.model.trim())
      throw new ClientInputError("A model is required");
    logRequestStart(ctx, payload.model);
    const response = await dispatchEmbedding(c, ctx, payload);
    logRequestSuccess(ctx, "200 embeddings", { upstreamStatus: 200 });
    return c.json(response);
  } catch (error) {
    logRequestError(ctx, error);
    return forwardError(c, error);
  }
});
