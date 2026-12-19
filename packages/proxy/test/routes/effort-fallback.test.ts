import { describe, expect, test } from "bun:test";
import type { AnthropicMessagesPayload } from "../../src/protocols/anthropic/types";
import {
  adjustEffortInPayload,
  isValidEffort,
  logEffortFallback,
  parseReasoningEffortError,
  pickSupportedEffort,
} from "../../src/strategies/support/effort-fallback";
import type { LogEvent } from "../../src/util/logger";
import { logEmitter } from "../../src/util/logger";

describe("effort-fallback", () => {
  test("isValidEffort & pickSupportedEffort", () => {
    for (const v of ["max", "xhigh", "high", "medium", "low"]) expect(isValidEffort(v)).toBe(true);
    for (const v of ["invalid", "", null, undefined, 123, {}]) expect(isValidEffort(v)).toBe(false);

    expect(pickSupportedEffort("high", ["high", "medium", "low"])).toBe("high");
    expect(pickSupportedEffort("max", ["medium"])).toBe("medium");
    expect(pickSupportedEffort("xhigh", ["high", "low"])).toBe("high");
    expect(pickSupportedEffort("high", ["low"])).toBe("low");
    expect(pickSupportedEffort("low", [])).toBeNull();
    expect(pickSupportedEffort("low", ["max", "xhigh", "high"])).toBeNull();
    expect(
      pickSupportedEffort("future" as Parameters<typeof pickSupportedEffort>[0], ["high"]),
    ).toBeNull();
  });

  test("parseReasoningEffortError, adjustEffortInPayload & logEffortFallback", () => {
    expect(
      parseReasoningEffortError({
        error: {
          code: "invalid_reasoning_effort",
          message:
            'output_config.effort "max" is not supported by model x; supported values: [future, high, medium]',
        },
      }),
    ).toEqual({ requestedEffort: "max", supportedEfforts: ["high", "medium"] });
    expect(
      parseReasoningEffortError({
        error: {
          code: "invalid_reasoning_effort",
          message: 'output_config.effort "max" is not supported by model x; supported values: []',
        },
      }),
    ).toEqual({ requestedEffort: "max", supportedEfforts: [] });

    for (const bad of [
      null,
      {},
      { error: null },
      { error: { code: "other", message: "x" } },
      { error: { code: "invalid_reasoning_effort", message: 42 } },
      { error: { code: "invalid_reasoning_effort", message: "malformed" } },
      {
        error: {
          code: "invalid_reasoning_effort",
          message: 'effort "future" is not supported; supported values: [high]',
        },
      },
    ]) {
      expect(parseReasoningEffortError(bad)).toBeNull();
    }

    const base = {
      model: "claude-opus-4.7",
      messages: [{ role: "user", content: "hello" }],
      max_tokens: 4096,
      output_config: { effort: "max", other: "value" },
    } as unknown as AnthropicMessagesPayload;
    const adjusted = adjustEffortInPayload(base, "medium");
    expect<unknown>(adjusted.output_config).toEqual({ effort: "medium", other: "value" });
    expect(base.output_config?.effort).toBe("max");
    expect(adjustEffortInPayload(base, null).output_config).toBeUndefined();

    const events: LogEvent[] = [];
    const listener = (e: LogEvent) => events.push(e);
    logEmitter.on("log", listener);
    try {
      logEffortFallback("fixture-effort", "fixture-model", "max", null);
      expect(events[0]?.msg).toContain("removed");
      expect(events[0]?.data).toMatchObject({
        model: "fixture-model",
        originalEffort: "max",
        fallbackEffort: null,
      });
    } finally {
      logEmitter.off("log", listener);
    }
  });
});
