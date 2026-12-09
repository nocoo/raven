import type {
  ChatCompletionResponse,
  ChatCompletionsPayload,
  ContentPart,
  Message,
  Tool,
  ToolCall,
} from "../../upstream/copilot-openai";
import { translateModelName } from "../anthropic/preprocess";
import type {
  AnthropicAssistantContentBlock,
  AnthropicAssistantMessage,
  AnthropicMessagesPayload,
  AnthropicResponse,
  AnthropicTextBlock,
  AnthropicThinkingBlock,
  AnthropicTool,
  AnthropicToolResultBlock,
  AnthropicToolUseBlock,
  AnthropicUserContentBlock,
  AnthropicUserMessage,
} from "../anthropic/types";

export const UNSUPPORTED_CONTENT_TYPES = new Set([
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
]);

const STOP_REASON_MAP = {
  stop: "end_turn",
  length: "max_tokens",
  tool_calls: "tool_use",
  content_filter: "end_turn",
} as const;

export function mapOpenAIStopReasonToAnthropic(
  finishReason: "stop" | "length" | "tool_calls" | "content_filter" | null,
): AnthropicResponse["stop_reason"] {
  return finishReason === null ? null : STOP_REASON_MAP[finishReason];
}

function deleteKeys(obj: Record<string, unknown>, keys: readonly string[]): void {
  for (const k of keys) if (k in obj) delete obj[k];
}

export function stripBlockMetadata(block: Record<string, unknown>): void {
  deleteKeys(block, ["cache_control", "citations"]);
}

export function stripToolUseFields(block: AnthropicToolUseBlock): void {
  deleteKeys(block as unknown as Record<string, unknown>, ["caller"]);
}

export function filterContentBlocks<T extends { type: string }>(blocks: T[]): T[] {
  const filtered: T[] = [];
  for (const block of blocks) {
    if (UNSUPPORTED_CONTENT_TYPES.has(block.type)) continue;
    stripBlockMetadata(block as unknown as Record<string, unknown>);
    filtered.push(block);
  }
  return filtered;
}

export function sanitizeToolDefinitions(tools: AnthropicTool[]): void {
  for (const tool of tools) {
    deleteKeys(tool as unknown as Record<string, unknown>, [
      "cache_control",
      "defer_loading",
      "strict",
      "eager_input_streaming",
    ]);
  }
}

const COPILOT_STRICT_MAX_COMPLETION_TOKENS_REGEX = /^gpt-5\.4(?:[-.]|$)/i;

export type TranslateTargetFormat = "openai-reasoning" | "openai" | "copilot";

export interface TranslateToOpenAIOptions {
  targetFormat?: TranslateTargetFormat;
  anthropicBeta?: string | null;
  sanitizeOrphanedToolResults?: boolean;
  reorderToolResults?: boolean;
}

export function translateToOpenAI(
  payload: AnthropicMessagesPayload,
  options?: TranslateToOpenAIOptions,
): ChatCompletionsPayload {
  let reasoning_effort: ChatCompletionsPayload["reasoning_effort"];
  if (options?.targetFormat === "openai-reasoning" && payload.thinking?.type === "enabled") {
    const budget = payload.thinking.budget_tokens ?? 0;
    reasoning_effort =
      budget >= 10000 ? "high" : budget >= 5000 ? "medium" : budget >= 2000 ? "low" : "minimal";
  }

  const translatedModel = translateModelName(payload.model, options?.anthropicBeta ?? null);
  const useMaxCompletionTokens =
    options?.targetFormat === "openai-reasoning" ||
    (options?.targetFormat === "copilot" &&
      COPILOT_STRICT_MAX_COMPLETION_TOKENS_REGEX.test(translatedModel));

  const messages: Message[] = [];
  if (payload.system) {
    const content =
      typeof payload.system === "string"
        ? payload.system
        : payload.system.map((b) => b.text).join("\n\n");
    messages.push({ role: "system", content, name: null, tool_calls: null, tool_call_id: null });
  }

  let pendingToolCallIds: string[] = [];
  const sanitize = options?.sanitizeOrphanedToolResults ?? false;
  const reorder = options?.reorderToolResults ?? false;
  for (const message of payload.messages) {
    if (message.role === "assistant") {
      pendingToolCallIds = appendAssistantMessage(message, messages);
    } else {
      appendUserMessage(message, pendingToolCallIds, sanitize, reorder, messages);
      pendingToolCallIds = [];
    }
  }

  let tools: Tool[] | undefined;
  if (payload.tools) {
    sanitizeToolDefinitions(payload.tools);
    tools = payload.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.input_schema },
    }));
  }

  return {
    model: translatedModel,
    messages,
    max_tokens: useMaxCompletionTokens ? undefined : payload.max_tokens,
    max_completion_tokens: useMaxCompletionTokens ? payload.max_tokens : undefined,
    stop: payload.stop_sequences || undefined,
    stream: payload.stream,
    temperature: payload.temperature,
    top_p: payload.top_p,
    user: payload.metadata?.user_id || undefined,
    tools,
    tool_choice: translateToolChoice(payload.tool_choice) || undefined,
    reasoning_effort,
  } as ChatCompletionsPayload;
}

function appendUserMessage(
  message: AnthropicUserMessage,
  pendingIds: string[],
  sanitize: boolean,
  reorder: boolean,
  out: Message[],
): void {
  if (!Array.isArray(message.content)) {
    out.push({
      role: "user",
      content: typeof message.content === "string" ? message.content : null,
      name: null,
      tool_calls: null,
      tool_call_id: null,
    });
    return;
  }

  let toolResults: AnthropicToolResultBlock[] = [];
  const otherBlocks: AnthropicUserContentBlock[] = [];
  for (const block of filterContentBlocks(message.content)) {
    if (block.type === "tool_result") toolResults.push(block);
    else otherBlocks.push(block);
  }
  if (sanitize) {
    const valid = new Set(pendingIds);
    toolResults = toolResults.filter((b) => valid.has(b.tool_use_id));
  }
  if (reorder && pendingIds.length > 0 && toolResults.length > 1) {
    const order = new Map(pendingIds.map((id, i) => [id, i]));
    toolResults.sort(
      (a, b) =>
        (order.get(a.tool_use_id) ?? pendingIds.length) -
        (order.get(b.tool_use_id) ?? pendingIds.length),
    );
  }
  for (const block of toolResults) {
    out.push({
      role: "tool",
      content: mapContent(block.content),
      name: null,
      tool_calls: null,
      tool_call_id: block.tool_use_id,
    });
  }
  if (otherBlocks.length > 0) {
    out.push({
      role: "user",
      content: mapContent(otherBlocks),
      name: null,
      tool_calls: null,
      tool_call_id: null,
    });
  }
}

function appendAssistantMessage(message: AnthropicAssistantMessage, out: Message[]): string[] {
  if (!Array.isArray(message.content)) {
    out.push({
      role: "assistant",
      content: typeof message.content === "string" ? message.content : null,
      name: null,
      tool_calls: null,
      tool_call_id: null,
    });
    return [];
  }

  const filtered = filterContentBlocks(message.content);
  if (filtered.length === 0) return [];

  const toolUseBlocks: AnthropicToolUseBlock[] = [];
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  for (const block of filtered) {
    if (block.type === "tool_use") {
      stripToolUseFields(block);
      toolUseBlocks.push(block);
    } else if (block.type === "text") {
      textParts.push(block.text);
    } else if (block.type === "thinking") {
      thinkingParts.push((block as AnthropicThinkingBlock).thinking);
    }
  }

  if (toolUseBlocks.length > 0) {
    const combined = [...textParts, ...thinkingParts];
    out.push({
      role: "assistant",
      content: (combined.length > 0 ? combined.join("\n\n") : null) || null,
      name: null,
      tool_calls: toolUseBlocks.map((t) => ({
        id: t.id,
        type: "function",
        function: { name: t.name, arguments: JSON.stringify(t.input) },
      })),
      tool_call_id: null,
    });
    return toolUseBlocks.map((t) => t.id);
  }

  out.push({
    role: "assistant",
    content: mapContent(filtered),
    name: null,
    tool_calls: null,
    tool_call_id: null,
  });
  return [];
}

function mapContent(
  content: string | Array<AnthropicUserContentBlock | AnthropicAssistantContentBlock>,
): string | ContentPart[] | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;

  const hasImage = content.some((b) => b.type === "image");
  if (!hasImage) {
    const texts: string[] = [];
    for (const b of content) {
      if (b.type === "text") texts.push(b.text);
      else if (b.type === "thinking") texts.push((b as AnthropicThinkingBlock).thinking);
    }
    return texts.length === 0 ? null : texts.join("\n\n");
  }

  const parts: ContentPart[] = [];
  for (const b of content) {
    if (b.type === "text") parts.push({ type: "text", text: b.text });
    else if (b.type === "thinking")
      parts.push({ type: "text", text: (b as AnthropicThinkingBlock).thinking });
    else if (b.type === "image")
      parts.push({
        type: "image_url",
        image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` },
      });
  }
  return parts;
}

function translateToolChoice(
  tc: AnthropicMessagesPayload["tool_choice"],
): ChatCompletionsPayload["tool_choice"] {
  if (!tc) return null;
  if (tc.type === "auto" || tc.type === "none") return tc.type;
  if (tc.type === "any") return "required";
  if (tc.type === "tool" && tc.name) return { type: "function", function: { name: tc.name } };
  return null;
}

export function translateToAnthropic(
  response: ChatCompletionResponse,
  originalModel?: string,
): AnthropicResponse {
  const textBlocks: AnthropicTextBlock[] = [];
  const toolUseBlocks: AnthropicToolUseBlock[] = [];
  let refusalSeen = false;
  let stopReason = response.choices[0]?.finish_reason ?? null;

  for (const choice of response.choices) {
    const mc = choice.message.content as Message["content"];
    if (typeof mc === "string") textBlocks.push({ type: "text", text: mc });
    else if (Array.isArray(mc)) {
      for (const p of mc) if (p.type === "text") textBlocks.push({ type: "text", text: p.text });
    }
    if (typeof choice.message.refusal === "string" && choice.message.refusal) {
      textBlocks.push({ type: "text", text: choice.message.refusal });
      refusalSeen = true;
    }
    for (const tc of (choice.message.tool_calls ?? []) as ToolCall[]) {
      toolUseBlocks.push({
        type: "tool_use",
        id: tc.id,
        name: tc.function.name,
        input: JSON.parse(tc.function.arguments) as Record<string, unknown>,
      });
    }
    if (choice.finish_reason === "tool_calls" || stopReason === "stop")
      stopReason = choice.finish_reason;
  }

  const rawCached = response.usage?.prompt_tokens_details?.cached_tokens ?? null;
  return {
    id: response.id,
    type: "message",
    role: "assistant",
    model: originalModel ?? response.model,
    content: [...textBlocks, ...toolUseBlocks],
    stop_reason: refusalSeen ? "refusal" : mapOpenAIStopReasonToAnthropic(stopReason),
    stop_sequence: null,
    usage: {
      input_tokens: (response.usage?.prompt_tokens ?? 0) - (rawCached ?? 0),
      output_tokens: response.usage?.completion_tokens ?? 0,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: rawCached,
      service_tier: null,
    },
  };
}
