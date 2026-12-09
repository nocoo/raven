#!/usr/bin/env bun
/**
 * Manual live-proxy smoke CLI (plan by default; --execute sends 1 request/case, stops on first error).
 * Usage: bun run test:live -- [--execute] [--url http://127.0.0.1:7024] [--model auto]
 *        [--protocol chat|messages|responses|gemini|all] [--stream] [--key-file <path>]
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

type Protocol = "chat" | "messages" | "responses" | "gemini";

const { values } = parseArgs({
  args: process.argv.slice(2),
  strict: true,
  allowPositionals: false,
  options: {
    execute: { type: "boolean", default: false },
    stream: { type: "boolean", default: false },
    url: { type: "string", default: "http://127.0.0.1:7024" },
    model: { type: "string", default: "auto" },
    protocol: { type: "string", default: "all" },
    "key-file": { type: "string" },
  },
});

const ALL: Protocol[] = ["chat", "messages", "responses", "gemini"];
const selected: Protocol[] =
  values.protocol === "all"
    ? ALL
    : ALL.includes(values.protocol as Protocol)
      ? [values.protocol as Protocol]
      : (() => {
          throw new Error(`Invalid --protocol: ${values.protocol}`);
        })();

function buildCase(protocol: Protocol, model: string, stream: boolean) {
  const marker = `RAVEN_SMOKE_${protocol.toUpperCase()}`;
  const prompt = `Reply with exactly ${marker}.`;
  if (protocol === "chat") {
    return {
      protocol,
      path: "/v1/chat/completions",
      body: { model, stream, max_tokens: 64, messages: [{ role: "user", content: prompt }] },
    };
  }
  if (protocol === "messages") {
    return {
      protocol,
      path: "/v1/messages",
      body: { model, stream, max_tokens: 64, messages: [{ role: "user", content: prompt }] },
    };
  }
  if (protocol === "responses") {
    return {
      protocol,
      path: "/v1/responses",
      body: { model, stream, input: prompt },
    };
  }
  const suffix = stream ? ":streamGenerateContent?alt=sse" : ":generateContent";
  return {
    protocol,
    path: `/v1beta/models/${encodeURIComponent(model)}${suffix}`,
    body: { contents: [{ role: "user", parts: [{ text: prompt }] }] },
  };
}

const baseUrl = values.url.replace(/\/+$/, "");
const cases = selected.map((p) => buildCase(p, values.model, values.stream));
console.table(
  cases.map((c) => ({
    protocol: c.protocol,
    path: c.path,
    model: values.model,
    stream: values.stream,
  })),
);

if (!values.execute) {
  console.log(
    "Plan only. Re-run with --execute (and RAVEN_API_KEY or --key-file) to send once per case.",
  );
  process.exit(0);
}

const key = (
  values["key-file"] ? readFileSync(values["key-file"], "utf8") : (process.env.RAVEN_API_KEY ?? "")
).trim();
if (!key) {
  console.error("Missing API key: set RAVEN_API_KEY or pass --key-file");
  process.exit(1);
}

for (const item of cases) {
  const t0 = performance.now();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (item.protocol === "messages") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (item.protocol === "gemini") {
    headers["x-goog-api-key"] = key;
  } else {
    headers.authorization = `Bearer ${key}`;
  }
  const res = await fetch(`${baseUrl}${item.path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(item.body),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  const ms = Math.round(performance.now() - t0);
  if (!res.ok) {
    console.error(
      `FAIL ${item.protocol} (${res.status}, ${ms}ms): ${text.slice(0, 400).replaceAll(key, "[REDACTED]")}`,
    );
    process.exit(1);
  }
  console.log(`PASS ${item.protocol} (${res.status}, ${ms}ms, ${text.length} bytes)`);
}
