import type { SSEMessage } from "hono/streaming";
import type { ChatCompletionChunk } from "../../upstream/copilot-openai";
import type { ServerSentEvent } from "../../util/sse";
import { buildChatChunk, buildChatUsageChunk, isRecord, parseJsonObject, sseJson } from "../shared";
import type { ChatFinishReason } from "./request";
import { mapIncompleteReason } from "./response";

export interface ChatViaResponsesStreamState {
  id: string;
  model: string;
  created: number;
  roleSent: boolean;
  toolCallIndexByItemId: Map<string, number>;
  toolCallIndexByOutputIndex: Map<number, number>;
  toolMetaByIndex: Map<number, { callId: string; name: string }>;
  nextToolIndex: number;
  finishReason: ChatFinishReason | null;
  includeUsage: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  done: boolean;
  failed: boolean;
}

export function initChatViaResponsesStreamState(opts: {
  model: string;
  includeUsage: boolean;
}): ChatViaResponsesStreamState {
  return {
    id: "",
    model: opts.model,
    created: Math.floor(Date.now() / 1000),
    roleSent: false,
    toolCallIndexByItemId: new Map(),
    toolCallIndexByOutputIndex: new Map(),
    toolMetaByIndex: new Map(),
    nextToolIndex: 0,
    finishReason: null,
    includeUsage: opts.includeUsage,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    done: false,
    failed: false,
  };
}

export class ResponsesStreamFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResponsesStreamFailedError";
  }
}

const nonNegInt = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;

function fail(st: ChatViaResponsesStreamState, message: string): never {
  st.failed = true;
  throw new ResponsesStreamFailedError(message);
}

function errorMessageOf(obj: Record<string, unknown> | null): string {
  if (!obj) return "";
  if (typeof obj.error === "string") return obj.error;
  if (isRecord(obj.error) && typeof obj.error.message === "string" && obj.error.message)
    return obj.error.message;
  if (
    isRecord(obj.response) &&
    isRecord(obj.response.error) &&
    typeof obj.response.error.message === "string"
  )
    return obj.response.error.message;
  return typeof obj.message === "string" ? obj.message : "";
}

function syncMeta(
  st: ChatViaResponsesStreamState,
  obj: Record<string, unknown> | null,
  created = false,
): void {
  if (!obj) return;
  const resp = isRecord(obj.response) ? obj.response : created ? obj : null;
  if (resp) {
    if ((created || !st.id) && typeof resp.id === "string") st.id = resp.id;
    if (typeof resp.model === "string") st.model = resp.model;
    if (created && typeof resp.created_at === "number") st.created = Math.floor(resp.created_at);
  }
}

function ensureRole(st: ChatViaResponsesStreamState, out: Record<string, unknown>[]): void {
  if (st.roleSent) return;
  st.roleSent = true;
  out.push(buildChatChunk(st, { role: "assistant", content: "" }));
}

export function adaptResponsesEventToChatChunkObjects(
  chunk: ServerSentEvent,
  st: ChatViaResponsesStreamState,
): { chunks: ChatCompletionChunk[]; done: boolean } {
  if (st.done || st.failed) return { chunks: [], done: false };
  const obj = parseJsonObject(chunk.data);
  const typed = typeof obj?.type === "string" ? obj.type : null;
  const ev = chunk.event ?? typed;
  if (
    ev === "error" ||
    ev === "response.failed" ||
    typed === "error" ||
    typed === "response.failed"
  )
    fail(st, errorMessageOf(obj) || "Responses stream failed");

  const out: Record<string, unknown>[] = [];
  const kind = chunk.event?.startsWith("response.") ? chunk.event : (typed ?? chunk.event ?? "");

  if (kind === "response.created") {
    syncMeta(st, obj, true);
    ensureRole(st, out);
  } else if (kind === "response.output_text.delta" || kind === "response.refusal.delta") {
    syncMeta(st, obj);
    ensureRole(st, out);
    if (typeof obj?.delta === "string" && obj.delta) {
      out.push(
        buildChatChunk(
          st,
          kind === "response.refusal.delta" ? { refusal: obj.delta } : { content: obj.delta },
        ),
      );
    }
  } else if (kind === "response.output_item.added") {
    syncMeta(st, obj);
    const item = isRecord(obj?.item) ? obj.item : null;
    if (item?.type === "function_call") {
      ensureRole(st, out);
      const itemId = typeof item.id === "string" && item.id ? item.id : null;
      const outputIndex = nonNegInt(obj?.output_index);
      const callId = typeof item.call_id === "string" ? item.call_id : "";
      const name = typeof item.name === "string" ? item.name : "";
      if (!callId) fail(st, "function_call item missing call_id");
      if (!name) fail(st, "function_call item missing name");
      if (!itemId && outputIndex === null)
        fail(st, "function_call item missing item.id and output_index");
      const byItem = itemId ? st.toolCallIndexByItemId.get(itemId) : undefined;
      const byOut =
        outputIndex === null ? undefined : st.toolCallIndexByOutputIndex.get(outputIndex);
      if (byItem !== undefined && byOut !== undefined && byItem !== byOut)
        fail(st, "function_call item.id and output_index map to different tool indexes");
      const reuse = byItem ?? byOut;
      if (reuse !== undefined) {
        const meta = st.toolMetaByIndex.get(reuse);
        if (!meta || meta.callId !== callId || meta.name !== name)
          fail(st, "function_call replay metadata does not match prior call_id/name");
        if (itemId) st.toolCallIndexByItemId.set(itemId, reuse);
        if (outputIndex !== null) st.toolCallIndexByOutputIndex.set(outputIndex, reuse);
      } else {
        const index = st.nextToolIndex++;
        if (itemId) st.toolCallIndexByItemId.set(itemId, index);
        if (outputIndex !== null) st.toolCallIndexByOutputIndex.set(outputIndex, index);
        st.toolMetaByIndex.set(index, { callId, name });
        st.finishReason = "tool_calls";
        out.push(
          buildChatChunk(st, {
            tool_calls: [
              { index, id: callId, type: "function", function: { name, arguments: "" } },
            ],
          }),
        );
      }
    }
  } else if (kind === "response.function_call_arguments.delta") {
    syncMeta(st, obj);
    const itemId =
      typeof obj?.item_id === "string"
        ? obj.item_id
        : isRecord(obj?.item) && typeof obj.item.id === "string"
          ? obj.item.id
          : null;
    if (!itemId) fail(st, "function_call_arguments.delta missing item_id");
    const delta =
      typeof obj?.delta === "string" && obj.delta
        ? obj.delta
        : typeof obj?.arguments === "string"
          ? obj.arguments
          : "";
    if (delta) {
      const byItem = st.toolCallIndexByItemId.get(itemId);
      const outputIndex = nonNegInt(obj?.output_index);
      const byOut =
        outputIndex === null ? undefined : st.toolCallIndexByOutputIndex.get(outputIndex);
      if (byItem !== undefined && byOut !== undefined && byItem !== byOut)
        fail(
          st,
          "function_call_arguments.delta item_id and output_index map to different tool indexes",
        );
      const index = byItem ?? byOut;
      if (index === undefined)
        fail(
          st,
          "function_call_arguments.delta has no matching prior function_call by item_id or output_index",
        );
      st.finishReason = "tool_calls";
      ensureRole(st, out);
      out.push(buildChatChunk(st, { tool_calls: [{ index, function: { arguments: delta } }] }));
    }
  } else if (
    kind === "response.completed" ||
    kind === "response.incomplete" ||
    kind === "response.done"
  ) {
    syncMeta(st, obj);
    const resp = isRecord(obj?.response) ? obj.response : null;
    const usage = isRecord(resp?.usage) ? resp.usage : isRecord(obj?.usage) ? obj.usage : null;
    if (usage) {
      if (typeof usage.input_tokens === "number") st.inputTokens = usage.input_tokens;
      if (typeof usage.output_tokens === "number") st.outputTokens = usage.output_tokens;
      const details = isRecord(usage.input_tokens_details) ? usage.input_tokens_details : null;
      if (typeof details?.cached_tokens === "number") st.cacheReadTokens = details.cached_tokens;
    }
    if (st.finishReason !== "tool_calls") {
      if (kind.includes("incomplete") || typed === "response.incomplete") {
        const inc = isRecord(resp?.incomplete_details)
          ? resp.incomplete_details
          : isRecord(obj?.incomplete_details)
            ? obj.incomplete_details
            : null;
        st.finishReason = mapIncompleteReason(inc?.reason) ?? "length";
      } else {
        st.finishReason = st.finishReason ?? "stop";
      }
    }
    ensureRole(st, out);
    out.push(buildChatChunk(st, {}, st.finishReason ?? "stop"));
    if (st.includeUsage) out.push(buildChatUsageChunk(st, st.inputTokens, st.outputTokens));
    st.done = true;
    return { chunks: out as unknown as ChatCompletionChunk[], done: true };
  }

  return { chunks: out as unknown as ChatCompletionChunk[], done: false };
}

export function adaptResponsesEventToChatChunks(
  chunk: ServerSentEvent,
  st: ChatViaResponsesStreamState,
): SSEMessage[] {
  const { chunks, done } = adaptResponsesEventToChatChunkObjects(chunk, st);
  const out = chunks.map((c) => sseJson(c));
  if (done) out.push({ data: "[DONE]" });
  return out;
}
