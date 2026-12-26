import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Model } from "../services/github";
import type { ChatCompletionsPayload, ContentPart, Message, ToolCall } from "../upstream/types";
import { countBatchInProcess } from "./tokenizer-worker";

export const getTokenizerFromModel = (model: Model): string =>
  model.capabilities.tokenizer || "o200k_base";

export function resolveWorkerCommand(
  workerPath: string,
  execPath = process.execPath,
  moduleUrl = import.meta.url,
): string[] {
  return moduleUrl.includes("$bunfs")
    ? [execPath, "--tokenizer-worker"]
    : [execPath, "--smol", "run", workerPath];
}

export interface WorkerTokenCounter {
  countBatch(encoding: string, texts: readonly string[]): Promise<number[]>;
  stop(): void;
  isRunning(): boolean;
}

export interface WorkerProcess {
  stdin: { write(data: string | Uint8Array): unknown; end(): unknown };
  stdout: ReadableStream<Uint8Array>;
  kill(): void;
}

export interface WorkerTokenCounterOptions {
  idleMs?: number;
  workerPath?: string;
  spawnFn?: (cmd: string[], opts: { env: NodeJS.ProcessEnv }) => WorkerProcess;
}

export function collectMessageTexts(messages: readonly Message[]): {
  overhead: number;
  texts: string[];
} {
  if (messages.length === 0) return { overhead: 0, texts: [] };
  let overhead = 3;
  const texts: string[] = [];
  for (const msg of messages) {
    overhead += 3;
    for (const [key, val] of Object.entries(msg)) {
      if (typeof val === "string") texts.push(val);
      if (key === "name") overhead += 1;
      if (key === "tool_calls" && Array.isArray(val)) {
        overhead += 12;
        for (const tc of val as ToolCall[]) {
          overhead += 7;
          texts.push(JSON.stringify(tc));
        }
      }
      if (key === "content" && Array.isArray(val)) {
        for (const part of val as ContentPart[]) {
          if (part.type === "image_url") {
            overhead += 85;
            texts.push(part.image_url.url);
          } else if (part.text) {
            texts.push(part.text);
          }
        }
      }
    }
  }
  return { overhead, texts };
}

export function createWorkerTokenCounter(opts: WorkerTokenCounterOptions = {}): WorkerTokenCounter {
  const idleMs = opts.idleMs ?? 30_000;
  const workerPath =
    opts.workerPath ?? resolve(dirname(fileURLToPath(import.meta.url)), "tokenizer-worker.ts");
  const spawnProc =
    opts.spawnFn ??
    ((cmd: string[], spawnOpts: { env: NodeJS.ProcessEnv }) =>
      Bun.spawn(cmd, {
        env: spawnOpts.env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
      }));

  let proc: WorkerProcess | null = null;
  let nextId = 1;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const pending = new Map<
    number,
    { resolve: (counts: number[]) => void; reject: (err: Error) => void }
  >();

  function clearIdleTimer(): void {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function rejectAllPending(reason: Error): void {
    for (const entry of pending.values()) entry.reject(reason);
    pending.clear();
  }

  function stop(): void {
    clearIdleTimer();
    const cur = proc;
    proc = null;
    if (cur) {
      try {
        cur.stdin.end();
      } catch {
        // Ignore close errors
      }
      try {
        cur.kill();
      } catch {
        // Ignore kill errors
      }
    }
    rejectAllPending(new Error("Tokenizer worker stopped"));
  }

  function scheduleIdle(): void {
    clearIdleTimer();
    if (pending.size > 0 || !proc) return;
    idleTimer = setTimeout(() => stop(), idleMs);
    (idleTimer as { unref?: () => void }).unref?.();
  }

  function startReadLoop(target: WorkerProcess): void {
    const reader = target.stdout.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const res = JSON.parse(trimmed) as { id?: number; counts?: number[]; error?: string };
        if (typeof res.id !== "number") return;
        const entry = pending.get(res.id);
        if (!entry) return;
        pending.delete(res.id);
        if (Array.isArray(res.counts)) {
          entry.resolve(res.counts);
        } else {
          entry.reject(new Error(res.error ?? "Tokenizer worker error"));
        }
        scheduleIdle();
      } catch {
        // Ignore non-JSON lines on worker stdout
      }
    };

    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl = buffer.indexOf("\n");
          while (nl !== -1) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            handleLine(line);
            nl = buffer.indexOf("\n");
          }
        }
        buffer += decoder.decode();
        if (buffer) handleLine(buffer);
      } catch {
        // Treat read error as unexpected worker exit
      } finally {
        if (proc === target) {
          clearIdleTimer();
          proc = null;
          rejectAllPending(new Error("Tokenizer worker exited"));
        }
      }
    })();
  }

  function ensureProc(): WorkerProcess {
    if (proc) return proc;
    const spawned = spawnProc(resolveWorkerCommand(workerPath), {
      env: {
        ...process.env,
        NODE_ENV: "production",
        BUN_JSC_useDFGJIT: "0",
      },
    });
    proc = spawned;
    startReadLoop(spawned);
    return spawned;
  }

  return {
    isRunning: () => proc !== null,
    stop,
    countBatch(encoding: string, texts: readonly string[]): Promise<number[]> {
      if (texts.length === 0) return Promise.resolve([]);
      clearIdleTimer();
      const target = ensureProc();
      const id = nextId++;
      return new Promise<number[]>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try {
          target.stdin.write(`${JSON.stringify({ id, encoding, texts })}\n`);
        } catch (err) {
          pending.delete(id);
          stop();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    },
  };
}

let defaultWorkerCounter: WorkerTokenCounter | null = null;

function getDefaultWorkerCounter(): WorkerTokenCounter {
  defaultWorkerCounter ??= createWorkerTokenCounter();
  return defaultWorkerCounter;
}

export function stopTokenizerWorker(): void {
  defaultWorkerCounter?.stop();
  defaultWorkerCounter = null;
}

export async function getTokenCount(
  payload: ChatCompletionsPayload,
  model: Model,
): Promise<{ input: number; output: number }> {
  const encoding = getTokenizerFromModel(model);
  const inputMsgs = payload.messages.filter((m) => m.role !== "assistant");
  const outputMsgs = payload.messages.filter((m) => m.role === "assistant");
  const inputCol = collectMessageTexts(inputMsgs);
  const outputCol = collectMessageTexts(outputMsgs);
  const toolsJson = payload.tools?.length ? JSON.stringify(payload.tools) : null;
  const allTexts = toolsJson
    ? [...inputCol.texts, toolsJson, ...outputCol.texts]
    : [...inputCol.texts, ...outputCol.texts];

  if (allTexts.length === 0) {
    return { input: inputCol.overhead, output: outputCol.overhead };
  }

  let counts: number[];
  if (process.env.VITEST) {
    counts = await countBatchInProcess(encoding, allTexts);
  } else {
    try {
      counts = await getDefaultWorkerCounter().countBatch(encoding, allTexts);
    } catch {
      counts = await countBatchInProcess(encoding, allTexts);
    }
  }

  const inputCount = inputCol.texts.length + (toolsJson ? 1 : 0);
  let input = inputCol.overhead;
  for (let i = 0; i < inputCount; i++) input += counts[i] ?? 0;
  let output = outputCol.overhead;
  for (let i = inputCount; i < counts.length; i++) output += counts[i] ?? 0;
  return { input, output };
}
