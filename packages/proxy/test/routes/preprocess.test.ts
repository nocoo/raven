import { describe, expect, test } from "bun:test";
import {
  ALLOWED_BETAS,
  detectServerTools,
  filterAnthropicBeta,
  preprocessPayload,
  resolveAgainstCatalog,
  sanitizePayload,
  translateModelName,
} from "../../src/protocols/anthropic/preprocess";
import type { AnthropicMessagesPayload } from "../../src/protocols/anthropic/types";

const makeRequest = (
  overrides: Partial<AnthropicMessagesPayload> = {},
): AnthropicMessagesPayload => ({
  model: "claude-sonnet-4-20250514",
  max_tokens: 4096,
  messages: [{ role: "user", content: "hello" }],
  system: null,
  metadata: null,
  stop_sequences: null,
  stream: null,
  temperature: null,
  top_p: null,
  top_k: null,
  tools: null,
  tool_choice: null,
  thinking: null,
  service_tier: null,
  ...overrides,
});

describe("anthropic preprocess", () => {
  test.each([
    ["claude-opus-4-6-20250820", null, "claude-opus-4.6"],
    ["claude-sonnet-4-5-20250514", null, "claude-sonnet-4.5"],
    ["claude-haiku-4-5-20251001", null, "claude-haiku-4.5"],
    ["claude-opus-4-6", null, "claude-opus-4.6"],
    ["claude-sonnet-4-20250514", null, "claude-sonnet-4"],
    ["claude-sonnet-4", null, "claude-sonnet-4"],
    ["claude-opus-4-6-1m-20250820", null, "claude-opus-4.6-1m"],
    ["claude-opus-4-6[1m]", null, "claude-opus-4.6-1m"],
    ["claude-opus-4-6-fast", null, "claude-opus-4.6-fast"],
    ["claude-opus-4-6[fast]", null, "claude-opus-4.6-fast"],
    ["claude-opus-4-6", "context-1m-2025-01-01", "claude-opus-4.6-1m"],
    ["claude-opus-4-6", "fast-mode-2025-01-01", "claude-opus-4.6-fast"],
    ["claude-opus-4-6-fast", "context-1m-2025-01-01", "claude-opus-4.6-fast"],
    ["claude-opus-4-6", "context-1m-2025-01-01,fast-mode-2025-01-01", "claude-opus-4.6-1m"],
    ["gpt-4", null, "gpt-4"],
    ["claude-opus-4.6", null, "claude-opus-4.6"],
    ["grok-3", null, "grok-3"],
  ] as const)("translateModelName(%s, %s) -> %s", (model, beta, expected) => {
    expect(translateModelName(model, beta)).toBe(expected);
  });

  test("filterAnthropicBeta filters against ALLOWED_BETAS", () => {
    expect(ALLOWED_BETAS.has("interleaved-thinking-2025-05-14")).toBe(true);
    expect(ALLOWED_BETAS.has("advanced-tool-use-2025-11-20")).toBe(true);
    expect(ALLOWED_BETAS.has("context-management-2025-06-27")).toBe(false);
    expect(filterAnthropicBeta(null)).toBeNull();
    expect(filterAnthropicBeta(undefined)).toBeNull();
    expect(filterAnthropicBeta("")).toBeNull();
    expect(filterAnthropicBeta("context-1m-2025-01-01")).toBeNull();
    expect(
      filterAnthropicBeta(
        " context-1m-2025-01-01 , interleaved-thinking-2025-05-14 , advanced-tool-use-2025-11-20 ",
      ),
    ).toBe("interleaved-thinking-2025-05-14,advanced-tool-use-2025-11-20");
  });

  test("sanitizePayload strips service_tier, context_management, and opus-4.5 thinking blocks immutably", () => {
    const withExtra = {
      ...makeRequest({ model: "claude-opus-4-5-20250514", service_tier: "auto", temperature: 0.5 }),
      context_management: { type: "ephemeral" },
      messages: [
        { role: "user" as const, content: "hello" },
        {
          role: "assistant" as const,
          content: [
            { type: "thinking" as const, thinking: "hmm", signature: "sig" },
            { type: "text" as const, text: "Hello!" },
          ],
        },
      ],
    } as AnthropicMessagesPayload & { context_management: { type: string } };
    const clean = sanitizePayload(withExtra);
    expect(clean.service_tier).toBeUndefined();
    expect("context_management" in (clean as unknown as Record<string, unknown>)).toBe(false);
    expect(clean.temperature).toBe(0.5);
    expect(clean.messages[1]!.content).toEqual([{ type: "text", text: "Hello!" }]);
    expect(withExtra.service_tier).toBe("auto");

    // Dot notation opus-4.5 strips thinking; sonnet preserves thinking; string content preserved
    const dot = sanitizePayload(
      makeRequest({ model: "claude-opus-4.5", messages: withExtra.messages }),
    );
    expect(dot.messages[1]!.content).toEqual([{ type: "text", text: "Hello!" }]);
    const sonnet = sanitizePayload(
      makeRequest({ model: "claude-sonnet-4-20250514", messages: withExtra.messages }),
    );
    expect(sonnet.messages[1]!.content).toHaveLength(2);
    const strMsg = sanitizePayload(
      makeRequest({
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "ok" },
        ],
      }),
    );
    expect(strMsg.messages[1]!.content).toBe("ok");
  });

  test("detectServerTools distinguishes none, custom, server-only, and mixed tools", () => {
    expect(detectServerTools(makeRequest())).toEqual({
      hasServerSideTools: false,
      allServerSide: false,
      serverSideToolNames: [],
    });
    expect(
      detectServerTools(
        makeRequest({
          tools: [{ name: "my_tool", description: "", input_schema: {}, type: "custom" }],
        }),
      ),
    ).toEqual({ hasServerSideTools: false, allServerSide: false, serverSideToolNames: [] });
    expect(
      detectServerTools(
        makeRequest({
          tools: [
            { name: "web_search", description: "", input_schema: {}, type: "web_search_20260209" },
            {
              name: "code_exec",
              description: "",
              input_schema: {},
              type: "code_execution_20250522",
            },
          ],
        }),
      ),
    ).toEqual({
      hasServerSideTools: true,
      allServerSide: true,
      serverSideToolNames: ["web_search", "code_exec"],
    });
    expect(
      detectServerTools(
        makeRequest({
          tools: [
            { name: "web_search", description: "", input_schema: {}, type: "web_search_20260209" },
            { name: "my_tool", description: "", input_schema: {} },
          ],
        }),
      ),
    ).toEqual({
      hasServerSideTools: true,
      allServerSide: false,
      serverSideToolNames: ["web_search"],
    });
  });

  test("resolveAgainstCatalog & preprocessPayload integration", () => {
    expect(resolveAgainstCatalog("claude-opus-4.7-1m", [])).toBe("claude-opus-4.7-1m");
    expect(resolveAgainstCatalog("claude-opus-4.6-1m", ["claude-opus-4.6-1m"])).toBe(
      "claude-opus-4.6-1m",
    );
    expect(
      resolveAgainstCatalog("claude-opus-4.7-1m", [
        "claude-opus-4.7",
        "claude-opus-4.7-1m-internal",
      ]),
    ).toBe("claude-opus-4.7-1m-internal");
    expect(
      resolveAgainstCatalog("claude-opus-4.7-1m", [
        "claude-opus-4.7-1m",
        "claude-opus-4.7-1m-internal",
      ]),
    ).toBe("claude-opus-4.7-1m");
    expect(resolveAgainstCatalog("claude-opus-4.7-1m", ["claude-opus-4.7"])).toBe(
      "claude-opus-4.7",
    );
    expect(resolveAgainstCatalog("claude-opus-4.7-1m", ["claude-opus-4.6"])).toBe(
      "claude-opus-4.7-1m",
    );

    const full = preprocessPayload(
      makeRequest({
        model: "claude-opus-4-7",
        service_tier: "auto",
        tools: [
          { name: "web_search", description: "", input_schema: {}, type: "web_search_20260209" },
          { name: "my_tool", description: "", input_schema: {} },
        ],
      }),
      "context-1m-2025-08-07,interleaved-thinking-2025-05-14,fast-mode-2025-01-01",
      ["claude-opus-4.7", "claude-opus-4.7-1m-internal"],
    );
    expect(full.rawModel).toBe("claude-opus-4-7");
    expect(full.payload.model).toBe("claude-opus-4-7");
    expect(full.copilotModel).toBe("claude-opus-4.7-1m-internal");
    expect(full.anthropicBeta).toBe("interleaved-thinking-2025-05-14");
    expect(full.payload.service_tier).toBeUndefined();
    expect(full.serverToolContext).toEqual({
      hasServerSideTools: true,
      allServerSide: false,
      serverSideToolNames: ["web_search"],
    });
  });
});
