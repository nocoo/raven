import { describe, expect, it } from "bun:test";
import type { LogEvent, RequestRow } from "../src/model/types.ts";
import {
  createInitialState,
  filterCopilotModels,
  filterRequests,
  groupLogEvents,
  isCopilotLiveEnabled,
  isNewModel,
  isPrivateOrLoopbackIP,
  NEW_MODEL_WINDOW_MS,
  parseNonEmptyLines,
  reduceState,
  shouldAcceptTuiLogEvent,
  summarizeLogGroup,
  validateOriginUrl,
  validateSemver,
} from "../src/viewmodel/store.ts";

function makeReq(id: string, model: string, status: "success" | "error" = "success"): RequestRow {
  return {
    id,
    timestamp: 1_700_000_000_000,
    path: "/v1/messages",
    client_format: "anthropic",
    model,
    resolved_model: model,
    stream: 1,
    input_tokens: 1000,
    output_tokens: 200,
    cache_read_tokens: 500,
    cache_write_tokens: 0,
    latency_ms: 1200,
    ttft_ms: 200,
    status,
    status_code: status === "error" ? 502 : 200,
    upstream_status: status === "error" ? 502 : 200,
    error_message: status === "error" ? "Upstream closed" : null,
    account_name: "claude-mbp",
    api_key_id: "key_1",
    session_id: "sess_1",
    client_name: "claude-code",
    client_version: "2.1",
    processing_ms: 20,
    strategy: "copilot-native",
    upstream: "copilot",
    upstream_format: "anthropic",
    translated_model: model,
    copilot_model: model,
    routing_path: "native",
    stop_reason: "end_turn",
    tool_call_count: 0,
    server_tools_used: 0,
    client_ip: "127.0.0.1",
    key_id: "key_1",
    protocol_mode: "native",
  };
}

describe("store reducer and pure helpers", () => {
  it("handles navigation, ranges, toggles, selection, and modals", () => {
    let state = createInitialState();
    expect(state.activeTab).toBe("overview");

    state = reduceState(state, { type: "SET_TAB", tab: "connect" });
    expect(state.activeTab).toBe("connect");

    state = reduceState(state, { type: "CYCLE_RANGE" });
    expect(state.timeRange).toBe("7d");
    state = reduceState(state, { type: "SET_RANGE", range: "1h" });
    expect(state.timeRange).toBe("1h");

    state = reduceState(state, { type: "SET_TRAFFIC_METRIC", metric: "tokens" });
    state = reduceState(state, { type: "TOGGLE_LEFT_CHART" });
    state = reduceState(state, { type: "TOGGLE_PAUSE" });
    state = reduceState(state, { type: "TOGGLE_MOUSE" });
    state = reduceState(state, { type: "SET_FILTER_PROMPT", open: true });
    expect(state.overviewLeftChart).toBe("latency");
    expect(state.paused).toBe(true);
    expect(state.mouseEnabled).toBe(false);
    expect(state.filterPromptOpen).toBe(true);

    const req1 = makeReq("req_1", "claude-sonnet-4", "success");
    const req2 = makeReq("req_2", "gpt-5.4", "error");
    state = reduceState(state, {
      type: "SET_OVERVIEW_DATA",
      summary: {
        total_requests: 2,
        total_tokens: 2400,
        total_input_tokens: 2000,
        total_output_tokens: 400,
        total_cache_read_tokens: 1000,
        total_cache_write_tokens: 0,
        total_observed_input_tokens: 2000,
        error_count: 1,
        error_rate: 0.5,
        avg_latency_ms: 1200,
        avg_ttft_ms: 200,
        avg_processing_ms: 20,
        stream_count: 2,
        sync_count: 0,
        native_count: 2,
        translated_count: 0,
        unknown_count: 0,
      },
      timeseries: [],
      latPercentiles: {
        p50: 1200,
        p75: 1200,
        p90: 1200,
        p95: 1200,
        p99: 1200,
        min: 1200,
        max: 1200,
        count: 2,
      },
      ttftPercentiles: {
        p50: 200,
        p75: 200,
        p90: 200,
        p95: 200,
        p99: 200,
        min: 200,
        max: 200,
        count: 2,
      },
      topModels: [],
      topKeys: [],
      requests: [req1, req2],
    });
    expect(state.selectedOverviewReqId).toBe("req_1");

    state = reduceState(state, { type: "MOVE_OVERVIEW_REQ", delta: 1 });
    expect(state.selectedOverviewReqId).toBe("req_2");
    state = reduceState(state, { type: "CYCLE_OVERVIEW_SORT" });
    expect(state.overviewSort).toBe("latency_ms");
    state = reduceState(state, { type: "TOGGLE_OVERVIEW_ERRORS" });
    expect(state.overviewErrorsOnly).toBe(true);
    state = reduceState(state, { type: "SET_OVERVIEW_FILTER", value: "gpt" });
    expect(filterRequests(state.overviewRequests, state.overviewFilter, true)).toHaveLength(1);

    state = reduceState(state, { type: "OPEN_MODAL", modal: { type: "help" } });
    expect(state.modal?.type).toBe("help");
    state = reduceState(state, { type: "CLOSE_MODAL" });
    expect(state.modal).toBeNull();
  });

  it("tracks in-flight requests, buffered logs when paused, and filters log groups", () => {
    let state = createInitialState();
    const startEv: LogEvent = {
      ts: 1000,
      level: "info",
      type: "request_start",
      requestId: "r1",
      msg: "start",
      data: { model: "claude-sonnet-4", accountName: "claude-mbp", path: "/v1/messages" },
    };
    const endEv: LogEvent = {
      ts: 1500,
      level: "error",
      type: "upstream_error",
      requestId: "r1",
      msg: "failed",
    };

    state = reduceState(state, { type: "PUSH_LOG_EVENT", event: startEv });
    expect(Object.keys(state.inFlight)).toEqual(["r1"]);
    expect(state.logs).toHaveLength(1);

    state = reduceState(state, { type: "TOGGLE_PAUSE" });
    state = reduceState(state, { type: "PUSH_LOG_EVENT", event: endEv });
    expect(Object.keys(state.inFlight)).toEqual([]);
    expect(state.logs).toHaveLength(1); // paused suppresses UI log list append

    state = reduceState(state, { type: "TOGGLE_PAUSE" });
    state = reduceState(state, { type: "PUSH_LOG_EVENT", event: endEv });
    const groups = groupLogEvents(state.logs, "info", "", null);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.maxLevel).toBe("error");
    expect(groupLogEvents(state.logs, "error", "failed", "r1")).toHaveLength(1);

    state = reduceState(state, { type: "CLEAR_LOGS" });
    expect(state.logs).toHaveLength(0);
  });

  it("validates semver, origin URLs, IP lines, private IPs, and Copilot model filters", () => {
    expect(validateSemver("1.117.0")).toBe(true);
    expect(validateSemver("bad")).toBe(false);
    expect(validateOriginUrl("https://raven.dev.hexly.ai/foo")).toBe("https://raven.dev.hexly.ai");
    expect(validateOriginUrl("ftp://bad")).toBeNull();
    expect(validateOriginUrl("not-a-url")).toBeNull();
    expect(parseNonEmptyLines("1.1.1.1\n2.2.2.2, 3.3.3.3\n")).toEqual([
      "1.1.1.1",
      "2.2.2.2",
      "3.3.3.3",
    ]);
    expect(isPrivateOrLoopbackIP("127.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIP("100.64.1.2")).toBe(true);
    expect(isPrivateOrLoopbackIP("172.16.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIP("203.0.113.42")).toBe(false);

    const models = [
      {
        id: "claude-sonnet-4",
        vendor: "Anthropic",
        name: "Claude Sonnet 4",
        capabilities: { family: "claude" },
      },
      { id: "gpt-5.4", vendor: "OpenAI", name: "GPT-5.4", capabilities: { family: "gpt" } },
    ];
    expect(filterCopilotModels(models, "Anthropic", "sonnet")).toHaveLength(1);
    expect(filterCopilotModels(models, "Anthropic", "nomatch")).toHaveLength(0);
    expect(filterCopilotModels([{ id: "bare" }], "Unknown", "bare")).toHaveLength(1);
    expect(filterCopilotModels(models, "all", "")).toHaveLength(2);

    const now = 1_800_000_000_000;
    expect(isNewModel(now - 1000, now)).toBe(true);
    expect(isNewModel(now - NEW_MODEL_WINDOW_MS + 1, now)).toBe(true);
    expect(isNewModel(now - NEW_MODEL_WINDOW_MS, now)).toBe(false);
    expect(isNewModel(now - NEW_MODEL_WINDOW_MS - 1, now)).toBe(false);
    expect(isNewModel(0, now)).toBe(false);
    expect(isNewModel(undefined, now)).toBe(false);
    expect(isNewModel(Number.NaN, now)).toBe(false);
    const ranked = filterCopilotModels(
      [
        { id: "old-a", vendor: "OpenAI", first_seen_at: now - NEW_MODEL_WINDOW_MS - 1 },
        { id: "baseline-b", vendor: "Anthropic" },
        { id: "new-c", vendor: "Anthropic", first_seen_at: now - 3600_000 },
      ],
      "all",
      "",
      now,
    );
    expect(ranked.map((m) => m.id)).toEqual(["new-c", "old-a", "baseline-b"]);
    expect(isPrivateOrLoopbackIP(null)).toBe(true);
    expect(isPrivateOrLoopbackIP("192.168.1.1")).toBe(true);
    expect(isPrivateOrLoopbackIP("10.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIP("::1")).toBe(true);
    expect(isPrivateOrLoopbackIP("172.32.0.1")).toBe(false);
    expect(isPrivateOrLoopbackIP("100.128.0.1")).toBe(false);
  });

  it("handles analytics, copilot, connect, settings, and feedback reducer actions", () => {
    let s = createInitialState();
    s = reduceState(s, {
      type: "SET_HOST",
      host: {
        chip: "M4",
        coresTotal: 1,
        memUsedGb: 8,
        memTotalGb: 16,
        load1: 1,
        load5: 1,
        load15: 1,
        cpuPct: 10,
        cpuHistory: [10],
        cores: [10],
      },
    });
    s = reduceState(s, {
      type: "SET_LIVE",
      live: {
        status: "ok",
        version: "4.0.0",
        component: "proxy",
        timestamp: "",
        uptime: 10,
        database: { connected: true },
      },
    });
    s = reduceState(s, {
      type: "SET_SENTINEL",
      sentinel: {
        active: true,
        hasInflight: false,
        cooldownRemainingMs: 0,
        lastSuccessAt: 1,
        counters: {
          refreshSucceededTokenUpdated: 1,
          llm401TokenExpired: 0,
          llm401Other: 0,
          cacheModels401: 0,
          refreshFailed: 0,
          refreshUpstreamCalls: 1,
        },
      },
    });
    s = reduceState(s, { type: "SELECT_OVERVIEW_REQ", id: "req_x" });
    s = reduceState(s, { type: "MOVE_OVERVIEW_REQ", delta: 1 }); // empty list guard
    s = reduceState(s, { type: "SET_ANALYTICS_SUB", sub: "keys" });
    s = reduceState(s, {
      type: "SET_ANALYTICS_MODELS",
      models: [],
      selectedKey: "m1",
      drillTimeseries: [],
    });
    s = reduceState(s, {
      type: "SET_ANALYTICS_KEYS",
      keys: [],
      selectedKeyId: "k1",
      drillTimeseries: [],
      keyIpBreakdown: [],
    });
    s = reduceState(s, {
      type: "SET_ANALYTICS_REQUESTS",
      rows: [makeReq("a1", "gpt-5.4")],
      total: 1,
    });
    s = reduceState(s, {
      type: "SET_ANALYTICS_FILTER",
      model: "gpt-5.4",
      keyId: "k1",
      status: "error",
      search: "x",
      page: 2,
    });
    s = reduceState(s, { type: "SELECT_ANALYTICS_REQ", id: "a1" });
    s = reduceState(s, {
      type: "SET_IP_LOCATION",
      ip: "1.1.1.1",
      location: { ip: "1.1.1.1", location: { city: "Sydney" }, fetched_at: 1, cached: true },
    });
    s = reduceState(s, {
      type: "SET_COPILOT_DATA",
      user: { login: "u" },
      sentinel: null,
      models: [{ id: "m1" }],
    });
    s = reduceState(s, { type: "SET_COPILOT_FILTER", vendor: "OpenAI", search: "gpt" });
    s = reduceState(s, { type: "SELECT_COPILOT_MODEL", id: "m1" });
    s = reduceState(s, { type: "SET_CONNECT_SUB", sub: "snippets" });
    s = reduceState(s, {
      type: "SET_CONNECT_DATA",
      keys: [
        {
          id: "k1",
          name: "k1",
          key_prefix: "rk-1",
          created_at: 1,
          last_used_at: null,
          revoked_at: null,
        },
      ],
      globalIp: { enabled: false, ranges: [], trusted_proxies: [] },
      connectionInfo: {
        base_url: "http://127.0.0.1:7024",
        endpoints: {
          chat_completions: "",
          messages: "",
          responses: "",
          models: "",
          embeddings: "",
        },
        models: ["claude-opus-4-6"],
      },
    });
    s = reduceState(s, { type: "SELECT_CONNECT_KEY", id: "k1" });
    s = reduceState(s, {
      type: "SET_KEY_IP_POLICY",
      keyId: "k1",
      policy: { enabled: true, ranges: ["127.0.0.1/32"] },
    });
    s = reduceState(s, {
      type: "SET_SNIPPET_OPTS",
      lang: "python",
      guide: "codex",
      model: "gpt-5.4",
    });
    s = reduceState(s, {
      type: "SET_SETTINGS_DATA",
      settings: {
        history_retention_days: 30,
        vscode_version: { effective: "1.1", source: "local", override: null },
        copilot_chat_version: { effective: "0.4", source: "local", override: null },
        optimizations: {
          sanitize_orphaned_tool_results: { enabled: true, key: "a" },
          reorder_tool_results: { enabled: true, key: "b" },
          tool_call_debug: { enabled: false, key: "c" },
        },
        debug: { tool_call_debug: { enabled: false, key: "c" } },
        server_tools: { web_search: { enabled: false, has_api_key: false } },
        ip_whitelist: { enabled: false, trusted_proxies: [], ranges: [] },
        cors: { enabled: false, allowed_origins: [] },
      },
      socks5: {
        enabled: false,
        host: null,
        port: null,
        username: null,
        hasPassword: false,
        copilotPolicy: "default",
        bridgeStatus: "stopped",
        bridgePort: null,
      },
    });
    s = reduceState(s, {
      type: "SET_SOCKS5_TEST",
      testing: false,
      result: { success: true, latencyMs: 5 },
    });
    s = reduceState(s, { type: "MOVE_SETTING_ROW", delta: 3, maxRows: 10 });
    s = reduceState(s, { type: "SET_LOGS_CONNECTED", connected: true });
    s = reduceState(s, { type: "SET_LOG_FILTERS", level: "debug", search: "ok", requestId: "r1" });
    s = reduceState(s, { type: "SELECT_LOG_GROUP", groupKey: "r1" });
    s = reduceState(s, { type: "SET_TOAST", msg: "saved" });
    s = reduceState(s, { type: "SET_ERROR", msg: "oops" });

    expect(s.selectedSettingRow).toBe(3);
    expect(s.toast).toBe("saved");
    expect(s.errorBanner).toBe("oops");
    expect(s.snippetModel).toBe("gpt-5.4");
    expect(s.ipLocations["1.1.1.1"]?.location?.city).toBe("Sydney");

    // Additional edge branches: preserves existing selections, partial filters, log cap & filters
    s = reduceState(s, {
      type: "SET_COPILOT_DATA",
      user: null,
      sentinel: s.sentinel,
      models: [{ id: "m1" }],
    });
    s = reduceState(s, {
      type: "SET_CONNECT_DATA",
      keys: [
        {
          id: "k1",
          name: "k1",
          key_prefix: "rk-1",
          created_at: 1,
          last_used_at: null,
          revoked_at: null,
        },
      ],
      globalIp: { enabled: true, ranges: [], trusted_proxies: [] },
      connectionInfo: {
        base_url: "http://127.0.0.1:7024",
        endpoints: {
          chat_completions: "",
          messages: "",
          responses: "",
          models: "",
          embeddings: "",
        },
        models: [],
      },
    });
    s = reduceState(s, { type: "SET_ANALYTICS_FILTER" });
    s = reduceState(s, { type: "SET_SNIPPET_OPTS" });
    s = reduceState(s, {
      type: "SET_SETTINGS_DATA",
      settings: s.settings!,
      socks5: s.socks5!,
      globalIp: { enabled: true, ranges: ["127.0.0.1/32"], trusted_proxies: [] },
    });
    s = reduceState(s, { type: "SET_LOG_FILTERS" });
    s = reduceState(s, {
      type: "PUSH_LOG_EVENT",
      event: { ts: 2, level: "debug", type: "sse_chunk", requestId: null, msg: "chunk" },
    });
    s = reduceState(s, {
      type: "PUSH_LOG_EVENT",
      event: { ts: 3, level: "info", type: "request_end", requestId: "missing", msg: "end" },
    });
    for (let i = 0; i < 205; i++) {
      s = reduceState(s, {
        type: "PUSH_LOG_EVENT",
        event: { ts: 10 + i, level: "info", type: "system", requestId: `r_${i % 3}`, msg: `m${i}` },
      });
    }
    expect(s.logs.length).toBe(200);
    expect(groupLogEvents(s.logs, "warn", "", null)).toHaveLength(0);
    expect(groupLogEvents(s.logs, "info", "nomatch", null)).toHaveLength(0);
    expect(groupLogEvents(s.logs, "info", "", "r_0").length).toBeGreaterThan(0);
    expect(
      groupLogEvents(
        [{ ts: 1, level: "info", type: "system", requestId: null, msg: "sys", data: { k: "v" } }],
        "info",
        "v",
        null,
      ),
    ).toHaveLength(1);

    // Same requestId: info followed by error upgrades group maxLevel (line 623)
    const upgradeGroups = groupLogEvents(
      [
        { ts: 1, level: "info", type: "request_start", requestId: "up1", msg: "start" },
        { ts: 2, level: "error", type: "upstream_error", requestId: "up1", msg: "fail" },
      ],
      "info",
      "",
      null,
    );
    expect(upgradeGroups[0]?.maxLevel).toBe("error");
  });

  it("caps ipLocations at 100 entries, supports batched overview snapshots, and filters SSE flood logs", () => {
    let s = createInitialState();
    for (let i = 0; i < 105; i++) {
      s = reduceState(s, {
        type: "SET_IP_LOCATION",
        ip: `203.0.113.${i}`,
        location: {
          ip: `203.0.113.${i}`,
          location: null,
          fetched_at: i,
          cached: false,
        },
      });
    }
    expect(Object.keys(s.ipLocations).length).toBe(100);
    expect(s.ipLocations["203.0.113.0"]).toBeUndefined();
    expect(s.ipLocations["203.0.113.104"]).toBeDefined();

    s = reduceState(s, {
      type: "SET_OVERVIEW_SNAPSHOT",
      live: {
        status: "ok",
        version: "4.0.0",
        component: "proxy",
        timestamp: "t",
        uptime: 99,
        database: { connected: true },
      },
      sentinel: {
        active: true,
        hasInflight: false,
        cooldownRemainingMs: 0,
        lastSuccessAt: 1,
        counters: {
          refreshSucceededTokenUpdated: 0,
          llm401TokenExpired: 0,
          llm401Other: 0,
          cacheModels401: 0,
          refreshFailed: 0,
          refreshUpstreamCalls: 0,
        },
      },
      summary: {
        total_requests: 1,
        total_tokens: 10,
        total_input_tokens: 5,
        total_output_tokens: 5,
        total_cache_read_tokens: 0,
        total_cache_write_tokens: 0,
        total_observed_input_tokens: 5,
        error_count: 0,
        error_rate: 0,
        avg_latency_ms: 100,
        avg_ttft_ms: 50,
        avg_processing_ms: 10,
        stream_count: 1,
        sync_count: 0,
        native_count: 1,
        translated_count: 0,
        unknown_count: 0,
      },
      timeseries: [],
      latPercentiles: {
        p50: 100,
        p75: 100,
        p90: 100,
        p95: 100,
        p99: 100,
        min: 100,
        max: 100,
        count: 1,
      },
      ttftPercentiles: { p50: 50, p75: 50, p90: 50, p95: 50, p99: 50, min: 50, max: 50, count: 1 },
      topModels: [],
      topKeys: [],
      requests: [makeReq("snap-1", "claude-sonnet-4")],
    });
    expect(s.live?.uptime).toBe(99);
    expect(s.selectedOverviewReqId).toBe("snap-1");

    expect(
      shouldAcceptTuiLogEvent(
        { ts: 1, level: "debug", type: "sse_chunk", requestId: "r1", msg: "c" },
        "info",
      ),
    ).toBe(false);
    expect(
      shouldAcceptTuiLogEvent(
        { ts: 1, level: "debug", type: "upstream_raw_sse", requestId: "r1", msg: "c" },
        "info",
      ),
    ).toBe(false);
    expect(
      shouldAcceptTuiLogEvent(
        { ts: 1, level: "debug", type: "sse_chunk", requestId: "r1", msg: "c" },
        "debug",
      ),
    ).toBe(true);
    expect(
      shouldAcceptTuiLogEvent(
        { ts: 1, level: "info", type: "request_start", requestId: "r1", msg: "s" },
        "info",
      ),
    ).toBe(true);
  });

  it("summarizes request and system log groups with status, model, latency, and clean details", () => {
    const okGroup = groupLogEvents(
      [
        {
          ts: 1200,
          level: "info",
          type: "request_end",
          requestId: "r_ok",
          msg: "200 anthropic",
          data: {
            statusCode: 200,
            status: "success",
            model: "claude-opus-4-6",
            resolvedModel: "claude-opus-4-6",
            latencyMs: 1200,
            ttftMs: 310,
            inputTokens: 1200,
            outputTokens: 340,
            path: "/v1/messages",
            accountName: "cli-primary",
          },
        },
        {
          ts: 1100,
          level: "info",
          type: "sse_chunk",
          requestId: "r_ok",
          msg: "chunk",
        },
        {
          ts: 1000,
          level: "info",
          type: "request_start",
          requestId: "r_ok",
          msg: "POST /v1/messages",
          data: { model: "claude-opus-4-6", path: "/v1/messages", accountName: "cli-primary" },
        },
      ],
      "debug",
      "",
      null,
    )[0]!;
    const okSum = summarizeLogGroup(okGroup, {});
    expect(okSum.statusText).toBe("● 200");
    expect(okSum.statusTone).toBe("ok");
    expect(okSum.model).toBe("claude-opus-4-6");
    expect(okSum.latencyText).toBe("1.2s");
    expect(okSum.latencyTone).toBe("fg");
    expect(okSum.ttftText).toBe("310ms");
    expect(okSum.inTokText).toBe("1.2k");
    expect(okSum.outTokText).toBe("340");
    expect(okSum.clientText).toBe("cli-primary");
    expect(okSum.endpointText).toBe("/v1/messages (3)");
    expect(okSum.detailText).toBe("/v1/messages (3)");

    const slowMod = summarizeLogGroup(
      {
        key: "r_slow",
        requestId: "r_slow",
        ts: 2000,
        maxLevel: "info",
        events: [
          {
            ts: 2000,
            level: "info",
            type: "request_end",
            requestId: "r_slow",
            msg: "200",
            data: { statusCode: 200, model: "gpt-5.4", latencyMs: 5400 },
          },
        ],
      },
      {},
    );
    expect(slowMod.latencyTone).toBe("warn");

    const midLatency = summarizeLogGroup(
      {
        key: "r_mid",
        requestId: "r_mid",
        ts: 2000,
        maxLevel: "info",
        events: [
          {
            ts: 2000,
            level: "info",
            type: "request_end",
            requestId: "r_mid",
            msg: "200",
            data: { statusCode: 200, model: "gpt-5.4", latencyMs: 2400 },
          },
        ],
      },
      {},
    );
    expect(midLatency.latencyTone).toBe("accent");

    const errJson = summarizeLogGroup(
      {
        key: "r_err",
        requestId: "r_err",
        ts: 3000,
        maxLevel: "error",
        events: [
          {
            ts: 3000,
            level: "error",
            type: "request_end",
            requestId: "r_err",
            msg: "429",
            data: {
              statusCode: 429,
              status: "error",
              model: "gpt-5.4",
              latencyMs: 420,
              error:
                'Upstream error: {"error":{"message":"rate limit exceeded"}}. For more information, see docs.',
              path: "/v1/responses",
              clientName: "ide",
            },
          },
        ],
      },
      {},
    );
    expect(errJson.statusText).toBe("✗ 429");
    expect(errJson.statusTone).toBe("err");
    expect(errJson.detailTone).toBe("err");
    expect(errJson.clientText).toBe("ide");
    expect(errJson.endpointText).toBe("/v1/responses");
    expect(errJson.extraNote).toBe("rate limit exceeded");
    expect(errJson.extraTone).toBe("err");

    const errPlain = summarizeLogGroup(
      {
        key: "r_err2",
        requestId: "r_err2",
        ts: 3000,
        maxLevel: "error",
        events: [
          {
            ts: 3000,
            level: "error",
            type: "upstream_error",
            requestId: "r_err2",
            msg: "upstream boom",
            data: { error: "socket hang up {invalid json" },
          },
        ],
      },
      {},
    );
    expect(errPlain.statusText).toBe("✗ ERR");
    expect(errPlain.endpointText).toBe("upstream boom");
    expect(errPlain.extraNote).toBe("socket hang up {invalid json");
    expect(errPlain.extraTone).toBe("err");

    const cancelled = summarizeLogGroup(
      {
        key: "r_can",
        requestId: "r_can",
        ts: 4000,
        maxLevel: "warn",
        events: [
          {
            ts: 4000,
            level: "warn",
            type: "request_end",
            requestId: "r_can",
            msg: "cancelled",
            data: { status: "cancelled", model: "claude-opus-4-6", latencyMs: 890 },
          },
        ],
      },
      {},
    );
    expect(cancelled.statusText).toBe("─ CAN");
    expect(cancelled.statusTone).toBe("warn");
    expect(cancelled.extraNote).toBeNull();

    const running = summarizeLogGroup(
      {
        key: "r_run",
        requestId: "r_run",
        ts: 10_000,
        maxLevel: "info",
        events: [
          {
            ts: 10_000,
            level: "info",
            type: "request_start",
            requestId: "r_run",
            msg: "POST /v1/messages",
            data: { model: "claude-sonnet-4", stream: true, path: "/v1/messages" },
          },
        ],
      },
      {
        r_run: {
          requestId: "r_run",
          startedAt: 10_000,
          model: "claude-sonnet-4",
          keyName: "cli-primary",
          path: "/v1/messages",
        },
      },
      12_400,
    );
    expect(running.statusText).toBe("◌ RUN");
    expect(running.statusTone).toBe("accent");
    expect(running.latencyText).toBe("2.4s");
    expect(running.latencyTone).toBe("accent");
    expect(running.detailText).toContain("stream");

    const withExtra = summarizeLogGroup(
      {
        key: "r_extra",
        requestId: "r_extra",
        ts: 5000,
        maxLevel: "warn",
        events: [
          {
            ts: 5100,
            level: "info",
            type: "request_end",
            requestId: "r_extra",
            msg: "200",
            data: {
              statusCode: 200,
              model: "claude-opus-4-6",
              latencyMs: 900,
              path: "/v1/messages",
            },
          },
          {
            ts: 5050,
            level: "warn",
            type: "system",
            requestId: "r_extra",
            msg: "reasoning effort downgraded",
          },
        ],
      },
      {},
    );
    expect(withExtra.extraNote).toBe("reasoning effort downgraded");
    expect(withExtra.extraTone).toBe("warn");

    const withUpstreamErr = summarizeLogGroup(
      {
        key: "r_up_err",
        requestId: "r_up_err",
        ts: 5000,
        maxLevel: "error",
        events: [
          {
            ts: 5100,
            level: "info",
            type: "request_end",
            requestId: "r_up_err",
            msg: "200",
            data: {
              statusCode: 200,
              model: "claude-opus-4-6",
              latencyMs: 900,
              path: "/v1/messages",
            },
          },
          {
            ts: 5050,
            level: "error",
            type: "upstream_error",
            requestId: "r_up_err",
            msg: "stream interrupted",
            data: { error: "upstream connection reset" },
          },
        ],
      },
      {},
    );
    expect(withUpstreamErr.extraNote).toBe("upstream connection reset");
    expect(withUpstreamErr.extraTone).toBe("err");

    const bareFallback = summarizeLogGroup(
      {
        key: "r_bare",
        requestId: "r_bare",
        ts: 5000,
        maxLevel: "info",
        events: [{ ts: 5000, level: "info", type: "system", requestId: "r_bare", msg: "note" }],
      },
      {},
    );
    expect(bareFallback.statusText).toBe("· INF");
    expect(bareFallback.latencyText).toBe("—");
    expect(bareFallback.detailText).toBe("note");

    for (const [lvl, code, tone] of [
      ["info", "· INF", "dim"],
      ["debug", "· DBG", "muted"],
      ["warn", "! WRN", "warn"],
      ["error", "✗ ERR", "err"],
    ] as const) {
      const sys = summarizeLogGroup(
        {
          key: `sys_${lvl}`,
          requestId: null,
          ts: 6000,
          maxLevel: lvl,
          events: [{ ts: 6000, level: lvl, type: "system", requestId: null, msg: "daemon ready" }],
        },
        {},
      );
      expect(sys.kind).toBe("system");
      expect(sys.statusText).toBe(code);
      expect(sys.statusTone).toBe(tone);
      expect(sys.model).toBe("system");
      expect(sys.detailText).toBe("daemon ready");
    }
  });

  it("handles Edge reducer actions cleanly", () => {
    let s = createInitialState();
    s = reduceState(s, { type: "SET_EDGE_SUB", sub: "groups" });
    expect(s.edgeSubTab).toBe("groups");
    s = reduceState(s, {
      type: "SET_EDGE_DATA",
      status: {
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
            ewma_ttft_ms: 100,
            last_probed_at: 1,
            model_count: 5,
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
          requests: 1,
          plain_bytes: 2000,
          wire_bytes: 400,
          saved_pct: 80,
          cas_requests: 1,
          cas_reused_refs: 1,
          cas_total_refs: 1,
          cas_hit_rate: 100,
        },
      },
      models: [
        { id: "gpt-5.6-sol", object: "model", owned_by: "github-copilot", origins: ["jp4"] },
      ],
      groups: [
        {
          id: "coding",
          name: "Coding",
          models: ["gpt-5.6-sol"],
          enabled: true,
          created_at: 1,
          updated_at: 1,
        },
      ],
      sessions: [
        {
          key_hash: "abc",
          origin_id: "jp4",
          model: "gpt-5.6-sol",
          protocol: "chat",
          target: "gpt-5.6-sol",
          expires_at: 9999,
        },
      ],
    });
    expect(s.selectedEdgeOriginId).toBe("jp4");
    expect(s.selectedEdgeGroupId).toBe("coding");
    s = reduceState(s, { type: "SELECT_EDGE_ORIGIN", id: null });
    s = reduceState(s, { type: "SELECT_EDGE_GROUP", id: null });
    expect(s.selectedEdgeOriginId).toBeNull();
    expect(s.selectedEdgeGroupId).toBeNull();

    expect(isCopilotLiveEnabled(null)).toBe(false);
    expect(
      isCopilotLiveEnabled({
        status: "ok",
        version: "4.1.0",
        component: "proxy",
        timestamp: "t",
        uptime: 1,
        database: { connected: true },
        runtime_mode: "edge",
      }),
    ).toBe(false);
    expect(
      isCopilotLiveEnabled({
        status: "ok",
        version: "4.1.0",
        component: "proxy",
        timestamp: "t",
        uptime: 1,
        database: { connected: true },
        runtime_mode: "hybrid",
      }),
    ).toBe(true);
    expect(
      isCopilotLiveEnabled({
        status: "ok",
        version: "4.0.0",
        component: "proxy",
        timestamp: "t",
        uptime: 1,
        database: { connected: true },
      }),
    ).toBe(true);
  });
});
