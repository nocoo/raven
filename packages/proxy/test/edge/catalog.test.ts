import { describe, expect, test } from "bun:test";
import type { EdgeGroupRecord } from "../../src/db/edge";
import {
  aggregateEdgeModels,
  aggregateGeminiModels,
  computeNegotiatedCodecSummary,
  isChatCapableCatalogModel,
  parseCapabilitiesHeader,
  selectWireCodec,
} from "../../src/edge/catalog";
import { emptyCapabilities, type OriginRuntimeSnapshot } from "../../src/edge/types";

function makeOrigin(overrides: Partial<OriginRuntimeSnapshot> = {}): OriginRuntimeSnapshot {
  return {
    id: "jp4",
    name: "JP4",
    url: "https://jp4.via.mt",
    transport: "http",
    enabled: true,
    key_prefix: "rk-1234...5678",
    revision: 1,
    state: "ready",
    last_error: null,
    cooldown_until: null,
    cooldown_is_retry_after: false,
    consecutive_failures: 0,
    inflight: 0,
    ewma_ttft_ms: null,
    last_probed_at: 1000,
    models: [],
    capabilities: emptyCapabilities(),
    ...overrides,
  };
}

describe("parseCapabilitiesHeader & adaptive codec selection", () => {
  test("parses modern and legacy X-Raven-Version / X-Raven-Capabilities headers", () => {
    expect(
      parseCapabilitiesHeader(
        "4.1.0",
        "decompress=gzip,deflate,zstd; codec=cas-v1; pre_dispatch=1",
      ),
    ).toEqual({
      server_version: "4.1.0",
      decompress: ["gzip", "deflate", "zstd"],
      codecs: ["cas-v1"],
      pre_dispatch_marker: true,
    });

    expect(parseCapabilitiesHeader(null, null)).toEqual({
      server_version: null,
      decompress: [],
      codecs: [],
      pre_dispatch_marker: false,
    });

    expect(parseCapabilitiesHeader("4.0.11", "decompress=gzip,unknown; pre_dispatch=0")).toEqual({
      server_version: "4.0.11",
      decompress: ["gzip"],
      codecs: [],
      pre_dispatch_marker: false,
    });
  });

  test("selects wire codec per ordered rules (in-process, loopback, size, capabilities, mode)", () => {
    const fullCaps = parseCapabilitiesHeader(
      "4.1.0",
      "decompress=gzip,deflate,zstd; codec=cas-v1; pre_dispatch=1",
    );
    const gzipOnly = parseCapabilitiesHeader("4.1.0", "decompress=gzip; pre_dispatch=1");
    const legacy = emptyCapabilities("4.0.11");

    expect(computeNegotiatedCodecSummary("in-process", null, fullCaps, "auto")).toBe("in-process");
    expect(computeNegotiatedCodecSummary("http", "http://127.0.0.1:7024", fullCaps, "auto")).toBe(
      "none",
    );
    expect(computeNegotiatedCodecSummary("http", "https://jp4.via.mt", fullCaps, "auto")).toBe(
      "cas-v1+zstd",
    );
    expect(computeNegotiatedCodecSummary("http", "https://jp4.via.mt", fullCaps, "zstd")).toBe(
      "zstd",
    );
    expect(computeNegotiatedCodecSummary("http", "https://jp4.via.mt", gzipOnly, "auto")).toBe(
      "gzip",
    );
    expect(computeNegotiatedCodecSummary("http", "https://jp4.via.mt", legacy, "auto")).toBe(
      "none",
    );

    expect(
      selectWireCodec({
        transport: "http",
        url: "https://jp4.via.mt",
        capabilities: fullCaps,
        compressionMode: "auto",
        plainBytes: 512,
        isConversationalJson: true,
      }),
    ).toBe("none");

    expect(
      selectWireCodec({
        transport: "http",
        url: "https://jp4.via.mt",
        capabilities: fullCaps,
        compressionMode: "auto",
        plainBytes: 4096,
        isConversationalJson: true,
      }),
    ).toBe("zstd");

    expect(
      selectWireCodec({
        transport: "http",
        url: "https://jp4.via.mt",
        capabilities: fullCaps,
        compressionMode: "auto",
        plainBytes: 32768,
        isConversationalJson: true,
      }),
    ).toBe("cas-v1+zstd");

    expect(
      selectWireCodec({
        transport: "http",
        url: "https://jp4.via.mt",
        capabilities: fullCaps,
        compressionMode: "auto",
        plainBytes: 32768,
        isConversationalJson: false,
      }),
    ).toBe("zstd");

    expect(
      selectWireCodec({
        transport: "http",
        url: "https://jp4.via.mt",
        capabilities: gzipOnly,
        compressionMode: "auto",
        plainBytes: 4096,
        isConversationalJson: true,
      }),
    ).toBe("gzip");

    expect(
      selectWireCodec({
        transport: "http",
        url: "https://jp4.via.mt",
        capabilities: gzipOnly,
        compressionMode: "zstd",
        plainBytes: 4096,
        isConversationalJson: true,
      }),
    ).toBe("none");
  });
});

describe("aggregateEdgeModels & aggregateGeminiModels", () => {
  test("deduplicates models across enabled origins, exposes groups, and omits shadowed groups", () => {
    const origins = [
      makeOrigin({
        id: "local",
        transport: "in-process",
        url: null,
        models: [
          {
            id: "gpt-5.6-sol",
            supported_endpoints: ["/chat/completions"],
            capabilities: { type: "chat" },
          },
          {
            id: "text-embedding-3-small",
            supported_endpoints: ["/embeddings"],
            capabilities: { type: "embeddings" },
          },
          {
            id: "group/shadowed",
            supported_endpoints: ["/chat/completions"],
          },
        ],
      }),
      makeOrigin({
        id: "jp4",
        models: [
          {
            id: "gpt-5.6-sol",
            supported_endpoints: ["/responses"],
            capabilities: { type: "chat" },
          },
          {
            id: "systemone-v1",
            supported_endpoints: ["/v1/systemone"],
          },
        ],
      }),
      makeOrigin({
        id: "disabled-origin",
        enabled: false,
        state: "disabled",
        models: [{ id: "should-not-appear" }],
      }),
    ];

    const groups: EdgeGroupRecord[] = [
      {
        id: "coding",
        name: "Coding",
        models: ["gpt-5.6-sol"],
        enabled: true,
        created_at: 1,
        updated_at: 1,
      },
      {
        id: "shadowed",
        name: "Shadowed",
        models: ["gpt-5.6-sol"],
        enabled: true,
        created_at: 1,
        updated_at: 1,
      },
      {
        id: "embed-only",
        name: "Embed Only",
        models: ["text-embedding-3-small"],
        enabled: true,
        created_at: 1,
        updated_at: 1,
      },
      {
        id: "off-group",
        name: "Off",
        models: ["gpt-5.6-sol"],
        enabled: false,
        created_at: 1,
        updated_at: 1,
      },
    ];

    const agg = aggregateEdgeModels(origins, groups);
    const ids = agg.models.map((m) => m.id);
    expect(ids).toEqual([
      "gpt-5.6-sol",
      "text-embedding-3-small",
      "group/shadowed",
      "systemone-v1",
      "group/coding",
      "group/embed-only",
    ]);
    expect(agg.shadowedGroupIds.has("shadowed")).toBe(true);

    const gpt = agg.models.find((m) => m.id === "gpt-5.6-sol");
    expect(gpt?.origins).toEqual(["local", "jp4"]);
    expect(gpt?.supported_endpoints?.sort()).toEqual(["/chat/completions", "/responses"]);

    const geminiModels = aggregateGeminiModels(origins, groups);
    expect(geminiModels.map((m) => m.id)).toEqual([
      "gpt-5.6-sol",
      "group/shadowed",
      "group/coding",
    ]);
    expect(isChatCapableCatalogModel({ id: "plain-chat" })).toBe(true);
    expect(isChatCapableCatalogModel({ id: "emb", capabilities: { type: "embeddings" } })).toBe(
      false,
    );
  });
});
