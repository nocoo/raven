import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  refreshCatalog,
  restoreCopilotCatalog,
  startCopilotCatalogRefresh,
} from "../../src/composition/catalog";
import { COPILOT_UPSTREAM_ID } from "../../src/core/routing-types";
import * as catalogStore from "../../src/db/catalog";
import { replaceCatalog } from "../../src/db/catalog";
import { getProviderRecord } from "../../src/db/providers";
import * as bridge from "../../src/lib/socks5-bridge";
import { state } from "../../src/lib/state";
import { jsonResponse, routingHarness } from "../helpers/routing";

let h: ReturnType<typeof routingHarness>;
let saved: typeof state;
let network: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h = routingHarness();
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
  network.mockResolvedValueOnce(
    jsonResponse({ data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }] }),
  );
  await refreshCatalog(h.db, COPILOT_UPSTREAM_ID, 123);
  expect(state.models?.data[0]?.id).toBe("gpt-5.6-sol");

  // Concurrent refresh deduplication & manual_models preservation
  const up = h.upstream({
    base_url: "https://fixture.invalid///",
    format: "anthropic_messages",
    manual_models: ["manual"],
  });
  replaceCatalog(h.db, up.id, [{ id: "old" }], 1);
  let resolveReq!: (r: Response) => void;
  network.mockImplementationOnce(
    () =>
      new Promise<Response>((r) => {
        resolveReq = r;
      }),
  );
  const p1 = refreshCatalog(h.db, up.id, 2);
  const p2 = refreshCatalog(h.db, up.id, 3);
  expect(p1).toBe(p2);
  resolveReq(
    jsonResponse({
      data: [
        { id: "new", owner: "a" },
        { id: "new", owner: "b" },
      ],
    }),
  );
  await p1;
  expect(getProviderRecord(h.db, up.id)).toMatchObject({
    models: [{ id: "new", owner: "a" }],
    manual_models: ["manual"],
    last_refreshed_at: 2,
    last_refresh_error: null,
  });

  // Network failure -> later recovery with auth headers; missing upstream -> 404
  await expect(refreshCatalog(h.db, up.id)).rejects.toMatchObject({ status: 503 });
  network.mockResolvedValueOnce(jsonResponse({ data: [] }));
  await refreshCatalog(h.db, up.id);
  expect(network.mock.calls.at(-1)?.[0]).toBe("https://fixture.invalid/v1/models");
  expect(network.mock.calls.at(-1)?.[1]).toMatchObject({
    headers: { "x-api-key": "fixture-secret", Authorization: "Bearer fixture-secret" },
  });
  await expect(refreshCatalog(h.db, "missing")).rejects.toMatchObject({ status: 404 });
  restoreCopilotCatalog(h.reopen());
  expect(state.models?.data[0]?.id).toBe("gpt-5.6-sol");
});

test("preserves last good snapshot on bad payloads, persistence failures, and proxy-routed non-Error rejections", async () => {
  const up = h.upstream();
  replaceCatalog(h.db, up.id, [{ id: "old" }], 1);
  for (const [status, body] of [
    [401, { secret: "never-persist-fixture-secret" }],
    [200, { data: "invalid" }],
    [200, { data: [{ id: "" }] }],
    [200, { data: [null] }],
    [200, null],
  ] as const) {
    network.mockResolvedValueOnce(jsonResponse(body, status));
    await expect(refreshCatalog(h.db, up.id)).rejects.toMatchObject({
      type: "catalog_refresh_failed",
    });
    expect(getProviderRecord(h.db, up.id)).toMatchObject({
      models: [{ id: "old" }],
      last_refreshed_at: 1,
    });
    expect(getProviderRecord(h.db, up.id)?.last_refresh_error).not.toContain("never-persist");
  }

  vi.spyOn(catalogStore, "replaceCatalog").mockImplementationOnce(() => {
    throw new Error("db detail");
  });
  network.mockResolvedValueOnce(jsonResponse({ data: [{ id: "new" }] }));
  await expect(refreshCatalog(h.db, up.id)).rejects.toMatchObject({
    type: "catalog_refresh_failed",
    message: "Model refresh failed. Check the saved endpoint and credentials.",
  });
  expect(getProviderRecord(h.db, up.id)?.models).toEqual([{ id: "old" }]);

  vi.spyOn(bridge, "getProxyUrl").mockReturnValueOnce("http://127.0.0.1:65432");
  network.mockRejectedValueOnce(`net fail ${up.api_key}`);
  await expect(refreshCatalog(h.db, up.id)).rejects.toMatchObject({
    message: "Model discovery failed: net fail [REDACTED]",
    details: {
      operation: "model_discovery",
      method: "GET",
      url: "https://upstream.invalid/v1/models",
    },
  });
  expect(network).toHaveBeenLastCalledWith(
    "https://upstream.invalid/v1/models",
    expect.objectContaining({ proxy: "http://127.0.0.1:65432" }),
  );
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
