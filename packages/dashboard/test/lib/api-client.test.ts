import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  ApiClientError,
  apiErrorDetail,
  apiRequest,
  errorMessage,
  jsonRequest,
} from "@/lib/api-client";

afterEach(() => vi.restoreAllMocks());

describe("api-client", () => {
  it("sends JSON requests and returns parsed body", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "saved" }));
    const init = jsonRequest("POST", { name: "work" });
    expect(await apiRequest("/api/keys", init)).toEqual({ id: "saved" });
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"name":"work"}',
    });
    expect(jsonRequest("DELETE")).toEqual({ method: "DELETE" });
  });

  it("extracts structured error details and handles HTTP failures", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({ error: { message: "Key revoked", type: "not_found" } }, { status: 404 }),
      )
      .mockResolvedValueOnce(Response.json({ error: "Simple string error" }, { status: 400 }))
      .mockResolvedValueOnce(new Response("not-json", { status: 502 }));

    await expect(apiRequest("/api/keys/k1", { method: "DELETE" })).rejects.toMatchObject({
      name: "ApiClientError",
      message: "Key revoked",
      status: 404,
      code: "not_found",
    } satisfies Partial<ApiClientError>);

    await expect(apiRequest("/api/keys")).rejects.toMatchObject({
      message: "Simple string error",
      status: 400,
    });

    await expect(apiRequest("/api/keys")).rejects.toMatchObject({
      message: "Request failed (502).",
      status: 502,
    });
  });

  it("handles network failures and successful empty replies", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce(new Response(""));

    await expect(apiRequest("/api/keys")).rejects.toThrow("ECONNREFUSED");
    expect(await apiRequest("/api/keys/k1", { method: "DELETE" })).toBeNull();
  });

  it("formats errorMessage and apiErrorDetail edge cases", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("non-error", "custom fallback")).toBe("custom fallback");
    expect(apiErrorDetail(null)).toBeUndefined();
    expect(apiErrorDetail({})).toBeUndefined();
    expect(apiErrorDetail({ error: 123 })).toBeUndefined();
  });
});
