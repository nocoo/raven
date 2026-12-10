import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { HTTPError } from "../../src/lib/error";
import { state } from "../../src/lib/state";
import type { TimerFactory } from "../../src/lib/token";

let tmpDir: string;
let tmpTokenPath: string;

vi.mock("../../src/lib/paths", () => ({
  PATHS: {
    get APP_DIR() {
      return path.dirname(tmpTokenPath);
    },
    get GITHUB_TOKEN_PATH() {
      return tmpTokenPath;
    },
  },
}));

const { setupGitHubToken, setupCopilotToken, stopCopilotTokenSentinel } = await import(
  "../../src/lib/token"
);

let saved: typeof state;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let sleepSpy: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  saved = { ...state };
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "raven-token-test-"));
  tmpTokenPath = path.join(tmpDir, "github_token");
  Object.assign(state, {
    githubToken: null,
    copilotToken: null,
    vsCodeVersion: "1.90.0",
    accountType: "individual",
  });
  fetchSpy = vi.spyOn(globalThis, "fetch");
  sleepSpy = vi.spyOn(Bun, "sleep").mockResolvedValue();
});

afterEach(async () => {
  stopCopilotTokenSentinel();
  Object.assign(state, saved);
  fetchSpy.mockRestore();
  sleepSpy.mockRestore();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function createFakeTimers() {
  let nextId = 1;
  const timers: Array<{ id: number; ms: number; cleared: boolean }> = [];
  const factory: TimerFactory = {
    setTimeout: ((_cb: () => unknown, ms = 0) => {
      const id = nextId++;
      timers.push({ id, ms, cleared: false });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout,
    clearTimeout: ((id: unknown) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    }) as typeof clearTimeout,
  };
  return { factory, timers };
}

const deviceResp = () =>
  Response.json({
    device_code: "dc-1",
    user_code: "ABCD-1234",
    verification_uri: "https://github.com/login/device",
    expires_in: 900,
    interval: 0,
  });

describe("setupGitHubToken", () => {
  test("reads existing token, runs device flow when empty or forced, and propagates errors", async () => {
    await fs.writeFile(tmpTokenPath, "existing-token");
    fetchSpy.mockResolvedValueOnce(Response.json({ login: "testuser" }));
    await setupGitHubToken();
    expect(state.githubToken).toBe("existing-token");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Empty file -> device flow writes token
    await fs.writeFile(tmpTokenPath, "");
    fetchSpy
      .mockResolvedValueOnce(deviceResp())
      .mockResolvedValueOnce(
        Response.json({ access_token: "gho_test", token_type: "bearer", scope: "" }),
      )
      .mockResolvedValueOnce(Response.json({ login: "testuser" }));
    await setupGitHubToken();
    expect(state.githubToken).toBe("gho_test");
    expect(await fs.readFile(tmpTokenPath, "utf8")).toBe("gho_test");

    // force: true ignores existing token
    fetchSpy
      .mockResolvedValueOnce(deviceResp())
      .mockResolvedValueOnce(
        Response.json({ access_token: "gho_forced", token_type: "bearer", scope: "" }),
      )
      .mockResolvedValueOnce(Response.json({ login: "testuser" }));
    await setupGitHubToken({ force: true });
    expect(state.githubToken).toBe("gho_forced");

    // HTTPError & generic network Error propagation
    await fs.writeFile(tmpTokenPath, "");
    fetchSpy.mockResolvedValueOnce(new Response("bad", { status: 401 }));
    await expect(setupGitHubToken()).rejects.toThrow(HTTPError);

    fetchSpy.mockResolvedValueOnce(deviceResp()).mockRejectedValueOnce(new Error("net down"));
    const err = await setupGitHubToken().catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(HTTPError);
  });
});

describe("setupCopilotToken", () => {
  test("bootstraps sentinel, replaces timer on re-entry, and stops idempotently", async () => {
    const { factory, timers } = createFakeTimers();
    const mockToken = (token: string, refresh_in: number) =>
      fetchSpy.mockResolvedValueOnce(
        Response.json({
          token,
          expires_at: 9999999999,
          refresh_in,
          endpoints: { api: "https://api.enterprise.githubcopilot.com" },
        }),
      );

    mockToken("first-jwt", 1500);
    await setupCopilotToken(factory);
    expect([state.copilotToken, state.copilotApiBaseUrl]).toEqual([
      "first-jwt",
      "https://api.enterprise.githubcopilot.com",
    ]);
    expect(timers[0]).toMatchObject({ ms: 1440_000, cleared: false });

    mockToken("second-jwt", 600);
    await setupCopilotToken(factory);
    expect(state.copilotToken).toBe("second-jwt");
    expect(timers[0]?.cleared).toBe(true);
    expect(timers.filter((t) => !t.cleared)).toMatchObject([{ ms: 540_000 }]);

    stopCopilotTokenSentinel();
    expect(timers.filter((t) => !t.cleared)).toHaveLength(0);
    expect(() => stopCopilotTokenSentinel()).not.toThrow();
  });
});
