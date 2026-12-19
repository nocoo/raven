import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { state } from "../../src/lib/state";
import { translateModelName } from "../../src/protocols/anthropic/preprocess";
import {
  chatResponse,
  jsonResponse,
  messageResponse,
  proxyHarness,
  responsesResponse,
} from "../helpers/proxy-harness";

const raw = "claude-opus-4-6-20250820";
const canonical = "claude-opus-4.6";
let h: ReturnType<typeof proxyHarness>;
let saved: typeof state;
const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  h = proxyHarness();
  saved = { ...state };
  Object.assign(state, {
    copilotToken: "fixture-token",
    rateLimitSeconds: null,
    stWebSearchEnabled: false,
  });
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
});

afterEach(() => {
  Object.assign(state, saved);
  vi.unstubAllGlobals();
  h.close();
});

describe("Copilot model normalization", () => {
  test("the established dated Copilot alias is preserved", () => {
    expect(translateModelName(raw, null)).toBe(canonical);
  });

  test.each(["/v1/messages", "/chat/completions", "/responses"])(
    "Copilot translates the dated alias before selecting %s",
    async (endpoint) => {
      h.copilot([{ id: canonical, supported_endpoints: [endpoint] }]);
      const response =
        endpoint === "/v1/messages"
          ? messageResponse(canonical)
          : endpoint === "/responses"
            ? responsesResponse(canonical)
            : chatResponse(canonical);
      fetcher.mockResolvedValueOnce(jsonResponse(response));
      expect(
        (
          await h.request("/v1/messages", {
            model: raw,
            max_tokens: 32,
            messages: [{ role: "user", content: "hello" }],
          })
        ).status,
      ).toBe(200);
      expect(String(fetcher.mock.calls[0]![0])).toBe(`https://api.githubcopilot.com${endpoint}`);
      expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body)).model).toBe(canonical);
    },
  );
});
