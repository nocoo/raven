"use client";

import { useRef, useState } from "react";
import type { RoutingFeedback } from "@/lib/routing-client";

export function useConfigCrud<
  Item extends { id: string },
  Draft,
  Action extends string = "save" | "delete",
>(opts: {
  initial: Item[];
  toDraft: (item: Item | null) => Draft;
  onLoad?: (item: Item | null) => void;
}) {
  const [items, setItems] = useState(opts.initial);
  const [active, setActive] = useState<Item | null>(opts.initial[0] ?? null);
  const [draft, setDraft] = useState<Draft>(() => opts.toDraft(opts.initial[0] ?? null));
  const [baseline, setBaseline] = useState(draft);
  const [busy, setBusy] = useState<Action | null>(null);
  const [feedbackState, setFeedbackState] = useState<{
    action: Action;
    feedback: RoutingFeedback;
  } | null>(null);
  const locked = useRef(false);
  const lastSavedId = useRef(opts.initial[0]?.id);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);

  const load = (item: Item | null) => {
    const next = opts.toDraft(item);
    if (item) lastSavedId.current = item.id;
    setActive(item);
    setDraft(next);
    setBaseline(next);
    setFeedbackState(null);
    opts.onLoad?.(item);
  };

  const change = (next: Draft) => {
    setDraft(next);
    setFeedbackState(null);
  };

  const discard = () =>
    load(active ?? items.find((i) => i.id === lastSavedId.current) ?? items[0] ?? null);

  const adopt = (item: Item) => {
    setItems((cur) =>
      cur.some((i) => i.id === item.id)
        ? cur.map((i) => (i.id === item.id ? item : i))
        : [...cur, item],
    );
    load(item);
  };

  const run = async (
    action: Action,
    title: string,
    fn: () => Promise<RoutingFeedback | undefined>,
  ) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(action);
    setFeedbackState(null);
    try {
      const result = await fn();
      if (result) setFeedbackState({ action, feedback: result });
    } catch (cause) {
      setFeedbackState({ action, feedback: { kind: "error", title, cause } });
    } finally {
      locked.current = false;
      setBusy(null);
    }
  };

  return {
    items,
    setItems,
    active,
    draft,
    dirty,
    busy,
    feedback: feedbackState?.feedback ?? null,
    actionFeedback: feedbackState
      ? { ...feedbackState.feedback, action: feedbackState.action }
      : null,
    load,
    change,
    discard,
    adopt,
    run,
  };
}
