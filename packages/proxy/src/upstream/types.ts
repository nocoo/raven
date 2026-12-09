import type { ServerSentEvent } from "../util/sse";

export type UpstreamResult<Resp> = Resp | AsyncGenerator<ServerSentEvent>;

export interface ModelHttpConfig {
  fetch?: typeof globalThis.fetch;
  allowReplay?: boolean;
  requestUsage?: boolean;
}

export interface ChatCompletionChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: {
      refusal?: string | null;
      content: string | null;
      role: "user" | "assistant" | "system" | "tool" | null;
      tool_calls: Array<{
        index: number;
        id: string | null;
        type: "function" | null;
        function: { name: string | null; arguments: string | null } | null;
      } | null>;
    };
    finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | null;
    logprobs: object | null;
  }>;
  system_fingerprint: string | null;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    prompt_tokens_details: { cached_tokens: number } | null;
    completion_tokens_details: {
      accepted_prediction_tokens: number;
      rejected_prediction_tokens: number;
    } | null;
  } | null;
}

export interface ChatCompletionResponse {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: "assistant";
      content: string | null;
      tool_calls: Array<ToolCall> | null;
      refusal?: string | null;
    };
    logprobs: object | null;
    finish_reason: "stop" | "length" | "tool_calls" | "content_filter";
  }>;
  system_fingerprint: string | null;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    prompt_tokens_details: { cached_tokens: number } | null;
  } | null;
}

export interface ChatCompletionsPayload {
  messages: Array<Message>;
  model: string;
  temperature?: number | null;
  top_p?: number | null;
  max_tokens?: number | null;
  max_completion_tokens?: number | null;
  stop?: string | Array<string> | null;
  n?: number | null;
  stream?: boolean | null;
  stream_options?: { include_usage?: boolean } | null;
  frequency_penalty?: number | null;
  presence_penalty?: number | null;
  logit_bias?: Record<string, number> | null;
  logprobs?: boolean | null;
  response_format?:
    | { type: "json_object" }
    | { type: "json_schema"; json_schema: { name: string; schema: Record<string, unknown> } }
    | null;
  seed?: number | null;
  tools?: Array<Tool> | null;
  tool_choice?:
    | "none"
    | "auto"
    | "required"
    | { type: "function"; function: { name: string } }
    | null;
  user?: string | null;
  reasoning_effort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh";
}

export interface Tool {
  type: "function";
  function: { name: string; description: string | null; parameters: Record<string, unknown> };
}

export interface Message {
  role: "user" | "assistant" | "system" | "tool" | "developer";
  content: string | Array<ContentPart> | null;
  name?: string | null;
  tool_calls?: Array<ToolCall> | null;
  tool_call_id?: string | null;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type ContentPart = TextPart | ImagePart;

export interface TextPart {
  type: "text";
  text: string;
}

export interface ImagePart {
  type: "image_url";
  image_url: { url: string; detail?: "low" | "high" | "auto" };
}

export interface ResponsesPayload {
  model: string;
  input: unknown;
  stream?: boolean;
  [key: string]: unknown;
}

export interface EmbeddingRequest {
  input: string | Array<string>;
  model: string;
}

export interface Embedding {
  object: string;
  embedding: Array<number>;
  index: number;
}

export interface EmbeddingResponse {
  object: string;
  data: Array<Embedding>;
  model: string;
  usage: { prompt_tokens: number; total_tokens: number };
}

export interface CopilotNativeJsonResult {
  status: number;
  contentType: string;
  text: string;
  data: unknown;
  failed: boolean;
}

export class CopilotNativeJsonUpstreamError extends Error {
  override name = "CopilotNativeJsonUpstreamError";
}
