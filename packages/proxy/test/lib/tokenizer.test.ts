import { describe, expect, test } from "vitest";
import { getTokenCount, getTokenizerFromModel } from "../../src/lib/tokenizer";
import type { Model } from "../../src/services/github";
import type { ChatCompletionsPayload } from "../../src/upstream/copilot-openai";

const makeModel = (tokenizer = "o200k_base", id = "gpt-4o"): Model => ({
  id,
  name: id,
  object: "model",
  vendor: "openai",
  version: "1",
  preview: false,
  model_picker_enabled: true,
  policy: null,
  capabilities: {
    family: id,
    object: "model_capabilities",
    tokenizer,
    type: "chat",
    limits: {
      max_context_window_tokens: 128000,
      max_output_tokens: 4096,
      max_prompt_tokens: null,
      max_inputs: null,
    },
    supports: { tool_calls: true, parallel_tool_calls: true, dimensions: false },
  },
});

describe("tokenizer", () => {
  test("getTokenizerFromModel returns configured tokenizer or defaults to o200k_base", () => {
    expect(getTokenizerFromModel(makeModel("cl100k_base"))).toBe("cl100k_base");
    expect(getTokenizerFromModel(makeModel(""))).toBe("o200k_base");
  });

  test("counts input and output messages, name, image parts, tool_calls, and tools", async () => {
    const payload: ChatCompletionsPayload = {
      model: "gpt-4o",
      messages: [
        { role: "system", content: "You are concise.", name: "sys" },
        {
          role: "user",
          content: [
            { type: "text", text: "Describe this image." },
            { type: "image_url", image_url: { url: "https://example.com/a.png" } },
          ],
        },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c1", type: "function", function: { name: "search", arguments: '{"q":"hi"}' } },
          ],
        },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "search",
            description: "Search docs.",
            parameters: { type: "object", properties: { q: { type: "string" } } },
          },
        },
      ],
    };

    const withTools = await getTokenCount(payload, makeModel("cl100k_base"));
    const withoutTools = await getTokenCount({ ...payload, tools: null }, makeModel("unknown_enc"));
    expect(withTools.input).toBeGreaterThan(withoutTools.input);
    expect(withTools.output).toBeGreaterThan(0);

    const empty = await getTokenCount({ model: "gpt-4o", messages: [] }, makeModel());
    expect(empty).toEqual({ input: 0, output: 0 });
  });
});
