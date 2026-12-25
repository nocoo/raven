import { expect, test } from "bun:test";
import { ClientInputError } from "../../src/lib/error";
import { geminiSchema, geminiToChat, parseGeminiRequest } from "../../src/protocols/gemini/request";
import {
  chatChunkToGemini,
  chatToGemini,
  createGeminiStream,
  finishGeminiStream,
  geminiError,
  geminiFinish,
  geminiFunctionCall,
  geminiUsage,
  GeminiUpstreamError,
} from "../../src/protocols/gemini/response";
import { chatResponse } from "../helpers/proxy-harness";

const contents = [{ role: "user", parts: [{ text: "Hello" }] }];
const convert = (body: unknown) => geminiToChat(parseGeminiRequest(body, "raw-model", false));
const call = (name = "read", id?: string) => ({ functionCall: { name, ...(id ? { id } : {}) } });
const result = (name = "read", id?: string) => ({
  functionResponse: { name, response: { output: "file" }, ...(id ? { id } : {}) },
});
const functions = [{ functionDeclarations: [{ name: "read" }, { name: "search" }] }];

test("Google contents, system text, inline images and generation controls map to Chat", () => {
  const payload = geminiToChat(
    parseGeminiRequest(
      {
        contents: [
          { parts: [{ text: "What?" }, { inlineData: { mimeType: "image/png", data: "AA==" } }] },
        ],
        systemInstruction: { parts: [{ text: "First" }, { text: "Second" }] },
        generationConfig: {
          temperature: 0.5,
          topP: 0.8,
          topK: null,
          candidateCount: 1,
          maxOutputTokens: 40,
          stopSequences: ["END"],
          presencePenalty: 1,
          frequencyPenalty: -1,
          seed: 42,
          thinkingConfig: { thinkingLevel: "HIGH" },
        },
      },
      "gemini-raw-id",
      true,
    ),
  );
  expect(payload).toEqual({
    model: "gemini-raw-id",
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: "system", content: "First\nSecond" },
      {
        role: "user",
        content: [
          { type: "text", text: "What?" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
        ],
      },
    ],
    temperature: 0.5,
    top_p: 0.8,
    max_tokens: 40,
    stop: ["END"],
    presence_penalty: 1,
    frequency_penalty: -1,
    seed: 42,
    reasoning_effort: "high",
  });
});

test.each(["minimal", "low", "medium", "high", "xhigh"])(
  "Gemini thinking level maps to the requested Chat effort %s",
  (effort) => {
    for (const thinkingLevel of [effort, effort.toUpperCase()]) {
      expect(
        convert({ contents, generationConfig: { thinkingConfig: { thinkingLevel } } })
          .reasoning_effort,
      ).toBe(effort);
    }
  },
);

test("parallel tools preserve IDs, arguments and matching results", () => {
  const payload = convert({
    contents: [
      ...contents,
      {
        role: "model",
        parts: [
          { text: "private thought", thought: true },
          { ...call("read", "a"), thoughtSignature: "skip_thought_signature_validator" },
          { functionCall: { name: "read", id: "b", args: { path: "two" } } },
        ],
      },
      { role: "user", parts: [result("read", "b"), result("read", "a"), { text: "Continue" }] },
    ],
  });
  expect(payload.messages[1]).toEqual({
    role: "assistant",
    content: null,
    tool_calls: [
      { id: "a", type: "function", function: { name: "read", arguments: "{}" } },
      { id: "b", type: "function", function: { name: "read", arguments: '{"path":"two"}' } },
    ],
  });
  expect(payload.messages.slice(2)).toEqual([
    { role: "tool", tool_call_id: "b", content: '{"output":"file"}' },
    { role: "tool", tool_call_id: "a", content: '{"output":"file"}' },
    { role: "user", content: [{ type: "text", text: "Continue" }] },
  ]);
});

test("tool resolution hints apply only to image results", () => {
  const turns = [{ role: "model", parts: [call("read", "a")] }];
  const response = result("read", "a").functionResponse;
  const inlineData = { mimeType: "image/png", data: "AA==" };
  for (const level of [
    "MEDIA_RESOLUTION_LOW",
    "MEDIA_RESOLUTION_MEDIUM",
    "MEDIA_RESOLUTION_HIGH",
  ]) {
    const mediaResolution = { level };
    const image = { ...response, parts: [{ inlineData }] };
    for (const part of [
      { functionResponse: image, mediaResolution },
      { functionResponse: { ...response, parts: [{ inlineData, mediaResolution }] } },
    ]) {
      expect(convert({ contents: [...turns, { parts: [part] }] }).messages).toHaveLength(3);
    }
    for (const part of [
      { functionResponse: response, mediaResolution },
      { functionResponse: { ...response, parts: [] }, mediaResolution },
      { functionResponse: image, mediaResolution, unknown: true },
      { functionResponse: { ...response, parts: [{ inlineData, mediaResolution, unknown: 1 }] } },
      { text: "test", mediaResolution },
      { inlineData, mediaResolution },
    ]) {
      expect(() => parseGeminiRequest({ contents: [{ parts: [part] }] }, "raw", false)).toThrow(
        ClientInputError,
      );
    }
  }
});

test("parallel tool images follow all matched results and retain their call and display names", () => {
  const imageResult = (id: string, inlineData: Record<string, string>) => ({
    functionResponse: {
      id,
      name: "read_file",
      response: { output: id },
      parts: [{ inlineData }],
    },
  });
  const png = imageResult("b", { mimeType: "image/png", data: "AQI=", displayName: "second.png" });
  const jpeg = imageResult("a", { mimeType: "image/jpeg", data: "AwQ=" });
  const turns = [
    { role: "model", parts: [call("read_file", "a"), call("read_file", "b")] },
    { role: "model", parts: [png] },
    { role: "model", parts: [jpeg] },
    { role: "user", parts: [{ text: "Compare them" }] },
  ];
  const messages = convert({ contents: turns }).messages;
  expect(messages.slice(1)).toEqual([
    {
      role: "tool",
      tool_call_id: "b",
      content:
        '{"response":{"output":"b"},"attachments":[{"number":1,"displayName":"second.png"}]}',
    },
    {
      role: "tool",
      tool_call_id: "a",
      content: '{"response":{"output":"a"},"attachments":[{"number":2}]}',
    },
    {
      role: "user",
      content: [
        { type: "text", text: "Tool result image 1" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AQI=" } },
        { type: "text", text: "Tool result image 2" },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,AwQ=" } },
      ],
    },
    { role: "user", content: [{ type: "text", text: "Compare them" }] },
  ]);
  expect(
    convert({ contents: [turns[0], { role: "model", parts: [png, jpeg] }, turns[3]] }).messages,
  ).toEqual(messages);
});

test.each([
  { inlineData: { mimeType: "application/pdf", data: "AA==" } },
  { inlineData: { mimeType: "image/png", data: "bad" } },
  { fileData: { mimeType: "image/png", fileUri: "https://example.test/image.png" } },
])("unsupported tool attachments fail at the Gemini boundary", (part) => {
  expect(() =>
    convert({
      contents: [
        { role: "model", parts: [call("read", "a")] },
        {
          parts: [{ functionResponse: { ...result("read", "a").functionResponse, parts: [part] } }],
        },
      ],
    }),
  ).toThrow(ClientInputError);
});

test("name-only Google tools receive stable IDs and can respond across contents", () => {
  const payload = convert({
    contents: [
      { role: "model", parts: [call(), call("search")] },
      { parts: [result()] },
      { parts: [result("search")] },
    ],
  });
  expect(payload.messages[0]?.tool_calls?.map((item) => item.id)).toEqual([
    "gemini_0_0",
    "gemini_0_1",
  ]);
  expect(payload.messages.slice(1).map((item) => item.tool_call_id)).toEqual([
    "gemini_0_0",
    "gemini_0_1",
  ]);
});

test("Antigravity replays unsigned calls and model-role tool results across turns", () => {
  const marker = btoa("skip_thought_signature_validator");
  const payload = convert({
    contents: [
      ...contents,
      {
        role: "model",
        parts: [
          { ...call("read", "a"), thoughtSignature: marker },
          { functionCall: { id: "b", name: "read", args: { path: "two" } } },
        ],
      },
      { role: "model", parts: [result("read", "b")] },
      { role: "model", parts: [result("read", "a")] },
      { role: "user", parts: [{ text: "Continue" }] },
    ],
  });
  expect(payload.messages.slice(1)).toEqual([
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "a", type: "function", function: { name: "read", arguments: "{}" } },
        { id: "b", type: "function", function: { name: "read", arguments: '{"path":"two"}' } },
      ],
    },
    { role: "tool", tool_call_id: "b", content: '{"output":"file"}' },
    { role: "tool", tool_call_id: "a", content: '{"output":"file"}' },
    { role: "user", content: [{ type: "text", text: "Continue" }] },
  ]);
});

test.each([
  {},
  { contents: [] },
  { contents, unknown: true },
  { contents, safetySettings: [] },
  { contents, generationConfig: { topK: 64 } },
  { contents, generationConfig: { candidateCount: 2 } },
  { contents, generationConfig: { thinkingConfig: { thinkingBudget: 1024 } } },
  { contents, generationConfig: { thinkingConfig: { thinkingLevel: "MAX" } } },
  { contents, tools: [{ googleSearch: {} }] },
  { contents: [{ parts: [{ fileData: { fileUri: "gs://private" } }] }] },
  { contents: [{ parts: [{ inlineData: { mimeType: "audio/wav", data: "AA==" } }] }] },
  { contents: [{ parts: [{ inlineData: { mimeType: "image/png", data: "bad" } }] }] },
  { contents: [{ role: "model", parts: [{ text: "x", thoughtSignature: "opaque" }] }] },
  { contents: [{ role: "model", parts: [{ ...call(), thoughtSignature: "opaque" }] }] },
  { contents: [{ role: "model", parts: [{ ...call(), thoughtSignature: btoa("opaque") }] }] },
])("unsupported Gemini request %# fails at the boundary", (body) => {
  expect(() => convert(body)).toThrow(ClientInputError);
});

test.each(
  [
    [{ parts: [{ text: "x", thought: true }] }],
    [{ role: "model", parts: [{ inlineData: { mimeType: "image/png", data: "AA==" } }] }],
    [{ parts: [call()] }],
    [{ role: "model", parts: [result()] }],
    [
      { role: "model", parts: [call("read", "a")] },
      { role: "model", parts: [result("read")] },
    ],
    [
      { role: "model", parts: [call("read", "a")] },
      { role: "model", parts: [result("read", "b")] },
    ],
    [
      { role: "model", parts: [call("read", "a")] },
      { role: "model", parts: [result("other", "a")] },
    ],
    [
      { role: "model", parts: [call("read", "a")] },
      { role: "model", parts: [result("read", "a"), { text: "another message" }] },
    ],
    [{ parts: [result()] }],
    [{ role: "model", parts: [call()] }],
    [{ role: "model", parts: [call("read", "a"), call("read", "a")] }],
    [{ role: "model", parts: [call(), call()] }, { parts: [result()] }],
    [{ role: "model", parts: [call("read", "a")] }, { parts: [result("search", "a")] }],
    [{ role: "model", parts: [call()] }, { parts: [{ text: "interruption" }] }],
    [
      { role: "model", parts: [call()] },
      { role: "model", parts: [{ text: "interruption" }] },
    ],
    [{ role: "model", parts: [{ text: "hidden", thought: true }] }],
  ].map((history) => [history] as const),
)("invalid tool/history relationship %# fails without dropping a message", (history) => {
  expect(() => convert({ contents: history })).toThrow(ClientInputError);
});

test("Google schemas normalize recursively; JSON Schema passes through", () => {
  const schema = {
    type: "OBJECT",
    propertyOrdering: ["x"],
    properties: { x: { type: "ARRAY", items: { type: "STRING", nullable: true } } },
    anyOf: [{ type: "OBJECT" }],
    oneOf: [{}],
    allOf: [{}],
  };
  const expected = {
    type: "object",
    properties: { x: { type: "array", items: { type: ["string", "null"] } } },
    anyOf: [{ type: "object" }],
    oneOf: [{}],
    allOf: [{}],
  };
  expect(geminiSchema(schema)).toEqual(expected);
  expect(geminiSchema({ nullable: true })).toEqual({});
  expect(schema.type).toBe("OBJECT");
  expect(
    convert({
      contents,
      generationConfig: { responseMimeType: "application/json", responseSchema: schema },
      tools: [
        { functionDeclarations: [{ name: "read", description: "Read", parameters: schema }] },
      ],
    }),
  ).toMatchObject({
    response_format: {
      type: "json_schema",
      json_schema: { name: "gemini_response", schema: expected },
    },
    tools: [{ type: "function", function: { description: "Read", parameters: expected } }],
  });
  expect(
    convert({
      contents,
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: expected },
      tools: [{ functionDeclarations: [{ name: "read", parametersJsonSchema: expected }] }],
    }),
  ).toMatchObject({
    response_format: { json_schema: { schema: expected } },
    tools: [{ function: { parameters: expected } }],
  });
  expect(
    convert({ contents, generationConfig: { responseMimeType: "application/json" } })
      .response_format,
  ).toEqual({ type: "json_object" });
});

for (const [index, schema] of [
  null,
  [],
  false,
  { properties: null },
  { properties: [] },
  { properties: { x: null } },
  { items: [] },
  { anyOf: "bad" },
  { oneOf: [null] },
].entries()) {
  test(`malformed schema ${index} is a client error`, () => {
    expect(() => geminiSchema(schema)).toThrow(ClientInputError);
  });
}

test.each([
  { generationConfig: { responseSchema: {}, responseJsonSchema: {} } },
  { generationConfig: { responseSchema: {} } },
  { generationConfig: { thinkingConfig: { thinkingLevel: "LOW", thinkingBudget: 0 } } },
  {
    tools: [{ functionDeclarations: [{ name: "read", parameters: {}, parametersJsonSchema: {} }] }],
  },
  { tools: [{ functionDeclarations: [{ name: "read" }, { name: "read" }] }] },
  {
    tools: functions,
    toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["missing"] } },
  },
  {
    tools: functions,
    toolConfig: { functionCallingConfig: { mode: "AUTO", allowedFunctionNames: ["read"] } },
  },
  { toolConfig: { functionCallingConfig: { mode: "ANY" } } },
])("conflicting generation/tool controls %# reject before sending", (fields) => {
  expect(() => convert({ contents, ...fields })).toThrow(ClientInputError);
});

test.each([
  [
    { mode: "ANY", allowedFunctionNames: ["read"] },
    { type: "function", function: { name: "read" } },
    1,
  ],
  [{ mode: "ANY", allowedFunctionNames: ["read", "search"] }, "required", 2],
  [{ mode: "ANY" }, "required", 2],
  [{ mode: "NONE" }, "none", 2],
  [{ mode: "AUTO" }, "auto", 2],
  [{}, "auto", 2],
])("tool choice %# preserves the allowed set", (choice, expected, count) => {
  const payload = convert({
    contents,
    tools: functions,
    toolConfig: { functionCallingConfig: choice },
  });
  expect<unknown>(payload.tool_choice).toEqual(expected);
  expect(payload.tools).toHaveLength(count as number);
  expect(payload.tools?.[0]?.function.parameters).toEqual({ type: "object", properties: {} });
});

test("automatic and disabled thinking remain distinct", () => {
  expect(
    convert({ contents, generationConfig: { thinkingConfig: { thinkingBudget: -1 } } })
      .reasoning_effort,
  ).toBeUndefined();
  expect(
    convert({ contents, generationConfig: { thinkingConfig: { thinkingBudget: 0 } } })
      .reasoning_effort,
  ).toBe("none");
});

test("JSON generation preserves text, requested thoughts, function IDs and usage", () => {
  const body = {
    ...chatResponse(),
    choices: [
      {
        index: 0,
        finish_reason: "tool_calls",
        message: {
          reasoning_content: "Thinking",
          content: "Read",
          tool_calls: [
            { id: "a", type: "function", function: { name: "read", arguments: '{"path":"one"}' } },
          ],
        },
      },
    ],
  };
  const converted = chatToGemini(body, true);
  expect(converted.candidates[0]).toEqual({
    index: 0,
    content: {
      role: "model",
      parts: [
        { text: "Thinking", thought: true },
        { text: "Read" },
        { functionCall: { id: "a", name: "read", args: { path: "one" } } },
      ],
    },
    finishReason: "STOP",
  });
  expect(converted).toMatchObject({
    modelVersion: "chosen-model",
    responseId: "chat-fixture",
    usageMetadata: {
      promptTokenCount: 10,
      candidatesTokenCount: 2,
      totalTokenCount: 12,
      cachedContentTokenCount: 4,
    },
  });
  expect(chatToGemini(body, false).candidates[0]?.content.parts).toHaveLength(2);
  expect(
    chatToGemini(
      {
        choices: [
          { index: 0, finish_reason: "content_filter", message: { content: null, refusal: "No" } },
        ],
      },
      false,
    ),
  ).toEqual({
    candidates: [
      { index: 0, content: { role: "model", parts: [{ text: "No" }] }, finishReason: "SAFETY" },
    ],
  });
  expect(geminiFinish("length")).toBe("MAX_TOKENS");
  expect(geminiFinish("content_filter")).toBe("SAFETY");
  expect(geminiError(418, "message").error.status).toBe("UNKNOWN");
});

for (const [index, body] of [
  null,
  [],
  { error: {} },
  {},
  { choices: [] },
  { choices: [null] },
  { choices: [{ index: -1, message: {} }] },
  { choices: [{ index: 0, message: null }] },
  { choices: [{ index: 0, message: { content: [] } }] },
  { choices: [{ index: 0, message: { tool_calls: {} }, finish_reason: "tool_calls" }] },
  {
    choices: [
      { index: 0, message: { tool_calls: [{ type: "custom" }] }, finish_reason: "tool_calls" },
    ],
  },
  { choices: [{ index: 0, message: {}, finish_reason: "unknown" }] },
].entries()) {
  test(`malformed or failed upstream JSON ${index} never becomes a successful candidate`, () => {
    expect(() => chatToGemini(body, false)).toThrow(GeminiUpstreamError);
  });
}

test.each([
  [null, "read", "{}"],
  ["a", "", "{}"],
  ["a", "read", null],
  ["a", "read", "{"],
  ["a", "read", "[]"],
])("invalid upstream function %# rejects", (id, name, args) => {
  expect(() => geminiFunctionCall(id, name, args)).toThrow(GeminiUpstreamError);
});

test("usage preserves absence and zero without fabricating token buckets", () => {
  expect(geminiUsage(null)).toBeUndefined();
  expect(geminiUsage({})).toBeUndefined();
  expect(
    geminiUsage({
      prompt_tokens: 0,
      completion_tokens: -1,
      total_tokens: 1.2,
      prompt_tokens_details: { cached_tokens: "4" },
    }),
  ).toEqual({ promptTokenCount: 0 });
});

test.each([{ completion_tokens_details: { reasoning_tokens: 8 } }, { reasoning_tokens: 8 }])(
  "usage separates thought tokens from candidate tokens: %j",
  (details) => {
    expect(
      geminiUsage({ prompt_tokens: 10, completion_tokens: 24, total_tokens: 34, ...details }),
    ).toEqual({
      promptTokenCount: 10,
      candidatesTokenCount: 16,
      thoughtsTokenCount: 8,
      totalTokenCount: 34,
    });
  },
);

test("partial and inconsistent thought usage never fabricates candidate counts", () => {
  expect(geminiUsage({ completion_tokens_details: { reasoning_tokens: 8 } })).toEqual({
    thoughtsTokenCount: 8,
  });
  expect(
    geminiUsage({ completion_tokens: 0, completion_tokens_details: { reasoning_tokens: 0 } }),
  ).toEqual({ candidatesTokenCount: 0, thoughtsTokenCount: 0 });
  for (const reasoning_tokens of [-1, 25, 1.5, "8"]) {
    expect(
      geminiUsage({ completion_tokens: 24, completion_tokens_details: { reasoning_tokens } }),
    ).toEqual({ candidatesTokenCount: 24 });
  }
});

const chunk = (data: unknown, event: string | null = null) => ({
  data: typeof data === "string" ? data : JSON.stringify(data),
  event,
  id: null,
  retry: null,
});
const delta = (value: unknown, finish: string | null = null, index = 0) => ({
  choices: [{ index, delta: value, finish_reason: finish }],
});

test.each([
  ["length", undefined, "MAX_TOKENS"],
  ["content_filter", undefined, "SAFETY"],
  ["tool_calls", "Refused", "SAFETY"],
])("JSON and SSE with %s do not expose executable function calls", (reason, refusal, expected) => {
  for (const args of ['{"file_path":"fixture.txt"}', '{"file_path":']) {
    const tool = { id: "a", type: "function", function: { name: "read_file", arguments: args } };
    const message = { content: "Partial answer", refusal, tool_calls: [tool] };
    const json = chatToGemini({ choices: [{ index: 0, message, finish_reason: reason }] }, false);
    expect(json.candidates[0]?.finishReason).toBe(expected);
    expect(json.candidates[0]?.content.parts.some((part) => "functionCall" in part)).toBe(false);
    const state = createGeminiStream("fixture", false);
    const opening = chatChunkToGemini(
      chunk(delta({ ...message, tool_calls: [{ ...tool, index: 0 }] })),
      state,
    );
    const ending = chatChunkToGemini(chunk(delta({}, reason!)), state);
    const frames = [...opening, ...ending].map((event) => JSON.parse(event.data));
    expect(frames.at(-1).candidates[0].finishReason).toBe(expected);
    expect(JSON.stringify(frames)).not.toContain("functionCall");
    expect(chatChunkToGemini(chunk("[DONE]"), state)).toEqual([]);
    expect(finishGeminiStream(state)).toEqual([]);
  }
});

test("SSE assembles fragmented parallel tool calls and consumes late usage before DONE", () => {
  const state = createGeminiStream("requested", true);
  const send = (data: unknown) =>
    chatChunkToGemini(chunk(data), state).map((event) => JSON.parse(event.data));
  expect(send({ id: "response", model: "raw", ...delta({ role: "assistant" }) })).toEqual([]);
  expect(
    send(delta({ reasoning_content: "Think", content: "Read" }))[0].candidates[0].content.parts,
  ).toEqual([{ text: "Think", thought: true }, { text: "Read" }]);
  expect(
    send(
      delta({
        tool_calls: [
          { index: 0, id: "a", type: "function", function: { name: "re", arguments: '{"path":' } },
          { index: 1, id: "b", type: "function", function: { name: "search", arguments: "{" } },
        ],
      }),
    ),
  ).toEqual([]);
  expect(
    send(
      delta({
        tool_calls: [
          { index: 0, function: { name: "ad", arguments: '"one"}' } },
          { index: 1, function: { arguments: "}" } },
        ],
      }),
    ),
  ).toEqual([]);
  expect(send(delta({}, "tool_calls"))[0]).toMatchObject({
    modelVersion: "raw",
    responseId: "response",
    candidates: [
      {
        finishReason: "STOP",
        content: {
          parts: [
            { functionCall: { id: "a", name: "read", args: { path: "one" } } },
            { functionCall: { id: "b", name: "search", args: {} } },
          ],
        },
      },
    ],
  });
  expect(
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } })[0]
      .usageMetadata.totalTokenCount,
  ).toBe(13);
  expect(state.done).toBe(false);
  expect(send("[DONE]")).toEqual([]);
  expect(state.done).toBe(true);
  expect(finishGeminiStream(state)).toEqual([]);
  expect(send("ignored after terminal")).toEqual([]);
});

test("SSE refusal is safety; empty keepalives emit nothing", () => {
  const state = createGeminiStream("raw", false);
  expect(chatChunkToGemini(chunk(""), state)).toEqual([]);
  expect(chatChunkToGemini(chunk("   \t  "), state)).toEqual([]);
  expect(
    chatChunkToGemini(chunk(delta({ content: "", reasoning_content: "hidden" })), state),
  ).toEqual([]);
  chatChunkToGemini(chunk(delta({ refusal: "No" })), state);
  expect(
    JSON.parse(chatChunkToGemini(chunk(delta({}, "stop")), state)[0]!.data).candidates[0]
      .finishReason,
  ).toBe("SAFETY");
  expect(chatChunkToGemini(chunk("  [DONE]  "), state)).toEqual([]);
  expect(state.done).toBe(true);
});

test("SSE emits streamed function calls in ascending tool index order", () => {
  const state = createGeminiStream("raw", false);
  chatChunkToGemini(
    chunk(
      delta({
        tool_calls: [
          {
            index: 1,
            id: "call_second",
            type: "function",
            function: { name: "second", arguments: "{}" },
          },
          {
            index: 0,
            id: "call_first",
            type: "function",
            function: { name: "first", arguments: '{"x":1}' },
          },
        ],
      }),
    ),
    state,
  );
  const emitted = chatChunkToGemini(chunk(delta({}, "tool_calls")), state);
  expect(JSON.parse(emitted[0]!.data).candidates[0].content.parts).toEqual([
    { functionCall: { id: "call_first", name: "first", args: { x: 1 } } },
    { functionCall: { id: "call_second", name: "second", args: {} } },
  ]);
});

test.each([
  "garbage",
  null,
  {},
  delta({}, null, -1),
  delta(null),
  delta({ content: {} }),
  delta({ tool_calls: {} }),
  delta({ tool_calls: [{ index: 0, type: "custom" }] }),
  delta({ tool_calls: [{ index: -1 }] }),
  delta({ tool_calls: [{ index: 0, id: 1 }] }),
  delta({ tool_calls: [{ index: 0, function: { name: 1 } }] }),
  delta({ tool_calls: [{ index: 0, function: { arguments: {} } }] }),
  delta({ tool_calls: [{ index: 0 }] }, "tool_calls"),
  delta({}, "unknown"),
])("malformed upstream SSE %# fails explicitly", (body) => {
  expect(() => chatChunkToGemini(chunk(body), createGeminiStream("raw", false))).toThrow(
    GeminiUpstreamError,
  );
});

test("SSE rejects changed tool IDs, content after finish and incomplete choices", () => {
  const state = createGeminiStream("raw", false);
  chatChunkToGemini(chunk(delta({ tool_calls: [{ index: 0, id: "a" }] })), state);
  expect(() =>
    chatChunkToGemini(chunk(delta({ tool_calls: [{ index: 0, id: "b" }] })), state),
  ).toThrow("Unstable");
  expect(() => chatChunkToGemini(chunk("[DONE]"), state)).toThrow("Truncated");
  expect(() => chatChunkToGemini(chunk("[DONE]"), createGeminiStream("raw", false))).toThrow(
    "Truncated",
  );
  const finished = createGeminiStream("raw", false);
  chatChunkToGemini(chunk(delta({}, "stop")), finished);
  expect(() => chatChunkToGemini(chunk(delta({ content: "late" })), finished)).toThrow("finished");
  expect(() => finishGeminiStream(finished)).toThrow("terminator");
});

test.each(["error", null])("inline SSE errors terminate once (%s)", (event) => {
  const state = createGeminiStream("raw", false);
  const emitted = chatChunkToGemini(
    chunk(event ? {} : { error: { message: "private" } }, event),
    state,
  );
  expect(JSON.parse(emitted[0]!.data)).toEqual(geminiError(502, "Upstream stream failed"));
  expect(state.failed).toBe(true);
  expect(finishGeminiStream(state)).toEqual([]);
  expect(chatChunkToGemini(chunk("[DONE]"), state)).toEqual([]);
});

test("inline images accept large (>=32 MiB) valid Base64 payloads and reject malformed padding", () => {
  const large = `${"AAAA".repeat(8 * 1024 * 1024 - 1)}AA==`;
  const parsed = parseGeminiRequest(
    {
      contents: [
        { role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: large } }] },
      ],
    },
    "raw-model",
    false,
  );
  expect(parsed.contents).toHaveLength(1);
  for (const bad of ["AA=", "A===", "====", "AA=A", "bad!"]) {
    expect(() =>
      parseGeminiRequest(
        {
          contents: [
            { role: "user", parts: [{ inlineData: { mimeType: "image/png", data: bad } }] },
          ],
        },
        "raw-model",
        false,
      ),
    ).toThrow(ClientInputError);
  }
});

test("Chat-to-Gemini maps reasoning_text fallback, function_call finish, and empty streamed finish_reason", () => {
  expect(geminiFinish("function_call")).toBe("STOP");
  expect(
    chatToGemini(
      {
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: { reasoning_text: "Step", content: "Answer" },
          },
        ],
      },
      true,
    ).candidates[0]?.content.parts,
  ).toEqual([{ text: "Step", thought: true }, { text: "Answer" }]);
  expect(
    chatToGemini(
      {
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: { reasoning_content: "", reasoning_text: "Fallback", content: "Answer" },
          },
        ],
      },
      true,
    ).candidates[0]?.content.parts,
  ).toEqual([{ text: "Fallback", thought: true }, { text: "Answer" }]);
  expect(
    chatToGemini(
      {
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: {
              reasoning_content: "Primary",
              reasoning_text: "Secondary",
              content: "Answer",
            },
          },
        ],
      },
      true,
    ).candidates[0]?.content.parts,
  ).toEqual([{ text: "Primary", thought: true }, { text: "Answer" }]);
  expect(
    chatToGemini(
      {
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: { reasoning_text: "Hidden", content: "Answer" },
          },
        ],
      },
      false,
    ).candidates[0]?.content.parts,
  ).toEqual([{ text: "Answer" }]);
  for (const message of [
    { reasoning_text: 42 },
    { reasoning_content: "Primary", reasoning_text: 42 },
    { function_call: { name: "read", arguments: "{}" } },
  ]) {
    expect(() =>
      chatToGemini({ choices: [{ index: 0, finish_reason: "function_call", message }] }, true),
    ).toThrow(GeminiUpstreamError);
  }
  expect(
    chatToGemini(
      {
        choices: [
          {
            index: 0,
            finish_reason: "function_call",
            message: {
              content: null,
              tool_calls: [
                { id: "c1", type: "function", function: { name: "read", arguments: '{"p":"a"}' } },
              ],
            },
          },
        ],
      },
      false,
    ).candidates[0],
  ).toEqual({
    index: 0,
    content: {
      role: "model",
      parts: [{ functionCall: { id: "c1", name: "read", args: { p: "a" } } }],
    },
    finishReason: "STOP",
  });

  const state = createGeminiStream("raw-model", true);
  const mid = chatChunkToGemini(
    chunk(delta({ reasoning_content: "", reasoning_text: "Plan", content: "Hi" }, "")),
    state,
  ).map((event) => JSON.parse(event.data));
  expect(mid).toHaveLength(1);
  expect(mid[0].candidates[0].finishReason).toBeUndefined();
  expect(mid[0].candidates[0].content.parts).toEqual([
    { text: "Plan", thought: true },
    { text: "Hi" },
  ]);
  expect(state.choices.get(0)?.finished).toBe(false);
  expect(
    chatChunkToGemini(
      chunk(
        delta({
          tool_calls: [
            { index: 0, id: "c2", type: "function", function: { name: "read", arguments: "{}" } },
          ],
        }),
      ),
      state,
    ),
  ).toEqual([]);

  const end = chatChunkToGemini(chunk(delta({}, "function_call")), state).map((event) =>
    JSON.parse(event.data),
  );
  expect(end[0].candidates[0]).toEqual({
    index: 0,
    content: {
      role: "model",
      parts: [{ functionCall: { id: "c2", name: "read", args: {} } }],
    },
    finishReason: "STOP",
  });
  expect(chatChunkToGemini(chunk("[DONE]"), state)).toEqual([]);
  expect(finishGeminiStream(state)).toEqual([]);
  expect(() =>
    chatChunkToGemini(
      chunk(delta({ function_call: { name: "read", arguments: "{}" } })),
      createGeminiStream("raw-model", false),
    ),
  ).toThrow(GeminiUpstreamError);
});
