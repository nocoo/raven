import { describe, expect, test } from "bun:test";
import { type ClientProtocol, declaredProtocols, pickStrategy } from "../../src/core/router";

const protocols: ClientProtocol[] = ["anthropic", "openai", "responses"];

describe("Copilot endpoint and strategy selection", () => {
  test("prefers native endpoints, falls back cleanly across protocols, and resolves Anthropic aliases", () => {
    const allEndpoints = [
      { id: "known", supported_endpoints: ["/responses", "/v1/messages", "/chat/completions"] },
    ];
    for (const protocol of protocols) {
      expect(
        pickStrategy({
          protocol,
          model: "known",
          models: allEndpoints,
        }),
      ).toMatchObject({
        kind: "ok",
        upstreamProtocol: protocol,
      });
    }

    for (const [protocol, endpoints, name, upstreamProtocol] of [
      ["anthropic", ["/responses"], "protocol-converted", "responses"],
      ["openai", ["/responses"], "copilot-chat-via-responses", "responses"],
      ["responses", ["/chat/completions", "/messages"], "protocol-converted", "openai"],
      ["openai", ["/messages"], "protocol-converted", "anthropic"],
      ["anthropic", ["/responses", "/chat/completions"], "copilot-translated", "openai"],
    ] as const) {
      expect(
        pickStrategy({
          protocol,
          model: "known",
          models: [{ id: "known", supported_endpoints: [...endpoints] }],
        }),
      ).toMatchObject({ kind: "ok", name, upstreamProtocol });
    }

    for (const protocol of protocols) {
      expect(
        pickStrategy({
          protocol,
          model: "uncached",
          models: [],
        }),
      ).toMatchObject({
        kind: "ok",
        upstreamProtocol: protocol === "anthropic" ? "openai" : protocol,
        model: "uncached",
      });
    }

    const dated = "claude-sonnet-4-20250514";
    expect(
      pickStrategy({
        protocol: "anthropic",
        model: dated,
        models: [{ id: "claude-sonnet-4", supported_endpoints: ["/v1/messages"] }],
      }),
    ).toMatchObject({
      kind: "ok",
      name: "copilot-native",
      model: "claude-sonnet-4",
    });
  });

  test("parses declaredProtocols and enforces native-only rules for systemone, decisions, and images", () => {
    expect(
      declaredProtocols({
        id: "x",
        supported_endpoints: [
          "/v1/chat/completions",
          "/v1/responses",
          "/messages",
          "/v1/systemone",
          "/v1/decisions",
          "/v1/images/generations",
        ],
      }),
    ).toEqual(["openai", "responses", "anthropic", "systemone", "decisions", "images"]);
    expect(declaredProtocols({ id: "x", supported_endpoints: "invalid" as never })).toEqual([]);
    expect(declaredProtocols(undefined)).toEqual([]);

    for (const [protocol, endpoint, name, model] of [
      ["systemone", "/v1/systemone", "copilot-systemone", "microsoft-decision-1"],
      ["decisions", "/v1/decisions", "copilot-decisions", "gpt-6-luna-decisions"],
      ["images", "/v1/images/generations", "copilot-images", "gpt-image-2.5-flare"],
    ] as const) {
      const models = [{ id: model, supported_endpoints: [endpoint] }];
      const input = { protocol, model, models };
      expect(pickStrategy(input)).toMatchObject({
        kind: "ok",
        name,
        upstreamProtocol: protocol,
        model,
      });
      expect(pickStrategy({ ...input, stream: true })).toMatchObject({
        kind: "reject",
        status: 400,
      });
      expect(pickStrategy({ ...input, models: [] })).toMatchObject({
        kind: "reject",
        status: 503,
      });
      if (protocol === "systemone") {
        for (const p of protocols) {
          expect(pickStrategy({ protocol: p, model, models })).toMatchObject({
            kind: "reject",
            status: 400,
          });
        }
      }
    }

    for (const imageEndpoint of ["/v1/images/generations", "/v1/images/edits"] as const) {
      const other =
        imageEndpoint === "/v1/images/edits" ? "/v1/images/generations" : "/v1/images/edits";
      const model = "gpt-image-2.5-flare";
      const models = [{ id: model, supported_endpoints: [imageEndpoint] }];
      const input = {
        protocol: "images" as const,
        model,
        models,
        imageEndpoint,
      };
      expect(pickStrategy(input)).toMatchObject({
        kind: "ok",
        name: "copilot-images",
        imageEndpoint,
      });
      expect(pickStrategy({ ...input, imageEndpoint: other })).toMatchObject({
        kind: "reject",
        status: 503,
      });
      expect(pickStrategy({ ...input, protocol: "openai" })).toMatchObject({
        kind: "reject",
        status: 400,
      });
    }
  });
});
