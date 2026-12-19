import { describe, expect, test, vi } from "bun:test";
import { events } from "../../src/util/sse";

const enc = new TextEncoder();
const responseFromBytes = (chunks: Uint8Array[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const chunk of chunks) c.enqueue(chunk);
        c.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
const parseStrings = (chunks: string[]) =>
  Array.fromAsync(events(responseFromBytes(chunks.map((c) => enc.encode(c)))));

describe("SSE parser & transport contracts", () => {
  test("parses fields, comments, blanks, multiline data, line endings, compact colons, EOF flush, and empty/null bodies", async () => {
    expect(
      await parseStrings([
        ": comment\n\n\n",
        'event: message_start\nid: 42\nretry: 5000\ndata: {"id":1}\n\n',
        "retry: abc\ndata: line1\ndata: line2\n\n",
        'data:{"compact":true}\r\n\r\n',
        "data: cr\r\r",
        "data: [DONE]\n\n",
        "event: delta\ndata: tail",
      ]),
    ).toEqual([
      { event: "message_start", id: "42", retry: 5000, data: '{"id":1}' },
      { event: null, id: null, retry: null, data: "line1\nline2" },
      { event: null, id: null, retry: null, data: '{"compact":true}' },
      { event: null, id: null, retry: null, data: "cr" },
      { event: null, id: null, retry: null, data: "[DONE]" },
      { event: "delta", id: null, retry: null, data: "tail" },
    ]);

    expect(await parseStrings([])).toEqual([]);
    expect(await Array.fromAsync(events(new Response(null)))).toEqual([]);
    expect(await parseStrings(["data: last\n"])).toEqual([
      { data: "last", event: null, id: null, retry: null },
    ]);
    expect(
      await parseStrings(["data: a\n\n", "event: ping\r\ndata: b\r\n\r\n", "data: c\r"]),
    ).toEqual([
      { data: "a", event: null, id: null, retry: null },
      { data: "b", event: "ping", id: null, retry: null },
      { data: "c", event: null, id: null, retry: null },
    ]);
  });

  test("preserves UTF-8, CRLF splits, single-byte/empty reads, long lines, consecutive CR, and incomplete EOF UTF-8", async () => {
    for (const nl of ["\n", "\r", "\r\n"]) {
      const wire = enc.encode(
        [
          "event: content_block_delta",
          "id: evt-7",
          "retry: 1200",
          'data: {"text":"你好 🐦"}',
          "data: second",
          "",
          "",
        ].join(nl),
      );
      const expected = [
        {
          event: "content_block_delta",
          id: "evt-7",
          retry: 1200,
          data: '{"text":"你好 🐦"}\nsecond',
        },
      ];
      for (let split = 1; split < wire.length; split++) {
        expect(
          await Array.fromAsync(
            events(responseFromBytes([wire.slice(0, split), wire.slice(split)])),
          ),
        ).toEqual(expected);
      }
    }

    // Single-byte + empty chunks & CR -> empty -> LF
    const wire1 = enc.encode('event: content_block_delta\r\ndata: {"text":"你好 🐦"}\r\n\r\n');
    const singleBytes = [...wire1].flatMap((b) => [
      new Uint8Array(0),
      new Uint8Array([b]),
      new Uint8Array(0),
    ]);
    expect(await Array.fromAsync(events(responseFromBytes(singleBytes)))).toEqual([
      { event: "content_block_delta", data: '{"text":"你好 🐦"}', id: null, retry: null },
    ]);
    expect(
      await Array.fromAsync(
        events(responseFromBytes([enc.encode("data: x\r"), new Uint8Array(0), enc.encode("\n\n")])),
      ),
    ).toEqual([{ data: "x", event: null, id: null, retry: null }]);

    // Consecutive CR + mixed endings across every byte split
    const mixed = enc.encode("event: alpha\rdata: a\r\revent: beta\r\ndata: b\r\n\r\n");
    for (let split = 1; split < mixed.length; split++) {
      expect(
        await Array.fromAsync(
          events(responseFromBytes([mixed.slice(0, split), mixed.slice(split)])),
        ),
      ).toEqual([
        { event: "alpha", data: "a", id: null, retry: null },
        { event: "beta", data: "b", id: null, retry: null },
      ]);
    }

    // Long line across many chunks + incomplete UTF-8 at EOF
    const payload = `${"a".repeat(8000)} 你好`;
    const longWire = enc.encode(`data: ${payload}\n\n`);
    const parts: Uint8Array[] = [];
    for (let i = 0; i < longWire.length; i += 97) parts.push(longWire.slice(i, i + 97));
    expect(await Array.fromAsync(events(responseFromBytes(parts)))).toEqual([
      { data: payload, event: null, id: null, retry: null },
    ]);
    expect(
      await Array.fromAsync(
        events(responseFromBytes([enc.encode("data: "), new Uint8Array([0xe4, 0xbd])])),
      ),
    ).toEqual([{ event: null, data: "\uFFFD", id: null, retry: null }]);
  });

  test("cancels upstream body on iterator.return, abort signals (including falsy reasons), already-aborted, and cleans listener on natural EOF", async () => {
    // iterator.return cancels body
    const cancelRet = vi.fn();
    const resRet = new Response(
      new ReadableStream<Uint8Array>({
        start: (c) => c.enqueue(enc.encode("data: first\n\n")),
        cancel: cancelRet,
      }),
    );
    const iter = events(resRet);
    await iter.next();
    await iter.return(undefined);
    expect(cancelRet).toHaveBeenCalledTimes(1);

    // Abort wakes pending read for all falsy/truthy reasons
    for (const reason of [undefined, null, false, 0, "", "stop"]) {
      const controller = new AbortController();
      const reading = Promise.withResolvers<void>();
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ pull: () => reading.resolve(), cancel });
      const remove = vi.spyOn(controller.signal, "removeEventListener");
      const it = events(new Response(body), controller.signal);
      const next = it.next();
      const rejected = expect(next).rejects.toMatchObject({ name: "AbortError" });
      await reading.promise;
      controller.abort(reason);
      await rejected;
      await it.return(undefined);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    }

    // Already aborted signal
    const cancelPre = vi.fn();
    const bodyPre = new ReadableStream<Uint8Array>({
      start: (c) => c.enqueue(enc.encode("data: x\n\n")),
      cancel: cancelPre,
    });
    await expect(
      events(new Response(bodyPre), AbortSignal.abort(null)).next(),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelPre).toHaveBeenCalledTimes(1);
    expect(bodyPre.locked).toBe(false);

    // Natural EOF flushes and removes listener without cancel
    const cancelEof = vi.fn();
    const ctrlEof = new AbortController();
    const removeEof = vi.spyOn(ctrlEof.signal, "removeEventListener");
    const bodyEof = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode("data: tail"));
        c.close();
      },
      cancel: cancelEof,
    });
    expect(await Array.fromAsync(events(new Response(bodyEof), ctrlEof.signal))).toEqual([
      { data: "tail", event: null, id: null, retry: null },
    ]);
    ctrlEof.abort();
    expect(cancelEof).not.toHaveBeenCalled();
    expect(removeEof).toHaveBeenCalledWith("abort", expect.any(Function));
  });
});
