import { describe, expect, test } from "bun:test";
import { type NormalizedUsage, normalizeUsage } from "../../src/core/usage";

const total = (u: NormalizedUsage) =>
  (u.input_tokens ?? 0) +
  (u.cache_read_tokens ?? 0) +
  (u.cache_write_tokens ?? 0) +
  (u.output_tokens ?? 0);

describe("usage normalization", () => {
  test.each([
    [
      "openai",
      {
        prompt_tokens: 1000,
        completion_tokens: 100,
        prompt_tokens_details: { cached_tokens: 800 },
      },
    ],
    [
      "responses",
      {
        input_tokens: 1000,
        output_tokens: 100,
        input_tokens_details: { cached_tokens: 800 },
        output_tokens_details: { reasoning_tokens: 90 },
      },
    ],
    [
      "anthropic",
      {
        input_tokens: 200,
        cache_read_input_tokens: 800,
        cache_creation_input_tokens: 0,
        output_tokens: 100,
      },
    ],
  ] as const)("does not double count caches/reasoning for %s", (protocol, raw) => {
    const u = normalizeUsage(protocol, raw);
    expect(total(u)).toBe(1100);
    expect(u).toEqual({
      input_tokens: 200,
      cache_read_tokens: 800,
      cache_write_tokens: 0,
      output_tokens: 100,
      complete: true,
      usage_present: true,
    });
  });

  test("handles missing, zero, malformed, partial, cached-only, and invalid fields across protocols", () => {
    for (const protocol of ["openai", "anthropic", "responses", "embeddings"] as const) {
      expect(normalizeUsage(protocol, null)).toMatchObject({
        complete: false,
        usage_present: false,
        input_tokens: null,
      });
      const zero = normalizeUsage(protocol, {
        input_tokens: 0,
        output_tokens: 0,
        prompt_tokens: 0,
        completion_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      });
      expect(zero).toMatchObject({ complete: true, usage_present: true });
      expect(total(zero)).toBe(0);
    }
    for (const bad of [undefined, [], "invalid", 3]) {
      expect(normalizeUsage("openai", bad).usage_present).toBe(false);
    }
    expect(
      total(
        normalizeUsage("anthropic", {
          input_tokens: 100,
          cache_creation_input_tokens: 25,
          output_tokens: 10,
        }),
      ),
    ).toBe(135);
    expect(normalizeUsage("anthropic", { input_tokens: 10, output_tokens: 3 })).toMatchObject({
      cache_read_tokens: null,
      cache_write_tokens: null,
      complete: false,
    });
    expect(
      normalizeUsage("openai", {
        prompt_tokens: 20,
        completion_tokens: -1,
        prompt_tokens_details: { cached_tokens: "10" },
      }),
    ).toMatchObject({
      input_tokens: 20,
      cache_read_tokens: null,
      output_tokens: null,
      complete: false,
    });
    expect(
      normalizeUsage("responses", { input_tokens: Infinity, output_tokens: NaN }).complete,
    ).toBe(false);
    expect(
      normalizeUsage("anthropic", {
        input_tokens: 20,
        output_tokens: 2,
        cache_creation_input_tokens: -2,
      }).complete,
    ).toBe(false);
    expect(
      normalizeUsage("openai", {
        prompt_tokens: 10,
        completion_tokens: 2,
        prompt_tokens_details: { cached_tokens: 20 },
      }),
    ).toMatchObject({ input_tokens: 0, cache_read_tokens: 10, complete: false });
    expect(normalizeUsage("embeddings", { prompt_tokens: 8 })).toMatchObject({
      input_tokens: 8,
      output_tokens: 0,
      complete: true,
    });
    expect(normalizeUsage("systemone", { input_tokens: 4, output_tokens: 2 })).toMatchObject({
      input_tokens: 4,
      output_tokens: 2,
      complete: true,
    });
    expect(normalizeUsage("decisions", { prompt_tokens: 4, completion_tokens: 2 })).toMatchObject({
      input_tokens: 4,
      output_tokens: 2,
      complete: true,
    });

    for (const [p, raw] of [
      ["openai", { prompt_tokens_details: { cached_tokens: 800 }, completion_tokens: 100 }],
      ["responses", { input_tokens_details: { cached_tokens: 800 }, output_tokens: 100 }],
    ] as const) {
      const u = normalizeUsage(p, raw);
      expect(u).toMatchObject({
        input_tokens: null,
        cache_read_tokens: 800,
        cache_write_tokens: null,
        output_tokens: 100,
        complete: false,
      });
      expect(total(u)).toBe(900);
    }
  });
});
