/** @jsxImportSource @opentui/react */
import os from "node:os";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { BreakdownEntry, TuiDataSource } from "../src/model/types.ts";
import { App } from "../src/view/App.tsx";

function makeBreakdown(key: string, count: number, accountName?: string): BreakdownEntry {
  return {
    key,
    count,
    input_tokens: count * 100,
    output_tokens: count * 50,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    observed_input_tokens: count * 100,
    total_tokens: count * 150,
    avg_latency_ms: 400,
    p95_latency_ms: 800,
    avg_ttft_ms: 150,
    error_count: 0,
    error_rate: 0,
    first_seen: 1,
    last_seen: 2,
    native_count: count,
    translated_count: 0,
    unknown_count: 0,
    ...(accountName ? { account_name: accountName } : {}),
  };
}

function createMockSource(): TuiDataSource {
  return {
    mode: "attach",
    targetLabel: "127.0.0.1:7024",
    getLive: async () => ({
      status: "ok",
      version: "4.0.0",
      component: "proxy",
      timestamp: new Date().toISOString(),
      uptime: 1200,
      database: { connected: true },
    }),
    getSummary: async () => ({
      total_requests: 12,
      total_tokens: 24_000,
      total_input_tokens: 20_000,
      total_output_tokens: 4_000,
      total_cache_read_tokens: 10_000,
      total_cache_write_tokens: 0,
      total_observed_input_tokens: 20_000,
      error_count: 1,
      error_rate: 1 / 12,
      avg_latency_ms: 1500,
      avg_ttft_ms: 320,
      avg_processing_ms: 22,
      stream_count: 10,
      sync_count: 2,
      native_count: 9,
      translated_count: 3,
      unknown_count: 0,
    }),
    getTimeseries: async () => [],
    getPercentiles: async () => ({
      p50: 1200,
      p75: 1800,
      p90: 2400,
      p95: 3000,
      p99: 4000,
      min: 300,
      max: 4200,
      count: 12,
    }),
    getBreakdown: async (by) => {
      if (by === "model") {
        return [
          makeBreakdown("claude-opus-4-6", 530),
          makeBreakdown("claude-sonnet-4", 371),
          makeBreakdown("gpt-4.1", 210),
          makeBreakdown("gpt-5-mini", 32),
        ];
      }
      return [makeBreakdown("key_1", 530, "cli-primary"), makeBreakdown("key_2", 32, "ide-sub")];
    },
    getRequests: async () => ({ data: [], has_more: false, total: 0 }),
    getSentinelStatus: async () => ({
      active: true,
      hasInflight: false,
      cooldownRemainingMs: 0,
      lastSuccessAt: Date.now() - 60_000,
      counters: {
        refreshSucceededTokenUpdated: 2,
        llm401TokenExpired: 0,
        llm401Other: 0,
        cacheModels401: 0,
        refreshFailed: 0,
        refreshUpstreamCalls: 2,
      },
    }),
    getConnectionInfo: async () => ({
      base_url: "http://127.0.0.1:7024",
      endpoints: {
        chat_completions: "/v1/chat/completions",
        messages: "/v1/messages",
        responses: "/v1/responses",
        models: "/v1/models",
        embeddings: "/v1/embeddings",
      },
      models: ["claude-sonnet-4"],
    }),
    getCopilotUser: async () => ({
      login: "nocoo",
      copilot_plan: "individual_pro_plus",
      quota_reset_date: "2027-01-01",
    }),
    getCopilotModels: async () => ({ data: [{ id: "claude-sonnet-4", vendor: "Anthropic" }] }),
    refreshCopilotModels: async () => ({ data: [{ id: "claude-sonnet-4", vendor: "Anthropic" }] }),
    listKeys: async () => [],
    createKey: async (name) => ({
      id: "k1",
      name,
      key_prefix: "rk-1234",
      key: "rk-123456",
      created_at: Date.now(),
      last_used_at: null,
      revoked_at: null,
    }),
    revokeKey: async () => {},
    deleteKey: async () => {},
    getGlobalIPPolicy: async () => ({ enabled: false, ranges: [], trusted_proxies: [] }),
    saveGlobalIPPolicy: async (p) => p,
    getKeyIPPolicy: async () => ({ enabled: false, ranges: [] }),
    saveKeyIPPolicy: async (_id, p) => p,
    lookupIP: async (ip) => ({ ip, location: null, fetched_at: Date.now(), cached: false }),
    getSettings: async () => ({
      history_retention_days: 90,
      vscode_version: { effective: "1.117.0", source: "local", override: null },
      copilot_chat_version: { effective: "0.41.2", source: "local", override: null },
      optimizations: {
        sanitize_orphaned_tool_results: {
          enabled: true,
          key: "opt_sanitize_orphaned_tool_results",
        },
        reorder_tool_results: { enabled: true, key: "opt_reorder_tool_results" },
        tool_call_debug: { enabled: false, key: "tool_call_debug" },
      },
      debug: { tool_call_debug: { enabled: false, key: "tool_call_debug" } },
      server_tools: { web_search: { enabled: true, has_api_key: true } },
      ip_whitelist: { enabled: false, trusted_proxies: [], ranges: [] },
      cors: { enabled: false, allowed_origins: [] },
    }),
    updateSetting: async () => {
      throw new Error("unused");
    },
    deleteSetting: async () => {
      throw new Error("unused");
    },
    getSocks5: async () => ({
      enabled: false,
      host: null,
      port: null,
      username: null,
      hasPassword: false,
      copilotPolicy: "default",
      bridgeStatus: "stopped",
      bridgePort: null,
    }),
    saveSocks5: async () => {
      throw new Error("unused");
    },
    testSocks5: async () => ({ success: true, latencyMs: 10 }),
    subscribeLogs: (_onEv, onStatus) => {
      onStatus?.(true);
      return () => onStatus?.(false);
    },
  };
}

describe("OpenTUI App smoke render", () => {
  it("mounts Overview via OpenTUI testRender and destroys cleanly", async () => {
    const setup = await testRender(<App source={createMockSource()} onQuit={() => {}} />, {
      width: 180,
      height: 55,
    });
    try {
      let frame = "";
      for (let i = 0; i < 20; i++) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 25));
          await setup.renderOnce();
        });
        frame = setup.captureCharFrame();
        if (frame.includes("cli-pri")) break;
      }
      expect(frame).toContain("RAVEN");
      expect(frame).toContain("v4.0.0");
      expect(frame).toContain("COPILOT & HOST");
      expect(frame).toContain("TRAFFIC");
      expect(frame).toContain("Requests");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  it("preserves single-line tabs, KPIs, host/strip metrics, and footer hairline at 140x42", async () => {
    const cpuSpy = vi.spyOn(os, "cpus").mockReturnValue([
      {
        model: "Test CPU",
        speed: 2400,
        times: { user: 100, nice: 0, sys: 50, idle: 9850, irq: 0 },
      },
    ]);
    try {
      const setup = await testRender(<App source={createMockSource()} onQuit={() => {}} />, {
        width: 140,
        height: 42,
      });
      try {
        let frame = "";
        for (let i = 0; i < 20; i++) {
          await act(async () => {
            await new Promise((r) => setTimeout(r, 25));
            await setup.renderOnce();
          });
          frame = setup.captureCharFrame();
          if (frame.includes("cli-pri")) break;
        }
        expect(frame).toContain("1 Overview");
        expect(frame).toContain("v4.0.0");
        expect(frame).toContain("2 Analytics");
        expect(frame).toContain("3 Copilot");
        expect(frame).toContain("4 Connect");
        expect(frame).toContain("5 Settings");
        expect(frame).toContain("6 Logs");

        expect(frame).toContain("REQUESTS");
        expect(frame).toContain("TOKENS");
        expect(frame).toContain("SUCCESS");
        expect(frame).toContain("ERRORS");

        expect(frame).toContain("LOAD");
        expect(frame).toContain("PREM");
        expect(frame).toContain("CHAT");
        expect(frame).toContain("Native");
        expect(frame).toContain("Translated");
        expect(frame).toContain("Stream");
        expect(frame).toContain("Sync");
        expect(frame).toContain("TTFT P50");
        expect(frame).toContain("Total P99");
        expect(frame).toContain("Input");
        expect(frame).toContain("Cache Hit");

        const lines = frame.split("\n");
        const trafficHdrLine = lines.find((l) => l.includes("01 / TRAFFIC"));
        expect(trafficHdrLine).toContain("24H");
        expect(trafficHdrLine).toContain("~1h bins");
        expect(trafficHdrLine).not.toContain("REQUESTS");
        expect(trafficHdrLine).not.toContain("TOKENS");

        const ctrlIdx = lines.findIndex((l) => l.includes("[t] Host CPU"));
        expect(ctrlIdx).toBeGreaterThan(2);
        const ctrlLine = lines[ctrlIdx] ?? "";
        expect(ctrlLine).toContain("CPU");
        expect(ctrlLine).toContain("Requests");
        expect(ctrlLine).toContain("Tokens");
        expect(ctrlLine).toContain("Latency");
        expect(ctrlLine).toContain("Peak");
        expect((lines[ctrlIdx - 1] ?? "").trim()).toBe("");
        const chartTopLine = lines[ctrlIdx + 1] ?? "";
        expect(chartTopLine).toContain("20%");
        expect(chartTopLine).toContain("10");
        const findBarStartAfter = (marker: string) => {
          const line = lines.find((l) => l.includes(marker));
          expect(line).toBeDefined();
          const start = line?.indexOf(marker) ?? 0;
          const tail = line?.slice(start) ?? "";
          const rel = tail.search(/[▪▫]/);
          expect(rel).toBeGreaterThan(-1);
          return start + rel;
        };

        const protoCols = ["Native", "Translated", "Stream"].map(findBarStartAfter);
        expect(new Set(protoCols).size).toBe(1);

        const clientCols = ["cli-pri", "ide-sub"].map(findBarStartAfter);
        expect(new Set(clientCols).size).toBe(1);

        const modelCols = ["claude-opus-4-6", "claude-sonnet-4", "gpt-4.1", "gpt-5-mini"].map(
          findBarStartAfter,
        );
        expect(new Set(modelCols).size).toBe(1);

        expect(frame).not.toContain("Tab─Range");
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    } finally {
      cpuSpy.mockRestore();
    }
  });
});
