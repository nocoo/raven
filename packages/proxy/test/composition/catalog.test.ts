import { afterEach, beforeEach, expect, test, vi } from "bun:test";
import {
  refreshCopilotCatalog,
  restoreCopilotCatalog,
  startCopilotCatalogRefresh,
} from "../../src/composition/catalog";
import * as catalogStore from "../../src/db/copilot-catalog";
import { getCopilotCatalog, replaceCopilotCatalog } from "../../src/db/copilot-catalog";
import { state } from "../../src/lib/state";
import { jsonResponse, proxyHarness } from "../helpers/proxy-harness";

let h: ReturnType<typeof proxyHarness>;
let saved: typeof state;
let network: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h = proxyHarness();
  saved = { ...state };
  state.copilotToken = "fixture-copilot-token";
  network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network call"));
});

afterEach(() => {
  h.close();
  Object.assign(state, saved);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("restores Copilot snapshots, deduplicates concurrent refreshes, and recovers from errors", async () => {
  restoreCopilotCatalog(h.db);
  expect(state.models).toBeNull();

  let resolveReq!: (r: Response) => void;
  network.mockImplementationOnce(
    () =>
      new Promise<Response>((r) => {
        resolveReq = r;
      }),
  );
  const p1 = refreshCopilotCatalog(h.db, 123);
  const p2 = refreshCopilotCatalog(h.db, 456);
  expect(p1).toBe(p2);
  resolveReq(
    jsonResponse({
      data: [
        { id: "gpt-5.6-sol", supported_endpoints: ["/responses"], owner: "a" },
        { id: "gpt-5.6-sol", supported_endpoints: ["/responses"], owner: "b" },
      ],
    }),
  );
  await p1;
  expect(state.models?.data[0]?.id).toBe("gpt-5.6-sol");
  expect(getCopilotCatalog(h.db)).toMatchObject({
    models: [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"], owner: "a" }],
    last_refreshed_at: 123,
    last_refresh_error: null,
  });

  await expect(refreshCopilotCatalog(h.db)).rejects.toMatchObject({ status: 503 });
  network.mockResolvedValueOnce(jsonResponse({ data: [] }));
  await refreshCopilotCatalog(h.db, 999);
  expect(getCopilotCatalog(h.db)).toMatchObject({
    models: [],
    last_refreshed_at: 999,
    last_refresh_error: null,
  });

  replaceCopilotCatalog(h.db, [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }], 1000);
  restoreCopilotCatalog(h.reopen());
  expect(state.models?.data[0]?.id).toBe("gpt-5.6-sol");
});

test("preserves last good snapshot on bad payloads and persistence failures", async () => {
  replaceCopilotCatalog(h.db, [{ id: "old" }], 1);
  for (const [status, body] of [
    [401, { secret: "never-persist-fixture-secret" }],
    [200, { data: "invalid" }],
    [200, { data: [{ id: "" }] }],
    [200, { data: [null] }],
    [200, null],
  ] as const) {
    network.mockResolvedValueOnce(jsonResponse(body, status));
    await expect(refreshCopilotCatalog(h.db)).rejects.toMatchObject({
      type: "catalog_refresh_failed",
    });
    expect(getCopilotCatalog(h.db)).toMatchObject({
      models: [{ id: "old" }],
      last_refreshed_at: 1,
    });
    expect(getCopilotCatalog(h.db).last_refresh_error).not.toContain("never-persist");
  }

  vi.spyOn(catalogStore, "replaceCopilotCatalog").mockImplementationOnce(() => {
    throw new Error("db detail");
  });
  network.mockResolvedValueOnce(jsonResponse({ data: [{ id: "new" }] }));
  await expect(refreshCopilotCatalog(h.db)).rejects.toMatchObject({
    type: "catalog_refresh_failed",
    message: "Copilot model catalog refresh failed",
  });
  expect(getCopilotCatalog(h.db).models).toEqual([{ id: "old" }]);
});

test("Copilot refresh timer runs asynchronously, never overlaps in-progress runs, and stops cleanly", async () => {
  vi.useFakeTimers();
  network.mockRejectedValueOnce(new Error("outage"));
  const stop = startCopilotCatalogRefresh(h.db);
  expect(network).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);
  expect(network).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000 - 1);
  expect(network).toHaveBeenCalledTimes(1);
  network.mockResolvedValue(jsonResponse({ data: [] }));
  await vi.advanceTimersByTimeAsync(1);
  expect(network).toHaveBeenCalledTimes(2);
  stop();
  await vi.advanceTimersByTimeAsync(1000);
  expect(network).toHaveBeenCalledTimes(2);

  let finish!: (r: Response) => void;
  network.mockImplementationOnce(
    () =>
      new Promise<Response>((r) => {
        finish = r;
      }),
  );
  const stop2 = startCopilotCatalogRefresh(h.db, 1000);
  await vi.advanceTimersByTimeAsync(3000);
  expect(network).toHaveBeenCalledTimes(3);
  stop2();
  finish(jsonResponse({ data: [] }));
  await vi.advanceTimersByTimeAsync(0);
});
