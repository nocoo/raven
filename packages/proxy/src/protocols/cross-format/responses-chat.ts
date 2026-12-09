import type { SSEMessage } from "hono/streaming";
import { ClientInputError } from "../../lib/error";
import type {
  ChatCompletionChunk,
  ChatCompletionResponse,
  ChatCompletionsPayload,
  Message,
  ToolCall,
} from "../../upstream/copilot-openai";
import type { ResponsesPayload } from "../../upstream/copilot-responses";
import { isRecord, parseJsonObject, sseJson } from "../shared";
import { rejectUnsupportedResponses } from "./reject";

export function responsesRequestToChat(payload: ResponsesPayload): ChatCompletionsPayload {
  rejectUnsupportedResponses(payload);
  const messages: Message[] = [];
  const items =
    typeof payload.input === "string"
      ? [{ role: "user", content: payload.input }]
      : ((payload.input as unknown[] | undefined) ?? []);
  for (const item of items) appendResponsesItem(messages, item);
  const chat: ChatCompletionsPayload = { model: payload.model, messages };
  if (payload.stream === true) chat.stream = true;
  if (typeof payload.max_output_tokens === "number") chat.max_tokens = payload.max_output_tokens;
  if (typeof payload.temperature === "number") chat.temperature = payload.temperature;
  if (typeof payload.top_p === "number") chat.top_p = payload.top_p;
  if (typeof payload.user === "string") chat.user = payload.user;
  if (Array.isArray(payload.tools) && payload.tools.length) {
    chat.tools = payload.tools.map((tool) => {
      const rec = isRecord(tool) ? tool : {};
      const fn = isRecord(rec.function) ? rec.function : rec;
      return {
        type: "function" as const,
        function: {
          name: String(fn.name ?? rec.name ?? ""),
          description: typeof fn.description === "string" ? fn.description : null,
          parameters: (fn.parameters as Record<string, unknown>) ?? {},
        },
      };
    });
  }
  const tc = responsesToolChoice(payload.tool_choice);
  if (tc !== undefined) chat.tool_choice = tc;
  return chat;
}

export function chatJsonToResponses(body: ChatCompletionResponse): Record<string, unknown> {
  const choice = body.choices[0];
  const output: unknown[] = [];
  const text = choice?.message.content;
  if (typeof text === "string" && text)
    output.push({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
  for (const call of choice?.message.tool_calls ?? []) {
    output.push({
      type: "function_call",
      call_id: call.id,
      name: call.function.name,
      arguments: call.function.arguments,
    });
  }
  const cached = body.usage?.prompt_tokens_details?.cached_tokens;
  return {
    id: body.id,
    object: "response",
    model: body.model,
    status: "completed",
    output,
    usage: body.usage
      ? {
          input_tokens: body.usage.prompt_tokens,
          output_tokens: body.usage.completion_tokens,
          total_tokens: body.usage.total_tokens,
          ...(cached != null ? { input_tokens_details: { cached_tokens: cached } } : {}),
        }
      : null,
  };
}

export interface ChatToResponsesStreamState {
  id: string;
  model: string;
  created: number;
  sequence: number;
  text: string;
  textIndex: number | null;
  tools: Map<
    number,
    {
      id: string;
      name: string;
      arguments: string;
      itemId: string;
      outputIndex: number;
      opened: boolean;
    }
  >;
  itemSeq: number;
  finishReason: ChatCompletionChunk["choices"][number]["finish_reason"];
  done: boolean;
  upstreamEnd?: "done" | "eof";
  lastFrame: "none" | "choices" | "usage" | "other" | "unparsed";
  unparsedFrameSeen: boolean;
  finalized: boolean;
  inlineFailed: boolean;
  usage: ChatCompletionChunk["usage"];
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export function initChatToResponsesStreamState(model: string): ChatToResponsesStreamState {
  return {
    id: "",
    model,
    created: Math.floor(Date.now() / 1000),
    sequence: 0,
    text: "",
    textIndex: null,
    tools: new Map(),
    itemSeq: 0,
    finishReason: null,
    done: false,
    lastFrame: "none",
    unparsedFrameSeen: false,
    finalized: false,
    inlineFailed: false,
    usage: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
  };
}

const ev = (
  state: ChatToResponsesStreamState,
  event: string,
  body: Record<string, unknown>,
): SSEMessage => sseJson({ type: event, sequence_number: state.sequence++, ...body }, event);

const textPart = (text: string) => ({ type: "output_text", text, annotations: [], logprobs: [] });
const textLoc = (state: ChatToResponsesStreamState) => ({
  item_id: `msg_${state.id}`,
  output_index: state.textIndex,
  content_index: 0,
});
const msgItem = (state: ChatToResponsesStreamState, status: string, content: unknown[]) => ({
  id: `msg_${state.id}`,
  type: "message",
  role: "assistant",
  status,
  content,
});

function streamResponse(state: ChatToResponsesStreamState, status: string, output: unknown[]) {
  const u = state.usage;
  return {
    id: state.id,
    object: "response",
    created_at: state.created,
    model: state.model,
    status,
    output,
    error: null,
    incomplete_details:
      status === "incomplete"
        ? { reason: state.finishReason === "length" ? "max_output_tokens" : "content_filter" }
        : null,
    usage: u
      ? {
          input_tokens: u.prompt_tokens,
          output_tokens: u.completion_tokens,
          total_tokens: u.total_tokens,
          input_tokens_details: { cached_tokens: u.prompt_tokens_details?.cached_tokens ?? 0 },
        }
      : null,
  };
}

export function adaptChatChunkToResponsesSse(
  chunk: ChatCompletionChunk,
  state: ChatToResponsesStreamState,
): SSEMessage[] {
  if (state.finalized || state.inlineFailed) return [];
  state.lastFrame = chunk.choices?.length ? "choices" : chunk.usage ? "usage" : "other";
  const errObj = (chunk as { error?: unknown }).error;
  if (errObj != null) {
    state.inlineFailed = true;
    const msg =
      isRecord(errObj) && typeof errObj.message === "string"
        ? errObj.message
        : "Upstream stream failed";
    return [ev(state, "error", { message: msg })];
  }
  if (chunk.usage) {
    state.usage = chunk.usage;
    state.inputTokens = chunk.usage.prompt_tokens;
    state.outputTokens = chunk.usage.completion_tokens;
    state.cacheReadTokens = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
  }
  if (state.done) return [];
  const out: SSEMessage[] = [];
  if (!state.id) {
    state.id = chunk.id || "resp_pending";
    state.model = chunk.model || state.model;
    state.created = chunk.created ?? state.created;
    const response = streamResponse(state, "in_progress", []);
    out.push(
      ev(state, "response.created", { response }),
      ev(state, "response.in_progress", { response }),
    );
  }
  const choice = chunk.choices?.[0];
  const delta = choice?.delta;
  if (typeof delta?.content === "string" && delta.content) {
    if (state.textIndex === null) {
      state.textIndex = state.itemSeq++;
      out.push(
        ev(state, "response.output_item.added", {
          output_index: state.textIndex,
          item: msgItem(state, "in_progress", []),
        }),
        ev(state, "response.content_part.added", { ...textLoc(state), part: textPart("") }),
      );
    }
    state.text += delta.content;
    out.push(
      ev(state, "response.output_text.delta", {
        ...textLoc(state),
        delta: delta.content,
        logprobs: [],
      }),
    );
  }
  for (const call of delta?.tool_calls ?? []) {
    if (!call) continue;
    const index = call.index ?? state.tools.size;
    let tool = state.tools.get(index);
    if (!tool) {
      tool = {
        id: "",
        name: "",
        arguments: "",
        itemId: `fc_${state.id}_${state.itemSeq}`,
        outputIndex: state.itemSeq++,
        opened: false,
      };
      state.tools.set(index, tool);
    }
    if (!tool.opened) {
      if (call.id) tool.id = call.id;
      if (call.function?.name) tool.name += call.function.name;
    }
    const argsDelta = call.function?.arguments ?? "";
    tool.arguments += argsDelta;
    if (!tool.opened && tool.id && tool.name) {
      tool.opened = true;
      out.push(
        ev(state, "response.output_item.added", {
          output_index: tool.outputIndex,
          item: {
            id: tool.itemId,
            type: "function_call",
            call_id: tool.id,
            name: tool.name,
            arguments: "",
            status: "in_progress",
          },
        }),
      );
      if (tool.arguments)
        out.push(
          ev(state, "response.function_call_arguments.delta", {
            item_id: tool.itemId,
            output_index: tool.outputIndex,
            delta: tool.arguments,
          }),
        );
    } else if (tool.opened && argsDelta) {
      out.push(
        ev(state, "response.function_call_arguments.delta", {
          item_id: tool.itemId,
          output_index: tool.outputIndex,
          delta: argsDelta,
        }),
      );
    }
  }
  if (choice?.finish_reason) {
    state.finishReason = choice.finish_reason;
    state.done = true;
  }
  return out;
}

export class MissingChatFinishReasonError extends Error {
  override name = "MissingChatFinishReasonError";
  constructor({ upstreamEnd, lastFrame, unparsedFrameSeen }: ChatToResponsesStreamState) {
    const base = "Truncated stream: terminal response event was not received";
    super(
      upstreamEnd
        ? `${base} (upstream_end=${upstreamEnd}, last_frame=${lastFrame}, unparsed_frame_seen=${unparsedFrameSeen}, usable_finish_reason=false)`
        : base,
    );
  }
}

export function assertResponsesStreamCompleted(state: ChatToResponsesStreamState): void {
  if (!state.inlineFailed && !state.done) throw new MissingChatFinishReasonError(state);
}

export function finalizeChatToResponsesStream(state: ChatToResponsesStreamState): SSEMessage[] {
  if (state.finalized || state.inlineFailed) return [];
  assertResponsesStreamCompleted(state);
  if ([...state.tools.values()].some((t) => !t.opened))
    throw new Error("Incomplete tool metadata in Chat stream");
  const status =
    state.finishReason === "length" || state.finishReason === "content_filter"
      ? "incomplete"
      : "completed";
  const out: SSEMessage[] = [];
  const output: unknown[] = [];
  if (state.textIndex !== null) {
    const part = textPart(state.text);
    const item = msgItem(state, status, [part]);
    out.push(
      ev(state, "response.output_text.done", { ...textLoc(state), text: state.text, logprobs: [] }),
      ev(state, "response.content_part.done", { ...textLoc(state), part }),
      ev(state, "response.output_item.done", { output_index: state.textIndex, item }),
    );
    output[state.textIndex] = item;
  }
  for (const tool of state.tools.values()) {
    const item = {
      id: tool.itemId,
      type: "function_call",
      call_id: tool.id,
      name: tool.name,
      arguments: tool.arguments,
      status,
    };
    out.push(
      ev(state, "response.function_call_arguments.done", {
        item_id: tool.itemId,
        output_index: tool.outputIndex,
        arguments: tool.arguments,
      }),
      ev(state, "response.output_item.done", { output_index: tool.outputIndex, item }),
    );
    output[tool.outputIndex] = item;
  }
  out.push(ev(state, `response.${status}`, { response: streamResponse(state, status, output) }));
  state.finalized = true;
  return out;
}

function appendResponsesItem(messages: Message[], item: unknown): void {
  if (typeof item === "string") {
    messages.push({ role: "user", content: item });
    return;
  }
  const rec = item as Record<string, unknown>;
  if (rec.type === "function_call") {
    const call: ToolCall = {
      id: String(rec.call_id ?? ""),
      type: "function",
      function: {
        name: String(rec.name ?? ""),
        arguments:
          typeof rec.arguments === "string" ? rec.arguments : JSON.stringify(rec.arguments ?? {}),
      },
    };
    const last = messages.at(-1);
    if (last?.role === "assistant") {
      last.tool_calls = [...(last.tool_calls ?? []), call];
    } else {
      messages.push({ role: "assistant", content: null, tool_calls: [call] });
    }
    return;
  }
  if (rec.type === "function_call_output") {
    messages.push({
      role: "tool",
      tool_call_id: String(rec.call_id ?? ""),
      content: typeof rec.output === "string" ? rec.output : JSON.stringify(rec.output ?? ""),
    });
    return;
  }
  const role =
    rec.role === "assistant" || rec.role === "system" || rec.role === "developer"
      ? rec.role
      : "user";
  messages.push({ role, content: responsesContent(rec.content) });
}

function responsesContent(content: unknown): Message["content"] {
  if (typeof content === "string" || content == null) return content ?? "";
  if (!Array.isArray(content))
    throw new ClientInputError("responses message content is not supported on this conversion");
  const parts: Array<
    { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }
  > = [];
  for (const part of content) {
    if (!isRecord(part)) continue;
    if (part.type === "input_image" && typeof part.image_url === "string") {
      parts.push({ type: "image_url", image_url: { url: part.image_url } });
    } else {
      parts.push({ type: "text", text: typeof part.text === "string" ? part.text : "" });
    }
  }
  return parts.length === 1 && parts[0]?.type === "text" ? parts[0].text : parts;
}

function responsesToolChoice(choice: unknown): ChatCompletionsPayload["tool_choice"] {
  if (choice === "auto" || choice === "none" || choice === "required") return choice;
  if (isRecord(choice) && choice.type === "function") {
    const fn = isRecord(choice.function) ? choice.function : null;
    const name =
      typeof fn?.name === "string" ? fn.name : typeof choice.name === "string" ? choice.name : "";
    if (!name) throw new ClientInputError("tool_choice function requires a name");
    return { type: "function", function: { name } };
  }
  return undefined;
}

export function parseChatChunk(data: string): ChatCompletionChunk | null {
  return parseJsonObject(data) as ChatCompletionChunk | null;
}
