import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { state } from "../../src/lib/state";
import {
  getCopilotToken,
  getCopilotUsage,
  getDeviceCode,
  getGitHubUser,
} from "../../src/services/github";
import { getVSCodeVersion } from "../../src/services/versions";

let saved: typeof state;
let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  saved = { ...state };
  Object.assign(state, {
    copilotToken: "test-jwt",
    githubToken: "test-github-token",
    vsCodeVersion: "1.90.0",
    accountType: "individual",
    copilotApiBaseUrl: null,
  });
  fetchSpy = vi.spyOn(globalThis, "fetch");
});

afterEach(() => {
  Object.assign(state, saved);
  fetchSpy.mockRestore();
  vi.useRealTimers();
});

describe("GitHub & version services", () => {
  test("getCopilotToken, getDeviceCode, getGitHubUser, and getCopilotUsage parse responses and throw on non-ok", async () => {
    fetchSpy.mockResolvedValueOnce(
      Response.json({ token: "jwt-123", expires_at: 1700000000, refresh_in: 1500 }),
    );
    expect(await getCopilotToken()).toMatchObject({
      token: "jwt-123",
      refresh_in: 1500,
      expires_at: 1700000000,
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.github.com/copilot_internal/v2/token",
      expect.any(Object),
    );
    fetchSpy.mockResolvedValueOnce(new Response("no", { status: 401 }));
    await expect(getCopilotToken()).rejects.toThrow("Failed to get Copilot token");

    fetchSpy.mockResolvedValueOnce(
      Response.json({
        device_code: "dc-1",
        user_code: "ABCD",
        verification_uri: "https://github.com/login/device",
        expires_in: 900,
        interval: 5,
      }),
    );
    expect(await getDeviceCode()).toMatchObject({
      device_code: "dc-1",
      user_code: "ABCD",
      interval: 5,
    });
    fetchSpy.mockResolvedValueOnce(new Response("err", { status: 500 }));
    await expect(getDeviceCode()).rejects.toThrow("Failed to get device code");

    fetchSpy.mockResolvedValueOnce(Response.json({ login: "test-user" }));
    expect((await getGitHubUser()).login).toBe("test-user");
    fetchSpy.mockResolvedValueOnce(new Response("no", { status: 403 }));
    await expect(getGitHubUser()).rejects.toThrow("Failed to get GitHub user");

    fetchSpy.mockResolvedValueOnce(
      Response.json({ access_type_sku: "pro", copilot_plan: "pro", chat_enabled: true }),
    );
    expect((await getCopilotUsage()).copilot_plan).toBe("pro");
    fetchSpy.mockResolvedValueOnce(new Response("no", { status: 401 }));
    await expect(getCopilotUsage()).rejects.toThrow("Failed to get Copilot usage");
  });

  test("getVSCodeVersion parses pkgver, falls back on mismatch/error, and aborts after 5s", async () => {
    fetchSpy.mockResolvedValueOnce(new Response("pkgver=1.96.2\n"));
    expect(await getVSCodeVersion()).toBe("1.96.2");
    fetchSpy.mockResolvedValueOnce(new Response("no match"));
    expect(await getVSCodeVersion()).toBe("1.117.0");
    fetchSpy.mockRejectedValueOnce(new Error("network"));
    expect(await getVSCodeVersion()).toBe("1.117.0");

    vi.useFakeTimers();
    let signal: AbortSignal | null | undefined;
    fetchSpy.mockImplementationOnce((_input: string | URL | Request, init?: RequestInit) => {
      signal = init?.signal;
      return new Promise<Response>((_res, rej) => {
        signal?.addEventListener("abort", () => rej(signal?.reason), { once: true });
      });
    });
    const lookup = getVSCodeVersion();
    await vi.advanceTimersByTimeAsync(5000);
    expect(signal?.aborted).toBe(true);
    expect(await lookup).toBe("1.117.0");
  });
});
