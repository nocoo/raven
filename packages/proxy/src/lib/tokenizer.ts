import type { Model } from "../services/github";
import type {
  ChatCompletionsPayload,
  ContentPart,
  Message,
  ToolCall,
} from "../upstream/copilot-openai";

const ENCODINGS = {
  o200k_base: () => import("gpt-tokenizer/encoding/o200k_base"),
  cl100k_base: () => import("gpt-tokenizer/encoding/cl100k_base"),
  p50k_base: () => import("gpt-tokenizer/encoding/p50k_base"),
  p50k_edit: () => import("gpt-tokenizer/encoding/p50k_edit"),
  r50k_base: () => import("gpt-tokenizer/encoding/r50k_base"),
} as const;

type Counter = (text: string) => number;
const cache = new Map<string, Counter>();

export const getTokenizerFromModel = (model: Model): string =>
  model.capabilities.tokenizer || "o200k_base";

async function loadCounter(encoding: string): Promise<Counter> {
  const hit = cache.get(encoding);
  if (hit) return hit;
  const loader = ENCODINGS[encoding as keyof typeof ENCODINGS] ?? ENCODINGS.o200k_base;
  const mod = (await loader()) as { countTokens: Counter };
  cache.set(encoding, mod.countTokens);
  return mod.countTokens;
}

function countMessages(messages: Message[], count: Counter): number {
  if (messages.length === 0) return 0;
  let total = 3;
  for (const msg of messages) {
    total += 3;
    for (const [key, val] of Object.entries(msg)) {
      if (typeof val === "string") total += count(val);
      if (key === "name") total += 1;
      if (key === "tool_calls" && Array.isArray(val)) {
        total += 12;
        for (const tc of val as ToolCall[]) total += 7 + count(JSON.stringify(tc));
      }
      if (key === "content" && Array.isArray(val)) {
        for (const part of val as ContentPart[]) {
          if (part.type === "image_url") total += count(part.image_url.url) + 85;
          else if (part.text) total += count(part.text);
        }
      }
    }
  }
  return total;
}

export async function getTokenCount(
  payload: ChatCompletionsPayload,
  model: Model,
): Promise<{ input: number; output: number }> {
  const count = await loadCounter(getTokenizerFromModel(model));
  const inputMsgs = payload.messages.filter((m) => m.role !== "assistant");
  const outputMsgs = payload.messages.filter((m) => m.role === "assistant");
  let input = countMessages(inputMsgs, count);
  if (payload.tools?.length) input += count(JSON.stringify(payload.tools));
  return { input, output: countMessages(outputMsgs, count) };
}
