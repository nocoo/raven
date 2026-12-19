import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { state } from "../../src/lib/state";
import { type LogEvent, logEmitter } from "../../src/util/logger";
import { jsonResponse, NOW, proxyHarness } from "../helpers/proxy-harness";

let h: ReturnType<typeof proxyHarness>;
let saved: typeof state;
let events: LogEvent[];
const listen = (event: LogEvent) => events.push(event);
const fetcher = vi.fn<typeof fetch>();
const embedding = {
  object: "list",
  data: [{ object: "embedding", embedding: [0.1, 0.2], index: 0 }],
  model: "embedding-model",
  usage: { prompt_tokens: 5, total_tokens: 5 },
};

beforeEach(() => {
  h = proxyHarness();
  saved = { ...state };
  state.copilotToken = "fixture-token";
  events = [];
  logEmitter.on("log", listen);
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  fetcher.mockReset().mockResolvedValue(jsonResponse(embedding));
  vi.stubGlobal("fetch", fetcher);
});

afterEach(() => {
  logEmitter.off("log", listen);
  Object.assign(state, saved);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  h.close();
});

describe("Copilot embeddings", () => {
  test("an explicit model forwards directly to Copilot /embeddings and logs success", async () => {
    const response = await h.request("/v1/embeddings", {
      model: "Unknown.Raw-ID",
      input: "hello",
      dimensions: 2,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(embedding);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0]![0])).toMatch(/\/embeddings$/);
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toMatchObject({
      model: "Unknown.Raw-ID",
      dimensions: 2,
    });
    expect(events.filter((event) => event.type === "request_end")).toHaveLength(1);
    expect(events.at(-1)!.data).toMatchObject({
      model: "Unknown.Raw-ID",
      upstream: "copilot",
      upstreamFormat: "openai",
    });
  });

  test.each(["{", "null", "{}", '{"model":" "}'])(
    "rejects invalid input %s without network",
    async (body) => {
      const response = await h.app.request("/v1/embeddings", {
        method: "POST",
        headers: { authorization: "Bearer fixture-client", "content-type": "application/json" },
        body,
      });
      expect(response.status).toBe(400);
      expect(fetcher).not.toHaveBeenCalled();
      expect(events.filter((event) => event.type === "request_end")).toHaveLength(1);
    },
  );

  test("preserves a dispatch failure and logs once", async () => {
    fetcher.mockRejectedValueOnce(new Error("upstream failed"));
    expect((await h.request("/v1/embeddings", { model: "explicit", input: "hello" })).status).toBe(
      500,
    );
    expect(fetcher).toHaveBeenCalledOnce();
    expect(events.filter((event) => event.type === "request_end")).toHaveLength(1);
  });
});
