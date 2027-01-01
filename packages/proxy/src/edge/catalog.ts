import type { CatalogModel } from "../core/api-types";
import { declaredProtocols } from "../core/protocol-capabilities";
import { type EdgeCompressionMode, type EdgeGroupRecord, isLoopbackOriginUrl } from "../db/edge";
import { isRecord } from "../protocols/shared";
import type {
  EdgeAggregatedModel,
  NegotiatedCodec,
  OriginCapabilities,
  OriginDecompressEncoding,
  OriginRuntimeSnapshot,
  OriginTransport,
} from "./types";

const VALID_DECOMPRESS = new Set<OriginDecompressEncoding>(["gzip", "deflate", "zstd"]);

export function parseCapabilitiesHeader(
  versionHeader: string | null,
  capabilitiesHeader: string | null,
): OriginCapabilities {
  const serverVersion = versionHeader?.trim() || null;
  if (!capabilitiesHeader || !capabilitiesHeader.trim()) {
    return {
      server_version: serverVersion,
      decompress: [],
      codecs: [],
      pre_dispatch_marker: false,
    };
  }

  const decompress: OriginDecompressEncoding[] = [];
  const codecs: string[] = [];
  let preDispatchMarker = false;

  for (const segment of capabilitiesHeader.split(";")) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim().toLowerCase();
    const val = trimmed.slice(eq + 1).trim();
    if (key === "decompress") {
      for (const token of val.split(",")) {
        const enc = token.trim().toLowerCase() as OriginDecompressEncoding;
        if (VALID_DECOMPRESS.has(enc) && !decompress.includes(enc)) decompress.push(enc);
      }
    } else if (key === "codec") {
      for (const token of val.split(",")) {
        const codec = token.trim().toLowerCase();
        if (codec && !codecs.includes(codec)) codecs.push(codec);
      }
    } else if (key === "pre_dispatch") {
      preDispatchMarker = val === "1" || val.toLowerCase() === "true";
    }
  }

  return {
    server_version: serverVersion,
    decompress,
    codecs,
    pre_dispatch_marker: preDispatchMarker,
  };
}

export function computeNegotiatedCodecSummary(
  transport: OriginTransport,
  url: string | null,
  capabilities: OriginCapabilities,
  compressionMode: EdgeCompressionMode,
): NegotiatedCodec {
  if (transport === "in-process") return "in-process";
  if (compressionMode === "off" || (url && isLoopbackOriginUrl(url))) return "none";
  if (capabilities.decompress.length === 0) return "none";
  if (
    (compressionMode === "auto" || compressionMode === "cas-zstd") &&
    capabilities.decompress.includes("zstd") &&
    capabilities.codecs.includes("cas-v1")
  ) {
    return "cas-v1+zstd";
  }
  if (capabilities.decompress.includes("zstd")) return "zstd";
  if (compressionMode === "auto" && capabilities.decompress.includes("gzip")) return "gzip";
  return "none";
}

export function selectWireCodec(opts: {
  transport: OriginTransport;
  url: string | null;
  capabilities: OriginCapabilities;
  compressionMode: EdgeCompressionMode;
  plainBytes: number;
  isConversationalJson: boolean;
}): "cas-v1+zstd" | "zstd" | "gzip" | "none" {
  const { transport, url, capabilities, compressionMode, plainBytes, isConversationalJson } = opts;
  if (
    compressionMode === "off" ||
    transport === "in-process" ||
    (url && isLoopbackOriginUrl(url)) ||
    plainBytes < 1024
  ) {
    return "none";
  }
  if (capabilities.decompress.length === 0) return "none";
  if (
    isConversationalJson &&
    plainBytes >= 16384 &&
    (compressionMode === "auto" || compressionMode === "cas-zstd") &&
    capabilities.decompress.includes("zstd") &&
    capabilities.codecs.includes("cas-v1")
  ) {
    return "cas-v1+zstd";
  }
  if (capabilities.decompress.includes("zstd")) return "zstd";
  if (compressionMode === "auto" && capabilities.decompress.includes("gzip")) return "gzip";
  return "none";
}

export function isChatCapableCatalogModel(model: CatalogModel): boolean {
  const capType =
    isRecord(model.capabilities) && typeof model.capabilities.type === "string"
      ? model.capabilities.type
      : undefined;
  if (capType !== undefined && capType !== "chat") return false;
  const declared = declaredProtocols(model);
  if (declared.length === 0) return true;
  return declared.includes("openai");
}

export interface AggregatedCatalogResult {
  models: EdgeAggregatedModel[];
  rawModelIds: Set<string>;
  shadowedGroupIds: Set<string>;
}

export function aggregateEdgeModels(
  origins: readonly OriginRuntimeSnapshot[],
  groups: readonly EdgeGroupRecord[],
): AggregatedCatalogResult {
  const byId = new Map<
    string,
    {
      origins: string[];
      endpoints: Set<string>;
      ownedBy: string;
      capabilities?: unknown;
    }
  >();

  for (const origin of origins) {
    if (!origin.enabled || origin.state === "disabled" || origin.models.length === 0) continue;
    for (const model of origin.models) {
      let agg = byId.get(model.id);
      if (!agg) {
        agg = {
          origins: [],
          endpoints: new Set<string>(),
          ownedBy:
            typeof model.owned_by === "string" && model.owned_by
              ? model.owned_by
              : "github-copilot",
          ...(model.capabilities !== undefined ? { capabilities: model.capabilities } : {}),
        };
        byId.set(model.id, agg);
      }
      if (!agg.origins.includes(origin.id)) agg.origins.push(origin.id);
      if (Array.isArray(model.supported_endpoints)) {
        for (const ep of model.supported_endpoints) {
          if (typeof ep === "string" && ep) agg.endpoints.add(ep);
        }
      }
      if (agg.capabilities === undefined && model.capabilities !== undefined) {
        agg.capabilities = model.capabilities;
      }
    }
  }

  const models: EdgeAggregatedModel[] = [];
  const rawModelIds = new Set<string>();
  for (const [id, agg] of byId.entries()) {
    rawModelIds.add(id);
    models.push({
      id,
      object: "model",
      owned_by: agg.ownedBy,
      origins: agg.origins,
      ...(agg.endpoints.size > 0 ? { supported_endpoints: [...agg.endpoints] } : {}),
      ...(agg.capabilities !== undefined ? { capabilities: agg.capabilities } : {}),
    });
  }

  const shadowedGroupIds = new Set<string>();
  for (const group of groups) {
    if (!group.enabled) continue;
    const groupModelId = `group/${group.id}`;
    if (rawModelIds.has(groupModelId)) {
      shadowedGroupIds.add(group.id);
      continue;
    }
    const groupOrigins = new Set<string>();
    const groupEndpoints = new Set<string>();
    for (const member of group.models) {
      const agg = byId.get(member);
      if (!agg) continue;
      for (const oid of agg.origins) groupOrigins.add(oid);
      for (const ep of agg.endpoints) groupEndpoints.add(ep);
    }
    models.push({
      id: groupModelId,
      object: "model",
      owned_by: "raven-edge",
      origins: [...groupOrigins],
      ...(groupEndpoints.size > 0 ? { supported_endpoints: [...groupEndpoints] } : {}),
      is_group: true,
      group_models: [...group.models],
    });
  }

  return { models, rawModelIds, shadowedGroupIds };
}

export function aggregateGeminiModels(
  origins: readonly OriginRuntimeSnapshot[],
  groups: readonly EdgeGroupRecord[],
): CatalogModel[] {
  const rawById = new Map<string, CatalogModel>();
  const allRawIds = new Set<string>();

  for (const origin of origins) {
    if (!origin.enabled || origin.state === "disabled" || origin.models.length === 0) continue;
    for (const model of origin.models) {
      allRawIds.add(model.id);
      if (!isChatCapableCatalogModel(model)) continue;
      if (!rawById.has(model.id)) {
        rawById.set(model.id, model);
      }
    }
  }

  const out: CatalogModel[] = [...rawById.values()];
  for (const group of groups) {
    if (!group.enabled) continue;
    const groupModelId = `group/${group.id}`;
    if (allRawIds.has(groupModelId)) continue;
    const hasChatMember = group.models.some((m) => rawById.has(m));
    if (!hasChatMember) continue;
    out.push({
      id: groupModelId,
      name: group.name,
      supported_endpoints: ["/chat/completions"],
    });
  }

  return out;
}
