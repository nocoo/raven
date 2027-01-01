import { describe, expect, test } from "bun:test";
import { parseCapabilitiesHeader } from "../../src/edge/catalog";
import { type EdgeSendSnapshot, emptyCapabilities } from "../../src/edge/types";
import {
  type EdgeOutboundRequest,
  OriginKnownHashCache,
  probeRemoteOrigin,
  sanitizeRemoteErrorBody,
  sendToRemoteOrigin,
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

  test("self-heals on 415 rollback by invoking callback and retrying once in plaintext", async () => {
    const rollbackCalls: Array<[string, number]> = [];
    const encodings: (string | null)[] = [];

    const r = await sendToRemoteOrigin(makeSnapshot({ revision: 3 }), makeReq(), {
      onLegacyRollback: (id, rev) => {
        rollbackCalls.push([id, rev]);
      },
      fetchImpl: async (_url, init) => {
        const hdrs = new Headers(init.headers);
        encodings.push(hdrs.get("content-encoding"));
        if (encodings.length === 1) {
          return new Response("Unsupported Media Type", { status: 415 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    expect(rollbackCalls).toEqual([["jp4", 3]]);
    expect(encodings).toEqual(["zstd", null]);
    expect(r.kind).toBe("response");
    if (r.kind === "response") expect(r.metrics.codec).toBe("none");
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
});
