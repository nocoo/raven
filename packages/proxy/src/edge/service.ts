import type { Database } from "bun:sqlite";
import type { CatalogModel } from "../core/api-types";
import {
  createEdgeGroup,
  createEdgeOrigin,
  deleteEdgeGroup,
  deleteEdgeOrigin,
  type EdgeConfig,
  type EdgeGroupRecord,
  getEdgeConfig,
  getEdgeGroup,
  getEdgeLocalEnabled,
  getEdgeOrigin,
  isLoopbackOriginUrl,
  listEdgeGroups,
  listEdgeOrigins,
  normalizeEdgeAltUrls,
  normalizeEdgeOriginUrl,
  restoreEdgeOrigin,
  setEdgeConfig,
  setEdgeLocalEnabled,
  updateEdgeGroup,
  updateEdgeOrigin,
} from "../db/edge";
import {
  type EdgeSecretEntry,
  type EdgeSecretStore,
  redactKeyPrefix,
  secretMatchesDestinations,
} from "../lib/edge-secrets";
import { ApiError, type ClientInputError } from "../lib/error";
import { RAVEN_VERSION, type RuntimeMode } from "../lib/version";
import {
  type EdgeFetchFn,
  type EdgeSendMetrics,
  OriginKnownHashCache,
  probeRemoteOrigin,
  subscribeEdgeHttp2Ping,
} from "../upstream/edge-client";
import { logger } from "../util/logger";
import {
  aggregateEdgeModels,
  aggregateGeminiModels,
  computeNegotiatedCodecSummary,
} from "./catalog";
import {
  createRouteRuntime,
  orderRoutesForSend,
  recordRouteFailure,
  recordRouteSuccess,
  selectBestRoute,
} from "./route-selector";
import {
  checkOriginModelEligibility,
  classifyOriginRunnability,
  computeCooldown,
  EdgeSessionStore,
  type EligibleCandidate,
  selectCandidate,
  type SelectionResult,
  updateEwmaTtft,
} from "./scheduler";
import {
  type EdgeAggregatedModel,
  type EdgeCompressionStats,
  type EdgeOriginPublicStatus,
  type EdgeRouteKind,
  type EdgeSendSnapshot,
  type EdgeSessionEntry,
  type EdgeStatusSnapshot,
  emptyCapabilities,
  isNativeRoute,
  type OriginCapabilities,
  type OriginGeneration,
  type OriginRuntimeSnapshot,
} from "./types";

const DEFAULT_PROBE_INTERVAL_MS = 10 * 60 * 1000;

export interface EdgeServiceDeps {
  db: Database;
  secretStore: EdgeSecretStore;
  runtimeMode: RuntimeMode;
  fetchImpl?: EdgeFetchFn;
  getLocalModels?: () => CatalogModel[];
  reconnectLocal?: () => Promise<void>;
  now?: () => number;
  probeIntervalMs?: number;
}

export interface AddOriginRequest {
  id: string;
  name: string;
  url: string;
  alt_urls?: string[];
  api_key: string;
  enabled?: boolean;
}

export interface UpdateOriginRequest {
  name?: string;
  url?: string;
  alt_urls?: string[];
  api_key?: string;
  enabled?: boolean;
}

export interface CreateGroupRequest {
  id: string;
  name: string;
  models: string[];
  enabled?: boolean;
}

export interface UpdateGroupRequest {
  name?: string;
  models?: string[];
  enabled?: boolean;
}

function localCapabilities(): OriginCapabilities {
  return {
    server_version: RAVEN_VERSION,
    decompress: [],
    codecs: [],
    pre_dispatch_marker: true,
  };
}

function formatRouteHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function formatRouteLabel(origin: OriginRuntimeSnapshot, url: string): string {
  const host = formatRouteHost(url);
  const route = origin.routes?.find((r) => r.url === url);
  return route && route.ewma_rtt_ms !== null ? `${host} (${route.ewma_rtt_ms}ms)` : host;
}

function logRouteSwitch(opts: {
  origin: OriginRuntimeSnapshot;
  prevUrl: string | null | undefined;
  nextUrl: string | null | undefined;
  reason: string;
  level?: "info" | "warn";
  detail?: string;
}): void {
  const { origin, prevUrl, nextUrl, reason, level = "info", detail } = opts;
  if (!prevUrl || !nextUrl || prevUrl === nextUrl) return;
  const suffix = detail ? `${reason}: ${detail}` : reason;
  const msg = `Edge ${origin.id} route switched: ${formatRouteLabel(origin, prevUrl)} -> ${formatRouteLabel(origin, nextUrl)} (${suffix})`;
  const data = {
    originId: origin.id,
    fromUrl: prevUrl,
    toUrl: nextUrl,
    reason,
    ...(detail ? { detail } : {}),
  };
  if (level === "warn") logger.warn(msg, data);
  else logger.info(msg, data);
}

export class EdgeService {
  private readonly db: Database;
  private readonly secretStore: EdgeSecretStore;
  readonly runtimeMode: RuntimeMode;
  readonly fetchImpl: EdgeFetchFn | undefined;
  private readonly getLocalModelsFn: (() => CatalogModel[]) | undefined;
  private readonly reconnectLocalFn: (() => Promise<void>) | undefined;
  private readonly now: () => number;
  private readonly probeIntervalMs: number;

  private configMutex: Promise<unknown> = Promise.resolve();
  private nextInstanceId = 1;
  private localBootstrapReady = false;
  private localBootstrapError: string | null = "Local Copilot initializing";
  private readonly origins = new Map<string, OriginRuntimeSnapshot>();
  private readonly secrets = new Map<string, EdgeSecretEntry>();
  private readonly knownHashes = new Map<
    string,
    { instanceId: number; revision: number; cache: OriginKnownHashCache }
  >();
  private readonly sessions = new EdgeSessionStore();
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private unsubH2Ping: (() => void) | null = null;

  private stats = {
    requests: 0,
    plainBytes: 0,
    wireBytes: 0,
    casRequests: 0,
    casReusedRefs: 0,
    casTotalRefs: 0,
  };

  constructor(deps: EdgeServiceDeps) {
    this.db = deps.db;
    this.secretStore = deps.secretStore;
    this.runtimeMode = deps.runtimeMode;
    this.fetchImpl = deps.fetchImpl;
    this.getLocalModelsFn = deps.getLocalModels;
    this.reconnectLocalFn = deps.reconnectLocal;
    this.now = deps.now ?? Date.now;
    this.probeIntervalMs = deps.probeIntervalMs ?? DEFAULT_PROBE_INTERVAL_MS;
  }

  get enabled(): boolean {
    return this.runtimeMode === "hybrid" || this.runtimeMode === "edge";
  }

  private withConfigMutex<T>(task: () => Promise<T>): Promise<T> {
    const next = this.configMutex.then(task, task);
    this.configMutex = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async start(): Promise<void> {
    const loadedSecrets = await this.secretStore.load();
    this.secrets.clear();

    this.origins.clear();
    if (this.runtimeMode === "hybrid") {
      const localEnabled = getEdgeLocalEnabled(this.db);
      const localModels = this.getLocalModelsFn?.() ?? [];
      this.localBootstrapReady = false;
      this.localBootstrapError = "Local Copilot initializing";
      this.origins.set("local", {
        id: "local",
        instanceId: ++this.nextInstanceId,
        name: "Local Copilot",
        url: null,
        transport: "in-process",
        enabled: localEnabled,
        key_prefix: null,
        revision: 1,
        state: !localEnabled ? "disabled" : "error",
        last_error: !localEnabled ? null : this.localBootstrapError,
        cooldown_until: null,
        cooldown_is_retry_after: false,
        retry_after_set_at: null,
        consecutive_failures: 0,
        inflight: 0,
        ewma_ttft_ms: null,
        last_probed_at: null,
        models: localModels,
        capabilities: localCapabilities(),
      });
    }

    for (const rec of listEdgeOrigins(this.db)) {
      const rawSecret = loadedSecrets[rec.id];
      const secretValid = Boolean(
        rawSecret &&
        secretMatchesDestinations(rawSecret, rec.url, rec.alt_urls) &&
        redactKeyPrefix(rawSecret.key) === rec.key_prefix,
      );
      if (secretValid && rawSecret) {
        this.secrets.set(rec.id, rawSecret);
      }
      const errorLabel = !rec.enabled
        ? null
        : secretValid
          ? "Pending probe"
          : rawSecret
            ? "Secret destination mismatch; re-enter API key"
            : "Missing API key secret";
      const routes = [rec.url, ...rec.alt_urls].map(createRouteRuntime);
      this.origins.set(rec.id, {
        id: rec.id,
        instanceId: ++this.nextInstanceId,
        name: rec.name,
        url: rec.url,
        alt_urls: [...rec.alt_urls],
        active_url: rec.url,
        routes,
        transport: "http",
        enabled: rec.enabled,
        key_prefix: rec.key_prefix,
        revision: rec.revision,
        state: !rec.enabled ? "disabled" : "error",
        last_error: errorLabel,
        cooldown_until: null,
        cooldown_is_retry_after: false,
        retry_after_set_at: null,
        consecutive_failures: 0,
        inflight: 0,
        ewma_ttft_ms: null,
        last_probed_at: null,
        models: [],
        capabilities: emptyCapabilities(),
      });
    }

    if (this.enabled) {
      if (!this.fetchImpl && !this.unsubH2Ping) {
        this.unsubH2Ping = subscribeEdgeHttp2Ping((pingOrigin, sample) => {
          this.handleRoutePingSample(pingOrigin, sample);
        });
      }
      void this.probeAllEnabledRemotes();
      if (this.probeIntervalMs > 0) {
        this.refreshTimer = setInterval(() => {
          void this.probeAllEnabledRemotes();
        }, this.probeIntervalMs);
        this.refreshTimer.unref?.();
      }
    }
  }

  stop(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.unsubH2Ping) {
      this.unsubH2Ping();
      this.unsubH2Ping = null;
    }
  }

  handleRoutePingSample(
    routeUrlOrOrigin: string,
    sample: { ok: boolean; rttMs?: number; error?: string },
  ): void {
    const nowTs = this.now();
    const cfg = this.getConfig();
    for (const origin of this.origins.values()) {
      if (origin.transport !== "http" || !origin.enabled || !origin.routes) continue;
      let touched = false;
      for (const route of origin.routes) {
        let routeOrigin = route.url;
        try {
          routeOrigin = new URL(route.url).origin;
        } catch {
          // keep exact string
        }
        if (route.url !== routeUrlOrOrigin && routeOrigin !== routeUrlOrOrigin) continue;
        touched = true;
        if (sample.ok) {
          recordRouteSuccess(route, sample.rttMs ?? null, nowTs);
        } else {
          recordRouteFailure(route, sample.error ?? "HTTP/2 PING failed", cfg.cooldown_sec, nowTs);
        }
      }
      if (touched) {
        const prevUrl = origin.active_url ?? origin.url;
        const best = selectBestRoute(origin.routes, prevUrl, nowTs);
        if (best) {
          origin.active_url = best.url;
          logRouteSwitch({
            origin,
            prevUrl,
            nextUrl: best.url,
            reason: sample.ok ? "h2-ping" : "h2-ping-failed",
            level: sample.ok ? "info" : "warn",
            ...(sample.error ? { detail: sample.error } : {}),
          });
        }
      }
    }
  }

  private applyLocalHealthState(local: OriginRuntimeSnapshot): void {
    if (!local.enabled) {
      local.state = "disabled";
      local.last_error = null;
      return;
    }
    if (!this.localBootstrapReady) {
      local.state = "error";
      local.last_error = this.localBootstrapError ?? "Local Copilot not authenticated";
      return;
    }
    if (local.models.length === 0) {
      local.state = "error";
      local.last_error = "Local Copilot catalog not loaded";
      return;
    }
    local.state = "ready";
    local.last_error = null;
    local.consecutive_failures = 0;
    local.cooldown_until = null;
    local.cooldown_is_retry_after = false;
    local.last_probed_at = this.now();
  }

  setLocalState(update: { ready?: boolean; error?: string | null; models?: CatalogModel[] }): void {
    const local = this.origins.get("local");
    if (!local) return;
    if (update.models !== undefined) {
      local.models = [...update.models];
    }
    if (update.ready === true) {
      if (!this.localBootstrapReady) local.revision++;
      this.localBootstrapReady = true;
      this.localBootstrapError = null;
      this.applyLocalHealthState(local);
      return;
    }
    if (update.ready === false || (update.error !== undefined && update.error !== null)) {
      local.revision++;
      this.localBootstrapReady = false;
      this.localBootstrapError = update.error ?? "Local Copilot unavailable";
      this.sessions.invalidateOrigin("local");
      this.applyLocalHealthState(local);
    }
  }

  syncLocalModels(models: CatalogModel[]): void {
    const local = this.origins.get("local");
    if (!local) return;
    local.models = [...models];
    if (local.enabled && this.localBootstrapReady) {
      if (local.state === "ready") {
        local.last_probed_at = this.now();
        if (local.models.length === 0) {
          local.state = "error";
          local.last_error = "Local Copilot catalog not loaded";
        }
      } else if (local.state === "error" && local.models.length > 0) {
        this.applyLocalHealthState(local);
      }
    }
  }

  private toPublicOrigin(
    origin: OriginRuntimeSnapshot,
    config: EdgeConfig,
  ): EdgeOriginPublicStatus {
    const activeUrl = origin.active_url ?? origin.url;
    const negotiated = computeNegotiatedCodecSummary(
      origin.transport,
      activeUrl,
      origin.capabilities,
      config.compression,
    );
    const isLegacyRemote =
      origin.transport === "http" &&
      activeUrl !== null &&
      !isLoopbackOriginUrl(activeUrl) &&
      origin.last_probed_at !== null &&
      origin.capabilities.decompress.length === 0;

    const routes = (origin.routes ?? []).map((r) => ({
      url: r.url,
      state: r.state,
      active: r.url === activeUrl,
      ewma_rtt_ms: r.ewma_rtt_ms,
      last_error: r.last_error,
      cooldown_until: r.cooldown_until,
    }));

    return {
      id: origin.id,
      name: origin.name,
      url: origin.url,
      alt_urls: [...(origin.alt_urls ?? [])],
      active_url: activeUrl,
      routes,
      transport: origin.transport,
      enabled: origin.enabled,
      key_prefix: origin.key_prefix,
      revision: origin.revision,
      state: origin.state,
      last_error: origin.last_error,
      cooldown_until: origin.cooldown_until,
      inflight: origin.inflight,
      ewma_ttft_ms: origin.ewma_ttft_ms,
      last_probed_at: origin.last_probed_at,
      model_count: origin.models.length,
      server_version: origin.capabilities.server_version,
      capabilities: {
        server_version: origin.capabilities.server_version,
        decompress: [...origin.capabilities.decompress],
        codecs: [...origin.capabilities.codecs],
        pre_dispatch_marker: origin.capabilities.pre_dispatch_marker,
      },
      negotiated_codec: negotiated,
      legacy_no_compression: isLegacyRemote,
    };
  }

  private orderedOrigins(config: EdgeConfig): OriginRuntimeSnapshot[] {
    const out: OriginRuntimeSnapshot[] = [];
    const seen = new Set<string>();
    for (const id of config.origin_order) {
      const origin = this.origins.get(id);
      if (origin && !seen.has(id)) {
        seen.add(id);
        out.push(origin);
      }
    }
    for (const origin of this.origins.values()) {
      if (!seen.has(origin.id)) {
        seen.add(origin.id);
        out.push(origin);
      }
    }
    return out;
  }

  getCompressionStats(): EdgeCompressionStats {
    const savedPct =
      this.stats.plainBytes > 0
        ? Math.max(
            0,
            Math.round(
              ((this.stats.plainBytes - this.stats.wireBytes) / this.stats.plainBytes) * 1000,
            ) / 10,
          )
        : 0;
    const casHitRate =
      this.stats.casTotalRefs > 0
        ? Math.round((this.stats.casReusedRefs / this.stats.casTotalRefs) * 1000) / 10
        : 0;
    return {
      requests: this.stats.requests,
      plain_bytes: this.stats.plainBytes,
      wire_bytes: this.stats.wireBytes,
      saved_pct: savedPct,
      cas_requests: this.stats.casRequests,
      cas_reused_refs: this.stats.casReusedRefs,
      cas_total_refs: this.stats.casTotalRefs,
      cas_hit_rate: casHitRate,
    };
  }

  private toPublicConfig(cfg: EdgeConfig): EdgeConfig {
    if (this.runtimeMode !== "edge") return cfg;
    return { ...cfg, origin_order: cfg.origin_order.filter((id) => id !== "local") };
  }

  getConfig(): EdgeConfig {
    return this.toPublicConfig(getEdgeConfig(this.db));
  }

  getStatus(): EdgeStatusSnapshot {
    const config = this.getConfig();
    const origins = this.orderedOrigins(config).map((o) => this.toPublicOrigin(o, config));
    const ready = origins.some(
      (o) => (o.state === "ready" || o.state === "cooling") && o.model_count > 0,
    );
    this.sessions.pruneExpired(this.now());
    return {
      runtime_mode: this.runtimeMode,
      edge_version: RAVEN_VERSION,
      enabled: this.enabled,
      ready,
      config,
      origins,
      active_sessions: this.sessions.size,
      compression_stats: this.getCompressionStats(),
    };
  }

  listOrigins(): EdgeOriginPublicStatus[] {
    const config = this.getConfig();
    return this.orderedOrigins(config).map((o) => this.toPublicOrigin(o, config));
  }

  async updateConfig(patch: unknown): Promise<EdgeConfig> {
    this.assertEdgeEnabled();
    return this.withConfigMutex(async () =>
      this.toPublicConfig(
        setEdgeConfig(this.db, patch, { preserveLocalIndex: this.runtimeMode === "edge" }),
      ),
    );
  }

  async addOrigin(input: AddOriginRequest): Promise<EdgeOriginPublicStatus> {
    this.assertEdgeEnabled();
    const apiKey = typeof input.api_key === "string" ? input.api_key.trim() : "";
    if (!apiKey) {
      throw new ApiError("api_key is required", "validation_error", 400);
    }
    return this.withConfigMutex(async () => {
      const record = createEdgeOrigin(this.db, {
        id: input.id,
        name: input.name,
        url: input.url,
        ...(input.alt_urls !== undefined ? { alt_urls: input.alt_urls } : {}),
        key_prefix: redactKeyPrefix(apiKey),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      });
      try {
        await this.secretStore.set(record.id, apiKey, record.url, record.alt_urls);
      } catch (err) {
        deleteEdgeOrigin(this.db, record.id);
        throw err;
      }
      this.secrets.set(
        record.id,
        record.alt_urls.length > 0
          ? { key: apiKey, url: record.url, alt_urls: [...record.alt_urls] }
          : { key: apiKey, url: record.url },
      );
      const runtime: OriginRuntimeSnapshot = {
        id: record.id,
        instanceId: ++this.nextInstanceId,
        name: record.name,
        url: record.url,
        alt_urls: [...record.alt_urls],
        active_url: record.url,
        routes: [record.url, ...record.alt_urls].map(createRouteRuntime),
        transport: "http",
        enabled: record.enabled,
        key_prefix: record.key_prefix,
        revision: record.revision,
        state: record.enabled ? "error" : "disabled",
        last_error: record.enabled ? "Pending probe" : null,
        cooldown_until: null,
        cooldown_is_retry_after: false,
        consecutive_failures: 0,
        inflight: 0,
        ewma_ttft_ms: null,
        last_probed_at: null,
        models: [],
        capabilities: emptyCapabilities(),
      };
      this.origins.set(record.id, runtime);
      if (record.enabled) {
        void this.probeOrigin(record.id);
      }
      return this.toPublicOrigin(runtime, this.getConfig());
    });
  }

  async updateOrigin(id: string, patch: UpdateOriginRequest): Promise<EdgeOriginPublicStatus> {
    this.assertEdgeEnabled();
    return this.withConfigMutex(async () => {
      if (id === "local") {
        if (this.runtimeMode === "edge") {
          throw new ApiError(
            "Local origin is unavailable in edge-only mode",
            "mode_unsupported",
            409,
          );
        }
        if (
          patch.name !== undefined ||
          patch.url !== undefined ||
          patch.alt_urls !== undefined ||
          patch.api_key !== undefined ||
          typeof patch.enabled !== "boolean"
        ) {
          throw new ApiError(
            'Only "enabled" can be updated on built-in "local" origin',
            "validation_error",
            400,
          );
        }
        setEdgeLocalEnabled(this.db, patch.enabled);
        const local = this.origins.get("local");
        if (!local) throw new ApiError("Local origin not initialized", "not_found", 404);
        if (local.enabled !== patch.enabled) {
          local.revision++;
        }
        local.enabled = patch.enabled;
        if (!patch.enabled) {
          local.state = "disabled";
          local.last_error = null;
          this.sessions.invalidateOrigin("local");
        } else {
          this.applyLocalHealthState(local);
        }
        return this.toPublicOrigin(local, this.getConfig());
      }

      const existing = getEdgeOrigin(this.db, id);
      if (!existing) {
        throw new ApiError(`Origin "${id}" not found`, "not_found", 404);
      }

      const normalizedNextUrl =
        patch.url !== undefined ? normalizeEdgeOriginUrl(patch.url) : existing.url;
      const normalizedNextAltUrls =
        patch.alt_urls !== undefined
          ? normalizeEdgeAltUrls(patch.alt_urls, normalizedNextUrl)
          : normalizeEdgeAltUrls(existing.alt_urls, normalizedNextUrl);
      const urlChanged = normalizedNextUrl !== existing.url;
      const altUrlsChanged =
        normalizedNextAltUrls.length !== existing.alt_urls.length ||
        normalizedNextAltUrls.some((u, i) => u !== existing.alt_urls[i]);
      const prevDestinations = new Set([existing.url, ...existing.alt_urls]);
      const addsNewDestination =
        urlChanged || normalizedNextAltUrls.some((u) => !prevDestinations.has(u));

      const nextKey = patch.api_key !== undefined ? patch.api_key.trim() : undefined;
      if (addsNewDestination && (!nextKey || nextKey.length === 0)) {
        throw new ApiError(
          "Changing or adding origin URLs requires a replacement api_key",
          "destination_change_requires_key",
          400,
        );
      }
      if (patch.api_key !== undefined && (!nextKey || nextKey.length === 0)) {
        throw new ApiError("api_key must not be empty", "validation_error", 400);
      }

      const keyChanged = nextKey !== undefined;
      const enabledChanged = patch.enabled !== undefined && patch.enabled !== existing.enabled;
      const bumpRevision = urlChanged || altUrlsChanged || keyChanged || enabledChanged;

      // Validate and commit SQLite BEFORE persisting secret so rejected edits never rebind keys
      const updated = updateEdgeOrigin(this.db, id, {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(urlChanged ? { url: normalizedNextUrl } : {}),
        ...(altUrlsChanged || urlChanged ? { alt_urls: normalizedNextAltUrls } : {}),
        ...(keyChanged && nextKey ? { key_prefix: redactKeyPrefix(nextKey) } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        bumpRevision,
      });

      const effectiveKey = keyChanged && nextKey ? nextKey : this.secrets.get(id)?.key;
      if ((keyChanged || altUrlsChanged) && effectiveKey) {
        try {
          await this.secretStore.set(id, effectiveKey, updated.url, updated.alt_urls);
        } catch (err) {
          restoreEdgeOrigin(this.db, existing);
          throw err;
        }
        this.secrets.set(
          id,
          updated.alt_urls.length > 0
            ? { key: effectiveKey, url: updated.url, alt_urls: [...updated.alt_urls] }
            : { key: effectiveKey, url: updated.url },
        );
      }

      const runtime = this.origins.get(id);
      if (runtime) {
        runtime.name = updated.name;
        runtime.url = updated.url;
        runtime.alt_urls = [...updated.alt_urls];
        runtime.enabled = updated.enabled;
        runtime.key_prefix = updated.key_prefix;
        runtime.revision = updated.revision;
        if (urlChanged || altUrlsChanged) {
          runtime.routes = [updated.url, ...updated.alt_urls].map(createRouteRuntime);
          runtime.active_url = updated.url;
        }
        if (bumpRevision) {
          this.knownHashes.delete(id);
          this.sessions.invalidateOrigin(id);
          runtime.models = [];
          runtime.capabilities = emptyCapabilities();
          runtime.cooldown_until = null;
          runtime.cooldown_is_retry_after = false;
          runtime.consecutive_failures = 0;
          runtime.last_probed_at = null;
          runtime.state = updated.enabled ? "error" : "disabled";
          runtime.last_error = updated.enabled ? "Pending probe" : null;
          if (updated.enabled) {
            void this.probeOrigin(id);
          }
        }
        return this.toPublicOrigin(runtime, this.getConfig());
      }
      throw new ApiError(`Origin "${id}" not found in runtime`, "not_found", 404);
    });
  }

  async removeOrigin(id: string): Promise<void> {
    this.assertEdgeEnabled();
    await this.withConfigMutex(async () => {
      const deleted = deleteEdgeOrigin(this.db, id);
      if (!deleted) {
        throw new ApiError(`Origin "${id}" not found`, "not_found", 404);
      }
      await this.secretStore.delete(id);
      this.secrets.delete(id);
      this.origins.delete(id);
      this.knownHashes.delete(id);
      this.sessions.invalidateOrigin(id);
    });
  }

  async probeOrigin(id: string): Promise<EdgeOriginPublicStatus> {
    this.assertEdgeEnabled();
    const origin = this.origins.get(id);
    if (!origin) {
      throw new ApiError(`Origin "${id}" not found`, "not_found", 404);
    }
    if (id === "local") {
      if (this.getLocalModelsFn) {
        this.syncLocalModels(this.getLocalModelsFn());
      }
      return this.toPublicOrigin(origin, this.getConfig());
    }
    if (!origin.enabled) {
      return this.toPublicOrigin(origin, this.getConfig());
    }
    const secret = this.secrets.get(id);
    if (!secret || !origin.url || !secretMatchesDestinations(secret, origin.url, origin.alt_urls)) {
      origin.state = "error";
      origin.last_error = secret
        ? "Secret destination mismatch; re-enter API key"
        : origin.last_error?.includes("mismatch")
          ? origin.last_error
          : "Missing API key secret";
      return this.toPublicOrigin(origin, this.getConfig());
    }
    const apiKey = secret.key;

    const snapInstanceId = origin.instanceId;
    const snapRevision = origin.revision;
    const routeUrls =
      origin.routes && origin.routes.length > 0
        ? origin.routes.map((r) => r.url)
        : [origin.url, ...(origin.alt_urls ?? [])];
    const cfg = this.getConfig();
    const probeResults = await Promise.all(
      routeUrls.map(async (routeUrl) => ({
        url: routeUrl,
        res: await probeRemoteOrigin({
          url: routeUrl,
          apiKey,
          timeoutMs: cfg.connect_timeout_ms,
          ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
          now: this.now,
        }),
      })),
    );

    // Discard late probe result if origin was removed, recreated, or revision advanced
    const current = this.origins.get(id);
    if (!current || current.instanceId !== snapInstanceId || current.revision !== snapRevision) {
      return current
        ? this.toPublicOrigin(current, this.getConfig())
        : this.toPublicOrigin(origin, cfg);
    }

    const nowTs = this.now();
    current.last_probed_at = nowTs;
    const routes = current.routes ?? routeUrls.map(createRouteRuntime);
    current.routes = routes;

    const succeeded: Array<{
      url: string;
      res: Extract<(typeof probeResults)[number]["res"], { ok: true }>;
    }> = [];
    const failed: Array<{
      url: string;
      res: Extract<(typeof probeResults)[number]["res"], { ok: false }>;
    }> = [];

    for (const item of probeResults) {
      const route = routes.find((r) => r.url === item.url);
      if (item.res.ok) {
        if (route) recordRouteSuccess(route, item.res.latencyMs, nowTs);
        succeeded.push({ url: item.url, res: item.res });
      } else {
        if (route) recordRouteFailure(route, item.res.error, cfg.cooldown_sec, nowTs);
        failed.push({ url: item.url, res: item.res });
      }
    }

    if (succeeded.length > 0) {
      const prevUrl = current.active_url ?? current.url;
      const bestRoute = selectBestRoute(routes, prevUrl, nowTs);
      const chosen =
        (bestRoute ? succeeded.find((s) => s.url === bestRoute.url) : undefined) ?? succeeded[0];
      if (!chosen) return this.toPublicOrigin(current, this.getConfig());
      current.active_url = chosen.url;
      logRouteSwitch({
        origin: current,
        prevUrl,
        nextUrl: chosen.url,
        reason: "probe",
      });
      current.models = chosen.res.models;
      current.capabilities = chosen.res.capabilities;
      const activeRetryAfter =
        current.cooldown_is_retry_after &&
        current.cooldown_until !== null &&
        current.cooldown_until > nowTs;
      const activeCooldown =
        activeRetryAfter ||
        (current.state === "cooling" &&
          current.cooldown_until !== null &&
          current.cooldown_until > nowTs);
      if (activeRetryAfter && current.enabled) {
        current.state = "cooling";
      } else if (!activeCooldown) {
        current.last_error = null;
        current.consecutive_failures = 0;
        current.cooldown_until = null;
        current.cooldown_is_retry_after = false;
        current.retry_after_set_at = null;
        current.state = current.enabled ? "ready" : "disabled";
      }
    } else {
      const primaryFail = failed[0]?.res;
      current.last_error = primaryFail?.error ?? "Probe failed";
      const activeRetryAfter =
        current.state === "cooling" &&
        current.cooldown_is_retry_after &&
        current.cooldown_until !== null &&
        current.cooldown_until > nowTs;
      const anyAuthError = failed.some((f) => f.res.isAuthError);
      if (anyAuthError || current.models.length === 0) {
        current.state = "error";
      } else if (!activeRetryAfter) {
        current.consecutive_failures++;
        const cd = computeCooldown({
          consecutiveFailures: current.consecutive_failures,
          cooldownSec: cfg.cooldown_sec,
          rateLimitCooldownSec: cfg.rate_limit_cooldown_sec,
          status: primaryFail?.status ?? null,
          now: nowTs,
        });
        current.state = "cooling";
        current.cooldown_until = nowTs + cd.cooldownMs;
        current.cooldown_is_retry_after = cd.isRetryAfter;
        current.retry_after_set_at = cd.isRetryAfter ? nowTs : null;
      }
    }
    return this.toPublicOrigin(current, this.getConfig());
  }

  async probeAllEnabledRemotes(): Promise<void> {
    const ids = [...this.origins.values()]
      .filter((o) => o.transport === "http" && o.enabled)
      .map((o) => o.id);
    await Promise.all(ids.map((id) => this.probeOrigin(id).catch(() => undefined)));
  }

  async resetOrigin(id: string): Promise<EdgeOriginPublicStatus> {
    this.assertEdgeEnabled();
    const origin = this.origins.get(id);
    if (!origin) {
      throw new ApiError(`Origin "${id}" not found`, "not_found", 404);
    }
    if (!origin.enabled) {
      return this.toPublicOrigin(origin, this.getConfig());
    }
    origin.consecutive_failures = 0;
    origin.cooldown_until = null;
    origin.cooldown_is_retry_after = false;
    origin.retry_after_set_at = null;
    if (origin.routes) {
      for (const route of origin.routes) {
        route.consecutive_failures = 0;
        route.cooldown_until = null;
        route.last_error = null;
        if (route.state === "cooling") route.state = "ready";
      }
      const prevUrl = origin.active_url ?? origin.url;
      const best = selectBestRoute(origin.routes, prevUrl, this.now());
      if (best) {
        origin.active_url = best.url;
        logRouteSwitch({ origin, prevUrl, nextUrl: best.url, reason: "reset" });
      }
    }
    if (origin.transport === "http") {
      if (origin.models.length > 0 && origin.state === "cooling") {
        origin.state = "ready";
        origin.last_error = null;
        return this.toPublicOrigin(origin, this.getConfig());
      }
      return this.probeOrigin(id);
    }
    this.applyLocalHealthState(origin);
    return this.toPublicOrigin(origin, this.getConfig());
  }

  async reconnectLocal(): Promise<EdgeOriginPublicStatus> {
    this.assertEdgeEnabled();
    if (this.runtimeMode !== "hybrid") {
      throw new ApiError(
        "Local Copilot reconnect is only available in hybrid mode",
        "mode_unsupported",
        409,
      );
    }
    if (this.reconnectLocalFn) {
      await this.reconnectLocalFn();
    }
    const local = this.origins.get("local");
    if (!local) throw new ApiError("Local origin not initialized", "not_found", 404);
    return this.toPublicOrigin(local, this.getConfig());
  }

  async refreshModels(): Promise<EdgeAggregatedModel[]> {
    this.assertEdgeEnabled();
    if (this.getLocalModelsFn) {
      this.syncLocalModels(this.getLocalModelsFn());
    }
    await this.probeAllEnabledRemotes();
    return this.listAggregatedModels();
  }

  listAggregatedModels(): EdgeAggregatedModel[] {
    const config = this.getConfig();
    return aggregateEdgeModels(this.orderedOrigins(config), listEdgeGroups(this.db)).models;
  }

  listGeminiModels(): CatalogModel[] {
    const config = this.getConfig();
    return aggregateGeminiModels(this.orderedOrigins(config), listEdgeGroups(this.db));
  }

  getAllKnownRawModelIds(): Set<string> {
    const out = new Set<string>();
    for (const origin of this.origins.values()) {
      for (const model of origin.models) out.add(model.id);
    }
    return out;
  }

  findCatalogModelMetadata(modelId: string): CatalogModel | null {
    const config = this.getConfig();
    for (const origin of this.orderedOrigins(config)) {
      if (!origin.enabled || origin.state === "disabled") continue;
      const found = origin.models.find((m) => m.id === modelId);
      if (found) return found;
    }
    return null;
  }

  listGroups(): EdgeGroupRecord[] {
    return listEdgeGroups(this.db);
  }

  async createGroup(input: CreateGroupRequest): Promise<EdgeGroupRecord> {
    this.assertEdgeEnabled();
    return this.withConfigMutex(async () => {
      const externalId = `group/${input.id.trim()}`;
      if (this.getAllKnownRawModelIds().has(externalId)) {
        throw new ApiError(
          `Group ID "${externalId}" collides with a known raw model ID`,
          "validation_error",
          400,
        );
      }
      return createEdgeGroup(this.db, input);
    });
  }

  async updateGroup(id: string, patch: UpdateGroupRequest): Promise<EdgeGroupRecord> {
    this.assertEdgeEnabled();
    return this.withConfigMutex(async () => updateEdgeGroup(this.db, id, patch));
  }

  async deleteGroup(id: string): Promise<void> {
    this.assertEdgeEnabled();
    await this.withConfigMutex(async () => {
      const deleted = deleteEdgeGroup(this.db, id);
      if (!deleted) throw new ApiError(`Group "${id}" not found`, "not_found", 404);
    });
  }

  listSessions(): EdgeSessionEntry[] {
    return this.sessions.list(this.now());
  }

  clearSessions(): number {
    return this.sessions.clear();
  }

  // --- Data-plane scheduling helpers ---

  resolveTarget(
    requestedModel: string,
    routeKind: EdgeRouteKind,
  ): { isGroup: boolean; groupId: string | null; candidateModels: string[] } {
    if (this.getAllKnownRawModelIds().has(requestedModel)) {
      return { isGroup: false, groupId: null, candidateModels: [requestedModel] };
    }
    if (!requestedModel.startsWith("group/")) {
      return { isGroup: false, groupId: null, candidateModels: [requestedModel] };
    }
    if (isNativeRoute(routeKind)) {
      throw new ApiError(
        "Edge model groups are not supported on native endpoints",
        "native_group_unsupported",
        400,
      );
    }
    const groupId = requestedModel.slice("group/".length);
    const group = getEdgeGroup(this.db, groupId);
    if (!group) {
      throw new ApiError(`Unknown model group "${requestedModel}"`, "not_found", 404);
    }
    if (!group.enabled) {
      throw new ApiError(`Model group "${requestedModel}" is disabled`, "group_disabled", 400);
    }
    return { isGroup: true, groupId, candidateModels: [...group.models] };
  }

  buildEligibleCandidates(opts: {
    candidateModels: readonly string[];
    routeKind: EdgeRouteKind;
    stream: boolean;
    anthropicBeta?: string | null;
    parsedBody?: unknown;
  }): { candidates: EligibleCandidate[]; conversionClientError: ClientInputError | null } {
    const config = this.getConfig();
    const ordered = this.orderedOrigins(config);
    const now = this.now();
    const candidates: EligibleCandidate[] = [];
    let firstConversionError: ClientInputError | null = null;
    let nonConversionEligibleSeen = false;

    for (let modelIndex = 0; modelIndex < opts.candidateModels.length; modelIndex++) {
      const candidateModel = opts.candidateModels[modelIndex];
      if (!candidateModel) continue;
      for (const origin of ordered) {
        const runnability = classifyOriginRunnability(origin, now);
        if (runnability === "unavailable") continue;
        const check = checkOriginModelEligibility({
          origin,
          candidateModel,
          routeKind: opts.routeKind,
          stream: opts.stream,
          anthropicBeta: opts.anthropicBeta ?? null,
          parsedBody: opts.parsedBody,
          now,
        });
        if (check.eligible) {
          nonConversionEligibleSeen = true;
          candidates.push({
            origin,
            runnability,
            modelIndex,
            candidateModel,
            resolvedModel: check.resolvedModel,
          });
        } else if (check.reason === "conversion_incompatible" && check.clientError) {
          firstConversionError ??= check.clientError;
        }
      }
    }

    return {
      candidates,
      conversionClientError: nonConversionEligibleSeen ? null : firstConversionError,
    };
  }

  pickNextCandidate(opts: {
    candidates: readonly EligibleCandidate[];
    routeKind: EdgeRouteKind;
    sticky: { originId: string; model: string } | null;
    sessionKey?: string | null;
    excludeOriginIds?: ReadonlySet<string>;
  }): SelectionResult {
    const config = this.getConfig();
    return selectCandidate({
      candidates: opts.candidates,
      strategy: config.strategy,
      originOrder: config.origin_order,
      routeKind: opts.routeKind,
      sticky: opts.sticky,
      ...(opts.sessionKey !== undefined ? { sessionKey: opts.sessionKey } : {}),
      ...(opts.excludeOriginIds ? { excludeOriginIds: opts.excludeOriginIds } : {}),
      now: this.now(),
    });
  }

  private matchesGeneration(origin: OriginRuntimeSnapshot, gen?: OriginGeneration): boolean {
    if (!gen) return true;
    if (gen.instanceId !== undefined && origin.instanceId !== gen.instanceId) return false;
    if (gen.revision !== undefined && origin.revision !== gen.revision) return false;
    return true;
  }

  snapshotOriginForSend(
    originId: string,
    expected?: OriginGeneration,
  ): { snapshot: EdgeSendSnapshot; knownHashes: OriginKnownHashCache } | null {
    const origin = this.origins.get(originId);
    if (!origin || origin.transport !== "http" || !origin.url || !origin.enabled) return null;
    if (!this.matchesGeneration(origin, expected)) return null;
    if (origin.models.length === 0) return null;
    if (classifyOriginRunnability(origin, this.now()) === "unavailable") return null;
    const secret = this.secrets.get(originId);
    if (!secret || !secretMatchesDestinations(secret, origin.url, origin.alt_urls)) return null;
    const apiKey = secret.key;

    const instanceId = origin.instanceId ?? 0;
    let entry = this.knownHashes.get(originId);
    if (!entry || entry.instanceId !== instanceId || entry.revision !== origin.revision) {
      entry = { instanceId, revision: origin.revision, cache: new OriginKnownHashCache() };
      this.knownHashes.set(originId, entry);
    }

    const orderedUrls =
      origin.routes && origin.routes.length > 0
        ? orderRoutesForSend(origin.routes, origin.active_url ?? origin.url, this.now())
        : [origin.url];
    const [primaryUrl = origin.url, ...alternateUrls] = orderedUrls;
    origin.active_url = primaryUrl;

    return {
      snapshot: {
        originId: origin.id,
        instanceId,
        revision: origin.revision,
        url: primaryUrl,
        ...(alternateUrls.length > 0 ? { alternateUrls } : {}),
        apiKey,
        capabilities: {
          server_version: origin.capabilities.server_version,
          decompress: [...origin.capabilities.decompress],
          codecs: [...origin.capabilities.codecs],
          pre_dispatch_marker: origin.capabilities.pre_dispatch_marker,
        },
      },
      knownHashes: entry.cache,
    };
  }

  recordRouteTransportFailure(
    originId: string,
    routeUrl: string,
    errorMessage: string,
    gen?: OriginGeneration,
  ): void {
    const origin = this.origins.get(originId);
    if (!origin || !origin.enabled || !origin.routes || !this.matchesGeneration(origin, gen)) {
      return;
    }
    const route = origin.routes.find((r) => r.url === routeUrl);
    if (!route) return;
    const nowTs = this.now();
    const prevUrl = origin.active_url ?? origin.url;
    recordRouteFailure(route, errorMessage, this.getConfig().cooldown_sec, nowTs);
    const best = selectBestRoute(origin.routes, prevUrl, nowTs);
    if (best) origin.active_url = best.url;
    const nextUrl = best?.url ?? null;
    if (nextUrl && nextUrl !== routeUrl) {
      logger.warn(
        `Edge ${origin.id} route failover: ${formatRouteHost(routeUrl)} -> ${formatRouteHost(nextUrl)} (${errorMessage})`,
        {
          originId: origin.id,
          fromUrl: routeUrl,
          toUrl: nextUrl,
          reason: "failover",
          detail: errorMessage,
        },
      );
    } else {
      logger.warn(
        `Edge ${origin.id} route failed: ${formatRouteHost(routeUrl)} (${errorMessage})`,
        {
          originId: origin.id,
          fromUrl: routeUrl,
          reason: "route-error",
          detail: errorMessage,
        },
      );
    }
  }

  recordRouteTransportSuccess(originId: string, routeUrl: string, gen?: OriginGeneration): void {
    const origin = this.origins.get(originId);
    if (!origin || !origin.enabled || !origin.routes || !this.matchesGeneration(origin, gen)) {
      return;
    }
    const route = origin.routes.find((r) => r.url === routeUrl);
    if (!route) return;
    const nowTs = this.now();
    const prevUrl = origin.active_url ?? origin.url;
    recordRouteSuccess(route, null, nowTs);
    const best = selectBestRoute(origin.routes, routeUrl, nowTs);
    if (best) {
      origin.active_url = best.url;
      logRouteSwitch({ origin, prevUrl, nextUrl: best.url, reason: "transport" });
    }
  }

  handleLegacyRollback(originId: string, revision: number, instanceId?: number): void {
    const origin = this.origins.get(originId);
    if (
      !origin ||
      !this.matchesGeneration(origin, {
        revision,
        ...(instanceId !== undefined ? { instanceId } : {}),
      })
    ) {
      return;
    }
    origin.capabilities = {
      ...origin.capabilities,
      decompress: [],
      codecs: [],
    };
    this.knownHashes.delete(originId);
    void this.probeOrigin(originId);
  }

  beginInflight(originId: string): () => void {
    const origin = this.origins.get(originId);
    if (!origin) return () => {};
    origin.inflight++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (origin.inflight > 0) origin.inflight--;
    };
  }

  recordSuccess(
    originId: string,
    ttftMs: number | null,
    metrics?: EdgeSendMetrics,
    gen?: OriginGeneration,
    attemptStartedAt?: number,
  ): void {
    const origin = this.origins.get(originId);
    if (origin && origin.enabled && this.matchesGeneration(origin, gen)) {
      if (originId === "local" && (!this.localBootstrapReady || origin.models.length === 0)) {
        if (metrics) this.recordCompressionMetrics(metrics);
        return;
      }
      const nowTs = this.now();
      const preserveNewerRetryAfter =
        origin.cooldown_is_retry_after &&
        origin.cooldown_until !== null &&
        origin.cooldown_until > nowTs &&
        attemptStartedAt !== undefined &&
        origin.retry_after_set_at != null &&
        origin.retry_after_set_at >= attemptStartedAt;
      if (!preserveNewerRetryAfter) {
        origin.consecutive_failures = 0;
        origin.cooldown_until = null;
        origin.cooldown_is_retry_after = false;
        origin.retry_after_set_at = null;
        origin.last_error = null;
        origin.state = "ready";
      }
      if (ttftMs !== null) {
        origin.ewma_ttft_ms = updateEwmaTtft(origin.ewma_ttft_ms, ttftMs);
      }
    }
    if (metrics) this.recordCompressionMetrics(metrics);
  }

  recordFailure(
    originId: string,
    opts: {
      status?: number | null;
      retryAfterHeader?: string | null;
      isAuthError?: boolean;
      errorMessage?: string;
      generation?: OriginGeneration;
    },
  ): void {
    const origin = this.origins.get(originId);
    if (!origin || !origin.enabled || !this.matchesGeneration(origin, opts.generation)) return;
    if (opts.status === 400 || opts.status === 404) return;
    if (opts.isAuthError || opts.status === 401 || opts.status === 403) {
      origin.state = "error";
      origin.last_error = opts.errorMessage ?? `Authentication failed (${opts.status ?? 401})`;
      this.sessions.invalidateOrigin(originId);
      return;
    }
    const cfg = this.getConfig();
    const nowTs = this.now();
    origin.consecutive_failures++;
    const cd = computeCooldown({
      consecutiveFailures: origin.consecutive_failures,
      cooldownSec: cfg.cooldown_sec,
      rateLimitCooldownSec: cfg.rate_limit_cooldown_sec,
      status: opts.status ?? null,
      retryAfterHeader: opts.retryAfterHeader ?? null,
      now: nowTs,
    });
    const nextUntil = nowTs + cd.cooldownMs;
    const activeExistingRetryAfter =
      origin.cooldown_is_retry_after &&
      origin.cooldown_until !== null &&
      origin.cooldown_until > nowTs;
    origin.state = "cooling";
    if (activeExistingRetryAfter) {
      origin.cooldown_until = Math.max(origin.cooldown_until ?? nextUntil, nextUntil);
      origin.cooldown_is_retry_after = true;
      if (cd.isRetryAfter) origin.retry_after_set_at = nowTs;
    } else {
      origin.cooldown_until = nextUntil;
      origin.cooldown_is_retry_after = cd.isRetryAfter;
      if (cd.isRetryAfter) origin.retry_after_set_at = nowTs;
    }
    if (opts.errorMessage) origin.last_error = opts.errorMessage;
  }

  recordCompressionMetrics(metrics: EdgeSendMetrics): void {
    this.stats.requests++;
    this.stats.plainBytes += metrics.plainBytes;
    this.stats.wireBytes += metrics.wireBytes;
    if (metrics.codec === "cas-v1+zstd") {
      this.stats.casRequests++;
      this.stats.casReusedRefs += metrics.casReusedRefs;
      this.stats.casTotalRefs += metrics.casTotalRefs;
    }
  }

  getSticky(sessionKey: string): { originId: string; model: string } | null {
    const ttlMs = this.getConfig().session_ttl_sec * 1000;
    return this.sessions.get(sessionKey, this.now(), ttlMs);
  }

  setSticky(
    sessionKey: string,
    originId: string,
    model: string,
    protocol: string,
    target: string,
    gen?: OriginGeneration,
  ): void {
    const origin = this.origins.get(originId);
    if (!origin || !origin.enabled || !this.matchesGeneration(origin, gen)) return;
    if (originId === "local" && (!this.localBootstrapReady || origin.models.length === 0)) return;
    const ttlMs = this.getConfig().session_ttl_sec * 1000;
    this.sessions.set(sessionKey, { originId, model, protocol, target }, ttlMs, this.now());
  }

  private assertEdgeEnabled(): void {
    if (!this.enabled) {
      throw new ApiError(
        "Raven Edge is disabled in proxy mode. Restart with --mode hybrid or --mode edge.",
        "mode_unsupported",
        409,
      );
    }
  }
}
