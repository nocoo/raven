# Raven

Personal local model-API proxy & Edge multi-origin scheduler (`packages/proxy`: Bun/Hono, SQLite `v4`; no Cloudflare runtime), terminal TUI (`packages/tui`: `@opentui/react`), and web dashboard (`packages/dashboard`: Next.js, `@nocoo/basalt`) for GitHub Copilot.
Docs: [README](README.md) · [Docs](docs/README.md) · [Edge](docs/33-raven-edge.md) · [Architecture](docs/20-architecture-refactor.md) · [Operations](docs/26-agent-operations.md) · [Systemone](docs/30-systemone.md) · [Docker](docs/31-docker-deployment.md) · [VPS](docs/14-vps-deployment.md) · [Skill](.agents/skills/raven-ops/SKILL.md) · [Retrospective](Retrospective.md)

## Commands & Pitfalls

- Bun workspaces only (mixing package managers duplicates React); Node version is pinned in [.node-version](.node-version).
- Runtime modes (`--mode <proxy|hybrid|edge>` > `RAVEN_MODE` > `proxy`): `bun run dev` (`https://raven.dev.hexly.ai` -> `:7023`/`:7024`) and `start:proxy` perform real GitHub/Copilot auth (never use as test setup). `bun run start:edge -- --no-tui` runs headless pure Edge mode (no GitHub login/`github_token`, no Web Dashboard unless `--web`/`RAVEN_WEB=1`); set `RAVEN_HOST=127.0.0.1` (`--host`) for loopback-only binding.
- Interactive proxy TTY launches `@raven/tui` automatically after auth (disable with `--no-tui` / `RAVEN_NO_TUI=1`); `bun run tui` attaches standalone and `bun run edge -- <cmd>` drives Edge CLI management (both require loopback `RAVEN_PROXY_URL` + `RAVEN_INTERNAL_KEY`).
- Proxy requires separate `RAVEN_API_KEY` (plain hex, **never** `rk-` prefixed—`rk-*` triggers SQLite `api_keys` lookup) and `RAVEN_INTERNAL_KEY`; Dashboard requires matching `RAVEN_INTERNAL_KEY` and `RAVEN_PROXY_URL`.
- After `bun run build`, use `bun run scripts/verify-ui.ts` for isolated Dashboard UI checks; use `bun run test:eval` for isolated 58-case evals, and `bun run test:live` / `test:typed-models` (with `scripts/live-proxy-sidecar.ts`) only for authorized live diagnostics.
- `bun run check` runs `bun fmt --check --no-script && bun lint --no-script --max-warnings=0 && bun run typecheck` (Bun 1.5 native; `bunfig.toml` configures rules/formatting); `bun run gate:coverage` runs `@raven/proxy` `bun test --parallel --coverage` (CI enforces aggregate >=90% lines/functions and 0 unimported files via `base-ci` `lcov_gate.ts`); `bun run gate:arch` checks dependency-cruiser layers; `gate:security` fails closed.
- Local hooks live in `.githooks/{pre-commit,pre-push}` (`git config core.hooksPath .githooks`, no Husky).
- `bun lint` lacks Biome's `css/*` (e.g. `noImportantStyles` in `globals.css`), `html/*`, and `performance/noDelete` rules; `security/noSecrets` is covered by G1 `gitleaks`. Bun `lcov.info` omits `BRF/BRH` branch records.

## Invariants

- Keep client API vs internal management keys and GitHub OAuth vs Copilot JWT distinct; never weaken auth when the DB is empty.
- Management `/api/*` & `/ws/logs` require loopback peer + `RAVEN_INTERNAL_KEY` (never client keys); IP whitelists share IPv4/IPv6 core; geo is Dashboard-only.
- Proxy 7 layers ([ops](docs/26-agent-operations.md)): `composition/` is sole `routes/`↔`strategies/`/`upstream/`/`edge/` bridge, injected deps, pure `protocols/` (including `protocols/cas/codec.ts`); `edge/` never imports `composition/` or `routes/`.
- Edge multi-origin & multi-route ([Edge](docs/33-raven-edge.md)): logical origins share `OriginKnownHashCache` (6h TTL, Prefix-Chunking CAS-v1), sticky sessions (6h TTL + Rendezvous Hashing), and 429 quota across `url + alt_urls` (Schema `v4`, max 4 alternates); H2 persistent pool (`25s` PING RTT) drives hysteresis route selection (`>=30ms` & `>=20%`) and zero-CAS-cold-start same-origin transport failover (`preSendConnectFailure`, proxy `413`, CF `521`–`523`, pre-dispatch `502`/`503`)—never retry same-origin alternates on `429`/`401`/`403` or native raw endpoints.
- Share server-tool interception via the existing decorator; preserve JSON/SSE shapes and raw model IDs (never rewrite model names for client bugs).
- Native `/v1/{systemone,decisions,images/{generations,edits}}` use exact catalog entries, validated hosts, key-bound admission ([docs](docs/30-systemone.md)).
- Those native endpoints return raw JSON with no conversion, retries, redirects, or fabricated fields; image edits transport is verified by isolated tests only.
- Store tokens, DB, and `edge_secrets.json` (`0600`, destination-bound `url + alt_urls`; adding/changing URLs requires replacement `api_key`) in user dirs with private perms (never Git); keep `RAVEN_{CONFIG,DATA}_DIR` and `RAVEN_{TOKEN,DB,EDGE_SECRETS}_PATH`.
- Always mock upstream HTTP in unit and `test:l2` tests; never place real tokens in fixtures or auto-exercise real accounts.
- Authorized live diagnostics stop at the first upstream error (one request/case, no retries/loops/load) and never qualify as isolated `L3`/`L4` proof.
- Dashboard sets `agentRules: false`; read `packages/dashboard/node_modules/next/dist/docs/` before Next.js edits; sync root/dashboard/release versions.
- `pipeline.yml` publishes `ghcr.io/nocoo/raven` (`linux/amd64`) on `main` push (`workflow_dispatch` needs `deploy=true`).
- Network deployment requires Google OAuth for Dashboard, explicit API/management access controls, and IP whitelists ([VPS](docs/14-vps-deployment.md)).

## Quality Exceptions

Follows `system1-quality` ([quality-slots.yml](.github/workflows/quality-slots.yml)); `pipeline.yml` runs `quality` then GHCR `deploy`.

- `L1` runs `bun test --parallel --coverage` per package (`proxy`, `dashboard`, `tui`) plus `scripts`, enforcing aggregate >=90% lines/functions and 0 unimported files via `base-ci` `lcov_gate.ts` (no `BRF/BRH` branch data; excludes pure View `src/components/**`, `src/app/**/*.tsx`, TUI `src/view/**`, and pure-type `proxy/src/core/{api-types,strategy}.ts`).
- `L2 Runtime`: `N/A` (covered by `L1`/`L3`); `L3` runs mocked-upstream `test:l2`; isolated real-HTTP `L3` and `L4 E2E` are `planned`; doc sync is `manual`.

## Resources & Isolation

| Lane | Endpoint / State | Boundary |
| --- | --- | --- |
| Daily dev | `https://raven.dev.hexly.ai` -> `:7023` / `:7024`, user data dir | Real account/config/DB; verify Caddyfile before preview |
| Unit / L3 | In-process handlers, mocked upstream, synthetic state | No real tokens or external provider calls |
| Isolated UI | Random loopback ports, per-run SQLite, fixture upstream | `scripts/verify-ui.ts`; synthetic creds, self-cleaning |
