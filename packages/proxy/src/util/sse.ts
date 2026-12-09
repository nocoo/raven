export interface ServerSentEvent {
  data: string;
  event: string | null;
  id: string | null;
  retry: number | null;
}

function parseField(line: string): { field: string; value: string } | null {
  const idx = line.indexOf(":");
  if (idx === 0) return null;
  if (idx === -1) return { field: line, value: "" };
  const raw = line.slice(idx + 1);
  return { field: line.slice(0, idx), value: raw.startsWith(" ") ? raw.slice(1) : raw };
}

function takeLines(chunk: string, state: { fragments: string[]; skipLF: boolean }): string[] {
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < chunk.length; i++) {
    const c = chunk.charCodeAt(i);
    if (state.skipLF) {
      state.skipLF = false;
      if (c === 10) {
        start = i + 1;
        continue;
      }
    }
    if (c !== 10 && c !== 13) continue;
    state.fragments.push(chunk.slice(start, i));
    lines.push(state.fragments.join(""));
    state.fragments.length = 0;
    state.skipLF = c === 13;
    start = i + 1;
  }
  if (start < chunk.length) state.fragments.push(chunk.slice(start));
  return lines;
}

export async function* events(
  response: Response,
  signal?: AbortSignal,
): AsyncGenerator<ServerSentEvent> {
  if (!response.body) return;
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let completed = false;
  let cancelled = false;
  const cancel = () => {
    if (completed || cancelled) return;
    cancelled = true;
    void reader.cancel(signal?.reason).catch(() => undefined);
  };
  const checkAborted = () => {
    if (!signal?.aborted) return;
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("The request was aborted", "AbortError");
  };
  signal?.addEventListener("abort", cancel, { once: true });

  const scan = { fragments: [] as string[], skipLF: false };
  let data: string[] = [];
  let eventType: string | undefined;
  let id: string | undefined;
  let retry: number | undefined;
  let hasFields = false;

  const flush = (): ServerSentEvent | null => {
    if (!hasFields) return null;
    const ev: ServerSentEvent = {
      data: data.join("\n"),
      event: eventType ?? null,
      id: id ?? null,
      retry: retry ?? null,
    };
    data = [];
    eventType = id = retry = undefined;
    hasFields = false;
    return ev;
  };

  const processLine = (line: string): ServerSentEvent | null => {
    if (line === "") return flush();
    const parsed = parseField(line);
    if (!parsed) return null;
    if (parsed.field === "data") {
      hasFields = true;
      data.push(parsed.value);
    } else if (parsed.field === "event") {
      hasFields = true;
      eventType = parsed.value;
    } else if (parsed.field === "id") {
      hasFields = true;
      id = parsed.value;
    } else if (parsed.field === "retry") {
      const n = Number.parseInt(parsed.value, 10);
      if (!Number.isNaN(n)) {
        hasFields = true;
        retry = n;
      }
    }
    return null;
  };

  try {
    if (signal?.aborted) cancel();
    while (true) {
      checkAborted();
      const { done, value } = await reader.read();
      checkAborted();
      if (done) {
        completed = true;
        const tail = decoder.decode();
        for (const line of tail ? takeLines(tail, scan) : []) {
          const ev = processLine(line);
          if (ev) yield ev;
        }
        if (scan.fragments.length > 0) {
          const ev = processLine(scan.fragments.join(""));
          scan.fragments.length = 0;
          if (ev) yield ev;
        }
        const ev = flush();
        if (ev) yield ev;
        break;
      }
      for (const line of takeLines(decoder.decode(value, { stream: true }), scan)) {
        checkAborted();
        const ev = processLine(line);
        if (ev) yield ev;
      }
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}
