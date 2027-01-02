# 26 · 代理分层、日志与运维约定

Daily commands, test targets and 6DQ status live in the root [AGENTS.md](../AGENTS.md). Legacy E2E tests against the daily database do not qualify as isolated 6DQ evidence; live upstream diagnostics require explicit task authorization.

The reusable [live Proxy acceptance matrix](29-live-proxy-acceptance.md) covers
default-rule Chat/Messages/Responses calls for Gemini, Grok, GPT and `auto`.
`bun run test:live` only lists cases; `--preflight` checks the existing key, rule
and model cache; `--execute` requires live-test authorization and sends each case
once with private persisted evidence. The runner stops on failure and supports
explicit case selection for separately authorized reruns.

## 分层与本机数据


Bun workspace monorepo: `packages/proxy` (Hono, port 7024, `proxy`/`hybrid`/`edge` modes) + `packages/tui` (`@opentui/react`) + `packages/dashboard` (Next.js 16, port 7023).

### Proxy layering (see `docs/20-architecture-refactor.md` & `docs/33-raven-edge.md` for full contracts)

Seven layers, top → bottom. Each layer imports only from the layers below (enforced by `dependency-cruiser.config.cjs`):

1. **`routes/`** — HTTP entry points (Hono handlers). Owns request parsing, logging start, and composition dispatch. Must not import `strategies/`, `upstream/`, or `edge/` concretely.
2. **`composition/`** — the **sole bridge** between `routes/`, `strategies/`, `upstream/`, and `edge/`. `dispatch()` handles direct Copilot requests while `composition/edge.ts` bridges `hybrid`/`edge` scheduling, local Copilot continuation, and remote Raven HTTP dispatch.
3. **`core/`** — abstract `Strategy`/`Runner`/router contracts + `RequestContext`. Concretion-free: never imports `strategies/`, `upstream/`, `edge/`, or `middleware/`.
4. **`strategies/` & `edge/`** — strategy factories plus `makeProtocolConverted(deps)` implementing `Strategy`, alongside `edge/{types,route-selector,scheduler,catalog,service}.ts` for multi-origin & multi-route scheduling (`edge/` never imports `composition/` or `routes/`). `strategies/support/` holds cross-strategy helpers (server-tool `decorate()`, effort-fallback, capability gates).
5. **`protocols/`** — pure translation zone (Anthropic ↔ OpenAI, SSE adapters, preprocess, `protocols/cas/codec.ts` for `cas-v1` prefix-chunking). No state, no logging, no DB, no Hono streaming.
6. **`upstream/`** — upstream HTTP clients (Copilot native, Copilot OpenAI, custom providers, plus `edge-h2-pool.ts` & `edge-client.ts` for remote Raven H2/CAS transport) registered via `composition/upstream-registry.ts`.
7. **`infra/` + `lib/` + `util/`** — state, auth, rate-limit, destination-bound `edge-secrets.ts`, logging primitives, IDs.

**Registered strategies** (all registered in `composition/strategy-registry.ts`):
- `gemini-chat` — Gemini `/v1beta/models/*` generation → Chat Completions; same key-bound admission and accounting. [CLI configuration and limits](32-gemini-cli.md).
- `copilot-openai-direct` — `/v1/chat/completions` to Copilot
- `copilot-chat-via-responses` — `/v1/chat/completions` → Copilot `/responses` (responses-only models)
- `copilot-translated` — `/v1/messages` Anthropic → Copilot OpenAI
- `copilot-native` — `/v1/messages` to Copilot native endpoint (claude-* models)
- `copilot-responses` — `/v1/responses` to Copilot
- `copilot-systemone` — native non-streaming `/v1/systemone` to the Copilot token's API destination; [evidence and limits](30-systemone.md). No protocol conversion or inference retries; raw JSON response bodies preserve missing fields and number text.
- `copilot-decisions` — native non-streaming `/v1/decisions` for exact Copilot catalog declarations of `gpt-6-luna-decisions`.
- `copilot-images` — native non-streaming JSON `/v1/images/generations` and multipart `/v1/images/edits`, each requiring its exact Copilot catalog declaration. Edits preserve file/form semantics and share admission, response transport and image usage accounting; live Copilot edits remain unverified.
- `custom-openai` — user-configured OpenAI-compatible providers
- `custom-anthropic` — user-configured Anthropic providers
- `protocol-converted` — Messages → Responses, Chat → Messages, custom Chat → Responses, Responses → Chat/Messages and custom native Responses. Pure adapters own conversion; the injected client owns HTTP.

**Server-tool interception** (Tavily `web_search`) runs via `strategies/support/server-tools.ts::decorate()`, which wraps `withServerToolInterception` + `request_end` log + JSON/SSE replay. Both translated and native paths share it.

Copilot native Messages normalizes enabled thinking to adaptive thinking when
the cached model supports it. For the exact model `claude-opus-5.5`, a request
with `thinking.type: disabled` also becomes adaptive thinking: Copilot rejects
disabled thinking for this model. The default effort is `low`; an explicit
`output_config.effort` is retained when supported. This enables low-effort
thinking rather than disabling it. Other models keep disabled thinking unchanged,
and omitted or already-adaptive thinking is not rewritten. This normalization
does not retry requests or rename models.

Copilot native Responses streaming anchors each output item's ID to the first
`response.output_item.added` ID for its `output_index`. Copilot may otherwise
change that ID on every delta and completion, causing clients such as Codex to
display the streamed and completed text as separate messages. Subsequent item
events and terminal `response.output` snapshots use the same upstream-issued ID.
The map is per stream; message text, reasoning/encrypted content, function
`call_id`, namespaces, usage and SSE framing metadata are preserved. Non-streaming
responses and custom providers are unchanged.

### Codex collaboration argument compatibility (opt-in)

`RAVEN_COPILOT_PLAINTEXT_AGENT_TASKS=true` opts Copilot Responses into ordinary
text parameters for `collaboration.spawn_agent`, `send_message`, and
`followup_task`. It defaults off. Codex's encrypted task arguments can be rejected
by Copilot with `Encrypted function output content could not be decrypted or
decoded`; regular task text with explicit argument-encoding metadata is supported
by the native client (`encrypted_function_args: []` when no other parameters are
encrypted). The adapter changes only the selected tool schemas (both
top-level tools and Responses Lite `additional_tools`) and the corresponding
function-call metadata, including streaming item/terminal snapshots. Copilot
reserves the native `collaboration` schema, so declarations and historical call
names use the adapter-owned `raven_agent_compat` wire namespace; forced/allowed
tool references follow the same mapping. Only exactly declared aliases are
restored before Codex sees them. Namespace or flattened wire-name collisions
leave the compatibility transformation disabled for that request. Existing
encrypted input, reasoning, task text, call IDs, other tools, and other providers
are not rewritten. Explicit upstream encryption declarations remain authoritative
through subsequent stream snapshots. Encoding is not inferred from incomplete
argument fragments; complete task arguments retain recognized opaque task
encryption and any other schema-declared encrypted parameters. TLS, API
authentication, and management isolation are unchanged.

This mode makes new agent task arguments ordinary API text, including in raw log
streams, so enable it intentionally for a trusted local installation. It cannot
repair a failed child's already-encrypted history; create a new child after
enabling it. A local source change requires the running proxy to reload before
native App calls use the adapter. Mock protocol checks are not live acceptance.

## Copilot strategy dispatch and catalog

Every direct `proxy`-mode request targets GitHub Copilot using explicit client model IDs (`auto` has been removed). On startup, `initSchema(db)` migrates sequentially to `user_version = 4` (v2 pure-Copilot simplification, v3 `edge_origins` + `edge_groups`, v4 `edge_origins.alt_urls_json`).

`core/router.ts` (`pickStrategy`) selects passthrough or cross-protocol translation automatically from the cached Copilot `supported_endpoints` and `nativeProtocolEvidence`. Copilot restores its durable catalog at startup, refreshes hourly on a background timer, and refreshes on demand via `POST /api/copilot/models/refresh`. Known Copilot context, input and output limits are exposed as `context_length`/`context_window`, `max_input_tokens` and `max_output_tokens`; missing or invalid values are not invented.

Requests persist `resolved_model` and `upstream = "copilot"` alongside token counts, execution strategy (`strategy`, `upstream_format`, `routing_path`), and compression/Edge audit columns (`origin_id`, `codec`, `plain_bytes`, `wire_bytes`).

## Runtime baseline

Use the Node.js 26 release pinned in [.node-version](../.node-version) and Bun
1.5 or newer (`packageManager`). The pinned reusable CI action reads this file
for all jobs. Proxy, TUI, Dashboard unit tests (`bun test`), formatting
(`bun fmt`), linting (`bun lint`), and typechecking (`bun check`) run natively
on Bun 1.5+, while Next.js production builds and standalone Dashboard servers
run on the pinned Node.js 26 baseline.

## Isolated Dashboard browser acceptance

Use the runtime baseline above. Install Chromium using the repository's existing
Playwright dependency, then run from the root after building the production
Dashboard:

```sh
GOOGLE_CLIENT_ID='' GOOGLE_CLIENT_SECRET='' NEXTAUTH_SECRET='' NEXT_TELEMETRY_DISABLED=1 \
  RAVEN_PROXY_URL='http://127.0.0.1:1' RAVEN_INTERNAL_KEY='fixture-internal' \
  RAVEN_API_KEY='fixture-client' bun run build
bun run scripts/verify-ui.ts
```

The runner creates a private per-run directory, real SQLite, synthetic keys, a
local HTTP fixture Copilot upstream, an isolated Proxy and a production Next server on
random loopback ports. The isolated Proxy also serves the shared Logs WebSocket
handler with a synthetic internal key, exercising the real BFF SSE bridge.
It exercises real `/copilot/models` refresh + error handling, Connect key creation
without rule bindings, IP policy + lookup flows, `/requests` execution drawers,
SOCKS5 proxy settings, retention choices, and live logs. The Next
server runs in UTC while Chrome uses Asia/Shanghai to expose hydration mismatches.
External model/browser requests are blocked.
Runtime state and owned processes are removed; screenshots, logs and `report.json`
remain in the printed temporary artifact directory. This verifies core UI workflows,
not every application endpoint or the repository-wide L2/L3/D1 target.

## Request history retention

Settings → General offers 7, 14, 30, 60 or 90 days of request history (default 30).
The `history_retention_days` setting accepts only those values. Each Proxy process
checks hourly from startup, reading the current setting on each cycle; changing
the setting does not trigger immediate deletion. A day is exactly 24 hours, and
only rows strictly older than the cutoff are deleted. Monitor statistics therefore
cover retained history, not lifetime totals.

On the first startup with this feature, a transactional, one-time migration
removes request rows older than 90 days and records completion in settings. This
also applies to existing 3.0 installations. The selected/default policy first runs
one hour later. A failed cleanup is logged and retried next hour without disabling
the proxy; an invalid stored policy prevents scheduled deletion rather than
silently selecting a shorter retention period.

Deletion is permanent without a separate backup. Keys, IP policies, and
settings are not deleted. SQLite reuses freed pages; this
does not impose a byte-size cap or immediately shrink the database file, and no
blocking VACUUM is scheduled.

## Data Directory Structure

Runtime data is stored in platform-standard user directories, not in the source tree:

**macOS:**
- Config: `~/Library/Application Support/raven/`
  - `github_token` (`0600` permissions; unused in pure `edge` mode)
  - `edge_secrets.json` (`0600` permissions; destination-bound remote origin keys)
- Data: `~/Library/Application Support/raven/`
  - `raven.db` (SQLite database, `user_version = 4`)

**Linux:**
- Config: `~/.config/raven/`
  - `github_token` (`0600` permissions; unused in pure `edge` mode)
  - `edge_secrets.json` (`0600` permissions; destination-bound remote origin keys)
- Data: `~/.local/share/raven/`
  - `raven.db` (SQLite database, `user_version = 4`)

**Environment overrides:**
- `RAVEN_HOST` — bind address override (`--host` takes precedence; set `127.0.0.1` for loopback-only operation)
- `RAVEN_MODE` — runtime mode (`proxy` | `hybrid` | `edge`; `--mode` takes precedence)
- `RAVEN_WEB` — toggle Web Dashboard alongside backend (`0` | `1`; `--web`/`--no-web` takes precedence)
- `RAVEN_NO_TUI` — set `1` (or pass `--no-tui`) to disable embedded TUI on interactive TTY
- `RAVEN_CONFIG_DIR` — override config directory
- `RAVEN_DATA_DIR` — override data directory
- `RAVEN_TOKEN_PATH` — override token file path
- `RAVEN_DB_PATH` — override database path
- `RAVEN_EDGE_SECRETS_PATH` — override `edge_secrets.json` path
- `RAVEN_CAS_TTL_MS` / `RAVEN_CAS_MAX_BYTES` — server-side `cas-v1` blob LRU TTL (default 6h) and global memory cap (default 256 MiB)
- `RAVEN_SSE_KEEPALIVE_MS` — SSE comment keepalive interval in ms (default `15000`; `0` disables; positive values clamp to `>= 1000`; skipped on Gemini SSE for Go SDK compatibility)

**Migration:** Legacy `./data/` files are automatically migrated to new locations on first run.


## 实时日志


The proxy has a built-in structured logging system with real-time WebSocket streaming. No third-party logging library — fully custom, based on `EventEmitter` + ring buffer.

### Observing live logs

Connect to the WebSocket endpoint from a loopback peer with `RAVEN_INTERNAL_KEY`:

```bash
# listen to all levels (debug/info/warn/error)
bun -e '
const ws = new WebSocket(`ws://127.0.0.1:7024/ws/logs?level=debug&token=${process.env.RAVEN_INTERNAL_KEY}`);
ws.onmessage = (e) => {
  const ev = JSON.parse(e.data);
  const ts = new Date(ev.ts).toISOString().slice(11, 23);
  console.log(`[${ts}] ${ev.level.toUpperCase().padEnd(5)} ${ev.type.padEnd(15)} ${ev.msg}${ev.requestId ? ` (${ev.requestId.slice(0,8)})` : ""}`);
};'
```

`/ws/logs` enforces the same loopback-peer + `RAVEN_INTERNAL_KEY` check as `/api/*` (never accepts `RAVEN_API_KEY` or DB client keys).

### Key concepts

- **Log levels**: `debug | info | warn | error`. Default level is `info` (configurable via `RAVEN_LOG_LEVEL` env var). Level gating happens before serialization (zero cost for filtered-out events).
- **Event types**: `system`, `request_start`, `request_end`, `sse_chunk`, `upstream_raw_sse`, `upstream_error`. Each request carries a ULID `requestId` linking start → chunks → end.
- **Ring buffer**: Last 200 events cached in memory. New WebSocket connections receive backfill automatically.
- **Client commands**: Send JSON to the WebSocket to adjust filtering on the fly:
  - `{ "type": "set_level", "level": "debug" }` — change minimum level
  - `{ "type": "set_filter", "requestId": "..." }` — isolate a single request
  - `{ "type": "set_filter" }` — clear request filter
- **Three sinks**: terminal (human-readable formatted lines via `util/terminal-format.ts`, tagging Edge requests with `<originId>@<routeHost>` and logging `INF`/`WRN` route switch & failover `system` events), WebSocket (JSON real-time push), DB (`request_end` → SQLite).
- **Request outcomes**: `success`, `error` and `cancelled` are semantic outcomes.
  A delivered protocol terminator, including the full translated footer, ends the
  request without waiting for transport EOF. Chat usage trailers are consumed
  before `[DONE]`. Cancellation before complete delivery is neutral and still
  stops upstream work. Known upstream errors and independent timeouts remain errors.
- **HTTP status**: started SSE retains `statusCode: 200` and the established
  `upstreamStatus: 200`, including interrupted/error streams. Pre-header client
  cancellation uses 499; independent timeouts use 504. Generic internal failures
  use 500 in both response and log. Filter semantic failures by `status: error`,
  rather than assuming all failures have an HTTP 5xx code. Total request counts
  include cancelled requests; success/error counts include only their own status.
  Historical records are not reclassified.
- **Dashboard path**: proxy WebSocket → dashboard SSE bridge (`/api/logs/stream`) → `useLogStream` hook → `/logs` page UI.


## 有意执行的真实上游诊断

`bun run test:e2e` 会复用或启动真实 Proxy，使用其配置/数据库并访问 Copilot；它不是本地隔离测试。不得在 CI/hooks 自动执行。单独授权的诊断也必须首次上游失败就终止，不重试、不做循环或负载测试，每个用例只发一次请求；真实 token 不进入 fixtures。`RAVEN_API_KEY` 是调用端身份，`RAVEN_INTERNAL_KEY` 是管理身份，不可混淆。不要用自动化测试创建真实数据库临时 key。

网络部署沿用 docs/14-vps-deployment.md：Dashboard 必须配置 Google OAuth，不可公开 Local 模式；启用 IP 白名单并保持 API/管理接口访问控制。本产品仍定位个人本机研究，不是多用户托管服务。

## IP admission and local management

All existing database keys start unrestricted. A key's optional whitelist and
an enabled global whitelist must both match; empty or unknown addresses fail
closed when a whitelist is enabled. IPv4, IPv6, mapped IPv4, CIDR and inclusive
ranges share the `node:net` policy core. No country, ASN or lookup service is
consulted during admission. Policy edits affect subsequent requests only.

Bun captures the socket peer for HTTP and WebSocket entry points. Forwarded
addresses are accepted only from explicitly configured trusted proxy networks,
walking X-Forwarded-For from right to left. Proxies must append the actual peer
or overwrite untrusted headers. The former blanket trust-proxy toggle is retired;
configure specific peers in Settings → IP access. Loopback management uses the
socket peer exclusively and always requires RAVEN_INTERNAL_KEY. Client keys
cannot access `/api/*` or `/ws/logs`; absent secrets never enable management.
Do not expose these paths through a local reverse proxy. Dashboard uses a
loopback RAVEN_PROXY_URL and does not follow HTTP redirects with its credential.

Request events and SQLite records capture client IP, peer IP and source. A denied
attempt is recorded as `status: denied`, HTTP 403, without invoking an upstream
or settling quota. Historical IPs remain unknown. API Keys adds IP distribution
and activity under the same key/time filters; Connect links to that view and the
shared whitelist editor. Statistics include denied attempts in request totals,
but not in upstream error counts. Key policy rows are removed with their key;
existing request history retains its stable key identity.

Echo lookup is an explicit Dashboard action through `/api/ip-lookup`. Configure
RAVEN_IP_LOOKUP_API_KEY only on Proxy. Successful public-IP results are cached
for 24 hours in SQLite. Returned IPs must match the requested normalized address:
Echo can return its caller's IP when a credential is invalid. Lookup failure
never affects model access. Private/reserved addresses are not sent to Echo.

Live Logs keeps each request in a compact, keyboard-accessible row. Its dialog
contains the full merged identity/result, peer IP, on-demand location lookup,
raw events and copy action. Searching a model, key or IP retains the complete
request group. Stream subscription, ring-buffer and scroll-anchor behavior are
unchanged; historical Request details exposes the same IP lookup component.
