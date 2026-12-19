import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { NativeProtocolEvidence } from "../../packages/proxy/src/core/protocol-capabilities";
import { getCopilotCatalog } from "../../packages/proxy/src/db/copilot-catalog";
import { events } from "../../packages/proxy/src/util/sse";
import type { LiveCase } from "./live-proxy-cases";
import {
  assertLiveReply,
  inspectFrames,
  inspectJson,
  type LiveFrame,
  type LiveReply,
  requiresLiveUsage,
  wireObject,
} from "./live-proxy-wire";

export function liveProxyUrl(value: string): string {
  const url = new URL(value);
  assert.ok(
    ["http:", "https:"].includes(url.protocol) &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname),
    "Live tests require a loopback Proxy URL",
  );
  assert.ok(
    !url.username && !url.password && !url.search && !url.hash && url.pathname === "/",
    "Use a Proxy origin without credentials, path, query or fragment",
  );
  return url.origin;
}

export function readLiveKey(path: string): string {
  const stat = statSync(path);
  assert.ok(stat.isFile() && stat.size <= 4096, "Key path must be a small plain-text file");
  assert.equal(stat.mode & 0o077, 0, "Key file must be private (chmod 600)");
  return parseLiveKey(readFileSync(path, "utf8"));
}

export function parseLiveKey(value: string): string {
  const key = value.trim();
  assert.ok(
    Buffer.byteLength(value) <= 4096 && key.length >= 12 && !/\s/.test(key),
    "Supply one raw API key (at most 4096 bytes)",
  );
  return key;
}

export function openLiveDatabase(path: string): Database {
  return new Database(path, { readwrite: true, create: false });
}

export function livePreflight(db: Database, key: string, cases: readonly LiveCase[]) {
  const hash = createHash("sha256").update(key).digest("hex");
  const identity = db
    .query<{ id: string; name: string }, [string]>(
      "SELECT id, name FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL",
    )
    .get(hash);
  assert.ok(identity, "The raw key does not match an active database key");
  const catalogSnapshot = getCopilotCatalog(db);
  const catalog = catalogSnapshot.models.map(wireObject);
  for (const item of cases) {
    const model = catalog.find((entry) => entry.id === item.resolvedModel);
    assert.ok(model, `Model missing from the existing Copilot cache: ${item.resolvedModel}`);
    const expected =
      item.upstreamFormat === "anthropic"
        ? "/v1/messages"
        : item.upstreamFormat === "openai"
          ? "/chat/completions"
          : "/responses";
    assert.ok(
      Array.isArray(model.supported_endpoints) && model.supported_endpoints.includes(expected),
      `Cached endpoints changed for ${item.resolvedModel}; review the expected route`,
    );
  }
  return {
    key: identity,
    catalog: catalog.map((model) => ({
      id: model.id,
      supported_endpoints: model.supported_endpoints,
    })),
    catalog_refreshed_at: catalogSnapshot.last_refreshed_at,
  };
}

interface LiveRequest {
  id: string;
  path: string;
  model: string;
  resolved_model: string | null;
  api_key_id: string;
  client_format: string;
  upstream: string;
  upstream_format: string;
  strategy: string;
  stream: number;
  status: string;
  status_code: number;
  upstream_status: number | null;
  error_message: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
}

export interface LiveTelemetry {
  request: LiveRequest;
}

export function readLiveTelemetry(db: Database, clientName: string): LiveTelemetry | null {
  const rows = db
    .query<LiveRequest, [string]>(
      `SELECT
    id, path, model, resolved_model, api_key_id, client_format, upstream, upstream_format,
    strategy, stream, status, status_code, upstream_status, error_message,
    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
    FROM requests WHERE client_name = ?`,
    )
    .all(clientName);
  assert.ok(rows.length <= 1, "Multiple requests matched one live case correlation ID");
  if (!rows[0]) return null;
  return { request: rows[0] };
}

export function assertLiveTelemetry(item: LiveCase, telemetry: LiveTelemetry, keyId: string): void {
  const { request } = telemetry;
  assert.equal(request.api_key_id, keyId);
  assert.equal(request.path, item.path.split("?")[0]);
  assert.equal(request.model, item.model);
  assert.equal(request.resolved_model, item.resolvedModel);
  assert.equal(request.client_format, item.clientFormat);
  assert.equal(request.upstream, "copilot");
  assert.equal(request.upstream_format, item.upstreamFormat);
  assert.equal(request.strategy, item.strategy);
  assert.equal(request.stream, Number(item.stream));
  assert.equal(request.status, "success");
  assert.equal(request.status_code, 200);
  const buckets = [
    request.input_tokens,
    request.cache_read_tokens,
    request.cache_write_tokens,
    request.output_tokens,
  ];
  assert.ok(
    buckets.every((value) => value === null || (Number.isFinite(value) && value >= 0)),
    "Invalid request token bucket",
  );
  if (requiresLiveUsage(item)) {
    const total = buckets.reduce<number>((sum, value) => sum + (value ?? 0), 0);
    assert.ok(total > 0, "No upstream usage was observed");
  }
}

export interface LiveResult {
  case_id: string;
  status: "not_run" | "running" | "passed" | "failed";
  client_name?: string;
  started_at?: string;
  duration_ms?: number;
  http_status?: number;
  content_type?: string;
  body?: string;
  frames?: LiveFrame[];
  first_event_ms?: number;
  reply?: LiveReply;
  telemetry?: LiveTelemetry | null;
  errors: string[];
}

export async function runLiveCases(input: {
  cases: readonly LiveCase[];
  url: string;
  key: string;
  keyId: string;
  db: Database;
  runId: string;
  checkpoint: (results: readonly LiveResult[]) => void;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}): Promise<LiveResult[]> {
  const url = liveProxyUrl(input.url);
  const fetchImpl = input.fetchImpl ?? fetch;
  const results: LiveResult[] = input.cases.map((item) => ({
    case_id: item.id,
    status: "not_run",
    errors: [],
  }));
  input.checkpoint(results);
  for (const [index, item] of input.cases.entries()) {
    const result = results[index];
    if (!result) continue;
    const started = Date.now();
    const clientName = `RavenLive-${input.runId}-${item.id}`;
    Object.assign(result, {
      status: "running",
      client_name: clientName,
      started_at: new Date(started).toISOString(),
    });
    input.checkpoint(results);
    try {
      const signal = AbortSignal.timeout(input.timeoutMs ?? 120_000);
      const response = await fetchImpl(`${url}${item.path}`, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          "Content-Type": "application/json",
          "User-Agent": clientName,
          ...(item.protocol === "messages"
            ? { "x-api-key": input.key, "anthropic-version": "2023-06-01" }
            : item.protocol === "gemini"
              ? { "x-goog-api-key": input.key }
              : { Authorization: `Bearer ${input.key}` }),
        },
        body: JSON.stringify(item.body),
      });
      result.http_status = response.status;
      result.content_type = response.headers.get("content-type") ?? "";
      const sse = result.content_type.toLowerCase().includes("text/event-stream");
      if (!response.ok || !item.stream || !sse) result.body = await response.text();
      assert.equal(response.status, 200, `Proxy returned HTTP ${response.status}`);
      if (item.stream) {
        assert.ok(sse, "Expected an SSE content type");
        result.frames = [];
        for await (const frame of events(response, signal)) {
          if (!frame.data) continue;
          result.first_event_ms ??= Date.now() - started;
          result.frames.push({ event: frame.event, data: frame.data });
        }
        result.reply = inspectFrames(
          item.protocol,
          result.frames,
          item.clientFormat === item.upstreamFormat,
        );
      } else {
        assert.ok(
          /\bapplication\/(?:json|[^;]+\+json)\b/i.test(result.content_type),
          "Expected a JSON content type",
        );
        assert.ok(result.body !== undefined, "Missing JSON response body");
        result.reply = inspectJson(
          item.protocol,
          JSON.parse(result.body),
          item.protocol === "chat" && item.clientFormat === item.upstreamFormat,
        );
      }
      assertLiveReply(item, result.reply);
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : String(error));
    }
    try {
      for (let read = 0; read < 60; read++) {
        result.telemetry = readLiveTelemetry(input.db, clientName);
        if (result.telemetry) break;
        await delay(50);
      }
      assert.ok(result.telemetry, "No persisted request matched this live case");
      if (!result.errors.length) {
        assertLiveTelemetry(item, result.telemetry, input.keyId);
      }
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : String(error));
    }
    result.duration_ms = Date.now() - started;
    result.status = result.errors.length ? "failed" : "passed";
    input.checkpoint(results);
    if (result.status === "failed") break;
  }
  return results;
}

export function liveNativeEvidence(
  cases: readonly LiveCase[],
  results: readonly LiveResult[],
  revision: string,
): NativeProtocolEvidence[] {
  return results.flatMap((result) => {
    const item = cases.find((entry) => entry.id === result.case_id);
    if (
      !item ||
      result.status !== "passed" ||
      item.kind !== "text" ||
      item.clientFormat !== item.upstreamFormat
    )
      return [];
    assert.ok(
      result.started_at && result.telemetry,
      "Native evidence needs a dated, persisted result",
    );
    assert.equal(result.telemetry.request.client_format, item.clientFormat);
    assert.equal(result.telemetry.request.upstream_format, item.clientFormat);
    assert.match(revision, /^[a-f0-9]{40}$/);
    return [
      {
        upstream: "copilot",
        model: item.resolvedModel,
        protocol: item.upstreamFormat,
        stream: item.stream,
        tested_at: result.started_at,
        revision,
        case_id: item.id,
      },
    ];
  });
}
