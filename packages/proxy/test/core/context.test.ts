import { Hono } from "hono";
import { describe, expect, test } from "bun:test";
import { buildContext, type RequestContext } from "../../src/core/context";

async function runBuild(
  opts: {
    headers?: Record<string, string>;
    keyName?: string | null;
    keyId?: string | null;
    format?: "openai" | "anthropic" | "responses";
    signals?: { anthropicUserId?: string | null; openaiUser?: string | null };
    stream?: boolean;
  } = {},
): Promise<RequestContext> {
  let captured!: RequestContext;
  const app = new Hono().post("/x", (c) => {
    if (opts.keyName != null) c.set("keyName", opts.keyName);
    if (opts.keyId != null) c.set("keyId", opts.keyId);
    captured =
      opts.stream === undefined && opts.signals === undefined
        ? buildContext(c, opts.format ?? "openai")
        : buildContext(c, opts.format ?? "openai", opts.signals ?? {}, opts.stream);
    return c.json({ ok: true });
  });
  await app.request("http://localhost/x", { method: "POST", headers: opts.headers ?? {} });
  return captured;
}

describe("core/context", () => {
  test("generates unique ULID requestId, timestamps, formats, defaults, and explicit headers/stream", async () => {
    const before = performance.now();
    const a = await runBuild();
    const b = await runBuild({
      format: "anthropic",
      keyName: "alice",
      keyId: "K1SAME",
      stream: true,
      headers: {
        "user-agent": "claude-code/1.2.3 (linux)",
        "anthropic-beta": "tools-2024-05-16",
      },
    });
    const after = performance.now();

    expect(a.requestId).not.toBe(b.requestId);
    expect(a.requestId).toMatch(/^[0-9A-Z]{26}$/);
    expect(a.startTime).toBeGreaterThanOrEqual(before);
    expect(a.startTime).toBeLessThanOrEqual(after);
    expect(a).toMatchObject({
      format: "openai",
      path: "/x",
      stream: false,
      accountName: "default",
      keyId: "default",
      userAgent: null,
      anthropicBeta: null,
      clientName: "Unknown",
      clientVersion: null,
      sessionId: "Unknown::default",
    });
    expect(b).toMatchObject({
      format: "anthropic",
      stream: true,
      accountName: "alice",
      keyId: "K1SAME",
      userAgent: "claude-code/1.2.3 (linux)",
      anthropicBeta: "tools-2024-05-16",
      clientName: "Claude Code",
      clientVersion: "1.2.3",
      sessionId: "Claude Code::alice",
    });
    expect((await runBuild({ format: "responses" })).format).toBe("responses");
  });

  test("derives clientName fallback and sessionId priority from signals", async () => {
    expect(await runBuild({ headers: { "user-agent": "weird-client extra" } })).toMatchObject({
      clientName: "weird-client",
      clientVersion: null,
    });
    expect(
      (
        await runBuild({
          keyName: "alice",
          headers: { "user-agent": "claude-code/1" },
          signals: { anthropicUserId: "user_abc" },
        })
      ).sessionId,
    ).toBe("user_abc");
    expect(
      (
        await runBuild({
          keyName: "alice",
          headers: { "user-agent": "openai-node/4.0.0" },
          signals: { openaiUser: "u123" },
        })
      ).sessionId,
    ).toBe("u123::OpenAI Node SDK::alice");
    expect(
      (await runBuild({ keyName: "k", signals: { anthropicUserId: null, openaiUser: null } }))
        .sessionId,
    ).toBe("Unknown::k");
  });
});
