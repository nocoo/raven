import { Hono } from "hono";
import { describe, expect, test } from "bun:test";
import {
  type AnalyticsFilterParams,
  buildWhereClause,
  parseAnalyticsFilters,
} from "../../src/db/analytics-filters.ts";
import { KEY_ID_EXPR, PROTOCOL_MODE_EXPR } from "../../src/db/requests.ts";

describe("buildWhereClause", () => {
  test.each<[AnalyticsFilterParams, string, unknown[]]>([
    [{}, "", []],
    [{ model: "claude-3" }, "WHERE model = ?", ["claude-3"]],
    [{ from: 1000, to: 2000 }, "WHERE timestamp >= ? AND timestamp <= ?", [1000, 2000]],
    [{ path: "/v1/messages" }, "WHERE path LIKE ?", ["%/v1/messages%"]],
    [{ stream: true }, "WHERE stream = ?", [1]],
    [{ stream: false }, "WHERE stream = ?", [0]],
    [{ has_error: true }, "WHERE status = 'error'", []],
    [
      { min_latency: 100, max_latency: 5000 },
      "WHERE latency_ms >= ? AND latency_ms <= ?",
      [100, 5000],
    ],
    [{ status: "success" }, "WHERE status = ?", ["success"]],
    [{ status_code: 429 }, "WHERE status_code = ?", [429]],
    [{ stop_reason: "tool_use" }, "WHERE stop_reason = ?", ["tool_use"]],
    [{ routing_path: "translated" }, "WHERE routing_path = ?", ["translated"]],
    [{ key_id: "K1" }, `WHERE ${KEY_ID_EXPR} = ?`, ["K1"]],
    [{ protocol_mode: "native" }, `WHERE ${PROTOCOL_MODE_EXPR} = ?`, ["native"]],
  ])("builds clause for %j", (filters, where, bindings) => {
    expect(buildWhereClause(filters)).toEqual({ where, bindings });
  });

  test("combines all dimension filters with AND", () => {
    const res = buildWhereClause({
      from: 1000,
      to: 2000,
      model: "claude-3",
      resolved_model: "claude-3-opus",
      strategy: "copilot-native",
      upstream: "my-provider",
      account: "default",
      client: "vscode",
      client_version: "1.0.0",
      session: "sess-123",
      status_code: 200,
      stop_reason: "stop",
      routing_path: "native",
    });
    expect(res.where).toMatch(/^WHERE .+ AND /);
    expect(res.bindings).toHaveLength(13);
  });
});

describe("parseAnalyticsFilters", () => {
  function parse(query: string): AnalyticsFilterParams {
    let result: AnalyticsFilterParams = {};
    const app = new Hono();
    app.get("/test", (c) => {
      result = parseAnalyticsFilters(c);
      return c.json(result);
    });
    app.fetch(new Request(`http://localhost/test?${query}`));
    return result;
  }

  test("parses all supported query params and ignores unknown/invalid values", () => {
    expect(parse("")).toEqual({});
    expect(parse("unknown=value&model=claude-3&protocol_mode=native2")).toEqual({
      model: "claude-3",
    });

    expect(
      parse(
        "from=1000&to=2000&model=claude-3&resolved_model=claude-3-opus&strategy=copilot-native&upstream=my-provider&account=default&client=vscode&client_version=1.2.3&session=sess-abc&path=/v1/messages&status=error&status_code=429&stream=true&has_error=true&min_latency=100&max_latency=5000&stop_reason=tool_use&routing_path=native&key_id=K1&protocol_mode=native",
      ),
    ).toEqual({
      from: 1000,
      to: 2000,
      model: "claude-3",
      resolved_model: "claude-3-opus",
      strategy: "copilot-native",
      upstream: "my-provider",
      account: "default",
      client: "vscode",
      client_version: "1.2.3",
      session: "sess-abc",
      path: "/v1/messages",
      status: "error",
      status_code: 429,
      stream: true,
      has_error: true,
      min_latency: 100,
      max_latency: 5000,
      stop_reason: "tool_use",
      routing_path: "native",
      key_id: "K1",
      protocol_mode: "native",
    });
  });

  test("parses boolean aliases and protocol_mode variants", () => {
    expect(parse("stream=1&has_error=1")).toEqual({ stream: true, has_error: true });
    expect(parse("stream=false")).toEqual({ stream: false });
    expect(parse("stream=0")).toEqual({ stream: false });
    expect(parse("protocol_mode=translated").protocol_mode).toBe("translated");
    expect(parse("protocol_mode=unknown").protocol_mode).toBe("unknown");
  });
});
