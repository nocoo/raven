import type { UpstreamRecord } from "../core/routing-types";
import {
  buildProviderAuthHeaders,
  copilotBaseUrl,
  copilotHeadersForToken,
} from "../lib/api-config";
import { HTTPError } from "../lib/error";
import { getProxyUrl } from "../lib/socks5-bridge";
import { state } from "../lib/state";
import { isTokenExpiredBody, noteLlm401, refreshNow } from "../lib/token-sentinel";
import { redactUpstreamText } from "../lib/upstream-operation";
import type { AnthropicMessagesPayload, AnthropicResponse } from "../protocols/anthropic/types";
import {
  decisionsFailed,
  type ImageEndpoint,
  nativeJsonError,
  type NativeJsonPayload,
  systemoneFailed,
  SystemoneUpstreamError,
} from "../protocols/native-json";
import { events, type ServerSentEvent } from "../util/sse";
import {
  hasAgentHistory,
  hasVisionContent,
  joinCustomApiUrl,
  prepareCopilotNativeRequest,
  sanitizeAnthropicPayload,
  withStreamingUsage,
} from "./copilot-payloads";
import {
  type ChatCompletionResponse,
  type ChatCompletionsPayload,
  type CopilotNativeJsonResult,
  CopilotNativeJsonUpstreamError,
  type EmbeddingRequest,
  type EmbeddingResponse,
  type ModelHttpConfig,
  type ResponsesPayload,
  type UpstreamResult,
} from "./types";

interface CopilotSendOpts {
  path: string;
  errorMessage: string;
  body: string;
  stream: boolean;
  vision?: boolean;
  initiator?: "agent" | "user";
  extraHeaders?: Record<string, string>;
  config?: ModelHttpConfig;
}

function snapshotCopilotAuth(opts: {
  vision?: boolean;
  initiator?: "agent" | "user";
  extraHeaders?: Record<string, string>;
}): { token: string; headers: Record<string, string> } {
  const token = state.copilotToken;
  if (!token) throw new Error("Copilot token not found");
  return {
    token,
    headers: {
      ...copilotHeadersForToken(state, token, opts.vision ?? false),
      ...(opts.initiator ? { "X-Initiator": opts.initiator } : {}),
      ...opts.extraHeaders,
    },
  };
}

export async function sendCopilot<Resp>(
  opts: CopilotSendOpts,
  signal?: AbortSignal,
): Promise<UpstreamResult<Resp>> {
  signal?.throwIfAborted();
  if (!state.copilotToken) throw new Error("Copilot token not found");
  const fetcher = opts.config?.fetch ?? fetch;
  const proxyUrl = getProxyUrl("copilot", state);

  const callOnce = async () => {
    signal?.throwIfAborted();
    const { token, headers } = snapshotCopilotAuth(opts);
    const response = await fetcher(`${copilotBaseUrl(state)}${opts.path}`, {
      method: "POST",
      signal,
      headers,
      body: opts.body,
      ...(proxyUrl ? { proxy: proxyUrl } : {}),
    } as RequestInit);
    return { response, usedToken: token };
  };

  const first = await callOnce();
  let response = first.response;

  if (response.status === 401 && opts.config?.allowReplay !== false) {
    const respBody = await response.text().catch(() => "");
    signal?.throwIfAborted();
    const tokenExpired = isTokenExpiredBody(401, respBody);
    noteLlm401(tokenExpired ? "token-expired" : "other-401");
    if (!tokenExpired) throw new HTTPError(opts.errorMessage, 401, respBody);

    const refreshed = await refreshNow("llm-401", first.usedToken);
    signal?.throwIfAborted();
    if (!refreshed.ok || !refreshed.tokenWasUpdated)
      throw new HTTPError(opts.errorMessage, 401, respBody);

    response = (await callOnce()).response;
  }

  if (!response.ok) throw await HTTPError.fromResponse(opts.errorMessage, response);
  return opts.stream
    ? (events(response, signal) as AsyncGenerator<ServerSentEvent>)
    : ((await response.json()) as Resp);
}

export function sendCopilotNative(
  payload: AnthropicMessagesPayload,
  options: { copilotModel: string; anthropicBeta?: string | null },
  config?: ModelHttpConfig,
  signal?: AbortSignal,
): Promise<UpstreamResult<AnthropicResponse>> {
  const prep = prepareCopilotNativeRequest(
    payload,
    options.copilotModel,
    options.anthropicBeta ?? null,
  );
  return sendCopilot<AnthropicResponse>(
    {
      path: "/v1/messages",
      errorMessage: "Failed to create native messages",
      body: prep.body,
      stream: prep.stream,
      vision: prep.visionRequest,
      initiator: prep.isAgentCall ? "agent" : "user",
      extraHeaders: {
        "anthropic-version": "2023-06-01",
        ...(prep.anthropicBeta ? { "anthropic-beta": prep.anthropicBeta } : {}),
      },
      ...(config ? { config } : {}),
    },
    signal,
  );
}

export function sendCopilotOpenAI(
  payload: ChatCompletionsPayload,
  config?: ModelHttpConfig,
  signal?: AbortSignal,
): Promise<UpstreamResult<ChatCompletionResponse>> {
  const vision = payload.messages.some(
    (m) => typeof m.content !== "string" && m.content?.some((c) => c.type === "image_url"),
  );
  const isAgent = payload.messages.some((m) => m.role === "assistant" || m.role === "tool");
  return sendCopilot<ChatCompletionResponse>(
    {
      path: "/chat/completions",
      errorMessage: "Failed to create chat completions",
      body: JSON.stringify(withStreamingUsage(payload, config?.requestUsage)),
      stream: !!payload.stream,
      vision,
      initiator: isAgent ? "agent" : "user",
      ...(config ? { config } : {}),
    },
    signal,
  );
}

export function sendCopilotResponses(
  payload: ResponsesPayload,
  config?: ModelHttpConfig,
  signal?: AbortSignal,
): Promise<UpstreamResult<unknown>> {
  return sendCopilot<unknown>(
    {
      path: "/responses",
      errorMessage: "Failed to create responses",
      body: JSON.stringify(payload),
      stream: !!payload.stream,
      vision: hasVisionContent(payload),
      initiator: hasAgentHistory(payload) ? "agent" : "user",
      ...(config ? { config } : {}),
    },
    signal,
  );
}

export function sendCopilotEmbeddings(
  payload: EmbeddingRequest,
  config?: ModelHttpConfig,
  signal?: AbortSignal,
): Promise<UpstreamResult<EmbeddingResponse>> {
  return sendCopilot<EmbeddingResponse>(
    {
      path: "/embeddings",
      errorMessage: "Failed to create embeddings",
      body: JSON.stringify(payload),
      stream: false,
      ...(config ? { config } : {}),
    },
    signal,
  );
}

export type NativeJsonKind = "systemone" | "decisions" | "images";

export async function sendCopilotNativeJson(
  kind: NativeJsonKind,
  payload: NativeJsonPayload,
  opts: { imageEndpoint?: ImageEndpoint; config?: ModelHttpConfig } = {},
  signal?: AbortSignal,
): Promise<CopilotNativeJsonResult> {
  signal?.throwIfAborted();
  const baseUrl = state.copilotApiBaseUrl;
  if (!baseUrl)
    throw new Error(
      `Copilot token has no API endpoint for ${kind === "systemone" ? "systemone" : "native JSON"}`,
    );
  const { token, headers } = snapshotCopilotAuth({
    initiator: "user",
    extraHeaders: { accept: "application/json" },
  });
  const path =
    kind === "systemone"
      ? "/v1/systemone"
      : kind === "decisions"
        ? "/v1/decisions"
        : (opts.imageEndpoint ?? "/v1/images/generations");
  const UpstreamErr =
    kind === "systemone" ? SystemoneUpstreamError : CopilotNativeJsonUpstreamError;
  const failedCheck =
    kind === "systemone"
      ? systemoneFailed
      : kind === "decisions"
        ? decisionsFailed
        : nativeJsonError;

  const requestHeaders = new Headers(headers);
  let body: BodyInit;
  if (path === "/v1/images/edits") {
    if (!(payload.form instanceof FormData))
      throw new Error("Image edits requires a multipart payload");
    const form = new FormData();
    for (const [name, value] of payload.form)
      form.append(name, name === "model" ? payload.model : value);
    body = form;
    requestHeaders.delete("content-type");
  } else {
    body = JSON.stringify(payload);
  }

  const proxy = getProxyUrl("copilot", state);
  const fetcher = opts.config?.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetcher(`${baseUrl}${path}`, {
      method: "POST",
      headers: requestHeaders,
      signal,
      redirect: "manual",
      body,
      ...(proxy ? { proxy } : {}),
    } as RequestInit);
  } catch {
    signal?.throwIfAborted();
    throw new UpstreamErr(`Copilot ${kind} transport failed`);
  }

  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  const json = contentType === "application/json" || contentType?.endsWith("+json") === true;
  if (contentType === "text/event-stream" || (response.ok && !json)) {
    await response.body?.cancel();
    if (!response.ok) throw new HTTPError(`Copilot ${kind} did not return JSON`, response.status);
    throw new UpstreamErr(`Copilot ${kind} did not return JSON`);
  }

  let raw: string;
  try {
    raw = await response.text();
  } catch {
    signal?.throwIfAborted();
    throw new UpstreamErr(`Copilot ${kind} response read failed`);
  }

  let data: unknown = null;
  try {
    data = JSON.parse(raw);
  } catch {
    if (response.ok && json) throw new UpstreamErr(`Copilot ${kind} returned invalid JSON`);
  }
  const failed = !response.ok || (json && failedCheck(data));
  const text = failed ? redactUpstreamText(raw, [token]).slice(0, 8192) : raw;
  if (failed) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return {
    status: response.status,
    contentType: json ? "application/json" : "text/plain",
    text,
    data,
    failed,
  };
}

export async function sendCustom<Resp>(
  provider: UpstreamRecord,
  path: "chat/completions" | "messages" | "responses",
  payload: unknown,
  stream: boolean,
  config?: ModelHttpConfig,
  signal?: AbortSignal,
): Promise<UpstreamResult<Resp>> {
  signal?.throwIfAborted();
  const defaultFormat =
    path === "messages"
      ? "anthropic_messages"
      : path === "responses"
        ? "responses"
        : "chat_completions";
  const bodyObj =
    path === "messages"
      ? sanitizeAnthropicPayload(payload as AnthropicMessagesPayload)
      : path === "chat/completions"
        ? withStreamingUsage(payload as ChatCompletionsPayload, config?.requestUsage)
        : payload;
  const proxyUrl = getProxyUrl(provider, state);
  const response = await (config?.fetch ?? fetch)(joinCustomApiUrl(provider.base_url, path), {
    method: "POST",
    signal,
    headers: buildProviderAuthHeaders({
      format: provider.format ?? defaultFormat,
      api_key: provider.api_key,
      auth_style: provider.auth_style,
    }),
    body: JSON.stringify(bodyObj),
    ...(proxyUrl ? { proxy: proxyUrl } : {}),
  } as RequestInit);

  if (!response.ok) {
    throw await HTTPError.fromResponse(
      `Upstream ${provider.name} returned ${response.status}`,
      response,
    );
  }
  return stream
    ? (events(response, signal) as AsyncGenerator<ServerSentEvent>)
    : ((await response.json()) as Resp);
}
