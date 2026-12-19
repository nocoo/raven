import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copilotBaseUrl,
  copilotHeaders,
  copilotHeadersForToken,
  GITHUB_API_BASE_URL,
  GITHUB_BASE_URL,
  githubHeaders,
  resolveGitHubEndpoints,
} from "../../src/lib/api-config";
import { state } from "../../src/lib/state";

let saved: typeof state;
beforeEach(() => {
  saved = { ...state };
  Object.assign(state, {
    copilotToken: "test-token",
    githubToken: "gh-token",
    vsCodeVersion: "1.117.0",
    copilotChatVersion: "0.45.1",
    accountType: "individual",
    copilotApiBaseUrl: null,
  });
});
afterEach(() => Object.assign(state, saved));

describe("GitHub endpoints & headers", () => {
  test("resolves public GitHub, GHE.com endpoints, fallbacks, and rejects unsafe hosts", () => {
    expect(resolveGitHubEndpoints()).toEqual({
      host: "github.com",
      webBaseUrl: "https://github.com",
      apiBaseUrl: "https://api.github.com",
      copilotApiBaseUrl: "https://api.githubcopilot.com",
      isEnterprise: false,
    });
    expect([GITHUB_BASE_URL, GITHUB_API_BASE_URL]).toEqual([
      "https://github.com",
      "https://api.github.com",
    ]);

    for (const host of ["octocorp.ghe.com", "https://octocorp.ghe.com/", "  OCTOCORP.ghe.com  "]) {
      expect(resolveGitHubEndpoints(host)).toEqual({
        host: "octocorp.ghe.com",
        webBaseUrl: "https://octocorp.ghe.com",
        apiBaseUrl: "https://api.octocorp.ghe.com",
        copilotApiBaseUrl: "https://copilot-api.octocorp.ghe.com",
        isEnterprise: true,
      });
    }

    for (const bad of [
      "http://octocorp.ghe.com",
      "https://octocorp.ghe.com/path",
      "https://octocorp.ghe.com?tenant=other",
      "https://octocorp.ghe.com:444",
      "api.octocorp.ghe.com",
      "github.example.com",
      "octocorp.ghe.com.evil.test",
    ]) {
      expect(() => resolveGitHubEndpoints(bad)).toThrow(
        "RAVEN_GITHUB_HOST must be github.com or a SUBDOMAIN.ghe.com hostname",
      );
    }

    expect(copilotBaseUrl(state, resolveGitHubEndpoints("octocorp.ghe.com"))).toBe(
      "https://copilot-api.octocorp.ghe.com",
    );
    state.accountType = "enterprise";
    state.copilotApiBaseUrl = "https://api.enterprise.githubcopilot.com";
    expect(copilotBaseUrl(state)).toBe("https://api.enterprise.githubcopilot.com");
  });

  test("builds Copilot/GitHub headers with version fallback, vision flag, and atomic token snapshot", () => {
    const ch = copilotHeaders(state);
    expect(ch).toMatchObject({
      "x-github-api-version": "2025-10-01",
      "x-interaction-type": "conversation-panel",
      "editor-version": "vscode/1.117.0",
      "editor-plugin-version": "copilot-chat/0.45.1",
      "user-agent": "GitHubCopilotChat/0.45.1",
    });
    expect(ch["copilot-vision-request"]).toBeUndefined();
    expect(copilotHeaders(state, true)["copilot-vision-request"]).toBe("true");

    state.copilotChatVersion = null;
    expect(copilotHeaders(state)["editor-plugin-version"]).toBe("copilot-chat/0.45.1");
    expect(githubHeaders(state)).toMatchObject({
      "x-github-api-version": "2025-10-01",
      "editor-version": "vscode/1.117.0",
      "editor-plugin-version": "copilot-chat/0.45.1",
      "user-agent": "GitHubCopilotChat/0.45.1",
    });

    // copilotHeadersForToken uses explicit token & tolerates null
    expect(copilotHeadersForToken(state, "explicit").Authorization).toBe("Bearer explicit");
    expect(copilotHeadersForToken(state, null).Authorization).toBe("Bearer ");
    expect(copilotHeadersForToken(state, "tok", true)["copilot-vision-request"]).toBe("true");
    state.copilotToken = "wrap";
    expect({ ...copilotHeaders(state), "x-request-id": undefined }).toEqual({
      ...copilotHeadersForToken(state, "wrap"),
      "x-request-id": undefined,
    });
  });
});
