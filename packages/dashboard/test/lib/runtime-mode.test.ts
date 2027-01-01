import { beforeEach, describe, expect, it, vi } from "bun:test";

const mockSafeFetch = vi.fn();
vi.mock("@/lib/proxy", () => ({ safeFetch: mockSafeFetch }));

describe("getProxyRuntimeMode", () => {
  beforeEach(() => {
    mockSafeFetch.mockReset();
  });

  it("returns runtime_mode and edge_enabled from /api/live", async () => {
    mockSafeFetch.mockResolvedValueOnce({
      ok: true,
      data: { runtime_mode: "edge", edge_enabled: true },
    });
    const { getProxyRuntimeMode } = await import("@/lib/runtime-mode");
    expect(await getProxyRuntimeMode()).toEqual({ runtime_mode: "edge", edge_enabled: true });
  });

  it("falls back to proxy mode when /api/live fails or omits runtime_mode", async () => {
    const { getProxyRuntimeMode } = await import("@/lib/runtime-mode");
    mockSafeFetch.mockResolvedValueOnce({ ok: false, error: "offline" });
    expect(await getProxyRuntimeMode()).toEqual({ runtime_mode: "proxy", edge_enabled: false });

    mockSafeFetch.mockResolvedValueOnce({ ok: true, data: {} });
    expect(await getProxyRuntimeMode()).toEqual({ runtime_mode: "proxy", edge_enabled: false });
  });
});
