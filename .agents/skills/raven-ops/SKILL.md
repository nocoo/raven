---
name: raven-ops
description: >-
  Configure, run, upgrade, and verify local Raven installations across proxy,
  hybrid, and Edge modes, including multi-route origins (--alt-url), secret
  hygiene, persistent daemon setup, client/gateway integration, and isolated
  or single-shot live checks. Use when the user asks to set up, configure,
  upgrade, debug, or operate Raven or Raven Edge.
---

# Raven Operations & Edge Runbook

Work from the repository root. Read [AGENTS.md](../../../AGENTS.md) and
[docs/33-raven-edge.md](../../../docs/33-raven-edge.md) before modifying runtime
behavior, schema, or management contracts. Keep all examples and repository
changes free of personal domains, hostnames, tokens, or real account data.

## Safety & Secret Hygiene

- **Never print secrets**: Never echo, log, or pass full `RAVEN_API_KEY`,
  `RAVEN_INTERNAL_KEY`, or remote origin keys in command arguments, terminal
  output, or chat replies. Pipe origin keys via `--key-stdin` or source `0600`
  `.env.local` files inside a subshell.
- **Separate key domains**:
  - `RAVEN_API_KEY` authenticates AI API clients only. Generate with
    `openssl rand -hex 32` and **never prefix with `rk-`** (`rk-*` triggers
    SQLite `api_keys` digest lookup and rejects env keys with `401`).
  - `RAVEN_INTERNAL_KEY` must be a different random value and authenticates
    loopback management endpoints (`/api/*`, `/ws/logs`) only.
  - Remote origin keys live exclusively in `0600` `edge_secrets.json`
    (destination-bound to `url + alt_urls`), never in SQLite, logs, or client
    gateways.
- **Backup before state mutations**: Before upgrading SQLite schema or mutating
  origin/gateway configs, create a `0700` backup directory and `0600` backups
  (use `sqlite3 "$DB" ".backup '<dest>'"` for WAL-consistent SQLite snapshots
  plus a copy of `edge_secrets.json`).
- **Mock in tests; single-shot in live checks**: Unit and `test:l2` runs must
  mock upstream HTTP. Explicitly authorized live diagnostics send one request
  per case (`max_tokens: 16` minimum for Copilot Chat), stop on first error,
  and never loop or load-test.

## Runtime Modes & Launch Control

Mode precedence: `--mode <proxy|hybrid|edge>` > `RAVEN_MODE` > `proxy`.

| Mode | Use Case | Local Copilot Auth | Web / TUI Defaults |
| --- | --- | --- | --- |
| `proxy` | Single-node Copilot API proxy (local or remote server) | Required (Device Flow) | `start:proxy` opens TUI on TTY; no Web unless `--web` / `RAVEN_WEB=1` |
| `hybrid` | Local Copilot first + remote Raven origins | Non-blocking background bootstrap | Same as `proxy`; Edge tab enabled in TUI & `/edge` in Dashboard |
| `edge` | Pure workstation scheduler forwarding to remote Raven nodes | Skipped completely (never touches `github_token`) | `bun run start:edge -- --no-tui` runs headless backend only |

### Recommended Local Edge `.env.local` (`chmod 600`)

```dotenv
RAVEN_HOST=127.0.0.1
RAVEN_PORT=7024
RAVEN_MODE=edge
RAVEN_LOG_LEVEL=info
RAVEN_NO_TUI=1
RAVEN_WEB=0
RAVEN_API_KEY=<openssl rand -hex 32, no rk- prefix>
RAVEN_INTERNAL_KEY=<different openssl rand -hex 32>
```

- Set `RAVEN_HOST=127.0.0.1` (`--host 127.0.0.1`) whenever the proxy only serves
  local clients so port `7024` is not exposed on all interfaces.
- When running as a persistent background daemon (for example via a macOS
  LaunchAgent or systemd service), use a `KeepAlive` / `Restart=always` service
  definition rather than an ephemeral shell background process, and check
  `inflight` via `bun run edge -- status` before restarting live traffic.
- For `packages/dashboard/.env.local` (when Web UI is used), match
  `RAVEN_INTERNAL_KEY` and set `RAVEN_PROXY_URL=http://127.0.0.1:7024`.

## Managing Edge Origins & Multi-Route (`--alt-url`)

Run CLI commands inside a subshell that loads `RAVEN_INTERNAL_KEY` from
`packages/proxy/.env.local`:

```bash
# Add an origin with primary URL + up to 4 alternate transport routes
printf '%s' "$ORIGIN_KEY" | bun run edge -- origin add <origin-id> \
  --name "<Display Name>" \
  --url https://<primary-host> \
  --alt-url https://<alt-host-1>,https://<alt-host-2> \
  --key-stdin

# Add or change destination URLs on an existing origin (requires --key-stdin)
# Removing or reordering existing alt URLs reuses the bound secret without re-entering the key
# Clear all alternates with --alt-url=""
bun run edge -- origin edit <origin-id> --alt-url https://<alt-host> --key-stdin

# Align global scheduling & compression defaults
bun run edge -- order <origin-a> <origin-b>
bun run edge -- config set \
  --strategy auto \
  --compression auto \
  --session-ttl 21600 \
  --connect-timeout 8000 \
  --request-deadline 120000 \
  --stream-idle-timeout 120000 \
  --cooldown 30 \
  --rate-limit-cooldown 60

# Probe all routes in parallel and inspect active route + RTTs
bun run edge -- origin probe <origin-id>
bun run edge -- status
```

Key runtime behaviors to verify:
- **Logical Origin vs Transport Routes**: All URLs on one origin share one
  `OriginKnownHashCache` (6h TTL, Prefix-Chunking CAS-v1), sticky session
  affinity (6h TTL + Rendezvous Hashing), and 429 quota state.
- **Route Selection**: Persistent HTTP/2 sessions emit 25s `PING` RTT samples
  into an EWMA selector (α = 0.3) with hysteresis (`>=30ms` and `>=20%` faster
  to switch).
- **Layered Failover**: Transport errors (`preSendConnectFailure`, non-Raven
  proxy `413`, Cloudflare `521`/`522`/`523`, pre-dispatch `502`/`503`) fail
  over to same-origin alternates with zero CAS cold start. Account/quota errors
  (`429`/`401`/`403`) and native raw endpoints (`/v1/{systemone,decisions,images/*}`)
  never retry same-origin alternates.
- **Upgrading existing Edge DBs**: Schema auto-migrates to `user_version = 4`
  on boot, but existing `edge_config` rows preserve their previous
  `session_ttl_sec`; run `--session-ttl 21600` explicitly when upgrading older
  Edge databases to the 6h window.

### Private-Mesh (`*.ts.net`) Alternate Routes Without Global MagicDNS

On corporate or managed workstations where Tailscale global DNS is disabled
(`CorpDNS: false`) to avoid conflicting with enterprise DNS / ZTNA clients,
`https://<origin>.<tailnet>.ts.net` will fail OS DNS lookup even when the
underlying Tailscale IP (`100.x.y.z`) and HTTPS endpoint are reachable.

1. **Diagnose reachability first (read-only)**:
   ```bash
   # Confirm Tailscale's local resolver knows the node and the HTTPS endpoint answers directly
   dig @100.100.100.100 +time=2 +tries=1 +short <origin>.<tailnet>.ts.net
   curl -fsSI --resolve <origin>.<tailnet>.ts.net:443:<tailnet-ip> \
     https://<origin>.<tailnet>.ts.net/health
   ```
2. **Option A — Static `/etc/hosts` mapping (recommended when enterprise ZTNA/VPN is active)**:
   `/etc/hosts` is evaluated before system DNS/ZTNA interceptors, keeping TLS
   SNI intact while sending packets straight into the Tailscale tunnel without
   synthetic fake-IP detours:
   ```bash
   # Add entries (idempotent), flush macOS DNS cache, and verify the real 100.x.y.z peer IP
   grep -q '<origin>\.<tailnet>\.ts\.net' /etc/hosts || \
     printf '\n<tailnet-ip> <origin>.<tailnet>.ts.net\n' | sudo tee -a /etc/hosts >/dev/null
   dscacheutil -flushcache && sudo killall -HUP mDNSResponder
   curl -fsS -o /dev/null -w "HTTP %{http_code} ip=%{remote_ip} total=%{time_total}s\n" \
     https://<origin>.<tailnet>.ts.net/health
   ```
3. **Option B — macOS per-domain split resolver (dynamic, unmanaged Macs)**:
   Forward only `<tailnet>.ts.net` to Tailscale's local DNS without enabling
   global `accept-dns`:
   ```bash
   printf 'nameserver 100.100.100.100\n' | sudo tee /etc/resolver/<tailnet>.ts.net >/dev/null
   dscacheutil -q host -a name <origin>.<tailnet>.ts.net
   curl -fsS -o /dev/null -w "HTTP %{http_code} ip=%{remote_ip} total=%{time_total}s\n" \
     https://<origin>.<tailnet>.ts.net/health
   ```
   - **Check `remote_ip`**: If an enterprise ZTNA agent intercepts
     `/etc/resolver` and returns a synthetic proxy IP instead of `100.x.y.z`,
     remove `/etc/resolver/<tailnet>.ts.net` and switch to **Option A**
     (`/etc/hosts`).
4. **Refresh Edge H2 pool after DNS changes**:
   If `--alt-url` was already registered before fixing DNS, restart the local
   Raven Edge process so the persistent HTTP/2 pool drops sockets bound to old
   or proxied IPs, then run `bun run edge -- origin probe <origin-id>` and
   confirm `bun run edge -- status` shows both routes `ready`.

## Local Gateway / Client Integration Checklist

When placing a local multi-provider gateway (such as Magpie) in front of local
Raven Edge:
- Point the single local custom provider at `http://127.0.0.1:7024/v1` for both
  `chat` and `responses` endpoints, set default `baseAPI` to `"responses"`, and
  set `proxy` to `"direct"` so loopback traffic never traverses a system HTTP
  proxy.
- Authenticate the gateway using only the local `RAVEN_API_KEY` (or a local
  loopback-restricted DB key); remove remote origin keys from the gateway once
  all routing groups are migrated.
- Migrate any auto-generated routing groups to the local Edge provider **before**
  removing legacy remote providers so groups are not deleted when only one
  upstream remains.

## Verification Checklist

1. **Repo quality gates** (after code/doc changes):
   ```bash
   bun run check && bun run gate:arch && bun run test:l2 && bun run gate:coverage
   ```
2. **Runtime health & schema**:
   - `curl -fsS http://127.0.0.1:7024/health` confirms expected `version` and
     `runtime_mode`.
   - `lsof -nP -iTCP:7024 -sTCP:LISTEN` confirms `127.0.0.1:7024` binding when
     `RAVEN_HOST=127.0.0.1` is set.
   - `sqlite3 "$DB" "PRAGMA user_version;"` returns `4`; `edge_secrets.json` is
     mode `0600`.
3. **Observability**:
   - `bun run edge -- status` shows `ready`, `codec=cas-v1+zstd`, and multi-route
     lines (`routes: *<active> (<rtt>ms) | <backup> (<rtt>ms)`).
   - Runtime logs show `<origin>@<routeHost>` on Edge `request_end` lines and
     `INF`/`WRN` `Edge <id> route switched` / `route failover` system entries
     whenever active routes change.
   - Single-shot live check (`max_tokens: 16`) returns `200 OK` and records
     `origin_id`, `input_tokens`, `output_tokens`, and sticky `session_id` in
     SQLite `requests`.
