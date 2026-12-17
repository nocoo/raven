import type { Database } from "bun:sqlite";
import type { CatalogModel } from "../core/api-types";
import { ApiError } from "../lib/error";
import { deleteSetting, getSetting, setSetting } from "./settings";

const CATALOG_KEY = "copilot_catalog";
const REFRESHED_AT_KEY = "copilot_catalog_refreshed_at";
const ERROR_KEY = "copilot_catalog_error";

export interface CopilotCatalogSnapshot {
  models: CatalogModel[];
  last_refreshed_at: number | null;
  last_refresh_error: string | null;
}

export function getCopilotCatalog(db: Database): CopilotCatalogSnapshot {
  const rawModels = getSetting(db, CATALOG_KEY);
  const rawRefreshed = getSetting(db, REFRESHED_AT_KEY);
  const last_refresh_error = getSetting(db, ERROR_KEY);
  let models: CatalogModel[] = [];
  if (rawModels) {
    try {
      const parsed: unknown = JSON.parse(rawModels);
      if (Array.isArray(parsed)) models = parsed as CatalogModel[];
    } catch {
      models = [];
    }
  }
  const parsedTime = rawRefreshed ? Number.parseInt(rawRefreshed, 10) : Number.NaN;
  const last_refreshed_at = Number.isSafeInteger(parsedTime) ? parsedTime : null;
  return { models, last_refreshed_at, last_refresh_error };
}

export function replaceCopilotCatalog<T extends { id: string }>(
  db: Database,
  models: readonly T[],
  now = Date.now(),
): void {
  if (
    !Array.isArray(models) ||
    models.some((model) => !model || typeof model.id !== "string" || !model.id.trim())
  ) {
    throw new ApiError("Catalog must contain models with nonempty raw IDs");
  }
  const unique = [...new Map(models.map((model) => [model.id, model])).values()];
  db.transaction(() => {
    setSetting(db, CATALOG_KEY, JSON.stringify(unique));
    setSetting(db, REFRESHED_AT_KEY, String(now));
    deleteSetting(db, ERROR_KEY);
  }).immediate();
}

export function recordCopilotCatalogError(db: Database, error: unknown): void {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const status = /\b(?:HTTP|status)\s*[:=]?\s*([45]\d{2})\b/i.exec(text)?.[1];
  const message = status
    ? `Model catalog refresh failed (HTTP ${status})`
    : "Model catalog refresh failed";
  setSetting(db, ERROR_KEY, message);
}

function copilotMetadata(model: CatalogModel): Record<string, unknown> {
  const capabilities = model.capabilities as
    | { type?: unknown; limits?: Record<string, unknown>; supports?: Record<string, unknown> }
    | null
    | undefined;
  const limits = capabilities?.limits;
  const supports = capabilities?.supports;
  const metadata: Record<string, unknown> = {};
  if (typeof model.name === "string" && model.name.trim()) metadata.display_name = model.name;
  for (const [source, targets] of [
    ["max_context_window_tokens", ["context_length", "context_window"]],
    ["max_prompt_tokens", ["max_input_tokens"]],
    ["max_output_tokens", ["max_output_tokens"]],
  ] as const) {
    const value = limits?.[source];
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
      for (const target of targets) metadata[target] = value;
    }
  }
  if (capabilities?.type === "chat" && supports?.vision === true)
    metadata.modalities = { input: ["text", "image"] };
  if (typeof supports?.tool_calls === "boolean") metadata.tool_call = supports.tool_calls;
  const levels = supports?.reasoning_effort;
  if (Array.isArray(levels) && levels.every((level) => typeof level === "string" && level.trim())) {
    metadata.reasoning = levels.length > 0;
    metadata.reasoning_levels = levels;
    metadata.supported_reasoning_levels = levels.map((effort) => ({ effort }));
  }
  return metadata;
}

export function projectCopilotModels(db: Database): CatalogModel[] {
  const { models } = getCopilotCatalog(db);
  return models.map((model) => ({
    ...model,
    ...copilotMetadata(model),
    object: model.object ?? "model",
    owned_by: model.owned_by ?? model.vendor ?? "GitHub Copilot",
  }));
}
