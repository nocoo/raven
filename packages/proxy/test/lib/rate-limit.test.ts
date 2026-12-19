import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { checkRateLimit } from "../../src/lib/rate-limit";
import type { State } from "../../src/lib/state";

let sleepSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  sleepSpy = vi.spyOn(Bun, "sleep").mockResolvedValue();
});
afterEach(() => {
  sleepSpy.mockRestore();
});

// ---------------------------------------------------------------------------
// Helper: minimal State with rate-limit-relevant fields
// ---------------------------------------------------------------------------

function makeState(overrides: Partial<State> = {}): State {
  return {
    githubToken: null,
    copilotToken: null,
    copilotApiBaseUrl: null,
    accountType: "individual",
    models: null,
    vsCodeVersion: null,
    copilotChatVersion: null,
    vsCodeVersionSource: null,
    copilotChatVersionSource: null,
    rateLimitWait: false,
    rateLimitSeconds: null,
    lastRequestTimestamp: null,
    optSanitizeOrphanedToolResults: false,
    optReorderToolResults: false,
    optToolCallDebug: false,
    stWebSearchEnabled: false,
    stWebSearchApiKey: null,
    ipWhitelistEnabled: false,
    ipWhitelistRanges: [],
    trustedProxyRanges: [],
    corsEnabled: false,
    corsAllowedOrigins: [],
    socks5Enabled: false,
    socks5Host: null,
    socks5Port: null,
    socks5Username: null,
    socks5Password: null,
    socks5CopilotPolicy: "default",
    socks5BridgePort: null,
    ...overrides,
  };
}

// ===========================================================================
// checkRateLimit
// ===========================================================================

describe("checkRateLimit", () => {
  test("no-op when rateLimitSeconds is null", async () => {
    const s = makeState();
    await checkRateLimit(s);
    expect(s.lastRequestTimestamp).toBeNull();
  });

  test("first request sets timestamp and returns", async () => {
    const s = makeState({
      rateLimitSeconds: 10,
    });
    await checkRateLimit(s);
    expect(s.lastRequestTimestamp).toBeGreaterThan(0);
  });

  test("elapsed > limit → updates timestamp and returns", async () => {
    const past = Date.now() - 20_000; // 20 seconds ago
    const s = makeState({
      rateLimitSeconds: 10,
      lastRequestTimestamp: past,
    });
    await checkRateLimit(s);
    expect(s.lastRequestTimestamp!).toBeGreaterThan(past);
  });

  test("under limit + rateLimitWait=false → throws 429", async () => {
    const s = makeState({
      rateLimitSeconds: 60,
      rateLimitWait: false,
      lastRequestTimestamp: Date.now(),
    });

    try {
      await checkRateLimit(s);
      expect(true).toBe(false);
    } catch (err: unknown) {
      expect(err).toBeDefined();
      const httpErr = err as { status: number };
      expect(httpErr.status).toBe(429);
    }
  });

  test("under limit + rateLimitWait=true → waits then continues", async () => {
    const s = makeState({
      rateLimitSeconds: 60,
      rateLimitWait: true,
      lastRequestTimestamp: Date.now(),
    });

    // With mocked sleep this resolves instantly
    await checkRateLimit(s);

    // After sleep, timestamp is updated
    expect(s.lastRequestTimestamp).toBeDefined();
  });
});
