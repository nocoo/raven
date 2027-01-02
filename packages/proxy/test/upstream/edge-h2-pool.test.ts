import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http2 from "node:http2";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { emptyCapabilities } from "../../src/edge/types";
import { probeRemoteOrigin, sendToRemoteOrigin } from "../../src/upstream/edge-client";
import { EdgeHttp2Pool } from "../../src/upstream/edge-h2-pool";

let tmpDir: string;
let key: Buffer;
let cert: Buffer;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "raven-h2-test-"));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      path.join(tmpDir, "key.pem"),
      "-out",
      path.join(tmpDir, "cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  key = fs.readFileSync(path.join(tmpDir, "key.pem"));
  cert = fs.readFileSync(path.join(tmpDir, "cert.pem"));
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("EdgeHttp2Pool", () => {
  test("multiplexes concurrent requests, decompresses gzip, streams SSE, and shares session across probe + send", async () => {
    let sessionCount = 0;
    let streamCount = 0;
    let sawForbiddenHeader = false;
    const srv = http2.createSecureServer({ key, cert });
    srv.on("session", () => {
      sessionCount++;
    });
    srv.on("stream", (stream: http2.ServerHttp2Stream, headers) => {
      streamCount++;
      if (headers.connection || headers["keep-alive"]) sawForbiddenHeader = true;
      const reqPath = String(headers[":path"] ?? "/");
      const chunks: Buffer[] = [];
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("end", () => {
        if (reqPath === "/v1/models") {
          stream.respond({
            ":status": 200,
            "content-type": "application/json",
            "x-raven-version": "4.1.1",
            "x-raven-capabilities": "decompress=gzip,deflate,zstd; codec=cas-v1; pre_dispatch=1",
          });
          stream.end(JSON.stringify({ data: [{ id: "gpt-5.6-luna" }] }));
          return;
        }
        if (reqPath === "/gzip") {
          stream.respond({
            ":status": 200,
            "content-type": "application/json",
            "content-encoding": "gzip",
          });
          stream.end(gzipSync(JSON.stringify({ ok: true, size: Buffer.concat(chunks).length })));
          return;
        }
        if (reqPath === "/sse") {
          stream.respond({ ":status": 200, "content-type": "text/event-stream" });
          stream.write('data: {"n":1}\n\n');
          setTimeout(() => {
            if (!stream.destroyed) {
              stream.write('data: {"n":2}\n\n');
              stream.end();
            }
          }, 15);
          return;
        }
        if (reqPath === "/no-content") {
          stream.respond({ ":status": 204 });
          stream.end();
          return;
        }
        stream.respond({ ":status": 200, "content-type": "application/json" });
        stream.end(JSON.stringify({ echoed: Buffer.concat(chunks).toString("utf8") }));
      });
    });

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as { port: number }).port;
    const baseUrl = `https://127.0.0.1:${port}`;
    const pingSamples: Array<{ origin: string; ok: boolean; rttMs?: number }> = [];
    const pool = new EdgeHttp2Pool({
      rejectUnauthorized: false,
      pingIntervalMs: 40,
      pingTimeoutMs: 1000,
      idleCloseMs: 60_000,
    });
    const unsubPing = pool.subscribePing((origin, sample) => {
      pingSamples.push({ origin, ...sample });
    });

    try {
      // 1. Probe pre-warms the H2 session
      const probe = await probeRemoteOrigin({
        url: baseUrl,
        apiKey: "rk-test-1234",
        timeoutMs: 5000,
        h2Pool: pool,
      });
      expect(probe.ok).toBe(true);
      expect(pool.activeSessionCount).toBe(1);
      expect(sessionCount).toBe(1);

      // Wait briefly so at least one keepalive PING succeeds without retiring the session
      await Bun.sleep(60);
      expect(pool.activeSessionCount).toBe(1);
      expect(pingSamples.length).toBeGreaterThanOrEqual(1);
      expect(pingSamples[0]?.ok).toBe(true);
      expect(pingSamples[0]?.rttMs).toBeGreaterThanOrEqual(1);
      unsubPing();

      // 2. Concurrent requests multiplex over the SAME single H2 session
      const [rGzip, rSse, r204, rSend] = await Promise.all([
        pool.request({
          url: `${baseUrl}/gzip`,
          method: "POST",
          headers: new Headers({
            "content-type": "application/json",
            connection: "keep-alive",
          }),
          body: new TextEncoder().encode("payload-123"),
          connectTimeoutMs: 3000,
          deadlineMs: 5000,
        }),
        pool.request({
          url: `${baseUrl}/sse`,
          method: "POST",
          headers: new Headers({ "content-type": "application/json" }),
          body: new Uint8Array(0),
          connectTimeoutMs: 3000,
          deadlineMs: 5000,
        }),
        pool.request({
          url: `${baseUrl}/no-content`,
          method: "GET",
          headers: new Headers(),
          connectTimeoutMs: 3000,
          deadlineMs: 5000,
        }),
        sendToRemoteOrigin(
          {
            originId: "jp4",
            revision: 1,
            url: baseUrl,
            apiKey: "rk-test-1234",
            capabilities: emptyCapabilities(),
          },
          {
            path: "/v1/chat/completions",
            method: "POST",
            plainBody: new TextEncoder().encode('{"hello":"world"}'),
            contentType: "application/json",
            accept: "application/json",
            anthropicVersion: null,
            anthropicBeta: null,
            inboundHop: 0,
            isStream: false,
            isConversationalJson: true,
            isNativeRaw: false,
            compressionMode: "off",
            requestDeadlineMs: 5000,
          },
          { h2Pool: pool },
        ),
      ]);

      expect(rGzip.ok).toBe(true);
      if (rGzip.ok) {
        expect(await rGzip.response.json()).toEqual({ ok: true, size: 11 });
        rGzip.handle.release();
      }

      expect(rSse.ok).toBe(true);
      if (rSse.ok) {
        expect(await rSse.response.text()).toBe('data: {"n":1}\n\ndata: {"n":2}\n\n');
        rSse.handle.release();
      }

      expect(r204.ok).toBe(true);
      if (r204.ok) {
        expect(r204.response.status).toBe(204);
        r204.handle.release();
      }

      expect(rSend.kind).toBe("response");
      if (rSend.kind === "response") {
        expect(await rSend.response.json()).toEqual({ echoed: '{"hello":"world"}' });
        rSend.releaseTransport();
      }

      expect(sawForbiddenHeader).toBe(false);
      expect(sessionCount).toBe(1);
      expect(streamCount).toBe(5);
    } finally {
      pool.closeAll();
      srv.close();
    }
  });

  test("falls back to HTTP/1.1 when server does not support ALPN h2 or URL is plain http", async () => {
    const h1Srv = https.createServer({ key, cert }, (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => h1Srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (h1Srv.address() as { port: number }).port;
    const baseUrl = `https://127.0.0.1:${port}`;
    const pool = new EdgeHttp2Pool({ rejectUnauthorized: false, pingIntervalMs: 0 });

    try {
      // Plain http:// immediately requests fallbackToH1
      const httpRes = await pool.request({
        url: "http://127.0.0.1:7024/health",
        method: "GET",
        headers: new Headers(),
        connectTimeoutMs: 1000,
        deadlineMs: 2000,
      });
      expect(httpRes.ok).toBe(false);
      if (!httpRes.ok) expect(httpRes.fallbackToH1).toBe(true);

      // HTTPS server without h2 ALPN marks h1 fallback and signals fallbackToH1
      const res1 = await pool.request({
        url: `${baseUrl}/test`,
        method: "GET",
        headers: new Headers(),
        connectTimeoutMs: 3000,
        deadlineMs: 5000,
      });
      expect(res1.ok).toBe(false);
      if (!res1.ok) expect(res1.fallbackToH1).toBe(true);
      expect(pool.isH1Fallback(baseUrl)).toBe(true);

      // Second attempt hits cached h1 fallback immediately
      const res2 = await pool.request({
        url: `${baseUrl}/test`,
        method: "GET",
        headers: new Headers(),
        connectTimeoutMs: 3000,
        deadlineMs: 5000,
      });
      expect(res2.ok).toBe(false);
      if (!res2.ok) expect(res2.fallbackToH1).toBe(true);
    } finally {
      pool.closeAll();
      h1Srv.close();
    }
  });

  test("handles deadline timeout, client abort, GOAWAY reconnect, and idle session close", async () => {
    let sessions = 0;
    const srv = http2.createSecureServer({ key, cert });
    srv.on("session", (sess) => {
      sessions++;
      sess.on("stream", (stream: http2.ServerHttp2Stream, headers) => {
        const p = String(headers[":path"] ?? "/");
        if (p === "/hang") {
          return;
        }
        if (p === "/goaway") {
          stream.respond({ ":status": 200 });
          stream.end("bye");
          sess.goaway(0);
          return;
        }
        stream.respond({ ":status": 200 });
        stream.end("ok");
      });
    });

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as { port: number }).port;
    const baseUrl = `https://127.0.0.1:${port}`;
    const pool = new EdgeHttp2Pool({
      rejectUnauthorized: false,
      pingIntervalMs: 30,
      idleCloseMs: 60,
    });

    try {
      // 1. Deadline timeout on hanging stream
      const timedOut = await pool.request({
        url: `${baseUrl}/hang`,
        method: "GET",
        headers: new Headers(),
        connectTimeoutMs: 2000,
        deadlineMs: 40,
      });
      expect(timedOut.ok).toBe(false);
      if (!timedOut.ok) expect(timedOut.timedOut).toBe(true);

      // 2. Client abort cancels in-flight stream
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 20);
      const aborted = await pool.request({
        url: `${baseUrl}/hang`,
        method: "GET",
        headers: new Headers(),
        connectTimeoutMs: 2000,
        deadlineMs: 5000,
        clientSignal: ac.signal,
      });
      expect(aborted.ok).toBe(false);
      if (!aborted.ok) expect(aborted.cancelled).toBe(true);

      // 3. GOAWAY retires old session and next request opens a fresh one
      const goawayRes = await pool.request({
        url: `${baseUrl}/goaway`,
        method: "GET",
        headers: new Headers(),
        connectTimeoutMs: 2000,
        deadlineMs: 5000,
      });
      expect(goawayRes.ok).toBe(true);
      if (goawayRes.ok) {
        expect(await goawayRes.response.text()).toBe("bye");
        goawayRes.handle.release();
      }
      await Bun.sleep(20);
      const afterGoaway = await pool.request({
        url: `${baseUrl}/ok`,
        method: "GET",
        headers: new Headers(),
        connectTimeoutMs: 2000,
        deadlineMs: 5000,
      });
      expect(afterGoaway.ok).toBe(true);
      if (afterGoaway.ok) {
        expect(await afterGoaway.response.text()).toBe("ok");
        afterGoaway.handle.release();
      }
      expect(sessions).toBeGreaterThanOrEqual(2);

      // 4. Idle close reaps quiet session
      await Bun.sleep(110);
      expect(pool.activeSessionCount).toBe(0);
    } finally {
      pool.closeAll();
      srv.close();
    }
  });
});
