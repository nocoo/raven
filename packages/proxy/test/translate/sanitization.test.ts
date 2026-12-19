import { describe, expect, test } from "bun:test";
import type {
  AnthropicMessagesPayload,
  AnthropicTool,
  AnthropicToolUseBlock,
} from "../../src/protocols/anthropic/types";
import {
  filterContentBlocks,
  sanitizeToolDefinitions,
  stripBlockMetadata,
  stripToolUseFields,
  translateToOpenAI,
  UNSUPPORTED_CONTENT_TYPES,
} from "../../src/protocols/translate/non-stream-translation";

const basePayload = (overrides: Partial<AnthropicMessagesPayload>): AnthropicMessagesPayload => ({
  model: "claude-sonnet-4",
  max_tokens: 1024,
  messages: [{ role: "user", content: "Hello" }],
  system: null,
  metadata: null,
  stop_sequences: null,
  stream: false,
  temperature: null,
  top_p: null,
  top_k: null,
  tools: null,
  tool_choice: null,
  thinking: null,
  service_tier: null,
  ...overrides,
});

describe("sanitization helpers & constants", () => {
  test("UNSUPPORTED_CONTENT_TYPES & filterContentBlocks keep supported blocks and drop unsupported types", () => {
    for (const type of [
      "server_tool_use",
      "web_search_tool_result",
      "web_fetch_tool_result",
      "code_execution_tool_result",
      "bash_code_execution_tool_result",
      "text_editor_code_execution_tool_result",
      "mcp_tool_use",
      "mcp_tool_result",
      "tool_reference",
      "redacted_thinking",
      "container_upload",
      "connector_text",
      "search_result",
      "citations",
      "citation",
    ]) {
      expect(UNSUPPORTED_CONTENT_TYPES.has(type)).toBe(true);
    }

    for (const bad of UNSUPPORTED_CONTENT_TYPES) {
      expect(
        filterContentBlocks([
          { type: "text", text: "ok" },
          { type: bad, id: "x" },
        ]),
      ).toHaveLength(1);
    }
    expect(filterContentBlocks([])).toEqual([]);
    expect(
      filterContentBlocks([
        { type: "text", text: "a" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "x" } },
        { type: "tool_use", id: "t1", name: "r", input: {} },
        { type: "tool_result", tool_use_id: "t1", content: "ok" },
        { type: "thinking", thinking: "hmm" },
      ]),
    ).toHaveLength(5);
  });

  test("stripBlockMetadata, stripToolUseFields & sanitizeToolDefinitions strip extended fields only", () => {
    const block: Record<string, unknown> = {
      type: "text",
      text: "Hello",
      cache_control: { type: "ephemeral" },
      citations: [{ url: "http://example.com" }],
    };
    stripBlockMetadata(block);
    expect(block).toEqual({ type: "text", text: "Hello" });

    const tu = {
      type: "tool_use",
      id: "tu_1",
      name: "read",
      input: { path: "/f" },
      caller: "tool_search_agent",
    } as AnthropicToolUseBlock & { caller?: string };
    stripToolUseFields(tu);
    expect(tu).toEqual({ type: "tool_use", id: "tu_1", name: "read", input: { path: "/f" } });

    const tools: (AnthropicTool & Record<string, unknown>)[] = [
      {
        name: "tool",
        description: "Tool",
        input_schema: { type: "object" },
        type: "web_search_20260209",
        cache_control: { type: "ephemeral" },
        defer_loading: true,
        strict: true,
        eager_input_streaming: true,
      },
      { name: "bash", description: "Run", input_schema: { type: "object" }, type: "custom" },
    ];
    sanitizeToolDefinitions(tools);
    expect(tools[0]).toEqual({
      name: "tool",
      description: "Tool",
      input_schema: { type: "object" },
      type: "web_search_20260209",
    });
    expect(tools[1]?.type).toBe("custom");
  });

  test("translateToOpenAI filters unsupported blocks, drops empty assistant turns, and sanitizes tools", () => {
    const res = translateToOpenAI(
      basePayload({
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Hello" },
              { type: "mcp_tool_use", id: "m1", name: "mcp", input: {} } as never,
            ],
          },
          {
            role: "assistant",
            content: [
              { type: "server_tool_use", id: "s1", name: "web_search", input: {} } as never,
              { type: "redacted_thinking", data: "opaque" } as never,
            ],
          },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "Let me think..." },
              { type: "text", text: "Here is my response" },
              { type: "tool_use", id: "tu_1", name: "read", input: { path: "/file" } },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "tu_1",
                content: "file content",
                is_error: false,
              },
              { type: "tool_reference", tool_name: "read" } as never,
              { type: "text", text: "What do you think?" },
            ],
          },
        ],
        tools: [
          {
            name: "web_search",
            description: "Search",
            input_schema: { type: "object" },
            type: "web_search_20260209",
            cache_control: { type: "ephemeral" },
            defer_loading: true,
          } as never,
        ],
      }),
    );
    expect(res.messages.filter((m) => m.role === "assistant")).toHaveLength(1);
    expect(res.messages.find((m) => m.role === "assistant")?.content).toContain("Let me think...");
    expect(res.messages.find((m) => m.role === "tool")?.tool_call_id).toBe("tu_1");
    expect(res.messages.filter((m) => m.role === "user").map((m) => m.content)).toEqual([
      "Hello",
      "What do you think?",
    ]);
    expect(res.tools?.[0]?.function.name).toBe("web_search");
  });
});
