import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { runIsolatedEval } from "../lib/eval-isolated";
import { liveCases, selectLiveCases } from "../lib/live-proxy-cases";
import { liveRequestGuard } from "../lib/live-proxy-guard";
import {
  liveNativeEvidence,
  liveProxyUrl,
  parseLiveKey,
  readLiveKey,
} from "../lib/live-proxy-runner";
import { assertLiveReply, inspectFrames, inspectJson } from "../lib/live-proxy-wire";
import {
  runTypedModelCases,
  selectTypedModelCases,
  typedModelCases,
  typedModelReplyError,
} from "../typed-model-cases";

describe("eval matrix & harness", () => {
  test("manifests cover all 50 cross-protocol cases and 7 typed-model cases", () => {
    expect(liveCases).toHaveLength(50);
    expect(new Set(liveCases.map((c) => c.id)).size).toBe(50);
    expect(new Set(liveCases.map((c) => c.protocol))).toEqual(
      new Set(["chat", "responses", "messages", "gemini"]),
    );
    expect(new Set(liveCases.map((c) => c.strategy))).toEqual(
      new Set([
        "copilot-openai-direct",
        "copilot-responses",
        "copilot-translated",
        "copilot-chat-via-responses",
        "protocol-converted",
        "gemini-chat",
      ]),
    );
    expect(selectLiveCases(["gemini-4-neon.chat.text.json"])).toHaveLength(1);
    expect(() => selectLiveCases(["unknown.case"])).toThrow(/Unknown live case/);

    expect(typedModelCases).toHaveLength(7);
    expect(selectTypedModelCases(["gpt-image-2.5-flare.image"])).toHaveLength(1);
    expect(() => selectTypedModelCases(["unknown.typed"])).toThrow(/Unknown typed-model case/);
  });

  test("liveRequestGuard enforces 1 call/request, endpoint allowlist, and stop-on-error", async () => {
    let calls = 0;
    const baseFetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        calls++;
        expect(init?.redirect).toBe("error");
        const url = new URL(input instanceof Request ? input.url : input);
        return new Response("ok", { status: url.pathname === "/v1/decisions" ? 500 : 200 });
      },
      { preconnect: () => undefined },
    ) as typeof fetch;

    const guard = liveRequestGuard(baseFetch, "https://api.githubcopilot.com", 5);
    expect(() => liveRequestGuard(baseFetch, "https://api.githubcopilot.com", 0)).toThrow();

    await guard.run(async () => {
      const res = await guard.fetch("https://api.githubcopilot.com/chat/completions");
      expect(res.status).toBe(200);
      await expect(guard.fetch("https://api.githubcopilot.com/chat/completions")).rejects.toThrow(
        /second upstream call/,
      );
    });

    await guard.run(async () => {
      await expect(guard.fetch("https://api.githubcopilot.com/models")).rejects.toThrow(
        /cannot refresh/,
      );
    });

    await guard.run(async () => {
      const res = await guard.fetch("https://api.githubcopilot.com/v1/decisions");
      expect(res.status).toBe(500);
    });

    await guard.run(async () => {
      await expect(guard.fetch("https://api.githubcopilot.com/responses")).rejects.toThrow(
        /guard is closed/,
      );
    });
    expect(calls).toBe(2);
    expect(guard.count()).toBe(2);
  });

  test("runner helpers validate loopback URL, private key file, and wire error rejections", () => {
    expect(liveProxyUrl("http://127.0.0.1:7024/")).toBe("http://127.0.0.1:7024");
    expect(() => liveProxyUrl("https://example.com")).toThrow(/loopback/);
    expect(() => parseLiveKey("short")).toThrow(/API key/);

    const dir = mkdtempSync(join(tmpdir(), "raven-eval-key-"));
    try {
      const file = join(dir, "key");
      writeFileSync(file, "rk-private-test-key-123456\n", { mode: 0o600 });
      chmodSync(file, 0o600);
      expect(readLiveKey(file)).toBe("rk-private-test-key-123456");
      chmodSync(file, 0o644);
      expect(() => readLiveKey(file)).toThrow(/private/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const chatText = selectLiveCases(["gemini-4-neon.chat.text.json"])[0]!;
    expect(() =>
      assertLiveReply(chatText, {
        model: "gemini-4-neon",
        text: "WRONG_MARKER",
        tools: [],
        terminal: "stop",
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    ).toThrow(/marker/);
    expect(() => inspectJson("chat", { error: { message: "bad" } })).toThrow(/error/);
    expect(() => inspectFrames("chat", [])).toThrow(/Empty SSE/);
    expect(() =>
      inspectFrames("responses", [
        {
          event: "response.output_text.delta",
          data: '{"type":"response.output_text.delta","delta":"x"}',
        },
      ]),
    ).toThrow(/preceded response\.created/);
  });

  test("typedModelReplyError and runTypedModelCases stop on first failure and redact key", async () => {
    const emb = selectTypedModelCases(["text-embedding-3-small.embeddings"])[0]!;
    const dec = selectTypedModelCases(["microsoft-decision-1.systemone"])[0]!;
    const img = selectTypedModelCases(["gpt-image-2.5-flare.image"])[0]!;

    expect(
      typedModelReplyError(emb, 200, "application/json", '{"data":[{"embedding":[0.1]}]}'),
    ).toBeNull();
    expect(typedModelReplyError(emb, 200, "application/json", '{"data":[]}')).toMatch(/Missing/);
    expect(
      typedModelReplyError(
        dec,
        200,
        "application/json",
        '{"answers":{"next_step":{"type":"refusal"}}}',
      ),
    ).toBe("Decision refused");
    expect(
      typedModelReplyError(img, 200, "application/json", '{"data":[{"b64_json":"AA=="}]}'),
    ).toBeNull();
    expect(typedModelReplyError(img, 502, "application/json", "{}")).toBe("HTTP 502");

    const secret = "rk-secret-typed-token-999";
    let calls = 0;
    const results = await runTypedModelCases([emb, dec], {
      url: "http://127.0.0.1:7024",
      key: secret,
      fetchImpl: async () => {
        calls++;
        return new Response(`bad ${secret}`, { status: 500 });
      },
    });
    expect(calls).toBe(1);
    expect(results[0]?.error).toBe("HTTP 500");
    expect(results[0]?.excerpt).not.toContain(secret);
    expect(results[0]?.excerpt).toContain("[REDACTED]");
    expect(results[1]?.error).toBe("not_run");
  });

  test("isolated full 58-case eval passes end-to-end against HEAD createApp", async () => {
    const summary = await runIsolatedEval();
    expect(summary.live).toHaveLength(50);
    expect(summary.live.every((r) => r.status === "passed")).toBe(true);
    expect(summary.typed).toHaveLength(7);
    expect(summary.typed.every((r) => r.error === null)).toBe(true);
    expect(summary.imageEditPassed).toBe(true);
    expect(summary.persistedTotal).toBe(58);
    expect(summary.persistedSuccess).toBe(58);

    const evidence = liveNativeEvidence(liveCases, summary.live, "0".repeat(40));
    expect(evidence).toHaveLength(6);
  });
});
