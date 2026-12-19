import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { HTTPError } from "../../src/lib/error";
import * as socks5 from "../../src/lib/socks5-bridge";
import { state } from "../../src/lib/state";
import * as sentinel from "../../src/lib/token-sentinel";
import type { AnthropicMessagesPayload } from "../../src/protocols/anthropic/types";
import { SystemoneUpstreamError } from "../../src/protocols/native-json";
import {
  hasAgentHistory,
  hasVisionContent,
  prepareCopilotNativeRequest,
  withStreamingUsage,
} from "../../src/upstream/copilot-payloads";
import {
  sendCopilotEmbeddings,
  sendCopilotNative,
  sendCopilotNativeJson,
  sendCopilotOpenAI,
  sendCopilotResponses,
} from "../../src/upstream/transport";
import { CopilotNativeJsonUpstreamError } from "../../src/upstream/types";

const SAVED = {
  copilotToken: state.copilotToken,
  copilotApiBaseUrl: state.copilotApiBaseUrl,
  accountType: state.accountType,
  vsCodeVersion: state.vsCodeVersion,
  copilotChatVersion: state.copilotChatVersion,
};

beforeEach(() => {
  state.copilotToken = "tok-1";
  state.copilotApiBaseUrl = "https://copilot.invalid";
  state.accountType = "individual";
  state.vsCodeVersion = "1.90.0";
  state.copilotChatVersion = "0.45.1";
});

afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(state, SAVED);
});

const jsonResp = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("copilot-payloads helpers", () => {
  test("withStreamingUsage injects include_usage only when enabled and streaming", () => {
    expect<unknown>(withStreamingUsage({ stream: true }, true)).toEqual({
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(
      withStreamingUsage({ stream: true, stream_options: { include_usage: false } }, true),
    ).toEqual({
      stream: true,
      stream_options: { include_usage: false },
    });
    expect(withStreamingUsage({ stream: false }, true)).toEqual({ stream: false });
  });

  test("hasVisionContent and hasAgentHistory inspect Responses inputs", () => {
    expect(hasVisionContent({ model: "m", input: "text" })).toBe(false);
    expect(
      hasVisionContent({
        model: "m",
        input: [{ role: "user", content: [{ type: "input_image", image_url: "data:..." }] }],
      }),
    ).toBe(true);
    expect(hasAgentHistory({ model: "m", input: "text" })).toBe(false);
    expect(hasAgentHistory({ model: "m", input: [{ type: "function_call" }] })).toBe(true);
  });

  test("prepareCopilotNativeRequest strips defer_loading/strict, empty thinking, and merges betas", () => {
    const prep = prepareCopilotNativeRequest(
      {
        model: "claude-sonnet-4",
        max_tokens: 100,
        thinking: { type: "enabled", budget_tokens: 1024 },
        tools: [{ name: "t", input_schema: {}, defer_loading: true, strict: true } as never],
        messages: [
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "   " } as never,
              { type: "thinking", thinking: "Thinking..." } as never,
              { type: "text", text: "ok" },
            ],
          },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: "ok" }] },
        ],
      } as unknown as AnthropicMessagesPayload,
      "claude-sonnet-4",
      "prompt-caching-2024-07-31",
    );
    expect(prep.isAgentCall).toBe(true);
    expect(prep.anthropicBeta).toBe("prompt-caching-2024-07-31,interleaved-thinking-2025-05-14");
    const parsed = JSON.parse(prep.body);
    expect(parsed.tools[0]).not.toHaveProperty("defer_loading");
    expect(parsed.tools[0]).not.toHaveProperty("strict");
    expect(parsed.messages[0].content).toEqual([{ type: "text", text: "ok" }]);
  });
});

describe("sendCopilot transport & 401 refresh", () => {
  test("throws when Copilot token is missing", async () => {
    state.copilotToken = null;
    await expect(sendCopilotEmbeddings({ model: "e", input: "hi" })).rejects.toThrow(
      "Copilot token not found",
    );
  });

  test("retries once after 401 token-expired refresh and respects proxyUrl", async () => {
    vi.spyOn(socks5, "getProxyUrl").mockReturnValue("http://127.0.0.1:1080");
    const noteSpy = vi.spyOn(sentinel, "noteLlm401").mockImplementation(() => {});
    const refreshSpy = vi.spyOn(sentinel, "refreshNow").mockImplementation(async () => {
      state.copilotToken = "tok-2";
      return { ok: true, tokenWasUpdated: true, refreshInSeconds: 1800 };
    });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("token expired", { status: 401 }))
      .mockResolvedValueOnce(
        jsonResp({
          object: "list",
          data: [],
          model: "e",
          usage: { prompt_tokens: 1, total_tokens: 1 },
        }),
      );

    const result = await sendCopilotEmbeddings(
      { model: "e", input: "hi" },
      { fetch: fetcher as unknown as typeof fetch },
    );
    expect(result).toMatchObject({ model: "e" });
    expect(noteSpy).toHaveBeenCalledWith("token-expired");
    expect(refreshSpy).toHaveBeenCalledWith("llm-401", "tok-1");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect((fetcher.mock.calls[0]?.[1] as { proxy?: string })?.proxy).toBe("http://127.0.0.1:1080");
  });

  test("does not retry on non-expired 401, failed refresh, or allowReplay=false", async () => {
    const noteSpy = vi.spyOn(sentinel, "noteLlm401").mockImplementation(() => {});
    const refreshSpy = vi
      .spyOn(sentinel, "refreshNow")
      .mockResolvedValue({ ok: false, error: new Error("failed"), cooldownMs: 5000 });

    const f1 = vi.fn<typeof fetch>().mockResolvedValue(new Response("bad perms", { status: 401 }));
    await expect(
      sendCopilotOpenAI(
        { model: "m", messages: [{ role: "user", content: "hi" }] },
        { fetch: f1 as unknown as typeof fetch },
      ),
    ).rejects.toBeInstanceOf(HTTPError);
    expect(noteSpy).toHaveBeenCalledWith("other-401");
    expect(refreshSpy).not.toHaveBeenCalled();

    const f2 = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("token expired", { status: 401 }));
    await expect(
      sendCopilotResponses({ model: "m", input: "hi" }, { fetch: f2 as unknown as typeof fetch }),
    ).rejects.toBeInstanceOf(HTTPError);
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    const f3 = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("token expired", { status: 401 }));
    await expect(
      sendCopilotNative(
        {
          model: "m",
          max_tokens: 8,
          messages: [{ role: "user", content: "hi" }],
        } as AnthropicMessagesPayload,
        { copilotModel: "m" },
        { fetch: f3 as unknown as typeof fetch, allowReplay: false },
      ),
    ).rejects.toBeInstanceOf(HTTPError);
    expect(f3).toHaveBeenCalledTimes(1);
  });

  test("streams SSE responses for streaming payloads", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('data: {"ok":true}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );
    const stream = await sendCopilotOpenAI(
      { model: "m", stream: true, messages: [{ role: "assistant", content: "hi" }] },
      { fetch: fetcher as unknown as typeof fetch, requestUsage: true },
    );
    const items = [];
    for await (const ev of stream as AsyncIterable<{ data: string }>) items.push(ev.data);
    expect(items).toEqual(['{"ok":true}']);
  });
});

describe("sendCopilotNativeJson & sendCustom", () => {
  test("validates base URL, multipart edits, SSE rejection, read errors, and redaction", async () => {
    state.copilotApiBaseUrl = null;
    await expect(sendCopilotNativeJson("systemone", { model: "s" })).rejects.toThrow(
      "Copilot token has no API endpoint for systemone",
    );
    await expect(sendCopilotNativeJson("decisions", { model: "d" })).rejects.toThrow(
      "Copilot token has no API endpoint for native JSON",
    );

    state.copilotApiBaseUrl = "https://copilot.invalid";
    await expect(
      sendCopilotNativeJson("images", { model: "i" }, { imageEndpoint: "/v1/images/edits" }),
    ).rejects.toThrow("Image edits requires a multipart payload");

    const fErr = vi.fn<typeof fetch>().mockRejectedValue(new Error("socket hangup"));
    await expect(
      sendCopilotNativeJson(
        "systemone",
        { model: "s" },
        { config: { fetch: fErr as unknown as typeof fetch } },
      ),
    ).rejects.toBeInstanceOf(SystemoneUpstreamError);

    const fSse = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response("", { status: 400, headers: { "content-type": "text/event-stream" } }),
      );
    await expect(
      sendCopilotNativeJson(
        "decisions",
        { model: "d" },
        { config: { fetch: fSse as unknown as typeof fetch } },
      ),
    ).rejects.toBeInstanceOf(HTTPError);

    const fReadFail = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      text: () => Promise.reject(new Error("read failed")),
    } as unknown as Response);
    await expect(
      sendCopilotNativeJson(
        "decisions",
        { model: "d" },
        { config: { fetch: fReadFail as unknown as typeof fetch } },
      ),
    ).rejects.toBeInstanceOf(CopilotNativeJsonUpstreamError);

    const fTextFail = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("leaked tok-1 error", {
        status: 500,
        headers: { "content-type": "text/plain" },
      }),
    );
    const res = await sendCopilotNativeJson(
      "images",
      { model: "i" },
      { config: { fetch: fTextFail as unknown as typeof fetch } },
    );
    expect(res.failed).toBe(true);
    expect(res.data).toBeNull();
    expect(res.text).not.toContain("tok-1");
  });
});
