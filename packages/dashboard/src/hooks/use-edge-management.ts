"use client";

import { useCallback, useState } from "react";
import { apiRequest, errorMessage, jsonRequest } from "@/lib/api-client";
import type {
  EdgeAggregatedModel,
  EdgeConfig,
  EdgeDashboardInitialData,
  EdgeGroup,
  EdgeOriginStatus,
  EdgeSession,
  EdgeStatusSnapshot,
} from "@/lib/types";

export interface AddOriginPayload {
  id: string;
  name: string;
  url: string;
  api_key: string;
  enabled?: boolean;
}

export interface UpdateOriginPayload {
  name?: string;
  url?: string;
  api_key?: string;
  enabled?: boolean;
}

export interface CreateGroupPayload {
  id: string;
  name: string;
  models: string[];
  enabled?: boolean;
}

export interface UpdateGroupPayload {
  name?: string;
  models?: string[];
  enabled?: boolean;
}

export function reorderOriginList(
  order: readonly string[],
  originId: string,
  direction: -1 | 1,
): string[] | null {
  const list = [...order];
  const idx = list.indexOf(originId);
  const swap = idx + direction;
  if (idx < 0 || swap < 0 || swap >= list.length) return null;
  const current = list[idx];
  const target = list[swap];
  if (!current || !target) return null;
  list[idx] = target;
  list[swap] = current;
  return list;
}

export function useEdgeManagement(initial: EdgeDashboardInitialData) {
  const [status, setStatus] = useState<EdgeStatusSnapshot>(initial.status);
  const [models, setModels] = useState<EdgeAggregatedModel[]>(initial.models);
  const [groups, setGroups] = useState<EdgeGroup[]>(initial.groups);
  const [sessions, setSessions] = useState<EdgeSession[]>(initial.sessions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    const [nextStatus, nextModels, nextGroups, nextSessions] = await Promise.all([
      apiRequest<EdgeStatusSnapshot>("/api/edge/status"),
      apiRequest<{ models: EdgeAggregatedModel[] }>("/api/edge/models"),
      apiRequest<{ groups: EdgeGroup[] }>("/api/edge/groups"),
      apiRequest<{ sessions: EdgeSession[] }>("/api/edge/sessions"),
    ]);
    setStatus(nextStatus);
    setModels(nextModels.models);
    setGroups(nextGroups.groups);
    setSessions(nextSessions.sessions);
  }, []);

  const runAction = useCallback(
    async (task: () => Promise<string | null>): Promise<boolean> => {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const msg = await task();
        await refreshAll();
        if (msg) setNotice(msg);
        return true;
      } catch (err) {
        setError(errorMessage(err, "Edge operation failed."));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [refreshAll],
  );

  const updateConfig = useCallback(
    (patch: Partial<EdgeConfig>) =>
      runAction(async () => {
        await apiRequest<EdgeConfig>("/api/edge/config", jsonRequest("PUT", patch));
        return "Edge configuration saved.";
      }),
    [runAction],
  );

  const moveOrigin = useCallback(
    (originId: string, direction: -1 | 1) => {
      const visibleIds = status.origins.map((o) => o.id);
      const nextOrder = reorderOriginList(visibleIds, originId, direction);
      if (!nextOrder) return Promise.resolve(false);
      return updateConfig({ origin_order: nextOrder });
    },
    [status.origins, updateConfig],
  );

  const addOrigin = useCallback(
    (payload: AddOriginPayload) =>
      runAction(async () => {
        const created = await apiRequest<EdgeOriginStatus>(
          "/api/edge/origins",
          jsonRequest("POST", payload),
        );
        return `Added origin "${created.id}".`;
      }),
    [runAction],
  );

  const updateOrigin = useCallback(
    (id: string, payload: UpdateOriginPayload) =>
      runAction(async () => {
        await apiRequest<EdgeOriginStatus>(
          `/api/edge/origins/${encodeURIComponent(id)}`,
          jsonRequest("PUT", payload),
        );
        return `Updated origin "${id}".`;
      }),
    [runAction],
  );

  const deleteOrigin = useCallback(
    (id: string) =>
      runAction(async () => {
        await apiRequest<{ deleted: boolean }>(
          `/api/edge/origins/${encodeURIComponent(id)}`,
          jsonRequest("DELETE"),
        );
        return `Deleted origin "${id}".`;
      }),
    [runAction],
  );

  const probeOrigin = useCallback(
    (id: string) =>
      runAction(async () => {
        const res = await apiRequest<EdgeOriginStatus>(
          `/api/edge/origins/${encodeURIComponent(id)}/probe`,
          jsonRequest("POST"),
        );
        return `Probed "${id}": ${res.state} (${res.model_count} models).`;
      }),
    [runAction],
  );

  const resetOrigin = useCallback(
    (id: string) =>
      runAction(async () => {
        const res = await apiRequest<EdgeOriginStatus>(
          `/api/edge/origins/${encodeURIComponent(id)}/reset`,
          jsonRequest("POST"),
        );
        return `Reset "${id}": ${res.state}.`;
      }),
    [runAction],
  );

  const reconnectLocal = useCallback(
    () =>
      runAction(async () => {
        const res = await apiRequest<EdgeOriginStatus>(
          "/api/edge/origins/local/reconnect",
          jsonRequest("POST"),
        );
        return `Local Copilot reconnect: ${res.state}.`;
      }),
    [runAction],
  );

  const refreshModels = useCallback(
    () =>
      runAction(async () => {
        const res = await apiRequest<{ models: EdgeAggregatedModel[] }>(
          "/api/edge/models/refresh",
          jsonRequest("POST"),
        );
        return `Refreshed ${res.models.length} Edge models.`;
      }),
    [runAction],
  );

  const createGroup = useCallback(
    (payload: CreateGroupPayload) =>
      runAction(async () => {
        const created = await apiRequest<EdgeGroup>(
          "/api/edge/groups",
          jsonRequest("POST", payload),
        );
        return `Created group/${created.id}.`;
      }),
    [runAction],
  );

  const updateGroup = useCallback(
    (id: string, payload: UpdateGroupPayload) =>
      runAction(async () => {
        await apiRequest<EdgeGroup>(
          `/api/edge/groups/${encodeURIComponent(id)}`,
          jsonRequest("PUT", payload),
        );
        return `Updated group/${id}.`;
      }),
    [runAction],
  );

  const deleteGroup = useCallback(
    (id: string) =>
      runAction(async () => {
        await apiRequest<{ deleted: boolean }>(
          `/api/edge/groups/${encodeURIComponent(id)}`,
          jsonRequest("DELETE"),
        );
        return `Deleted group/${id}.`;
      }),
    [runAction],
  );

  const clearSessions = useCallback(
    () =>
      runAction(async () => {
        const res = await apiRequest<{ cleared: number }>(
          "/api/edge/sessions",
          jsonRequest("DELETE"),
        );
        return `Cleared ${res.cleared} active sessions.`;
      }),
    [runAction],
  );

  return {
    status,
    models,
    groups,
    sessions,
    busy,
    error,
    notice,
    refreshAll,
    updateConfig,
    moveOrigin,
    addOrigin,
    updateOrigin,
    deleteOrigin,
    probeOrigin,
    resetOrigin,
    reconnectLocal,
    refreshModels,
    createGroup,
    updateGroup,
    deleteGroup,
    clearSessions,
  };
}
