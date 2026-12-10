import { describe, expect, test } from "vitest";
import {
  nativeCapabilities,
  type NativeProtocolEvidence,
  nativeProtocolEvidence,
} from "../../src/core/protocol-capabilities";
import { pickStrategy } from "../../src/core/router";
import { upstreamRecord } from "../helpers/routing";

const evidence: NativeProtocolEvidence[] = [
  {
    upstream: "copilot",
    model: "fixture",
    protocol: "responses",
    stream: false,
    tested_at: "2026-09-23T00:00:00Z",
    revision: "a".repeat(40),
    case_id: "fixture.responses.text.json",
  },
];
const provider = upstreamRecord({
  kind: "copilot",
  format: null,
  models: [{ id: "fixture", supported_endpoints: ["/chat/completions"] }],
});

describe("empirical native capabilities", () => {
  test("scopes evidence by model/stream/provider, deduplicates, and integrates with pickStrategy", () => {
    expect(nativeCapabilities(provider, "fixture", false, evidence)).toEqual([
      { protocol: "responses", evidence: evidence[0] },
      { protocol: "openai", evidence: undefined },
    ]);
    expect(nativeCapabilities(provider, "fixture", true, evidence)).toEqual([
      { protocol: "openai", evidence: undefined },
    ]);
    expect(nativeCapabilities(provider, "other", false, evidence)).toEqual([]);
    expect(
      nativeCapabilities(upstreamRecord({ format: "responses" }), "fixture", false, evidence),
    ).toEqual([{ protocol: "responses", evidence: undefined }]);
    expect(
      nativeCapabilities(upstreamRecord({ format: null }), "fixture", false, evidence),
    ).toEqual([]);

    const declared = upstreamRecord({
      kind: "copilot",
      models: [{ id: "fixture", supported_endpoints: ["/responses"] }],
    });
    expect(nativeCapabilities(declared, "fixture", false, evidence)).toHaveLength(1);
    expect(
      nativeCapabilities({ ...provider, models: [] }, "fixture", false, evidence)[0]?.evidence,
    ).toBe(evidence[0]);
    expect(nativeCapabilities(provider, "fixture", true)).toEqual([
      { protocol: "openai", evidence: undefined },
    ]);

    const input = {
      provider,
      model: "fixture",
      requestedModel: "auto",
      protocol: "responses" as const,
      allowConversion: true,
    };
    expect(pickStrategy(input, evidence)).toMatchObject({ kind: "ok", name: "copilot-responses" });
    expect(pickStrategy({ ...input, stream: true }, evidence)).toMatchObject({
      kind: "ok",
      upstreamProtocol: "openai",
    });
    expect(
      pickStrategy({ ...input, stream: true, allowConversion: false }, evidence),
    ).toMatchObject({ kind: "reject", status: 400 });
    expect(pickStrategy({ ...input, protocol: "openai" }, evidence)).toMatchObject({
      kind: "ok",
      upstreamProtocol: "openai",
    });
    expect(pickStrategy({ ...input, protocol: "anthropic" }, evidence)).toMatchObject({
      kind: "ok",
      upstreamProtocol: "responses",
    });
  });

  test("shipped evidence is sanitized, unique, and preserves declared routes", () => {
    const keys = nativeProtocolEvidence.map(
      (e) => `${e.upstream}:${e.model}:${e.protocol}:${e.stream}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
    for (const e of nativeProtocolEvidence) {
      expect(e.upstream).toBe("copilot");
      expect(["openai", "anthropic", "responses"]).toContain(e.protocol);
      expect(e.revision).toMatch(/^[a-f0-9]{40}$/);
      expect(Number.isFinite(Date.parse(e.tested_at))).toBe(true);
      const proto =
        e.protocol === "openai" ? "chat" : e.protocol === "anthropic" ? "messages" : "responses";
      expect(e.case_id).toBe(`${e.model}.${proto}.text.${e.stream ? "sse" : "json"}`);
      expect(Object.keys(e).sort()).toEqual([
        "case_id",
        "model",
        "protocol",
        "revision",
        "stream",
        "tested_at",
        "upstream",
      ]);
    }

    for (const [model, endpoints] of [
      ["gemini-3.8-flash", ["/chat/completions"]],
      ["grok-4.5", ["/responses"]],
      ["gpt-5.6-sol", ["/responses"]],
      ["claude-opus-5.5", ["/chat/completions", "/v1/messages"]],
    ] as const) {
      const copilot = upstreamRecord({
        kind: "copilot",
        format: null,
        models: [{ id: model, supported_endpoints: [...endpoints] }],
      });
      for (const stream of [false, true]) {
        const caps = nativeCapabilities(copilot, model, stream);
        expect(caps).toHaveLength(endpoints.length);
        expect(caps.every((c) => c.evidence)).toBe(true);
        for (const protocol of ["openai", "responses", "anthropic"] as const) {
          const inp = {
            provider: copilot,
            model,
            requestedModel: model,
            stream,
            protocol,
            allowConversion: true,
          };
          expect(pickStrategy(inp)).toEqual(pickStrategy(inp, []));
        }
      }
    }
  });
});
