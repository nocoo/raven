<p align="center">
  <img src="../assets/brand/icon-rounded.png" width="128" alt="Raven logo" />
</p>
<h1 align="center">Raven</h1>
<p align="center">Adapt GitHub Copilot locally across Anthropic, OpenAI, and Gemini APIs, with a dashboard for API activity.</p>
<p align="center">
  <a href="../README.md">简体中文</a>
</p>

## What it does

Raven is a GitHub Copilot API proxy and local Edge scheduler for personal research and development. A Bun / Hono service supports three runtime modes—**`proxy`** (direct local Copilot), **`hybrid`** (local Copilot first plus remote Raven nodes), and **`edge`** (pure local scheduler with no local Copilot sign-in)—handling Anthropic Messages, OpenAI Chat Completions, Responses, Gemini, and Copilot native requests alongside a terminal TUI (`@raven/tui`) and a Next.js Dashboard.

In `proxy` and `hybrid` modes, startup performs or restores local GitHub Device Flow authentication. SQLite (`user_version = 4`) persists API keys, IP policies, request and compression audit records, the Copilot model catalog, and Edge remote origins (including multi-route `alt_urls`) and model groups. Remote origin API keys are stored separately in a `0600` destination-bound `edge_secrets.json` file.

## Features

| Task | Current behavior |
| --- | --- |
| Adapt client protocols | Provide Messages, Chat Completions, Responses, Gemini, and Embeddings endpoints, automatically passing through or translating based on Copilot model capabilities. |
| Manage Copilot catalog | Restore the cached catalog at startup, refresh hourly in the background, and refresh explicitly from the Dashboard. |
| Review API activity | Track requests, tokens, latency, time to first token, and errors, grouped by model, client, API key, or session. |
| Inspect live status | Read live logs, Copilot token-refresh status, the Copilot model catalog, and account quota information. |
| Manage connections | Create, revoke and delete keys in Connect; manage IP allowlists and the SOCKS5 outbound relay. |
| Edge multi-origin scheduling & compression | Manage multiple remote Raven origins in `hybrid`/`edge` modes with per-origin multi-route `--alt-url` smart selection (25s HTTP/2 PING RTT hysteresis, zero-CAS-cold-start failover), 6h sticky + Rendezvous Hashing, and `cas-v1` Prefix-Chunking + `zstd` upload compression. See [Raven Edge](33-raven-edge.md). |
| Run web searches | Use Tavily for `web_search` in supported Messages paths; a Tavily key is required. |

| Client endpoint | Copilot support |
| --- | --- |
| `POST /v1/messages` | Native passthrough to Copilot `/v1/messages`, or automatic translation to Chat / Responses. |
| `POST /v1/chat/completions` | Native Chat plus automatic translation to Responses or Messages. |
| `POST /v1/responses` | Native Responses or automatic translation to Chat / Messages. |
| `POST /v1/embeddings` | Direct Copilot embeddings passthrough. |
| `GET /v1/models` | Cache-only projection of Copilot model IDs, deduplicated by exact ID. |

Pass an explicit Copilot model ID (`auto` is no longer used). Cross-protocol translation supports text, ordinary tools and corresponding JSON/SSE; unsupported cross-protocol features are rejected explicitly. `/v1/messages/count_tokens` computes a local estimate without calling Copilot, and returns the sentinel value 1 when an estimate is unavailable.

## Usage

### Install and configure

Use Bun 1.5 or later (see `packageManager`), the Node.js 26 release pinned in [.node-version](../.node-version), and a GitHub account with Copilot access (no local GitHub account is required in pure `edge` mode). This repository uses Bun workspaces.

```bash
git clone https://github.com/nocoo/raven.git
cd raven
bun install --frozen-lockfile
```

Generate separate random keys for client requests and Dashboard / Edge management, for example by running this twice:

```bash
openssl rand -hex 32
```

Create `packages/proxy/.env.local` (recommended `chmod 600`), replacing the examples with your generated values:

```dotenv
RAVEN_HOST=127.0.0.1
RAVEN_PORT=7024
RAVEN_API_KEY=replace-with-client-key
RAVEN_INTERNAL_KEY=replace-with-management-key
```

> **Key prefix pitfall**: Database-generated client keys start with `rk-`. Do **not** prefix the environment variable `RAVEN_API_KEY` with `rk-` (use the raw hex output from `openssl rand -hex 32`); otherwise authentication looks it up in the SQLite `api_keys` table and returns `401`. Set `RAVEN_HOST=127.0.0.1` to restrict the Proxy listener to loopback.

Public `github.com` is used by default. For a GitHub Enterprise Cloud account with data residency, add the enterprise tenant host and a separate token file to `packages/proxy/.env.local`:

```dotenv
RAVEN_GITHUB_HOST=octocorp.ghe.com
RAVEN_TOKEN_PATH=/absolute/path/to/private-directory/github_token_ghe
```

Replace the hostname with your `SUBDOMAIN.ghe.com` tenant, not an API hostname, path or port. Set the token path to a file in an existing private directory, and use a separate file for each GitHub host to avoid reusing another account's token. Start the Proxy, open the device login URL printed in the terminal, enter its code, and authorize with the enterprise account. Raven derives the Device Flow and REST API addresses from the tenant and prefers the validated Copilot token endpoint for models and inference. See GitHub's [Copilot data residency documentation](https://docs.github.com/en/enterprise-cloud@latest/admin/data-residency/github-copilot-with-data-residency).

Create `packages/dashboard/.env.local` with the same management key as the Proxy:

```dotenv
RAVEN_PROXY_URL=http://127.0.0.1:7024
RAVEN_INTERNAL_KEY=replace-with-management-key
```

Full examples are in the [Proxy template](../packages/proxy/.env.example) and [Dashboard template](../packages/dashboard/.env.example). The Proxy template's `RAVEN_TOKEN_PATH=data/github_token` overrides the default data location; omit it to use platform defaults.

### Docker

See the [Docker deployment guide](31-docker-deployment.md) for the production image, first GitHub Device Flow authorization, Caddy, OAuth and persistent-volume operation. Compose binds ports only to host `127.0.0.1` and uses a new named volume without mounting or reading existing native Raven data.

### Start and runtime modes

Raven supports three runtime modes (`--mode <proxy|hybrid|edge>` overrides `RAVEN_MODE`; default `proxy`), with orthogonal Web Dashboard and TUI controls:

| Command | Behavior |
| --- | --- |
| `bun run dev` | Runs Proxy (`:7024`) and Dashboard (`:7023`) together using `.env.local`. |
| `bun run start:proxy` | Runs Proxy only (default `proxy` mode); interactive TTY launches the embedded TUI after auth (disable with `--no-tui` / `RAVEN_NO_TUI=1`; pass `--web` or `RAVEN_WEB=1` to also spawn Dashboard). |
| `bun run start:edge -- --no-tui` | Runs pure `edge` mode headless (no local Copilot login, no `github_token`, no Web Dashboard); pair with `RAVEN_HOST=127.0.0.1` for local workstation use behind Magpie or direct clients. |
| `bun run tui` | Attaches standalone `@raven/tui` to a running instance via `RAVEN_PROXY_URL` and `RAVEN_INTERNAL_KEY`. |

On first startup in `proxy`/`hybrid` mode, the terminal displays a GitHub Device Flow URL and code. Complete authorization in the browser; the Proxy initializes the Copilot token, restores its persisted catalog and starts background refresh. Open the Dashboard at `http://127.0.0.1:7023` (or your configured reverse-proxy HTTPS URL) and use Connect for connection details and API keys.

#### Raven Edge quick setup (multi-origin & multi-route)

In `edge` or `hybrid` mode, use the built-in CLI (`RAVEN_PROXY_URL` + `RAVEN_INTERNAL_KEY`) to configure remote origins, alternate direct/Tailscale routes, and scheduling:

```bash
# Add a remote Raven origin with primary + alternate route (pipe key via stdin)
printf '%s' "$ORIGIN_A_KEY" | bun run edge -- origin add origin-a \
  --name "Origin A" \
  --url https://origin-a.example.com \
  --alt-url https://origin-a-direct.example.net \
  --key-stdin

# Align global order and recommended settings (6h sticky TTL + auto CAS-v1/Zstd)
bun run edge -- order origin-a origin-b
bun run edge -- config set --strategy auto --compression auto --session-ttl 21600 --request-deadline 120000
bun run edge -- origin probe origin-a
bun run edge -- status
```

Edge probes all routes per origin in parallel, selects the active route via 25s HTTP/2 `PING` RTT EWMA with hysteresis (`>=30ms` and `>=20%` faster), and fails over to same-origin alternates on transport errors (pre-send connect failures, proxy `413`, Cloudflare `521`/`522`/`523`) with zero CAS cold start. Runtime logs emit route switch/failover events and tag each Edge request with `<origin>@<routeHost>`. See [Raven Edge](33-raven-edge.md) for full details and Magpie setup.

AI endpoints accept `Authorization: Bearer ...` or `x-api-key` (plus `x-goog-api-key` for Gemini) and always require a valid client key. `RAVEN_INTERNAL_KEY` is for loopback management endpoints (`/api/*` and `/ws/logs`) only.

After setting `RAVEN_API_KEY` in your current terminal, check the service and model catalog:

```bash
curl http://127.0.0.1:7024/health
curl -H "Authorization: Bearer $RAVEN_API_KEY" \
  http://127.0.0.1:7024/v1/models
```

Anthropic-compatible clients use Base URL `http://127.0.0.1:7024`; OpenAI-compatible clients typically use `http://127.0.0.1:7024/v1`. Create a key in Connect and pick an explicit Copilot model ID. Follow your client's documentation for its configuration format.

### Access and data

The Dashboard runs in Local mode without sign-in if any of `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, or `NEXTAUTH_SECRET` is missing. Proxy management endpoints (`/api/*` and `/ws/logs`) always require a **loopback socket peer plus `RAVEN_INTERNAL_KEY`**—they never accept client API keys and never weaken auth when the database is empty.

For local-only operation, set `RAVEN_HOST=127.0.0.1` (or pass `--host 127.0.0.1`) so the Proxy binds only to loopback; Dashboard already defaults to `127.0.0.1:7023` (overridable via `RAVEN_DASHBOARD_HOST`). Network access requires configuring Dashboard Google OAuth, `ALLOWED_EMAILS`, and Proxy access controls together. An empty email allowlist accepts all signed-in Google accounts. See the [deployment document](14-vps-deployment.md) for further configuration.

Default credential, Edge secret, and database locations:

| Platform | Configuration and data directories |
| --- | --- |
| macOS | `~/Library/Application Support/raven/` (`github_token`, `edge_secrets.json`, `raven.db`) |
| Linux | Configuration in `~/.config/raven/` (`github_token`, `edge_secrets.json`), data in `~/.local/share/raven/` (`raven.db`), respecting XDG overrides |

`RAVEN_CONFIG_DIR` / `RAVEN_DATA_DIR` override directories; `RAVEN_TOKEN_PATH` / `RAVEN_DB_PATH` / `RAVEN_EDGE_SECRETS_PATH` override complete paths. Database API keys are stored as digests. `github_token` and `edge_secrets.json` are local `0600` credential files kept out of Git; SQLite stores request and compression records, settings, Edge origin metadata, and cached Copilot models.

## Development

`packages/proxy/` contains routes, protocol adapters, Edge scheduling and compressed transport, upstream clients, and SQLite access; `packages/tui/` contains the `@opentui/react` terminal UI; `packages/dashboard/` contains Next.js pages and BFF server routes that forward to the Proxy.

```bash
bun run dev:proxy
bun run dev:dashboard
```

These start each service separately; run them in different terminals as needed. To build the Dashboard and start the Proxy:

```bash
bun run build
bun run start:proxy
```

In another terminal:

```bash
bun run start:dashboard
```

Both development and built startup paths use real configuration; starting the Proxy connects to GitHub. `bun run start` builds the Dashboard first, then starts both services together.

## Tests

After installing dependencies, run from the repository root:

| Scope | Command |
| --- | --- |
| Proxy and Dashboard unit tests | `bun run test:all` |
| Root scripts and workspace unit tests | `bun run test:root` |
| Route and handler integration with mocked upstreams | `bun run test:l2` |
| Isolated 58-case protocol evaluation | `bun run test:eval` |
| Coverage, security, and architecture gates | `bun run gate:coverage` / `bun run gate:security` / `bun run gate:arch` |
| Isolated Dashboard production-browser acceptance, after building | `bun scripts/verify-ui.ts` |
| Authorized live upstream diagnostics | `bun run test:live` / `bun run test:typed-models` |

Isolated Dashboard acceptance uses temporary SQLite, synthetic credentials, a local fixture Copilot upstream and random ports. It removes runtime state and retains screenshots and a report. See the [build/run instructions](26-agent-operations.md#isolated-dashboard-browser-acceptance). This covers core management and proxy workflows, not the full application-wide L2/L3/D1 isolation target.

For browser acceptance, first run `bunx playwright install chromium` in `packages/dashboard/`. `test:live` and `test:typed-models` are for authorized live diagnostics only, using real configuration to send single requests upstream, and are not routine isolated verification.

## Stack

| Technology | Role |
| --- | --- |
| Bun / TypeScript / Hono | Proxy / Edge runtime, HTTP/2 persistent pool, `cas-v1+zstd` compression, and SSE |
| SQLite (`user_version = 4`) | API key digests, request & compression audit, settings, Edge origins/groups, and Copilot catalog cache |
| OpenTUI / React | `@raven/tui` live terminal monitor and Edge management UI |
| Next.js / React | Dashboard pages and BFF server routes |
| Basalt / Tailwind CSS | Components and styling |
| SWR / Recharts | Data updates and analytics charts |
| NextAuth / Google OAuth | Optional Dashboard sign-in |
| Zod / gpt-tokenizer | Request validation and local token estimates |
| socks / Tavily | Optional outbound proxy and server-side web search |
| Bun 1.5 (`bun test`/`lint`/`fmt`) / Playwright | Unit, protocol, architecture gate, and browser acceptance tests |

## Documentation

- [Documentation index](README.md)
- [Raven Edge multi-origin & multi-route scheduler](33-raven-edge.md)
- [Docker deployment](31-docker-deployment.md)
- [Authentication design background](09-unified-auth.md)
- [Server-side search tools](13-server-tools.md)
- [Protocol-processing architecture](20-architecture-refactor.md)
- [Token Sentinel](23-token-sentinel.md)
- [Chat Completions to Responses adaptation](24-chat-responses-shim.md)
- [Changelog](../CHANGELOG.md)

## License

[MIT](../LICENSE)
