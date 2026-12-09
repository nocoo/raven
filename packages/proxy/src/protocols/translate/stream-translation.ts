import type { ChatCompletionChunk } from "../../upstream/copilot-openai";
import type { AnthropicStreamEventData, AnthropicStreamState } from "../anthropic/types";
import { mapOpenAIStopReasonToAnthropic } from "./non-stream-translation";

export function createAnthropicStreamState(): AnthropicStreamState {
  return {
    refusalSeen: false,
    messageStartSent: false,
    contentBlockIndex: 0,
    contentBlockOpen: false,
    toolCalls: {},
    stopReason: null,
    messageStopSent: false,
    lastUsage: null,
  };
}

function closeOpenBlock(
  state: AnthropicStreamState,
  events: AnthropicStreamEventData[],
  advance = false,
): void {
  if (!state.contentBlockOpen) return;
  events.push({ type: "content_block_stop", index: state.contentBlockIndex });
  if (advance) state.contentBlockIndex++;
  state.contentBlockOpen = false;
}

function flushBufferedTools(state: AnthropicStreamState, events: AnthropicStreamEventData[]): void {
  const pending: NonNullable<AnthropicStreamState["toolCalls"][number]>[] = [];
  for (const idx of Object.keys(state.toolCalls)
    .map(Number)
    .sort((a, b) => a - b)) {
    const tool = state.toolCalls[idx];
    if (!tool || tool.anthropicBlockIndex >= 0) continue;
    if (!tool.id || !tool.name)
      throw new Error(`Incomplete tool_use metadata for OpenAI tool index ${idx}`);
    pending.push(tool);
  }
  for (const tool of pending) {
    closeOpenBlock(state, events, true);
    tool.anthropicBlockIndex = state.contentBlockIndex;
    events.push({
      type: "content_block_start",
      index: tool.anthropicBlockIndex,
      content_block: { type: "tool_use", id: tool.id, name: tool.name, input: {} },
    });
    for (const fragment of tool.fragments) {
      events.push({
        type: "content_block_delta",
        index: tool.anthropicBlockIndex,
        delta: { type: "input_json_delta", partial_json: fragment },
      });
    }
    events.push({ type: "content_block_stop", index: tool.anthropicBlockIndex });
    state.contentBlockIndex++;
    tool.fragments = [];
  }
}

export function translateChunkToAnthropicEvents(
  chunk: ChatCompletionChunk,
  state: AnthropicStreamState,
  originalModel?: string,
): AnthropicStreamEventData[] {
  const events: AnthropicStreamEventData[] = [];
  if (state.messageStopSent) return events;
  if (chunk.usage) {
    state.lastUsage = {
      prompt_tokens: chunk.usage.prompt_tokens,
      completion_tokens: chunk.usage.completion_tokens,
      cached_tokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? null,
    };
  }
  const choice = chunk.choices[0];
  if (!choice || state.stopReason !== null || !choice.delta) return events;
  const { delta } = choice;

  if (!state.messageStartSent) {
    const cached = chunk.usage?.prompt_tokens_details?.cached_tokens ?? null;
    events.push({
      type: "message_start",
      message: {
        id: chunk.id,
        type: "message",
        role: "assistant",
        content: [],
        model: originalModel ?? chunk.model,
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: (chunk.usage?.prompt_tokens ?? 0) - (cached ?? 0),
          output_tokens: 0,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: cached,
          service_tier: null,
        },
      },
    });
    state.messageStartSent = true;
  }

  if (typeof delta.refusal === "string" && delta.refusal) state.refusalSeen = true;
  for (const text of [delta.content, delta.refusal]) {
    if (typeof text !== "string" || !text) continue;
    if (!state.contentBlockOpen) {
      events.push({
        type: "content_block_start",
        index: state.contentBlockIndex,
        content_block: { type: "text", text: "" },
      });
      state.contentBlockOpen = true;
    }
    events.push({
      type: "content_block_delta",
      index: state.contentBlockIndex,
      delta: { type: "text_delta", text },
    });
  }

  for (const tc of delta.tool_calls ?? []) {
    if (!tc) continue;
    let entry = state.toolCalls[tc.index];
    if (!entry) {
      entry = { id: "", name: "", anthropicBlockIndex: -1, fragments: [] };
      state.toolCalls[tc.index] = entry;
    }
    if (tc.id && !entry.id) entry.id = tc.id;
    if (tc.function?.name && !entry.name) entry.name = tc.function.name;
    if (typeof tc.function?.arguments === "string") entry.fragments.push(tc.function.arguments);
  }

  if (choice.finish_reason) {
    flushBufferedTools(state, events);
    closeOpenBlock(state, events);
    state.stopReason = state.refusalSeen
      ? "refusal"
      : mapOpenAIStopReasonToAnthropic(choice.finish_reason);
  }
  return events;
}

export function finalizeAnthropicStream(state: AnthropicStreamState): AnthropicStreamEventData[] {
  if (state.messageStopSent) return [];
  if (state.stopReason === null)
    throw new Error("Truncated stream: finish_reason was not received");
  state.messageStopSent = true;
  const cached = state.lastUsage?.cached_tokens ?? null;
  return [
    {
      type: "message_delta",
      delta: { stop_reason: state.stopReason, stop_sequence: null },
      usage: {
        input_tokens: (state.lastUsage?.prompt_tokens ?? 0) - (cached ?? 0),
        output_tokens: state.lastUsage?.completion_tokens ?? 0,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: cached,
      },
    },
    { type: "message_stop" },
  ];
}

export function translateErrorToAnthropicErrorEvent(): AnthropicStreamEventData {
  return {
    type: "error",
    error: { type: "api_error", message: "An unexpected error occurred during streaming." },
  };
}
