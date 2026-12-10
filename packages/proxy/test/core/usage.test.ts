import { describe, expect, test } from "vitest";
import {
  createUsageCollector,
  type NormalizedUsage,
  normalizeUsage,
  type UsageProtocol,
} from "../../src/core/usage";

const total = (u: NormalizedUsage) =>
  (u.input_tokens ?? 0) +
  (u.cache_read_tokens ?? 0) +
  (u.cache_write_tokens ?? 0) +
  (u.output_tokens ?? 0);

describe("quota usage normalization", () => {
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

describe("per-attempt usage collector", () => {
  test("collects OpenAI byte-by-byte CRLF, Anthropic start+delta, Responses terminals, and JSON bodies", () => {
    const oai = createUsageCollector("openai", true);
    for (const ch of ': hb\r\ndata: {"usage":{"prompt_tokens":20,"completion_tokens":2}}\r\n\r\ndata:{"usage":{"prompt_tokens":20,"completion_tokens":9}}\ndata: \n\ndata: [DONE]') {
      oai.push(ch);
    }
    expect(total(oai.finish(true))).toBe(29);

    const ant = createUsageCollector("anthropic", true);
    ant.push(
      'data: {"message":{"usage":{"input_tokens":10,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":0}}}\r\r',
    );
    ant.push('data: {"usage":{"output_tokens":6}}\n\ndata: {"type":"message_stop"}\n\n');
    expect(ant.finish(true)).toMatchObject({ input_tokens: 10, output_tokens: 6, complete: true });

    for (const type of ["response.completed", "response.incomplete", "response.failed"]) {
      const c1 = createUsageCollector("responses", true);
      c1.push(
        `event: ${type}\ndata: ${JSON.stringify({ type, response: { usage: { input_tokens: 15, output_tokens: 3 } } })}\n\n`,
      );
      expect(c1.finish(true)).toMatchObject({ input_tokens: 15, output_tokens: 3, complete: true });

      const c2 = createUsageCollector("responses", true);
      c2.push(
        `event: ${type}\ndata: {"response":{"usage":{"input_tokens":15,"output_tokens":3}}}\n\n`,
      );
      expect(c2.finish(false)).toMatchObject({
        input_tokens: 15,
        output_tokens: 3,
        complete: true,
      });
    }

    const reset = createUsageCollector("responses", true);
    reset.push(
      'event: response.completed\n\ndata: {"response":{"usage":{"input_tokens":15,"output_tokens":3}}}\n\n',
    );
    expect(reset.finish(true).complete).toBe(false);

    for (const completed of [false, true]) {
      const inc = createUsageCollector("openai", true);
      inc.push('data: {"usage":{"prompt_tokens":1,"completion_tokens":2}}\n\n');
      expect(inc.finish(completed)).toMatchObject({
        input_tokens: 1,
        output_tokens: 2,
        complete: false,
      });
    }

    for (const protocol of ["openai", "responses", "anthropic", "embeddings"] as UsageProtocol[]) {
      const jc = createUsageCollector(protocol, false);
      const raw = JSON.stringify({
        usage: {
          prompt_tokens: 1,
          input_tokens: 1,
          completion_tokens: 2,
          output_tokens: 2,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      });
      jc.push(raw.slice(0, 7));
      jc.push(raw.slice(7));
      expect(jc.finish(true).complete).toBe(true);
    }

    const malformed = createUsageCollector("openai", true);
    malformed.push('data: broken\n\ndata: null\n\ndata: {"choices":[]}\n\ndata: [DONE]\n\n');
    expect(malformed.finish(true)).toMatchObject({ usage_present: false, complete: false });

    const empty = createUsageCollector("openai", false);
    empty.push('{"usage":{}}');
    expect(empty.finish(false)).toMatchObject({ usage_present: true, complete: false });
  });
});
