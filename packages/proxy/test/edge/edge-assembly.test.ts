import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "../../src/app";
import { replaceCopilotCatalog } from "../../src/db/copilot-catalog";
import { createApiKey } from "../../src/db/keys";
import { startRequestSink } from "../../src/db/request-sink";
import { initDatabase } from "../../src/db/requests";
import { initSchema } from "../../src/db/schema";
import { EdgeService } from "../../src/edge/service";
import { EdgeSecretStore } from "../../src/lib/edge-secrets";
import { CasBlobStore } from "../../src/middleware/cas-decode";
import { type LogEvent, logEmitter } from "../../src/util/logger";

let CLIENT_KEY = "";
let REMOTE_KEY = "";

let db: Database;
let tmpDir: string;
let secretStore: EdgeSecretStore;
let stopSink: () => void;

beforeEach(async () => {
  db = new Database(":memory:");
  initDatabase(db);
  initSchema(db);
  CLIENT_KEY = createApiKey(db, "edge-client").key;
  stopSink = startRequestSink(db);
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "raven-edge-asm-"));
  secretStore = new EdgeSecretStore(path.join(tmpDir, "edge_secrets.json"));
});

afterEach(async () => {
  stopSink();
  db.close();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("Raven Edge full HTTP assembly", () => {
  test("routes Edge -> remote Raven with cas-v1+zstd, reuses CAS hashes on turn 2, and records single request_end with audit bytes", async () => {
    const receivedBodies: string[] = [];
    const seenHeaders: Headers[] = [];
    const remoteCasStore = new CasBlobStore();
    const remoteDb = new Database(":memory:");
    initDatabase(remoteDb);
    initSchema(remoteDb);
    REMOTE_KEY = createApiKey(remoteDb, "remote-jp4").key;

    // Real proxy-mode Hono app acting as remote Raven node (with real decompress + cas-decode middleware!)
    const remoteApp = createApp({
      db: remoteDb,
      runtimeMode: "proxy",
      casStore: remoteCasStore,
    });
    const { Hono } = await import("hono");
    const { apiKeyAuth } = await import("../../src/middleware");
    const { hopGuardMiddleware } = await import("../../src/middleware/hop-guard");
    const { decompressMiddleware } = await import("../../src/middleware/decompress");
    const { casDecodeMiddleware } = await import("../../src/middleware/cas-decode");

    const remoteMock = new Hono();
    remoteMock.use("/v1/*", apiKeyAuth({ db: remoteDb, envApiKey: null }));
    remoteMock.use("/v1/*", hopGuardMiddleware("proxy"));
    remoteMock.use("/v1/*", decompressMiddleware());
    remoteMock.use("/v1/*", casDecodeMiddleware({ runtimeMode: "proxy", store: remoteCasStore }));
    remoteMock.get("/v1/models", (c) => {
      c.header("X-Raven-Version", "4.1.0");
      c.header(
        "X-Raven-Capabilities",
        "decompress=gzip,deflate,zstd; codec=cas-v1; pre_dispatch=1",
      );
      return c.json({
        object: "list",
        data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] }],
      });
    });
    remoteMock.post("/v1/chat/completions", async (c) => {
      const text = await c.req.text();
      receivedBodies.push(text);
      return c.json({
        id: "cmpl_remote",
        object: "chat.completion",
        model: "gpt-5.6-sol",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
      });
    });

    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async (url, init) => {
        const parsed = new URL(url);
        seenHeaders.push(new Headers(init.headers));
        return remoteMock.fetch(
          new Request(`http://remote.test${parsed.pathname}${parsed.search}`, init),
        );
      },
    });
    await edgeService.start();
    await edgeService.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      api_key: REMOTE_KEY,
    });
    await edgeService.probeOrigin("jp4");

    const edgeApp = createApp({
      db,
      runtimeMode: "edge",
      edgeService,
    });

    const endEvents: LogEvent[] = [];
    const listener = (ev: LogEvent) => {
      if (ev.type === "request_end") endEvents.push(ev);
    };
    logEmitter.on("log", listener);

    try {
      const bigSys = "Consistent system instructions. ".repeat(1000);
      const turn1Body = JSON.stringify({
        model: "gpt-5.6-sol",
        messages: [
          { role: "system", content: bigSys },
          { role: "user", content: "Turn 1 context ".repeat(400) },
        ],
      });
      const res1 = await edgeApp.request("/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${CLIENT_KEY}`,
          "Content-Type": "application/json",
          "Session-Id": "sess-cas-1",
        },
        body: turn1Body,
      });
      expect(res1.status).toBe(200);
      expect(receivedBodies[0]).toBe(turn1Body);

      const turn2Body = JSON.stringify({
        model: "gpt-5.6-sol",
        messages: [
          { role: "system", content: bigSys },
          { role: "user", content: "Turn 1 context ".repeat(400) },
          { role: "user", content: "Turn 2 follow-up" },
        ],
      });
      const res2 = await edgeApp.request("/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${CLIENT_KEY}`,
          "Content-Type": "application/json",
          "Session-Id": "sess-cas-1",
        },
        body: turn2Body,
      });
      expect(res2.status).toBe(200);
      expect(receivedBodies[1]).toBe(turn2Body);

      // Verify exactly 2 terminal logs & audit columns saved in SQLite
      expect(endEvents).toHaveLength(2);
      const rows = db
        .query(
          "SELECT origin_id, codec, plain_bytes, wire_bytes FROM requests ORDER BY timestamp ASC",
        )
        .all() as Array<{
        origin_id: string | null;
        codec: string | null;
        plain_bytes: number | null;
        wire_bytes: number | null;
      }>;
      expect(rows).toHaveLength(2);
      expect(rows[0]?.origin_id).toBe("jp4");
      expect(rows[0]?.codec).toBe("cas-v1+zstd");
      expect(rows[0]?.wire_bytes).toBeLessThan(rows[0]?.plain_bytes ?? 0);
      expect(rows[1]?.wire_bytes).toBeLessThan(rows[0]?.wire_bytes ?? 0);

      // Compression stats reflect CAS reuse on turn 2
      const stats = edgeService.getCompressionStats();
      expect(stats.cas_reused_refs).toBeGreaterThan(0);
      expect(stats.saved_pct).toBeGreaterThan(80);
    } finally {
      logEmitter.off("log", listener);
      edgeService.stop();
      remoteDb.close();
      // Keep remoteApp referenced to ensure full factory compiles cleanly
      expect(remoteApp).toBeDefined();
    }
  });

  test("enforces pre-dispatch failover vs unmarked 504 no-replay, Gemini pre-connect-only, and native single-shot", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    let jp4Behavior: "conn_refused" | "pre_dispatch_503" | "unmarked_504" | "ok" =
      "pre_dispatch_503";

    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async (url, init) => {
        if (url.endsWith("/v1/models")) {
          return new Response(
            JSON.stringify({
              data: [
                { id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] },
                { id: "decide-v1", supported_endpoints: ["/v1/decisions"] },
              ],
            }),
            {
              status: 200,
              headers: {
                "x-raven-version": "4.1.0",
                "x-raven-capabilities": "decompress=zstd; codec=cas-v1; pre_dispatch=1",
              },
            },
          );
        }
        const rawBody =
          init.body instanceof Uint8Array
            ? new TextDecoder().decode(
                new Headers(init.headers).get("content-encoding") === "zstd"
                  ? Bun.zstdDecompressSync(init.body)
                  : init.body,
              )
            : "";
        calls.push({ url, body: rawBody });

        if (url.startsWith("https://jp4.via.mt")) {
          if (jp4Behavior === "conn_refused") {
            const err = new Error("Connection refused") as NodeJS.ErrnoException;
            err.code = "ECONNREFUSED";
            throw err;
          }
          if (jp4Behavior === "pre_dispatch_503") {
            return new Response(JSON.stringify({ error: { message: "overloaded" } }), {
              status: 503,
              headers: { "x-raven-pre-dispatch": "1", "content-type": "application/json" },
            });
          }
          if (jp4Behavior === "unmarked_504") {
            return new Response(JSON.stringify({ error: { message: "gateway timeout" } }), {
              status: 504,
              headers: { "content-type": "application/json" },
            });
          }
        }
        return new Response(JSON.stringify({ ok: true, from: new URL(url).host }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    await edgeService.start();
    await edgeService.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      api_key: "rk-jp4-11112222",
    });
    await edgeService.addOrigin({
      id: "jp6",
      name: "JP6",
      url: "https://jp6.via.mt",
      api_key: "rk-jp6-33334444",
    });
    await edgeService.probeOrigin("jp4");
    await edgeService.probeOrigin("jp6");
    await edgeService.updateConfig({ strategy: "order", origin_order: ["jp4", "jp6"] });
    await edgeService.createGroup({ id: "coding", name: "Coding", models: ["gpt-5.6-sol"] });

    const edgeApp = createApp({ db, runtimeMode: "edge", edgeService });

    try {
      // 1. Pre-dispatch 503 fails over from jp4 -> jp6 and substitutes group/coding -> gpt-5.6-sol
      calls.length = 0;
      jp4Behavior = "pre_dispatch_503";
      const r1 = await edgeApp.request("/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "group/coding",
          messages: [{ role: "user", content: "hi" }],
        }),
      });
      expect(r1.status).toBe(200);
      expect(await r1.json()).toEqual({ ok: true, from: "jp6.via.mt" });
      expect(calls).toHaveLength(2);
      expect(JSON.parse(calls[1]?.body ?? "{}").model).toBe("gpt-5.6-sol");

      // 2. Unmarked 504 MUST NOT replay to jp6
      await edgeService.resetOrigin("jp4");
      calls.length = 0;
      jp4Behavior = "unmarked_504";
      const r2 = await edgeApp.request("/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-5.6-sol", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(r2.status).toBe(504);
      expect(calls).toHaveLength(1);

      // 3. Gemini MUST NOT replay on HTTP 503 even with X-Raven-Pre-Dispatch: 1, but DOES rewrite group path
      await edgeService.resetOrigin("jp4");
      calls.length = 0;
      jp4Behavior = "pre_dispatch_503";
      const rGemNoReplay = await edgeApp.request("/v1beta/models/group/coding:generateContent", {
        method: "POST",
        headers: { "x-goog-api-key": CLIENT_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hello" }] }] }),
      });
      expect(rGemNoReplay.status).toBe(503);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe("https://jp4.via.mt/v1beta/models/gpt-5.6-sol:generateContent");

      // 4. Gemini DOES fail over on pre-connect ECONNREFUSED
      await edgeService.resetOrigin("jp4");
      calls.length = 0;
      jp4Behavior = "conn_refused";
      const rGemFailover = await edgeApp.request("/v1beta/models/group/coding:generateContent", {
        method: "POST",
        headers: { "x-goog-api-key": CLIENT_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hello" }] }] }),
      });
      expect(rGemFailover.status).toBe(200);
      expect(calls).toHaveLength(2);
      expect(calls[1]?.url).toBe("https://jp6.via.mt/v1beta/models/gpt-5.6-sol:generateContent");

      // 5. Native endpoint rejects group/* with 400 and never replays on 503
      const rNativeGroup = await edgeApp.request("/v1/decisions", {
        method: "POST",
        headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "group/coding",
          input: "x",
          questions: [{ name: "q1", type: "boolean" }],
        }),
      });
      expect(rNativeGroup.status).toBe(400);

      await edgeService.resetOrigin("jp4");
      calls.length = 0;
      jp4Behavior = "pre_dispatch_503";
      const rNativeSingle = await edgeApp.request("/v1/decisions", {
        method: "POST",
        headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "decide-v1",
          input: "x",
          questions: [{ name: "q1", type: "boolean" }],
        }),
      });
      expect(rNativeSingle.status).toBe(503);
      expect(calls).toHaveLength(1);
    } finally {
      edgeService.stop();
    }
  });

  test("streams SSE responses end-to-end, releases inflight on EOF, and lists effective models", async () => {
    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url.endsWith("/v1/models")) {
          return new Response(
            JSON.stringify({
              data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] }],
            }),
            { status: 200 },
          );
        }
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
            controller.enqueue(enc.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    await edgeService.start();
    await edgeService.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      api_key: "rk-jp4-11112222",
    });
    await edgeService.probeOrigin("jp4");
    await edgeService.createGroup({ id: "fast", name: "Fast", models: ["gpt-5.6-sol"] });

    const edgeApp = createApp({ db, runtimeMode: "edge", edgeService });

    try {
      const modelsRes = await edgeApp.request("/v1/models", {
        headers: { Authorization: `Bearer ${CLIENT_KEY}` },
      });
      expect(modelsRes.status).toBe(200);
      const modelsJson = (await modelsRes.json()) as { data: Array<{ id: string }> };
      expect(modelsJson.data.map((m) => m.id)).toEqual(["gpt-5.6-sol", "group/fast"]);

      const gemModelsRes = await edgeApp.request("/v1beta/models", {
        headers: { "x-goog-api-key": CLIENT_KEY },
      });
      expect(gemModelsRes.status).toBe(200);
      const gemModels = (await gemModelsRes.json()) as { models: Array<{ baseModelId: string }> };
      expect(gemModels.models.map((m) => m.baseModelId)).toEqual(["gpt-5.6-sol", "group/fast"]);

      // Legacy origin flagged because /v1/models had no X-Raven-Capabilities
      expect(edgeService.listOrigins()[0]?.legacy_no_compression).toBe(true);

      const sseRes = await edgeApp.request("/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-5.6-sol",
          stream: true,
          messages: [{ role: "user", content: "stream" }],
        }),
      });
      expect(sseRes.status).toBe(200);
      const text = await sseRes.text();
      expect(text).toContain("data: [DONE]");
      expect(edgeService.listOrigins()[0]?.inflight).toBe(0);

      // Local count_tokens returns sentinel 1 when metadata lacks capabilities
      const countRes = await edgeApp.request("/v1/messages/count_tokens", {
        method: "POST",
        headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "group/fast",
          messages: [{ role: "user", content: "hello" }],
        }),
      });
      expect(countRes.status).toBe(200);
      expect(await countRes.json()).toEqual({ input_tokens: 1 });
    } finally {
      edgeService.stop();
    }
  });

  test("hybrid mode prioritizes ready local in-process and logs exactly one request_end", async () => {
    const { state } = await import("../../src/lib/state");
    const origFetch = globalThis.fetch;
    const origToken = state.copilotToken;
    const origAccount = state.accountType;
    let remoteCalled = 0;

    replaceCopilotCatalog(
      db,
      [{ id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] }],
      Date.now(),
    );
    state.copilotToken = "synthetic-local-jwt";
    state.accountType = "individual";
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          id: "cmpl_local_1",
          object: "chat.completion",
          model: "gpt-5.6-sol",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "from local" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "hybrid",
      probeIntervalMs: 0,
      getLocalModels: () => [{ id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] }],
      fetchImpl: async (url) => {
        if (url.endsWith("/v1/models")) {
          return new Response(
            JSON.stringify({
              data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] }],
            }),
            { status: 200, headers: { "x-raven-version": "4.1.0" } },
          );
        }
        if (url.endsWith("/health")) {
          return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
        }
        remoteCalled++;
        return new Response("{}", { status: 200 });
      },
    });
    await edgeService.start();
    edgeService.setLocalState({
      ready: true,
      models: [{ id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] }],
    });
    await edgeService.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      api_key: "rk-jp4-11112222",
    });
    await edgeService.probeOrigin("jp4");
    await edgeService.updateConfig({ strategy: "auto", origin_order: ["jp4", "local"] });

    const edgeApp = createApp({ db, runtimeMode: "hybrid", edgeService });
    const endEvents: LogEvent[] = [];
    const listener = (ev: LogEvent) => {
      if (ev.type === "request_end") endEvents.push(ev);
    };
    logEmitter.on("log", listener);

    try {
      const res = await edgeApp.request("/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-5.6-sol", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(200);
      expect(remoteCalled).toBe(0);
      expect(endEvents).toHaveLength(1);
      expect(endEvents[0]?.data?.originId).toBe("local");
      expect(endEvents[0]?.data?.codec).toBe("in-process");
      const rows = db.query("SELECT origin_id, codec FROM requests").all() as Array<{
        origin_id: string | null;
        codec: string | null;
      }>;
      expect(rows).toEqual([{ origin_id: "local", codec: "in-process" }]);
    } finally {
      logEmitter.off("log", listener);
      edgeService.stop();
      globalThis.fetch = origFetch;
      state.copilotToken = origToken;
      state.accountType = origAccount;
    }
  });

  test("redacts chunked SSE inline errors, flags native 200 refusals, releases inflight on body error, and enforces body limits", async () => {
    const REMOTE_SECRET = "rk-secret-inline-leak-88887777";
    let mode: "sse-err" | "native-refusal" | "body-fail" = "sse-err";

    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url.endsWith("/v1/models")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "gpt-5.6-sol",
                  supported_endpoints: ["/chat/completions", "/v1/decisions"],
                  capabilities: { type: "chat" },
                },
              ],
            }),
            {
              status: 200,
              headers: {
                "x-raven-version": "4.1.0",
                "x-raven-capabilities": "decompress=zstd; pre_dispatch=1",
              },
            },
          );
        }
        if (mode === "sse-err") {
          const enc = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            start(ctrl) {
              ctrl.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
              // Inline error spanning two chunks containing the remote origin secret
              ctrl.enqueue(enc.encode(`event: error\ndata: {"type":"error","message":"leaked `));
              ctrl.enqueue(enc.encode(`${REMOTE_SECRET}"}\n\n`));
              ctrl.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          });
        }
        if (mode === "native-refusal") {
          return new Response(
            JSON.stringify({
              answers: [{ name: "q1", type: "refusal", reason: `blocked ${REMOTE_SECRET}` }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        const badBody = new ReadableStream<Uint8Array>({
          pull() {
            throw new Error("mid-body reset");
          },
        });
        return new Response(badBody, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    await edgeService.start();
    await edgeService.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      api_key: REMOTE_SECRET,
    });
    await edgeService.probeOrigin("jp4");

    const edgeApp = createApp({ db, runtimeMode: "edge", edgeService, maxBodyBytes: 512 });

    // 1. Chunked SSE inline error: redacted, NOT bound to sticky session, logged as error
    mode = "sse-err";
    const sseRes = await edgeApp.request("/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${CLIENT_KEY}`,
        "Content-Type": "application/json",
        "Session-Id": "sess-sse-err",
      },
      body: JSON.stringify({
        model: "gpt-5.6-sol",
        stream: true,
        messages: [{ role: "user", content: "hello" }],
      }),
    });
    const sseText = await sseRes.text();
    expect(sseText).not.toContain(REMOTE_SECRET);
    expect(sseText).toContain("[REDACTED]");
    expect(edgeService.listSessions()).toHaveLength(0);

    // 2. Native HTTP-200 refusal: status 200, redacted, logged as error in SQLite
    await edgeService.resetOrigin("jp4");
    mode = "native-refusal";
    const decRes = await edgeApp.request("/v1/decisions", {
      method: "POST",
      headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-5.6-sol",
        input: "x",
        questions: [{ name: "q1", type: "boolean" }],
      }),
    });
    expect(decRes.status).toBe(200);
    const decText = await decRes.text();
    expect(decText).not.toContain(REMOTE_SECRET);
    expect(decText).toContain("[REDACTED]");
    const decRows = db
      .query("SELECT status, status_code FROM requests WHERE path = '/v1/decisions'")
      .all() as Array<{ status: string; status_code: number }>;
    expect(decRows).toEqual([{ status: "error", status_code: 200 }]);

    // 3. Buffered 2xx body read failure releases inflight cleanly
    mode = "body-fail";
    const bodyFailRes = await edgeApp.request("/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-5.6-sol", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(bodyFailRes.status).toBe(502);
    expect(edgeService.listOrigins()[0]?.inflight).toBe(0);

    // 4. Plain Edge requests & Anthropic count_tokens honor maxBodyBytes (413)
    const oversized = JSON.stringify({
      model: "gpt-5.6-sol",
      messages: [{ role: "user", content: "x".repeat(600) }],
    });
    const ctRes = await edgeApp.request("/v1/messages/count_tokens", {
      method: "POST",
      headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
      body: oversized,
    });
    expect(ctRes.status).toBe(413);
    edgeService.stop();
  });

  test("local pre-dispatch 429 falls over cleanly with one terminal 200 row; failover re-checks eligibility & caps cooling fallback at 1", async () => {
    const { state } = await import("../../src/lib/state");
    const origRateLimit = state.rateLimitSeconds;
    const origLastTs = state.lastRequestTimestamp;
    const origRateWait = state.rateLimitWait;
    const origToken = state.copilotToken;
    const origAccount = state.accountType;
    state.copilotToken = "test-jwt";
    state.accountType = "individual";
    state.rateLimitSeconds = 60;
    state.lastRequestTimestamp = Date.now();
    state.rateLimitWait = false;

    const remoteCalls: string[] = [];
    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "hybrid",
      probeIntervalMs: 0,
      getLocalModels: () => [{ id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] }],
      fetchImpl: async (url) => {
        if (url.endsWith("/v1/models")) {
          return new Response(
            JSON.stringify({
              data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] }],
            }),
            {
              status: 200,
              headers: {
                "x-raven-version": "4.1.0",
                "x-raven-capabilities": "decompress=zstd; pre_dispatch=1",
              },
            },
          );
        }
        remoteCalls.push(url);
        return new Response(
          JSON.stringify({
            id: "cmpl_remote",
            object: "chat.completion",
            model: "gpt-5.6-sol",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "from jp4" },
                finish_reason: "stop",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    await edgeService.start();
    edgeService.setLocalState({
      ready: true,
      models: [{ id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] }],
    });
    await edgeService.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      api_key: "rk-jp4-1111",
    });
    await edgeService.probeOrigin("jp4");

    const edgeApp = createApp({ db, runtimeMode: "hybrid", edgeService });
    try {
      const res = await edgeApp.request("/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-5.6-sol", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("X-Raven-Pre-Dispatch")).toBeNull();
      expect(remoteCalls).toHaveLength(1);
      // Local cooled once, SQLite persisted ONLY the terminal 200 from jp4
      const rows = db.query("SELECT status, status_code, origin_id FROM requests").all() as Array<{
        status: string;
        status_code: number;
        origin_id: string | null;
      }>;
      expect(rows).toEqual([{ status: "success", status_code: 200, origin_id: "jp4" }]);
    } finally {
      state.rateLimitSeconds = origRateLimit;
      state.lastRequestTimestamp = origLastTs;
      state.rateLimitWait = origRateWait;
      state.copilotToken = origToken;
      state.accountType = origAccount;
      edgeService.stop();
    }

    // Cooling fallback cap: with 2 cooling origins and none ready, try strictly 1 origin
    await edgeService.removeOrigin("jp4");
    const coolingTried: string[] = [];
    const coolingSvc = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url.endsWith("/v1/models")) {
          return new Response(
            JSON.stringify({ data: [{ id: "m1", supported_endpoints: ["/chat/completions"] }] }),
            {
              status: 200,
              headers: {
                "x-raven-version": "4.1.0",
                "x-raven-capabilities": "decompress=zstd; pre_dispatch=1",
              },
            },
          );
        }
        coolingTried.push(new URL(url).hostname);
        const err = new Error("Unable to connect") as NodeJS.ErrnoException;
        err.code = "ECONNREFUSED";
        throw err;
      },
    });
    await coolingSvc.start();
    await coolingSvc.addOrigin({
      id: "o1",
      name: "O1",
      url: "https://o1.via.mt",
      api_key: "rk-o1-1111",
    });
    await coolingSvc.addOrigin({
      id: "o2",
      name: "O2",
      url: "https://o2.via.mt",
      api_key: "rk-o2-2222",
    });
    await coolingSvc.probeOrigin("o1");
    await coolingSvc.probeOrigin("o2");
    coolingSvc.recordFailure("o1", { status: 503 });
    coolingSvc.recordFailure("o2", { status: 503 });

    const coolingApp = createApp({ db, runtimeMode: "edge", edgeService: coolingSvc });
    const coolRes = await coolingApp.request("/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "m1", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(coolRes.status).toBe(502);
    expect(coolingTried).toHaveLength(1);
    await coolingSvc.removeOrigin("o1");
    await coolingSvc.removeOrigin("o2");
    coolingSvc.stop();

    // Dynamic failover re-evaluation: rotating B while A is in-flight prevents sending to unverified B
    const dynamicTried: string[] = [];
    let holdProbeForB = false;
    const dynSvc = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url.endsWith("/v1/models")) {
          if (holdProbeForB && url.includes("b-new")) {
            return new Promise<Response>(() => {});
          }
          return new Response(
            JSON.stringify({ data: [{ id: "m1", supported_endpoints: ["/chat/completions"] }] }),
            {
              status: 200,
              headers: {
                "x-raven-version": "4.1.0",
                "x-raven-capabilities": "decompress=zstd; pre_dispatch=1",
              },
            },
          );
        }
        const host = new URL(url).hostname;
        dynamicTried.push(host);
        if (host === "a.via.mt") {
          holdProbeForB = true;
          await dynSvc.updateOrigin("b", {
            url: "https://b-new.via.mt",
            api_key: "rk-b-new-9999",
          });
          return new Response(JSON.stringify({ error: { message: "pre-dispatch 503" } }), {
            status: 503,
            headers: { "x-raven-pre-dispatch": "1" },
          });
        }
        return new Response("{}", { status: 200 });
      },
    });
    await dynSvc.start();
    await dynSvc.addOrigin({ id: "a", name: "A", url: "https://a.via.mt", api_key: "rk-a-1111" });
    await dynSvc.addOrigin({ id: "b", name: "B", url: "https://b.via.mt", api_key: "rk-b-2222" });
    await dynSvc.probeOrigin("a");
    await dynSvc.probeOrigin("b");
    await dynSvc.updateConfig({ strategy: "order", origin_order: ["a", "b"] });

    const dynApp = createApp({ db, runtimeMode: "edge", edgeService: dynSvc });
    const dynRes = await dynApp.request("/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${CLIENT_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "m1", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(dynRes.status).toBe(503);
    expect(dynamicTried).toEqual(["a.via.mt"]);
    dynSvc.stop();
  });

  test("preserves large response.completed with error:null across chunk splits, catches bare-CR & oversized errors, and preserves SSE id/event within 8192 bytes", async () => {
    const SECRET = "rk-sse-r2-secret-55556666";
    let scenario:
      | "large-ok-split"
      | "large-ok-one"
      | "large-ok-spaced-null"
      | "mixed-lf-crlf"
      | "oversized-choices-err"
      | "bare-cr-err"
      | "failed-id-9k"
      | "oversized-late-err" = "large-ok-split";

    const largeCompletedPayload = `event: response.completed\ndata: ${JSON.stringify({
      type: "response.completed",
      response: { id: "resp_1", error: null, output_text: "A".repeat(300 * 1024) },
    })}\n\n`;
    const largeSpacedNullPayload = `event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_2","error": null,"output_text":"${"B".repeat(300 * 1024)}"}}\n\n`;

    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url.endsWith("/v1/models")) {
          return new Response(
            JSON.stringify({
              data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }],
            }),
            {
              status: 200,
              headers: {
                "x-raven-version": "4.1.0",
                "x-raven-capabilities": "decompress=zstd; pre_dispatch=1",
              },
            },
          );
        }
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            if (scenario === "large-ok-one") {
              ctrl.enqueue(enc.encode(largeCompletedPayload));
            } else if (scenario === "large-ok-split") {
              const all = enc.encode(largeCompletedPayload);
              ctrl.enqueue(all.subarray(0, 270 * 1024));
              ctrl.enqueue(all.subarray(270 * 1024));
            } else if (scenario === "large-ok-spaced-null") {
              const all = enc.encode(largeSpacedNullPayload);
              ctrl.enqueue(all.subarray(0, 270 * 1024));
              ctrl.enqueue(all.subarray(270 * 1024));
            } else if (scenario === "mixed-lf-crlf") {
              // Event 1 ends with LF + CRLF blank line split across chunks; Event 2 is JSON error with secret
              ctrl.enqueue(enc.encode('data: {"ok":true}\n\r'));
              ctrl.enqueue(enc.encode(`\ndata: {"error":{"message":"mixed ${SECRET}"}}\n\n`));
            } else if (scenario === "oversized-choices-err") {
              const huge = `data: {"choices":[],"meta":"${"C".repeat(265 * 1024)}","error":{"message":"late ${SECRET}"}}\n\n`;
              const all = enc.encode(huge);
              ctrl.enqueue(all.subarray(0, 260 * 1024));
              ctrl.enqueue(all.subarray(260 * 1024));
            } else if (scenario === "bare-cr-err") {
              ctrl.enqueue(
                enc.encode(
                  `data: {"error":{"message":"first ${SECRET}"}}\r\rdata: {"error":{"message":"second ${SECRET}"}}\r\r`,
                ),
              );
            } else if (scenario === "failed-id-9k") {
              const quoted = `"\\`.repeat(2500);
              ctrl.enqueue(
                enc.encode(
                  `id: evt_42\nevent: response.failed\ndata: ${JSON.stringify({
                    type: "response.failed",
                    error: { message: `leaked ${SECRET} ${quoted}` },
                  })}\n\n`,
                ),
              );
            } else {
              // Unclassifiable > 256 KiB data-only JSON with error placed after byte 265 KiB
              const huge = `data: {"meta":"${"M".repeat(265 * 1024)}","error":{"message":"late ${SECRET}"}}\n\n`;
              const all = enc.encode(huge);
              ctrl.enqueue(all.subarray(0, 260 * 1024));
              ctrl.enqueue(all.subarray(260 * 1024));
            }
            ctrl.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    await edgeService.start();
    await edgeService.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      api_key: SECRET,
    });
    await edgeService.probeOrigin("jp4");

    const edgeApp = createApp({ db, runtimeMode: "edge", edgeService });
    const reqInit = (sess: string) => ({
      method: "POST",
      headers: {
        Authorization: `Bearer ${CLIENT_KEY}`,
        "Content-Type": "application/json",
        "Session-Id": sess,
      },
      body: JSON.stringify({ model: "gpt-5.6-sol", stream: true, input: "hello" }),
    });

    // 1. Large 300 KiB response.completed with error:null passes verbatim in both 1 chunk & split chunks
    scenario = "large-ok-one";
    const oneText = await (await edgeApp.request("/v1/responses", reqInit("s1"))).text();
    expect(oneText).toBe(largeCompletedPayload);
    expect(edgeService.listOrigins()[0]?.state).toBe("ready");

    scenario = "large-ok-split";
    const splitText = await (await edgeApp.request("/v1/responses", reqInit("s2"))).text();
    expect(splitText).toBe(largeCompletedPayload);
    expect(edgeService.listOrigins()[0]?.state).toBe("ready");

    // 1b. Large 300 KiB response.completed with spaced `"error": null` passes verbatim too
    scenario = "large-ok-spaced-null";
    const spacedText = await (await edgeApp.request("/v1/responses", reqInit("s2b"))).text();
    expect(spacedText).toBe(largeSpacedNullPayload);
    expect(edgeService.listOrigins()[0]?.state).toBe("ready");

    // 1c. Mixed LF + CRLF split across chunks separates events and catches the second error event
    edgeService.clearSessions();
    scenario = "mixed-lf-crlf";
    const mixedText = await (await edgeApp.request("/v1/responses", reqInit("s-mix"))).text();
    expect(mixedText).not.toContain(SECRET);
    expect(mixedText).toContain("[REDACTED]");
    expect(edgeService.listSessions()).toHaveLength(0);

    // 1d. Oversized data-only JSON with choices:[] + late error applies overflow policy
    await edgeService.resetOrigin("jp4");
    edgeService.clearSessions();
    scenario = "oversized-choices-err";
    const choicesErrText = await (await edgeApp.request("/v1/responses", reqInit("s-ch"))).text();
    expect(choicesErrText).not.toContain(SECRET);
    expect(choicesErrText).toContain("oversized error response");
    expect(edgeService.listSessions()).toHaveLength(0);
    await edgeService.resetOrigin("jp4");

    // 2. Bare CR SSE error frames are redacted & never establish sticky sessions
    edgeService.clearSessions();
    scenario = "bare-cr-err";
    const crText = await (await edgeApp.request("/v1/responses", reqInit("s-cr"))).text();
    expect(crText).not.toContain(SECRET);
    expect(crText).toContain("[REDACTED]");
    expect(edgeService.listSessions()).toHaveLength(0);

    // 3. response.failed > 8 KiB with quotes preserves id: evt_42, event: response.failed, and <= 8192 bytes
    await edgeService.resetOrigin("jp4");
    scenario = "failed-id-9k";
    const failedText = await (await edgeApp.request("/v1/responses", reqInit("s-fail"))).text();
    expect(failedText).toContain("id: evt_42\n");
    expect(failedText).toContain("event: response.failed\n");
    expect(failedText).not.toContain(SECRET);
    expect(Buffer.byteLength(failedText, "utf8")).toBeLessThanOrEqual(8192);

    // 4. Oversized (> 256 KiB) unclassifiable frame with late error never leaks secret or binds sticky
    await edgeService.resetOrigin("jp4");
    edgeService.clearSessions();
    scenario = "oversized-late-err";
    const lateText = await (await edgeApp.request("/v1/responses", reqInit("s-late"))).text();
    expect(lateText).not.toContain(SECRET);
    expect(lateText).toContain("oversized error response");
    expect(edgeService.listSessions()).toHaveLength(0);
    edgeService.stop();
  });

  test("records usage tokens for streaming and buffered Edge requests and distinguishes sticky session_id", async () => {
    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async (url, init) => {
        if (url.endsWith("/v1/models")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "gpt-5.6-sol",
                  supported_endpoints: ["/chat/completions", "/v1/messages"],
                },
              ],
            }),
            { status: 200 },
          );
        }
        const bodyText =
          typeof init?.body === "string"
            ? init.body
            : new TextDecoder().decode(init?.body as Uint8Array);
        const parsed = JSON.parse(bodyText) as { stream?: boolean };
        if (url.endsWith("/v1/messages")) {
          const enc = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                enc.encode(
                  'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":75,"cache_read_input_tokens":300,"cache_creation_input_tokens":40}}}\n\n',
                ),
              );
              controller.enqueue(
                enc.encode(
                  'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":25}}\n\n',
                ),
              );
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          });
        }
        if (parsed.stream) {
          const enc = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'));
              controller.enqueue(
                enc.encode(
                  'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":55,"prompt_tokens_details":{"cached_tokens":750}}}\n\n',
                ),
              );
              controller.enqueue(enc.encode("data: [DONE]\n\n"));
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          });
        }
        return new Response(
          JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion",
            model: "gpt-5.6-sol",
            choices: [{ index: 0, message: { role: "assistant", content: "hi" } }],
            usage: {
              prompt_tokens: 400,
              completion_tokens: 30,
              prompt_tokens_details: { cached_tokens: 150 },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    await edgeService.start();
    await edgeService.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      api_key: "rk-jp4-11112222",
    });
    await edgeService.probeOrigin("jp4");

    const edgeApp = createApp({ db, runtimeMode: "edge", edgeService });
    try {
      // 1. Streaming OpenAI Chat with Session-Id A (no explicit user -> sticky session_id)
      const s1 = await edgeApp.request("/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${CLIENT_KEY}`,
          "Content-Type": "application/json",
          "User-Agent": "pi/1.12.0",
          "Session-Id": "sess-alpha",
        },
        body: JSON.stringify({
          model: "gpt-5.6-sol",
          stream: true,
          messages: [{ role: "user", content: "alpha" }],
        }),
      });
      expect(s1.status).toBe(200);
      await s1.text();

      // 2. Buffered OpenAI Chat with Session-Id B (distinct sticky session_id)
      const s2 = await edgeApp.request("/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${CLIENT_KEY}`,
          "Content-Type": "application/json",
          "User-Agent": "pi/1.12.0",
          "Session-Id": "sess-beta",
        },
        body: JSON.stringify({
          model: "gpt-5.6-sol",
          stream: false,
          messages: [{ role: "user", content: "beta" }],
        }),
      });
      expect(s2.status).toBe(200);
      await s2.json();

      // 3. Streaming Anthropic Messages with explicit metadata.user_id (preserved verbatim)
      const s3 = await edgeApp.request("/v1/messages", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${CLIENT_KEY}`,
          "Content-Type": "application/json",
          "User-Agent": "claude-code/2.0",
        },
        body: JSON.stringify({
          model: "gpt-5.6-sol",
          stream: true,
          max_tokens: 64,
          metadata: { user_id: "user_explicit_session_42" },
          messages: [{ role: "user", content: "gamma" }],
        }),
      });
      expect(s3.status).toBe(200);
      await s3.text();

      const rows = db
        .query(
          "SELECT session_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens FROM requests ORDER BY timestamp ASC",
        )
        .all() as Array<{
        session_id: string;
        input_tokens: number | null;
        output_tokens: number | null;
        cache_read_tokens: number | null;
        cache_write_tokens: number | null;
      }>;
      expect(rows).toHaveLength(3);

      expect(rows[0]).toMatchObject({
        input_tokens: 250,
        output_tokens: 55,
        cache_read_tokens: 750,
        cache_write_tokens: null,
      });
      expect(rows[1]).toMatchObject({
        input_tokens: 250,
        output_tokens: 30,
        cache_read_tokens: 150,
        cache_write_tokens: null,
      });
      expect(rows[2]).toMatchObject({
        session_id: "user_explicit_session_42",
        input_tokens: 75,
        output_tokens: 25,
        cache_read_tokens: 300,
        cache_write_tokens: 40,
      });

      const hashes = new Set(edgeService.listSessions().map((s) => s.key_hash));
      expect(rows[0]?.session_id).toMatch(/^pi\/1\.12\.0::[a-f0-9]{12}$/);
      expect(rows[1]?.session_id).toMatch(/^pi\/1\.12\.0::[a-f0-9]{12}$/);
      expect(rows[0]?.session_id).not.toBe(rows[1]?.session_id);
      expect(hashes.has(rows[0]!.session_id.split("::")[1]!)).toBe(true);
      expect(hashes.has(rows[1]!.session_id.split("::")[1]!)).toBe(true);
    } finally {
      edgeService.stop();
    }
  });

  test("same-origin route failover reuses CAS cache with zero cold start when primary route hits proxy 413", async () => {
    const remoteCasStore = new CasBlobStore();
    const remoteDb = new Database(":memory:");
    initDatabase(remoteDb);
    initSchema(remoteDb);
    const remoteKey = createApiKey(remoteDb, "remote-jp4-multi").key;

    const { Hono } = await import("hono");
    const { apiKeyAuth } = await import("../../src/middleware");
    const { hopGuardMiddleware } = await import("../../src/middleware/hop-guard");
    const { decompressMiddleware } = await import("../../src/middleware/decompress");
    const { casDecodeMiddleware } = await import("../../src/middleware/cas-decode");

    const remoteMock = new Hono();
    remoteMock.use("/v1/*", apiKeyAuth({ db: remoteDb, envApiKey: null }));
    remoteMock.use("/v1/*", hopGuardMiddleware("proxy"));
    remoteMock.use("/v1/*", decompressMiddleware());
    remoteMock.use("/v1/*", casDecodeMiddleware({ runtimeMode: "proxy", store: remoteCasStore }));
    remoteMock.get("/v1/models", (c) => {
      c.header("X-Raven-Version", "4.1.3");
      c.header(
        "X-Raven-Capabilities",
        "decompress=gzip,deflate,zstd; codec=cas-v1; pre_dispatch=1",
      );
      return c.json({
        object: "list",
        data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/chat/completions"] }],
      });
    });
    remoteMock.post("/v1/chat/completions", async (c) => {
      await c.req.text();
      return c.json({
        id: "cmpl_multi_route",
        object: "chat.completion",
        model: "gpt-5.6-sol",
        choices: [{ index: 0, message: { role: "assistant", content: "ok" } }],
      });
    });

    let failPrimary413 = false;
    const hitHosts: string[] = [];
    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async (url, init) => {
        const parsed = new URL(url);
        if (parsed.pathname === "/v1/chat/completions") {
          hitHosts.push(parsed.host);
          if (failPrimary413 && parsed.host === "jp4.via.mt") {
            return new Response("Payload Too Large (Cloudflare)", { status: 413 });
          }
        }
        return remoteMock.fetch(
          new Request(`http://remote.test${parsed.pathname}${parsed.search}`, init),
        );
      },
    });
    await edgeService.start();
    await edgeService.addOrigin({
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      alt_urls: ["https://jp4.tigon-royal.ts.net"],
      api_key: remoteKey,
    });
    await edgeService.probeOrigin("jp4");

    const edgeApp = createApp({ db, runtimeMode: "edge", edgeService });
    const endEvents: LogEvent[] = [];
    const sysEvents: LogEvent[] = [];
    const listener = (ev: LogEvent) => {
      if (ev.type === "request_end") endEvents.push(ev);
      if (ev.type === "system") sysEvents.push(ev);
    };
    logEmitter.on("log", listener);
    try {
      const bigSys = "Consistent system instructions for multi-route CAS test. ".repeat(400);
      const res1 = await edgeApp.request("/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${CLIENT_KEY}`,
          "Content-Type": "application/json",
          "Session-Id": "sess-multi-route",
        },
        body: JSON.stringify({
          model: "gpt-5.6-sol",
          messages: [
            { role: "system", content: bigSys },
            { role: "user", content: "Turn 1" },
          ],
        }),
      });
      expect(res1.status).toBe(200);
      const firstHost = hitHosts[0];
      expect(firstHost).toBe("jp4.via.mt");

      // Turn 2: primary route returns proxy 413 -> falls over to Tailscale route on same origin & reuses CAS
      failPrimary413 = true;
      const res2 = await edgeApp.request("/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${CLIENT_KEY}`,
          "Content-Type": "application/json",
          "Session-Id": "sess-multi-route",
        },
        body: JSON.stringify({
          model: "gpt-5.6-sol",
          messages: [
            { role: "system", content: bigSys },
            { role: "user", content: "Turn 1" },
            { role: "assistant", content: "ok" },
            { role: "user", content: "Turn 2" },
          ],
        }),
      });
      expect(res2.status).toBe(200);
      expect(hitHosts).toEqual(["jp4.via.mt", "jp4.via.mt", "jp4.tigon-royal.ts.net"]);

      // Origin remains ready with active_url switched to backup, and Turn 2 reused Turn 1's CAS blob
      const origin = edgeService.listOrigins()[0];
      expect(origin?.state).toBe("ready");
      expect(origin?.active_url).toBe("https://jp4.tigon-royal.ts.net");
      expect(origin?.routes?.find((r) => r.url === "https://jp4.via.mt")?.state).toBe("cooling");
      expect(edgeService.getCompressionStats().cas_reused_refs).toBeGreaterThan(0);

      // Per-request logs carry routeHost and system logs record route failover
      expect(endEvents.map((e) => e.data?.routeHost)).toEqual([
        "jp4.via.mt",
        "jp4.tigon-royal.ts.net",
      ]);
      expect(
        sysEvents.some(
          (e) =>
            e.level === "warn" &&
            e.msg.includes("Edge jp4 route failover: jp4.via.mt -> jp4.tigon-royal.ts.net"),
        ),
      ).toBe(true);
    } finally {
      logEmitter.off("log", listener);
      edgeService.stop();
      remoteDb.close();
    }
  });
});
