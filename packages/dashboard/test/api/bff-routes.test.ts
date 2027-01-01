import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { DELETE, GET, POST, PUT } from "@/app/api/[...path]/route";

const mockFetch = vi.fn();

beforeEach(() => {
  mockFetch.mockReset();
  vi.stubGlobal("fetch", mockFetch);
  vi.stubEnv("RAVEN_INTERNAL_KEY", "fixture-internal");
  vi.stubEnv("RAVEN_PROXY_URL", "http://127.0.0.1:7024");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const ctx = (path: string[]) => ({ params: Promise.resolve({ path }) });

describe("BFF catch-all /api/[...path]", () => {
  it.each([
    ["GET", GET, ["connection-info"], "/api/connection-info", 200, undefined],
    ["GET", GET, ["sentinel-status"], "/api/sentinel-status", 200, undefined],
    ["GET", GET, ["requests"], "/api/requests?limit=20", 200, undefined],
    ["GET", GET, ["stats", "summary"], "/api/stats/summary?range=24h", 200, undefined],
    ["GET", GET, ["copilot", "user"], "/api/copilot/user", 200, undefined],
    ["GET", GET, ["ip-policy"], "/api/ip-policy", 200, undefined],
    ["PUT", PUT, ["ip-policy"], "/api/ip-policy", 200, '{"enabled":true}'],
    ["GET", GET, ["ip-lookup"], "/api/ip-lookup?ip=%3A%3A1", 200, undefined],
    ["GET", GET, ["keys", "a/b", "ip-policy"], "/api/keys/a%2Fb/ip-policy", 200, undefined],
    ["POST", POST, ["keys"], "/api/keys", 201, '{"name":"laptop"}'],
    ["POST", POST, ["keys", "k1", "revoke"], "/api/keys/k1/revoke", 200, ""],
    ["DELETE", DELETE, ["keys", "k1"], "/api/keys/k1", 200, undefined],
    ["POST", POST, ["copilot", "models", "refresh"], "/api/copilot/models/refresh", 200, ""],
    ["PUT", PUT, ["settings", "socks5"], "/api/settings/socks5", 200, '{"enabled":true}'],
    [
      "POST",
      POST,
      ["settings", "socks5", "test"],
      "/api/settings/socks5/test",
      200,
      '{"host":"h"}',
    ],
    ["DELETE", DELETE, ["settings", "opt"], "/api/settings/opt", 200, undefined],
    ["GET", GET, ["edge", "status"], "/api/edge/status", 200, undefined],
    ["PUT", PUT, ["edge", "config"], "/api/edge/config", 200, '{"strategy":"balanced"}'],
    ["POST", POST, ["edge", "origins", "jp4", "probe"], "/api/edge/origins/jp4/probe", 200, ""],
    ["POST", POST, ["edge", "origins", "jp4", "reset"], "/api/edge/origins/jp4/reset", 200, ""],
    [
      "POST",
      POST,
      ["edge", "origins", "local", "reconnect"],
      "/api/edge/origins/local/reconnect",
      200,
      "",
    ],
    ["POST", POST, ["edge", "models", "refresh"], "/api/edge/models/refresh", 200, ""],
    ["DELETE", DELETE, ["edge", "sessions"], "/api/edge/sessions", 200, undefined],
  ] as const)(
    "forwards %s %j -> %s (status %i)",
    async (method, handler, path, expectedPath, status, body) => {
      const qs = expectedPath.includes("?") ? expectedPath.slice(expectedPath.indexOf("?")) : "";
      const payload = { ok: true };
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(payload), {
          status,
          headers: { "content-type": "application/json" },
        }),
      );
      const req = new Request(`http://dashboard.test/api/${path.join("/")}${qs}`, {
        method,
        ...(body !== undefined ? { body } : {}),
      });
      const res = await handler(req, ctx([...path]));
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual(payload);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`http://127.0.0.1:7024${expectedPath}`);
      expect(init.method).toBe(method);
      expect(init.redirect).toBe("error");
      expect(init.cache).toBe("no-store");
      expect((init.headers as Record<string, string>).Authorization).toBe(
        "Bearer fixture-internal",
      );
      if (body) expect(init.body).toBe(body);
      else expect(init.body).toBeUndefined();
    },
  );

  it("strips refresh query parameter from GET /api/copilot/models", async () => {
    mockFetch.mockResolvedValueOnce(new Response('{"data":[]}', { status: 200 }));
    const res = await GET(
      new Request("http://dashboard.test/api/copilot/models?refresh=true&scope=all"),
      ctx(["copilot", "models"]),
    );
    expect(res.status).toBe(200);
    expect(mockFetch.mock.calls[0]?.[0]).toBe("http://127.0.0.1:7024/api/copilot/models?scope=all");
  });

  it.each([
    [[]],
    [["unknown"]],
    [["routing-rules"]],
    [["upstreams"]],
    [["live"]],
    [["settings", ".."]],
    [["settings", "."]],
    [["settings", ""]],
    [["settings", "bad\nseg"]],
  ])("rejects disallowed or unsafe path %j with 404 before fetch", async (path) => {
    const res = await GET(new Request("http://dashboard.test/api/x"), ctx(path));
    expect(res.status).toBe(404);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([
    [["copilot", "models", "refresh"]],
    [["settings", "socks5", "test"]],
    [["keys", "k1", "revoke"]],
    [["edge", "origins", "jp4", "probe"]],
    [["edge", "origins", "jp4", "reset"]],
    [["edge", "origins", "local", "reconnect"]],
    [["edge", "models", "refresh"]],
  ])("rejects GET on POST-only endpoint %j with 405", async (path) => {
    const res = await GET(new Request("http://dashboard.test/api/x"), ctx(path));
    expect(res.status).toBe(405);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("accepts same-origin mutations behind a reverse proxy via X-Forwarded-Host", async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "k1" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );
    const res = await POST(
      new Request("http://127.0.0.1:7023/api/keys", {
        method: "POST",
        headers: {
          Origin: "https://raven.via.mt",
          Host: "127.0.0.1:7023",
          "X-Forwarded-Host": "raven.via.mt:443, internal.proxy",
        },
        body: JSON.stringify({ name: "laptop" }),
      }),
      ctx(["keys"]),
    );
    expect(res.status).toBe(201);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("rejects cross-origin and malformed Origin/X-Forwarded-Host headers with 403", async () => {
    const cases: Array<Record<string, string>> = [
      {
        Origin: "https://evil.example",
        Host: "127.0.0.1:7023",
        "X-Forwarded-Host": "raven.via.mt",
      },
      { Origin: "not-a-url", Host: "dashboard.test" },
      { Origin: "file:///etc/passwd", Host: "dashboard.test" },
      {
        Origin: "https://raven.via.mt",
        Host: "127.0.0.1:7023",
        "X-Forwarded-Host": "raven.via.mt/path",
      },
      {
        Origin: "https://raven.via.mt",
        Host: "127.0.0.1:7023",
        "X-Forwarded-Host": "raven.via.mt?x=1",
      },
      {
        Origin: "https://raven.via.mt",
        Host: "127.0.0.1:7023",
        "X-Forwarded-Host": "bad:port:extra",
      },
    ];
    for (const headers of cases) {
      const res = await POST(
        new Request("http://127.0.0.1:7023/api/keys", {
          method: "POST",
          headers,
          body: JSON.stringify({ name: "laptop" }),
        }),
        ctx(["keys"]),
      );
      expect(res.status).toBe(403);
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("rejects cross-origin mutations with 403 and enforces ALLOWED_EMAILS on OAuth Edge origin writes", async () => {
    const crossOriginRes = await POST(
      new Request("http://dashboard.test/api/edge/origins", {
        method: "POST",
        headers: { Origin: "https://evil.example", Host: "dashboard.test" },
        body: JSON.stringify({ id: "jp4" }),
      }),
      ctx(["edge", "origins"]),
    );
    expect(crossOriginRes.status).toBe(403);
    expect(mockFetch).not.toHaveBeenCalled();

    // When OAuth env vars are set without ALLOWED_EMAILS, origin writes must fail closed (403)
    vi.stubEnv("GOOGLE_CLIENT_ID", "cid");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "csec");
    vi.stubEnv("NEXTAUTH_SECRET", "nsec");
    vi.stubEnv("ALLOWED_EMAILS", "");
    const oauthNoAllowRes = await POST(
      new Request("http://dashboard.test/api/edge/origins", {
        method: "POST",
        headers: { Origin: "http://dashboard.test", Host: "dashboard.test" },
        body: JSON.stringify({
          id: "jp4",
          name: "JP4",
          url: "https://jp4.via.mt",
          api_key: "rk-1",
        }),
      }),
      ctx(["edge", "origins"]),
    );
    expect(oauthNoAllowRes.status).toBe(403);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON body on mutating methods with 400 before fetch", async () => {
    const res = await POST(
      new Request("http://dashboard.test/api/keys", { method: "POST", body: "{bad" }),
      ctx(["keys"]),
    );
    expect(res.status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("passes through upstream error status and structured payload verbatim", async () => {
    const notFound = {
      error: {
        message: "Key not found",
        type: "not_found",
      },
    };
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify(notFound), {
        status: 404,
        headers: { "content-type": "application/json" },
      }),
    );
    const res = await DELETE(
      new Request("http://dashboard.test/api/keys/k1", { method: "DELETE" }),
      ctx(["keys", "k1"]),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(notFound);
  });

  it.each([new Error("network down"), "raw-secret"])(
    "normalizes transport failure %# to 502 without leaking non-Errors",
    async (err) => {
      mockFetch.mockRejectedValueOnce(err);
      const res = await GET(
        new Request("http://dashboard.test/api/settings/socks5"),
        ctx(["settings", "socks5"]),
      );
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body).toEqual({
        success: false,
        error: err instanceof Error ? err.message : "Failed to reach proxy",
      });
    },
  );
});
