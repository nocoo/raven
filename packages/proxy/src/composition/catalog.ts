import type { Database } from "bun:sqlite";
import type { CatalogModel } from "../core/api-types";
import {
  getCopilotCatalog,
  recordCopilotCatalogError,
  replaceCopilotCatalog,
} from "../db/copilot-catalog";
import { ApiError, HTTPError } from "../lib/error";
import { state } from "../lib/state";
import { getModels, type Model } from "../services/github";

const activeRefreshes = new WeakMap<Database, Promise<void>>();

export function restoreCopilotCatalog(db: Database): void {
  const snapshot = getCopilotCatalog(db);
  state.models =
    snapshot.last_refreshed_at === null
      ? null
      : { object: "list", data: snapshot.models as unknown as Model[] };
}

export function refreshCopilotCatalog(db: Database, now = Date.now()): Promise<void> {
  const pending = activeRefreshes.get(db);
  if (pending) return pending;
  const task = (async () => {
    try {
      const response = await getModels();
      const entries = (response as { data?: unknown })?.data;
      if (!Array.isArray(entries)) {
        throw new ApiError(
          "Model discovery did not return a data array",
          "catalog_refresh_failed",
          503,
        );
      }
      const models: CatalogModel[] = [];
      const seen = new Set<string>();
      for (const item of entries) {
        const id = item && typeof item === "object" ? (item as { id?: unknown }).id : undefined;
        if (typeof id !== "string" || !id.trim()) {
          throw new ApiError(
            "Model discovery returned an invalid model ID",
            "catalog_refresh_failed",
            503,
          );
        }
        if (!seen.has(id)) {
          models.push({ ...(item as Record<string, unknown>), id });
          seen.add(id);
        }
      }
      replaceCopilotCatalog(db, models, now);
      restoreCopilotCatalog(db);
    } catch (error) {
      const message =
        error instanceof ApiError && error.type === "catalog_refresh_failed"
          ? error.message
          : error instanceof HTTPError
            ? `Model discovery returned HTTP ${error.status}`
            : "Copilot model catalog refresh failed";
      recordCopilotCatalogError(db, message);
      throw new ApiError(message, "catalog_refresh_failed", 503);
    } finally {
      activeRefreshes.delete(db);
    }
  })();
  activeRefreshes.set(db, task);
  return task;
}

export function startCopilotCatalogRefresh(
  db: Database,
  intervalMs = 60 * 60 * 1000,
  onUpdated?: (models: CatalogModel[]) => void,
): () => void {
  let running = false;
  let stopped = false;
  const refresh = async () => {
    if (running || stopped) return;
    running = true;
    try {
      await refreshCopilotCatalog(db);
      onUpdated?.(getCopilotCatalog(db).models);
    } catch {
      /* The persisted error is visible in catalog status. */
    } finally {
      running = false;
    }
  };
  const initial = setTimeout(() => {
    void refresh();
  }, 0);
  const timer = setInterval(() => {
    void refresh();
  }, intervalMs);
  initial.unref();
  timer.unref();
  return () => {
    stopped = true;
    clearTimeout(initial);
    clearInterval(timer);
  };
}
