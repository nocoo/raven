export interface AnthropicMessagesPayload {
  model: string;
  messages: Array<AnthropicMessage>;
  max_tokens: number;
  system: string | Array<AnthropicTextBlock> | null;
  metadata: { user_id: string | null } | null;
  stop_sequences: Array<string> | null;
  stream: boolean | null;
  temperature: number | null;
  top_p: number | null;
  top_k: number | null;
  tools: Array<AnthropicTool> | null;
  tool_choice: AnthropicToolChoice | null;
  thinking: { type: "enabled" | "adaptive" | "disabled"; budget_tokens?: number | null } | null;
  service_tier: "auto" | "standard_only" | null;
  output_config?: { effort?: "max" | "xhigh" | "high" | "medium" | "low" } | null;
}

export type AnthropicToolChoice =
  | { type: "auto" }
  | { type: "any" }
  | { type: "none" }
  | { type: "tool"; name: string };

export interface AnthropicTextBlock {
  type: "text";
  text: string;
}

export interface AnthropicImageBlock {
  type: "image";
  source: {
    type: "base64";
    media_type: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
    data: string;
  };
}

export interface AnthropicToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error: boolean | null;
}

export interface AnthropicToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AnthropicThinkingBlock {
  type: "thinking";
  thinking: string;
  signature?: string;
}

export type AnthropicUserContentBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicToolResultBlock;

export interface AnthropicServerToolUseBlock {
  type: "server_tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AnthropicWebSearchResult {
  type: "web_search_result";
  url: string;
  title: string;
  encrypted_content: string;
  page_age?: string;
}

export interface AnthropicWebSearchToolResultBlock {
  type: "web_search_tool_result";
  tool_use_id: string;
  content: AnthropicWebSearchResult[];
}

export type AnthropicAssistantContentBlock =
  | AnthropicTextBlock
  | AnthropicToolUseBlock
  | AnthropicThinkingBlock
  | AnthropicServerToolUseBlock
  | AnthropicWebSearchToolResultBlock;

export interface AnthropicUserMessage {
  role: "user";
  content: string | Array<AnthropicUserContentBlock>;
}

export interface AnthropicAssistantMessage {
  role: "assistant";
  content: string | Array<AnthropicAssistantContentBlock>;
}

export type AnthropicMessage = AnthropicUserMessage | AnthropicAssistantMessage;

export interface AnthropicTool {
  name: string;
  description: string | null;
  input_schema: Record<string, unknown>;
  type?: string;
}

const SERVER_SIDE_TOOL_TYPE_RE = /^\w+_\d{8}$/;

export function isServerSideTool(tool: AnthropicTool): boolean {
  return (
    tool.type !== undefined && tool.type !== "custom" && SERVER_SIDE_TOOL_TYPE_RE.test(tool.type)
  );
}

export interface AnthropicResponse {
  id: string;
  type: "message";
  role: "assistant";
  content: Array<AnthropicAssistantContentBlock>;
  model: string;
  stop_reason:
    | "end_turn"
    | "max_tokens"
    | "stop_sequence"
    | "tool_use"
    | "pause_turn"
    | "refusal"
    | null;
  stop_sequence: string | null;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens: number | null;
    cache_read_input_tokens: number | null;
    service_tier: "standard" | "priority" | "batch" | null;
    server_tool_use?: { web_search_requests: number } | null;
  };
}

export type AnthropicResponseContentBlock = AnthropicAssistantContentBlock;

export type AnthropicStreamEventData =
  | {
      type: "message_start";
      message: Omit<AnthropicResponse, "content" | "stop_reason" | "stop_sequence"> & {
        content: [];
        stop_reason: null;
        stop_sequence: null;
      };
    }
  | {
      type: "content_block_start";
      index: number;
      content_block:
        | { type: "text"; text: string }
        | (Omit<AnthropicToolUseBlock, "input"> & { input: Record<string, unknown> })
        | { type: "thinking"; thinking: string };
    }
  | {
      type: "content_block_delta";
      index: number;
      delta:
        | { type: "text_delta"; text: string }
        | { type: "input_json_delta"; partial_json: string }
        | { type: "thinking_delta"; thinking: string }
        | { type: "signature_delta"; signature: string };
    }
  | { type: "content_block_stop"; index: number }
  | {
      type: "message_delta";
      delta: { stop_reason: AnthropicResponse["stop_reason"] | null; stop_sequence: string | null };
      usage: {
        input_tokens: number | null;
        output_tokens: number;
        cache_creation_input_tokens: number | null;
        cache_read_input_tokens: number | null;
      } | null;
    }
  | { type: "message_stop" }
  | { type: "ping" }
  | { type: "error"; error: { type: string; message: string } };

export interface AnthropicStreamState {
  refusalSeen: boolean;
  messageStartSent: boolean;
  contentBlockIndex: number;
  contentBlockOpen: boolean;
  toolCalls: {
    [openAIToolIndex: number]: {
      id: string;
      name: string;
      anthropicBlockIndex: number;
      fragments: string[];
    };
  };
  stopReason: AnthropicResponse["stop_reason"] | null;
  messageStopSent: boolean;
  lastUsage: {
    prompt_tokens: number;
    completion_tokens: number;
    cached_tokens: number | null;
  } | null;
}
