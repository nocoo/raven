import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { startRequestSink } from "../../src/db/request-sink.ts";
import { initDatabase, type RequestRecord } from "../../src/db/requests.ts";
import { type LogEvent, logEmitter } from "../../src/util/logger.ts";

function makeEvent(
  overrides: Partial<LogEvent> & { data?: Record<string, unknown> } = {},
): LogEvent {
  const { data, ...rest } = overrides;
  return {
    ts: Date.now(),
    level: "info",
    type: "request_end",
    requestId: "req_1",
    msg: "200 gpt-4o 500ms",
    ...rest,
    data: {
      path: "/v1/chat/completions",
      format: "openai",
      model: "gpt-4o",
      resolvedModel: "gpt-4o-2024-08-06",
      stream: false,
      inputTokens: 100,
      outputTokens: 50,
      latencyMs: 500,
      status: "success",
      statusCode: 200,
      upstreamStatus: 200,
      accountName: "default",
      sessionId: "user_abc",
      clientName: "Claude Code",
      clientVersion: "1.2.3",
      ...data,
    },
  };
}

describe("request-sink", () => {
  let db: Database;
  let stopSink: () => void;

  beforeEach(() => {
    db = new Database(":memory:");
    initDatabase(db);
    stopSink = startRequestSink(db);
  });

  afterEach(() => {
    stopSink();
    db.close();
  });

  test("persists full request_end fields including session, cache, apiKeyId, and serverToolsUsed", () => {
    logEmitter.emitLog(
      makeEvent({
        requestId: "req_full",
        data: {
          cacheReadTokens: 8403,
          cacheWriteTokens: 0,
          apiKeyId: "K1DUPKEY",
          serverToolsUsed: true,
          originId: "jp4",
          codec: "cas-v1+zstd",
          plainBytes: 250000,
          wireBytes: 24500,
        },
      }),
    );
    logEmitter.emitLog(
      makeEvent({
        requestId: "req_plain",
        level: "error",
        data: {
          path: "/v1/messages",
          format: "anthropic",
          model: "claude-sonnet-4",
          resolvedModel: "Claude Sonnet 4",
          stream: true,
          status: "error",
          statusCode: 502,
          upstreamStatus: null,
          error: "connection reset",
          accountName: "test-account",
          clientVersion: undefined,
        },
      }),
    );

    const rows = db.query("SELECT * FROM requests ORDER BY id").all() as RequestRecord[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: "req_full",
      path: "/v1/chat/completions",
      client_format: "openai",
      model: "gpt-4o",
      resolved_model: "gpt-4o-2024-08-06",
      input_tokens: 100,
      output_tokens: 50,
      latency_ms: 500,
      status: "success",
      status_code: 200,
      session_id: "user_abc",
      client_name: "Claude Code",
      client_version: "1.2.3",
      cache_read_tokens: 8403,
      cache_write_tokens: 0,
      api_key_id: "K1DUPKEY",
      server_tools_used: 1,
      origin_id: "jp4",
      codec: "cas-v1+zstd",
      plain_bytes: 250000,
      wire_bytes: 24500,
    });
    expect(rows[1]).toMatchObject({
      id: "req_plain",
      client_format: "anthropic",
      resolved_model: "Claude Sonnet 4",
      stream: 1,
      status: "error",
      status_code: 502,
      error_message: "connection reset",
      account_name: "test-account",
      client_version: null,
      cache_read_tokens: null,
      cache_write_tokens: null,
      api_key_id: "",
      server_tools_used: 0,
      origin_id: null,
      codec: null,
      plain_bytes: null,
      wire_bytes: null,
    });
  });

  test("handles minimal data and ignores non-request_end, null requestId, and post-stop events", () => {
    logEmitter.emitLog({
      ts: Date.now(),
      level: "info",
      type: "request_start",
      requestId: "r_s",
      msg: "s",
    });
    logEmitter.emitLog({
      ts: Date.now(),
      level: "error",
      type: "upstream_error",
      requestId: "r_u",
      msg: "e",
    });
    logEmitter.emitLog({ ts: Date.now(), level: "info", type: "system", requestId: null, msg: "" });
    logEmitter.emitLog({
      ts: Date.now(),
      level: "info",
      type: "request_end",
      requestId: null,
      msg: "",
      data: {},
    });
    logEmitter.emitLog({
      ts: Date.now(),
      level: "info",
      type: "request_end",
      requestId: "req_min",
      msg: "",
      data: {},
    });
    stopSink();
    logEmitter.emitLog(makeEvent({ requestId: "req_after_stop" }));

    const rows = db.query("SELECT * FROM requests").all() as RequestRecord[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "req_min", path: "", model: "", status: "unknown" });
  });

  test("logs and swallows DB write errors without throwing", () => {
    db.close();
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => logEmitter.emitLog(makeEvent({ requestId: "req_err" }))).not.toThrow();
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
