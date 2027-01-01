/** @jsxImportSource @opentui/react */
import os from "node:os";
import { testRender } from "@opentui/react/test-utils";
import { act, type ReactNode } from "react";
import { describe, expect, it, vi } from "bun:test";
import type { BreakdownEntry, TuiDataSource } from "../src/model/types.ts";
import { App } from "../src/view/App.tsx";
import { AnalyticsView } from "../src/view/views/AnalyticsView.tsx";
import { ConnectView } from "../src/view/views/ConnectView.tsx";
import { CopilotView } from "../src/view/views/CopilotView.tsx";
import { EdgeView } from "../src/view/views/EdgeView.tsx";
import { LogsView } from "../src/view/views/LogsView.tsx";
import { OverviewView } from "../src/view/views/OverviewView.tsx";
import { ModalLayer } from "../src/view/views/Modals.tsx";
import { getVisibleSettingRows, SettingsView } from "../src/view/views/SettingsView.tsx";
import { createInitialState, isCopilotLiveEnabled } from "../src/viewmodel/store.ts";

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
    getEdgeStatus: async () => ({
      runtime_mode: "hybrid",
      edge_version: "4.1.0",
      enabled: true,
      ready: true,
      config: {
        strategy: "auto",
        origin_order: ["local", "jp4"],
        session_ttl_sec: 1800,
        connect_timeout_ms: 8000,
        request_deadline_ms: 55000,
        stream_idle_timeout_ms: 120000,
        cooldown_sec: 30,
        rate_limit_cooldown_sec: 60,
        compression: "auto",
      },
      origins: [],
      active_sessions: 0,
      compression_stats: {
        requests: 0,
        plain_bytes: 0,
        wire_bytes: 0,
        saved_pct: 0,
        cas_requests: 0,
        cas_reused_refs: 0,
        cas_total_refs: 0,
        cas_hit_rate: 0,
      },
    }),
    updateEdgeConfig: async () => {
      throw new Error("unused");
    },
    addEdgeOrigin: async () => {
      throw new Error("unused");
    },
    updateEdgeOrigin: async () => {
      throw new Error("unused");
    },
    deleteEdgeOrigin: async () => {},
    probeEdgeOrigin: async () => {
      throw new Error("unused");
    },
    resetEdgeOrigin: async () => {
      throw new Error("unused");
    },
    reconnectEdgeLocal: async () => {
      throw new Error("unused");
    },
    getEdgeModels: async () => ({ models: [] }),
    refreshEdgeModels: async () => ({ models: [] }),
    getEdgeGroups: async () => ({ groups: [] }),
    createEdgeGroup: async () => {
      throw new Error("unused");
    },
    updateEdgeGroup: async () => {
      throw new Error("unused");
    },
    deleteEdgeGroup: async () => {},
    getEdgeSessions: async () => ({ sessions: [] }),
    clearEdgeSessions: async () => ({ cleared: 0 }),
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
        expect(frame).toContain("7 Edge");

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

  it("renders secondary tabs at 136x33 without overlaps, crushed headers, or clipped endpoints", async () => {
    const state = createInitialState();
    state.copilotUser = {
      login: "nocoli_microsoft",
      copilot_plan: "business",
      quota_reset_date: "2026-12-31",
      chat_enabled: true,
      is_mcp_enabled: true,
      copilotignore_enabled: true,
      quota_snapshots: {
        chat: {
          entitlement: 0,
          remaining: 0,
          unlimited: true,
          percent_remaining: 100,
          overage_count: 0,
        },
        completions: {
          entitlement: 0,
          remaining: 0,
          unlimited: true,
          percent_remaining: 100,
          overage_count: 0,
        },
        premium_interactions: {
          entitlement: 300,
          remaining: 240,
          unlimited: false,
          percent_remaining: 80,
          overage_count: 0,
        },
      },
    };
    state.sentinel = {
      active: true,
      hasInflight: false,
      cooldownRemainingMs: 0,
      lastSuccessAt: Date.now() - 30_000,
      counters: {
        refreshSucceededTokenUpdated: 4,
        llm401TokenExpired: 1,
        llm401Other: 0,
        cacheModels401: 0,
        refreshFailed: 0,
        refreshUpstreamCalls: 4,
      },
    };
    state.copilotModels = Array.from({ length: 16 }, (_, i) => ({
      id: `claude-model-${i + 1}`,
      name: `Claude Model ${i + 1}`,
      vendor: i % 2 === 0 ? "Anthropic" : "OpenAI",
      model_picker_enabled: true,
      capabilities: {
        type: "chat",
        limits: { max_context_window_tokens: 200_000, max_output_tokens: 16_384 },
      },
    }));
    state.keys = Array.from({ length: 6 }, (_, i) => ({
      id: `k_${i}`,
      name: `client-key-${i}`,
      key_prefix: `rk-abc${i}`,
      created_at: Date.now() - 86_400_000,
      last_used_at: Date.now() - 60_000,
      revoked_at: null,
    }));
    state.allModelsBreakdown = [makeBreakdown("claude-model-1", 500)];
    state.selectedModelKey = "claude-model-1";
    state.allKeysBreakdown = [makeBreakdown("k_0", 400, "client-key-0")];
    state.selectedKeyId = "k_0";
    state.keyIpBreakdown = [{ key: "127.0.0.1", count: 320 } as BreakdownEntry];
    state.latPercentiles = {
      p50: 1400,
      p75: 2000,
      p90: 2800,
      p95: 3400,
      p99: 4500,
      min: 200,
      max: 5200,
      count: 10,
    };
    state.analyticsRequests = Array.from({ length: 8 }, (_, i) => ({
      id: `req_${i}`,
      timestamp: Date.now() - i * 5000,
      status: "success",
      status_code: 200,
      model: "claude-opus-4-6",
      account_name: "cli-primary",
      protocol_mode: "native",
      strategy: "direct",
      path: "/v1/messages",
      client_name: "claude-code",
      input_tokens: 1200,
      output_tokens: 300,
      latency_ms: 800 + i * 200,
      ttft_ms: 200,
      tool_call_count: 0,
      server_tools_used: 0,
    })) as typeof state.analyticsRequests;
    state.analyticsRequestsTotal = 8;
    const baseTs = Date.now();
    state.logs = [
      {
        ts: baseTs - 1000,
        level: "info",
        type: "request_end",
        msg: "200 anthropic",
        requestId: "req_ok",
        data: {
          statusCode: 200,
          status: "success",
          model: "claude-opus-4-6",
          latencyMs: 1200,
          ttftMs: 310,
          inputTokens: 1200,
          outputTokens: 340,
          path: "/v1/messages",
          accountName: "cli-primary",
        },
      },
      {
        ts: baseTs - 2500,
        level: "error",
        type: "request_end",
        msg: "429 responses",
        requestId: "req_err",
        data: {
          statusCode: 429,
          status: "error",
          model: "gpt-5.4",
          latencyMs: 420,
          error: "rate limit exceeded",
          path: "/v1/responses",
          accountName: "ide-sub",
        },
      },
      {
        ts: baseTs - 3200,
        level: "info",
        type: "request_start",
        msg: "POST /v1/messages",
        requestId: "req_run",
        data: {
          model: "claude-sonnet-4",
          stream: true,
          path: "/v1/messages",
          accountName: "cli-primary",
        },
      },
      {
        ts: baseTs - 5000,
        level: "info",
        type: "system",
        msg: "Copilot JWT acquired",
        requestId: null,
      },
    ];
    state.inFlight = {
      req_run: {
        requestId: "req_run",
        startedAt: baseTs - 2400,
        model: "claude-sonnet-4",
        keyName: "cli-primary",
        path: "/v1/messages",
      },
    };
    state.settings = {
      history_retention_days: 30,
      vscode_version: { effective: "1.150.0", source: "aur", override: null },
      copilot_chat_version: { effective: "0.45.1", source: "fallback", override: null },
      optimizations: {
        sanitize_orphaned_tool_results: { enabled: true, key: "sanitize_orphaned_tool_results" },
        reorder_tool_results: { enabled: false, key: "reorder_tool_results" },
        tool_call_debug: { enabled: false, key: "tool_call_debug" },
      },
      debug: {
        tool_call_debug: { enabled: false, key: "tool_call_debug" },
      },
      ip_whitelist: { enabled: false, trusted_proxies: [], ranges: [] },
      cors: { enabled: false, allowed_origins: [] },
      server_tools: { web_search: { enabled: true, has_api_key: true } },
    };

    const renderBox = async (el: ReactNode, w = 136, h = 33) => {
      const tr = await testRender(
        <box width={w} height={h} flexDirection="column">
          {el}
        </box>,
        { width: w, height: h },
      );
      try {
        await act(async () => {
          await tr.renderOnce();
        });
        return tr.captureCharFrame();
      } finally {
        await act(async () => {
          tr.renderer.destroy();
        });
      }
    };

    const copilotFrame = await renderBox(
      <CopilotView
        state={state}
        width={140}
        onRefreshAccount={() => {}}
        onRefreshCatalog={() => {}}
        onSelectVendor={() => {}}
        onSelectModel={() => {}}
        onCopyModel={() => {}}
      />,
    );
    expect(copilotFrame).not.toContain("[Chat:");
    expect(copilotFrame).toContain("Premium");
    expect(copilotFrame).toContain("Chat");
    expect(copilotFrame).toContain("Completions");
    expect(copilotFrame).toContain("Features");
    expect(copilotFrame).toContain("● Chat ON");
    expect(copilotFrame).toContain("Tokens Updated");
    expect(copilotFrame).toContain("MODEL ID");

    const connectKeysFrame = await renderBox(
      <ConnectView
        state={{ ...state, connectSubTab: "keys" }}
        width={140}
        onSelectSubTab={() => {}}
        onSelectKey={() => {}}
        onOpenCreateKey={() => {}}
        onOpenGlobalIP={() => {}}
        onOpenKeyIP={() => {}}
        onJumpKeyActivity={() => {}}
        onRevokeKey={() => {}}
        onDeleteKey={() => {}}
        onSelectSnippetLang={() => {}}
        onSelectGuide={() => {}}
        onCopy={() => {}}
      />,
    );
    const keyHeaderLine = connectKeysFrame.split("\n").find((l) => l.includes("PREFIX"));
    expect(keyHeaderLine).toContain("NAME");
    expect(keyHeaderLine).toContain("STATUS");
    expect(keyHeaderLine).toContain("IP POLICY");

    const connectSnippetsFrame = await renderBox(
      <ConnectView
        state={{ ...state, connectSubTab: "snippets" }}
        width={140}
        onSelectSubTab={() => {}}
        onSelectKey={() => {}}
        onOpenCreateKey={() => {}}
        onOpenGlobalIP={() => {}}
        onOpenKeyIP={() => {}}
        onJumpKeyActivity={() => {}}
        onRevokeKey={() => {}}
        onDeleteKey={() => {}}
        onSelectSnippetLang={() => {}}
        onSelectGuide={() => {}}
        onCopy={() => {}}
      />,
    );
    const snipLines = connectSnippetsFrame.split("\n");
    expect(snipLines.some((l) => l.includes("Chat") && l.includes("/v1/chat/completions"))).toBe(
      true,
    );
    expect(snipLines.some((l) => l.includes("Embeddings") && l.includes("/v1/embeddings"))).toBe(
      true,
    );

    const analyticsModelsFrame = await renderBox(
      <AnalyticsView
        state={{ ...state, analyticsSubTab: "models" }}
        width={140}
        height={42}
        onSelectSubTab={() => {}}
        onSelectModel={() => {}}
        onSelectKey={() => {}}
        onInspectRequest={() => {}}
        onSelectRequest={() => {}}
        onLookupIP={() => {}}
        onEditKeyIP={() => {}}
        onChangePage={() => {}}
        onFilterRequestsByModel={() => {}}
      />,
    );
    expect(analyticsModelsFrame).toContain("01 / CLAUDE-MODEL-1");
    expect(analyticsModelsFrame).toContain("Avg TTFT / Latency");

    const analyticsKeysFrame = await renderBox(
      <AnalyticsView
        state={{ ...state, analyticsSubTab: "keys" }}
        width={140}
        height={42}
        onSelectSubTab={() => {}}
        onSelectModel={() => {}}
        onSelectKey={() => {}}
        onInspectRequest={() => {}}
        onSelectRequest={() => {}}
        onLookupIP={() => {}}
        onEditKeyIP={() => {}}
        onChangePage={() => {}}
        onFilterRequestsByModel={() => {}}
      />,
    );
    expect(analyticsKeysFrame).toContain("02 / KEY THROUGHPUT");

    const analyticsReqFrame = await renderBox(
      <AnalyticsView
        state={{ ...state, analyticsSubTab: "requests" }}
        width={140}
        height={42}
        onSelectSubTab={() => {}}
        onSelectModel={() => {}}
        onSelectKey={() => {}}
        onInspectRequest={() => {}}
        onSelectRequest={() => {}}
        onLookupIP={() => {}}
        onEditKeyIP={() => {}}
        onChangePage={() => {}}
        onFilterRequestsByModel={() => {}}
      />,
    );
    const reqHdr = analyticsReqFrame.split("\n").find((l) => l.includes("Δ P50"));
    expect(reqHdr).toContain("TIME");
    expect(reqHdr).toContain("MODEL");
    expect(reqHdr).toContain("Faster");

    const logsFrame = await renderBox(
      <LogsView
        state={state}
        width={140}
        height={42}
        onSelectLevel={() => {}}
        onClearRequestFilter={() => {}}
        onTogglePause={() => {}}
        onClearLogs={() => {}}
        onInspectGroup={() => {}}
      />,
    );
    const logLines = logsFrame.split("\n");
    expect(logsFrame).not.toContain("→");
    const logHdr = logLines.find((l) => l.includes("LATENCY"));
    expect(logHdr).toContain("TIME");
    expect(logHdr).toContain("STATUS");
    expect(logHdr).toContain("MODEL");
    expect(logHdr).toContain("TTFT");
    expect(logHdr).toContain("IN TOK");
    expect(logHdr).toContain("OUT TOK");
    expect(logHdr).toContain("KEY");
    expect(logHdr).toContain("ENDPOINT");

    const okLine = logLines.find((l) => l.includes("claude-opus-4-6"));
    expect(okLine).toContain("● 200");
    expect(okLine).toContain("1.2s");
    expect(okLine).toContain("310ms");
    expect(okLine).toContain("1.2k");
    expect(okLine).toContain("340");
    expect(okLine).toContain("cli-primary");
    expect(okLine).toContain("/v1/messages");

    const errIdx = logLines.findIndex((l) => l.includes("gpt-5.4"));
    expect(errIdx).toBeGreaterThan(-1);
    const errLine = logLines[errIdx];
    expect(errLine).toContain("✗ 429");
    expect(errLine).toContain("420ms");
    expect(errLine).toContain("ide-sub");
    expect(errLine).toContain("/v1/responses");
    expect(logLines[errIdx + 1]).toContain("↳ rate limit exceeded");

    const runLine = logLines.find((l) => l.includes("claude-sonnet-4"));
    expect(runLine).toContain("◌ RUN");

    const sysLine = logLines.find((l) => l.includes("Copilot JWT acquired"));
    expect(sysLine).toContain("· INF");
    expect(sysLine).toContain("system");
    expect(logsFrame).toContain("01 / STREAM RATE");
    expect(logsFrame).toContain("02 / LEVEL MIX");
    expect(logsFrame).toContain("03 / IN-FLIGHT");
    const infoIdx = logLines.findIndex((l) => l.includes("INFO") && /[▪▫]/.test(l));
    expect(infoIdx).toBeGreaterThan(-1);
    expect(logLines[infoIdx + 1]).toContain("DEBUG");
    expect(logLines[infoIdx + 2]).toContain("WARN");
    expect(logLines[infoIdx + 3]).toContain("ERROR");

    const settingsFrame = await renderBox(
      <SettingsView state={state} onActivateRow={() => {}} onResetVersion={() => {}} />,
    );
    expect(settingsFrame).toContain("00 / GENERAL & VERSIONS");
    expect(settingsFrame).toContain("History Retention");

    const edgeFrame = await renderBox(
      <EdgeView
        state={{
          ...state,
          edgeStatus: {
            runtime_mode: "hybrid",
            edge_version: "4.1.0",
            enabled: true,
            ready: true,
            config: {
              strategy: "auto",
              origin_order: ["local", "jp4"],
              session_ttl_sec: 1800,
              connect_timeout_ms: 8000,
              request_deadline_ms: 55000,
              stream_idle_timeout_ms: 120000,
              cooldown_sec: 30,
              rate_limit_cooldown_sec: 60,
              compression: "auto",
            },
            origins: [
              {
                id: "jp4",
                name: "JP4",
                url: "https://jp4.via.mt",
                transport: "http",
                enabled: true,
                key_prefix: "rk-1234...5678",
                revision: 1,
                state: "ready",
                last_error: null,
                cooldown_until: null,
                inflight: 0,
                ewma_ttft_ms: 120,
                last_probed_at: Date.now(),
                model_count: 10,
                server_version: "4.1.0",
                capabilities: {
                  server_version: "4.1.0",
                  decompress: ["zstd"],
                  codecs: ["cas-v1"],
                  pre_dispatch_marker: true,
                },
                negotiated_codec: "cas-v1+zstd",
                legacy_no_compression: false,
              },
            ],
            active_sessions: 1,
            compression_stats: {
              requests: 5,
              plain_bytes: 100000,
              wire_bytes: 15000,
              saved_pct: 85,
              cas_requests: 5,
              cas_reused_refs: 4,
              cas_total_refs: 5,
              cas_hit_rate: 80,
            },
          },
        }}
        width={136}
        onSelectSubTab={() => {}}
        onSelectOrigin={() => {}}
        onSelectGroup={() => {}}
        onCycleStrategy={() => {}}
        onMoveOrigin={() => {}}
        onToggleOrigin={() => {}}
        onProbeOrigin={() => {}}
        onResetOrigin={() => {}}
        onReconnectLocal={() => {}}
        onOpenAddOrigin={() => {}}
        onOpenEditOrigin={() => {}}
        onDeleteOrigin={() => {}}
        onOpenConfig={() => {}}
        onRefreshModels={() => {}}
        onOpenAddGroup={() => {}}
        onOpenEditGroup={() => {}}
        onToggleGroup={() => {}}
        onDeleteGroup={() => {}}
        onClearSessions={() => {}}
      />,
    );
    expect(edgeFrame).toContain("00 / RAVEN EDGE");
    expect(edgeFrame).toContain("cas-v1+zstd");

    // Narrow viewports progressively drop lower-priority columns while keeping core data crisp
    const narrowLogsFrame = await renderBox(
      <LogsView
        state={state}
        width={88}
        height={30}
        onSelectLevel={() => {}}
        onClearRequestFilter={() => {}}
        onTogglePause={() => {}}
        onClearLogs={() => {}}
        onInspectGroup={() => {}}
      />,
      84,
      24,
    );
    const narrowLogHdr = narrowLogsFrame.split("\n").find((l) => l.includes("LATENCY"));
    expect(narrowLogHdr).toContain("STATUS");
    expect(narrowLogHdr).toContain("MODEL");
    expect(narrowLogHdr).toContain("IN TOK");
    expect(narrowLogHdr).toContain("ENDPOINT");
    expect(narrowLogHdr).not.toContain("TTFT");
    expect(narrowLogHdr).not.toContain("KEY");
    expect(narrowLogsFrame).not.toContain("01 / STREAM RATE");

    const narrowCopilotFrame = await renderBox(
      <CopilotView
        state={state}
        width={88}
        onRefreshAccount={() => {}}
        onRefreshCatalog={() => {}}
        onSelectVendor={() => {}}
        onSelectModel={() => {}}
        onCopyModel={() => {}}
      />,
      84,
      24,
    );
    const narrowCatHdr = narrowCopilotFrame.split("\n").find((l) => l.includes("MODEL ID"));
    expect(narrowCatHdr).toContain("VENDOR");
    expect(narrowCatHdr).toContain("CONTEXT");
    expect(narrowCatHdr).toContain("STATE");
    expect(narrowCatHdr).not.toContain("PICK");
    expect(narrowCatHdr).not.toContain("TYPE");

    const narrowConnectFrame = await renderBox(
      <ConnectView
        state={{ ...state, connectSubTab: "keys" }}
        width={88}
        onSelectSubTab={() => {}}
        onSelectKey={() => {}}
        onOpenCreateKey={() => {}}
        onOpenGlobalIP={() => {}}
        onOpenKeyIP={() => {}}
        onJumpKeyActivity={() => {}}
        onRevokeKey={() => {}}
        onDeleteKey={() => {}}
        onSelectSnippetLang={() => {}}
        onSelectGuide={() => {}}
        onCopy={() => {}}
      />,
      84,
      24,
    );
    const narrowKeyHdr = narrowConnectFrame.split("\n").find((l) => l.includes("STATUS"));
    expect(narrowKeyHdr).toContain("NAME");
    expect(narrowKeyHdr).toContain("PREFIX");
    expect(narrowKeyHdr).not.toContain("CREATED");
    expect(narrowKeyHdr).not.toContain("LAST USED");

    const compactAnalyticsModelsFrame = await renderBox(
      <AnalyticsView
        state={{ ...state, analyticsSubTab: "models" }}
        width={106}
        height={30}
        onSelectSubTab={() => {}}
        onSelectModel={() => {}}
        onSelectKey={() => {}}
        onInspectRequest={() => {}}
        onSelectRequest={() => {}}
        onLookupIP={() => {}}
        onEditKeyIP={() => {}}
        onChangePage={() => {}}
        onFilterRequestsByModel={() => {}}
      />,
      102,
      24,
    );
    const compactModelHdr = compactAnalyticsModelsFrame.split("\n").find((l) => l.includes("REQS"));
    expect(compactModelHdr).toContain("MODEL");
    expect(compactModelHdr).toContain("ERR");
    expect(compactModelHdr).not.toContain("SHARE");
    expect(compactAnalyticsModelsFrame).toContain("01 / CLAUDE-MODEL-1");

    // Wide viewports stretch tables edge-to-edge to use available terminal space
    const wideOverviewFrame = await renderBox(
      <OverviewView
        state={state}
        width={170}
        height={36}
        onToggleLeftChart={() => {}}
        onSelectTrafficMetric={() => {}}
        onSelectRequest={() => {}}
        onInspectRequest={() => {}}
        onJumpModel={() => {}}
        onJumpKey={() => {}}
        onCycleSort={() => {}}
        onToggleErrors={() => {}}
        onTogglePause={() => {}}
      />,
      166,
      30,
    );
    const wideOvHdr = wideOverviewFrame.split("\n").find((l) => l.includes("Δ P50"));
    expect(wideOvHdr).toBeDefined();
    expect(wideOvHdr!.trimEnd().length).toBeGreaterThanOrEqual(160);

    const wideCopilotFrame = await renderBox(
      <CopilotView
        state={state}
        width={170}
        onRefreshAccount={() => {}}
        onRefreshCatalog={() => {}}
        onSelectVendor={() => {}}
        onSelectModel={() => {}}
        onCopyModel={() => {}}
      />,
      166,
      26,
    );
    const wideCatHdr = wideCopilotFrame.split("\n").find((l) => l.includes("MODEL ID"));
    expect(wideCatHdr).toContain("PICK");
    expect(wideCatHdr!.trimEnd().length).toBeGreaterThanOrEqual(155);

    const fixedNow = 1_800_000_000_000;
    const newModelsState = {
      ...state,
      copilotModels: [
        {
          id: "baseline-model",
          name: "Baseline Model",
          vendor: "OpenAI",
          capabilities: { type: "chat", limits: { max_context_window_tokens: 128000 } },
        },
        {
          id: "expired-model",
          name: "Expired Model",
          vendor: "OpenAI",
          first_seen_at: fixedNow - 8 * 24 * 60 * 60 * 1000,
          capabilities: { type: "chat", limits: { max_context_window_tokens: 128000 } },
        },
        {
          id: "brand-new-model",
          name: "Brand New Model",
          vendor: "Anthropic",
          first_seen_at: fixedNow - 24 * 60 * 60 * 1000,
          capabilities: { type: "chat", limits: { max_context_window_tokens: 200000 } },
        },
      ],
    };
    const wideNewCopilotFrame = await renderBox(
      <CopilotView
        state={newModelsState}
        width={170}
        now={fixedNow}
        onRefreshAccount={() => {}}
        onRefreshCatalog={() => {}}
        onSelectVendor={() => {}}
        onSelectModel={() => {}}
        onCopyModel={() => {}}
      />,
      166,
      26,
    );
    expect(wideNewCopilotFrame).toContain("3 (+1 NEW)");
    const wideLines = wideNewCopilotFrame.split("\n");
    const newRow = wideLines.find((l) => l.includes("brand-new-model"));
    const baselineRow = wideLines.find((l) => l.includes("baseline-model"));
    const expiredRow = wideLines.find((l) => l.includes("expired-model"));
    expect(newRow).toContain(" NEW ");
    expect(baselineRow).not.toContain("NEW");
    expect(expiredRow).not.toContain("NEW");
    expect(wideLines.indexOf(newRow!)).toBeLessThan(wideLines.indexOf(baselineRow!));

    const narrowNewCopilotFrame = await renderBox(
      <CopilotView
        state={newModelsState}
        width={88}
        now={fixedNow}
        onRefreshAccount={() => {}}
        onRefreshCatalog={() => {}}
        onSelectVendor={() => {}}
        onSelectModel={() => {}}
        onCopyModel={() => {}}
      />,
      84,
      24,
    );
    expect(narrowNewCopilotFrame).toContain("3 (+1 NEW)");
    expect(narrowNewCopilotFrame.split("\n").find((l) => l.includes("brand-new-model"))).toContain(
      " NEW ",
    );
  });

  it("renders six-field Edge config modal inside 80x24 and gates Copilot/Settings while live is unresolved", async () => {
    const baseState = createInitialState();
    const modalState = {
      ...baseState,
      modal: {
        type: "edge-config-form" as const,
        strategy: "auto" as const,
        compression: "auto" as const,
        sessionTtlSec: "1800",
        cooldownSec: "30",
        rateLimitCooldownSec: "60",
        connectTimeoutMs: "8000",
        requestDeadlineMs: "55000",
        streamIdleTimeoutMs: "120000",
        focusField: "streamIdleTimeoutMs" as const,
      },
    };
    const modalSetup = await testRender(
      <ModalLayer
        state={modalState}
        onClose={() => {}}
        onLookupIP={() => {}}
        onJumpRequestLogs={() => {}}
        onUpdateModal={() => {}}
        onSubmitCreateKey={() => {}}
        onSaveIpPolicy={() => {}}
        onConfirmDeleteKey={() => {}}
        onSubmitEditValue={() => {}}
        onSubmitEdgeOrigin={() => {}}
        onSubmitEdgeGroup={() => {}}
        onSubmitEdgeConfig={() => {}}
        onConfirmDeleteEdgeOrigin={() => {}}
        onConfirmDeleteEdgeGroup={() => {}}
        onCopy={() => {}}
      />,
      { width: 80, height: 24 },
    );
    await act(async () => {
      await modalSetup.renderOnce();
    });
    const frame = modalSetup.captureCharFrame();
    modalSetup.renderer.destroy();
    expect(frame).toContain("1800");
    expect(frame).toContain("30");
    expect(frame).toContain("60");
    expect(frame).toContain("8000");
    expect(frame).toContain("55000");
    expect(frame).toContain("120000");
    expect(frame).toContain("Save [Enter]");

    // Unresolved live keeps Copilot & SOCKS5 settings locked (fail-closed)
    expect(isCopilotLiveEnabled(null)).toBe(false);
    expect(getVisibleSettingRows(null).some((r) => r.id === "socks5_enabled")).toBe(false);
    expect(getVisibleSettingRows(null).some((r) => r.id === "retention")).toBe(true);

    // Deferred getLive() during attach: switching to Copilot and pressing 'f' must NOT invoke refreshCopilotModels
    let refreshCalled = 0;
    const deferredSource: TuiDataSource = {
      ...createMockSource(),
      getLive: () => new Promise(() => {}),
      refreshCopilotModels: async () => {
        refreshCalled++;
        return { data: [] };
      },
    };
    const appSetup = await testRender(<App source={deferredSource} onQuit={() => {}} />, {
      width: 100,
      height: 30,
    });
    await act(async () => {
      await appSetup.renderOnce();
      appSetup.mockInput.pressKey("3");
      await appSetup.renderOnce();
      appSetup.mockInput.pressKey("f");
      await appSetup.renderOnce();
    });
    appSetup.renderer.destroy();
    expect(refreshCalled).toBe(0);
  });
});
