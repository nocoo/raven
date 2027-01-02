import { describe, expect, test } from "bun:test";
import net from "node:net";
import { parseCapabilitiesHeader } from "../../src/edge/catalog";
import { type EdgeSendSnapshot, emptyCapabilities } from "../../src/edge/types";
import { decisionsFailed } from "../../src/protocols/native-json";
import {
  type EdgeOutboundRequest,
  OriginKnownHashCache,
  probeRemoteOrigin,
  sanitizeRemoteErrorBody,
  sendToRemoteOrigin,
  shouldUseProxyForUrl,
} from "../../src/upstream/edge-client";

const FULL_CAPS = parseCapabilitiesHeader(
  "4.1.0",
  "decompress=gzip,deflate,zstd; codec=cas-v1; pre_dispatch=1",
);

function makeSnapshot(overrides: Partial<EdgeSendSnapshot> = {}): EdgeSendSnapshot {
  return {
    originId: "jp4",
    revision: 1,
    url: "https://jp4.via.mt",
    apiKey: "rk-secret-remote-token-99999999",
    capabilities: FULL_CAPS,
    ...overrides,
  };
}

function makeBigChatPayload(): Uint8Array {
  const bigSystem = "System rules block. ".repeat(1200);
  return new TextEncoder().encode(
    JSON.stringify({
      model: "gpt-5.6-sol",
      system: bigSystem,
      messages: [
        { role: "user", content: "Turn 0 context. ".repeat(500) },
        { role: "user", content: "Next question" },
      ],
    }),
  );
}

function makeReq(overrides: Partial<EdgeOutboundRequest> = {}): EdgeOutboundRequest {
  return {
    path: "/v1/chat/completions",
    method: "POST",
    plainBody: makeBigChatPayload(),
    contentType: "application/json",
    accept: "application/json",
    anthropicVersion: null,
    anthropicBeta: null,
    inboundHop: 0,
    isStream: false,
    isConversationalJson: true,
    isNativeRaw: false,
    compressionMode: "auto",
    requestDeadlineMs: 5000,
    ...overrides,
  };
}

describe("OriginKnownHashCache", () => {
  test("tracks TTL, LRU eviction, deleteMany, and clear", () => {
    const cache = new OriginKnownHashCache(2, 1000);
    cache.recordAll(["h1", "h2"], 100);
    expect(cache.size).toBe(2);
    cache.recordAll(["h3"], 100);
    expect(cache.size).toBe(2);
    expect(cache.getActiveSet(200).has("h1")).toBe(false);
    expect(cache.getActiveSet(200).has("h3")).toBe(true);
    cache.deleteMany(["h2"]);
    expect(cache.getActiveSet(200).has("h2")).toBe(false);
    expect(cache.getActiveSet(1200).size).toBe(0);
    cache.clear();
    expect(cache.size).toBe(0);
  });
});

describe("sendToRemoteOrigin", () => {
  test("sends cas-v1+zstd to modern origin, records known hashes on X-Raven-Cas-Stored: all, and reuses on next turn", async () => {
    const seenHeaders: Headers[] = [];
    const seenWireLengths: number[] = [];
    const known = new OriginKnownHashCache();

    const fetchImpl = async (_url: string, init: RequestInit) => {
      seenHeaders.push(new Headers(init.headers));
      seenWireLengths.push((init.body as Uint8Array).byteLength);
      return new Response(JSON.stringify({ id: "cmpl_1" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-raven-cas-stored": "all",
          "x-internal-leak": "should-be-stripped",
        },
      });
    };

    const r1 = await sendToRemoteOrigin(makeSnapshot(), makeReq(), {
      fetchImpl,
      knownHashes: known,
    });
    expect(r1.kind).toBe("response");
    if (r1.kind === "response") {
      expect(r1.metrics.codec).toBe("cas-v1+zstd");
      expect(r1.metrics.casReusedRefs).toBe(0);
      expect(r1.metrics.casTotalRefs).toBeGreaterThan(0);
      expect(r1.headers.get("content-type")).toBe("application/json");
      expect(r1.headers.get("x-internal-leak")).toBeNull();
    }
    expect(seenHeaders[0]?.get("authorization")).toBe("Bearer rk-secret-remote-token-99999999");
    expect(seenHeaders[0]?.get("x-raven-hop")).toBe("1");
    expect(seenHeaders[0]?.get("content-encoding")).toBe("zstd");
    expect(seenHeaders[0]?.get("x-raven-codec")).toBe("cas-v1");
    expect(known.size).toBeGreaterThan(0);

    // Second turn reuses cached hashes and transmits fewer wire bytes
    const r2 = await sendToRemoteOrigin(makeSnapshot(), makeReq(), {
      fetchImpl,
      knownHashes: known,
    });
    expect(r2.kind).toBe("response");
    if (r2.kind === "response") {
      expect(r2.metrics.codec).toBe("cas-v1+zstd");
      expect(r2.metrics.casReusedRefs).toBeGreaterThan(0);
      expect(r2.metrics.wireBytes).toBeLessThan(seenWireLengths[0] ?? Number.MAX_SAFE_INTEGER);
    }
  });

  test("falls back once to plain zstd on valid 409 cas_miss and removes missing hashes", async () => {
    const known = new OriginKnownHashCache();
    let calls = 0;
    const seenCodecs: (string | null)[] = [];

    // Prime knownHashes via a first successful turn
    await sendToRemoteOrigin(makeSnapshot(), makeReq(), {
      knownHashes: known,
      fetchImpl: async () =>
        new Response("{}", { status: 200, headers: { "x-raven-cas-stored": "all" } }),
    });
    const primedHashes = [...known.getActiveSet()];
    expect(primedHashes.length).toBeGreaterThan(0);

    const r = await sendToRemoteOrigin(makeSnapshot(), makeReq(), {
      knownHashes: known,
      fetchImpl: async (_url, init) => {
        calls++;
        const hdrs = new Headers(init.headers);
        seenCodecs.push(hdrs.get("x-raven-codec"));
        if (calls === 1) {
          return new Response(
            JSON.stringify({ error: { type: "cas_miss", missing: [primedHashes[0]] } }),
            {
              status: 409,
              headers: {
                "x-raven-pre-dispatch": "1",
                "x-raven-cas-miss": "1",
              },
            },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    expect(calls).toBe(2);
    expect(seenCodecs).toEqual(["cas-v1", null]);
    expect(r.kind).toBe("response");
    if (r.kind === "response") {
      expect(r.metrics.codec).toBe("zstd");
    }
    expect(known.getActiveSet().has(primedHashes[0] ?? "")).toBe(false);
  });

  test("self-heals on confirmed pre-dispatch 415 rollback when route allows replay, and forbids replay on unmarked 415 or native/gemini", async () => {
    const rollbackCalls: Array<[string, number]> = [];
    const encodings: (string | null)[] = [];

    const r = await sendToRemoteOrigin(
      makeSnapshot({ revision: 3 }),
      makeReq({ allowRollbackPlaintextRetry: true }),
      {
        onLegacyRollback: (id, rev) => {
          rollbackCalls.push([id, rev]);
        },
        fetchImpl: async (_url, init) => {
          const hdrs = new Headers(init.headers);
          encodings.push(hdrs.get("content-encoding"));
          if (encodings.length === 1) {
            return new Response("Unsupported Media Type", {
              status: 415,
              headers: { "x-raven-pre-dispatch": "1" },
            });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      },
    );

    expect(rollbackCalls).toEqual([["jp4", 3]]);
    expect(encodings).toEqual(["zstd", null]);
    expect(r.kind).toBe("response");
    if (r.kind === "response") {
      r.releaseTransport();
      expect(r.metrics.codec).toBe("none");
    }

    // Native or disallowed route invalidates capabilities WITHOUT replaying
    let nativeCalls = 0;
    const nativeRollbacks: Array<[string, number]> = [];
    const native415 = await sendToRemoteOrigin(
      makeSnapshot({ revision: 4 }),
      makeReq({
        path: "/v1/decisions",
        isConversationalJson: false,
        isNativeRaw: true,
        allowRollbackPlaintextRetry: false,
      }),
      {
        onLegacyRollback: (id, rev) => {
          nativeRollbacks.push([id, rev]);
        },
        fetchImpl: async () => {
          nativeCalls++;
          return new Response("Unsupported Media Type", { status: 415 });
        },
      },
    );
    expect(nativeCalls).toBe(1);
    expect(nativeRollbacks).toEqual([["jp4", 4]]);
    expect(native415.kind).toBe("buffered");
    if (native415.kind === "buffered") expect(native415.status).toBe(415);

    // Unmarked 415 on conversational route also invalidates capabilities without blind replay
    let unmarkedCalls = 0;
    const unmarked415 = await sendToRemoteOrigin(
      makeSnapshot({ revision: 5 }),
      makeReq({ allowRollbackPlaintextRetry: true }),
      {
        fetchImpl: async () => {
          unmarkedCalls++;
          return new Response("Unsupported Media Type", { status: 415 });
        },
      },
    );
    expect(unmarkedCalls).toBe(1);
    expect(unmarked415.kind).toBe("buffered");
  });

  test("flags native HTTP-200 refusal answers via detectNativeError and catches buffered body errors", async () => {
    const secret = "rk-secret-native-refusal-7777";
    const refusalJson = JSON.stringify({
      answers: [{ name: "q1", type: "refusal", reason: `denied with ${secret}` }],
    });
    const refusalRes = await sendToRemoteOrigin(
      makeSnapshot({ apiKey: secret }),
      makeReq({ path: "/v1/decisions", isConversationalJson: false, isNativeRaw: true }),
      {
        detectNativeError: (bytes) => {
          try {
            const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
            return decisionsFailed(parsed) ? "Decisions refusal" : null;
          } catch {
            return null;
          }
        },
        fetchImpl: async () =>
          new Response(refusalJson, {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      },
    );
    expect(refusalRes.kind).toBe("buffered");
    if (refusalRes.kind === "buffered") {
      expect(refusalRes.status).toBe(200);
      expect(refusalRes.semanticError).toBe("Decisions refusal");
      const text = new TextDecoder().decode(refusalRes.body);
      expect(text).not.toContain(secret);
      expect(text).toContain("[REDACTED]");
    }

    // Buffered error body read failure returns transport_error instead of throwing
    const failingStream = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("socket reset mid-body");
      },
    });
    const bodyErr = await sendToRemoteOrigin(makeSnapshot(), makeReq(), {
      fetchImpl: async () => new Response(failingStream, { status: 502 }),
    });
    expect(bodyErr.kind).toBe("transport_error");
    if (bodyErr.kind === "transport_error") {
      expect(bodyErr.preSendConnectFailure).toBe(false);
    }
  });

  test("enforces connectTimeoutMs as preSendConnectFailure before TLS handshake completes", async () => {
    const stallSrv = net.createServer(() => {
      // Accept TCP but never complete TLS handshake
    });
    await new Promise<void>((r) => stallSrv.listen(0, "127.0.0.1", r));
    const port = (stallSrv.address() as net.AddressInfo).port;
    const savedProxy = {
      HTTP_PROXY: process.env.HTTP_PROXY,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      ALL_PROXY: process.env.ALL_PROXY,
      http_proxy: process.env.http_proxy,
      https_proxy: process.env.https_proxy,
      all_proxy: process.env.all_proxy,
    };
    delete process.env.HTTP_PROXY;
    delete process.env.HTTPS_PROXY;
    delete process.env.ALL_PROXY;
    delete process.env.http_proxy;
    delete process.env.https_proxy;
    delete process.env.all_proxy;
    try {
      const res = await sendToRemoteOrigin(
        makeSnapshot({ url: `https://127.0.0.1:${port}` }),
        makeReq({ connectTimeoutMs: 120, requestDeadlineMs: 5000 }),
      );
      expect(res.kind).toBe("transport_error");
      if (res.kind === "transport_error") {
        expect(res.preSendConnectFailure).toBe(true);
        expect(res.timedOut).toBe(true);
      }

      // Also verify direct HTTP transport decodes gzipped 200 response cleanly
      const srv = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch() {
          const gz = Bun.gzipSync(new TextEncoder().encode('{"ok":true,"via":"direct"}'));
          return new Response(gz as BodyInit, {
            status: 200,
            headers: { "content-type": "application/json", "content-encoding": "gzip" },
          });
        },
      });
      try {
        const directOk = await sendToRemoteOrigin(
          makeSnapshot({ url: `http://127.0.0.1:${srv.port}` }),
          makeReq({ connectTimeoutMs: 2000, requestDeadlineMs: 5000 }),
        );
        expect(directOk.kind).toBe("response");
        if (directOk.kind === "response") {
          const body = await directOk.response.text();
          directOk.releaseTransport();
          expect(body).toBe('{"ok":true,"via":"direct"}');
        }
      } finally {
        srv.stop(true);
      }

      // Shorter requestDeadlineMs < connectTimeoutMs MUST be classified as non-retryable deadline timeout
      const deadlineRes = await sendToRemoteOrigin(
        makeSnapshot({ url: `https://127.0.0.1:${port}` }),
        makeReq({ connectTimeoutMs: 5000, requestDeadlineMs: 120 }),
      );
      expect(deadlineRes.kind).toBe("transport_error");
      if (deadlineRes.kind === "transport_error") {
        expect(deadlineRes.timedOut).toBe(true);
        expect(deadlineRes.preSendConnectFailure).toBe(false);
      }

      // Truncated/aborted direct gzip response propagates error cleanly to reader without hanging
      const badGzSrv = net.createServer((sock) => {
        sock.once("data", () => {
          const partialGz = Bun.gzipSync(new TextEncoder().encode("x".repeat(4096))).subarray(
            0,
            20,
          );
          sock.write(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nContent-Length: 9999\r\n\r\n",
          );
          sock.write(partialGz);
          sock.destroy();
        });
      });
      await new Promise<void>((r) => badGzSrv.listen(0, "127.0.0.1", r));
      const badGzPort = (badGzSrv.address() as net.AddressInfo).port;
      try {
        const gzRes = await sendToRemoteOrigin(
          makeSnapshot({ url: `http://127.0.0.1:${badGzPort}` }),
          makeReq({ connectTimeoutMs: 2000, requestDeadlineMs: 3000 }),
        );
        if (gzRes.kind === "response") {
          await expect(gzRes.response.text()).rejects.toThrow();
          gzRes.releaseTransport();
        } else {
          expect(gzRes.kind).toBe("transport_error");
        }
      } finally {
        badGzSrv.close();
      }

      // Malformed gzip header followed by an open body destroys the upstream socket cleanly
      let malformedClosed = false;
      const corruptGzSrv = net.createServer((sock) => {
        sock.on("close", () => {
          malformedClosed = true;
        });
        sock.once("data", () => {
          sock.write(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nContent-Length: 9999\r\n\r\n",
          );
          sock.write(Buffer.from("not-valid-gzip-header-bytes"));
        });
      });
      await new Promise<void>((r) => corruptGzSrv.listen(0, "127.0.0.1", r));
      const corruptGzPort = (corruptGzSrv.address() as net.AddressInfo).port;
      try {
        const corruptRes = await sendToRemoteOrigin(
          makeSnapshot({ url: `http://127.0.0.1:${corruptGzPort}` }),
          makeReq({ connectTimeoutMs: 2000, requestDeadlineMs: 3000 }),
        );
        if (corruptRes.kind === "response") {
          await expect(corruptRes.response.text()).rejects.toThrow();
          corruptRes.releaseTransport();
        }
        await Bun.sleep(20);
        expect(malformedClosed).toBe(true);
      } finally {
        corruptGzSrv.close();
      }
    } finally {
      for (const [k, v] of Object.entries(savedProxy)) {
        if (v !== undefined) process.env[k] = v;
      }
      stallSrv.close();
    }
  });

  test("forwards sanitized User-Agent or falls back to raven-edge/<version>", async () => {
    const seenUas: Array<string | null> = [];
    const captureFetch = async (_url: string, init: RequestInit) => {
      seenUas.push(new Headers(init.headers).get("user-agent"));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    await sendToRemoteOrigin(makeSnapshot(), makeReq({ userAgent: "pi/1.12.0\r\n" }), {
      fetchImpl: captureFetch,
    });
    await sendToRemoteOrigin(makeSnapshot(), makeReq({ userAgent: "   " }), {
      fetchImpl: captureFetch,
    });
    await probeRemoteOrigin({
      url: "https://remote.example",
      apiKey: "rk-probe",
      timeoutMs: 1000,
      fetchImpl: async (_url, init) => {
        seenUas.push(new Headers(init.headers).get("user-agent"));
        return new Response(JSON.stringify({ data: [{ id: "gpt-4o" }] }), { status: 200 });
      },
    });

    expect(seenUas[0]).toBe("pi/1.12.0");
    expect(seenUas[1]).toMatch(/^raven-edge\//);
    expect(seenUas[2]).toMatch(/^raven-edge\//);
  });

  test("sends plaintext to legacy origin without compression capabilities", async () => {
    let seenEncoding: string | null = "unset";
    const r = await sendToRemoteOrigin(
      makeSnapshot({ capabilities: emptyCapabilities("4.0.11") }),
      makeReq(),
      {
        fetchImpl: async (_url, init) => {
          seenEncoding = new Headers(init.headers).get("content-encoding");
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      },
    );
    expect(seenEncoding).toBeNull();
    expect(r.kind).toBe("response");
    if (r.kind === "response") expect(r.metrics.codec).toBe("none");
  });

  test("refuses 3xx redirects, preserves raw native 2xx bytes, and redacts secrets before truncating errors", async () => {
    const redir = await sendToRemoteOrigin(makeSnapshot(), makeReq(), {
      fetchImpl: async () =>
        new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } }),
    });
    expect(redir.kind).toBe("redirect_refused");

    const rawNative = new TextEncoder().encode('{"score":0.95,"raw":true}');
    const nativeOk = await sendToRemoteOrigin(
      makeSnapshot(),
      makeReq({ path: "/v1/decisions", isConversationalJson: false, isNativeRaw: true }),
      {
        fetchImpl: async () =>
          new Response(rawNative as BodyInit, {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      },
    );
    expect(nativeOk.kind).toBe("buffered");
    if (nativeOk.kind === "buffered") {
      expect(nativeOk.body).toEqual(rawNative);
    }

    // Error body containing secret past 8 KiB must be redacted BEFORE truncation
    const secret = "rk-secret-remote-token-99999999";
    const leakyErr = `Failed with key ${secret} ${"x".repeat(9000)} ${secret}`;
    const errRes = await sendToRemoteOrigin(makeSnapshot(), makeReq(), {
      fetchImpl: async () =>
        new Response(leakyErr, {
          status: 502,
          headers: { "x-raven-pre-dispatch": "1" },
        }),
    });
    expect(errRes.kind).toBe("buffered");
    if (errRes.kind === "buffered") {
      expect(errRes.preDispatch).toBe(true);
      const text = new TextDecoder().decode(errRes.body);
      expect(text).not.toContain(secret);
      expect(text).toContain("[REDACTED]");
      expect(errRes.body.byteLength).toBeLessThanOrEqual(8192);
    }

    // Oversized error body (> 256 KiB) produces static safe message
    const safeOverflow = sanitizeRemoteErrorBody(new Uint8Array(0), true, [secret]);
    expect(new TextDecoder().decode(safeOverflow)).toContain("oversized error response");
  });

  test("classifies ECONNREFUSED as preSendConnectFailure and deadline timeout as non-replayable", async () => {
    const connRefused = await sendToRemoteOrigin(makeSnapshot(), makeReq(), {
      fetchImpl: async () => {
        const err = new Error("Unable to connect") as NodeJS.ErrnoException;
        err.code = "ECONNREFUSED";
        throw err;
      },
    });
    expect(connRefused.kind).toBe("transport_error");
    if (connRefused.kind === "transport_error") {
      expect(connRefused.preSendConnectFailure).toBe(true);
      expect(connRefused.timedOut).toBe(false);
    }

    const timedOut = await sendToRemoteOrigin(makeSnapshot(), makeReq({ requestDeadlineMs: 25 }), {
      fetchImpl: async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    });
    expect(timedOut.kind).toBe("transport_error");
    if (timedOut.kind === "transport_error") {
      expect(timedOut.timedOut).toBe(true);
      expect(timedOut.preSendConnectFailure).toBe(false);
    }
  });

  test("fails over across same-origin alternate routes on transport errors only, never on 429/401/native", async () => {
    const multiSnap = makeSnapshot({
      url: "https://jp4.via.mt",
      alternateUrls: ["https://jp4.tigon-royal.ts.net"],
    });

    // 1. ECONNREFUSED on primary fails over to alternate route
    const attempts1: string[] = [];
    const failed1: string[] = [];
    const res1 = await sendToRemoteOrigin(multiSnap, makeReq(), {
      onRouteFailure: (_id, routeUrl) => failed1.push(routeUrl),
      fetchImpl: async (url) => {
        attempts1.push(url);
        if (url.startsWith("https://jp4.via.mt")) {
          const err = new Error("connect refused") as NodeJS.ErrnoException;
          err.code = "ECONNREFUSED";
          throw err;
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    expect(res1.kind).toBe("response");
    expect(attempts1).toEqual([
      "https://jp4.via.mt/v1/chat/completions",
      "https://jp4.tigon-royal.ts.net/v1/chat/completions",
    ]);
    expect(failed1).toEqual(["https://jp4.via.mt"]);
    expect(res1.metrics.routeUrl).toBe("https://jp4.tigon-royal.ts.net");

    // 2. Unmarked proxy 413 and Cloudflare 522 fail over to alternate route
    for (const status of [413, 522]) {
      const seen: string[] = [];
      const res = await sendToRemoteOrigin(multiSnap, makeReq(), {
        fetchImpl: async (url) => {
          seen.push(url);
          if (url.startsWith("https://jp4.via.mt")) {
            return new Response("proxy limit", { status });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      });
      expect(res.kind).toBe("response");
      expect(seen).toHaveLength(2);
      expect(res.metrics.routeUrl).toBe("https://jp4.tigon-royal.ts.net");
    }

    // 3. 429 and 401 are account/origin errors and MUST NOT retry alternate route on same origin
    for (const status of [429, 401]) {
      const seen: string[] = [];
      const res = await sendToRemoteOrigin(multiSnap, makeReq(), {
        fetchImpl: async (url) => {
          seen.push(url);
          return new Response("account error", { status });
        },
      });
      expect(res.kind).toBe("buffered");
      if (res.kind === "buffered") expect(res.status).toBe(status);
      expect(seen).toEqual(["https://jp4.via.mt/v1/chat/completions"]);
    }

    // 4. Native raw endpoints are strictly single-shot (no route retries even on ECONNREFUSED)
    const nativeSeen: string[] = [];
    const nativeRes = await sendToRemoteOrigin(
      multiSnap,
      makeReq({ path: "/v1/decisions", isConversationalJson: false, isNativeRaw: true }),
      {
        fetchImpl: async (url) => {
          nativeSeen.push(url);
          const err = new Error("connect refused") as NodeJS.ErrnoException;
          err.code = "ECONNREFUSED";
          throw err;
        },
      },
    );
    expect(nativeRes.kind).toBe("transport_error");
    expect(nativeSeen).toEqual(["https://jp4.via.mt/v1/decisions"]);
  });
});

describe("probeRemoteOrigin", () => {
  test("parses /v1/models + capabilities, falls back to /health, flags 401 auth errors, and refuses redirects", async () => {
    const okRes = await probeRemoteOrigin({
      url: "https://jp4.via.mt",
      apiKey: "rk-probe-secret-11112222",
      timeoutMs: 2000,
      fetchImpl: async (url) => {
        expect(url).toBe("https://jp4.via.mt/v1/models");
        return new Response(
          JSON.stringify({
            object: "list",
            data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }],
          }),
          {
            status: 200,
            headers: {
              "x-raven-version": "4.1.0",
              "x-raven-capabilities": "decompress=gzip,deflate,zstd; codec=cas-v1; pre_dispatch=1",
            },
          },
        );
      },
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.models).toHaveLength(1);
      expect(okRes.capabilities.server_version).toBe("4.1.0");
      expect(okRes.capabilities.codecs).toEqual(["cas-v1"]);
    }

    // Fallback to /health when /v1/models omits capability headers
    const fallbackRes = await probeRemoteOrigin({
      url: "https://jp6.via.mt",
      apiKey: "rk-probe-secret-11112222",
      timeoutMs: 2000,
      fetchImpl: async (url) => {
        if (url.endsWith("/v1/models")) {
          return new Response(JSON.stringify({ data: [{ id: "gpt-4o" }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ status: "ok" }), {
          status: 200,
          headers: {
            "x-raven-version": "4.1.0",
            "x-raven-capabilities": "decompress=zstd; pre_dispatch=1",
          },
        });
      },
    });
    expect(fallbackRes.ok).toBe(true);
    if (fallbackRes.ok) expect(fallbackRes.capabilities.decompress).toEqual(["zstd"]);

    const authErr = await probeRemoteOrigin({
      url: "https://jp4.via.mt",
      apiKey: "rk-bad-key",
      timeoutMs: 2000,
      fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
    });
    expect(authErr).toMatchObject({ ok: false, status: 401, isAuthError: true });

    const redirErr = await probeRemoteOrigin({
      url: "https://jp4.via.mt",
      apiKey: "rk-bad-key",
      timeoutMs: 2000,
      fetchImpl: async () =>
        new Response(null, { status: 301, headers: { location: "https://x" } }),
    });
    expect(redirErr).toMatchObject({ ok: false, status: 502, isAuthError: false });
  });

  test("shouldUseProxyForUrl respects scheme and NO_PROXY exclusions", () => {
    expect(shouldUseProxyForUrl("https://jp4.via.mt/v1/chat", {})).toBe(false);
    expect(
      shouldUseProxyForUrl("https://jp4.via.mt/v1/chat", { HTTP_PROXY: "http://127.0.0.1:7890" }),
    ).toBe(false);
    expect(
      shouldUseProxyForUrl("https://jp4.via.mt/v1/chat", { HTTPS_PROXY: "http://127.0.0.1:7890" }),
    ).toBe(true);
    expect(
      shouldUseProxyForUrl("https://jp4.via.mt/v1/chat", {
        HTTPS_PROXY: "http://127.0.0.1:7890",
        NO_PROXY: "localhost,127.0.0.1,.via.mt",
      }),
    ).toBe(false);
    expect(
      shouldUseProxyForUrl("http://127.0.0.1:7024/v1/chat", {
        ALL_PROXY: "http://127.0.0.1:7890",
        no_proxy: "127.0.0.1",
      }),
    ).toBe(false);
    // Port-qualified NO_PROXY entry only exempts matching port; IPv6 literal keeps its segments
    expect(
      shouldUseProxyForUrl("https://origin.example/v1/chat", {
        HTTPS_PROXY: "http://127.0.0.1:7890",
        NO_PROXY: "origin.example:8443",
      }),
    ).toBe(true);
    expect(
      shouldUseProxyForUrl("https://origin.example:8443/v1/chat", {
        HTTPS_PROXY: "http://127.0.0.1:7890",
        NO_PROXY: "origin.example:8443",
      }),
    ).toBe(false);
    expect(
      shouldUseProxyForUrl("http://[::1]:7024/v1/chat", {
        HTTP_PROXY: "http://127.0.0.1:7890",
        NO_PROXY: "[::1]:7024",
      }),
    ).toBe(false);
    expect(
      shouldUseProxyForUrl("http://[::1]:7025/v1/chat", {
        HTTP_PROXY: "http://127.0.0.1:7890",
        NO_PROXY: "[::1]:7024",
      }),
    ).toBe(true);
  });

  test("internal 415 rollback does not renew an expired request deadline", async () => {
    let clock = 1000;
    let calls = 0;
    const res = await sendToRemoteOrigin(
      makeSnapshot(),
      makeReq({ allowRollbackPlaintextRetry: true, requestDeadlineMs: 5000 }),
      {
        now: () => clock,
        fetchImpl: async () => {
          calls++;
          clock += 5000; // First attempt consumed the full 5000 ms deadline
          return new Response("Unsupported Media Type", {
            status: 415,
            headers: { "x-raven-pre-dispatch": "1" },
          });
        },
      },
    );
    expect(calls).toBe(1);
    expect(res.kind).toBe("transport_error");
    if (res.kind === "transport_error") {
      expect(res.timedOut).toBe(true);
      expect(res.preSendConnectFailure).toBe(false);
    }
  });
});
