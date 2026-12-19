import { describe, expect, it } from "bun:test";
import { isNewModel, NEW_MODEL_WINDOW_MS } from "@/lib/model-new";

describe("isNewModel", () => {
  const now = 1_800_000_000_000;

  it("returns true for positive timestamps strictly inside the 7-day window", () => {
    expect(isNewModel(now, now)).toBe(true);
    expect(isNewModel(now - 1, now)).toBe(true);
    expect(isNewModel(now - NEW_MODEL_WINDOW_MS + 1, now)).toBe(true);
    expect(isNewModel(now + 1_000, now)).toBe(true);
  });

  it("returns false at or beyond the 7-day window, baseline 0, or non-finite values", () => {
    expect(isNewModel(now - NEW_MODEL_WINDOW_MS, now)).toBe(false);
    expect(isNewModel(now - NEW_MODEL_WINDOW_MS - 1, now)).toBe(false);
    expect(isNewModel(0, now)).toBe(false);
    expect(isNewModel(-1, now)).toBe(false);
    expect(isNewModel(null, now)).toBe(false);
    expect(isNewModel(undefined, now)).toBe(false);
    expect(isNewModel(Number.NaN, now)).toBe(false);
    expect(isNewModel(Number.POSITIVE_INFINITY, now)).toBe(false);
  });
});
