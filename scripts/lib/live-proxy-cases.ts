import type {
  ClientProtocol,
  StrategyName,
  UpstreamProtocol,
} from "../../packages/proxy/src/core/router";

export type LiveProtocol = "chat" | "messages" | "responses" | "gemini";
export type LiveKind = "text" | "tool" | "continuation";

export interface LiveCase {
  id: string;
  model: string;
  resolvedModel: string;
  protocol: LiveProtocol;
  stream: boolean;
  kind: LiveKind;
  marker: string;
  path: string;
  clientFormat: ClientProtocol;
  upstreamFormat: UpstreamProtocol;
  strategy: StrategyName;
  body: Record<string, unknown>;
}

const models = ["gemini-4-neon", "grok-4.7", "gpt-5.6-sol"];
const baseProtocols: LiveProtocol[] = ["chat", "responses", "messages"];
const geminiModels = new Set(["gemini-4-neon"]);
const protocolsFor = (model: string): LiveProtocol[] =>
  geminiModels.has(model) ? [...baseProtocols, "gemini"] : baseProtocols;
const paths = {
  chat: "/v1/chat/completions",
  messages: "/v1/messages",
  responses: "/v1/responses",
};
const clientFormats = {
  chat: "openai",
  messages: "anthropic",
  responses: "responses",
  gemini: "gemini",
} as const;

function makeCase(
  model: string,
  protocol: LiveProtocol,
  kind: LiveKind,
  stream: boolean,
): LiveCase {
  const resolvedModel = model === "auto" ? "gpt-5.6-sol" : model;
  const upstreamFormat: UpstreamProtocol =
    resolvedModel === "gemini-4-neon" ? "openai" : "responses";
  const strategy: StrategyName =
    protocol === "gemini"
      ? "gemini-chat"
      : protocol === "chat"
        ? upstreamFormat === "openai"
          ? "copilot-openai-direct"
          : "copilot-chat-via-responses"
        : protocol === "messages"
          ? upstreamFormat === "openai"
            ? "copilot-translated"
            : "protocol-converted"
          : upstreamFormat === "responses"
            ? "copilot-responses"
            : "protocol-converted";
  const id = `${model}.${protocol}.${kind}.${stream ? "sse" : "json"}`;
  const marker = `RAVEN_${id.replaceAll(/[^a-zA-Z0-9]/g, "_").toUpperCase()}`;
  const prompt =
    kind === "tool"
      ? `Call echo exactly once with text equal to ${marker}. Do not answer in prose.`
      : kind === "continuation"
        ? "The echo tool has already returned. Reply only with its returned text. Do not call any tools."
        : `Reply with exactly ${marker}. Do not add any other text.`;
  const parameters = {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
    additionalProperties: false,
  };
  const definition = {
    name: "echo",
    description: "Return the supplied text unchanged.",
    parameters,
  };
  const argumentsText = JSON.stringify({ text: marker });
  const callId = "call_raven_echo";
  let body: Record<string, unknown>;
  if (protocol === "chat") {
    body = {
      model,
      stream,
      max_tokens: 1024,
      messages:
        kind === "continuation"
          ? [
              { role: "user", content: "Call echo and report its result." },
              {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: callId,
                    type: "function",
                    function: { name: "echo", arguments: argumentsText },
                  },
                ],
              },
              { role: "tool", tool_call_id: callId, content: marker },
              { role: "user", content: prompt },
            ]
          : [{ role: "user", content: prompt }],
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      ...(kind === "text" ? {} : { tools: [{ type: "function", function: definition }] }),
      ...(kind === "tool" ? { tool_choice: { type: "function", function: { name: "echo" } } } : {}),
    };
  } else if (protocol === "messages") {
    body = {
      model,
      stream,
      max_tokens: 1024,
      messages:
        kind === "continuation"
          ? [
              { role: "user", content: "Call echo and report its result." },
              {
                role: "assistant",
                content: [{ type: "tool_use", id: callId, name: "echo", input: { text: marker } }],
              },
              {
                role: "user",
                content: [
                  { type: "tool_result", tool_use_id: callId, content: marker },
                  { type: "text", text: prompt },
                ],
              },
            ]
          : [{ role: "user", content: prompt }],
      ...(kind === "text"
        ? {}
        : {
            tools: [
              {
                name: definition.name,
                description: definition.description,
                input_schema: parameters,
              },
            ],
          }),
      ...(kind === "tool" ? { tool_choice: { type: "tool", name: "echo" } } : {}),
    };
  } else if (protocol === "gemini") {
    body = {
      generationConfig: { maxOutputTokens: 1024 },
      contents:
        kind === "continuation"
          ? [
              { role: "user", parts: [{ text: "Call echo and report its result." }] },
              {
                role: "model",
                parts: [{ functionCall: { id: callId, name: "echo", args: { text: marker } } }],
              },
              {
                role: "user",
                parts: [
                  { functionResponse: { id: callId, name: "echo", response: { result: marker } } },
                  { text: prompt },
                ],
              },
            ]
          : [{ role: "user", parts: [{ text: prompt }] }],
      ...(kind === "text"
        ? {}
        : {
            tools: [
              {
                functionDeclarations: [
                  {
                    name: definition.name,
                    description: definition.description,
                    parametersJsonSchema: parameters,
                  },
                ],
              },
            ],
          }),
      ...(kind === "tool"
        ? { toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["echo"] } } }
        : {}),
    };
  } else {
    body = {
      model,
      stream,
      max_output_tokens: 1024,
      input:
        kind === "continuation"
          ? [
              { role: "user", content: "Call echo and report its result." },
              { type: "function_call", call_id: callId, name: "echo", arguments: argumentsText },
              { type: "function_call_output", call_id: callId, output: marker },
              { role: "user", content: prompt },
            ]
          : [{ role: "user", content: prompt }],
      ...(kind === "text" ? {} : { tools: [{ type: "function", ...definition }] }),
      ...(kind === "tool" ? { tool_choice: { type: "function", name: "echo" } } : {}),
    };
  }
  return {
    id,
    model,
    resolvedModel,
    protocol,
    stream,
    kind,
    marker,
    path:
      protocol === "gemini"
        ? `/v1beta/models/${model}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`
        : paths[protocol],
    clientFormat: clientFormats[protocol],
    upstreamFormat,
    strategy,
    body,
  };
}

const textCases = models.flatMap((model) =>
  protocolsFor(model).flatMap((protocol) =>
    [false, true].map((stream) => makeCase(model, protocol, "text", stream)),
  ),
);

export const liveCases: readonly LiveCase[] = [
  ...textCases.filter((item) => item.clientFormat === item.upstreamFormat),
  ...textCases.filter((item) => item.clientFormat !== item.upstreamFormat),
  ...baseProtocols.flatMap((protocol) =>
    [false, true].map((stream) => makeCase("auto", protocol, "text", stream)),
  ),
  ...models.flatMap((model) =>
    protocolsFor(model).flatMap((protocol) =>
      [false, true].map((stream) => makeCase(model, protocol, "tool", stream)),
    ),
  ),
  ...models.flatMap((model) =>
    protocolsFor(model).map((protocol) => makeCase(model, protocol, "continuation", false)),
  ),
];

export function selectLiveCases(ids: readonly string[]): readonly LiveCase[] {
  for (const id of ids)
    if (!liveCases.some((item) => item.id === id)) throw new Error(`Unknown live case: ${id}`);
  return ids.length ? liveCases.filter((item) => ids.includes(item.id)) : liveCases;
}
