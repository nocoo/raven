import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../../src/app";
import type { CatalogModel } from "../../src/core/api-types";
import { replaceCopilotCatalog } from "../../src/db/copilot-catalog";
import { initDatabase } from "../../src/db/requests";
import { initSchema } from "../../src/db/schema";

export const NOW = Date.UTC(2026, 8, 22, 12, 0, 0);

export function dbFixture() {
  const dir = mkdtempSync(join(tmpdir(), "raven-db-"));
  const path = join(dir, "raven.db");
  let db = new Database(path);
  initSchema(db);
  return {
    get db() {
      return db;
    },
    path,
    reopen() {
      db.close();
      db = new Database(path);
      initSchema(db);
      return db;
    },
    close() {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function installTestDb(app: Hono, db: Database) {
  app.use("*", async (c, next) => {
    c.set("db", db);
    await next();
  });
}

export function proxyHarness() {
  const fixture = dbFixture();
  const db = fixture.db;
  initDatabase(db);
  const app = createApp({
    db,
    apiKey: "fixture-client",
    internalKey: "fixture-internal",
  });
  const request = (
    path: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
    token = path.startsWith("/api/") ? "fixture-internal" : "fixture-client",
  ) =>
    app.request(
      path,
      {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { remoteAddress: "127.0.0.1" },
    );
  return {
    get db() {
      return fixture.db;
    },
    path: fixture.path,
    reopen: fixture.reopen,
    close: fixture.close,
    app,
    request,
    copilot(models: CatalogModel[], now = NOW) {
      replaceCopilotCatalog(fixture.db, models, now);
      return models;
    },
  };
}

export function chatResponse(model = "chosen-model", text = "pong") {
  return {
    id: "chat-fixture",
    object: "chat.completion",
    created: 1,
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: text },
        finish_reason: "stop",
        logprobs: null,
      },
    ],
    usage: {
      prompt_tokens: 10,
      completion_tokens: 2,
      total_tokens: 12,
      prompt_tokens_details: { cached_tokens: 4 },
    },
  };
}

export function messageResponse(model = "chosen-model", text = "pong") {
  return {
    id: "msg-fixture",
    type: "message",
    role: "assistant",
    model,
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: 6,
      cache_read_input_tokens: 4,
      cache_creation_input_tokens: 0,
      output_tokens: 2,
    },
  };
}

export function responsesResponse(model = "chosen-model", text = "pong") {
  return {
    id: "resp-fixture",
    object: "response",
    status: "completed",
    created_at: 1,
    model,
    output: [
      {
        id: "msg-fixture",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 10,
      input_tokens_details: { cached_tokens: 4 },
      output_tokens: 2,
      total_tokens: 12,
    },
  };
}

export function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function sseResponse(
  events: unknown[],
  protocol: "openai" | "anthropic" | "responses" = "openai",
) {
  const data = events
    .map((event) =>
      typeof event === "string"
        ? `data: ${event}\n\n`
        : `${protocol === "openai" ? "" : `event: ${(event as { type: string }).type}\n`}data: ${JSON.stringify(event)}\n\n`,
    )
    .join("");
  return new Response(data, { headers: { "Content-Type": "text/event-stream" } });
}

export function generationEvents(
  protocol: "openai" | "anthropic" | "responses",
  model = "chosen-model",
) {
  if (protocol === "anthropic")
    return [
      {
        type: "message_start",
        message: {
          ...messageResponse(model),
          content: [],
          stop_reason: null,
          usage: {
            input_tokens: 6,
            cache_read_input_tokens: 4,
            cache_creation_input_tokens: 0,
            output_tokens: 0,
          },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "pong" } },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 2 },
      },
      { type: "message_stop" },
    ];
  if (protocol === "responses")
    return [
      {
        type: "response.created",
        response: { ...responsesResponse(model), status: "in_progress", output: [] },
      },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: {
          id: "msg-fixture",
          type: "message",
          role: "assistant",
          status: "in_progress",
          content: [],
        },
      },
      {
        type: "response.content_part.added",
        item_id: "msg-fixture",
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] },
      },
      {
        type: "response.output_text.delta",
        item_id: "msg-fixture",
        output_index: 0,
        content_index: 0,
        delta: "pong",
      },
      {
        type: "response.output_text.done",
        item_id: "msg-fixture",
        output_index: 0,
        content_index: 0,
        text: "pong",
      },
      { type: "response.completed", response: responsesResponse(model) },
    ];
  return [
    {
      id: "chat-fixture",
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [{ index: 0, delta: { role: "assistant", content: "pong" }, finish_reason: null }],
    },
    {
      id: "chat-fixture",
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: chatResponse(model).usage,
    },
    "[DONE]",
  ];
}
