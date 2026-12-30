import { describe, expect, test } from "bun:test";
import { isLongLivedLlmRequest, preserveSseConnection } from "../../src/util/keepalive";

describe("preserveSseConnection", () => {
  test("pre-clears Bun timeout before awaiting headers on long-lived LLM POST paths", async () => {
    const paths = [
      "http://127.0.0.1:7024/v1/chat/completions",
      "http://127.0.0.1:7024/chat/completions",
      "http://127.0.0.1:7024/v1/messages",
      "http://127.0.0.1:7024/v1/responses",
      "http://127.0.0.1:7024/v1/images/generations",
      "http://127.0.0.1:7024/v1/images/edits",
      "http://127.0.0.1:7024/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse",
      "http://127.0.0.1:7024/v1beta/models/gemini-4-neon:generateContent",
    ];
    for (const url of paths) {
      expect(isLongLivedLlmRequest(new Request(url, { method: "POST" }))).toBe(true);
    }
    expect(
      isLongLivedLlmRequest(new Request("http://127.0.0.1:7024/v1/models", { method: "GET" })),
    ).toBe(false);
    expect(
      isLongLivedLlmRequest(new Request("http://127.0.0.1:7024/v1/responses", { method: "GET" })),
    ).toBe(false);
    expect(isLongLivedLlmRequest({ method: "POST", url: "not a url" } as Request)).toBe(false);

    const req = new Request(
      "http://127.0.0.1:7024/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse",
      { method: "POST" },
    );
    const calls: Array<{ req: Request; sec: number }> = [];
    const server = {
      timeout(r: Request, sec: number) {
        calls.push({ req: r, sec });
      },
    };
    const deferred = Promise.withResolvers<Response>();
    const pending = preserveSseConnection(req, server, deferred.promise);
    expect(calls).toEqual([{ req, sec: 0 }]);

    deferred.resolve(
      new Response(new ReadableStream(), {
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      }),
    );
    await pending;
    expect(calls).toHaveLength(1);
  });

  test("disables Bun timeout after resolution for other text/event-stream responses (case-insensitive)", async () => {
    const req = new Request("http://127.0.0.1:7024/custom/events", { method: "GET" });
    const calls: Array<{ req: Request; sec: number }> = [];
    const server = {
      timeout(r: Request, sec: number) {
        calls.push({ req: r, sec });
      },
    };
    const sseResp = new Response(new ReadableStream(), {
      headers: { "content-type": " Text/Event-Stream ; charset=utf-8" },
    });
    await preserveSseConnection(req, server, Promise.resolve(sseResp));
    expect(calls).toEqual([{ req, sec: 0 }]);

    const jsonResp = new Response("{}", { headers: { "content-type": "application/json" } });
    await preserveSseConnection(req, server, Promise.resolve(jsonResp));
    expect(calls).toHaveLength(1);
  });
});
