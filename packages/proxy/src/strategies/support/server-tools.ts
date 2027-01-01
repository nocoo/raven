import type { Context } from "hono";
import { type SSEMessage, streamSSE } from "hono/streaming";
import type { RequestContext } from "../../core/context";
import { requestIdentity } from "../../core/request-log";
import {
  extractErrorDetails,
  HTTPError,
  normalizeRequestError,
  RequestCancelledError,
} from "../../lib/error";
import { searchTavily, TavilyError } from "../../lib/server-tools/tavily";
import { state } from "../../lib/state";
import type { ServerToolContext } from "../../protocols/anthropic/preprocess";
import type {
  AnthropicMessagesPayload,
  AnthropicResponse,
  AnthropicToolUseBlock,
  AnthropicWebSearchResult,
} from "../../protocols/anthropic/types";
import { logEmitter } from "../../util/logger";

export type SendAnthropicRequestFn = (
  payload: AnthropicMessagesPayload,
  signal?: AbortSignal,
) => Promise<AnthropicResponse>;

export type ServerToolExecutorFn = (
  toolName: string,
  input: Record<string, unknown>,
  requestId: string,
  signal?: AbortSignal,
) => Promise<{ content: unknown; textContent: string }>;

export interface ServerToolInterceptionOptions {
  executor?: ServerToolExecutorFn;
  signal?: AbortSignal;
}

const MAX_ITERATIONS = 5;

export function streamAnthropicResponse(
  c: Context,
  resp: AnthropicResponse,
  onEnd: (error: unknown | null) => void,
) {
  return streamSSE(c, async (sseStream) => {
    let error: unknown | null = null;
    const signal = c.req.raw.signal;
    const onAbort = () => sseStream.abort();
    const write = async (event: string, data: Record<string, unknown>) => {
      if (signal.aborted || sseStream.aborted) throw new RequestCancelledError(signal.reason);
      await sseStream.writeSSE({
        event,
        data: JSON.stringify({ type: event, ...data }),
      } as SSEMessage);
      if (signal.aborted || sseStream.aborted) throw new RequestCancelledError(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await write("message_start", {
        message: {
          id: resp.id,
          type: "message",
          role: "assistant",
          content: [],
          model: resp.model,
          stop_reason: null,
          stop_sequence: null,
          usage: resp.usage,
        },
      });
      for (const [index, block] of resp.content.entries()) {
        if (block.type === "server_tool_use") {
          await write("content_block_start", {
            index,
            content_block: { type: "server_tool_use", id: block.id, name: block.name },
          });
          await write("content_block_delta", {
            index,
            delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
          });
        } else if (block.type === "web_search_tool_result") {
          await write("content_block_start", {
            index,
            content_block: {
              type: "web_search_tool_result",
              tool_use_id: block.tool_use_id,
              content: block.content,
            },
          });
        } else if (block.type === "text") {
          await write("content_block_start", { index, content_block: { type: "text", text: "" } });
          if (block.text)
            await write("content_block_delta", {
              index,
              delta: { type: "text_delta", text: block.text },
            });
        }
        await write("content_block_stop", { index });
      }
      await write("message_delta", {
        delta: { stop_reason: resp.stop_reason, stop_sequence: resp.stop_sequence },
        usage: {
          input_tokens: null,
          output_tokens: resp.usage.output_tokens,
          cache_creation_input_tokens: resp.usage.cache_creation_input_tokens,
          cache_read_input_tokens: resp.usage.cache_read_input_tokens,
        },
      });
      await write("message_stop", {});
    } catch (err) {
      error = err;
    } finally {
      signal.removeEventListener("abort", onAbort);
      onEnd(error);
    }
  });
}

export async function withServerToolInterception(
  payload: AnthropicMessagesPayload,
  serverToolContext: ServerToolContext,
  sendRequest: SendAnthropicRequestFn,
  requestId: string,
  options?: ServerToolInterceptionOptions,
): Promise<AnthropicResponse> {
  const executor = options?.executor ?? executeServerTool;
  const signal = options?.signal;
  signal?.throwIfAborted();
  if (!serverToolContext.hasServerSideTools) {
    const response = await sendRequest(payload, signal);
    signal?.throwIfAborted();
    return response;
  }

  logEmitter.emitLog({
    ts: Date.now(),
    level: "debug",
    type: "sse_chunk",
    requestId,
    msg: `server-tool interception: mode=${serverToolContext.allServerSide ? "pure" : "mixed"}, tools=${JSON.stringify(serverToolContext.serverSideToolNames)}`,
    data: {
      eventType: "server_tool_check",
      mode: serverToolContext.allServerSide ? "pure" : "mixed",
      serverSideToolNames: serverToolContext.serverSideToolNames,
    },
  });

  return serverToolContext.allServerSide
    ? handlePureServerSideTools(
        payload,
        serverToolContext,
        sendRequest,
        requestId,
        executor,
        signal,
      )
    : handleMixedTools(payload, serverToolContext, sendRequest, requestId, executor, signal);
}

async function handlePureServerSideTools(
  payload: AnthropicMessagesPayload,
  serverToolContext: ServerToolContext,
  sendRequest: SendAnthropicRequestFn,
  requestId: string,
  executor: ServerToolExecutorFn,
  signal?: AbortSignal,
): Promise<AnthropicResponse> {
  const lastUser = [...(payload.messages ?? [])].reverse().find((m) => m.role === "user");
  const query = !lastUser
    ? ""
    : typeof lastUser.content === "string"
      ? lastUser.content
      : Array.isArray(lastUser.content)
        ? lastUser.content
            .filter(
              (b): b is { type: "text"; text: string } =>
                b.type === "text" && typeof b.text === "string",
            )
            .map((b) => b.text)
            .join("\n")
        : "";
  if (!query) {
    const response = await sendRequest({ ...payload, tools: null, tool_choice: null }, signal);
    signal?.throwIfAborted();
    return response;
  }

  const toolName =
    serverToolContext.serverSideToolNames.find((n) => n === "web_search") ??
    serverToolContext.serverSideToolNames[0] ??
    "web_search";
  logEmitter.emitLog({
    ts: Date.now(),
    level: "info",
    type: "sse_chunk",
    requestId,
    msg: `server-side tool direct call: ${toolName}`,
    data: { eventType: "server_tool_direct", toolName, query },
  });

  const searchResult = await executor(toolName, { query }, requestId, signal);
  signal?.throwIfAborted();
  logEmitter.emitLog({
    ts: Date.now(),
    level: "info",
    type: "sse_chunk",
    requestId,
    msg: `server tool result obtained: ${toolName}`,
    data: {
      eventType: "server_tool_result",
      toolName,
      resultCount: Array.isArray(searchResult.content) ? searchResult.content.length : 1,
    },
  });

  const synthesisResp = await sendRequest(
    {
      ...payload,
      tools: null,
      tool_choice: null,
      messages: [
        ...payload.messages,
        {
          role: "user",
          content: `[web_search results for "${query}"]\n\n${searchResult.textContent}`,
        },
      ],
    },
    signal,
  );
  signal?.throwIfAborted();

  const toolUseId = `srvtoolu_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const synthesizedText =
    synthesisResp.content
      ?.filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text)
      .join("\n\n") ?? "";

  return {
    id: synthesisResp.id || `msg_${Date.now()}`,
    type: "message",
    role: "assistant",
    model: synthesisResp.model,
    stop_reason: synthesisResp.stop_reason,
    stop_sequence: synthesisResp.stop_sequence,
    content: [
      { type: "server_tool_use", id: toolUseId, name: toolName, input: { query } },
      {
        type: "web_search_tool_result",
        tool_use_id: toolUseId,
        content: searchResult.content as AnthropicWebSearchResult[],
      },
      { type: "text", text: synthesizedText },
    ],
    usage: {
      input_tokens: synthesisResp.usage?.input_tokens ?? 0,
      output_tokens: synthesisResp.usage?.output_tokens ?? 0,
      cache_creation_input_tokens: synthesisResp.usage?.cache_creation_input_tokens ?? null,
      cache_read_input_tokens: synthesisResp.usage?.cache_read_input_tokens ?? null,
      service_tier: null,
      server_tool_use: { web_search_requests: 1 },
    },
  };
}

async function handleMixedTools(
  payload: AnthropicMessagesPayload,
  serverToolContext: ServerToolContext,
  sendRequest: SendAnthropicRequestFn,
  requestId: string,
  executor: ServerToolExecutorFn,
  signal?: AbortSignal,
): Promise<AnthropicResponse> {
  const serverSet = new Set(serverToolContext.serverSideToolNames);
  const clientTools = (payload.tools ?? []).filter((t) => !serverSet.has(t.name));
  let toolChoice = payload.tool_choice;
  if (toolChoice?.type === "tool" && toolChoice.name && serverSet.has(toolChoice.name)) {
    logEmitter.emitLog({
      ts: Date.now(),
      level: "info",
      type: "sse_chunk",
      requestId,
      msg: `tool_choice rewritten: ${toolChoice.name} → auto (server-side tool)`,
      data: { originalToolChoice: toolChoice.name, newToolChoice: "auto" },
    });
    toolChoice = { type: "auto" };
  }

  let current: AnthropicMessagesPayload = {
    ...payload,
    tools: clientTools.length > 0 ? clientTools : null,
    tool_choice: toolChoice,
  };
  for (let i = 1; i <= MAX_ITERATIONS; i++) {
    signal?.throwIfAborted();
    const response = await sendRequest(
      {
        ...current,
        tool_choice: i > 1 ? { type: "auto" } : (current.tool_choice ?? { type: "auto" }),
      },
      signal,
    );
    signal?.throwIfAborted();
    const serverToolUse = (response.content ?? [])
      .filter((b): b is AnthropicToolUseBlock => b.type === "tool_use")
      .find((tu) => serverSet.has(tu.name));
    if (!serverToolUse) return response;

    logEmitter.emitLog({
      ts: Date.now(),
      level: "info",
      type: "sse_chunk",
      requestId,
      msg: `intercepting server-side tool: ${serverToolUse.name}`,
      data: {
        eventType: "server_tool_intercept",
        toolName: serverToolUse.name,
        toolInput: serverToolUse.input,
      },
    });
    const toolResult = await executor(serverToolUse.name, serverToolUse.input, requestId, signal);
    signal?.throwIfAborted();
    const serialized = JSON.stringify(toolResult.content);
    logEmitter.emitLog({
      ts: Date.now(),
      level: "info",
      type: "sse_chunk",
      requestId,
      msg: `server tool result injected: ${serverToolUse.name}`,
      data: {
        eventType: "server_tool_result",
        toolName: serverToolUse.name,
        resultLength: serialized.length,
      },
    });
    current = {
      ...current,
      messages: [
        ...current.messages,
        { role: "assistant", content: response.content },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: serverToolUse.id,
              content: serialized,
              is_error: null,
            },
          ],
        },
      ],
    };
  }
  throw new Error("Server tool loop exceeded maximum iterations");
}

async function executeServerTool(
  toolName: string,
  input: Record<string, unknown>,
  requestId: string,
  signal?: AbortSignal,
): Promise<{ content: unknown; textContent: string }> {
  signal?.throwIfAborted();
  if (toolName === "web_search" && state.stWebSearchApiKey) {
    try {
      const searchInput = {
        query: (input.query as string) || "",
        ...(typeof input.count === "number" ? { count: input.count } : {}),
        ...(typeof input.offset === "number" ? { offset: input.offset } : {}),
      };
      const result = await searchTavily(state.stWebSearchApiKey, searchInput, signal);
      return { content: result.content, textContent: result.textContent };
    } catch (err) {
      if (err instanceof TavilyError) {
        logEmitter.emitLog({
          ts: Date.now(),
          level: "error",
          type: "sse_chunk",
          requestId,
          msg: `server tool error: ${toolName} - ${err.message}`,
          data: {
            eventType: "server_tool_error",
            toolName,
            errorType: err.type,
            statusCode: err.statusCode,
          },
        });
        throw new HTTPError(err.message, err.statusCode, err.message);
      }
      throw err;
    }
  }
  throw new HTTPError(
    `Server tool ${toolName} is not available`,
    500,
    `Server tool ${toolName} is not available`,
  );
}

export interface DecorateInput {
  c: Context;
  ctx: RequestContext;
  model: string;
  payload: AnthropicMessagesPayload;
  serverToolContext: ServerToolContext;
  sendRequest: SendAnthropicRequestFn;
  getExtras?: () => Record<string, unknown>;
  options?: Pick<ServerToolInterceptionOptions, "executor">;
}

export async function decorate(input: DecorateInput): Promise<Response> {
  const { c, ctx, model, payload, serverToolContext, sendRequest, getExtras, options } = input;
  const signal = c.req.raw.signal;
  try {
    const response = await withServerToolInterception(
      payload,
      serverToolContext,
      sendRequest,
      ctx.requestId,
      { ...options, signal },
    );
    const emitEnd = (error: unknown | null = null) => {
      const cancelled = error instanceof RequestCancelledError;
      const latencyMs = Math.round(performance.now() - ctx.startTime);
      const level: "info" | "error" = error && !cancelled ? "error" : "info";
      const msg = `${error ? (cancelled ? "cancelled" : "error") : "200"} ${model} ${latencyMs}ms (server-tools)`;
      const data = {
        ...requestIdentity(ctx),
        model,
        resolvedModel: response.model,
        inputTokens: response.usage?.input_tokens ?? 0,
        outputTokens: response.usage?.output_tokens ?? 0,
        latencyMs,
        ttftMs: null,
        processingMs: null,
        status: error ? (cancelled ? "cancelled" : "error") : "success",
        statusCode: 200,
        upstreamStatus: 200,
        serverToolsUsed: true,
        ...(getExtras?.() ?? {}),
        stopReason: response.stop_reason,
        ...(error ? { error: extractErrorDetails(error).errorDetail } : {}),
      };
      ctx.onComplete?.({ level, msg, data });
      if (ctx.emitLogs === false) return;
      logEmitter.emitLog({
        ts: Date.now(),
        level,
        type: "request_end",
        requestId: ctx.requestId,
        msg,
        data,
      });
    };
    if (ctx.stream) return streamAnthropicResponse(c, response, emitEnd);
    emitEnd();
    return c.json(response as unknown as Record<string, unknown>);
  } catch (err) {
    const error = normalizeRequestError(err, signal);
    const cancelled = error instanceof RequestCancelledError;
    const latencyMs = Math.round(performance.now() - ctx.startTime);
    const { errorDetail, upstreamStatus, statusCode } = extractErrorDetails(error);
    const level: "info" | "error" = cancelled ? "info" : "error";
    const msg = `${statusCode} ${model} ${latencyMs}ms (server-tools)`;
    const data = {
      ...requestIdentity(ctx),
      model,
      latencyMs,
      status: cancelled ? "cancelled" : "error",
      statusCode,
      upstreamStatus,
      error: errorDetail,
      serverToolsUsed: true,
      ...(getExtras?.() ?? {}),
    };
    ctx.onComplete?.({ level, msg, data });
    if (ctx.emitLogs !== false) {
      logEmitter.emitLog({
        ts: Date.now(),
        level,
        type: "request_end",
        requestId: ctx.requestId,
        msg,
        data,
      });
    }
    throw error;
  }
}
