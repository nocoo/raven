export const NEW_MODEL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function isNewModel(firstSeenAt: number | null | undefined, now: number): boolean {
  return (
    typeof firstSeenAt === "number" &&
    Number.isFinite(firstSeenAt) &&
    firstSeenAt > 0 &&
    now - firstSeenAt < NEW_MODEL_WINDOW_MS
  );
}
