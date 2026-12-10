"use client";

import { jsonRequest, routingRequest } from "@/lib/routing-client";
import { newRule, ruleDraft, rulePayload, type RuleDraft } from "@/lib/routing-model";
import type { ProviderPublic, RoutingRule } from "@/lib/routing-types";
import { useConfigCrud } from "./use-config-crud";

export function useRoutingRules(
  initial: RoutingRule[],
  upstreams: ProviderPublic[],
  offset: number,
) {
  const crud = useConfigCrud<RoutingRule, RuleDraft>({
    initial,
    toDraft: (rule) => (rule ? ruleDraft(rule, offset) : newRule()),
  });

  const save = () =>
    crud.run("save", "Rule could not be saved", async () => {
      if (new Date().getTimezoneOffset() !== offset)
        throw new Error(
          "Your timezone offset changed. Reload this page before saving the timetable.",
        );
      const body = rulePayload(crud.draft, upstreams, offset);
      const saved = await routingRequest<RoutingRule>(
        crud.active
          ? `/api/routing-rules/${encodeURIComponent(crud.active.id)}`
          : "/api/routing-rules",
        jsonRequest(crud.active ? "PUT" : "POST", body),
      );
      crud.adopt(saved);
      return { kind: "success", message: "Rule saved. New requests will use this configuration." };
    });

  const remove = () =>
    crud.run("delete", "Rule could not be deleted", async () => {
      if (!crud.active || crud.active.is_builtin) return;
      await routingRequest(`/api/routing-rules/${encodeURIComponent(crud.active.id)}`, {
        method: "DELETE",
      });
      const remaining = crud.items.filter((r) => r.id !== crud.active?.id);
      crud.setItems(remaining);
      crud.load(remaining[0] ?? null);
      return { kind: "success", message: "Rule deleted." };
    });

  return {
    rules: crud.items,
    active: crud.active,
    draft: crud.draft,
    dirty: crud.dirty,
    busy: crud.busy !== null,
    feedback: crud.feedback,
    load: crud.load,
    change: crud.change,
    discard: crud.discard,
    save,
    remove,
  };
}
