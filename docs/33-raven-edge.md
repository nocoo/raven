# 33 - Raven Edge: Local Multi-Origin Scheduler & Compressed Transport

Raven Edge is a local-first multi-origin scheduling, credential-isolation, and
compressed transport layer built into the Raven monorepo. It lets a workstation
running Magpie (or direct AI clients) connect to a **single local Raven
endpoint** while Raven Edge manages the built-in local Copilot proxy alongside
multiple remote Raven servers (`jp4`, `jp6`, etc.), pins sessions to one origin
where valid, isolates remote `rk-*` credentials from Magpie, and compresses
cross-network uploads across all protocols (`/v1/chat/completions`,
`/v1/responses`, `/v1/messages`, `/v1beta/models/*`, `/v1/embeddings`, and native
`/v1/{systemone,decisions,images/*}`).

## 1. Motivation & Problem Statement

Measured across 7 days of workstation traffic from Magpie to remote Raven nodes
(`jp4.via.mt`, `jp6.via.mt` behind Cloudflare + Caddy):

- Mean upload size is 1.45–1.83 MB (p90 > 3.1 MB); 53%–76% of requests exceed
  1 MB; 87%–93% of recent bytes are compressible JSON text, while screenshot
  sessions repeat multi-MB base64 payloads on every turn.
- On weak cross-border links (p10 effective upload 74–133 KB/s), upload latency
  accounts for 28%–51% of TTFT (p99 33–47 s), triggering upstream first-token
  timeouts (502/504) and retry amplification.
- Magpie sends plaintext HTTP bodies to custom providers and requires every
  remote Raven server to be configured as a separate provider with its raw
  `rk-*` key stored in Magpie's `providers.json`, duplicating ~11 per-model
  `auto/*` groups and leaving stale node references whenever VPS hosts rotate.

Controlling both ends of the cross-border hop (`Local Raven Edge ↔ Remote Raven
Server`) solves compression, credential isolation, and origin lifecycle cleanly
while preserving Magpie's cross-vendor routing groups above Edge.

## 2. Design Principles & Non-Goals

### Principles

1. **Single global scheduling configuration**: One `EdgeConfig` governs
   scheduling strategy (`auto`, `order`, `balanced`), global `origin_order`,
   timeouts, cooldowns, and compression across all models and groups. No
   per-group origin ordering exists.
2. **Local-first automatic priority**: The local Copilot engine (`local`) is
   managed inside Edge. Under `strategy: "auto"` (distinct from the removed
   virtual `auto` model alias), any eligible healthy `local` candidate strictly
   outranks every remote origin—including after `local` recovers from cooldown
   and during multi-model group resolution (except origin-bound Responses
   continuations; see §5.5).
3. **Edge-only mode is first-class**: `RAVEN_MODE=edge` (or `--mode edge`)
   starts with zero GitHub/Copilot authentication, zero local Copilot catalog
   or SOCKS5 bridge, and zero access to `github_token`.
4. **Strict 3-surface parity**: CLI, TUI (`in-process` and `attach`), and Web
   Dashboard expose identical Edge management capabilities over one shared
   management service and `/api/edge/*` contract.
5. **Strict credential & wire isolation**: Remote `rk-*` secrets live only in
   Raven's `0600` private secret file (`edge_secrets.json`), are never written
   to SQLite, logs, or `GET` responses, and are bound to immutable destination
   snapshots so a URL change can never transmit a previous secret to a new host.
6. **Preservation of existing Raven invariants**:
   - Client API keys (`RAVEN_API_KEY` / DB `rk-*`) remain separate from
     `RAVEN_INTERNAL_KEY`; auth is never weakened when the DB is empty.
   - Admission uses key + IP whitelist only (no legacy routing-rule or quota
     subsystems removed in schema v2).
   - Raw model IDs are never silently rewritten; native
     `/v1/{systemone,decisions,images/{generations,edits}}` remain single-shot,
     no-conversion, no-redirect, raw-body passthrough.
   - 7-layer architecture boundaries are enforced mechanically in
     `dependency-cruiser.config.cjs`.

### Non-Goals

- Replacing Magpie's multi-vendor subscriptions, cross-vendor routing groups,
  MCP routing, or agent config writers.
- Implementing Magpie's private `remote-magpie` / RFC 9842 `dcz` anchor format
  inside Raven.
- Lossy prompt pruning or image re-encoding (which breaks Copilot prompt cache).
- Upstream `ws:/responses` bridging from VPS Raven to GitHub Copilot (tracked
  as an orthogonal follow-up phase).

## 3. Topology, Runtime Modes & Lifecycle

```
AI Clients (Claude Code / Codex / Pi / Gemini CLI)
                     │
                     ▼
        [Optional: Local Magpie]
   • Cross-vendor groups (coding / steering / fast / bot / workflow)
   • Single custom provider: "raven" -> http://127.0.0.1:7024
     (local-only rk-* client key; zero remote keys in Magpie)
                     │  loopback plaintext (~1 ms)
                     ▼
         [Local Raven (hybrid or edge mode)]
   • Manages local origin (in-process) + N remote Raven proxy origins
   • Single global EdgeConfig + session affinity + circuit breaker
   • Unified model catalog + Edge model groups (group/<id>)
   • Compresses remote hops only (cas-v1 + zstd); local skips loopback HTTP
                     │
     ┌───────────────┼───────────────────────┐
     │ in-process    │ HTTPS + cas-v1/zstd   │ HTTPS + cas-v1/zstd
     ▼               ▼                       ▼
[Local Copilot]  [raven-jp4 (proxy mode)]  [raven-jp6 (proxy mode)]
                     │                       │
                     ▼                       ▼
               GitHub Copilot          GitHub Copilot
```

### 3.1 Mode Selection & Precedence

`loadConfig()` in `packages/proxy/src/config.ts` parses `runtimeMode`:

- Precedence: CLI `--mode <proxy|hybrid|edge>` > `RAVEN_MODE` env var > default
  `"proxy"`.
- Any unknown mode value exits immediately with code `1` and an explicit error
  before touching files or ports.

### 3.2 Startup Lifecycle, Non-Blocking Hybrid Bootstrap & Teardown

`lib/paths.ts` separates `ensureConfigDir()` (`0700` dir creation, all modes)
from `ensureGitHubTokenFile()` (`0600` token file creation, `proxy` / `hybrid`
only). `edge` mode never creates or reads `github_token`.

| Startup / Runtime Step | `proxy` (default) | `hybrid` | `edge` |
| --- | --- | --- | --- |
| `ensureConfigDir()`, SQLite (`initDatabase` + `initSchema` v3), `startRequestSink`, `startHistoryRetention`, `cacheIPWhitelist`, `cacheCorsSettings` | Sync before listen | Sync before listen | Sync before listen |
| Load `edge_secrets.json`, validate `db_id` binding, reconcile `edge_origins`, start `EdgeService`, bind HTTP listener & `/api/*` | Skipped (`proxy` stays independent of Edge secret files) | Sync before listen; remote probes run asynchronously | Sync before listen (< 100 ms local cold start); remote probes run asynchronously |
| Local Copilot bootstrap (`ensureGitHubTokenFile`, `cacheVersions`, `cacheOptimizations`, `cacheServerTools`, `cacheSocks5Settings`, SOCKS5 bridge, `setupGitHubToken`, `setupCopilotToken`, `restoreCopilotCatalog`, `startCopilotCatalogRefresh`) | Sync before listen (existing fail-fast behavior preserved) | **Non-blocking, cancellable background bootstrap** (see below) | **Skipped completely** |
| Server decompression (`decompress`) & `cas-decode` | Enabled (advertises `decompress` + `cas-v1`) | Inbound `decompress` only (does **not** advertise or accept inbound `cas-v1`) | Inbound `decompress` only (does **not** advertise or accept inbound `cas-v1`) |

**Non-blocking `hybrid` local bootstrap & recovery rules**:

1. Listening and remote Edge traffic start immediately without blocking on
   GitHub device flow, 5-second version discovery (`services/versions.ts`), or
   Copilot JWT fetch.
2. If `edge_local_enabled === false`, local bootstrap is skipped (`local` state
   = `disabled`); toggling `local` enabled via `PUT /api/edge/origins/local`
   starts the background bootstrap.
3. Local bootstrap runs under a dedicated `localBootstrapController`
   (`AbortController`):
   - **Missing/empty `github_token`**: **Never** starts an interactive device
     flow poll that blocks forever in `hybrid` mode. Marks `local` as
     `unauthenticated` and logs an actionable notice; remotes and management API
     remain fully operational.
   - **Version discovery**: Runs with an independent 2 s timeout, falling back
     to built-in versions without delaying auth.
   - **SOCKS5 bridge failure**: If SOCKS5 is enabled and fails to start in
     `hybrid` mode, marks `local` as `bridge_error` (does **not** call
     `process.exit(1)`), leaving remotes available.
   - **Initial Copilot JWT failure**: Marks `local` as `auth_error` and
     schedules a bounded exponential backoff retry timer (`15s → 30s → 60s →
     300s`, cancellable on shutdown) until `setupCopilotToken()` succeeds and
     hands off to the token sentinel. Users can also trigger an immediate retry
     via `POST /api/edge/origins/local/reconnect` (or `probe`/`reset`).
   - **Local identity lifecycle (`incarnation` & `revision`)**: Built-in `local`
     maintains an immutable `incarnation` (UUIDv4), monotonic `revision`, and
     `accountFingerprint = sha256(githubHost + "\0" + githubUserLogin)` matching
     remote origins. Disabling `local`, triggering `reconnect`, or authenticating
     a different `accountFingerprint` cancels obsolete bootstrap work, rotates
     `local.incarnation` (or bumps `revision`), purges `local` sticky and
     continuation bindings, and requires a fresh catalog verification bound to
     the new `(incarnation, revision)` before `local` re-enters `healthy` (never
     reusing a previous account's stale DB catalog).
   - **Teardown (`SIGINT` / `SIGTERM`)**: Cancels `localBootstrapController`,
     aborts in-flight probes/timers, stops catalog refresh, sentinel, and
     SOCKS5 bridge cleanly before exiting.

**Liveness vs Readiness**:

- **Liveness** (`GET /health`, `GET /api/live`): Reports process + SQLite health,
  `runtime_mode: "proxy" | "hybrid" | "edge"`, and `edge_enabled: boolean`.
  Returns `200` immediately even with zero origins or cold remote probes.
- **Readiness** (`GET /api/edge/status`): Reports `ready: boolean` (true iff at
  least one enabled origin has a verified catalog). When no eligible origin can
  serve an AI request, AI endpoints return `503` `{ error: { type:
  "edge_no_eligible_origin", message } }` (Google `503 UNAVAILABLE` on `/v1beta/*`).

### 3.3 Mode-Specific Route, Settings & Client Gate Map

In `edge` mode, **every** local Copilot, version-fetch, optimization,
server-tool, and SOCKS5 operation is hard-blocked server-side—even when booting
against an existing `hybrid` SQLite database:

| Route / Operation | `proxy` | `hybrid` | `edge` |
| --- | --- | --- | --- |
| `GET /api/live` | `runtime_mode: "proxy"`, `edge_enabled: false` | `runtime_mode: "hybrid"`, `edge_enabled: true` | `runtime_mode: "edge"`, `edge_enabled: true` |
| `GET /api/sentinel-status` | Live sentinel status | Live sentinel status (or `unauthenticated` / `bootstrapping`) | Static `{ active: false, state: "disabled", runtime_mode: "edge" }` |
| `GET /api/copilot/user`, `GET /api/copilot/models`, `POST /api/copilot/models/refresh` | Enabled | Enabled (returns `503` if `local` unauthenticated) | `409` `{ error: { type: "mode_unsupported", message } }` |
| `GET/PUT/POST /api/settings/socks5*` | Enabled | Enabled | `409 mode_unsupported` (bridge never starts) |
| `PUT /api/settings` & `DELETE /api/settings/:key` | All `SETTING_SPECS` keys allowed | All `SETTING_SPECS` keys allowed | **Allowlist only**: `history_retention_days`, `cors_enabled`, `cors_allowed_origins`. All Copilot keys (`vscode_version`, `copilot_chat_version`, `opt_*`, `tool_call_debug`, `st_web_search_*`) rejected with `409 mode_unsupported` on **both `PUT` and `DELETE`** (never invokes `cacheVersions`, `cacheOptimizations`, `cacheServerTools`) |
| `GET /api/connection-info` | Local Copilot catalog (`{ base_url, endpoints, models, model_list, runtime_mode }`) | Effective Edge catalog + groups (same schema + `runtime_mode`; `[]` if empty) | Effective Edge catalog + groups (same schema + `runtime_mode`; `[]` if empty) |
| `/api/edge/*` | `GET /api/edge/status` returns `{ runtime_mode: "proxy", enabled: false }`; mutations return `409 mode_unsupported` | Full CRUD + status + probe + reset + local reconnect + sessions | Full CRUD + status + probe + reset + sessions (`local` absent) |
| TUI (`packages/tui` — both `in-process` & `attach`) | Existing tabs; Edge tab read-only notice | All tabs + Edge tab | Fetches `getLive()` first to learn `runtime_mode`; in `edge` mode **never** batches `getSocks5()`, `getSentinelStatus()`, `getCopilotUser()`, or `getCopilotModels()` into Overview/Settings/Copilot polls; Copilot tab renders `Edge-only mode` notice |
| Dashboard (`packages/dashboard`) | Existing pages; `/edge` read-only notice | All pages + `/edge` | Reads `runtime_mode` from `/api/live` before issuing mode-specific fetches; `/copilot/models`, `/copilot/account`, `/settings/proxy`, `/settings/server-tools`, and Copilot sections of `/settings` render `Edge-only mode` without firing Copilot/SOCKS5/Server-Tool API calls; `/models` remains request analytics; `/connect` uses effective `/api/connection-info` |

## 4. Configuration, Data Model & Credential Isolation

### 4.1 Single Global Edge Configuration (`EdgeConfig`)

Stored as one JSON record in SQLite `settings` under key `edge_config`:

```ts
export type EdgeStrategy = "auto" | "order" | "balanced";
export type EdgeCompressionMode = "auto" | "cas-zstd" | "zstd" | "off";

export interface EdgeConfig {
  config_version: number;            // monotonic integer for optimistic concurrency
  strategy: EdgeStrategy;            // default: "auto"
  origin_order: string[];            // global priority order, default: ["local", ...remoteIds]
  session_ttl_sec: number;           // default: 1800 (60..86400)
  connect_timeout_ms: number;        // pre-send connect/TLS timeout, default: 8000 (1000..60000)
  request_deadline_ms: number;       // total wall-clock budget before commit, default: 55000 (5000..300000)
  stream_idle_timeout_ms: number;    // max silence between chunks after commit, default: 120000 (10000..600000)
  cooldown_sec: number;              // base 5xx/transport cooldown, default: 30 (5..3600)
  rate_limit_cooldown_sec: number;   // fallback 429 cooldown without Retry-After, default: 60 (5..3600)
  compression: EdgeCompressionMode;  // default: "auto"
}
```

Serialization & ordering invariants:

- All mutations to `edge_config`, `edge_origins`, and `edge_groups` serialize
  through **one** shared `edgeConfigMutex` so concurrent edits from CLI, TUI,
  and Dashboard cannot race or drop newly added origins from `origin_order`.
- `PUT /api/edge/config` accepts an optional `expected_version` (when supplied
  and mismatched, returns `409 config_conflict`) and increments
  `config_version` on every commit.
- `origin_order` validation rejects duplicates and unknown IDs; any currently
  configured origin omitted from a `PUT` payload is rejected (`400
  incomplete_origin_order`). In `edge` mode, if `"local"` exists in stored
  `origin_order` while clients submit a complete permutation of remote IDs,
  the server **preserves `"local"` at its stored relative index** across
  `hybrid → edge → hybrid` transitions.

### 4.2 Origins, Immutable Incarnations, Versioned Secrets & Atomic Dispatch Snapshots

SQLite table (`SCHEMA_VERSION = 3`):

```sql
CREATE TABLE IF NOT EXISTS edge_origins (
  id TEXT PRIMARY KEY,              -- ^[a-z0-9][a-z0-9_-]{0,31}$; "local" reserved
  incarnation TEXT NOT NULL UNIQUE, -- immutable UUIDv4 assigned on creation (never reused on delete/recreate)
  name TEXT NOT NULL,
  url TEXT NOT NULL,                -- normalized https://... or loopback http://...
  enabled INTEGER NOT NULL DEFAULT 1,
  secret_ref TEXT NOT NULL,         -- "<incarnation>:<uuid>" pointer into edge_secrets.json
  key_prefix TEXT NOT NULL,         -- redacted display only, e.g. "rk-b123...0a8d"
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

Private secret file (`edge_secrets.json`) & multi-DB/multi-process safety:

- Path: `RAVEN_EDGE_SECRETS_PATH` or `path.join(getConfigDir(), "edge_secrets.json")`.
- Ownership binding: `edge_secrets.json` stores
  `{ "version": 1, "db_id": "<uuid>", "keys": { "<secret_ref>": "<api_key>" } }`
  paired 1:1 with `settings["edge_db_id"]` in SQLite. If a process opens a
  secret file whose `db_id` does not match the database's `edge_db_id`, it
  **fails closed** (refuses to mutate or GC the secret file and marks remote
  origins `secret_missing`) so two DBs pointing at one secret file can never
  delete each other's keys.
- Cross-process lock: File mutations acquire an exclusive lockfile
  `<secrets_path>.lock` (`O_CREAT | O_EXCL | 0o600` with PID/timestamp stale
  lock check) inside `edgeConfigMutex`.
- Crash durability: Write temp file with `O_CREAT | O_EXCL | 0o600` →
  `fsync(tmpFd)` → `rename(tmp, target)` → `fsync(parentDirFd)`, **then**
  commit the SQLite transaction.
- Corrupt or unreadable secret file fails closed (`secret_missing` on all
  remote origins; surfaced via `/api/edge/status`, never silently bypassed).
- Plaintext keys are never written to SQLite, logs, or API responses.

**Immutable Dispatch Snapshot & Deferred Secret GC**:

- Every request selection atomically captures an immutable
  `OriginDispatchSnapshot`:
  `{ originId, incarnation, revision, secretRef, url, apiKey, capabilities, models }`
  and increments an in-memory reference count `activeRefs[secretRef]++`
  (decremented in `finally` after the response/stream completes).
- A single wire send **only** reads `url` and `apiKey` from its captured
  snapshot—never re-reading mutable origin state after an `await`.
- Before initiating any *subsequent* network send on the same origin (e.g., a
  `cas-v1` `409` repair), Edge verifies `current.incarnation ===
  snapshot.incarnation && current.revision === snapshot.revision`; if the
  origin was rotated, disabled, or deleted mid-flight, the repair is aborted
  immediately without touching the new destination.
- Physical pruning of obsolete `secret_ref` entries from `edge_secrets.json`
  runs only once `activeRefs[oldSecretRef] === 0` (or on next startup GC once
  the `db_id` check passes).

**Destination-binding & async publication state transitions**:

| Event / Mutation | Required Fields | State Transition (under `edgeConfigMutex`) |
| --- | --- | --- |
| `POST /api/edge/origins` | `id`, `name`, valid `url`, non-empty `api_key` (`"local"` → `400`) | Generate fresh `incarnation`, `revision = 1`, `secret_ref`. Persist secret → commit SQLite + append `origin_order`. Runtime state = `unverified` (non-routable). Launch async probe tagged `(incarnation, revision, opSeq)`. |
| `PUT /api/edge/origins/:id` (`name` only; normalized `url` unchanged, `api_key` omitted) | `name` | Retain `incarnation`, `secret_ref`, `catalog`; update `name`. |
| `PUT /api/edge/origins/:id` (`enabled: false`) | `enabled: false` | `revision++`, immediately clear sticky bindings, continuation bindings, and in-flight probes for `:id`; exclude from eligibility. |
| `PUT /api/edge/origins/:id` (`enabled: true` from disabled) | `enabled: true` | `revision++`, set runtime state = `unverified` (must pass fresh probe for `(incarnation, revision)` before routing traffic). |
| `PUT /api/edge/origins/:id` (`api_key` rotated; normalized `url` unchanged) | Non-empty `api_key` | Write new `secret_ref`, `revision++`, clear `knownHashes`, `sessions`, `continuations`, `catalog`, `capabilities`, set `unverified`, trigger probe, defer GC of old `secret_ref` until `activeRefs === 0`. |
| `PUT /api/edge/origins/:id` (**normalized `url` changed**) | New valid `url` + **mandatory non-empty replacement `api_key`** (omitting `api_key` → `400 destination_change_requires_key`) | Write new `secret_ref`, `revision++`, clear `knownHashes`, `sessions`, `continuations`, `catalog`, `capabilities`, set `unverified`, trigger probe, defer GC of old `secret_ref`. |
| `PUT /api/edge/origins/local` (`hybrid` only) | `enabled: boolean` | Update `edge_local_enabled`. Disabling rotates `local.incarnation`, cancels in-flight local bootstrap, and clears `local` sticky/continuation bindings. Re-enabling starts fresh bootstrap + catalog verification under a new `local.incarnation` before re-admission. In `edge` mode → `404`. |
| `DELETE /api/edge/origins/:id` | — (`"local"` → `400`) | Delete SQLite row, prune `origin_order`, cancel active probes, purge runtime state, defer GC of `secret_ref` until `activeRefs === 0`. |
| Any async completion (probe, catalog refresh, CAS ack, health update, affinity/continuation write) | Tagged `(incarnation, revision)` + domain-scoped sequence where applicable | Always requires exact `(incarnation, revision)` match. Replacement-snapshot domains enforce per-domain monotonic watermarks (`catalogFetchSeq` per origin; `affinitySeq` per `scopedKey`). Independent key/set inserts (Responses `(clientApiKeyId, responseId)` bindings and CAS `knownHashes` updates) check `(incarnation, revision)` only—never suppressed by a shared cross-request watermark. |

URL validation rules:

- Remote URLs must be `https://` with no userinfo, query, or fragment.
  `http://` is permitted **only** for explicit loopback (`127.0.0.1`,
  `localhost`, `[::1]`). Trailing `/` and `/v1` are stripped on normalization.

### 4.3 Edge Model Groups (`edge_groups` Table)

```sql
CREATE TABLE IF NOT EXISTS edge_groups (
  id TEXT PRIMARY KEY,              -- ^[a-z0-9][a-z0-9._-]{0,63}$ (exposed as "group/<id>")
  name TEXT NOT NULL,
  models_json TEXT NOT NULL,        -- JSON array of >= 1 distinct raw model IDs; no "group/" nesting
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

Rules:

- External identifier is `group/<id>`. Creation/updates reject empty arrays,
  duplicates, nested `group/*` entries, or any `group/<id>` matching a known
  raw model ID (`400 validation_error`).
- **Collision-safe resolution & projection**:
  - Exact raw model ID lookup across enabled origins always wins over
    `edge_groups`.
  - If an upstream catalog later introduces a literal `group/<x>` raw ID,
    `GET /v1/models` and `GET /v1beta/models` omit the shadowed Edge group so
    returned model IDs remain strictly unique (`scripts/verify-live-proxy.ts:98–106`),
    and `GET /api/edge/groups` surfaces `shadowed_by_raw_model: true`.
  - Native endpoints reject requests that resolve to an Edge group (`400
    native_group_unsupported`) while allowing any literal raw model ID declared
    in the catalog.
- Requesting an unknown `group/<id>` returns `404 model_not_found`; a disabled
  group returns `400 group_disabled`; an enabled group with zero eligible
  origins returns `503 edge_no_eligible_origin`.

### 4.4 SQLite Schema Migration (v2 → v3) & Audit Ownership

- **`db/requests.ts` & `core/api-types.ts` & `db/request-sink.ts`**:
  Append 6 nullable columns to `EXTRA_COLUMNS`, `RequestRecord`
  (`core/api-types.ts`), `REQUEST_COLS`, `INSERT_SQL`, and `db/request-sink.ts`:
  `origin_id TEXT`, `codec TEXT`, `plain_bytes INTEGER`, `wire_bytes INTEGER`,
  `cas_reused_refs INTEGER`, `cas_put_blobs INTEGER`. This lets both live
  in-memory gauges and historical SQLite queries compute `saved_pct` and
  `cas_hit_rate` accurately.
- **`util/logger.ts` & `packages/tui/src/model/types.ts`**:
  Extend `LogEventType` with `"edge_attempt"` for per-attempt diagnostics.
- **`db/schema.ts` (`SCHEMA_VERSION = 3`)**:
  1. **Fresh DB (`user_version === 0`)**: Create all v3 tables atomically and
     stamp `PRAGMA user_version = 3`.
  2. **`user_version === 1`**: Run `migrateV1ToV2(db)` which explicitly stamps
     **`PRAGMA user_version = 2`** (hardcoded `2`, **never** `SCHEMA_VERSION`),
     commits, and then falls through into `migrateV2ToV3(db)`. A crash between
     the two transactions leaves a clean v2 DB that resumes into v3 on reopen.
  3. **`user_version === 2`**: Run `migrateV2ToV3(db)` transactionally
     (create `edge_origins`, `edge_groups`, initialize `edge_db_id`, verify
     foreign keys, stamp `PRAGMA user_version = 3`).
  4. **`user_version === 3`**: Verify foreign keys and ensure `settings` /
     `key_ip_policies`.
- **Single logical request log ownership (across all execution paths)**:
  - Extend `RequestContext` (`core/context.ts`) with optional `emitLogs?:
    boolean` (default `true`) and `onComplete?: (outcome: RequestOutcome) => void`.
  - In `hybrid`/`edge` mode, **Edge owns the single `requestId`**, emits the
    sole `request_start`, and emits the sole terminal `request_end` (the only
    event persisted by `db/request-sink.ts`).
  - For `local` execution (`generation.ts`, `gemini/route.ts`,
    `embeddings/route.ts`, `composition/index.ts`, `core/runner.ts`,
    `strategies/support/server-tools.ts`), the injected local continuation runs
    with `emitLogs: false` and invokes `onComplete` at actual terminal
    completion (after SSE EOF, cancellation, tool loop finish, or error). Edge
    merges the local outcome with `origin_id: "local"`, `codec: "none"`,
    `plain_bytes`, and `wire_bytes: plain_bytes` and emits the one `request_end`.
  - Remote attempts emit `edge_attempt` logs; Edge emits one `request_end` on
    actual stream EOF / cancel / error with `model` = client-requested model
    (including `group/<id>`), `resolved_model` = executed raw model,
    `origin_id`, `codec`, `plain_bytes`, cumulative `wire_bytes`,
    `cas_reused_refs`, and `cas_put_blobs`.

## 5. Scheduling, Eligibility, Affinity & Protocol Matrix

### 5.1 Catalog Snapshots, Staleness & Anti-Cycle Protection

Each enabled origin holds an isolated `OriginCatalogSnapshot` tagged with
`(incarnation, revision, fetchSeq)`:

- **Remote freshness**: Refreshed on probe, every 10 minutes, and on demand.
  Transitions to `stale` after 30 minutes without a successful refresh.
- **Local freshness (`hybrid`)**: Tracks `copilot_catalog_refreshed_at` from
  `db/copilot-catalog.ts`; transitions to `stale` if `> 2 hours` old without
  refresh (still usable under `stale` tier if non-empty).
- **Anti-cycle enforcement**:
  - Every Raven instance emits `X-Raven-Mode: proxy|hybrid|edge` and a per-boot
    `X-Raven-Instance-Id: <uuid>` on `GET /health` and `GET /v1/models`.
  - Remote probes accept only `X-Raven-Mode: proxy` (or legacy Raven servers
    omitting `X-Raven-Mode`). Targets advertising `edge` or `hybrid`, or
    matching our own `X-Raven-Instance-Id`, are marked `invalid_target` and
    excluded.
  - **Active hop protection** (mounted on authenticated AI data routes in
    `app.ts` before Edge dispatch):
    - Parse inbound `X-Raven-Hop` (optional positive integer; malformed → `400`).
    - Any mode receiving `X-Raven-Hop >= 2` → reject `508 Loop Detected` (with
      `X-Raven-Pre-Dispatch: 1`).
    - Any scheduling mode (`hybrid` or `edge`) receiving `X-Raven-Hop >= 1` →
      reject `508 Loop Detected` (blocks cycles even if a previously verified
      remote flips from `proxy` to `hybrid`/`edge` or omits discovery headers).
    - Edge writes `X-Raven-Hop: String(inboundHop + 1)` on every outbound
      remote request.

**Union projections**:

- `GET /v1/models`: Deduplicated union of raw models across verified enabled
  origins (conservative `min()` for `max_input_tokens` / `max_output_tokens`
  when origins differ; raw fields preserved) plus non-shadowed enabled
  `group/<id>` entries.
- `GET /v1beta/models` and `GET /v1beta/models/:model{.+}`: Only Chat-capable
  raw models and non-shadowed enabled groups containing ≥ 1 Chat-capable
  candidate, preserving `name`, `baseModelId`, `displayName`, `inputTokenLimit`,
  `outputTokenLimit`, `supportedGenerationMethods`.

### 5.2 Per-Origin Protocol & Payload Eligibility Filter

Before ranking or group expansion, Edge evaluates each `(origin, candidateModel)`
pair independently against `origin`'s own snapshot:

1. **Origin state**: Must be `enabled`, verified (`catalog !== null`), and not
   hard-excluded (`unverified`, `secret_missing`, `invalid_target`,
   `unauthenticated`, `bridge_error`, `auth_error` within cooldown, or
   `half_open` probe already claimed by another request).
2. **Exact membership check (mandatory before `pickStrategy`)**:
   - For Anthropic (`/v1/messages`, `/v1/messages/count_tokens`), resolve
     aliases against this origin's model IDs:
     `resolved = resolveAgainstCatalog(translateModelName(candidateModel, anthropicBeta), originModelIds)`.
   - For all other protocols, `resolved = candidateModel`.
   - Look up `entry = origin.models.find(m => m.id === resolved)`. **If
     `!entry`, immediately eliminate `(origin, candidateModel)`**—absent models
     never fall through to `pickStrategy`'s empty-catalog default or static
     `evidence`.
3. **Capability-type & strategy check**:
   - For `/v1/embeddings` / `/embeddings`: require `entry.capabilities?.type ===
     "embeddings"` or `supported_endpoints` declaring `/embeddings` /
     `/v1/embeddings`.
   - For conversational / generation routes (`/v1/chat/completions`,
     `/chat/completions`, `/v1/responses`, `/v1/messages`,
     `/v1/messages/count_tokens`, `/v1beta/models/*:generateContent`,
     `:streamGenerateContent`, `:countTokens`): **reject any entry whose
     `entry.capabilities?.type` is present and not `"chat"`** (e.g., an
     `"embeddings"` entry with no conversational endpoint declaration is
     eliminated before `pickStrategy`, matching `routes/gemini/route.ts:34–45`).
   - For native routes (`/v1/systemone`, `/v1/decisions`,
     `/v1/images/generations`, `/v1/images/edits`): require `entry.supported_endpoints`
     to declare the exact native path.
   - Invoke `pickStrategy({ protocol, model: resolved, models: [entry], stream,
     anthropicBeta, imageEndpoint })` passing **only `[entry]`** and `evidence`
     filtered strictly to `entry.id` so static evidence stays subordinate to
     membership. Eliminate on `reject`.
4. **Payload conversion compatibility pre-check (pure, reusing exact execution adapters from `strategies/translated.ts:183–225`)**:
   - When `decision` selects a conversion strategy, run the **exact** pure
     adapter validation/preparation function used at execution time so preflight
     can never drift from execution:
     - `copilot-translated` (`messages-to-chat`) → `translateToOpenAI` (`protocols/translate/non-stream-translation.ts`).
     - `protocol-converted` (`messages-to-responses`) → `messagesToResponsesPayload`
       (`protocols/cross-format/messages-to-responses.ts:36–57`), which runs
       `rejectUnsupportedMessages`, `translateToOpenAI`, explicit non-empty
       `stop_sequences` rejection, `assertChatViaResponsesSupported`, and
       `chatRequestToResponses`.
     - `copilot-chat-via-responses` or `protocol-converted` (`chat-to-responses`) →
       `assertChatViaResponsesSupported` + `chatRequestToResponses`
       (`protocols/chat-responses/request.ts:47–93`) **only**—never
       `rejectUnsupportedChat`, preserving supported `response_format`
       (`json_object`, `json_schema`, `text`) while rejecting unsupported
       non-empty `stop` and `n !== 1`.
     - `protocol-converted` (`chat-to-messages`) → `chatRequestToMessages`
       (`protocols/cross-format/chat-messages.ts:17–22`, which invokes
       `rejectUnsupportedChat`).
     - `protocol-converted` (`responses-to-chat`) → `responsesRequestToChat`.
     - `protocol-converted` (`responses-to-messages`) →
       `chatRequestToMessages(responsesRequestToChat(req))`.
     - `gemini-chat` (`gemini-to-chat`) → `parseGeminiRequest` + `geminiToChat`
       (`strategies/translated.ts:212–216`).
   - If the payload is valid for the client protocol but the selected
     conversion adapter throws `ClientInputError` (e.g., Responses `prompt` /
     `encrypted_content`, Messages non-empty `stop_sequences` on a
     Responses-only origin, or Chat non-empty `stop` on a Responses-only
     origin), eliminate that conversion-only `(origin, candidateModel)` pair so
     a compatible native origin can win. If **all** eligible origins fail only
     due to conversion incompatibility, return the canonical `400`
     `ClientInputError`.
5. Each hop independently enforces its own API key and IP whitelist admission.

### 5.3 Single Deterministic Selection Table

Partition eligible `(origin, model)` pairs `E` (preserving group `modelIndex`)
into 3 freshness/health tiers:
- **Tier 1 (`ready_fresh`)**: `origin` is `healthy` (or acquires exclusive
  `half_open` probe slot) AND catalog is `fresh`.
- **Tier 2 (`ready_stale`)**: `origin` is `healthy` (or acquires `half_open`
  slot) AND catalog is `stale`.
- **Tier 3 (`cooling_fallback`)**: `origin` is `cooling` (NOT `auth_error`, NOT
  in explicit `Retry-After`, NOT `half_open_busy`), eligible only for
  conversational non-native, non-continuation endpoints when Tier 1 and Tier 2
  are both empty.

| Case / Strategy | Precedence Rule (deterministic top-to-bottom) |
| --- | --- |
| **Responses stateful continuation** (`previous_response_id` present; §5.5) | Bypass tiers. Must match recorded `(originId, incarnation, revision, resolvedModel)` in `Tier 1 ∪ Tier 2` with native `/responses` capability. Otherwise return `400 previous_response_not_found`. Never migrates to `local`, never changes model, never fails over. |
| **`strategy === "auto"`** | **1. Local-first across all ready tiers (`Tier 1 ∪ Tier 2`)**: If `Tier 1 ∪ Tier 2` contains any pair with `origin === "local"`, restrict to those `local` pairs and pick lowest `modelIndex` (guarantees healthy eligible `local` strictly outranks every remote—even when `local` is `stale` and a remote is `fresh`, after `local` recovers from cooldown, for group `[A, B]` where `A` is remote-only and `B` is local-eligible, and regardless of `origin_order`).<br>**2. Remote freshness tiers (`Tier 1` before `Tier 2`, then `Tier 3` if both empty)**: Within the first non-empty remote tier `T`: if `stickyBinding` matches a pair in `T` (same `originId`, `incarnation`, `model`), pick it and refresh sliding TTL; otherwise pick the pair in `T` minimizing `(modelIndex, inflight, ewma_ttft_ms, origin_order_index)` (for Tier 3: earliest `cooldownUntil`). |
| **`strategy === "order"`** | Evaluate first non-empty tier `T` in `Tier 1 → Tier 2 → Tier 3`:<br>**1.** If `stickyBinding` matches a pair in `T`, pick it.<br>**2.** Otherwise pick pair in `T` minimizing `(modelIndex, origin_order_index)` (for Tier 3: earliest `cooldownUntil`). |
| **`strategy === "balanced"`** | Evaluate first non-empty tier `T` in `Tier 1 → Tier 2 → Tier 3`:<br>**1.** If `stickyBinding` matches a pair in `T`, pick it.<br>**2.** Otherwise pick pair in `T` minimizing `(modelIndex, inflight, ewma_ttft_ms, origin_order_index)` (for Tier 3: earliest `cooldownUntil`). |

Exhausted response precedence when `Tier 1`, `Tier 2`, and allowed `Tier 3` are
all empty:
1. If ≥ 1 eligible origin exists and all are blocked solely by explicit 429
   `Retry-After` windows → return `429` with `Retry-After: <minRemainingSec>`.
2. Otherwise → return `503 edge_no_eligible_origin` (Google `503 UNAVAILABLE`
   on `/v1beta/*`).

### 5.4 Circuit Breaker, Exclusive Half-Open & Attempt Iterator

States: `unverified` → `healthy` ⇄ `cooling` → `half_open` → `healthy | cooling`
(hard exclusions: `disabled`, `secret_missing`, `invalid_target`,
`unauthenticated`, `bridge_error`, `auth_error` while `now < cooldownUntil`).

- **Single atomic reservation (`tryReserveOrigin`)**:
  - `healthy`: increments `inflight`, returns reservation handle.
  - `half_open` (entered when `now >= cooldownUntil` on `cooling` or expired
    `auth_error`): **only** the single caller that atomically flips
    `probeInFlight: false → true` obtains a reservation; concurrent callers see
    `half_open_busy` and **skip** this origin across **every** tier including
    Tier 3 fallback.
  - Every reservation releases `inflight` (and `probeInFlight` if held) inside
    the final stream/response completion callback—including on abort, timeout,
    or write error.
- **Health transitions** (gated by `(incarnation, revision)` match):
  - `healthy` → `cooling`: on transport failure, `request_deadline_ms` timeout,
    unmarked `502`/`503`/`504`/`520`–`524`, pre-dispatch `429`/`503`, or 3
    consecutive mid-stream semantic/truncation errors. Cooldown =
    `min(cooldown_sec * 2^(consecutiveFailures - 1), 300s)` (or `Retry-After`
    capped at `600s` on `429`, setting `rateLimitedUntil`).
  - `healthy` → `auth_error` (`300s` cooldown): on remote Raven `401`/`403`
    with `X-Raven-Pre-Dispatch: 1`.
  - `half_open` → `healthy`: only after complete response / first useful SSE
    event + terminal completion with zero semantic/in-band error; resets
    `consecutiveFailures = 0`.
  - Model-specific `400`/`404` and local `checkRateLimit` never penalize remote
    origin health; if `local` hits `checkRateLimit` (emits `X-Raven-Pre-Dispatch:
    1` `429`), Edge puts `local` in a short cooldown (`rate_limit_cooldown_sec`
    or `Retry-After`) and allows pre-dispatch failover to healthy remotes.
- **Deterministic Attempt Iterator**:
  - Maintains `triedPairs = Set<string>` (no `(originId, model)` is ever tried
    twice in one logical request except same-origin CAS `409` repair).
  - Independent caps: `maxDistinctOrigins = min(eligibleOriginCount, 3)`,
    `maxWireSends = maxDistinctOrigins + 2`.

### 5.5 Session Affinity Scoping & Responses Continuations

**Scoped Session Key** (conversational endpoints only):
`scopedKey = sha256(clientApiKeyId + "\0" + protocolFamily + "\0" + requestedTarget + "\0" + sessionSignal)`

`sessionSignal` priority:
1. Headers: `Session-Id` → `Thread-Id` → `X-Session-Id` → `X-Opencode-Session-Id`.
2. Body: `prompt_cache_key`, or the `_session_<id>` token inside Anthropic
   `metadata.user_id` (plain OpenAI `user` is excluded).
3. Normalized prefix fingerprint (skipped if extracted text < 16 bytes):
   protocol-specific system prompt (`system` / `instructions` /
   `systemInstruction`, first 4 KiB) + first non-system item (`messages[0]` /
   string or array `input[0]` / `contents[0]`, first 4 KiB).

Sticky binding stores `{ originId, incarnation, model, expiresAt }` (LRU cap
4,096) and is written only on `2xx` completion (or first useful SSE event) when
`(incarnation, revision)` still matches.

**Origin-bound Responses Continuations**:

- **`conversation` field**: In `hybrid` / `edge` mode, requests carrying a
  non-null `conversation` field (string or object, alone or alongside
  `previous_response_id`) are explicitly rejected with `400
  unsupported_stateful_conversation` because Copilot Responses relies on
  `previous_response_id` and exposes no cross-origin conversation resource API.
- **Confirmed native `previous_response_id` recording**:
  - Raven Server emits `X-Raven-Upstream-Protocol: responses|openai|anthropic`
    on successful `/v1/responses` responses.
  - Edge records `(clientApiKeyId, responseId) → { originId, incarnation,
    revision, resolvedModel, expiresAt }` (LRU cap 8,192) **only** when:
    - Execution was confirmed native Responses (`local` `decision.upstreamProtocol
      === "responses"` or remote `X-Raven-Upstream-Protocol: responses` — never
      converted Chat responses from `responses-chat.ts`), AND
    - Non-streaming JSON returned `status === "completed"` with top-level string
      `id`, OR SSE stream completed with `response.completed` containing
      `response.id`. Failed, incomplete, or truncated streams invalidate any
      provisional ID and write nothing.
- **Lookup & enforcement**:
  - When a request carries non-null `previous_response_id`:
    - Look up `(clientApiKeyId, previous_response_id)`.
    - Verify binding exists, is unexpired, matches current origin's exact
      `(incarnation, revision)`, origin is healthy with native `/responses`
      eligibility, and—if client passed an explicit raw model (not a group)—
      `requestedModel === binding.resolvedModel` (mismatch → `400
      previous_response_model_mismatch`).
    - Any missing/expired/rotated/unhealthy binding returns `400
      previous_response_not_found`. A replacement destination never receives
      continuation traffic.

### 5.6 Positive Pre-Dispatch Signal & Protocol-by-Operation Matrix

To prevent duplicate generation or duplicate tool execution on ambiguous gateway
failures, Raven Server attaches **`X-Raven-Pre-Dispatch: 1`** **exclusively** on
errors generated before any upstream model or server-tool call begins:
- `apiKeyAuth` (`401`/`403`), `decompress` (`400`/`413`/`415`/`503`),
  `cas-decode` (`400`/`409`/`413`/`415`), `checkRateLimit` (`429`),
  `pickStrategy` reject (`503`), and `508 Loop Detected`.

**Failover classification**:
- **Confirmed Pre-Send Failure**: DNS/TCP/TLS connect failure (`connect_timeout_ms`)
  with `0` request body bytes written → safe to fail over where enabled below.
- **Confirmed Pre-Dispatch Rejection**: Remote HTTP `401`/`403` (origin auth/IP),
  `429`, or `503` carrying **`X-Raven-Pre-Dispatch: 1`** → safe to fail over
  where enabled below.
- **Unknown Execution (NO REPLAY)**: Any post-write disconnect/EOF,
  `request_deadline_ms` timeout, **unmarked** `502`/`503`/`504`/`520`–`524`
  (missing `X-Raven-Pre-Dispatch: 1`), or locally synthesized `3xx` redirect
  refusal → **never replayed to a second origin** (marks breaker for future
  requests; locally synthesized redirect refusal does not enter retry
  classification).

| Endpoint / Operation (with aliases) | Model Location & Group Handling | Compression (`local` always `none`) | Confirmed Pre-Send Failover | Confirmed Pre-Dispatch Rejection (`X-Raven-Pre-Dispatch: 1` on `401`/`403`/`429`/`503`) | Unknown Execution / Unmarked `502`/`504`/`52x` Replay | Special Wire / Ownership Rules |
| --- | --- | --- | --- | --- | --- | --- |
| `POST /v1/chat/completions`, `/chat/completions` | Top-level JSON `model`; group replaces that single token | `cas-v1+zstd` or `zstd` | Yes | Yes (before commit) | **No** | `disableRequestIdleTimeout` before wait; stream ownership transferred to EOF |
| `POST /v1/responses` (stateless) | Top-level JSON `model`; group replaces that single token | `cas-v1+zstd` or `zstd` | Yes | Yes (before commit) | **No** | Record `response.id` only on confirmed native `completed` |
| `POST /v1/responses` (`previous_response_id`) | Pinned to `(originId, incarnation, revision, resolvedModel)` | `cas-v1+zstd` or `zstd` | **No** | **No** | **No** | Missing/rotated → `400 previous_response_not_found`; `conversation` → `400` |
| `POST /v1/messages` | Top-level JSON `model`; per-origin alias check; group replaces token | `cas-v1+zstd` or `zstd` | Yes | Yes (before commit) | **No** | Forward `anthropic-version`/`anthropic-beta`; `decorate()` runs **only** at executing Raven |
| `POST /v1/messages/count_tokens` | Top-level JSON `model` | Local only | N/A | N/A | N/A | Side-effect-free selection from effective catalog; sentinel `1` if metadata unavailable |
| `POST /v1beta/models/:model{.+}:generateContent`, `:streamGenerateContent` | URL path `:model` (supports slash `group/<id>`); rewrites outbound path, never adds JSON `model` | `cas-v1+zstd` or `zstd` | Yes (pre-connect only) | **No** (`docs/32-gemini-cli.md`: no inference replay) | **No** | Validate `?alt=sse`; zero keepalive comments; internal CAS 409 consumed before public Gemini error wrapper |
| `POST /v1beta/models/:model{.+}:countTokens` | Validate original URL `:model` vs nested `generateContentRequest.model` **before** group expansion | Local only | N/A | N/A | N/A | Side-effect-free selection from effective catalog; `x-raven-token-count: estimate`; `503` if metadata/origin unavailable |
| `GET /v1beta/models`, `GET /v1beta/models/:model{.+}` | Effective catalog union + non-shadowed Chat groups | Local only | N/A | N/A | N/A | Google `404` envelope if unknown |
| `POST /v1/embeddings`, `/embeddings` | Top-level JSON `model`; group allowed | `zstd` only (no CAS) | Yes | Yes (before commit) | **No** | Stateless origin pick |
| `POST /v1/systemone`, `/v1/decisions`, `/v1/images/generations` | Top-level JSON `model`; Edge group rejected `400` | `zstd` only (no CAS) | **No** (single-shot) | **No** (single-shot) | **No** | `redirect: "manual"`; bounded buffer before release; raw 2xx bytes intact; failures (incl. HTTP-200 failure JSON) redacted before truncation |
| `POST /v1/images/edits` | Multipart `model`; Edge group rejected `400` | `zstd` on raw multipart bytes (no CAS) | **No** (single-shot) | **No** (single-shot) | **No** | Preserve boundary & duplicate files; `redirect: "manual"`; bounded buffer + redaction on failure |

### 5.7 Data-Plane Integration, Byte Preservation & Stream Lifecycle

1. **Single authenticated byte owner**: After `apiKeyAuth` → `decompress` (and
   `X-Raven-Hop` check), before any consuming `c.req.json()`/`formData()`,
   `composition/edge.ts` reads the bounded body once into `rawBytes: Uint8Array`
   (`<= RAVEN_MAX_BODY_BYTES`), preserving `req.signal`, exact `Content-Type`
   (including multipart boundary), and all Hono context variables (`db`,
   `keyId`, `keyName`, `clientIP`, `peerIP`, `ipSource`, `c.env`).
2. **Per-attempt `ResolvedAttemptRequest`** (rebuilt from `rawBytes` per attempt
   so fallback to a different group model never mutates shared bytes):
   - Raw model ID → uses `rawBytes` verbatim.
   - JSON `group/<id>` → pure lexical scanner finds top-level key whose decoded
     name equals `"model"` (supporting Unicode escapes like `"\u006dodel"`),
     rejects duplicate equivalent top-level `"model"` keys (`400`), replaces
     **only** that single value span with `JSON.stringify(resolvedModel)`,
     preserves all nested `model` fields, numeric lexemes, and UTF-8 bytes, and
     recomputes `plainBytes` and `X-Raven-Plain-Sha256`.
   - Gemini `group/<id>` → rewrites only the outbound URL path model segment
     (leaving JSON body byte-identical).
3. **Local continuation (preserving Hono context & bypassing Edge re-entry)**:
   - Calls injected `dispatchLocalContinuation({ c, rawBytes: attemptBytes,
     resolvedModel, signal: combinedSignal, emitLogs: false, onComplete })`,
     which preserves `c.get("db")`, key/IP variables, and
     `c.env.disableIdleTimeout` without re-entering `createApp()` or re-running
     `apiKeyAuth` / Edge scheduling, and forwards `combinedSignal` all the way
     to local tool loops (`strategies/support/server-tools.ts:416–423`).
4. **Remote wire isolation & redaction**:
   - Outbound headers built fresh (allowlist): `Authorization: Bearer
     <snapshot.apiKey>`, `Content-Type`, `Accept`, `anthropic-version`,
     `anthropic-beta`, `X-Raven-Hop`, `Accept-Encoding: identity` (streaming)
     or `gzip, deflate` (non-streaming), plus encoder-owned `Content-Encoding`,
     `X-Raven-Codec`, `X-Raven-Plain-Sha256`.
   - Drops client auth (`Authorization`, `x-api-key`, `x-goog-api-key`,
     `Cookie`, `Proxy-Authorization`), forwarding headers (`X-Forwarded-*`,
     `Forwarded`, `CF-*`), hop-by-hop headers, and client-supplied `X-Raven-*`.
   - `redirect: "manual"`: `3xx` suppresses `Location` and returns sanitized `502`.
   - Response headers filtered to allowlist (`Content-Type`, `Cache-Control`,
     `x-raven-token-count`, validated `Retry-After`); internal `X-Raven-*`
     headers are consumed before responding downstream.
   - **Response body redaction & native buffering**:
     - Non-streaming JSON / native responses: read full body up to
       `RAVEN_MAX_BODY_BYTES` under `stream_idle_timeout_ms` before committing
       downstream; validate native `Content-Type` (reject `text/event-stream`
       and non-JSON 2xx per `upstream/transport.ts:261–285`). For any non-2xx
       or native HTTP-200 failure (`systemoneFailed`/`decisionsFailed`/
       `nativeJsonError`/truncated non-JSON error), inspect up to `256 KiB`
       (overflow → static safe message, never slicing a secret in half), run
       `redactUpstreamText(text, [snapshot.apiKey])` **first**, then truncate to
       `8192` bytes. Valid native 2xx JSON returns exact bytes verbatim.
     - Non-streaming compressed responses: Bun `fetch` transparently decodes
       `gzip`/`deflate`; if an unexpected encoding arrives undecoded, reject
       with `502` instead of forwarding mismatched bytes with stripped
       `Content-Encoding`.
5. **Stream ownership transfer through EOF**:
   - Downstream `200` headers commit only upon upstream `2xx` headers (never
     prematurely). `disableRequestIdleTimeout(c.env)` is called before awaiting
     upstream headers.
   - Once committed, the response pump takes sole ownership of `inflight` /
     `probeInFlight` release, `stream_idle_timeout_ms` watchdog, line-buffered
     UTF-8 SSE scanner (`TextDecoder({ stream: true })`), and idempotent
     `finalizeOnce()`.
   - Comment lines (`: ...`) reset `stream_idle_timeout_ms` but do **not** count
     as first useful event (`ttft_ms`) or reward health; a stream that emits
     only headers/comments past `request_deadline_ms` is terminated as a stall.
   - Any SSE event matching `isInlineStreamError` is redacted with
     `redactUpstreamText(event, [snapshot.apiKey])` before forwarding and marks
     the stream semantically failed.
   - Slow consumers apply natural backpressure via `reader.read()` → awaited
     write; downstream cancellation aborts upstream immediately. Unexpected
     truncated EOF (no terminal event) emits one protocol-valid error event
     (never duplicate terminals, never fabricated success, never replay after
     commit, zero keepalive comments on Gemini SSE).

## 6. Wire Compression & Deduplication Protocol

### 6.1 Layer 1: Standard HTTP Request Decompression (`middleware/decompress.ts`)

Runs **after** `apiKeyAuth` on `POST`/`PUT`/`PATCH` for `/v1/*`, `/chat/*`,
`/embeddings`, `/v1beta/*`, preserving `req.signal` on replacement `Request`:

- **Encodings**: single token `gzip`, `x-gzip`, `deflate`, or `zstd` (comma
  chains or unknown tokens → `415` with `X-Raven-Pre-Dispatch: 1`).
- **Context preservation**: Before stripping `Content-Encoding`, records
  `c.set("originalContentEncoding", enc)` for downstream `cas-decode`.
- **Bounds** (all rejections carry `X-Raven-Pre-Dispatch: 1`):
  - Wire compressed cap: `maxCompressedWireBytes = 32 MiB` (`413`).
  - Streaming decoded cap via `node:zlib` (`createGunzip`, `createInflate`,
    `createZstdDecompress`): `RAVEN_MAX_BODY_BYTES = 64 MiB` (`413`).
  - Concurrency & memory budget: `maxConcurrentDecompressAndCas = 32` AND
    `maxInFlightDecodeBytes = 256 MiB` (`503` when saturated).
  - Corrupt compressed stream → `400`.

### 6.2 Layer 2: Edge ↔ Server `cas-v1` Contract

#### Ordered Half-Open Compression Decision Chain

Remote servers advertise `X-Raven-Mode: proxy`, `X-Raven-Instance-Id: <uuid>`,
and `X-Raven-Capabilities: decompress=gzip,deflate,zstd; codec=cas-v1` on
`GET /v1/models` and `GET /health` (`hybrid` and `edge` modes do **not**
advertise `codec=cas-v1`).

Evaluated top-to-bottom (first match wins; disjoint half-open intervals):

1. `compression === "off"` OR origin is `local`/loopback OR `plainBytes < 1024`
   → **`none`**.
2. Origin does not advertise `decompress` containing `zstd` (legacy server) →
   **`none`** (log warning if `compression` is forced `zstd`/`cas-zstd`).
3. `compression === "zstd"` OR non-conversational route (embeddings, native,
   multipart) OR `plainBytes < 16384` OR origin does not advertise `codec=cas-v1`
   OR inbound `Content-Type` has a non-JSON media type (normalized via
   `header.split(";", 1)[0].trim().toLowerCase()` neither absent,
   `application/json`, nor `*+json`) → **`zstd`**.
4. Conversational JSON route with `plainBytes >= 16384` AND `compression` in
   `{"auto", "cas-zstd"}` AND origin advertises `codec=cas-v1` AND inbound
   `Content-Type` is absent or JSON (`application/json` / `*+json`, ignoring
   parameters such as `; charset=utf-8`) → **`cas-v1+zstd`**. When sending
   `cas-v1+zstd`, the Edge encoder explicitly sets outbound `Content-Type:
   application/json; charset=utf-8` for the JSON envelope so valid large JSON
   requests sent with an absent or parameterized `Content-Type` are never
   rejected by the receiver.

#### Sender Pre-Flight Cap Enforcement & Fallback

Before transmitting any encoded body (initial send **or** `409` repair):
1. If `plainBytes > 64 MiB` → reject locally with `413` (no wire send).
2. Under `cas-v1+zstd`, enforce every receiver limit **before** sending:
   - If `put` exceeds `2,048` entries, retain the 2,048 largest slices and emit
     remaining slices as literals; if `seq.length > 16,384` or `sum(put) > 64 MiB`
     or `envelopeBytes > 64 MiB`, downgrade to plain **`zstd`**.
3. Compress with `Bun.zstdCompressSync`:
   - If `wireBytes >= plainBytes` OR `wireBytes > 32 MiB` (`maxCompressedWireBytes`),
     downgrade to **`none`** (raw plaintext ≤ `64 MiB`) so the sender never
     produces an expanding or receiver-rejected wire payload.

#### Non-Overlapping Pure Scanner (`protocols/cas/codec.ts`)

Single-pass O(N) lexical scanner on UTF-8 `Uint8Array` offsets (strictly pure;
zero state/DB/logger imports; handles escaped quotes, backslashes, Unicode,
and whitespace; malformed JSON returns `null` → falls back to `zstd`/`none`):

1. Top-level `tools`, `system`, `instructions` value `[start, end)`:
   - `4 KiB <= byteLen <= 16 MiB` → emit whole value slice.
   - `byteLen > 16 MiB` → recurse into nested JSON string literals with
     `16 KiB <= byteLen <= 16 MiB`.
2. Top-level arrays `messages`, `input`, `contents`, per item `[start, end)`:
   - If item contains ≥ 1 nested JSON string literal with
     `16 KiB <= byteLen <= 16 MiB` (e.g., inline base64 images / large tool
     outputs) → emit **only** those non-overlapping nested string slices.
   - Else if `4 KiB <= itemByteLen <= 16 MiB` → emit whole item slice.
   - Else → leave as literal bytes.

Guaranteed invariant: `prev.end <= next.start`; concatenating all literals and
slices reproduces the exact UTF-8 byte sequence of the resolved request.

#### Server Receive, Gemini Middleware Ordering & Strict Ack Rules

Exact middleware chain in `packages/proxy/src/app.ts`:

```
For /v1/*, /chat/*, /embeddings:
  apiKeyAuth -> hopCheck -> decompress -> cas-decode -> Edge/Route handler

For /v1beta/*:
  geminiErrorResponses (public wrapper; bypasses ONLY when c.get("internalTransportBypass") === true)
    -> apiKeyAuth({ googleApiKey: true })  // x-goog-api-key scoped strictly to /v1beta/*
    -> hopCheck
    -> decompress
    -> cas-decode (on 409 miss sets c.set("internalTransportBypass", true))
    -> Edge/Gemini handler
```

This guarantees unauthenticated `401`, denied `403`, corrupt `400`, overflow
`413`, unsupported `415`, and ordinary `409` all use Google's error envelope
publicly, while internal Edge↔Server Gemini CAS misses preserve `missing[]`
and `X-Raven-Cas-Miss: 1` for Edge to consume before public translation.

`middleware/cas-decode.ts` rules:

1. **Mode & route gating**:
   - In `hybrid` / `edge` mode, any inbound `X-Raven-Codec` is rejected (`400
     codec_not_accepted_on_edge`, `X-Raven-Pre-Dispatch: 1`).
   - In `proxy` mode: unknown `X-Raven-Codec` → `415`; `cas-v1` on non-`POST`,
     normalized media type (`Content-Type.split(";", 1)[0].trim().toLowerCase()`)
     not equal to `application/json`, `c.get("originalContentEncoding") !==
     "zstd"`, or outside the conversational allowlist (`/v1/chat/completions`,
     `/chat/completions`, `/v1/responses`, `/v1/messages`,
     `/v1beta/models/*:generateContent`, `:streamGenerateContent`) → `400`.
     After reassembly, the reconstructed request carries `Content-Type:
     application/json`.
2. **Envelope validation** (before allocating output or touching LRU):
   - Decoded envelope ≤ `64 MiB`, `v === 1`, `seq.length <= 16_384`,
     `put` entries ≤ `2_048`, each `put` ≤ `16 MiB`, total `put` ≤ `64 MiB`,
     every `seq` item is strictly `string` or 1-element `[64-hex-string]`, and
     every `put` entry satisfies `sha256(utf8(slice)) === hash` (`400`/`413`).
3. **Key-scoped lookup & pre-allocation expansion check**:
   - Resolve `[hash]` from `put` or `(c.get("keyId"), sha256)` LRU (`128 MiB`
     per key, `256 MiB` global `RAVEN_CAS_MAX_BYTES`, TTL `30 min`).
   - Missing hashes (deduplicated, cap `256`) → return `409` with
     `X-Raven-Pre-Dispatch: 1`, `X-Raven-Cas-Miss: 1`, and
     `{"error":{"type":"cas_miss","message":"One or more CAS blobs not found","missing":[...]}}`
     without mutating LRU.
   - Pre-sum exact UTF-8 byte lengths of all `seq` parts; if `> 64 MiB` → `413`
     before allocating.
4. **Reassembly, digest verification & ack**:
   - Concatenate UTF-8 slices and verify `sha256(reassembled) ===
     X-Raven-Plain-Sha256` (`400` on mismatch, no LRU write).
   - Commit `put` blobs into `(keyId, sha256)` LRU; attach `X-Raven-Cas-Stored:
     all` **only** on HTTP `2xx` responses returned downstream.
5. **Edge hint & repair contract**:
   - `knownHashes` is keyed by `(originId, incarnation, revision)` with bounded
     LRU (16,384 hashes / origin, 30 min TTL).
   - Edge adds `put` hashes to `knownHashes` **only** when a `2xx` response
     carries `X-Raven-Cas-Stored: all` and `(incarnation, revision)` still
     matches (never on 4xx/5xx).
   - Edge triggers CAS repair **only** on `409` carrying **both**
     `X-Raven-Pre-Dispatch: 1` and `X-Raven-Cas-Miss: 1` whose `missing[]` is a
     **non-empty subset (`missing ⊆ omittedRefs`, equality allowed)** of
     references sent in `seq` without `put` for that attempt—and only if
     `(incarnation, revision)` is unchanged. Retries at most **once** with the
     missing slices added to `put`. If that retry also returns `409`, Edge
     re-applies the **exact same check** (`X-Raven-Pre-Dispatch: 1` AND
     `X-Raven-Cas-Miss: 1` AND non-empty `missing ⊆ retryOmittedRefs`): only a
     validated second CAS miss falls back once to plain `zstd`; an unmarked or
     ordinary `409` is forwarded verbatim without fallback.

## 7. Unified Management API & 3-Surface Parity (CLI / TUI / Web)

### 7.1 Shared Management Mounting, Live Mode & Access Security

- `createApp()` (HTTP, `dashboardAuth`: loopback peer + `RAVEN_INTERNAL_KEY`)
  and `createInternalApiApp()` (trusted in-process mount for embedded TUI)
  share the exact same `EdgeService` and `createEdgeManagementRoutes()`.
- `GET /api/live` (Proxy) and `packages/dashboard/src/app/api/live/route.ts`
  (Dashboard) propagate `runtime_mode: "proxy" | "hybrid" | "edge"` and
  `edge_enabled: boolean`.
- `packages/tui/src/model/types.ts` extends `LiveInfo` with `runtime_mode` and
  `edge_enabled` while keeping `TuiDataSource.mode: "in-process" | "attach"`
  distinct.
- **Management client destination validation**: Both CLI (`cli/edge.ts`) and
  attached TUI (`packages/tui/src/model/http-source.ts`) validate loopback-only
  `baseUrl` (`127.0.0.1`, `localhost`, `[::1]`) and enforce `redirect: "error"`
  before sending `RAVEN_INTERNAL_KEY` or remote secrets.
- **Dashboard access enforcement (local vs network deployment)**:
  - `packages/dashboard/package.json` binds `dev`/`start` to loopback
    (`-H 127.0.0.1` by default, overrideable only via explicit
    `RAVEN_DASHBOARD_HOST` when OAuth is configured) so auth-disabled local mode
    is not accidentally exposed on `0.0.0.0`.
  - `packages/dashboard/src/app/api/[...path]/route.ts` adds `"edge"` to
    `ALLOWED_PREFIXES`, registers `edge/origins/*/probe`,
    `edge/origins/*/reset`, `edge/origins/local/reconnect`, and
    `edge/models/refresh` in `isPostOnlySubpath()`, and enforces same-origin
    `Origin`/`Host` checks on all `POST`/`PUT`/`DELETE` mutations.
  - Because `packages/dashboard/src/auth.ts` permits any Google account when
    `ALLOWED_EMAILS` is empty and the BFF injects `RAVEN_INTERNAL_KEY`, the BFF
    enforces fail-closed deployment checks on all `/api/edge/*` mutations
    (`POST`/`PUT`/`DELETE`):
    - **When `isAuthEnabled === false` (Local mode)**: Permit mutations **only**
      when the incoming request arrives on a loopback `Host` (`127.0.0.1`,
      `localhost`, `[::1]`) with **no** external proxy forwarding headers
      (reject `CF-Connecting-IP`, `True-Client-IP`, or any `X-Forwarded-For` /
      `Forwarded` value containing a non-loopback address, while allowing
      Next.js's own loopback `X-Forwarded-For` peer value), unless the operator
      explicitly opted into a local Caddy dev host via
      `RAVEN_LOCAL_TRUSTED_HOST` (e.g., `raven.dev.hexly.ai`). Any
      unauthenticated network-exposed write fails closed with `403
      local_mode_network_write_denied`.
    - **When `isAuthEnabled === true` (Network OAuth mode)**: Require an
      authenticated session **AND** non-empty `ALLOWED_EMAILS` **AND** signed-in
      email matching `ALLOWED_EMAILS` **AND** same-origin check; otherwise fail
      closed with `403` (aligned with `AGENTS.md:29`).

### 7.2 Management Endpoints (`/api/edge/*`)

| Method & Path | Purpose | Notes |
| --- | --- | --- |
| `GET /api/edge/status` | `runtime_mode`, `enabled`, `ready`, `EdgeConfig`, per-origin state (`healthy`/`cooling`/`half_open`/`unverified`/`auth_error`/`secret_missing`/`invalid_target`/`unauthenticated`/`bridge_error`/`disabled`), `incarnation`, `revision`, `freshness`, `inflight`, `ewma_ttft_ms`, `capabilities`, `active_sessions`, compression counters (`plain_bytes`, `wire_bytes`, `saved_pct`, `cas_hit_rate`) | In-memory counters reset on restart; historical `saved_pct` & `cas_hit_rate` queryable from SQLite `requests` (`plain_bytes`, `wire_bytes`, `cas_reused_refs`, `cas_put_blobs`). |
| `GET /api/edge/config` / `PUT /api/edge/config` | Read / atomically update global `EdgeConfig` (optional `expected_version` → `409` on conflict) | Serialized under `edgeConfigMutex` |
| `GET /api/edge/origins` | List `local` (`hybrid`) + remote origins (`key_prefix`, `has_key`, `incarnation`, `revision`, state, model count) | Never returns plaintext secrets |
| `POST /api/edge/origins` / `PUT /api/edge/origins/:id` / `DELETE /api/edge/origins/:id` | Origin CRUD (enforces §4.2 destination-binding & versioned secret rules) | `local` supports `PUT { enabled }` only; `"local"` rejected on `POST`/`DELETE` |
| `POST /api/edge/origins/:id/probe` / `reset` | Live probe / clear circuit breaker | Post-only |
| `POST /api/edge/origins/local/reconnect` | Trigger immediate local Copilot bootstrap/reconnect (`hybrid` only) | Post-only; `404` in `edge` mode |
| `GET /api/edge/models` / `POST /api/edge/models/refresh` | Aggregated catalog with backing `origins[]` / force refresh | Refresh is post-only |
| `GET/POST /api/edge/groups`, `PUT/DELETE /api/edge/groups/:id` | Edge model group CRUD (`id`, `name`, `models[]`, `enabled`, `shadowed_by_raw_model`) | Rejects nested `group/*` & raw collisions |
| `GET /api/edge/sessions` / `DELETE /api/edge/sessions` | Inspect truncated-hash active bindings / clear all | Never returns raw prompt text |

### 7.3 Strict 3-Surface Parity Matrix

Every operation and field is implemented consistently across all 4 client
realizations (CLI, Embedded TUI, Attached TUI, Web Dashboard):

| Operation / Field | CLI (`bun run edge -- ...`) | TUI (`packages/tui`, Edge Tab) | Web Dashboard (`/edge`) |
| --- | --- | --- | --- |
| Status, readiness, compression (`saved_pct`, `cas_hit_rate`) | `edge status [--json]` | Top status bar + metrics strip | Overview cards |
| Strategy (`auto` / `order` / `balanced`) | `edge config set --strategy <v>` | Strategy cycle (`s`) / config modal | Strategy selector |
| Global `origin_order` | `edge order <id1> <id2> ...` | Move up/down (`K`/`J`) on Origins list | Up/down reorder controls |
| Compression (`auto` / `cas-zstd` / `zstd` / `off`) | `edge config set --compression <v>` | Config modal (`c`) compression selector | Global config compression selector |
| Timeouts & cooldowns (`session_ttl_sec`, `connect_timeout_ms`, `request_deadline_ms`, `stream_idle_timeout_ms`, `cooldown_sec`, `rate_limit_cooldown_sec`) | `edge config get` / `edge config set --<field> <n>` | Config modal (`c`) numeric inputs w/ validation | Global config form w/ inline validation |
| Origins CRUD, toggle, probe, reset, local reconnect (`--key-stdin`/masked input) | `edge origin ls\|add\|edit\|rm\|enable\|disable\|probe\|reset\|reconnect-local` | Origins pane (`a`/`e`/`d`/`Space`/`t`/`r`/`L`) | Origins table + add/edit modal + Toggle/Test/Reset/Reconnect |
| Aggregated Models + refresh | `edge models [--json]` / `edge models refresh` | Models sub-pane (`m`) + refresh (`R`) | Aggregated Models table + Refresh |
| Edge Groups CRUD (`id`, `name`, `models[]`, `enabled`) | `edge group ls\|add\|edit\|rm` | Groups sub-pane (`g`) + `a`/`e`/`d`/`Space` | Groups table + Add/Edit modal + toggle |
| Active Sessions view & clear | `edge sessions [--json]` / `edge sessions clear` | Sessions sub-pane (`v`) + clear (`x`) | Active Sessions drawer/table + Clear |
| `proxy` mode handling | `edge status` shows disabled; mutations print 409 | Read-only notice banner | Read-only notice banner |

## 8. 7-Layer Architecture & Dependency-Cruiser Enforcement

Module layout in `packages/proxy/src/`:

```
packages/proxy/src/
├── protocols/
│   └── cas/
│       └── codec.ts              # Pure O(N) UTF-8 JSON scanner, model-slice replacement & cas-v1 encode/decode
├── middleware/
│   ├── decompress.ts             # Layer 1: streaming gzip/deflate/zstd decompression + zip-bomb/memory guard
│   ├── cas-decode.ts             # Layer 2 (server): (keyId, sha256) LRU + cas-v1 reassembly
│   └── hop-guard.ts              # Authenticated X-Raven-Hop validation & 508 loop protection
├── db/
│   ├── schema.ts                 # v1->v2->v3 and fresh v3 migrations (edge_origins, edge_groups)
│   ├── requests.ts               # + origin_id, codec, plain_bytes, wire_bytes, cas_reused_refs, cas_put_blobs
│   └── edge.ts                   # SQLite CRUD for origins, groups, global edge_config
├── lib/
│   └── edge-secrets.ts           # 0600 atomic versioned secret store, db_id binding, lockfile & GC
├── upstream/
│   └── edge-client.ts            # Outbound remote Raven transport (snapshot creds, header sanitation, 409 repair)
├── edge/
│   ├── types.ts                  # EdgeConfig, OriginDispatchSnapshot, OriginRuntimeState, SessionBinding
│   ├── scheduler.ts              # Per-origin eligibility, selection table, sticky/continuation LRU, circuit breaker
│   ├── catalog.ts                # Per-origin snapshots, freshness, anti-cycle validation, collision-safe union
│   └── service.ts                # Stateful EdgeService (edgeConfigMutex, injected local continuation)
├── composition/
│   └── edge.ts                   # Sole bridge wiring EdgeService to app/routes, local continuation & TUI source
├── routes/
│   └── edge-management.ts        # /api/edge/* management routes (imports composition/edge.ts only)
└── cli/
    └── edge.ts                   # Loopback-validated CLI client (redirect: "error") for /api/edge/*
```

Exact `dependency-cruiser.config.cjs` updates (compatible with existing
`type-only` imports in `protocols/` such as `protocols/gemini/request.ts`,
`protocols/cross-format/reject.ts`, and `protocols/responses/copilot-compat.ts`):

1. `core-is-concretion-free`: extend `to.path` with `^packages/proxy/src/edge/`,
   `^packages/proxy/src/middleware/`, and `^packages/proxy/src/middleware\\.ts$`.
2. `protocols-are-pure`: extend `to.path` with `^packages/proxy/src/db/`,
   `^packages/proxy/src/edge/`, `^packages/proxy/src/middleware/`, and
   `^packages/proxy/src/middleware\\.ts$`.
3. `protocols-no-upstream-value` (new): forbid `from: ^packages/proxy/src/protocols/`
   to `^packages/proxy/src/upstream/` with `dependencyTypesNot: ["type-only"]`
   (blocks runtime coupling while preserving existing `import type` contracts).
4. `routes-no-edge-concrete` (new): forbid `from: ^packages/proxy/src/routes/`
   to `^packages/proxy/src/edge/` with `dependencyTypesNot: ["type-only"]`.
5. `edge-no-composition-or-routes` (new): forbid `from: ^packages/proxy/src/edge/`
   to `^packages/proxy/src/composition/` and `^packages/proxy/src/routes/`.

## 9. Magpie Integration Boundary

When local Raven runs in `hybrid` (`local` + `jp4` + `jp6`) or `edge` (`jp4` +
`jp6`) mode on `127.0.0.1:7024`:

1. Configure remote origins (`jp4`, `jp6`) and their remote `rk-*` keys once in
   Raven Edge (via CLI, TUI, or Dashboard).
2. Issue one local-only client key (`rk-magpie-...`) restricted to loopback IP.
3. In Magpie, replace `raven-local`, `raven-jp4`, `raven-jp6` and the redundant
   per-model Raven `auto/*` groups with a **single** custom provider `raven`
   at `http://127.0.0.1:7024` (local key only):
   - `chat` / `responses`: `http://127.0.0.1:7024/v1`
   - `anthropic`: `http://127.0.0.1:7024`
   - `gemini`: `http://127.0.0.1:7024/v1beta`
   - `decide`: `http://127.0.0.1:7024/v1`
   - `images`: `http://127.0.0.1:7024/v1`
4. Reference `raven/<raw-model>` or `raven/group/<id>` from Magpie's
   cross-vendor business groups (`coding`, `steering`, `reviewing`, `fast`,
   `bot`, `workflow`).

## 10. Verification & Phased Delivery Plan

All tests use synthetic keys and mocked local HTTP upstreams (zero real tokens,
zero live external calls). Because loopback remote origins disable compression
under §6.2, codec end-to-end tests also use an injected transport fixture
representing a non-loopback HTTPS origin to exercise the live remote policy.

### Delivery Phases

1. **Phase 1 — Server Decompression, `cas-v1` Codec, Hop Guard & Arch Gate**
   - `protocols/cas/codec.ts`, `middleware/{decompress,cas-decode,hop-guard}.ts`,
     `X-Raven-{Mode,Instance-Id,Capabilities,Pre-Dispatch,Upstream-Protocol}`,
     updated `dependency-cruiser.config.cjs` (+ negative forbidden-value fixture).
   - Verify Bun 1.5 `zlib.createZstdDecompress` streaming and compressed JSON /
     error / native / SSE response handling against isolated HTTP fixtures.
2. **Phase 2 — Schema v3, Versioned Secrets, Edge Core & Runtime Modes**
   - `config.ts`, `paths.ts` split, `db/schema.ts` v1→v2→v3 (with mid-migration
     crash/reopen test), `db/requests.ts`, `db/edge.ts`, `lib/edge-secrets.ts`,
     `upstream/edge-client.ts`, `edge/*`, `composition/edge.ts`, non-blocking
     `hybrid` bootstrap, `edge`-only startup.
3. **Phase 3 — Unified Management API & CLI**
   - `routes/edge-management.ts`, dual mount (`createApp` +
     `createInternalApiApp`), `GET /api/live` propagation, `edge`-mode route &
     settings (`PUT` + `DELETE`) gates, `cli/edge.ts`.
4. **Phase 4 — TUI & Web Dashboard Parity & Isolated UI Verification**
   - `packages/tui` (`LiveInfo`, `TuiDataSource`, `Edge` tab, `edge`-mode poll
     gating for both `in-process` and `attach`).
   - `packages/dashboard` (`/api/live`, `/api/[...path]` allowlist + post-only
     + origin check + `ALLOWED_EMAILS` fail-closed secret-write guard, `/edge`
     page, `edge`-mode gating for `/copilot/*`, `/settings/proxy`,
     `/settings/server-tools`).

### Mandatory Executable Acceptance Suite

- **Absent/incompatible local model & automatic priority**:
  - `local=[B]`, `jp4=[A]`, `group=[A,B]` → Chat picks `(local, B)` (never
    absent `(local, A)`). Absent raw ID `A` skips `local` and routes to `jp4`.
  - Incompatible capability type (03): `local` has an `embeddings`-only entry
    and `jp4` has a `chat` entry sharing the same model ID → generation skips
    `local` and routes to `jp4`.
  - Mixed freshness (R3-01): healthy `stale` `local` (aged 121 min) vs healthy
    `fresh` `jp4` → `auto` still picks `local`; disabled `local` routes to
    `jp4`; reordered `origin_order` never demotes healthy `local` in `auto`.
  - `auto` recovery: session runs on `jp4` while `local` cools → `local`
    recovers → next stateless turn routes to `local`.
  - Conversion compatibility (N04 / Final-01):
    - Responses `prompt` / `encrypted_content` against local Responses→Chat vs
      remote native Responses → skips `local` and succeeds on `jp4`.
    - Messages with non-empty `stop_sequences` against local Responses-only vs
      remote native Messages (`jp4`) → single native Messages send to `jp4`
      with zero local execution; with only the incompatible local conversion
      available → returns canonical `400`.
    - Chat with non-empty `stop` against local Responses-only vs remote native
      Chat → skips `local` and succeeds on remote native Chat.
    - Chat with `response_format` (`json_object` and `json_schema`) against
      Responses-only `local` (alone and alongside a remote native Chat) →
      **keeps and selects `local`** via `chatRequestToResponses` (never
      mis-rejected by `rejectUnsupportedChat`).
- **Ambiguous HTTP failures & replay safety**:
  - Accepted remote execution followed by unmarked gateway `504` or early write
    EOF → **zero** second send to another origin; circuit cools for next turn.
  - Pre-dispatch `X-Raven-Pre-Dispatch: 1` `429`/`503`/`401` → fails over once
    before commit. Gemini inference never replays on any HTTP status. Native
    endpoints run strictly single-shot (`maxAttempts = 1`).
- **Native-only Responses continuations & local identity transitions**:
  - Confirmed native `response.completed` binds `(keyId, responseId) →
    (originId, incarnation, revision, model)`; stays pinned when `local`
    recovers; converted Chat `response.created` never binds; `conversation`
    rejected `400`; origin rotation/recreation rejects continuation `400
    previous_response_not_found` with zero sends to replacement host.
  - Reverse-order completion (R3-02): two concurrent native Responses requests A
    and B on the same origin where A finishes after B → **both** response IDs
    are retained and resumable; two concurrent catalog refreshes completing out
    of order → older `catalogFetchSeq` is discarded.
  - Local identity lifecycle (R3-03): disabling/re-enabling `local` mid-stream
    does not resurrect cleared bindings; reconnecting `local` to a different
    synthetic GitHub account rotates `local.incarnation`, invalidates old
    continuations (`400`), and requires fresh catalog verification before
    re-admission.
- **Origin replacement & concurrency**:
  - Delete/recreate same slug (`incarnation` changes) while probe/stream in
    flight → late probe from deleted origin is discarded and cannot verify new
    URL.
  - Rotation between selection and send, and between `409` miss and repair →
    captured snapshot never mixes old key with new URL; obsolete `secret_ref`
    GC waits for `activeRefs === 0`; concurrent `PUT /api/edge/config` with
    origin add preserves all origins and hidden `local`.
  - Two DBs sharing one secret file → `db_id` mismatch fails closed without
    deleting other DB's keys.
- **Authenticated Gemini boundaries & wire redaction**:
  - On mounted `createApp`: unauthenticated `401`, IP-denied `403`, corrupt
    `400`, overflow `413`, unsupported `415`, and ordinary `409` return Google
    error envelope; cold Gemini `cas_miss` `409` preserves `missing[]` across
    `geminiErrorResponses` and repairs transparently; slash-bearing
    `group/fast:generateContent` & `:countTokens` with nested model validation.
  - Reflected remote secret split near boundary, native HTTP-200 failure JSON,
    SSE in-band error event, and `302 Location` are all redacted/suppressed;
    `x-goog-api-key` stays scoped to `/v1beta/*`.
- **Stream ownership & breaker concurrency**:
  - Header-only stall with 15 s keepalive comments hits deadline without
    rewarding health; slow consumer applies backpressure; client cancel aborts
    upstream & local tool loop and releases `inflight`; single `request_end`
    row written for every local/remote/aborted/failed path.
  - Simultaneous callers at `half_open` expiry on single origin → exactly 1
    probe admitted, others excluded from fallback; `Retry-After` never
    overridden.
  - Two connected handlers with live mode switch (`proxy → hybrid`) hit `508
    Loop Detected` via `X-Raven-Hop`.
- **CAS bounds, media types, repair & scanner**:
  - Threshold tests at `limit - 1`, `limit`, `limit + 1` for wire `32 MiB`,
    envelope `64 MiB`, `2,048` put entries, `16,384` seq parts, `16 MiB` blob,
    repeated-ref pre-allocation `64 MiB`, and concurrent decode memory cap.
  - CAS miss repair (19): single omitted ref (all `missing == omittedRefs`)
    repairs cleanly; partial miss repairs cleanly; unmarked second `409` passes
    through without zstd fallback.
  - Media types (R3-04): absent `Content-Type`, `application/json; charset=utf-8`,
    and ordinary `application/json` all succeed under CAS; incompatible
    `text/plain` declines CAS cleanly without transport-induced `400`.
  - Bit-exact round-trip for escaped `"\u006dodel"` keys, Unicode before model,
    nested `model` fields, duplicate top-level model rejection, and repeated
    base64 images.
- **Mode isolation, 4-client parity, Dashboard security & Magpie fixture**:
  - Stale `hybrid` DB booted in `edge` mode: zero local Copilot/SOCKS5 calls,
    `PUT`/`DELETE` Copilot settings return `409`, `hybrid` with empty token
    serves remotes without blocking.
  - **4-Client Parity Harness**: execute the full §7.3 matrix across CLI,
    embedded TUI, attached TUI, and Dashboard against one isolated daemon,
    verifying identical state, `proxy`-mode notices, auth-off network-exposed
    write rejection (`403`), and auth-on empty/disallowed `ALLOWED_EMAILS`
    rejection (`403`) on secret-bearing writes.
  - **Magpie Single-Provider Consumer Fixture**: exercise Chat, Responses,
    Messages, Gemini, Embeddings, Systemone, Decisions, and Image Edits via one
    local key with zero remote keys in consumer config.
  - **Isolated UI & CI Gates**: keep existing `scripts/verify-ui.ts` `proxy`
    scenario intact, add isolated `edge` UI scenario, and pass `bun run check`,
    `bun run test:root`, `bun run gate:coverage`, `bun run gate:arch`,
    `bun run gate:security`, and `bun run build && bun run scripts/verify-ui.ts`.
