import { describe, expect, test, vi } from "bun:test";
import type { RequestContext } from "../../src/core/context";
import { HTTPError } from "../../src/lib/error";
import { makeNativeJsonStrategy } from "../../src/strategies/native-json";
import { makePassthroughStrategy } from "../../src/strategies/passthrough";
import { makeTranslatedStrategy } from "../../src/strategies/translated";

const ctx = { requestId: "req-1", anthropicBeta: null } as RequestContext;

describe("strategy edge cases", () => {
  test("makeNativeJsonStrategy exposes inert stream hooks and imageEdits error log", () => {
    const strategy = makeNativeJsonStrategy({
      name: "copilot-images",
      usageProtocol: "images",
      imageEdits: true,
      send: async () => ({
        status: 400,
        contentType: "application/json",
        text: "{}",
        data: {},
        failed: true,
      }),
    });
    expect(strategy.initStreamState({ model: "img" }, ctx)).toBeNull();
    expect(strategy.adaptChunk({} as never, null, ctx)).toEqual([]);
    expect(strategy.adaptStreamError(new Error("x"), null, ctx)).toEqual([]);
    expect(
      strategy.describeEndLog(
        {
          kind: "json",
          req: { model: "img" },
          resp: {
            status: 400,
            contentType: "application/json",
            text: "{}",
            data: {},
            failed: true,
          },
        },
        ctx,
      ),
    ).toMatchObject({ error: "Upstream returned an image edit error" });
  });

  test("makePassthroughStrategy handles copilot-native stream error and effort fallback", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(
        new HTTPError(
          "bad effort",
          400,
          JSON.stringify({
            error: {
              code: "invalid_reasoning_effort",
              message: 'effort "max" is not supported, supported values: [low, medium, high]',
            },
          }),
        ),
      )
      .mockResolvedValueOnce({
        id: "msg_1",
        model: "claude",
        content: [],
        usage: { input_tokens: 1, output_tokens: 1 },
      });

    const s = makePassthroughStrategy({
      name: "copilot-native",
      protocol: "anthropic",
      send,
      copilotModel: "claude",
    });
    const res = await s.dispatch({ model: "claude", output_config: { effort: "max" } }, ctx);
    expect(res.kind).toBe("json");
    expect(send).toHaveBeenCalledTimes(2);
    expect(
      s.adaptStreamError(new Error("boom"), s.initStreamState({ model: "claude" }, ctx), ctx),
    ).toEqual([
      {
        event: "error",
        data: JSON.stringify({
          type: "error",
          error: { type: "api_error", message: "Upstream stream error" },
        }),
      },
    ]);
  });

  test("makeTranslatedStrategy rejects gemini streaming mismatch and reads nested payload model", async () => {
    const s = makeTranslatedStrategy({
      name: "gemini-chat",
      mode: "gemini-to-chat",
      send: async () => ({ id: "chat_1", choices: [] }),
    });
    const up = s.prepare(
      { model: "g", stream: true, contents: [{ role: "user", parts: [{ text: "hi" }] }] },
      ctx,
    );
    await expect(s.dispatch(up, ctx)).rejects.toThrow(
      "does not match the requested streaming mode",
    );
    expect(
      s.describeEndLog(
        { kind: "error", req: { payload: { model: "nested-m" } }, err: new Error("x") },
        ctx,
      ),
    ).toMatchObject({
      model: "nested-m",
    });

    const st = s.initStreamState(up, ctx);
    const timeoutEvents = s.adaptStreamError(
      new DOMException("The operation timed out.", "TimeoutError"),
      st,
      ctx,
    );
    expect(JSON.parse(String(timeoutEvents[0]?.data))).toEqual({
      error: {
        code: 504,
        message: "Upstream stream timed out",
        status: "DEADLINE_EXCEEDED",
      },
    });
    const otherEvents = s.adaptStreamError(new Error("boom"), st, ctx);
    expect(JSON.parse(String(otherEvents[0]?.data))).toEqual({
      error: {
        code: 502,
        message: "Upstream Gemini conversion failed",
        status: "UNAVAILABLE",
      },
    });
  });
});
