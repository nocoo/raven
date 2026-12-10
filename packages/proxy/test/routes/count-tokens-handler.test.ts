import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { state } from "../../src/lib/state";
import { handleCountTokens } from "../../src/routes/messages/count-tokens-handler";
import type { Model, ModelsResponse } from "../../src/services/github";
import { installTestRouting, routingHarness } from "../helpers/routing";

const makeModel = (overrides: Partial<Model> = {}): Model => ({
  id: "claude-sonnet-4",
  name: "Claude Sonnet 4",
  object: "model",
  vendor: "anthropic",
  version: "20250514",
  preview: false,
  model_picker_enabled: true,
  policy: null,
  capabilities: {
    family: "claude-sonnet-4",
    object: "model_capabilities",
    type: "chat",
    tokenizer: "o200k_base",
    limits: {
      max_context_window_tokens: 200000,
      max_output_tokens: 16384,
      max_prompt_tokens: null,
      max_inputs: null,
    },
    supports: { tool_calls: true, parallel_tool_calls: true, dimensions: null },
  },
  ...overrides,
});

const savedModels = state.models;
let harness: ReturnType<typeof routingHarness>;
const fetcher = vi.fn<typeof fetch>();

const post = (body: unknown, headers?: Record<string, string>) => {
  const app = new Hono();
  installTestRouting(app, harness.db);
  app.post("/count_tokens", handleCountTokens);
  return app.request(
    new Request("http://localhost/count_tokens", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
};

beforeEach(() => {
  harness = routingHarness();
  fetcher.mockReset().mockRejectedValue(new Error("No network during token estimation"));
  vi.stubGlobal("fetch", fetcher);
  const base = makeModel();
  state.models = {
    object: "list",
    data: [
      base,
      makeModel({
        id: "grok-2",
        name: "Grok 2",
        vendor: "xai",
        capabilities: { ...base.capabilities, family: "grok-2" },
      }),
    ],
  } as ModelsResponse;
  harness.copilot(state.models.data.map((e) => ({ ...e })));
});

afterEach(() => {
  state.models = savedModels ?? null;
  expect(fetcher).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  harness.close();
});

describe("handleCountTokens", () => {
  test("estimates claude/grok/unknown models, tool overheads, MCP beta bypass, and rejects malformed JSON", async () => {
    const base = { max_tokens: 4096, messages: [{ role: "user", content: "Hello" }] };
    const claudePlain = (await (await post({ ...base, model: "claude-sonnet-4-20250514" })).json())
      .input_tokens;
    const claudeTools = (
      await (
        await post({
          ...base,
          model: "claude-sonnet-4-20250514",
          tools: [
            { name: "get_weather", description: "Get weather", input_schema: { type: "object" } },
          ],
        })
      ).json()
    ).input_tokens;
    expect(claudePlain).toBeGreaterThan(0);
    expect(claudeTools).toBeGreaterThan(claudePlain);

    expect((await (await post({ ...base, model: "unknown-model-xyz" })).json()).input_tokens).toBe(
      1,
    );

    const grokPlain = (await (await post({ ...base, model: "grok-2" })).json()).input_tokens;
    const grokTools = (
      await (
        await post({
          ...base,
          model: "grok-2",
          tools: [{ name: "search", description: "Search", input_schema: { type: "object" } }],
        })
      ).json()
    ).input_tokens;
    expect(grokTools).toBeGreaterThan(grokPlain);

    const mcpBody = {
      ...base,
      model: "claude-sonnet-4-20250514",
      tools: [{ name: "mcp__server__tool", description: "MCP", input_schema: { type: "object" } }],
    };
    const mcpWithBeta = (
      await (await post(mcpBody, { "anthropic-beta": "claude-code-2025" })).json()
    ).input_tokens;
    const mcpWithoutBeta = (await (await post(mcpBody)).json()).input_tokens;
    expect(mcpWithoutBeta).toBeGreaterThan(mcpWithBeta);

    const bad = await post("invalid{{{");
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.type).toBe("invalid_request_error");
  });
});
