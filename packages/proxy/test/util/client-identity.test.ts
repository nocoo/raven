import { describe, expect, test } from "bun:test";
import { deriveClientIdentity, parseUserAgent } from "../../src/util/client-identity";
import { generateRequestId } from "../../src/util/id";

describe("parseUserAgent & deriveClientIdentity", () => {
  test.each([
    ["claude-code/1.2.3", { name: "Claude Code", version: "1.2.3" }],
    ["claude-code/1.0.0-beta.1 node/20.0", { name: "Claude Code", version: "1.0.0-beta.1" }],
    ["cursor/0.5.0 other-stuff", { name: "Cursor", version: "0.5.0" }],
    ["continue/2.1.0", { name: "Continue", version: "2.1.0" }],
    ["windsurf/1.0.0", { name: "Windsurf", version: "1.0.0" }],
    ["aider/0.42.0", { name: "Aider", version: "0.42.0" }],
    ["cline/3.0.1", { name: "Cline", version: "3.0.1" }],
    ["anthropic-python/0.30.0", { name: "Anthropic Python SDK", version: "0.30.0" }],
    ["anthropic-typescript/0.25.0", { name: "Anthropic TS SDK", version: "0.25.0" }],
    ["openai-python/1.50.0", { name: "OpenAI Python SDK", version: "1.50.0" }],
    ["openai-node/4.70.0", { name: "OpenAI Node SDK", version: "4.70.0" }],
    [null, { name: "Unknown", version: null }],
    ["", { name: "Unknown", version: null }],
    ["my-custom-client/2.0 extra-info", { name: "my-custom-client/2.0", version: null }],
    ["SomeClient", { name: "SomeClient", version: null }],
  ] as const)("parseUserAgent(%j)", (ua, expected) => {
    expect(parseUserAgent(ua)).toEqual(expected);
  });

  test("derives sessionId priority and isolates accounts", () => {
    expect(deriveClientIdentity("uuid-123", "claude-code/1.0", "dev", "user-42")).toEqual({
      sessionId: "uuid-123",
      clientName: "Claude Code",
      clientVersion: "1.0",
    });
    expect(deriveClientIdentity(null, "cursor/0.5", "key-A", "shared")).toEqual({
      sessionId: "shared::Cursor::key-A",
      clientName: "Cursor",
      clientVersion: "0.5",
    });
    expect(deriveClientIdentity(null, "cursor/0.5", "key-B", "shared").sessionId).toBe(
      "shared::Cursor::key-B",
    );
    expect(deriveClientIdentity("", "claude-code/1.0", "dev", null).sessionId).toBe(
      "Claude Code::dev",
    );
    expect(deriveClientIdentity(null, "cursor/0.5", "dev", "").sessionId).toBe("Cursor::dev");
    expect(deriveClientIdentity(null, null, "dev", null)).toEqual({
      sessionId: "Unknown::dev",
      clientName: "Unknown",
      clientVersion: null,
    });
  });
});

describe("generateRequestId", () => {
  test("produces unique chronologically sortable 26-char Crockford ULIDs", async () => {
    const a = generateRequestId();
    await new Promise((r) => setTimeout(r, 2));
    const b = generateRequestId();
    expect(a).toMatch(/^[0-9A-Z]{26}$/);
    expect(a).not.toBe(b);
    expect(a.slice(0, 10) <= b.slice(0, 10)).toBe(true);

    const ids = new Set<string>();
    for (let i = 0; i < 1000; i++) ids.add(generateRequestId());
    expect(ids.size).toBe(1000);
  });
});
