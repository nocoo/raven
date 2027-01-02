# 33 - Raven Edge: Local Multi-Origin Scheduler & Compressed Transport

Raven Edge is a local-first multi-origin scheduling, multi-route selection,
credential-isolation, and compressed transport layer built into Raven. It lets
a workstation running a local gateway (such as Magpie) or direct AI clients
connect to a **single local Raven endpoint** while Raven Edge manages the local
Copilot proxy alongside multiple remote Raven servers (`origin-a`, `origin-b`,
etc.), pins sessions to one origin when possible, isolates remote `rk-*`
credentials from clients, selects the healthiest transport route per origin,
and compresses cross-network uploads across all protocols
(`/v1/chat/completions`, `/v1/responses`, `/v1/messages`, `/v1beta/models/*`,
`/v1/embeddings`, and native `/v1/{systemone,decisions,images/*}`).

## 1. Problem & Goal

Measured across 7 days of workstation traffic from a local gateway to remote
Raven VPS deployments behind reverse-proxy/CDN edges:

- Mean upload size is 1.45–1.83 MB (p90 > 3.1 MB); 53%–76% of requests exceed
  1 MB; 87%–93% of bytes are compressible JSON text, while screenshot sessions
  repeat multi-MB base64 images on every turn.
- On weak cross-border links (p10 74–133 KB/s), upload latency accounts for
  28%–51% of TTFT (p99 33–47 s), causing client timeouts (502/504) and retry
  amplification.
- Magpie sends plaintext HTTP bodies to custom providers and requires each
  remote Raven instance to be added as a separate provider with its raw `rk-*`
  key in Magpie's `providers.json`, duplicating ~11 per-model `auto/*` groups.

Controlling both ends (`Local Raven Edge ↔ Remote Raven Server`) solves
compression, credential isolation, and origin scheduling cleanly while keeping
Magpie's cross-vendor business groups (`coding`, `steering`, `fast`, `bot`,
`workflow`) intact above Edge.

## 2. Design Principles & Non-Goals

### Principles

1. **Single global configuration**: One unified `EdgeConfig` controls strategy
   (`auto`, `order`, `balanced`), global `origin_order`, timeouts, cooldown,
   and compression across all models and groups. No per-group origin ordering.
2. **Local-first by default**: Local Copilot (`local`) is managed inside Edge.
   In `auto` mode (distinct from the removed virtual `auto` model alias), any
   eligible ready `local` candidate always beats every remote origin—including
   after `local` recovers from cooldown and during multi-model group expansion.
3. **Edge-only mode is first-class**: `RAVEN_MODE=edge` (or `--mode edge`) runs
   without GitHub login, Copilot JWT, local catalog, or SOCKS5 bridge.
4. **Strict 3-surface parity**: CLI, TUI (`in-process` and `attach`), and Web
   Dashboard expose the same Edge controls over one `/api/edge/*` management
   surface.
5. **Credential isolation**: Remote `rk-*` keys live only in Raven's `0600`
   `edge_secrets.json` file—never in Magpie, SQLite, logs, or `GET` responses.
6. **Preservation of Raven invariants**: Client API keys remain separate from
   `RAVEN_INTERNAL_KEY`; empty DB never weakens auth; raw model IDs are never
   silently rewritten; native `/v1/{systemone,decisions,images/*}` remain
   single-shot, no-conversion, no-redirect raw passthrough; 7-layer
   `dependency-cruiser` rules stay enforced.

### Non-Goals

- Replacing Magpie's multi-vendor OAuth, cross-vendor routing groups, MCP
  routing, or agent config writers.
- Implementing Magpie's private `remote-magpie` / RFC 9842 `dcz` anchor format.
- Lossy prompt pruning or image re-encoding (breaks Copilot prompt cache).
- Upstream `ws:/responses` bridging and stateful `previous_response_id`
  continuation pinning (Copilot HTTP `/responses` does not accept
  `previous_response_id`; deferred to an orthogonal WebSocket follow-up).

## 3. Topology & Runtime Modes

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
   • Manages local (in-process) + N remote Raven proxy origins
   • Single global EdgeConfig + simple session affinity + cooldown breaker
   • Unified model catalog + Edge model groups (group/<id>)
   • Compresses remote hops only (cas-v1 + zstd); local skips loopback HTTP
                     │
     ┌───────────────┼───────────────────────┐
     │ in-process    │ H2 + cas-v1/zstd      │ H2 + cas-v1/zstd
     │               │ (primary + alt_urls)  │ (primary + alt_urls)
     ▼               ▼                       ▼
[Local Copilot]  [origin-a (proxy mode)]  [origin-b (proxy mode)]
                     │                       │
                     ▼                       ▼
               GitHub Copilot          GitHub Copilot
```

### 3.1 Runtime Mode, Listener Binding & Independent Web/TUI Launch Control

Engine mode and UI surfaces are **orthogonal**: Web Dashboard (`:7023`) is an
independent process communicating over `/api/*` with `RAVEN_PROXY_URL` +
`RAVEN_INTERNAL_KEY`, exposing identical functionality to the TUI (`packages/tui`).

- **Engine mode** (`loadConfig()` in `packages/proxy/src/config.ts`):
  - Precedence: `--mode <proxy|hybrid|edge>` > `RAVEN_MODE` > default `"proxy"`.
  - Invalid values fail fast with exit code `1`.
- **Listener host binding** (`--host <addr>` > `RAVEN_HOST`):
  - Empty defaults to all interfaces; set `RAVEN_HOST=127.0.0.1` (or
    `--host 127.0.0.1`) for local-only workstation Edge deployments so port
    `7024` is not exposed outside loopback.
- **Web toggle** (`--web` / `--no-web`, or `RAVEN_WEB=1|0`):
  - `bun run start:proxy -- --mode <mode>` (and `bun run start:edge`): starts
    the backend process only (**no Web** by default; auto-attaches embedded TUI
    when interactive TTY unless `--no-tui` / `RAVEN_NO_TUI=1`). Pass `--web`
    (or `RAVEN_WEB=1`) to also spawn the Web Dashboard alongside it.
  - `bun run dev` / `bun run start` / Docker `scripts/container-entrypoint.ts`:
    respects `RAVEN_WEB=0|1` (default `1` for full stack; when `RAVEN_WEB=0`,
    only the backend runs and container healthcheck probes `:7024/health` only,
    saving Next.js RAM).
  - **Standalone UI attach**: Web Dashboard (`bun run start:dashboard` /
    `dev:dashboard`) and standalone TUI (`bun run tui`) can always be started or
    stopped independently against any running `proxy`, `hybrid`, or `edge`
    instance.
  - **Persistent background daemon**: For workstation Edge daemons, supervise
    `bun run start:edge -- --no-tui` with a persistent OS manager (such as a
    `KeepAlive` macOS LaunchAgent or `Restart=always` systemd service) rather
    than an ephemeral shell background job.

### 3.2 Startup & Lifecycle

`lib/paths.ts` separates `ensureConfigDir()` (`0700` dir, all modes) from
`ensureGitHubTokenFile()` (`0600` token file, `proxy`/`hybrid` only). `edge`
mode never touches `github_token`.

| Startup Step | `proxy` (default) | `hybrid` | `edge` |
| --- | --- | --- | --- |
| `ensureConfigDir()`, SQLite (`initDatabase` + `initSchema` v4), request sink, retention, IP whitelist, CORS | Sync before listen | Sync before listen | Sync before listen |
| Load `edge_secrets.json`, start `EdgeService`, subscribe H2 PING RTT feed, bind HTTP listener & `/api/*`, async multi-route probes | Skipped | Sync before listen | Sync before listen (< 100 ms local boot) |
| Local Copilot bootstrap (token, version check, optimizations, server tools, SOCKS5 bridge, JWT sentinel, catalog refresh) | Sync before listen (existing behavior) | **Non-blocking background bootstrap** (cancellable on shutdown; missing `github_token`, bridge error, or initial JWT failure sets `local` to `error` with backoff retry and never blocks remote traffic) | **Skipped completely** |
| Server decompression & `cas-v1` | Accepts `decompress` + `cas-v1` and records inbound `codec`/`plain_bytes`/`wire_bytes` | Inbound `decompress` only (rejects inbound `X-Raven-Codec`) | Inbound `decompress` only (rejects inbound `X-Raven-Codec`) |

- `hybrid` exposes `POST /api/edge/origins/local/reconnect` to retry local
  Copilot initialization on demand.
- **Liveness vs Readiness**: `GET /health` and `GET /api/live` report process +
  SQLite health plus `runtime_mode` and `edge_enabled` immediately (even with
  zero origins). `GET /api/edge/status` reports `ready: boolean` (at least one
  origin with a loaded catalog). Requests with no eligible origin return `503
  edge_no_eligible_origin` (Google `503 UNAVAILABLE` on `/v1beta/*`).

### 3.3 Mode-Specific Route & Client Gates

In `edge` mode, Copilot and SOCKS5 paths are hard-blocked server-side even when
opening an existing `hybrid` DB:

| Surface / Route | `proxy` | `hybrid` | `edge` |
| --- | --- | --- | --- |
| `GET /api/live` | `runtime_mode: "proxy"`, `edge_enabled: false` | `runtime_mode: "hybrid"`, `edge_enabled: true` | `runtime_mode: "edge"`, `edge_enabled: true` |
| `GET /api/sentinel-status` | Live sentinel | Live sentinel (or `error`/`bootstrapping`) | Static `{ active: false, state: "disabled", runtime_mode: "edge" }` |
| `GET /api/copilot/*`, `POST /api/copilot/models/refresh`, `/api/settings/socks5*` | Enabled | Enabled | `409 mode_unsupported` |
| `PUT /api/settings` & `DELETE /api/settings/:key` | All keys | All keys | Allowlist only: `history_retention_days`, `cors_enabled`, `cors_allowed_origins`. All Copilot/version/optimization/server-tool keys return `409 mode_unsupported` on both `PUT` and `DELETE` |
| `GET /api/connection-info` | Local catalog | Effective Edge catalog + groups + `runtime_mode` | Effective Edge catalog + groups + `runtime_mode` |
| `/api/edge/*` | `status` shows disabled; mutations `409` | Full management | Full management (`local` absent) |
| TUI (`in-process` & `attach`) & Dashboard | Existing UI; Edge view read-only notice | Full UI + Edge view | Read `/api/live` first; in `edge` mode skip Copilot/Sentinel/SOCKS5/Server-Tools fetches (never batch them into Overview/Settings), show `Edge-only mode` notice; `/models` stays request analytics; `/connect` uses effective `/api/connection-info` |

## 4. Configuration, Data Model & Credential Isolation

### 4.1 Single Global `EdgeConfig`

Stored as one JSON record in SQLite `settings` under key `edge_config`:

```ts
export type EdgeStrategy = "auto" | "order" | "balanced";
export type EdgeCompressionMode = "auto" | "cas-zstd" | "zstd" | "off";

export interface EdgeConfig {
  strategy: EdgeStrategy;            // default: "auto"
  origin_order: string[];            // global priority list, default: ["local", ...remoteIds]
  session_ttl_sec: number;           // default: 21600 (6h; range 60..86400)
  connect_timeout_ms: number;        // default: 8000 (1000..60000)
  request_deadline_ms: number;       // default: 120000 (5000..300000)
  stream_idle_timeout_ms: number;    // default: 120000 (10000..600000)
  cooldown_sec: number;              // base cooldown on failure, default: 30 (5..3600)
  rate_limit_cooldown_sec: number;   // 429 cooldown without Retry-After, default: 60 (5..3600)
  compression: EdgeCompressionMode;  // default: "auto"
}
```

- All mutations to `edge_config`, `edge_origins`, and `edge_groups` serialize
  through one in-process `edgeConfigMutex`.
- `origin_order` rejects duplicates and unknown IDs; adding/deleting a remote
  origin appends/prunes it automatically. In `edge` mode, `"local"` is omitted
  from the public `origin_order` view (`GET /api/edge/config` / `status`) while
  staying preserved at its stored index in SQLite across `hybrid → edge →
  hybrid` transitions.

### 4.2 Origins, Multi-Route URLs, Private Secrets & Destination Binding

SQLite table (`SCHEMA_VERSION = 4`):

```sql
CREATE TABLE IF NOT EXISTS edge_origins (
  id TEXT PRIMARY KEY,            -- ^[a-z0-9][a-z0-9_-]{0,31}$; "local" reserved
  name TEXT NOT NULL,
  url TEXT NOT NULL,              -- normalized primary https://... or loopback http://...
  alt_urls_json TEXT NOT NULL DEFAULT '[]', -- up to 4 normalized alternate route URLs
  enabled INTEGER NOT NULL DEFAULT 1,
  key_prefix TEXT NOT NULL,       -- redacted display only, e.g. "rk-b123...0a8d"
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

Secrets & safety rules:

- Remote `api_key` values live **only** in `edge_secrets.json`
  (`RAVEN_EDGE_SECRETS_PATH` or `path.join(getConfigDir(), "edge_secrets.json")`),
  written atomically via `O_CREAT | O_EXCL | 0o600` temp file → `rename`,
  binding each key to `{ key, url, alt_urls? }`. Plaintext keys are never
  written to SQLite, logs, or API responses.
- **URL validation**: Remote URLs (`url` and up to `MAX_ORIGIN_ALT_URLS = 4`
  entries in `alt_urls`) must use `https://` with no embedded credentials,
  query, or fragment. `http://` is allowed only for loopback (`127.0.0.1`,
  `localhost`, `[::1]`). Trailing `/` and `/v1` are stripped, and duplicates
  matching `url` or earlier alternates are deduplicated.
- **Destination-bound secret rule**: On `PUT /api/edge/origins/:id`, if the
  normalized `url` changes **or any brand-new URL is added to `alt_urls`**, a
  replacement non-empty `api_key` is **mandatory** (omitting it returns `400
  destination_change_requires_key`) so a previous key is never transmitted to an
  unapproved host. Removing or reordering already-bound `alt_urls` reuses the
  existing secret and re-persists `edge_secrets.json`. On restart, any DB
  `url`/`alt_urls_json` mismatch against `edge_secrets.json` fails closed.
- **Immutable per-send snapshot**: When sending a request, Edge snapshots
  `{ originId, instanceId, revision, url, alternateUrls?, apiKey, capabilities }`
  upfront so in-flight sends never mix a rotated URL with an old key. Changing
  `url`, `alt_urls`, `api_key`, or toggling `enabled` bumps `revision` and
  clears that origin's `knownHashes`, sticky bindings, and cached catalog until
  a fresh probe matching `revision` succeeds. Late probe results with stale
  `revision` are discarded.
- `"local"` is built-in in `hybrid` mode: `PUT /api/edge/origins/local` allows
  toggling `{ enabled }` (stored as `edge_local_enabled` in `settings`);
  `POST`/`DELETE` reject `"local"` with `400`.

### 4.3 Edge Model Groups (`edge_groups` Table)

```sql
CREATE TABLE IF NOT EXISTS edge_groups (
  id TEXT PRIMARY KEY,            -- ^[a-z0-9][a-z0-9._-]{0,63}$ (exposed as "group/<id>")
  name TEXT NOT NULL,
  models_json TEXT NOT NULL,      -- JSON array of >= 1 distinct raw model IDs; no "group/" nesting
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

- External name is `group/<id>`. Rejects empty lists, duplicates, nested
  `group/*`, and IDs colliding with known raw models (`400`).
- Exact raw model ID lookup always wins over `edge_groups`; if an upstream
  catalog ever contains a literal `group/<x>`, `GET /v1/models` and
  `GET /v1beta/models` omit the shadowed group so listing IDs stay unique.
- Unknown group → `404`; disabled group → `400 group_disabled`; no eligible
  origin → `503 edge_no_eligible_origin`.
- Native endpoints (`/v1/systemone`, `/v1/decisions`, `/v1/images/*`) reject
  Edge group aliases with `400 native_group_unsupported`.

### 4.4 SQLite Migration (v2 → v3 → v4) & Audit Columns

- **`db/requests.ts` & `core/api-types.ts` & `db/request-sink.ts`**: Add 4
  nullable audit columns to `EXTRA_COLUMNS`, `RequestRecord`, `REQUEST_COLS`,
  `INSERT_SQL`, and sink: `origin_id TEXT`, `codec TEXT`, `plain_bytes INTEGER`,
  `wire_bytes INTEGER`. Both Edge outbound sends and Proxy-mode inbound
  compressed requests persist compression bytes; Edge also extracts token usage
  (streaming SSE and buffered JSON) and derives distinct sticky `session_id`
  labels when clients omit an explicit `user` / `metadata.user_id`.
- **`db/schema.ts` (`SCHEMA_VERSION = 4`)**:
  - Fresh DB (`0`): create v4 tables (including `alt_urls_json`) and stamp
    `user_version = 4`.
  - Upgrade from `1` → `2` → `3` → `4`: sequential transactional migrations
    (`migrateV1ToV2`, `migrateV2ToV3`, idempotent `migrateV3ToV4` adding
    `edge_origins.alt_urls_json TEXT NOT NULL DEFAULT '[]'`).
  - Existing `4`: idempotent verify.
- **Single terminal log per logical request**: Extend `RequestContext`
  (`core/context.ts`) with optional `emitLogs?: boolean` and
  `onComplete?: (outcome) => void`. In `hybrid`/`edge` mode, Edge owns the sole
  `request_start` and sole `request_end` (persisted once to SQLite); when
  dispatching to `local` in-process, the local path runs with `emitLogs: false`
  and reports final tokens/status/errors via `onComplete` after actual stream
  or tool-loop termination.

## 5. Scheduling, Eligibility & Protocol Rules

### 5.1 Four Origin States & Simple Cooldown Breaker

Each origin has one of **4 runtime states**:
- `ready`: verified catalog loaded and healthy.
- `cooling`: temporarily skipped until `cooldown_until` after a transport
  error, timeout, `429`, or `5xx`.
- `error`: unavailable with a human-readable `last_error` (initial probe
  pending/failed, `401`/`403` auth error, missing secret, or `local`
  unauthenticated/bridge error). Excluded until `probe`/`reset`/`reconnect`
  succeeds.
- `disabled`: manually turned off by the user.

Breaker behavior:
- Failures on a remote origin increment `consecutiveFailures` and set
  `cooldown_until = now + min(cooldown_sec * 2^(n-1), 300s)` (or `Retry-After`
  capped at `600s` on `429`).
- Once `now >= cooldown_until`, the origin is eligible to serve a trial
  request: success resets `consecutiveFailures = 0` and returns it to `ready`;
  failure re-opens cooldown with backoff.
- Model-specific `400`/`404` responses never open the breaker. Local
  `checkRateLimit` (`429`) cools only `local` and permits pre-dispatch failover
  to ready remotes.

### 5.2 Per-Origin Eligibility Filter

Before ranking or group expansion, each `(origin, candidateModel)` pair is
evaluated independently against that origin's own cached catalog snapshot
(refreshed on probe, every 10 min, and on demand):

1. Origin must be `ready` (or `cooling` with expired `cooldown_until`).
2. **Exact catalog membership first**:
   - Anthropic (`/v1/messages`, `/v1/messages/count_tokens`): resolve client
     aliases against this origin's model IDs via
     `resolveAgainstCatalog(translateModelName(candidateModel, anthropicBeta), originModelIds)`.
   - All other protocols: `resolved = candidateModel`.
   - Look up `entry = origin.models.find(m => m.id === resolved)`. If absent,
     **eliminate immediately** (never fall through to `pickStrategy`'s
     empty-catalog fallback or static evidence).
3. **Capability-type & endpoint check**:
   - `/v1/embeddings` / `/embeddings`: require `capabilities.type === "embeddings"`
     or `/embeddings` in `supported_endpoints`.
   - Conversational / generation routes: **reject** entries where
     `capabilities.type` is present and not `"chat"` (prevents embeddings-only
     entries from matching chat/generation).
   - Native routes (`/v1/systemone`, `/v1/decisions`, `/v1/images/*`): require
     exact native path in `supported_endpoints`.
   - Run `pickStrategy({ protocol, model: resolved, models: [entry], stream,
     anthropicBeta, imageEndpoint })` with `models: [entry]` and `evidence`
     filtered to `entry.id`; eliminate on `reject`.
4. **Pure conversion compatibility pre-check** (reusing exact execution
   adapters from `strategies/translated.ts:183–225`):
   - `copilot-translated` (`messages-to-chat`) → `translateToOpenAI`
   - `protocol-converted` (`messages-to-responses`) → `messagesToResponsesPayload`
     (includes `stop_sequences` rejection)
   - `copilot-chat-via-responses` / `protocol-converted` (`chat-to-responses`) →
     `assertChatViaResponsesSupported` + `chatRequestToResponses` **only** (never
     `rejectUnsupportedChat`, so `response_format` `json_object`/`json_schema`
     stays supported while non-empty `stop` and `n !== 1` are rejected)
   - `protocol-converted` (`chat-to-messages`) → `chatRequestToMessages`
   - `protocol-converted` (`responses-to-chat` / `responses-to-messages`) →
     `responsesRequestToChat` (+ `chatRequestToMessages`)
   - `gemini-chat` → `parseGeminiRequest` + `geminiToChat`
   - If the adapter throws `ClientInputError` for a valid client payload,
     eliminate that conversion-only `(origin, model)` pair so a native-capable
     origin can win; if all origins fail, return the canonical `400`.

### 5.3 Single Deterministic Selection Table

Given eligible `(origin, model)` pairs `E` (preserving group `modelIndex`) and
optional scoped `sticky = { originId, model }`:

| Strategy | Selection Order |
| --- | --- |
| **`auto`** (default) | **1.** If `E` has any ready `local` pair, pick the `local` pair with lowest `modelIndex` (always `local > any remote`, including after cooldown recovery and for group `[A, B]` where `A` is remote-only and `B` is local-eligible, regardless of `origin_order`).<br>**2.** Otherwise, if `sticky` matches a ready remote pair in `E`, pick it and refresh the 6h sliding TTL.<br>**3.** Otherwise, for the lowest `modelIndex`, use **Rendezvous Hashing (HRW)** keyed by `sessionKey` across healthy, non-degraded idle remotes (yielding to lower `inflight` or severe TTFT degradation) so cold or expired sessions deterministically land on the same remote for maximum CAS reuse; fall back to `(inflight, ewma_ttft_ms, origin_order_index)` when no `sessionKey` exists. |
| **`order`** | **1.** If `sticky` matches a ready pair in `E`, pick it.<br>**2.** Otherwise pick the ready pair minimizing `(modelIndex, origin_order_index)`. |
| **`balanced`** | **1.** If `sticky` matches a ready pair in `E`, pick it.<br>**2.** Otherwise pick the ready pair minimizing `(modelIndex, inflight, ewma_ttft_ms, origin_order_index)`. |

If no `ready` pair exists:
- For conversational non-native endpoints: if at least one eligible non-`Retry-After`
  origin is `cooling`, try the single pair with the earliest `cooldown_until`
  once; if all eligible origins are in explicit `Retry-After`, return `429`;
  otherwise return `503 edge_no_eligible_origin`.

**Scoped Session Affinity** (conversational endpoints only, bounded LRU of
4,096 entries, TTL `session_ttl_sec`):
- Key: `sha256(clientApiKeyId + "\0" + protocolFamily + "\0" + requestedTarget + "\0" + sessionSignal)`.
- `sessionSignal` priority: headers (`Session-Id` → `Thread-Id` → `X-Session-Id`
  → `X-Opencode-Session-Id`) → body (`prompt_cache_key`, or `_session_<id>`
  inside Anthropic `metadata.user_id`; plain OpenAI `user` excluded) →
  prefix fingerprint of system prompt + first user message (first 4 KiB each;
  skipped if < 16 bytes).

### 5.4 Pre-Dispatch Failover & Protocol Matrix

Raven Server attaches **`X-Raven-Pre-Dispatch: 1`** on errors returned strictly
before any upstream model or server-tool call begins (`apiKeyAuth`,
`decompress`, `cas-decode`, `checkRateLimit`, `pickStrategy` reject, `508` hop
guard).

- **Allowed failover** (max `min(eligibleOrigins, 3)` distinct origins, before
  any response byte is written to the client): confirmed pre-send connect
  failure (`connect_timeout_ms`, 0 body bytes written) OR remote `401`/`403`/
  `429`/`503` carrying `X-Raven-Pre-Dispatch: 1`.
- **No replay (unknown execution)**: post-write EOF/reset, `request_deadline_ms`
  timeout, unmarked `502`/`503`/`504`/`520`–`524`, locally synthesized `3xx`
  refusal, or anything after downstream headers commit. Mark origin `cooling`
  for subsequent turns and return the error.

| Endpoint (with aliases) | Model / Group Handling | Remote Compression | Pre-Send / Pre-Dispatch Failover | Special Rules |
| --- | --- | --- | --- | --- |
| `POST /v1/chat/completions`, `/chat/completions` | JSON `model`; group replaces `model` | `cas-v1+zstd` or `zstd` | Yes (pre-send & pre-dispatch) | Transfer stream ownership to EOF |
| `POST /v1/responses` | JSON `model`; group replaces `model` | `cas-v1+zstd` or `zstd` | Yes (pre-send & pre-dispatch) | Preserve SSE event IDs |
| `POST /v1/messages` | JSON `model`; per-origin alias check; group replaces `model` | `cas-v1+zstd` or `zstd` | Yes (pre-send & pre-dispatch) | Forward `anthropic-version`/`anthropic-beta`; Tavily `decorate()` runs **only** at executing Raven |
| `POST /v1/messages/count_tokens` | JSON `model` | Local only | N/A | Local estimate from effective catalog; sentinel `1` if metadata unavailable |
| `POST /v1beta/models/:model{.+}:generateContent`, `:streamGenerateContent` | URL path `:model` (supports `group/<id>`); rewrites outbound path only | `cas-v1+zstd` or `zstd` | Pre-connect only (**no** HTTP-status replay per `docs/32-gemini-cli.md`) | Validate `?alt=sse`; no SSE keepalive comments; internal CAS 409 consumed before `geminiErrorResponses` |
| `POST /v1beta/models/:model{.+}:countTokens` | Validate original `:model` vs `generateContentRequest.model` before group expansion | Local only | N/A | Local estimate from effective catalog; `x-raven-token-count: estimate`; `503` if unavailable |
| `GET /v1beta/models`, `/:model{.+}` | Effective Chat union + non-shadowed groups | Local only | N/A | Google `404` if unknown |
| `POST /v1/embeddings`, `/embeddings` | JSON `model`; group allowed | `zstd` only | Yes | Stateless pick |
| `POST /v1/systemone`, `/v1/decisions`, `/v1/images/generations`, `/v1/images/edits` | Raw model ID only (`group/<id>` → `400`) | `zstd` only (raw multipart bytes for edits) | **No** (strict single-shot) | `redirect: "manual"`; raw 2xx bytes intact; failures (incl. HTTP-200 failure JSON) redacted before truncation |

### 5.5 Data-Plane Handling, Wire Isolation & Stream Ownership

1. **Authenticated byte owner**: After `apiKeyAuth` → `hopCheck` → `decompress`,
   `composition/edge.ts` reads the bounded body once (`<= RAVEN_MAX_BODY_BYTES`),
   preserving `req.signal`, exact `Content-Type` (including multipart boundary),
   and Hono context (`db`, key/IP variables, `c.env.disableIdleTimeout`).
2. **Model substitution**: Raw model requests forward the exact original bytes
   verbatim. Edge `group/<id>` requests (conversational JSON only) rewrite
   `model` via `JSON.parse` + `JSON.stringify` (Gemini rewrites the outbound URL
   path) and recompute `plainBytes` / `X-Raven-Plain-Sha256`.
3. **Local continuation**: Invokes injected `dispatchLocalContinuation` carrying
   the admitted Hono context, resolved bytes/model, combined `AbortSignal`,
   `emitLogs: false`, and `onComplete`—bypassing `createApp()` re-entry.
4. **Remote wire boundary**:
   - Fresh outbound headers: `Authorization: Bearer <snapshot.apiKey>`,
     `Content-Type`, `Accept`, `anthropic-version`, `anthropic-beta`,
     `X-Raven-Hop`, `Accept-Encoding: identity` (streaming) or `gzip, deflate`
     (non-streaming), plus encoder-owned compression headers.
   - Strips client auth (`Authorization`, `x-api-key`, `x-goog-api-key`,
     `Cookie`), forwarding headers, hop-by-hop headers, and client `X-Raven-*`.
   - `redirect: "manual"`: `3xx` suppresses `Location` and returns sanitized `502`.
   - Response headers filtered to allowlist (`Content-Type`, `Cache-Control`,
     `x-raven-token-count`, `Retry-After`).
   - Error bodies (any non-2xx, native HTTP-200 failure JSON, or SSE inline error
     events) are inspected up to `256 KiB` (overflow → static safe message),
     redacted with `redactUpstreamText(text, [snapshot.apiKey])` **first**, then
     truncated to `8192` bytes. Valid native 2xx JSON returns raw bytes intact.
5. **Loop guard (`middleware/hop-guard.ts`)**: Rejects `X-Raven-Hop >= 2` on any
   node and `X-Raven-Hop >= 1` on scheduling nodes (`hybrid`/`edge`) with `508
   Loop Detected`; Edge increments `X-Raven-Hop` by 1 on outbound remote sends.
6. **Stream ownership**: Call `disableRequestIdleTimeout(c.env)` before awaiting
   upstream headers; commit downstream `200` only after upstream `2xx` headers.
   Transfer `inflight` release, `stream_idle_timeout_ms`, backpressure, abort
   propagation, and single `finalizeOnce()` to the stream pump through EOF or
   cancellation.

### 5.6 Multi-Route Smart Selection, HTTP/2 Persistent Pool & Route Logging

Logical **Origin** state (shared `OriginKnownHashCache` CAS hashes, Copilot
account/429 quota, sticky session affinity, and Rendezvous Hash identity) is
decoupled from **Transport Routes** (`[url, ...alt_urls]`):

- **HTTP/2 persistent connection pool (`upstream/edge-h2-pool.ts`)**: Remote
  `https://` routes share multiplexed HTTP/2 sessions across probes and
  requests (eliminating per-request TCP + TLS handshakes), with automatic
  HTTP/1.1 fallback when ALPN `h2` is unsupported or an outbound HTTP proxy is
  configured, plus `25s` HTTP/2 `PING` keepalive frames (`subscribePing()`).
- **Parallel probing & EWMA RTT hysteresis (`edge/route-selector.ts`)**:
  - `probeOrigin` probes every route on an origin in parallel; the origin stays
    `ready` as long as at least one route succeeds.
  - Every successful probe and 25s H2 `PING` updates that route's pure network
    `ewma_rtt_ms` (α = 0.3). Failed probes or PING timeouts place only that
    route into exponential cooldown (up to 300s), cleared by `resetOrigin` or
    recovery.
  - Active route switching applies hysteresis: a challenger route replaces
    `active_url` only when it is both **`>= 30ms` AND `>= 20%` faster** (or
    immediately if the current route enters cooldown), preventing route
    flapping.
- **Layered transport vs account failover**:
  - Within a single origin send (`sendToRemoteOrigin`), transport-layer errors
    before origin dispatch—`preSendConnectFailure`, non-Raven proxy `413`
    (missing `X-Raven-Pre-Dispatch: 1`), Cloudflare `521`/`522`/`523`, or
    pre-dispatch `502`/`503`—cool the failed route and immediately retry the
    same encoded `cas-v1+zstd` envelope on the origin's next healthy alternate
    route with **zero CAS cold start**.
  - Account/quota/origin errors (`429`, `401`/`403`, unmarked 5xx) do **not**
    retry same-origin alternate routes; they escalate directly to origin-level
    failover (e.g., `origin-a` → `origin-b`).
  - Native raw endpoints (`/v1/{systemone,decisions,images/*}`) remain strictly
    single-shot with zero route retries.
- **Observability & runtime logs**:
  - Every `active_url` change logs a structured `system` event (`INF` for
    `h2-ping`/`probe`/`reset`/`transport` switches with RTTs; `WRN` for
    `h2-ping-failed` and same-origin `route failover`).
  - Every Edge `request_end` event carries `routeHost`, rendered by
    `util/terminal-format.ts` as `<originId>@<routeHost>` on terminal and
    daemon log lines (pure `proxy` mode log lines are unchanged).
- **Private-mesh HTTPS routes (`*.ts.net`) without global MagicDNS**:
  - Workstations behind corporate DNS or Zero Trust Network Access (ZTNA)
    agents often disable global Tailscale DNS (`CorpDNS: false`) to avoid
    resolver conflicts, causing `https://<origin>.<tailnet>.ts.net` to fail
    system DNS resolution even when the underlying Tailscale IP (`100.x.y.z`)
    is directly reachable.
  - Because `alt_urls` require valid HTTPS hostnames matching the remote TLS
    certificate (SNI), operators can bypass global MagicDNS in two ways:
    1. **Static `/etc/hosts` entries (preferred on managed/ZTNA laptops)**:
       Map `<tailnet-ip> <origin>.<tailnet>.ts.net` in `/etc/hosts` and flush
       the OS DNS cache. `/etc/hosts` resolves ahead of corporate ZTNA DNS
       interceptors (avoiding synthetic fake-IP detours) and routes traffic
       directly over the Tailscale tunnel interface with valid TLS SNI.
    2. **Per-domain split resolver (macOS `/etc/resolver/<tailnet>.ts.net`)**:
       Point only `<tailnet>.ts.net` to `nameserver 100.100.100.100` for
       dynamic tailnet resolution without touching global DNS. Verify via
       `curl -w "%{remote_ip}"` that traffic reaches the real `100.x.y.z`
       address rather than a corporate ZTNA synthetic IP; if intercepted, fall
       back to `/etc/hosts`.
  - After changing OS DNS resolution for an already-attached alternate route,
    restart local Raven Edge so the HTTP/2 persistent pool drops any sockets
    opened against stale/proxied IPs, then re-probe.

## 6. Wire Compression & Lightweight `cas-v1`

Both middlewares execute **after** `apiKeyAuth` and preserve `req.signal`.

### 6.1 Layer 1: Standard HTTP Request Decompression (`middleware/decompress.ts`)

- Routes: `POST`/`PUT`/`PATCH` on `/v1/*`, `/chat/*`, `/embeddings`, `/v1beta/*`.
- Encodings: single token `gzip`, `x-gzip`, `deflate`, or `zstd` (chains or
  unknown → `415`).
- Saves `c.set("originalContentEncoding", enc)` before stripping
  `Content-Encoding` / `Content-Length`.
- Streaming decompression via `node:zlib` (`createGunzip`, `createInflate`,
  `createZstdDecompress`) with hard `RAVEN_MAX_BODY_BYTES = 64 MiB` cap (`413`
  on overflow; `400` on corrupt stream; all rejections carry
  `X-Raven-Pre-Dispatch: 1`).

### 6.2 Layer 2: Version-Adaptive Negotiation & `cas-v1` Deduplication

Because `local` and remote VPS nodes (`origin-a`, `origin-b`, etc.) are often
upgraded on different schedules, Edge **never assumes** every origin runs the
same Raven version or supports compression. Every origin is probed and
negotiated independently (capability-first, version-aware).

#### Version & Capability Discovery

Newer Raven servers advertise version and explicit capabilities on both
`GET /health` (unauthenticated) and `GET /v1/models` (authenticated):

```http
X-Raven-Version: 4.1.0
X-Raven-Capabilities: decompress=gzip,deflate,zstd; codec=cas-v1; pre_dispatch=1
```

(`GET /health` also includes `{ status: "ok", version, runtime_mode,
capabilities }` while remaining backward-compatible with existing health
checks.)

Per-origin negotiated state cached alongside its catalog snapshot:

```ts
export interface OriginCapabilities {
  server_version: string | null;            // e.g. "4.1.0", or null for legacy Raven (<4.1)
  decompress: ("gzip" | "deflate" | "zstd")[];
  codecs: string[];                         // e.g. ["cas-v1"]
  pre_dispatch_marker: boolean;             // true when pre_dispatch=1 is advertised
}
```

- **Built-in `local` (`hybrid` mode, in-process)**: same process and version as
  Edge (`transport: "in-process"`, always uncompressed, always in sync).
- **External HTTP origins (remotes or external loopback `local` in `edge`
  mode)**: refreshed on initial probe, every 10 minutes, and on demand via
  `probe` / `models/refresh`.
  - **Automatic upgrade detection**: Once an older remote (e.g., `origin-b` on
    `v4.0.11`) is upgraded, the next catalog refresh detects `zstd` + `cas-v1`
    and activates compression automatically without restarting Edge.
  - **Runtime rollback self-healing**: If a previously capable remote is
    rolled back to an older version and rejects a compressed request with `415
    Unsupported Media Type` (before upstream execution), Edge immediately clears
    that origin's cached `decompress`/`codecs`, triggers an async re-probe, and
    retries that request **once** in plaintext.
  - **Legacy `pre_dispatch` fallback**: When `pre_dispatch_marker === false`
    (legacy Raven server), Edge applies conservative failover—retrying only on
    confirmed pre-send connect failures or `401`/`403` auth rejections, never
    replaying ambiguous errors.

#### Ordered Adaptive Compression Choice

Evaluated top-to-bottom per origin's negotiated `OriginCapabilities` (first
match wins):

1. `compression === "off"` OR in-process `local` / loopback OR `plainBytes < 1024`
   → **`none`**.
2. Origin advertises no supported `decompress` encoding (legacy server) →
   **`none`** (surface `"legacy (no compression)"` hint in CLI/TUI/Web).
3. Conversational JSON route (`Content-Type` absent, `application/json`, or
   `*+json`) with `plainBytes >= 16384` AND `compression` in `{"auto", "cas-zstd"}`
   AND origin advertises both `zstd` and `cas-v1` → **`cas-v1+zstd`** (Edge sets
   outbound `Content-Type: application/json; charset=utf-8` for the envelope).
4. Origin advertises `zstd` → **`zstd`**.
5. Origin advertises `gzip` (and `compression === "auto"`) → **`gzip`**.
6. Otherwise → **`none`**.
- If compressed `wireBytes >= plainBytes`, fall back to **`none`**.

**Bit-exact envelope (`protocols/cas/codec.ts`, pure O(N) UTF-8 scanner)**:

```json
{
  "v": 1,
  "put": { "<sha256-hex>": "<exact raw UTF-8 slice>" },
  "seq": [
    "{\"model\":\"gpt-6.3-astra\",\"tools\":",
    ["<sha256-tools>"],
    ",\"input\":[",
    ["<sha256-turn-0>"],
    ",{\"role\":\"user\",\"content\":\"next turn\"}]}"
  ]
}
```

- Non-overlapping extraction (`prev.end <= next.start`) with **deterministic
  Prefix-Chunking**:
  - Top-level `tools`, `system`, `instructions` (`2 KiB`–`16 MiB`; if `> 16 MiB`,
    extract nested `16 KiB`–`16 MiB` string literals).
  - Top-level `messages`, `input`, `contents` arrays: items containing nested
    string literals `>= 16 KiB` (e.g., base64 images) extract those literals;
    smaller contiguous history turns are grouped into deterministic `16 KiB`
    prefix buckets (`DEFAULT_PREFIX_GROUP_TARGET_BYTES = 16 KiB`,
    `DEFAULT_MIN_ITEM_BYTES = 2 KiB`) so growing conversations reuse every
    completed prefix bucket immediately from Turn 2 onward.
- Headers: `Content-Encoding: zstd`, `X-Raven-Codec: cas-v1`,
  `X-Raven-Plain-Sha256: <hex>`.

**Middleware order in `app.ts`** (keeps Gemini public error envelope intact):

```
/v1/*, /chat/*, /embeddings:
  apiKeyAuth -> hopCheck -> decompress -> cas-decode -> Edge/Route

/v1beta/*:
  geminiErrorResponses (bypasses ONLY when c.get("internalTransportBypass") === true)
    -> apiKeyAuth({ googleApiKey: true })
    -> hopCheck
    -> decompress
    -> cas-decode (sets internalTransportBypass=true on 409 cas_miss)
    -> Edge/Gemini route
```

**Server `middleware/cas-decode.ts` & simple single-fallback recovery**:
- Active only in `proxy` mode on conversational JSON `POST` routes with
  `originalContentEncoding === "zstd"` and normalized `Content-Type ===
  "application/json"`.
- Validates `v === 1`, each `put` entry (`sha256(slice) === hash`, single blob
  `<= 16 MiB`), pre-sums exact reassembled byte length (`<= 64 MiB` before
  allocating), resolves `[hash]` from `put` or key-scoped `(keyId, sha256)` LRU
  (`128 MiB`/key, `256 MiB` global via `RAVEN_CAS_MAX_BYTES`, **6h TTL** via
  `RAVEN_CAS_TTL_MS`), and verifies `sha256(reassembled) ===
  X-Raven-Plain-Sha256`.
- On any missing hash: returns `409` with `X-Raven-Pre-Dispatch: 1`,
  `X-Raven-Cas-Miss: 1`, and `{"error":{"type":"cas_miss","missing":[...]}}`
  without mutating LRU or calling upstream.
- On success: stores `put` blobs in `(keyId, sha256)` LRU and attaches
  `X-Raven-Cas-Stored: all` on HTTP `2xx` responses.
- **Simple Edge recovery**:
  - Edge updates per-`(originId, revision)` bounded `knownHashes` (16,384
    entries, **6h TTL** matching server CAS and sticky sessions) only on `2xx`
    responses carrying `X-Raven-Cas-Stored: all`.
  - On `409` carrying `X-Raven-Pre-Dispatch: 1` + `X-Raven-Cas-Miss: 1` with
    non-empty `missing ⊆ omittedRefs` (equality allowed): delete `missing` from
    `knownHashes` and immediately **retry once with plain `Content-Encoding:
    zstd`** (full body compressed 6–8x, zero multi-step 409 state machine; next
    turn naturally resumes `cas-v1`).

## 7. Unified Management API & 3-Surface Parity (CLI / TUI / Web)

### 7.1 Shared Management & Security Boundaries

- `createApp()` (HTTP, `dashboardAuth`: loopback + `RAVEN_INTERNAL_KEY`) and
  `createInternalApiApp()` (embedded TUI) mount the same `EdgeService` and
  `createEdgeManagementRoutes()`.
- `GET /api/live` (Proxy and `packages/dashboard/src/app/api/live/route.ts`)
  propagates `runtime_mode` and `edge_enabled`. `packages/tui` adds these to
  `LiveInfo` (distinct from `TuiDataSource.mode: "in-process" | "attach"`).
- CLI (`cli/edge.ts`) and attached TUI (`http-source.ts`) validate loopback-only
  `baseUrl` and enforce `redirect: "error"`.
- Dashboard (`packages/dashboard`):
  - Default `dev`/`start` binds `-H 127.0.0.1` (override via
    `RAVEN_DASHBOARD_HOST` for network deployments).
  - `src/app/api/[...path]/route.ts` adds `"edge"` to `ALLOWED_PREFIXES`,
    registers `edge/origins/*/probe`, `edge/origins/*/reset`,
    `edge/origins/local/reconnect`, and `edge/models/refresh` in
    `isPostOnlySubpath()`, and enforces same-origin `Origin`/`Host` checks on
    mutations.
  - When Google OAuth is enabled (`isAuthEnabled === true`) on a network
    deployment, secret-bearing origin writes (`POST`/`PUT`/`DELETE
    /api/edge/origins*`) require non-empty `ALLOWED_EMAILS` matching the
    signed-in user (`403` otherwise).

### 7.2 Management Endpoints (`/api/edge/*`)

- `GET /api/edge/status` — `runtime_mode`, `edge_version`, `enabled`, `ready`,
  `EdgeConfig`, per-origin status (`ready`/`cooling`/`error`/`disabled`,
  `last_error`, `alt_urls`, `active_url`, per-route `routes[]` with `active`,
  `state`, `ewma_rtt_ms`, `cooldown_until`, `server_version`,
  `negotiated_codec`, `capabilities`, `inflight`, `ewma_ttft_ms`),
  `active_sessions`, in-memory compression stats (`plain_bytes`, `wire_bytes`,
  `saved_pct`, `cas_hit_rate`). Legacy origins missing compression support are
  flagged clearly in CLI, TUI, and Web.
- `GET` / `PUT /api/edge/config` — read/update single global `EdgeConfig`.
- `GET` / `POST /api/edge/origins`, `PUT` / `DELETE /api/edge/origins/:id` —
  origin CRUD including optional `alt_urls` (masked `key_prefix` only; `local`
  supports `PUT { enabled }`).
- `POST /api/edge/origins/:id/probe`, `POST /api/edge/origins/:id/reset`,
  `POST /api/edge/origins/local/reconnect` — live parallel multi-route probe,
  clear origin + per-route cooldowns, retry local bootstrap.
- `GET /api/edge/models`, `POST /api/edge/models/refresh` — aggregated models
  and catalog refresh.
- `GET` / `POST /api/edge/groups`, `PUT` / `DELETE /api/edge/groups/:id` —
  Edge model group CRUD.
- `GET` / `DELETE /api/edge/sessions` — view truncated-hash sticky bindings /
  clear all.

### 7.3 3-Surface Parity Matrix

| Capability | CLI (`bun run edge -- ...`) | TUI (Edge Tab) | Web Dashboard (`/edge`) |
| --- | --- | --- | --- |
| Status & compression metrics | `edge status [--json]` (multi-route origins show `routes: *<active> (<rtt>ms) \| ...`) | Header metrics strip | Overview cards |
| Strategy, global `origin_order`, compression, timeouts/cooldowns | `edge config get\|set`, `edge order <ids...>` | `s` strategy, `K`/`J` reorder, `c` config modal | Global config form + reorder buttons |
| Origins CRUD, multi-route `--alt-url`, toggle, probe, reset, local reconnect (`--key-stdin`/masked) | `edge origin ls\|add\|edit [--alt-url <u1,u2>]\|rm\|enable\|disable\|probe\|reset\|reconnect-local` | Origins list (`a`/`e`/`d`/`Space`/`t`/`r`/`L`) | Origins table + modal + action buttons |
| Aggregated Models + refresh | `edge models [--json] [refresh]` | Models sub-pane (`m`) + `R` refresh | Models table + Refresh |
| Edge Groups CRUD | `edge group ls\|add\|edit\|rm` | Groups sub-pane (`g`) + `a`/`e`/`d`/`Space` | Groups table + modal |
| Active Sessions view & clear | `edge sessions [--json] [clear]` | Sessions sub-pane (`v`) + `x` clear | Sessions drawer/table + Clear |
| `proxy` mode handling | `status` shows disabled; mutations return 409 | Read-only banner | Read-only banner |

## 8. 7-Layer Module Layout & Architecture Gate

```
packages/proxy/src/
├── protocols/cas/codec.ts       # Pure O(N) UTF-8 JSON scanner, prefix-chunking & cas-v1 encode/decode
├── middleware/
│   ├── decompress.ts            # gzip/deflate/zstd streaming decompression + 64 MiB cap
│   ├── cas-decode.ts            # (keyId, sha256) 6h LRU + cas-v1 reassembly
│   └── hop-guard.ts             # X-Raven-Hop 508 loop protection
├── db/{schema,requests,edge}.ts # Schema v4 (alt_urls_json), 4 audit columns, Edge CRUD
├── lib/edge-secrets.ts          # 0600 atomic destination-bound edge_secrets.json store
├── upstream/
│   ├── edge-h2-pool.ts          # Persistent HTTP/2 pool + 25s PING RTT feed + H1 fallback
│   └── edge-client.ts           # Outbound remote Raven client (multi-route failover, redaction, 409 zstd retry)
├── edge/{types,route-selector,scheduler,catalog,service}.ts
├── composition/edge.ts          # Sole bridge between routes/, local Copilot continuation & EdgeService
├── routes/edge-management.ts    # /api/edge/* management routes
└── cli/edge.ts                  # Loopback-validated CLI client (--alt-url, --key-stdin)
```

`dependency-cruiser.config.cjs` additions (preserving existing `type-only`
imports from `protocols/` to `upstream/types.ts`):
1. `core-is-concretion-free`: also forbid `core/` → `edge/`, `middleware/`, `middleware.ts`.
2. `protocols-are-pure`: also forbid `protocols/` → `db/`, `edge/`, `middleware/`, `middleware.ts`.
3. `protocols-no-upstream-value`: forbid `protocols/` → `upstream/` with `dependencyTypesNot: ["type-only"]`.
4. `routes-no-edge-concrete`: forbid `routes/` → `edge/` with `dependencyTypesNot: ["type-only"]`.
5. `edge-no-composition-or-routes`: forbid `edge/` → `composition/`, `routes/`.

## 9. Local Gateway (Magpie) Integration

Run local Raven in `hybrid` (`local` + remote origins) or `edge` (remote
origins only, with `RAVEN_HOST=127.0.0.1` and `RAVEN_WEB=0`) on
`127.0.0.1:7024`:

1. Add remote origins (`origin-a`, `origin-b`, with optional `--alt-url`
   direct/mesh routes) and pipe their keys via `--key-stdin` into Raven Edge.
2. Authenticate local gateway traffic using either a loopback-restricted DB
   key (`rk-...`) or the plain-hex `RAVEN_API_KEY` env var (never `rk-`
   prefixed when passed via env).
3. In the local gateway, replace individual remote Raven providers with a
   **single** custom provider pointing at `http://127.0.0.1:7024/v1` for both
   `chat` and `responses`, setting `"baseAPI": "responses"` and
   `"proxy": "direct"` (prevents local loopback requests from traversing a
   system HTTP proxy).
4. Migrate all existing routing groups (especially auto-discovered per-model
   groups) to the single local Edge provider **before** deleting legacy remote
   providers so auto groups are preserved cleanly.

## 10. Phased Delivery & Verification

All tests use synthetic credentials and mocked local HTTP upstreams (plus an
injected transport fixture for remote non-loopback compression tests).

1. **Phase 1 — Server Decompression, `cas-v1` Codec & Arch Gate**:
   `protocols/cas/codec.ts`, `middleware/{decompress,cas-decode,hop-guard}.ts`,
   `X-Raven-{Capabilities,Pre-Dispatch}`, `dependency-cruiser.config.cjs`.
   Verify gzip/deflate/zstd streaming, zip-bomb 413, bit-exact `cas-v1`
   (including base64 images & absent/parameterized `Content-Type`), cross-key
   isolation, and Gemini cold `cas_miss` 409 preserving `missing[]`.
2. **Phase 2 — Schema v3, Secrets, Edge Engine & Runtime Modes**:
   `config.ts` modes & `--web`/`RAVEN_WEB` launch control (including
   `scripts/container-entrypoint.ts`), `paths.ts` split, v1→v2→v3 migration,
   `edge-secrets.ts`, `edge-client.ts`, `edge/*`, `composition/edge.ts`,
   non-blocking `hybrid` bootstrap, `edge`-only startup. Verify `auto`
   `local > remote` (including recovery & group `[A, B]`), exact membership +
   capability-type + adapter conversion preflight (`stop_sequences` vs
   `response_format`), version/capability negotiation (legacy origin auto-plain,
   upgrade auto-activation, rollback `415` single plaintext retry),
   URL-rotation key requirement, pre-dispatch failover vs unmarked 504 no-replay,
   single-shot native endpoints, wire redaction, and single `request_end` logging.
3. **Phase 3 — Unified Management API & CLI**:
   `routes/edge-management.ts`, dual mount (`createApp` + `createInternalApiApp`),
   `GET /api/live` mode propagation, `edge`-mode route/settings gates, `cli/edge.ts`.
4. **Phase 4 — TUI & Web Dashboard Parity**:
   TUI `Edge` tab (`in-process` + `attach`) and Dashboard `/edge` page,
   `edge`-mode Copilot gating, single-provider consumer fixture, isolated
   `edge` UI check in `scripts/verify-ui.ts`, and full CI gates
   (`bun run check`, `bun run test:root`, `bun run gate:coverage`,
   `bun run gate:arch`, `bun run gate:security`, `bun run build && bun run scripts/verify-ui.ts`).
