import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { reorderOriginList, useEdgeManagement } from "@/hooks/use-edge-management";
import type { EdgeDashboardInitialData } from "@/lib/types";

const INITIAL: EdgeDashboardInitialData = {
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
        id: "local",
        name: "Local Copilot",
        url: null,
        transport: "in-process",
        enabled: true,
        key_prefix: null,
        revision: 1,
        state: "ready",
        last_error: null,
        cooldown_until: null,
        inflight: 0,
        ewma_ttft_ms: null,
        last_probed_at: 1,
        model_count: 2,
        server_version: "4.1.0",
        capabilities: {
          server_version: "4.1.0",
          decompress: [],
          codecs: [],
          pre_dispatch_marker: true,
        },
        negotiated_codec: "in-process",
        legacy_no_compression: false,
      },
      {
        id: "jp4",
        name: "JP4",
        url: "https://jp4.via.mt",
        transport: "http",
        enabled: true,
        key_prefix: "rk-1111...2222",
        revision: 1,
        state: "ready",
        last_error: null,
        cooldown_until: null,
        inflight: 0,
        ewma_ttft_ms: 120,
        last_probed_at: 1,
        model_count: 4,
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
      plain_bytes: 10000,
      wire_bytes: 2000,
      saved_pct: 80,
      cas_requests: 1,
      cas_reused_refs: 1,
      cas_total_refs: 1,
      cas_hit_rate: 100,
    },
  },
  models: [{ id: "gpt-5.6-sol", object: "model", owned_by: "github-copilot", origins: ["jp4"] }],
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
};

const mockFetch = vi.fn();

beforeEach(() => {
  mockFetch.mockReset();
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubAllEndpoints() {
  mockFetch.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url === "/api/edge/status") return Response.json(INITIAL.status);
    if (url === "/api/edge/models") return Response.json({ models: INITIAL.models });
    if (url === "/api/edge/groups" && method === "GET")
      return Response.json({ groups: INITIAL.groups });
    if (url === "/api/edge/sessions" && method === "GET")
      return Response.json({ sessions: INITIAL.sessions });
    if (url === "/api/edge/config") return Response.json(INITIAL.status.config);
    if (url === "/api/edge/origins" && method === "POST")
      return Response.json({ ...INITIAL.status.origins[1], id: "jp6" }, { status: 201 });
    if (url.startsWith("/api/edge/origins/") && method === "PUT")
      return Response.json(INITIAL.status.origins[1]);
    if (url.startsWith("/api/edge/origins/") && method === "DELETE")
      return Response.json({ deleted: true });
    if (url.endsWith("/probe") || url.endsWith("/reset") || url.endsWith("/reconnect")) {
      return Response.json(INITIAL.status.origins[1]);
    }
    if (url === "/api/edge/models/refresh") return Response.json({ models: INITIAL.models });
    if (url === "/api/edge/groups" && method === "POST")
      return Response.json(INITIAL.groups[0], { status: 201 });
    if (url.startsWith("/api/edge/groups/") && method === "PUT")
      return Response.json(INITIAL.groups[0]);
    if (url.startsWith("/api/edge/groups/") && method === "DELETE")
      return Response.json({ deleted: true });
    if (url === "/api/edge/sessions" && method === "DELETE") return Response.json({ cleared: 1 });
    return new Response("Not found", { status: 404 });
  });
}

describe("useEdgeManagement MVVM hook", () => {
  it("reorders origin lists safely and returns null on out-of-bounds", () => {
    expect(reorderOriginList(["local", "jp4", "jp6"], "jp4", -1)).toEqual(["jp4", "local", "jp6"]);
    expect(reorderOriginList(["local", "jp4", "jp6"], "jp4", 1)).toEqual(["local", "jp6", "jp4"]);
    expect(reorderOriginList(["local", "jp4"], "local", -1)).toBeNull();
    expect(reorderOriginList(["local", "jp4"], "missing", 1)).toBeNull();
  });

  it("executes all Edge CRUD, probe, reset, reorder, and session mutations and captures errors", async () => {
    stubAllEndpoints();
    const { result } = renderHook(() => useEdgeManagement(INITIAL));

    await act(async () => {
      expect(await result.current.updateConfig({ strategy: "balanced" })).toBe(true);
      expect(await result.current.moveOrigin("jp4", -1)).toBe(true);
      expect(await result.current.moveOrigin("local", -1)).toBe(false);
      expect(
        await result.current.addOrigin({
          id: "jp6",
          name: "JP6",
          url: "https://jp6.via.mt",
          api_key: "rk-secret",
        }),
      ).toBe(true);
      expect(await result.current.updateOrigin("jp4", { enabled: false })).toBe(true);
      expect(await result.current.probeOrigin("jp4")).toBe(true);
      expect(await result.current.resetOrigin("jp4")).toBe(true);
      expect(await result.current.reconnectLocal()).toBe(true);
      expect(await result.current.deleteOrigin("jp6")).toBe(true);
      expect(await result.current.refreshModels()).toBe(true);
      expect(
        await result.current.createGroup({ id: "fast", name: "Fast", models: ["gpt-5.6-sol"] }),
      ).toBe(true);
      expect(await result.current.updateGroup("coding", { enabled: false })).toBe(true);
      expect(await result.current.deleteGroup("coding")).toBe(true);
      expect(await result.current.clearSessions()).toBe(true);
    });
    expect(result.current.error).toBeNull();
    expect(result.current.notice).toContain("Cleared 1");

    // Error handling path
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "Origin conflict" } }), { status: 409 }),
    );
    await act(async () => {
      expect(await result.current.deleteOrigin("local")).toBe(false);
    });
    expect(result.current.error).toBe("Origin conflict");
  });

  it("reorders visible origin IDs in edge mode without disturbing hidden local slot", async () => {
    const submittedOrders: string[][] = [];
    const edgeOnlyInitial: EdgeDashboardInitialData = {
      ...INITIAL,
      status: {
        ...INITIAL.status,
        runtime_mode: "edge",
        config: {
          ...INITIAL.status.config,
          origin_order: ["jp4", "local", "jp6"],
        },
        origins: [
          INITIAL.status.origins[1]!,
          { ...INITIAL.status.origins[1]!, id: "jp6", name: "JP6", url: "https://jp6.via.mt" },
        ],
      },
    };
    mockFetch.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/edge/config" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { origin_order?: string[] };
        if (body.origin_order) submittedOrders.push(body.origin_order);
        return Response.json(edgeOnlyInitial.status.config);
      }
      if (url === "/api/edge/status") return Response.json(edgeOnlyInitial.status);
      if (url === "/api/edge/models") return Response.json({ models: [] });
      if (url === "/api/edge/groups") return Response.json({ groups: [] });
      if (url === "/api/edge/sessions") return Response.json({ sessions: [] });
      return new Response("Not found", { status: 404 });
    });

    const { result } = renderHook(() => useEdgeManagement(edgeOnlyInitial));
    await act(async () => {
      expect(await result.current.moveOrigin("jp6", -1)).toBe(true);
    });
    expect(submittedOrders).toEqual([["jp6", "jp4"]]);
  });
});
