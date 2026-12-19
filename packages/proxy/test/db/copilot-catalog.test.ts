import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import {
  enrichCopilotModelsWithFirstSeen,
  getCopilotCatalog,
  getCopilotModelFirstSeen,
  projectCopilotModels,
  recordCopilotCatalogError,
  replaceCopilotCatalog,
} from "../../src/db/copilot-catalog";
import { setSetting } from "../../src/db/settings";
import { dbFixture, NOW } from "../helpers/proxy-harness";

let fixture: ReturnType<typeof dbFixture>;
let db: Database;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fixture = dbFixture();
  db = fixture.db;
});

afterEach(() => {
  fixture.close();
  vi.useRealTimers();
});

describe("durable Copilot model catalog", () => {
  test("persists fetched metadata across reopen, deduplicates IDs, and projects enriched metadata without auto", () => {
    expect(getCopilotCatalog(db)).toEqual({
      models: [],
      last_refreshed_at: null,
      last_refresh_error: null,
    });
    expect(projectCopilotModels(db)).toEqual([]);

    replaceCopilotCatalog(db, [
      {
        id: "claude-opus-5.5",
        name: "Claude Opus 5.5",
        vendor: "anthropic",
        supported_endpoints: ["/v1/messages"],
        capabilities: {
          type: "chat",
          limits: {
            max_context_window_tokens: 200000,
            max_prompt_tokens: 180000,
            max_output_tokens: 16384,
          },
          supports: {
            vision: true,
            tool_calls: true,
            reasoning_effort: ["low", "medium", "high"],
          },
        },
      },
      { id: "fetched" },
      { id: "fetched", label: "latest declaration" },
    ]);

    db = fixture.reopen();
    const snap = getCopilotCatalog(db);
    expect(snap.last_refreshed_at).toBe(NOW);
    expect(snap.last_refresh_error).toBeNull();
    expect(snap.models.map((m) => m.id)).toEqual(["claude-opus-5.5", "fetched"]);

    const projected = projectCopilotModels(db);
    expect(projected.find((m) => m.id === "auto")).toBeUndefined();
    expect(projected[0]).toMatchObject({
      id: "claude-opus-5.5",
      display_name: "Claude Opus 5.5",
      context_length: 200000,
      context_window: 200000,
      max_input_tokens: 180000,
      max_output_tokens: 16384,
      modalities: { input: ["text", "image"] },
      tool_call: true,
      reasoning: true,
      reasoning_levels: ["low", "medium", "high"],
      supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }],
      object: "model",
      owned_by: "anthropic",
    });
    expect(projected[1]).toMatchObject({
      id: "fetched",
      object: "model",
      owned_by: "GitHub Copilot",
    });
  });

  test("failed refresh retains the last good snapshot and timestamp while sanitizing errors", () => {
    replaceCopilotCatalog(db, [{ id: "good" }]);
    for (const error of [
      new Error("HTTP 401 fixture-only-credential Bearer confidential"),
      "status: 403 token=secret",
      { dangerous: "body" },
    ]) {
      recordCopilotCatalogError(db, error);
      const saved = getCopilotCatalog(db);
      expect(saved.models).toEqual([{ id: "good" }]);
      expect(saved.last_refreshed_at).toBe(NOW);
      expect(saved.last_refresh_error).toMatch(/^Model catalog refresh failed/);
      expect(saved.last_refresh_error).not.toContain("secret");
      expect(saved.last_refresh_error).not.toContain("credential");
    }
    db = fixture.reopen();
    expect(getCopilotCatalog(db).last_refresh_error).toBe("Model catalog refresh failed");
    replaceCopilotCatalog(db, [], NOW + 10);
    expect(getCopilotCatalog(db)).toEqual({
      models: [],
      last_refreshed_at: NOW + 10,
      last_refresh_error: null,
    });
  });

  test("handles invalid snapshots and malformed persisted settings gracefully", () => {
    replaceCopilotCatalog(db, [{ id: "good" }]);
    for (const invalid of [null, [null], [{ id: " " }], [{ id: 1 }]]) {
      expect(() => replaceCopilotCatalog(db, invalid as never)).toThrow();
    }
    expect(getCopilotCatalog(db).models).toEqual([{ id: "good" }]);

    setSetting(db, "copilot_catalog", "{bad-json");
    setSetting(db, "copilot_catalog_refreshed_at", "not-a-number");
    expect(getCopilotCatalog(db)).toMatchObject({
      models: [],
      last_refreshed_at: null,
    });
  });

  test("tracks first-seen timestamps across refreshes with baseline suppression and upgrade recovery", () => {
    // Empty initial snapshot does not lock baseline prematurely
    replaceCopilotCatalog(db, [], NOW);
    expect(getCopilotModelFirstSeen(db)).toEqual({});

    // First non-empty snapshot seeds baseline models with 0 (not new)
    replaceCopilotCatalog(db, [{ id: "base-a" }, { id: "base-b" }], NOW + 100);
    expect(getCopilotModelFirstSeen(db)).toEqual({ "base-a": 0, "base-b": 0 });
    expect(
      enrichCopilotModelsWithFirstSeen(db, [
        { id: "base-a", first_seen_at: 999999 },
        { id: "base-b" },
      ]),
    ).toEqual([{ id: "base-a" }, { id: "base-b" }]);

    // Subsequent refresh records discovery time only for brand new models
    const tNew = NOW + 5000;
    replaceCopilotCatalog(db, [{ id: "base-a" }, { id: "new-m1" }], tNew);
    expect(getCopilotModelFirstSeen(db)).toEqual({
      "base-a": 0,
      "base-b": 0,
      "new-m1": tNew,
    });
    expect(enrichCopilotModelsWithFirstSeen(db, getCopilotCatalog(db).models)).toEqual([
      { id: "base-a" },
      { id: "new-m1", first_seen_at: tNew },
    ]);

    // Existing timestamp is never overwritten; vanished baseline model reappearing stays baseline
    replaceCopilotCatalog(db, [{ id: "base-a" }, { id: "base-b" }, { id: "new-m1" }], NOW + 9000);
    expect(getCopilotModelFirstSeen(db)).toEqual({
      "base-a": 0,
      "base-b": 0,
      "new-m1": tNew,
    });
    // Client-facing projectCopilotModels stays clean without first_seen_at
    expect(projectCopilotModels(db).every((m) => !("first_seen_at" in m))).toBe(true);

    // Upgrade recovery: missing or malformed first_seen map treats prior catalog as baseline
    setSetting(db, "copilot_catalog_first_seen", "{corrupt");
    replaceCopilotCatalog(
      db,
      [{ id: "base-a" }, { id: "base-b" }, { id: "upgraded-new" }],
      NOW + 20_000,
    );
    expect(getCopilotModelFirstSeen(db)).toEqual({
      "base-a": 0,
      "base-b": 0,
      "new-m1": 0,
      "upgraded-new": NOW + 20_000,
    });

    // Reopen persistence check
    db = fixture.reopen();
    expect(getCopilotModelFirstSeen(db)["upgraded-new"]).toBe(NOW + 20_000);

    // Non-object first_seen map is ignored cleanly
    setSetting(db, "copilot_catalog_first_seen", '["invalid"]');
    expect(getCopilotModelFirstSeen(db)).toEqual({});
  });
});
