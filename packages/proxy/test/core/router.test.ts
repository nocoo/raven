import { describe, expect, test } from "vitest";
import { type ClientProtocol, declaredProtocols, pickStrategy } from "../../src/core/router";
import type { UpstreamFormat } from "../../src/core/routing-types";
import { upstreamRecord } from "../helpers/routing";

const protocols: ClientProtocol[] = ["anthropic", "openai", "responses"];
const formats: UpstreamFormat[] = ["anthropic_messages", "chat_completions", "responses"];
const matrix = [
  ["custom-anthropic", "custom-openai", "protocol-converted"],
  ["protocol-converted", "custom-openai", "protocol-converted"],
  ["protocol-converted", "protocol-converted", "protocol-converted"],
];

describe("endpoint selection after key-bound upstream selection", () => {
  test("maps 3x3 custom protocol/format matrix with conversion ON/OFF and rejects missing format", () => {
    for (const [s, protocol] of protocols.entries()) {
      for (const [t, format] of formats.entries()) {
        const provider = upstreamRecord({ format });
        const input = {
          protocol,
          model: "raw-model",
          requestedModel: "raw-model",
          provider,
          allowConversion: true,
        };
        expect(pickStrategy(input)).toMatchObject({
          kind: "ok",
          name: matrix[s]![t],
          model: "raw-model",
          providerId: provider.id,
        });
        expect(pickStrategy({ ...input, allowConversion: false })).toMatchObject(
          s === t
            ? { kind: "ok" }
            : { kind: "reject", status: 400, errorType: "protocol_mismatch" },
        );
      }
    }
    expect(
      pickStrategy({
        protocol: "openai",
        model: "raw",
        requestedModel: "raw",
        provider: upstreamRecord({ format: null }),
        allowConversion: true,
      }),
    ).toMatchObject({ kind: "reject", status: 503 });
  });

  test("Copilot prefers native endpoints, obeys conversion priorities/OFF, rejects unusable auto, and supports explicit fallback & aliases", () => {
    const allEndpoints = upstreamRecord({
      kind: "copilot",
      format: null,
      models: [
        { id: "known", supported_endpoints: ["/responses", "/v1/messages", "/chat/completions"] },
      ],
    });
    for (const protocol of protocols) {
      expect(
        pickStrategy({
          protocol,
          model: "known",
          requestedModel: "auto",
          provider: allEndpoints,
          allowConversion: false,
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
      const provider = upstreamRecord({
        kind: "copilot",
        format: null,
        models: [{ id: "known", supported_endpoints: [...endpoints] }],
      });
      const input = {
        protocol,
        model: "known",
        requestedModel: "auto",
        provider,
        allowConversion: true,
      };
      expect(pickStrategy(input)).toMatchObject({ kind: "ok", name, upstreamProtocol });
      expect(pickStrategy({ ...input, allowConversion: false })).toMatchObject({
        kind: "reject",
        status: 400,
      });
    }

    for (const models of [
      [],
      [{ id: "different" }],
      [{ id: "known" }],
      [{ id: "known", supported_endpoints: ["/unknown"] }],
    ]) {
      const provider = upstreamRecord({ kind: "copilot", format: null, models: models as never });
      for (const protocol of protocols) {
        expect(
          pickStrategy({
            protocol,
            model: "known",
            requestedModel: "auto",
            provider,
            allowConversion: true,
          }),
        ).toMatchObject({
          kind: "reject",
          status: 503,
        });
      }
    }

    const emptyCopilot = upstreamRecord({ kind: "copilot", format: null });
    for (const protocol of protocols) {
      expect(
        pickStrategy({
          protocol,
          model: "uncached",
          requestedModel: "uncached",
          provider: emptyCopilot,
          allowConversion: false,
        }),
      ).toMatchObject({
        kind: "ok",
        upstreamProtocol: protocol,
        model: "uncached",
      });
      expect(
        pickStrategy({
          protocol,
          model: "uncached",
          requestedModel: "uncached",
          provider: emptyCopilot,
          allowConversion: true,
        }),
      ).toMatchObject({
        kind: "ok",
        upstreamProtocol: protocol === "anthropic" ? "openai" : protocol,
      });
    }

    // Aliases only apply inside Copilot, custom stays exact
    const dated = "claude-sonnet-4-20250514";
    const copilotAlias = upstreamRecord({
      kind: "copilot",
      format: null,
      models: [{ id: "claude-sonnet-4", supported_endpoints: ["/v1/messages"] }],
    });
    expect(
      pickStrategy({
        protocol: "anthropic",
        model: dated,
        requestedModel: dated,
        provider: copilotAlias,
        allowConversion: true,
      }),
    ).toMatchObject({
      kind: "ok",
      name: "copilot-native",
      model: "claude-sonnet-4",
    });
    expect(
      pickStrategy({
        protocol: "anthropic",
        model: dated,
        requestedModel: dated,
        provider: upstreamRecord({ format: "anthropic_messages" }),
        allowConversion: false,
      }),
    ).toMatchObject({ kind: "ok", model: dated });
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
      const provider = upstreamRecord({
        kind: "copilot",
        format: null,
        models: [{ id: model, supported_endpoints: [endpoint] }],
      });
      for (const allowConversion of [false, true]) {
        const input = { protocol, model, requestedModel: model, provider, allowConversion };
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
        expect(pickStrategy({ ...input, provider: { ...provider, models: [] } })).toMatchObject({
          kind: "reject",
          status: 503,
        });
      }
      if (protocol === "systemone") {
        for (const p of protocols)
          expect(
            pickStrategy({
              protocol: p,
              model,
              requestedModel: model,
              provider,
              allowConversion: true,
            }),
          ).toMatchObject({ kind: "reject", status: 400 });
        for (const format of formats)
          expect(
            pickStrategy({
              protocol,
              model,
              requestedModel: model,
              provider: upstreamRecord({ format }),
              allowConversion: true,
            }),
          ).toMatchObject({ kind: "reject", status: 400 });
      }
    }

    for (const imageEndpoint of ["/v1/images/generations", "/v1/images/edits"] as const) {
      const other =
        imageEndpoint === "/v1/images/edits" ? "/v1/images/generations" : "/v1/images/edits";
      const model = "gpt-image-2.5-flare";
      const provider = upstreamRecord({
        kind: "copilot",
        models: [{ id: model, supported_endpoints: [imageEndpoint] }],
      });
      const input = {
        protocol: "images" as const,
        model,
        requestedModel: model,
        provider,
        allowConversion: true,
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
