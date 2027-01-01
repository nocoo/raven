import { describe, expect, test } from "bun:test";
import { deflateSync, gzipSync } from "node:zlib";
import { Hono } from "hono";
import { CasBlobStore, casDecodeMiddleware } from "../../src/middleware/cas-decode";
import { decompressMiddleware } from "../../src/middleware/decompress";
import { hopGuardMiddleware } from "../../src/middleware/hop-guard";
import { encodeCasEnvelope } from "../../src/protocols/cas/codec";

const enc = new TextEncoder();

describe("hopGuardMiddleware", () => {
  test("allows hop 0 and hop 1 on proxy, rejects hop >= 2 with 508", async () => {
    const app = new Hono();
    app.use("*", hopGuardMiddleware("proxy"));
    app.post("/v1/chat/completions", (c) => c.json({ hop: c.get("ravenHop") }));

    const r0 = await app.request("/v1/chat/completions", { method: "POST" });
    expect(r0.status).toBe(200);
    expect(await r0.json()).toEqual({ hop: 0 });

    const r1 = await app.request("/v1/chat/completions", {
      method: "POST",
      headers: { "X-Raven-Hop": "1" },
    });
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ hop: 1 });

    const r2 = await app.request("/v1/chat/completions", {
      method: "POST",
      headers: { "X-Raven-Hop": "2" },
    });
    expect(r2.status).toBe(508);
    expect(r2.headers.get("X-Raven-Pre-Dispatch")).toBe("1");

    const rBad = await app.request("/v1/chat/completions", {
      method: "POST",
      headers: { "X-Raven-Hop": "abc" },
    });
    expect(rBad.status).toBe(400);
    expect(rBad.headers.get("X-Raven-Pre-Dispatch")).toBe("1");
  });

  test("rejects hop >= 1 on hybrid/edge scheduling nodes with 508", async () => {
    for (const mode of ["hybrid", "edge"] as const) {
      const app = new Hono();
      app.use("*", hopGuardMiddleware(mode));
      app.post("/v1/chat/completions", (c) => c.json({ ok: true }));

      const r1 = await app.request("/v1/chat/completions", {
        method: "POST",
        headers: { "X-Raven-Hop": "1" },
      });
      expect(r1.status).toBe(508);
      expect(r1.headers.get("X-Raven-Pre-Dispatch")).toBe("1");
    }
  });
});

describe("decompressMiddleware", () => {
  function makeApp(maxBodyBytes = 1024 * 1024) {
    const app = new Hono();
    app.use("*", decompressMiddleware({ maxBodyBytes }));
    app.post("/echo", async (c) => {
      const text = await c.req.text();
      return c.json({
        text,
        orig: c.get("originalContentEncoding"),
        encHeader: c.req.header("content-encoding") ?? null,
      });
    });
    return app;
  }

  test("decompresses gzip, deflate, and zstd transparently", async () => {
    const app = makeApp();
    const payload = JSON.stringify({ hello: "world", data: "x".repeat(500) });

    for (const [encoding, body] of [
      ["gzip", new Uint8Array(gzipSync(payload))],
      ["deflate", new Uint8Array(deflateSync(payload))],
      ["zstd", new Uint8Array(Bun.zstdCompressSync(enc.encode(payload)))],
    ] as const) {
      const res = await app.request("/echo", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Encoding": encoding },
        body,
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ text: payload, orig: encoding, encHeader: null });
    }
  });

  test("enforces streaming zip-bomb limit (413), rejects chains/unknown (415) and corrupt (400)", async () => {
    const app = makeApp(2048);
    const bomb = new Uint8Array(Bun.zstdCompressSync(enc.encode("A".repeat(10_000))));
    const rBomb = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Encoding": "zstd" },
      body: bomb,
    });
    expect(rBomb.status).toBe(413);
    expect(rBomb.headers.get("X-Raven-Pre-Dispatch")).toBe("1");

    const rChain = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Encoding": "gzip, zstd" },
      body: bomb,
    });
    expect(rChain.status).toBe(415);

    const rCorrupt = await app.request("/echo", {
      method: "POST",
      headers: { "Content-Encoding": "gzip" },
      body: enc.encode("not-gzip"),
    });
    expect(rCorrupt.status).toBe(400);
  });
});

describe("CasBlobStore & casDecodeMiddleware", () => {
  test("isolates blobs by keyId and evicts LRU + expired entries", () => {
    let now = 1000;
    const store = new CasBlobStore({
      maxPerKeyBytes: 10,
      maxGlobalBytes: 15,
      ttlMs: 100,
      now: () => now,
    });
    store.put("k1", "h1", new Uint8Array(6));
    store.put("k1", "h2", new Uint8Array(6));
    expect(store.get("k1", "h1")).toBeUndefined();
    expect(store.get("k1", "h2")?.byteLength).toBe(6);
    expect(store.get("k2", "h2")).toBeUndefined();

    now += 200;
    expect(store.get("k1", "h2")).toBeUndefined();
  });

  test("decodes cas-v1 over zstd, sets X-Raven-Cas-Stored on 2xx, isolates keys, and rejects on edge mode", async () => {
    const store = new CasBlobStore();
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("keyId", c.req.header("x-test-key") ?? "k1");
      await next();
    });
    app.use("*", decompressMiddleware());
    app.use("*", casDecodeMiddleware({ runtimeMode: "proxy", store }));
    app.post("/v1/responses", async (c) => {
      const body = await c.req.text();
      return c.json({ len: body.length, ok: true });
    });

    const raw = `{"model":"gpt-6.3-astra","input":[{"role":"user","content":"${"m".repeat(5000)}"}]}`;
    const bytes = enc.encode(raw);
    const turn1 = encodeCasEnvelope(bytes, new Set())!;
    const res1 = await app.request("/v1/responses", {
      method: "POST",
      headers: {
        "x-test-key": "k1",
        "Content-Type": "application/json; charset=utf-8",
        "Content-Encoding": "zstd",
        "X-Raven-Codec": "cas-v1",
        "X-Raven-Plain-Sha256": turn1.plainSha256,
      },
      body: new Uint8Array(Bun.zstdCompressSync(enc.encode(JSON.stringify(turn1.envelope)))),
    });
    expect(res1.status).toBe(200);
    expect(res1.headers.get("X-Raven-Cas-Stored")).toBe("all");
    expect(await res1.json()).toEqual({ len: raw.length, ok: true });

    // Second turn with same keyId reuses cached blob
    const turn2 = encodeCasEnvelope(bytes, new Set(turn1.putHashes))!;
    const res2 = await app.request("/v1/responses", {
      method: "POST",
      headers: {
        "x-test-key": "k1",
        "Content-Type": "application/json",
        "Content-Encoding": "zstd",
        "X-Raven-Codec": "cas-v1",
        "X-Raven-Plain-Sha256": turn2.plainSha256,
      },
      body: new Uint8Array(Bun.zstdCompressSync(enc.encode(JSON.stringify(turn2.envelope)))),
    });
    expect(res2.status).toBe(200);
    expect(res2.headers.get("X-Raven-Cas-Stored")).toBe("all");

    // Different keyId cannot access k1's blob -> 409 cas_miss
    const resOtherKey = await app.request("/v1/responses", {
      method: "POST",
      headers: {
        "x-test-key": "k2",
        "Content-Type": "application/json",
        "Content-Encoding": "zstd",
        "X-Raven-Codec": "cas-v1",
        "X-Raven-Plain-Sha256": turn2.plainSha256,
      },
      body: new Uint8Array(Bun.zstdCompressSync(enc.encode(JSON.stringify(turn2.envelope)))),
    });
    expect(resOtherKey.status).toBe(409);
    expect(resOtherKey.headers.get("X-Raven-Cas-Miss")).toBe("1");
    expect(resOtherKey.headers.get("X-Raven-Pre-Dispatch")).toBe("1");
    const missBody = (await resOtherKey.json()) as { error: { type: string; missing: string[] } };
    expect(missBody.error.type).toBe("cas_miss");
    expect(missBody.error.missing).toEqual(turn1.putHashes);

    // Edge mode rejects inbound X-Raven-Codec
    const edgeApp = new Hono();
    edgeApp.use("*", decompressMiddleware());
    edgeApp.use("*", casDecodeMiddleware({ runtimeMode: "edge", store }));
    edgeApp.post("/v1/responses", (c) => c.json({ ok: true }));
    const resEdge = await edgeApp.request("/v1/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "zstd",
        "X-Raven-Codec": "cas-v1",
        "X-Raven-Plain-Sha256": turn1.plainSha256,
      },
      body: new Uint8Array(Bun.zstdCompressSync(enc.encode(JSON.stringify(turn1.envelope)))),
    });
    expect(resEdge.status).toBe(400);
  });

  test("CAS miss leaves existing LRU recency and TTL untouched", async () => {
    let clock = 1000;
    const blobA = enc.encode(`"${"A".repeat(4096)}"`);
    const blobB = enc.encode(`"${"B".repeat(4096)}"`);
    const blobD = enc.encode(`"${"D".repeat(4096)}"`);
    const hashA = new Bun.CryptoHasher("sha256").update(blobA).digest("hex");
    const hashB = new Bun.CryptoHasher("sha256").update(blobB).digest("hex");
    const hashC = "c".repeat(64);
    const hashD = new Bun.CryptoHasher("sha256").update(blobD).digest("hex");

    // Cap holds exactly 2 blobs (A and B)
    const store = new CasBlobStore({
      maxPerKeyBytes: blobA.byteLength * 2,
      maxGlobalBytes: blobA.byteLength * 2,
      ttlMs: 1000,
      now: () => clock,
    });
    store.put("k1", hashA, blobA);
    clock = 1200;
    store.put("k1", hashB, blobB);

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("keyId", "k1");
      await next();
    });
    app.use("*", decompressMiddleware());
    app.use("*", casDecodeMiddleware({ runtimeMode: "proxy", store }));
    app.post("/v1/responses", (c) => c.json({ ok: true }));

    // Envelope referencing A (hit) and C (miss) at t=1500
    clock = 1500;
    const envelope = { v: 1, put: {}, seq: [[hashA], [hashC]] };
    const missRes = await app.request("/v1/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "zstd",
        "X-Raven-Codec": "cas-v1",
        "X-Raven-Plain-Sha256": "0".repeat(64),
      },
      body: new Uint8Array(Bun.zstdCompressSync(enc.encode(JSON.stringify(envelope)))),
    });
    expect(missRes.status).toBe(409);

    // Inserting D under cap must still evict A (oldest), NOT B!
    store.put("k1", hashD, blobD);
    expect(store.peek("k1", hashA)).toBeUndefined();
    expect(store.peek("k1", hashB)).toBeDefined();
    expect(store.peek("k1", hashD)).toBeDefined();
  });
});
