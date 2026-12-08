# Raven

Personal local model-API proxy (`packages/proxy`: Bun/Hono, SQLite; no Cloudflare runtime) and dashboard (`packages/dashboard`: Next.js, `@nocoo/basalt`) for GitHub Copilot and upstream providers.
Docs: [README](README.md) · [Docs](docs/README.md) · [Architecture](docs/20-architecture-refactor.md) · [Operations](docs/26-agent-operations.md) · [Systemone](docs/30-systemone.md) · [Docker](docs/31-docker-deployment.md) · [VPS](docs/14-vps-deployment.md) · [Retrospective](Retrospective.md)

## Commands & Pitfalls

- Bun workspaces only (mixing package managers duplicates React); Node version is pinned in [.node-version](.node-version).
- `bun run dev` (`https://raven.dev.hexly.ai` -> `:7023`/`:7024`) and `start:proxy` perform real GitHub/Copilot auth; never use as test setup.
- Proxy requires separate `RAVEN_API_KEY` and `RAVEN_INTERNAL_KEY`; Dashboard requires matching `RAVEN_INTERNAL_KEY` and `RAVEN_PROXY_URL`.
- Skip `test:e2e`/`test:ui` routinely (real auth/DB); after `bun run build`, use `bun run scripts/verify-routing-ui.ts` for isolated Routing UI checks.
- Always use `bun run gate:coverage` (not bare Vitest) for `docs/20-baseline.json`; `bun run gate:arch` checks depcruise/fetch; `gate:security` fails closed.

## Invariants

- Keep client API vs internal management keys and GitHub OAuth vs Copilot JWT distinct; never weaken auth when the DB is empty.
- Management `/api/*` & `/ws/logs` require loopback peer + `RAVEN_INTERNAL_KEY` (never client keys); IP whitelists share IPv4/IPv6 core; geo is Dashboard-only.
- Proxy 7 layers ([ops](docs/26-agent-operations.md)): `composition/` is sole `routes/`↔`strategies/`/`upstream/` bridge, injected deps, pure `protocols/`.
- Share server-tool interception via the existing decorator; preserve JSON/SSE shapes and raw model IDs (never rewrite model names for client bugs).
- Native `/v1/{systemone,decisions,images/{generations,edits}}` use exact catalog entries, validated hosts, key-bound admission ([docs](docs/30-systemone.md)).
- Those native endpoints return raw JSON with no conversion, retries, redirects, or fabricated fields; image edits transport is verified by isolated tests only.
- Store tokens/DB in user dirs with private perms (never Git); keep `RAVEN_{CONFIG,DATA}_DIR`, `RAVEN_{TOKEN,DB}_PATH`, and legacy migrations.
- Always mock upstream HTTP in unit and `test:l2` tests; never place real tokens in fixtures or auto-exercise real accounts.
- Authorized live diagnostics stop at the first upstream error (one request/case, no retries/loops/load) and never qualify as isolated `L3`/`L4` proof.
- Dashboard sets `agentRules: false`; read `packages/dashboard/node_modules/next/dist/docs/` before Next.js edits; sync root/dashboard/release versions.
- `pipeline.yml` publishes `ghcr.io/nocoo/raven` (`linux/amd64`) on `main` push (`workflow_dispatch` needs `deploy=true`).
- Network deployment requires Google OAuth for Dashboard, explicit API/management access controls, and IP whitelists ([VPS](docs/14-vps-deployment.md)).

## Quality Exceptions

Follows `system1-quality` ([quality-slots.yml](.github/workflows/quality-slots.yml)); `pipeline.yml` runs `quality` then GHCR `deploy`.

- `L1` enforces >=90% stmts/lines/funcs, >=85% branches (`v8`; excludes pure View `src/components/**`, `src/app/**/*.tsx`) plus `docs/20-baseline.json` floors.
- `L2 Runtime`: `N/A` (covered by `L1`/`L3`); `L3` runs mocked-upstream `test:l2`; isolated real-HTTP `L3` and `L4 E2E` are `planned`; doc sync is `manual`.

## Resources & Isolation

| Lane | Endpoint / State | Boundary |
| --- | --- | --- |
| Daily dev | `https://raven.dev.hexly.ai` -> `:7023` / `:7024`, user data dir | Real account/config/DB; verify Caddyfile before preview |
| Unit / L3 | In-process handlers, mocked upstream, synthetic state | No real tokens or external provider calls |
| Isolated UI | Random loopback ports, per-run SQLite, fixture upstream | `scripts/verify-routing-ui.ts`; synthetic creds, self-cleaning |
| Legacy UI | `packages/proxy/data/raven-test.db`, dev ports | `test:ui` uses real GitHub auth; not for routine runs |
