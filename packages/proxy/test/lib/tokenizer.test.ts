import { describe, expect, test } from "bun:test";
import {
  collectMessageTexts,
  createWorkerTokenCounter,
  getTokenCount,
  getTokenizerFromModel,
  resolveWorkerCommand,
  stopTokenizerWorker,
} from "../../src/lib/tokenizer";
import {
  countBatchInProcess,
  processWorkerLine,
  runWorkerLines,
} from "../../src/lib/tokenizer-worker";
import type { Model } from "../../src/services/github";
import type { ChatCompletionsPayload } from "../../src/upstream/types";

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

  test("resolveWorkerCommand uses --tokenizer-worker in compiled AOT binaries and bun run otherwise", () => {
    expect(
      resolveWorkerCommand(
        "/app/tokenizer-worker.ts",
        "/usr/local/bin/bun",
        "file:///app/tokenizer.ts",
      ),
    ).toEqual(["/usr/local/bin/bun", "--smol", "run", "/app/tokenizer-worker.ts"]);
    expect(
      resolveWorkerCommand(
        "/$bunfs/root/tokenizer-worker.ts",
        "/app/raven",
        "file:///$bunfs/root/raven",
      ),
    ).toEqual(["/app/raven", "--tokenizer-worker"]);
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
    expect(collectMessageTexts([])).toEqual({ overhead: 0, texts: [] });
  });

  test("worker line processor handles batches, blanks, and malformed requests", async () => {
    expect(await processWorkerLine("   ")).toBeNull();
    expect(JSON.parse((await processWorkerLine("{bad"))!)).toMatchObject({ id: null });
    expect(JSON.parse((await processWorkerLine(JSON.stringify({ id: 7 })))!)).toEqual({
      id: 7,
      error: "Invalid tokenizer request",
    });

    const lines: string[] = [];
    await runWorkerLines(
      (async function* () {
        yield "";
        yield JSON.stringify({ id: 1, encoding: "o200k_base", texts: ["hello world", 123] });
      })(),
      (out) => lines.push(out),
    );
    expect(lines.length).toBe(1);
    const parsed = JSON.parse(lines[0]!) as { id: number; counts: number[] };
    expect(parsed.id).toBe(1);
    expect(parsed.counts).toEqual(await countBatchInProcess("o200k_base", ["hello world", "123"]));
    expect(await countBatchInProcess("o200k_base", [])).toEqual([]);
  });

  test("worker token counter spawns lazily, counts accurately, and evicts on idle", async () => {
    const counter = createWorkerTokenCounter({ idleMs: 250 });
    expect(counter.isRunning()).toBe(false);
    expect(await counter.countBatch("o200k_base", [])).toEqual([]);
    expect(counter.isRunning()).toBe(false);

    const texts = ["Hello Raven proxy", "Token counting in worker"];
    const counts = await counter.countBatch("o200k_base", texts);
    expect(counts).toEqual(await countBatchInProcess("o200k_base", texts));
    expect(counter.isRunning()).toBe(true);

    await new Promise((r) => setTimeout(r, 400));
    expect(counter.isRunning()).toBe(false);

    // Explicit stop cleans up running worker
    await counter.countBatch("cl100k_base", ["second batch"]);
    expect(counter.isRunning()).toBe(true);
    counter.stop();
    expect(counter.isRunning()).toBe(false);
    stopTokenizerWorker();
  });
});
