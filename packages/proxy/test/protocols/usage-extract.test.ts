import { describe, expect, test } from "bun:test";
import { createSseUsageExtractor, extractUsageFromJson } from "../../src/protocols/usage-extract";

describe("extractUsageFromJson", () => {
  test("extracts OpenAI chat usage with cached prompt tokens subtracted", () => {
    expect(
      extractUsageFromJson("openai", {
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 120,
          prompt_tokens_details: { cached_tokens: 800 },
        },
      }),
    ).toEqual({
      inputTokens: 200,
      outputTokens: 120,
      cacheReadTokens: 800,
    });

    expect(extractUsageFromJson("openai", { usage: { prompt_tokens: 50 } })).toEqual({
      inputTokens: 50,
      cacheReadTokens: 0,
    });
    expect(extractUsageFromJson("openai", { choices: [] })).toEqual({});
    expect(extractUsageFromJson("openai", null)).toEqual({});
  });

  test("extracts OpenAI responses usage from top-level or nested response object", () => {
    expect(
      extractUsageFromJson("responses", {
        usage: {
          input_tokens: 500,
          output_tokens: 80,
          input_tokens_details: { cached_tokens: 300 },
        },
      }),
    ).toEqual({
      inputTokens: 200,
      outputTokens: 80,
      cacheReadTokens: 300,
    });

    expect(
      extractUsageFromJson("responses", {
        response: {
          usage: { input_tokens: 40, output_tokens: 10 },
        },
      }),
    ).toEqual({
      inputTokens: 40,
      outputTokens: 10,
      cacheReadTokens: 0,
    });
  });

  test("extracts Anthropic messages usage including cache read and write tokens", () => {
    expect(
      extractUsageFromJson("anthropic", {
        usage: {
          input_tokens: 150,
          output_tokens: 90,
          cache_read_input_tokens: 1200,
          cache_creation_input_tokens: 400,
        },
      }),
    ).toEqual({
      inputTokens: 150,
      outputTokens: 90,
      cacheReadTokens: 1200,
      cacheWriteTokens: 400,
    });
  });

  test("extracts Gemini usageMetadata including thoughts and cached prompt tokens", () => {
    expect(
      extractUsageFromJson("gemini", {
        usageMetadata: {
          promptTokenCount: 2000,
          cachedContentTokenCount: 1500,
          candidatesTokenCount: 100,
          thoughtsTokenCount: 60,
        },
      }),
    ).toEqual({
      inputTokens: 500,
      outputTokens: 160,
      cacheReadTokens: 1500,
    });

    expect(extractUsageFromJson("gemini", { candidates: [] })).toEqual({});
  });
});

describe("createSseUsageExtractor", () => {
  test("extracts OpenAI SSE final usage chunk while skipping non-usage deltas and [DONE]", () => {
    const ext = createSseUsageExtractor("openai");
    ext.feedFrame('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n');
    ext.feedFrame(
      'data: {"choices":[],"usage":{"prompt_tokens":900,"completion_tokens":45,"prompt_tokens_details":{"cached_tokens":700}}}\n\n',
    );
    ext.feedFrame("data: [DONE]\n\n");
    expect(ext.result()).toEqual({
      inputTokens: 200,
      outputTokens: 45,
      cacheReadTokens: 700,
    });
  });

  test("merges Anthropic message_start and message_delta usage frames", () => {
    const ext = createSseUsageExtractor("anthropic");
    ext.feedFrame(
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":80,"cache_read_input_tokens":500,"cache_creation_input_tokens":100}}}\n\n',
    );
    ext.feedFrame('event: content_block_delta\ndata: {"type":"content_block_delta"}\n\n');
    ext.feedFrame(
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":64}}\n\n',
    );
    expect(ext.result()).toEqual({
      inputTokens: 80,
      outputTokens: 64,
      cacheReadTokens: 500,
      cacheWriteTokens: 100,
    });
  });

  test("extracts Responses SSE response.completed usage and ignores malformed frames", () => {
    const ext = createSseUsageExtractor("responses");
    ext.feedFrame('event: response.completed\ndata: {"usage": invalid-json}\n\n');
    ext.feedFrame("comment: usage without data\n\n");
    ext.feedFrame(
      'event: response.completed\r\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":300,"output_tokens":50,"input_tokens_details":{"cached_tokens":100}}}}\r\n\r\n',
    );
    expect(ext.result()).toEqual({
      inputTokens: 200,
      outputTokens: 50,
      cacheReadTokens: 100,
    });
  });

  test("extracts Gemini SSE usageMetadata across chunks", () => {
    const ext = createSseUsageExtractor("gemini");
    ext.feedFrame('data: {"candidates":[{"content":{"parts":[{"text":"hi"}]}}]}\n\n');
    ext.feedFrame(
      'data: {"usageMetadata":{"promptTokenCount":400,"cachedContentTokenCount":250,"candidatesTokenCount":30,"thoughtsTokenCount":20}}\n\n',
    );
    expect(ext.result()).toEqual({
      inputTokens: 150,
      outputTokens: 50,
      cacheReadTokens: 250,
    });
  });
});
