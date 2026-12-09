export interface WebSearchInput {
  query: string;
  count?: number;
}

export interface TavilyResult {
  title: string;
  url: string;
  content: string;
  score: number;
  published_date?: string;
}

export interface TavilySearchResponse {
  query: string;
  results: TavilyResult[];
  answer?: string;
}

export interface WebSearchResultItem {
  type: "web_search_result";
  url: string;
  title: string;
  encrypted_content: string;
  page_age?: string;
}

export interface WebSearchToolResult {
  type: "web_search_tool_result";
  content: WebSearchResultItem[];
  textContent: string;
}

export class TavilyError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public type: "auth" | "rate_limit" | "timeout" | "upstream" | "unknown",
  ) {
    super(message);
    this.name = "TavilyError";
  }
}

export async function searchTavily(
  apiKey: string,
  input: WebSearchInput,
  signal?: AbortSignal,
): Promise<WebSearchToolResult> {
  signal?.throwIfAborted();
  if (!apiKey.trim()) throw new TavilyError("API key not configured", 500, "auth");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        query: input.query,
        max_results: Math.min(input.count ?? 10, 20),
        search_depth: "basic",
        include_answer: true,
        topic: "general",
      }),
      signal: requestSignal,
    });
    requestSignal.throwIfAborted();
    if (res.status === 401 || res.status === 403)
      throw new TavilyError("Invalid Tavily API key", res.status, "auth");
    if (res.status === 429) throw new TavilyError("Tavily rate limit exceeded", 429, "rate_limit");
    if (!res.ok)
      throw new TavilyError(
        `Tavily API error: ${res.status} ${res.statusText}`,
        res.status,
        "upstream",
      );
    const data = (await res.json()) as TavilySearchResponse;
    requestSignal.throwIfAborted();
    return formatWebSearchResult(data);
  } catch (err) {
    signal?.throwIfAborted();
    if (err instanceof TavilyError) throw err;
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new TavilyError("Tavily request timeout", 408, "timeout");
    }
    if (err instanceof Error)
      throw new TavilyError(`Tavily request failed: ${err.message}`, 502, "upstream");
    throw new TavilyError("Unknown Tavily error", 500, "unknown");
  } finally {
    clearTimeout(timer);
  }
}

export function formatWebSearchResult(tavilyResponse: TavilySearchResponse): WebSearchToolResult {
  const { results, answer } = tavilyResponse;
  const content: WebSearchResultItem[] = results.map((r) => ({
    type: "web_search_result",
    url: r.url,
    title: r.title,
    encrypted_content: r.content ? Buffer.from(r.content).toString("base64") : "",
    ...(r.published_date ? { page_age: r.published_date } : {}),
  }));
  const body = results.map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.content}`).join("\n\n");
  const text = answer ? `${answer}\n\n${body}` : body;
  return { type: "web_search_tool_result", content, textContent: text || "No results found" };
}
