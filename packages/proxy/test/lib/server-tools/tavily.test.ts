import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import {
  formatWebSearchResult,
  searchTavily,
  TavilyError,
} from "../../../src/lib/server-tools/tavily";

describe("tavily", () => {
  const apiKey = "tvly-test-key-12345";
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });
  afterEach(() => {
    fetchSpy.mockRestore();
    vi.useRealTimers();
  });

  test("handles abort signals (pre-aborted, mid-fetch, mid-body) and local 30s timeout without timer leaks", async () => {
    // Already canceled
    const c0 = new AbortController();
    c0.abort(null);
    await expect(searchTavily(apiKey, { query: "test" }, c0.signal)).rejects.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    const hang = (_u: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        init!.signal!.addEventListener("abort", () => rej(init!.signal!.reason), { once: true });
      });

    // Client cancellation preserved
    vi.useFakeTimers();
    const c1 = new AbortController();
    fetchSpy.mockImplementationOnce(hang);
    const reason = new DOMException("disconnected", "AbortError");
    const p1 = expect(searchTavily(apiKey, { query: "test" }, c1.signal)).rejects.toBe(reason);
    c1.abort(reason);
    await p1;
    expect(vi.getTimerCount()).toBe(0);

    // Local timeout while client signal stays active
    const c2 = new AbortController();
    fetchSpy.mockImplementationOnce(hang);
    const p2 = expect(searchTavily(apiKey, { query: "test" }, c2.signal)).rejects.toMatchObject({
      type: "timeout",
      statusCode: 408,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await p2;
    expect(c2.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    // Abort during response.json()
    const c3 = new AbortController();
    const bodyStarted = Promise.withResolvers<void>();
    const body = Promise.withResolvers<unknown>();
    const resp = new Response();
    vi.spyOn(resp, "json").mockImplementation(() => {
      bodyStarted.resolve();
      return body.promise;
    });
    fetchSpy.mockResolvedValueOnce(resp);
    const bodyReason = new Error("left during body");
    const p3 = expect(searchTavily(apiKey, { query: "test" }, c3.signal)).rejects.toBe(bodyReason);
    await bodyStarted.promise;
    c3.abort(bodyReason);
    body.resolve({ results: [] });
    await p3;
    expect(vi.getTimerCount()).toBe(0);
  });

  test("validates key, builds request (default/custom/capped max_results), and formats results", async () => {
    await expect(searchTavily("", { query: "t" })).rejects.toThrow("API key not configured");

    for (const [count, expectedMax] of [
      [undefined, 10],
      [5, 5],
      [100, 20],
    ] as const) {
      fetchSpy.mockResolvedValueOnce(Response.json({ query: "q", results: [] }));
      const res = await searchTavily(apiKey, { query: "q", ...(count ? { count } : {}) });
      const [url, init] = fetchSpy.mock.calls.at(-1) as [string, RequestInit];
      expect(url).toBe("https://api.tavily.com/search");
      expect(init.method).toBe("POST");
      expect(init.headers).toMatchObject({
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      });
      expect(JSON.parse(String(init.body))).toMatchObject({
        query: "q",
        max_results: expectedMax,
        search_depth: "basic",
        include_answer: true,
      });
      expect(res.content).toHaveLength(0);
      expect(res.textContent).toBe("No results found");
    }

    const formatted = formatWebSearchResult({
      query: "q",
      answer: "AI summary",
      results: [
        {
          title: "First",
          url: "https://example.com/1",
          content: "Hello World",
          score: 0.9,
          published_date: "March 27, 2026",
        },
        { title: "Second", url: "https://example.com/2", content: "Body 2", score: 0.8 },
      ],
    });
    expect(formatted.type).toBe("web_search_tool_result");
    expect(formatted.content).toHaveLength(2);
    expect(formatted.content[0]).toMatchObject({
      type: "web_search_result",
      url: "https://example.com/1",
      title: "First",
      page_age: "March 27, 2026",
    });
    expect(Buffer.from(formatted.content[0]!.encrypted_content, "base64").toString()).toBe(
      "Hello World",
    );
    expect(formatted.textContent).toMatch(/^AI summary/);
    expect(formatted.textContent).toContain("First");
    expect(formatted.textContent).toContain("https://example.com/1");
  });

  test.each([
    [401, "auth", 401],
    [403, "auth", 403],
    [429, "rate_limit", 429],
    [500, "upstream", 500],
    ["network", "upstream", 502],
  ] as const)("maps %s failure to TavilyError(%s, %d)", async (status, type, statusCode) => {
    if (status === "network") fetchSpy.mockRejectedValueOnce(new Error("net"));
    else fetchSpy.mockResolvedValueOnce(Response.json({ error: "fail" }, { status }));
    const err = await searchTavily(apiKey, { query: "test" }).catch((e) => e);
    expect(err).toBeInstanceOf(TavilyError);
    expect(err).toMatchObject({ type, statusCode });
  });
});
