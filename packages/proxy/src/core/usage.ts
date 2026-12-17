export type UsageProtocol =
  | "openai"
  | "anthropic"
  | "responses"
  | "embeddings"
  | "systemone"
  | "decisions"
  | "images";

export interface NormalizedUsage {
  input_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  output_tokens: number | null;
  complete: boolean;
  usage_present: boolean;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function tokens(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function normalizeUsage(protocol: UsageProtocol, value: unknown): NormalizedUsage {
  const usage = object(value);
  const usage_present = value !== null && typeof value === "object" && !Array.isArray(value);
  if (protocol === "systemone") {
    const input = Number.isSafeInteger(usage.input_tokens) ? tokens(usage.input_tokens) : null;
    const output = Number.isSafeInteger(usage.output_tokens) ? tokens(usage.output_tokens) : null;
    return {
      input_tokens: input,
      output_tokens: output,
      cache_read_tokens: null,
      cache_write_tokens: null,
      complete: input !== null && output !== null,
      usage_present,
    };
  }
  if (protocol === "decisions" || protocol === "images") {
    const input = Number.isSafeInteger(usage.input_tokens)
      ? tokens(usage.input_tokens)
      : Number.isSafeInteger(usage.prompt_tokens)
        ? tokens(usage.prompt_tokens)
        : null;
    const output = Number.isSafeInteger(usage.output_tokens)
      ? tokens(usage.output_tokens)
      : Number.isSafeInteger(usage.completion_tokens)
        ? tokens(usage.completion_tokens)
        : null;
    return {
      input_tokens: input,
      output_tokens: output,
      cache_read_tokens: null,
      cache_write_tokens: null,
      complete: input !== null && output !== null,
      usage_present,
    };
  }
  if (protocol === "anthropic") {
    const input = tokens(usage.input_tokens);
    const output = tokens(usage.output_tokens);
    const read = tokens(usage.cache_read_input_tokens);
    const write = tokens(usage.cache_creation_input_tokens);
    return {
      input_tokens: input,
      cache_read_tokens: read,
      cache_write_tokens: write,
      output_tokens: output,
      complete: input !== null && output !== null && read !== null && write !== null,
      usage_present,
    };
  }
  const responses = protocol === "responses";
  const input = tokens(responses ? usage.input_tokens : usage.prompt_tokens);
  const output =
    protocol === "embeddings"
      ? 0
      : tokens(responses ? usage.output_tokens : usage.completion_tokens);
  const details = object(responses ? usage.input_tokens_details : usage.prompt_tokens_details);
  const cached = tokens(details.cached_tokens ?? (input === null ? null : 0));
  const read = cached === null ? null : input === null ? cached : Math.min(input, cached);
  return {
    input_tokens: input === null ? null : input - (read ?? 0),
    cache_read_tokens: read,
    cache_write_tokens: input === null ? null : 0,
    output_tokens: output,
    complete: input !== null && output !== null && cached !== null && cached <= input,
    usage_present,
  };
}
