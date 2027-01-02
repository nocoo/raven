import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { createApp } from "../src/app";
import { replaceCopilotCatalog } from "../src/db/copilot-catalog";
import { startRequestSink } from "../src/db/request-sink";
import { initDatabase } from "../src/db/requests";
import { initSchema } from "../src/db/schema";
import { encodeCasEnvelope } from "../src/protocols/cas/codec";

const enc = new TextEncoder();

function makeTestApp(runtimeMode: "proxy" | "hybrid" | "edge" = "proxy") {
  const db = new Database(":memory:");
  initDatabase(db);
  initSchema(db);
  replaceCopilotCatalog(db, [
    {
      id: "gemini-4-neon",
      supported_endpoints: ["/chat/completions"],
      capabilities: {
        type: "chat",
        limits: { max_prompt_tokens: 128000, max_output_tokens: 8192 },
      },
    },
    {
      id: "gpt-6.3-astra",
      supported_endpoints: ["/responses"],
      capabilities: {
        type: "chat",
        limits: { max_prompt_tokens: 128000, max_output_tokens: 8192 },
      },
    },
  ]);
  const app = createApp({
    db,
    apiKey: "test-client-key",
    internalKey: "test-internal-key",
    runtimeMode,
  });
  return { db, app };
}

describe("createApp compression, capabilities, and Gemini error boundary assembly", () => {
  test("advertises X-Raven-Version and X-Raven-Capabilities on /health and /v1/models", async () => {
    const { app } = makeTestApp("proxy");

    const health = await app.request("/health");
    expect(health.status).toBe(200);
    expect(health.headers.get("X-Raven-Version")).toBeTruthy();
    expect(health.headers.get("X-Raven-Capabilities")).toContain("codec=cas-v1");
    expect(health.headers.get("X-Raven-Capabilities")).toContain("decompress=gzip,deflate,zstd");
    const healthJson = (await health.json()) as { status: string; runtime_mode: string };
    expect(healthJson.status).toBe("ok");
    expect(healthJson.runtime_mode).toBe("proxy");

    const models = await app.request("/v1/models", {
      headers: { Authorization: "Bearer test-client-key" },
    });
    expect(models.status).toBe(200);
    expect(models.headers.get("X-Raven-Version")).toBeTruthy();
    expect(models.headers.get("X-Raven-Capabilities")).toContain("codec=cas-v1");

    const { app: edgeApp } = makeTestApp("edge");
    const edgeHealth = await edgeApp.request("/health");
    expect(edgeHealth.headers.get("X-Raven-Capabilities")).not.toContain("codec=cas-v1");
  });

  test("handles gzip-compressed /v1/messages/count_tokens end-to-end and records inbound metrics in DB", async () => {
    const { db, app } = makeTestApp("proxy");
    const stopSink = startRequestSink(db);
    try {
      const payload = JSON.stringify({
        model: "gemini-4-neon",
        messages: [{ role: "user", content: "Hello compressed count_tokens" }],
      });
      const compressed = gzipSync(payload);
      const res = await app.request("/v1/messages/count_tokens", {
        method: "POST",
        headers: {
          Authorization: "Bearer test-client-key",
          "Content-Type": "application/json",
          "Content-Encoding": "gzip",
        },
        body: compressed,
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { input_tokens: number };
      expect(body.input_tokens).toBeGreaterThan(0);

      const row = db
        .query(
          "SELECT codec, plain_bytes, wire_bytes FROM requests ORDER BY timestamp DESC LIMIT 1",
        )
        .get() as {
        codec: string | null;
        plain_bytes: number | null;
        wire_bytes: number | null;
      } | null;
      expect(row).toEqual({
        codec: "gzip",
        plain_bytes: enc.encode(payload).byteLength,
        wire_bytes: compressed.byteLength,
      });
    } finally {
      stopSink();
    }
  });

  test("records cas-v1+zstd inbound codec and byte metrics in proxy mode DB", async () => {
    const { db, app } = makeTestApp("proxy");
    const stopSink = startRequestSink(db);
    try {
      const raw = JSON.stringify({
        model: "",
        messages: [{ role: "user", content: "x".repeat(5000) }],
      });
      const rawBytes = enc.encode(raw);
      const encoded = encodeCasEnvelope(rawBytes, new Set())!;
      const wire = new Uint8Array(
        Bun.zstdCompressSync(enc.encode(JSON.stringify(encoded.envelope))),
      );
      const res = await app.request("/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: "Bearer test-client-key",
          "Content-Type": "application/json",
          "Content-Encoding": "zstd",
          "X-Raven-Codec": "cas-v1",
          "X-Raven-Plain-Sha256": encoded.plainSha256,
        },
        body: wire,
      });
      expect(res.status).toBe(400);

      const row = db
        .query(
          "SELECT codec, plain_bytes, wire_bytes FROM requests ORDER BY timestamp DESC LIMIT 1",
        )
        .get() as {
        codec: string | null;
        plain_bytes: number | null;
        wire_bytes: number | null;
      } | null;
      expect(row).toEqual({
        codec: "cas-v1+zstd",
        plain_bytes: rawBytes.byteLength,
        wire_bytes: wire.byteLength,
      });
    } finally {
      stopSink();
    }
  });

  test("preserves Google error envelope on /v1beta/* auth/corrupt errors while bypassing internal CAS 409 miss", async () => {
    const { app } = makeTestApp("proxy");

    // 1. Unauthenticated /v1beta/* returns Google error envelope
    const unauth = await app.request("/v1beta/models/gemini-4-neon:generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("X-Raven-Pre-Dispatch")).toBe("1");
    const unauthJson = (await unauth.json()) as { error: { code: number; status: string } };
    expect(unauthJson.error.code).toBe(401);
    expect(unauthJson.error.status).toBe("UNAUTHENTICATED");

    // 2. Corrupt gzip on /v1beta/* returns Google 400 error envelope
    const corrupt = await app.request("/v1beta/models/gemini-4-neon:generateContent", {
      method: "POST",
      headers: {
        "x-goog-api-key": "test-client-key",
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
      },
      body: enc.encode("not-gzip"),
    });
    expect(corrupt.status).toBe(400);
    const corruptJson = (await corrupt.json()) as { error: { code: number; status: string } };
    expect(corruptJson.error.code).toBe(400);
    expect(corruptJson.error.status).toBe("INVALID_ARGUMENT");

    // 3. Cold CAS 409 miss on /v1beta/* bypasses geminiErrorResponses and preserves missing[]
    const raw = `{"contents":[{"role":"user","parts":[{"text":"${"g".repeat(5000)}"}]}]}`;
    const bytes = enc.encode(raw);
    const first = encodeCasEnvelope(bytes, new Set())!;
    const cold = encodeCasEnvelope(bytes, new Set(first.putHashes))!;

    const miss = await app.request("/v1beta/models/gemini-4-neon:generateContent", {
      method: "POST",
      headers: {
        "x-goog-api-key": "test-client-key",
        "Content-Type": "application/json",
        "Content-Encoding": "zstd",
        "X-Raven-Codec": "cas-v1",
        "X-Raven-Plain-Sha256": cold.plainSha256,
      },
      body: new Uint8Array(Bun.zstdCompressSync(enc.encode(JSON.stringify(cold.envelope)))),
    });
    expect(miss.status).toBe(409);
    expect(miss.headers.get("X-Raven-Cas-Miss")).toBe("1");
    expect(miss.headers.get("X-Raven-Pre-Dispatch")).toBe("1");
    const missJson = (await miss.json()) as { error: { type: string; missing: string[] } };
    expect(missJson.error.type).toBe("cas_miss");
    expect(missJson.error.missing).toEqual(first.putHashes);
  });

  test("rejects X-Raven-Hop >= 2 on proxy app with 508", async () => {
    const { app } = makeTestApp("proxy");
    const res = await app.request("/v1/models", {
      headers: { Authorization: "Bearer test-client-key", "X-Raven-Hop": "2" },
    });
    expect(res.status).toBe(508);
    expect(res.headers.get("X-Raven-Pre-Dispatch")).toBe("1");
  });
});
