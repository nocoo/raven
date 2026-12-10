"use client";

import { useState } from "react";
import { jsonRequest, routingRequest } from "@/lib/routing-client";
import { modelIds } from "@/lib/routing-model";
import type { ProviderPublic, UpstreamDiagnostic } from "@/lib/routing-types";
import { upstreamDraft, upstreamPayload, type UpstreamDraft } from "@/lib/upstream-model";
import { useConfigCrud } from "./use-config-crud";

type UpstreamAction = "save" | "delete" | "refresh" | "status" | "test";

export function useUpstreams(initial: ProviderPublic[], offset: number, now: number) {
  const [testModel, setTestModel] = useState(modelIds(initial[0])[0] ?? "");
  const crud = useConfigCrud<ProviderPublic, UpstreamDraft, UpstreamAction>({
    initial,
    toDraft: (u) => upstreamDraft(u, offset, now),
    onLoad: (u) => setTestModel(modelIds(u ?? undefined)[0] ?? ""),
  });

  const requireSaved = (verb: string) => {
    if (!crud.active || crud.dirty) throw new Error(`Save or discard your changes before ${verb}.`);
    return crud.active;
  };

  const save = () =>
    crud.run("save", "Upstream could not be saved", async () => {
      if (new Date().getTimezoneOffset() !== offset)
        throw new Error(
          "Your timezone offset changed. Reload this page before saving the timetable.",
        );
      const body = upstreamPayload(crud.draft, crud.active, offset);
      const saved = await routingRequest<ProviderPublic>(
        crud.active ? `/api/upstreams/${encodeURIComponent(crud.active.id)}` : "/api/upstreams",
        jsonRequest(crud.active ? "PUT" : "POST", body),
      );
      crud.adopt(saved);
      return { kind: "success", message: "Upstream saved." };
    });

  const remove = () =>
    crud.run("delete", "Upstream could not be deleted", async () => {
      if (!crud.active || crud.active.kind === "copilot") return;
      await routingRequest(`/api/upstreams/${encodeURIComponent(crud.active.id)}`, {
        method: "DELETE",
      });
      const remaining = crud.items.filter((i) => i.id !== crud.active?.id);
      crud.setItems(remaining);
      crud.load(remaining[0] ?? null);
      return { kind: "success", message: "Upstream deleted." };
    });

  const refresh = () =>
    crud.run("refresh", "Model refresh failed", async () => {
      const target = requireSaved("refreshing the saved upstream");
      crud.adopt(
        await routingRequest<ProviderPublic>(
          `/api/upstreams/${encodeURIComponent(target.id)}/models/refresh`,
          {
            method: "POST",
          },
        ),
      );
      return { kind: "success", message: "Models refreshed. Manual IDs were preserved." };
    });

  const reload = () =>
    crud.run("status", "Quota status could not be loaded", async () => {
      const target = requireSaved("reloading status");
      crud.adopt(
        await routingRequest<ProviderPublic>(`/api/upstreams/${encodeURIComponent(target.id)}`),
      );
      return { kind: "success", message: "Quota status updated." };
    });

  const test = () =>
    crud.run("test", "Model test failed", async () => {
      const target = requireSaved("testing the saved upstream");
      const model = testModel.trim();
      if (!model || model === "auto")
        throw new Error("Select or type an explicit model ID to test.");
      const result = await routingRequest<UpstreamDiagnostic>(
        `/api/upstreams/${encodeURIComponent(target.id)}/test`,
        jsonRequest("POST", { model }),
      );
      return { kind: "diagnostic", result };
    });

  return {
    upstreams: crud.items,
    active: crud.active,
    draft: crud.draft,
    dirty: crud.dirty,
    busy: crud.busy,
    feedback: crud.actionFeedback,
    testModel,
    setTestModel,
    load: crud.load,
    change: crud.change,
    discard: crud.discard,
    save,
    remove,
    refresh,
    reload,
    test,
  };
}
