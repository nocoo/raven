import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, GET, PATCH, POST, PUT } from "@/app/api/[...path]/route";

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
    ["PATCH", PATCH, ["keys", "k:1/s"], "/api/keys/k%3A1%2Fs", 200, '{"rule_id":"r1"}'],
    ["POST", POST, ["keys", "k1", "revoke"], "/api/keys/k1/revoke", 200, ""],
    ["DELETE", DELETE, ["keys", "k1"], "/api/keys/k1", 200, undefined],
    ["POST", POST, ["routing-rules"], "/api/routing-rules", 201, '{"name":"r"}'],
    ["PUT", PUT, ["routing-rules", "r:1/s"], "/api/routing-rules/r%3A1%2Fs", 200, '{"name":"r"}'],
    ["POST", POST, ["upstreams"], "/api/upstreams", 201, '{"name":"u"}'],
    [
      "POST",
      POST,
      ["upstreams", "u1", "models", "refresh"],
      "/api/upstreams/u1/models/refresh",
      200,
      "",
    ],
    ["POST", POST, ["upstreams", "u1", "test"], "/api/upstreams/u1/test", 200, '{"model":"raw/m"}'],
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
    [["upstreams", "u1", "models", "refresh"]],
    [["upstreams", "u1", "test"]],
    [["settings", "socks5", "test"]],
    [["keys", "k1", "revoke"]],
  ])("rejects GET on POST-only endpoint %j with 405", async (path) => {
    const res = await GET(new Request("http://dashboard.test/api/x"), ctx(path));
    expect(res.status).toBe(405);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON body on mutating methods with 400 before fetch", async () => {
    const res = await POST(
      new Request("http://dashboard.test/api/upstreams", { method: "POST", body: "{bad" }),
      ctx(["upstreams"]),
    );
    expect(res.status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("passes through upstream error status and structured payload verbatim", async () => {
    const conflict = {
      error: {
        message: "Used by key",
        type: "reference_conflict",
        references: [{ kind: "key", id: "k1", name: "Laptop" }],
      },
    };
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify(conflict), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );
    const res = await DELETE(
      new Request("http://dashboard.test/api/routing-rules/r1", { method: "DELETE" }),
      ctx(["routing-rules", "r1"]),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(conflict);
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
