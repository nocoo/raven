const ENCODINGS = {
  o200k_base: () => import("gpt-tokenizer/encoding/o200k_base"),
  cl100k_base: () => import("gpt-tokenizer/encoding/cl100k_base"),
  p50k_base: () => import("gpt-tokenizer/encoding/p50k_base"),
  p50k_edit: () => import("gpt-tokenizer/encoding/p50k_edit"),
  r50k_base: () => import("gpt-tokenizer/encoding/r50k_base"),
} as const;

type Counter = (text: string) => number;
const cache = new Map<string, Counter>();

async function loadCounter(encoding: string): Promise<Counter> {
  const hit = cache.get(encoding);
  if (hit) return hit;
  const loader = ENCODINGS[encoding as keyof typeof ENCODINGS] ?? ENCODINGS.o200k_base;
  const mod = (await loader()) as { countTokens: Counter };
  cache.set(encoding, mod.countTokens);
  return mod.countTokens;
}

export async function countBatchInProcess(
  encoding: string,
  texts: readonly string[],
): Promise<number[]> {
  if (texts.length === 0) return [];
  const count = await loadCounter(encoding);
  return texts.map((text) => count(text));
}

export async function processWorkerLine(line: string): Promise<string | null> {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let id: number | null = null;
  try {
    const req = JSON.parse(trimmed) as { id?: unknown; encoding?: unknown; texts?: unknown };
    if (typeof req.id === "number") id = req.id;
    if (
      typeof req.id !== "number" ||
      typeof req.encoding !== "string" ||
      !Array.isArray(req.texts)
    ) {
      return JSON.stringify({ id, error: "Invalid tokenizer request" });
    }
    const texts = req.texts.map((t) => (typeof t === "string" ? t : String(t ?? "")));
    const counts = await countBatchInProcess(req.encoding, texts);
    return JSON.stringify({ id: req.id, counts });
  } catch (err) {
    return JSON.stringify({ id, error: err instanceof Error ? err.message : String(err) });
  }
}

export async function runWorkerLines(
  lines: AsyncIterable<string>,
  write: (line: string) => void,
): Promise<void> {
  for await (const line of lines) {
    const out = await processWorkerLine(line);
    if (out !== null) write(`${out}\n`);
  }
}

/* c8 ignore next 5 -- exercised directly when spawned as standalone child process */
if (import.meta.main) {
  const { createInterface } = await import("node:readline");
  const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  await runWorkerLines(rl, (line) => process.stdout.write(line));
}
