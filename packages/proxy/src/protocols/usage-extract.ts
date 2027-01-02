export type UsageFormat = "openai" | "responses" | "anthropic" | "gemini";

export interface ExtractedUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

function applyUsageObject(format: UsageFormat, parsed: unknown, target: ExtractedUsage): void {
  if (!isRecord(parsed)) return;

  if (format === "openai") {
    const u = isRecord(parsed.usage) ? parsed.usage : null;
    if (!u) return;
    const prompt = num(u.prompt_tokens);
    const completion = num(u.completion_tokens);
    const pd = isRecord(u.prompt_tokens_details) ? u.prompt_tokens_details : null;
    const cached = num(pd?.cached_tokens) ?? 0;
    if (prompt !== null) target.inputTokens = Math.max(0, prompt - cached);
    if (completion !== null) target.outputTokens = completion;
    if (prompt !== null || pd?.cached_tokens !== undefined) target.cacheReadTokens = cached;
    return;
  }

  if (format === "responses") {
    const container = isRecord(parsed.response) ? parsed.response : parsed;
    const u = isRecord(container.usage) ? container.usage : null;
    if (!u) return;
    const input = num(u.input_tokens);
    const output = num(u.output_tokens);
    const details = isRecord(u.input_tokens_details) ? u.input_tokens_details : null;
    const cached = num(details?.cached_tokens) ?? 0;
    if (input !== null) target.inputTokens = Math.max(0, input - cached);
    if (output !== null) target.outputTokens = output;
    if (input !== null || details?.cached_tokens !== undefined) target.cacheReadTokens = cached;
    return;
  }

  if (format === "anthropic") {
    const message = isRecord(parsed.message) ? parsed.message : null;
    const startUsage = message && isRecord(message.usage) ? message.usage : null;
    const topUsage = isRecord(parsed.usage) ? parsed.usage : null;
    const u = startUsage ?? topUsage;
    if (!u) return;
    const input = num(u.input_tokens);
    const output = num(u.output_tokens);
    const cacheRead = num(u.cache_read_input_tokens);
    const cacheWrite = num(u.cache_creation_input_tokens);
    if (input !== null) target.inputTokens = input;
    if (output !== null) target.outputTokens = output;
    if (cacheRead !== null) target.cacheReadTokens = cacheRead;
    if (cacheWrite !== null) target.cacheWriteTokens = cacheWrite;
    return;
  }

  const meta = isRecord(parsed.usageMetadata) ? parsed.usageMetadata : null;
  if (!meta) return;
  const prompt = num(meta.promptTokenCount);
  const cached = num(meta.cachedContentTokenCount) ?? 0;
  const candidates = num(meta.candidatesTokenCount);
  const thoughts = num(meta.thoughtsTokenCount);
  if (prompt !== null) target.inputTokens = Math.max(0, prompt - cached);
  if (candidates !== null || thoughts !== null) {
    target.outputTokens = (candidates ?? 0) + (thoughts ?? 0);
  }
  if (prompt !== null || meta.cachedContentTokenCount !== undefined) {
    target.cacheReadTokens = cached;
  }
}

export function extractUsageFromJson(format: UsageFormat, parsed: unknown): ExtractedUsage {
  const result: ExtractedUsage = {};
  applyUsageObject(format, parsed, result);
  return result;
}

function extractSseDataPayload(frameText: string): string | null {
  const dataLines: string[] = [];
  for (const rawLine of frameText.split(/\r\n|\n|\r/)) {
    if (rawLine.startsWith("data:")) {
      const rest = rawLine.slice(5);
      dataLines.push(rest.startsWith(" ") ? rest.slice(1) : rest);
    }
  }
  if (dataLines.length === 0) return null;
  const joined = dataLines.join("\n").trim();
  if (!joined || joined === "[DONE]") return null;
  return joined;
}

export function createSseUsageExtractor(format: UsageFormat): {
  feedFrame(frameText: string): void;
  result(): ExtractedUsage;
} {
  const needle = format === "gemini" ? '"usageMetadata"' : '"usage"';
  const state: ExtractedUsage = {};

  return {
    feedFrame(frameText: string): void {
      if (!frameText.includes(needle)) return;
      const payload = extractSseDataPayload(frameText);
      if (!payload) return;
      try {
        applyUsageObject(format, JSON.parse(payload), state);
      } catch {
        // Ignore malformed or partial JSON frames
      }
    },
    result(): ExtractedUsage {
      return { ...state };
    },
  };
}
