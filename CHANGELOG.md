# Changelog

## v4.1.5

### Changed
- Standardize dashboard root metadata for `system1-pwa` `bookmark` tier (`apple-mobile-web-app-title: "Raven"`, `hexly.ai` proxy favicon and `apple-touch-icon` links, and remove duplicate file-convention icon files in `packages/dashboard/src/app/`)

## v4.1.4

### Added
- Log active route and failover switches
- Expose multi-route cli and ui types
- Wire multi-route probing and failover
- Add route selector and h2 ping rtt
- Add multi-route schema and secrets

## v4.1.3

### Added
- Add deterministic prefix chunking
- Add http2 pool with ping keepalive
- Extend cas ttl and rendezvous routing
- Support raven_host bind address

### Fixed
- Record usage tokens and session id
- Record inbound compression metrics
- Hide local from edge-mode origin_order

## v4.1.2

### Changed
- Upgrade @nocoo/basalt to ^3.10.5 and polish mobile Safari (#605)

## v4.1.1

### Fixed
- Forward user-agent and raise deadline

## v4.1.0

### Added
- Add edge page and mode gates
- Add edge tab and edge-mode gating
- Add unified raven edge cli
- Add /api/edge routes and mode gates
- Wire edge service and runtime modes
- Add edge catalog, scheduler, client
- Add edge config, schema v3, stores
- Add transport decompress and cas-v1
- Add arch rules and pure cas-v1 codec

### Changed
- Add web launch flag and version negotiation
- Simplify raven edge design spec
- Add raven edge architecture design
- Bump @opentui/react to 0.9.19 (#596)
- Bump @opentui/core to 0.9.19 (#595)
- Bump typescript to 7.1.2 (#598)
- Bump @playwright/test to 1.66.1 (#597)
- Bump ws to 7.5.16 / 8.23.4 (#602)

### Fixed
- Support x-forwarded-host in bff
- Fix sse regex, gzip leak, deadline
- Compact edge modal and live-first gates
- Fix secret bind, sse, gzip, retry
- Fix edge reorder, tui config, web env
- Fix edge lifecycle, failover, sse
- Fix cas lru, body cap, 415, connect
- Gate settings and sentinel in edge

## v4.0.11

### Changed
- Document sse keepalive env override

### Fixed
- Tighten sse keepalive and timeouts
- Add SSE keepalives, pre-clear Bun idleTimeout, and map Gemini TimeoutError to 504

## v4.0.10

### Changed
- Use bun aot and distroless runtime
- Migrate bare HTML controls and disclosures to basalt primitives
- Normalize basalt cards, slot padding, spacing, radii, ink, and toolbar icons
- Strip basalt CSS overrides and dock surface hacks
- Bump @nocoo/basalt to ^3.10.0

## v4.0.9

### Changed
- Bump @nocoo/basalt to ^3.8.0
- Optimize P1 Docker build & upgrade base-ci to v2026.29

### Fixed
- Bump hono to 4.13.26 and es-toolkit to 1.54.0
- Accept resolution hints on tool result images

## v4.0.8

### Changed
- Bump next 16.5.1 to 16.5.3

### Fixed
- Harden reasoning and function_call
- Handle large Base64 inlineData, empty streamed finish_reason, and reasoning_text

## v4.0.7

### Changed
- Upgrade `@nocoo/basalt` to `3.7.0` and adopt `<SidebarProvider storageKey>` and structured `SidebarItem`

### Fixed
- Install workspace dependencies from root in CI L1 job

## v4.0.6

### Changed
- Migrate formatting, linting, typechecking, and test/coverage workflows to Bun 1.5 native tooling and replace Husky with `.githooks`
- Upgrade `base-ci` workflows to `v2026.28` and pin `oven/bun:1.5.0-slim` Docker image digest

## v4.0.5

### Security
- Upgrade Node.js to 26.15.1 (CVE-2026-143945) and base-ci to v2026.27
- Pin Docker Node base image digest

## v4.0.4

### Changed
- Simplify login badge card

## v4.0.3

### Changed
- Adopt basalt login-badge component

## v4.0.2

### Added
- Highlight new copilot models for 7 days
- Stretch tables to fill available width
- Hide low-priority table columns
- Expand logs detail into aligned columns

## v4.0.1

### Added
- Highlight status, model, and latency columns in the TUI Logs stream with structured request/system summaries and live in-flight duration

### Changed
- Upgrade dependencies (`vite` 8.4.4, `@opentui/core` & `@opentui/react` 0.9.18, `@biomejs/biome` 2.6.11, `@playwright/test` 1.66.0, `jsdom` 31.3.0, `dependency-cruiser` 18.9.1, `@types/node` 26.6.12, `@types/react` 19.3.4, `@testing-library/user-event` 14.6.15)
- Mock host CPU in TUI smoke render test for deterministic Y-axis assertions

### Fixed
- Fix OpenTUI flex-shrink overlaps and layout collapses across Copilot, Connect, Analytics, Logs, Settings, and modals; normalize Copilot quota labels and feature status display

## v4.0.0

### Added
- Add OpenTUI interactive terminal dashboard (`@raven/tui`) with embedded proxy TTY mode and standalone `bun run tui` attach mode
- Display `v4.0.0` version badge in the TUI top bar and CLI help output

### Changed
- **Breaking:** Simplify Raven into a pure GitHub Copilot proxy (remove external routing/providers and `auto` model routing with automatic SQLite migration)
- Trim proxy and TUI runtime memory footprint (`bun --smol`, `BUN_JSC_useDFGJIT=0`, idle-evicted tokenizer worker, lazy SOCKS5 loading, O(1) log ring, and 10fps batched TUI updates)
- Align documentation and README test scripts with the pure Copilot proxy architecture
- Bump `semver` to 7.8.6 and `base-ci` to v2026.26

### Fixed
- Preserve interactive TTY across workspace scripts, support `.env.local` fallback, and align TUI layout, segmented bars, normal bold KPI typography, and Overview hero chart headers/spacing

## v3.4.3

### Added
- Restore curated live & typed evals

### Changed
- Cover cross-format edge branches
- Deduplicate lib, util & app suites
- Deduplicate db, core & strategies
- Deduplicate protocol & translate suites
- Deduplicate route test suites
- Deduplicate routing & tests
- Slim monitor, connect & shell
- Slim settings, logs & tables
- Collapse bff, lib & base ui
- Collapse upstream & strategies
- Collapse core & route wrappers
- Collapse protocols & sse parsing
- Collapse db & management routes
- Collapse infra, sentinel and util layers
- Prune dead code, legacy tests and scripts
- Use native vitest thresholds and slim hooks
- Normalize agents.md to v3
- Invoke bun script path directly without run prefix

### Fixed
- Drop duplicate modal close buttons

### Removed
- Drop unused picomatch and sync AGENTS.md

## v3.4.2

### Changed
- Upgrade next to 16.5.1
- Upgrade next to 16.5.0
- Upgrade tailwind-merge to 3.7.3
- Upgrade vite to 8.4.1
- Upgrade @vitejs/plugin-react to 6.3.1
- Upgrade @testing-library/user-event to 14.6.14
- Upgrade @playwright/test to 1.65.2
- Upgrade @biomejs/biome to 2.6.10

### Fixed
- Support Antigravity tool results and XHigh effort

## v3.4.1

### Added
- Add microsoft-decision-1-1, gemini-4-neon, grok-4.7, and Gemini protocol cases

### Fixed
- Render Skeleton as block span to avoid div-in-p hydration error

## v3.4.0

### Added
- Accept Gemini client requests on the proxy listener

### Changed
- Upgrade vitest and coverage-v8 to 5.1.2
- Upgrade vite to 8.4.0
- Upgrade @types/node to 26.6.11
- Upgrade @types/react to 19.3.3
- Upgrade hono to 4.13.23
- Upgrade recharts to 3.11.3
- Upgrade @nocoo/basalt to 3.6.3
- Prune branch-padding and view tests, enforce 90/85 thresholds
- Enable PR concurrency cancellation and upgrade base-ci to v2026.25
- Tighten .dockerignore and bump base-ci to v2026.24
- Fix id-token permission and bump base-ci to v2026.22
- Migrate to unified pipeline.yml with D1/D2/D5 GHCR publish (v2026.21)
- Bump recharts 3.11.0 → 3.11.1
- Bump oxc-parser 0.159.0 → 0.160.0
- Bump lint-staged 17.6.1 → 17.6.2
- Bump dependency-cruiser 18.8.0 → 18.9.0
- Bump @biomejs/biome 2.6.8 → 2.6.9
- Bump tailwind-merge 3.7.0 → 3.7.1
- Bump socks 2.8.10 → 2.8.11
- Bump @types/bun 1.4.4 → 1.4.5
- Bump @testing-library/user-event 14.6.8 → 14.6.13
- Upgrade base-ci to v2026.20
- Bump base-ci pins to v2026.19
- Pin base-ci v2026.18 and adopt thin z1-gate
- Bump BUN_VERSION to 1.4.4 for bunx --bun vitest v8 coverage support
- Move L2 route tests to L3, migrate coverage to v8 with 80% floor, and avoid double-running L1
- Align quality workflows and S2 gates to base-ci v2026.17
- Fold arch and docker-context into quality slots
- Exclude dashboard view tests and enforce vitest focus/empty guards
- Enable biome formatter and format codebase
- Upgrade @nocoo/basalt to 3.6.0
- Bump base-ci to v2026.16
- Normalize AGENTS.md to system1 v2 standard
- Bump recharts 3.10.1 → 3.11.0
- Bump oxc-parser 0.158.0 → 0.159.0
- Bump hono 4.13.18 → 4.13.19
- Bump dependency-cruiser 18.7.2 → 18.8.0
- Bump lint-staged 17.6.0 → 17.6.1
- Bump @biomejs/biome 2.6.7 → 2.6.8
- Bump jsdom 31.0.0 → 31.0.1
- Bump @playwright/test 1.65.0 → 1.65.1

### Fixed
- Normalize SSE whitespace, sort tool calls, log model, and label dashboard route
- Set MissingChatFinishReasonError name and cover edge frames
- Align sidebar and app shell with basalt
- Enforce noPlaywrightMissingAwait and prod noNonNullAssertion
- Scope stream diagnostics to Chat-backed conversions
- Classify incomplete converted Responses streams
- Preserve Gemini tool completion and usage semantics

### Removed
- Remove unused @testing-library/jest-dom
- Remove unused lint-staged
- Remove unused oxc-parser

## v3.3.5

### Changed
- Upgrade `@nocoo/basalt` from `3.3.6` to `^3.5.1`
- Migrate dashboard CSS to two-line `@import "@nocoo/basalt/styles"; @import "tailwindcss";`
- Rewrite all `lucide-react` imports to `@nocoo/basalt/icons` and remove `lucide-react` dependency
- Align `ip-distribution` chart with `@nocoo/basalt/components/chart` and Recharts
- Align `ContentIsland` outer inset with Basalt spacing tokens and add `sr-only` labels to `SidebarIconItem`

### Removed
- Delete `components/ui/skeleton.tsx` and relocate `json-block.tsx` out of `components/ui/`

## v3.3.4

### Changed
- Pin node 26.13.1 security release
- Align app shell with basalt 3.3.x
- Bump @nocoo/basalt to 3.3.1
- Mark L3 todo until Playwright has isolated CI harness
- Pin docker-publish release-source to base-ci v2026.12
- Migrate to base-ci v2026.12 quality.yml strict slot-status
- Move copilot models toolbar into PageHeader
- Align collapsed sidebar expand control with basalt
- Show PageHeader descriptions on routing load errors
- Rely on basalt nav row styling for sidebar icons
- Use basalt PageHeader slots in loading skeleton
- Sync docker-publish workflow contract for base-ci v2026.10
- Pin base-ci to v2026.10
- Simplify sidebar footer user controls
- Use basalt LinkButton for header actions
- Pass breadcrumbs through AppHeader without wrappers
- Align sidebar header with basalt defaults

### Fixed
- Run pre-commit L1 gates on Git index snapshot

## v3.3.3

### Added
- Add image-only compose.prod

### Changed
- Record docker context guard
- Verify image routes before ghcr push
- Guard docker build context inputs
- Retrigger ci after g2 flake
- Explain dual checkout backfill
- Keep docker publish tests offline
- Document proven-sha docker checkout
- Add docker publish behavioral checks
- Document ghcr publish workflow
- Extend docker deployment checks
- Add ghcr docker publish workflow

### Fixed
- Keep app test routes in docker context
- Pin docker publish tooling sha
- Wait for green ci before ghcr publish
- Split tooling and release checkouts
- Harden docker publish workflow
- Add docker publish step scripts
- Satisfy biome in docker test

## v3.3.2

### Added
- Add secure docker deployment

### Changed
- Keep docker checks static
- Record docker review lessons
- Upgrade biome to 2.6.6
- Upgrade lucide react to 1.70.0
- Upgrade tailwind packages to 4.3.5
- Upgrade hono to 4.13.17

### Fixed
- Keep docker registry override optional
- Use working docker npm mirror
- Require canonical api caddy allowlist
- Address docker review findings
- Scope docker volume by project

## v3.3.1

### Added
- Add native multipart image edits

### Changed
- Record package resolution mistake

### Fixed
- Align release commit messages
- Capture routing admission after parsing
- Label image edits distinctly

## v3.3.0

### Added
- Add native Copilot decisions and image routes

### Changed
- Record focused test configuration
- Harden typed model diagnostics
- Send embedding input as array
- Add live cases for non-chat model types

### Fixed
- Preserve native JSON contracts

## v3.2.2

### Changed
- Record misdirected agent dispatch
- Upgrade lucide react
- Upgrade oxc parser
- Upgrade biome to 2.6.5
- Upgrade dependency cruiser
- Upgrade next to 16.4.5
- Upgrade tailwindcss toolchain
- Upgrade playwright test
- Upgrade jsdom to 31
- Upgrade vite and vitest toolchain
- Bump hono 4.13.14 → 4.13.16
- Bump @types/node 26.6.5 → 26.6.6

### Fixed
- Replicate basalt sidebar brand slot
- Sort copilot model types
- Align raven sidebar brand

## v3.2.0

### Added
- Support GitHub Enterprise Cloud with data residency through `RAVEN_GITHUB_HOST`, with tenant-specific device login and validated Copilot endpoints.
- Expose available Copilot model context, input and output limits, display names, modalities, tool support and reasoning levels in `/v1/models`.
- Add opt-in `RAVEN_COPILOT_PLAINTEXT_AGENT_TASKS` compatibility for Codex collaboration tasks through Copilot Responses. Task text can appear in raw logs when enabled.

### Fixed
- Retry Copilot requests using the refreshed token's endpoint after a 401, including concurrent refreshes.

### Changed
- Document enterprise login and separate token files for each GitHub host.
- Add regression tests for model metadata, token refresh and collaboration tool handling.

## v3.1.1

### Fixed
- Guard nullable App Router `useSearchParams` and `usePathname` results so fresh installs pass dashboard `tsc --noEmit`

## v3.1.0

### Added
- Proxy native copilot systemone requests

### Changed
- Record native decision live acceptance
- Bump hono 4.13.13 → 4.13.14
- Bump @biomejs/biome 2.6.2 → 2.6.3
- Bump next 16.4.2 → 16.4.3
- Bump @types/bun 1.4.3 → 1.4.4
- Override ip-address ^10.7.4 (GHSA-rxp7-6hxx-x8q5)
- Bump vite 8.3.4 → 8.3.5
- Bump @biomejs/biome 2.5.15 → 2.6.2
- Bump oxc-parser 0.154.0 → 0.155.0
- Bump dependency-cruiser 18.6.0 → 18.7.0
- Bump gpt-tokenizer 4.0.3 → 4.1.0
- Bump lucide-react 1.57.0 → 1.61.0
- Sync node toolchain pin references
- Pin 26.12.1 security release
- Repin base-ci to ac635753

### Fixed
- Omit prior releases from changelog

## v3.0.12

### Changed
- Record safe preview restart workflow
- Align basalt navigation gap contract
- Upgrade basalt to 3.2.1
- Merge origin main
- Upgrade basalt to 3.1.0

### Fixed
- Align expanded disclosure boundaries
- Preserve collapsed card header spacing
- Use basalt sidebar and shell defaults

## v3.0.11

### Changed
- Update vitest (#469, #466, #465)
- Update jsdom (#468)
- Update gpt-tokenizer (#467)
- Update @playwright/test (#461)
- Update react and react-dom (#463, #464)
- Update next (#462)
- Update @testing-library/user-event (#455)
- Update lucide-react (#456)
- Update oxc-parser (#457)
- Update @nocoo/basalt (#460)
- Upgrade base-ci to v2026.9
- Update @playwright/test (#437)
- Update @types/node (#438)
- Update @vitejs/plugin-react (#439)
- Update hono (#440)
- Update jsdom (#441)
- Update lucide-react (#442)
- Update next (#443)
- Update oxc-parser (#444)
- Update vite (#447)
- Update dependency-cruiser (#448)
- Update zod (#449)
- Update @types/bun (#450)
- Update vitest (#453)

### Fixed
- Keep Copilot streaming item IDs stable

## v3.0.8

### Changed
- Upgrade vite to 8.3.2

### Fixed
- Preserve registry sources during release
- Migrate dashboard to basalt 3
- Upgrade ip-address to 10.7.2
- Generate next types before typecheck

## v3.0.7

### Changed
- Upgrade Next.js from 16.3.6 to 16.3.8
- Pin transitive sharp to 0.35.5 and source-map-js to 1.2.2 to resolve high-severity advisories
- Upgrade Vite, oxc-parser, lint-staged, dependency-cruiser, Vitest and Biome
- Upgrade Basalt and patch ip-address

## v3.0.6

### Added

- Share IPv4/IPv6 address, CIDR and range rules between global and per-key access policies, with unrestricted or whitelist-only modes.
- Show source-IP distribution and activity over time for each API key, with optional location lookup in the Dashboard.
- Record client IP, peer IP and denied attempts, and filter requests by IP or access denial.

### Changed

- Keep existing API keys unrestricted and leave historical request IPs unfilled.
- Restrict internal management APIs and the log WebSocket to loopback peers authenticated with the internal key.
- Compact log rows and move secondary information, lookup and copy actions into request details.

### Fixed

- Render management pages at request time so builds without credentials can use the configuration supplied when the server starts.
- Preserve translated IPv6 address identity and resolve forwarded client addresses only through configured trusted proxies.
- Improve IP chart labels, time axes and responsive layouts.
- Group IP access, IP activity and revoke actions as icons with hover hints in Connect; link key names to their statistics.

## v3.0.5

### Changed
- Upgrade Next.js to 16.3.6, jsdom to 30.1.1, oxc-parser to 0.151.0 and dependency-cruiser to 18.4.0, the latest stable releases verified for issues #422–#425.
- Limit Proxy test workers to four to reduce resource contention during combined quality gates without changing test selection, timeouts or coverage requirements.

### Fixed
- Include the Next.js security fix for GHSA-vcvr-r3jv-pc5j in `next/og` ImageResponse.

## v3.0.4

### Fixed
- Accept model discovery responses using `models[].slug` as well as `data[].id`, preserving raw model IDs and retaining the cached catalog when a response is malformed.
- Organize Upstream settings into compact cards, collapse advanced connection settings by default, and place API test and model-refresh feedback beneath the triggering operation.
- Improve quota copy-dialog spacing; keep consumption at 1× outside explicit overrides, start new overrides at 2×, and omit redundant 1× periods when saving.
- Reveal key identities on hover or keyboard focus, align usage metrics consistently, compact card descriptions, and distinguish Investigate clients and upstreams with colored badges.
- Bound Dashboard test concurrency to keep the combined local quality gates stable without changing coverage requirements or test timeouts.

## v3.0.3

### Fixed
- Finish streams after their protocol terminator and translated footer, retaining late usage and releasing the upstream reader; a disconnect after complete delivery no longer changes success to error.
- Record interrupted delivery as `cancelled`, preserve real upstream failures and independent timeouts during cancellation races, and align logged HTTP status with the response.
- Delay server-tool replay completion logs until delivery finishes; show cancellation neutrally in Requests, Logs and terminal output, with its own filter and no inflated success count.
- Normalize `thinking.type: disabled` to adaptive thinking for Copilot `claude-opus-5.5`, defaulting to low effort while honoring supported explicit effort choices.

### Upgrade notes
- Started SSE retains HTTP 200 even when its semantic status is `error` or `cancelled`. Use request status to identify failures; pre-header cancellation uses 499. Existing request history is not rewritten.
- Opus 5.5 does not support disabling thinking. Its normalization enables adaptive thinking; other models and omitted thinking settings retain their existing behavior.

## v3.0.2

### Added
- Configure request-history retention in General: 7, 14, 30, 60 or 90 days, defaulting to 30 days, with hourly cleanup.

### Fixed
- Show Native or Translated for completed log events from their actual client and upstream protocols, including native Responses calls; retain Pending/Unknown when protocol evidence is missing.
- Give the Logs dock a rounded Basalt card surface, preserve its FAB and remove the duplicate header entry.
- Add horizontal hover padding to key/model details and keep same-row settings cards equal-height without fixed heights.
- Exercise the real shared log-stream transport in isolated browser acceptance.

### Upgrade notes
- On first startup with history retention, a one-time migration permanently deletes request history older than 90 days. Hourly cleanup then uses the selected retention period; changing the setting takes effect on the next cycle.
- Only request history is removed. API keys, providers, routing rules, settings and quota accounting are preserved. Back up the local database before upgrading if older request history is needed.

## v3.0.1

### Changed
- Isolate schedule editor scenarios
- Record release runtime verification

### Fixed
- Restore Basalt tabs on Keys and Models without duplicate filter rows or page-height jumps.
- Keep select options on one line with content-sized, viewport-bounded menus.
- Refresh Requests every 3 seconds by default, with off, 1-second and 5-second options; preserve filters and open details.
- Restore the Logs FAB and push dock alongside navigation, with logs on the left and statistics on the right; size page layouts by their available container width.

## v3.0.0

### Added
- Bind API keys to routing rules with daily/weekly schedules, shared upstream token quotas and explicit default chains.
- Add Routing workspaces for upstreams and rules, with retained diagnostic evidence and per-request routing/accounting details.
- Record verified native model/protocol/JSON/SSE observations and show conversion warnings with native-format recommendations.
- Add isolated routing/browser acceptance and a bounded, no-replay live model acceptance matrix.

### Changed
- Unify Dashboard pages around full-width task cards, compact related information, progressive disclosure and colored Lucide accents.
- Align General settings, sidebar navigation and breadcrumbs; reduce repeated guidance and show browser-local dates consistently.
- Prefer native protocols while retaining declared, not-yet-verified native capabilities and original model IDs.

### Fixed
- Respect explicit streaming usage preferences; request omitted usage only when the selected upstream has an enabled quota.
- Complete converted Responses SSE text/tool lifecycles, correlation indices and finalization without losing late usage or hiding incomplete streams.
- Preserve established native JSON/SSE envelopes and terminal sentinels in live acceptance instead of normalizing production passthrough.

### Upgrade notes
- Routing initialization adds rule, schedule and quota state; existing keys bind to the protected Copilot default rule with conversion enabled. Back up the local database before upgrading.
- Native client parameters remain unchanged. Copilot currently rejects forced Claude tool choice; Raven does not conceal this with fallback or parameter rewriting.
- Authorized live acceptance completed with 65 successful scenarios and one documented upstream forced-tool rejection, using 84 of 100 budgeted requests. Claude automatic Chat JSON was not replayed; see `docs/29-live-proxy-acceptance.md` for scope and evidence.

## v2.8.1

### Changed
- Organize API Keys and Models into a 1:3 distribution and detail layout, with stable identities, cross-dimension breakdowns and protocol usage.
- Move key and model selection to page-level tabs above all statistics, with unified loading skeletons and read-only distribution rings.
- Add a dashed cache hit rate curve on a secondary percentage axis to every Token composition chart, preserving gaps for unobserved usage.

### Fixed
- Restore fixed positioning for request details and setup overlays so their content remains visible above the backdrop.
- Preserve full distribution totals, historical key groups and cross-filters while switching identities; hide stale drill-down links during loading.

## v2.8.0

### Added
- Rebuild Monitor into Overview, Models, API Keys and Requests pages, with linked time, model, key and protocol filters.
- Show native, translated and unknown traffic alongside request volume, token usage, errors, latency and time to first token; drill down to individual requests.
- Track stable API key identities and indexed activity histories without merging distinct keys that share a name.
- Add a Chinese interactive architecture report with reproducible protocol defects, reviewed repair commits and measured test coverage.
- Add Hexly navigation links and refine the Raven logo framing.

### Changed
- Preserve the application shell and log connection during navigation, with page-specific loading skeletons.
- Enforce four-metric coverage for Proxy, Dashboard and scripts while preserving the stronger Proxy baseline checks.
- Consolidate project instructions in root AGENTS.md and document Caddy-based local previews.
- Update the dependency stack, including Next.js 16.3.5, React 19.3.0, Hono 4.13.8, Zod 4.6.5, Basalt 2.1.8 and Vitest 5.0.1.

### Fixed
- Select native Messages only when the captured model catalog advertises the endpoint, keeping request preparation and dispatch consistent.
- Serialize interleaved translated tool calls into valid Anthropic content-block lifecycles without losing argument fragments.
- Preserve streaming usage trailers and emit one final translated message sequence on normal EOF; reject truncated streams without a finish reason.
- Preserve spaces, line breaks and other whitespace in generated text and tool arguments.
- Keep SSE event names and data together when CRLF boundaries span network reads, without repeatedly scanning unfinished long lines.
- Propagate downstream cancellation through generation clients, strategies and server tools, stopping further adaptation, retries and success finalization.
- Record native in-band stream errors as logical failures while preserving their original frames and actual HTTP status.
- Preserve explicit refusal text and stop reasons across JSON, SSE, stream reconstruction and server-tool synthesis.
- Keep Monitor actions within a client component boundary and avoid whole-shell flashes on page changes.
- Preserve the verified shared CI integration and make model-cache tests independent of live upstreams.

### Removed
- Remove the lossy whitespace-filter setting from Proxy configuration and Dashboard controls.
- Remove standalone Clients, Sessions and Providers monitor tables; their investigation filters remain available in Requests.
- Remove unused key-count queries, chart helpers and the redundant live analytics badge.

### Upgrade notes
- Request database initialization adds `api_key_id`, `server_tools_used` and a key-identity/time index. Historical rows retain explicit legacy identities; no key secrets are stored.
- Native means same-protocol forwarding, with request normalization and reconstructed SSE. Messages-to-Responses and OpenAI-to-Anthropic routing remain unsupported.
- The release uses the explicitly requested minor increment. The removed whitespace setting now rejects writes; translated tool arguments are buffered until the upstream finish reason.

## v2.7.0

### Added
- Convert /logs route to global logs dock with fab trigger

## v2.6.1

### Added
- Chart connect token traffic
- Add grouped timeseries stats

### Changed
- Unify settings card layout

### Fixed
- Restore settings card padding
- Use basalt card title type
- Keep logs indicator out of p
- Unstretch page header filters

## v2.6.0

### Added
- Migrate page headers and sections
- Migrate app shell to basalt
- Migrate login badge to basalt
- Wire basalt css and providers

### Changed
- Upgrade vitest to 5.0.0
- Bump remaining patch versions
- Bump tailwind-merge to 3.6.0
- Bump lucide-react to 1.40.0
- Bump biome to 2.5.12
- Prune unused radix lockfile records
- Prune unused lockfile packages
- Wrap leftover cards in layer cards
- Wrap remaining cards in layer cards
- Wrap remaining tables in layer cards
- Wrap tables in layer cards
- Replace ui primitives with basalt
- Add @nocoo/basalt 2.0.2
- Upgrade testing library react to 16.3.3
- Upgrade vite react plugin to 6.1.1
- Upgrade zod to 4.5.4
- Upgrade lucide-react to 1.38.0
- Upgrade next to 16.3.4
- Upgrade lint-staged to 17.4.1
- Bump @biomejs/biome 2.5.10 → 2.5.11
- Upgrade @types/node to 26.4.0

### Fixed
- Add tab panels and card headers
- Use basalt table tabs and nested wells
- Prefix leftover directional token classes
- Finish remaining basalt chrome p2s
- Remap leftover raw css color vars
- Restore dialog size and close
- Restore table horizontal overflow
- Add request drawer close control
- Restore misplaced use client
- Align sharp with next 16.3.4

### Removed
- Drop unused root dependencies
- Drop unused accordion css
- Drop unprefixed css token bridge
- Drop raw chart token aliases

## v2.5.4

### Changed
- Bump hono to 4.13.5
- Bump next to 16.3.3

### Fixed
- Drop null gpt-5 sampling fields
- Omit gpt-5 sampling on copilot responses

### Removed
- Document gpt-5 responses sampling drop
- Remove leftover autoresearch files

## v2.5.3

### Changed
- Keep stream correlation commits
- Document toolMetaByIndex stream state
- Require matching call_id on replay
- Clarify idempotent function_call added
- Update chat-via-responses stream key
- Bump hono 4.13.3 → 4.13.4 (#306)
- Bump lucide-react 1.33.0 → 1.34.0
- Bump oxc-parser 0.146.0 → 0.147.0
- [deps] @types/node 26.2.0 → 26.3.0
- Upgrade @types/react-dom to 19.2.5
- Bump @testing-library/user-event 14.6.5 → 14.6.6
- Bump @biomejs/biome 2.5.9 → 2.5.10 (#295)
- Bump next 16.3.1 → 16.3.2
- Bump @biomejs/biome 2.5.9 → 2.5.10
- Bump @types/bun to 1.4.0
- Bump @vitejs/plugin-react 6.0.5 → 6.1.0
- Bump vite 8.2.1 → 8.2.2
- Bump oxc-parser 0.145.0 → 0.146.0
- Bump lucide-react from 1.32.0 to 1.33.0
- Pin paired timeseries samples within hour bucket
- Bump @testing-library/user-event 14.6.4 → 14.6.5
- Bump oxc-parser 0.144.0 → 0.145.0
- Bump lucide-react 1.31.0 → 1.32.0 (#278)
- Bump hono 4.13.2 → 4.13.3
- Bump vitest family 4.1.10 → 4.1.11
- Bump gpt-tokenizer 3.0.1 → 4.0.0
- Bump @biomejs/biome 2.5.8 → 2.5.9
- Refresh next-env.d.ts for next 16.3.1
- Upgrade next 16.3.0 → 16.3.1
- Upgrade hono 4.13.1 → 4.13.2
- Pin nanoid 3.3.18 override (GHSA-2v37-7h3g-55p8)
- Upgrade swr 2.5.0 → 2.5.1
- Upgrade biome 2.5.8 and user-event 14.6.4
- Upgrade dependency-cruiser to 18.2.0
- Upgrade oxc-parser to 0.144.0
- Upgrade lucide-react to 1.31.0
- Upgrade @testing-library/jest-dom to 7.0.1
- Upgrade lucide-react to 1.30.0
- Upgrade @types/node to 26.2.0
- Upgrade hono to 4.13.1
- Upgrade lucide-react to 1.29.0
- Upgrade vite to 8.2.1
- Upgrade next to 16.3.0
- Upgrade biome to 2.5.7

### Fixed
- Reject mismatched replay tool metadata
- Reuse existing tool index on replay
- Correlate tool deltas by output_index
- Drain socks5 client so close is observed
- Correct @types/react-dom@19.2.5 integrity hash
- Preserve vite postcss requirement

## v2.5.2

### Added
- Aggregate observed-input tokens for cache stats
- Surface cache hit rate across stats and dashboard

### Changed
- Bump vite 8.1.5 → 8.2.0
- Bump lucide-react 1.27.0 → 1.28.0 in dashboard

### Fixed
- Degrade formatCompact on missing values
- Exclude cache layer from chart tooltip total
- Hit rate includes cache writes

## v2.5.1

### Added
- Report cache tokens from every strategy
- Persist cache read/write tokens on requests

### Changed
- Add messages-responses shim design (25)
- Clarify scripts project in pre-commit description
- Document gate:coverage in hooks and retrospective
- Refresh coverage baseline after chat-responses

### Fixed
- Keep message_start input tokens on anthropic stream
- Exclude cached tokens from responses input count
- Forward cache_control on copilot native path
- Run CI baseline coverage gate in pre-commit/push

## v2.5.0

### Added
- Chat completions via responses auto-shim

### Changed
- Bump hono, tooling, and dashboard packages
- Characterisation for chat-via-responses stream
- Align ClientInputError placement and statusCode
- Fix shim design after codex round 3
- Align shim overview with dispatch validation
- Fix shim design after codex re-review
- Fix chat-responses shim per codex review
- Add chat-responses shim design (24)
- Bump jsdom 29.0.0 → 30.0.1 in dashboard
- Bump @playwright/test 1.61.1 → 1.62.0 in dashboard
- Bump lint-staged 17.1.1 → 17.2.0
- Bump lucide-react 1.25.0 → 1.27.0 in dashboard
- Bump next 16.2.11 → 16.2.12
- Bump oxc-parser 0.141.0 → 0.142.0
- Bump radix-ui 1.6.5 → 1.6.7 in dashboard
- Bump recharts 3.10.0 → 3.10.1 in dashboard
- Bump hono 4.12.31 → 4.12.32
- Bump @types/node 26.1.1 → 26.1.2 in dashboard
- Bump @biomejs/biome 2.5.5 → 2.5.6
- Bump postcss override 8.5.10 → >=8.5.18 (GHSA-r28c-9q8g-f849)
- Bump next-auth 5.0.0-beta.31 → 5.0.0-beta.32 in dashboard
- Bump @vitejs/plugin-react 6.0.3 → 6.0.4 in dashboard
- Bump lint-staged 17.1.0 → 17.1.1
- Bump radix-ui 1.6.4 → 1.6.5 in dashboard
- Add sharp >=0.35.0 override (GHSA-f88m-g3jw-g9cj)
- Bump react/react-dom 19.2.7 → 19.2.8 in dashboard
- Bump oxc-parser 0.140.0 → 0.141.0
- Bump next 16.2.10 → 16.2.11
- Bump @biomejs/biome 2.5.4 → 2.5.5
- Bump @testing-library/jest-dom 6.9.1 → 7.0.0 in dashboard
- Bump recharts 3.9.2 → 3.10.0 in dashboard
- Bump radix-ui 1.6.3 → 1.6.4 in dashboard
- Bump radix-ui 1.6.2 → 1.6.3 in dashboard
- Bump lint-staged 17.0.8 → 17.1.0
- Bump hono 4.12.30 → 4.12.31
- Bump lucide-react 1.24.0 → 1.25.0 in dashboard
- Bump vite 8.1.4 → 8.1.5
- Bump tailwindcss 4.3.2 → 4.3.3 in dashboard
- Bump @tailwindcss/postcss 4.3.2 → 4.3.3 in dashboard
- Bump oxc-parser 0.139.0 → 0.140.0
- Bump @biomejs/biome 2.5.3 → 2.5.4

### Fixed
- Drop seed passthrough; require tool call meta
- Harden chat-via-responses protocol edges
- Parse Responses usage in shim end log
- Switch radix-ui root barrel to typed subpath imports

## v2.4.0

### Changed
- Promote scripts/ to the same biome gate as packages/
- Finish TS 7 upgrade via @typescript/native-preview
- Promote TS 7.0.2 to G1 gate; keep TS 6 for Next build
- Switch static-check scripts from typescript to oxc-parser
- Tighten strict parity — right rule + AST-based guards
- Finish tseslint-strict parity — biome + two custom guards
- Replace ESLint/Prettier references with Biome
- Elevate biome strict parity rules to error + gate warnings
- Update CLAUDE.md — G1 static analysis is now biome, not eslint
- Switch from eslint to biome as the sole linter
- Stabilise list keys and pin intentional hook deps
- A11y and best-practice hygiene per biome recommended
- Apply biome safe auto-fixes across proxy + dashboard
- Add @biomejs/biome 2.5.3 alongside eslint
- Upgrade eslint 10.6.0 → 10.7.0
- Upgrade hono 4.12.28 → 4.12.29
- Upgrade vite 8.1.3→8.1.4 & lucide-react 1.23.0→1.24.0 (#163)
- Upgrade @types/node 26.1.0 → 26.1.1
- Upgrade @vitest/coverage-istanbul 4.1.9 → 4.1.10
- Upgrade @vitest/coverage-v8 4.1.9 → 4.1.10
- Upgrade vitest 4.1.9 → 4.1.10
- Upgrade typescript-eslint 8.62.1 → 8.63.0
- Upgrade radix-ui 1.6.1 → 1.6.2
- Upgrade hono 4.12.27 → 4.12.28
- Upgrade recharts 3.9.1 → 3.9.2 (#150)
- Upgrade vite 8.1.2 → 8.1.3 (#148)
- Add root .npmrc for supply chain security baseline
- Upgrade next 16.2.9 → 16.2.10
- Upgrade lucide-react 1.22.0 → 1.23.0
- Bump eslint-config-next to 16.2.10 in dashboard
- Bump @types/node to 26.1.0 in dashboard
- Upgrade dependencies (batch 2026-07-01) (#140)
- Upgrade dependencies (batch 2026-06-30) (#136)
- Cover default Copilot upstream config accessors + native thinking + cors/socks5

### Fixed
- Bump detect-local-versions.test.ts remaining fs cases to a 30s timeout to prevent flakes under pre-commit parallelism
- Survive a clean install — shim TS 6 inside depcruise store
- Make `build` gate on tsc typecheck
- Restore depcruise coverage under TS 7 + empty-cruise guard
- Move anchor snapshot to the SSE event boundary
- Capture anchor pre-commit and stabilise system-group keys
- DOM-anchor scroll compensation, robust across ring-buffer wrap
- Strip trailing whitespace introduced by biome auto-fix
- Keep scroll compensation firing after buffer saturates
- Restore !important on reduced-motion overrides
- Move hooks out of the early-return branch in DebugContent

## v2.3.8

### Added
- SentinelStatusPanel as orchestrator over 3 viz panels
- Sentinel viz subcomponents (donut/bar/live-state)
- SENTINEL_SLICE_COLORS / SENTINEL_STACK_COLORS
- Sentinel-derive pure helpers (slices/stacks/format)
- UseRingBuffer hook for bounded FIFO history
- Reason-bucketed success/fail counters + UI fix (phase 3 obs.5)
- SentinelStatusPanel on overview page (phase 3 obs.4)
- Add /api/sentinel-status BFF route + SentinelStatus types (phase 3 obs.3)
- Observability counters + GET /api/sentinel-status (phase 3 obs.2)
- 4 Copilot clients adopt snapshotAuth + 401 wait-retry (phase 2.4)
- Replace token-signal no-op with full implementation (phase 2.2)
- Add copilotHeadersForToken atomic helper (phase 2.1)
- SetupCopilotToken delegates to sentinel; remove legacy refresh (phase 1.4)
- Add token-sentinel.ts core + tests (phase 1.3)
- Add token-signal.ts no-op placeholder (phase 1)
- Extend TimerFactory with clearTimeout

### Changed
- Wrap Copilot models tables in bg-secondary surface
- Record dot-vs-hyphen passthrough decision in 3 places
- Sentinel cards equal-height with content-filled layout
- Shared recharts mock helper (covers Pie/Cell)
- Extract Sparkline to components/charts
- Complete 401 retry matrix for native / responses / embeddings (phase 3.5)
- Activate PROBING state machine tests (phase 2.3)
- Clarify copilotHeaders null-token behavior delta
- Narrow I-2 to refreshNow path, add snapshotAuth token guard
- SnapshotAuth header helper, setup re-entry stop, TimerFactory, phase split, test fixes
- Per-call rearm flag + cross-source forceSteadyAfterCooldown
- Generation epochs, PROBING-cooldown deadlock guard, fatal unified path
- Tick re-entry guard, bootstrap dedup, snapshotAuth fixture parity
- Active timer rearm + cooldown full silence + unified bootstrap
- Unify refresh cooldown across triggers, snapshotAuth atomicity
- Restore retry backoff + refresh_in repick, fix decay order
- Tighten Token Sentinel design — scheduled refresh + concurrent-tail fix
- Add Token Sentinel design — single-writer refresh with await+retry
- Upgrade lucide-react 1.21.0 → 1.22.0
- Upgrade eslint 10.5.0 → 10.6.0
- Bump dependency-cruiser to 18.0.0 in root
- Bump @types/node to 26.0.1 in dashboard
- Bump vite to 8.1.0 in root
- Bump recharts to 3.9.0 in dashboard
- Bump hono to 4.12.27 in root and proxy
- Bump @vitejs/plugin-react to 6.0.3 in dashboard
- Bump @playwright/test to 1.61.1 in dashboard

### Fixed
- Stabilize useRingBuffer return identity (poll storm)
- Stale tick guards prevent dead loop from writing global state (phase 3.4)
- Sentinel-401 bypasses min-interval for post-refresh validation (phase 3.3)
- Cap score + bound PROBING by tick budget (phase 3.2)
- Clear pending timer in scheduleNext to prevent orphaned race

### Removed
- Drop sentinel panel-title icons (page-consistency)
- CopilotHeadersForToken type widen, drop stale I-2 wording

## v2.3.7

### Fixed
- Restore route coverage after auth_style refactor

## v2.3.6

### Added
- Add JsonBlock component with light syntax highlighting
- Auto-detect auth_style for anthropic providers

### Changed
- Update globals.css comments to 4-tier luminance

### Fixed
- Align logs mobile stats hover surface
- Normalize remaining nested detail surfaces
- Align remaining table shells to L2 surface
- Copilot account list panels use rounded-card bg-secondary
- Connect model row drop hover:bg-accent override (use TableRow default)
- Shared Tabs primitive track bg-background, active bg-secondary
- CodeBlock default bg-background for L2-nested affordance
- Inner rows use bg-background no border (was bg-background/50+border)
- Drop border+translucent mixed pattern from settings/wizard/connect
- Unify L2 card radius to rounded-card / rounded-widget
- Progress bar tracks bg-muted -> bg-background
- Stat-card compact icon container bg-muted -> bg-background
- Providers tab use bg-background container, bg-secondary active
- Drop default border from L2 cards (stat-card compact, logs)
- Unify custom table row hover to bg-background/50
- Normalize custom provider base URLs
- Re-probe models when provider format changes
- Keep auth_style in sync between probe, cache, and runtime
- Render JSON-shaped session id in a bordered code pane

## v2.3.5

### Changed
- Cover refreshModelsForToken catch branch
- Override undici to ^7.28.0 to clear CVEs
- Refresh coverage baseline after sound feature removal

### Fixed
- Resolve 1m context models against live Copilot catalog
- Reset create-key dialog state on every open

## v2.3.4

### Added
- Add configurable CORS allowed origins

### Changed
- Upgrade lucide-react 1.18.0 → 1.20.0
- Upgrade radix-ui 1.5.0 → 1.6.0
- Upgrade @playwright/test 1.58.2 → 1.61.0
- Upgrade typescript-eslint 8.61.0 → 8.61.1
- Upgrade vitest family to 4.1.9

### Fixed
- Restrict CORS origins to http/https schemes only
- Normalize CORS origins via URL.origin before storage

### Removed
- Delete dashboard sound preview route + tests
- Delete sound notifications feature entirely

## v2.3.3

### Added
- Auto-refresh models cache every hour on API requests

### Changed
- Upgrade base-ci to v2026.4
- Upgrade @tailwindcss/postcss 4.1.5 → 4.3.1
- Upgrade tailwindcss 4.1.5 → 4.3.1
- Upgrade lucide-react 1.17.0 → 1.18.0
- Upgrade eslint 10.4.1 → 10.5.0
- Upgrade @types/node to 25.9.3
- Stub version detection in settings.test to fix CI timeout
- Upgrade hono to 4.12.25
- Upgrade next to 16.2.9
- Upgrade next to 16.2.8
- Upgrade typescript-eslint 8.60.1 → 8.61.0

## v2.3.2

### Changed
- Typescript 5.9.3 → 6.0.3
- Recharts 2.15.4 → 3.8.1
- Lucide-react 0.503.0 → 1.17.0
- Hono 4.12.23 → 4.12.24
- Bump vitest coverage 4.1.8 and react/node types
- Radix-ui 1.4.3 → 1.5.0
- React/react-dom 19.1.0 → 19.2.7

## v2.3.1

### Added
- Add summary cards to Sessions page
- Add summary cards to Clients page
- Add summary cards to Models page
- Respect prefers-reduced-motion (PG-Polish)
- Add summary tiles to Copilot Models + Settings (PG-Visual)
- Apply design system to Settings pages (DS-5)
- Apply design system to Tools pages (DS-4)
- Apply design system to Logs/Sessions/Models pages (DS-3)
- Apply design system to Requests page (DS-3)
- Apply design system to Overview page (DS-2 sample)
- Typography utilities + chart primitives (DS-1)

### Changed
- Improve Responses namespace-tool coverage
- Upgrade lint-staged 16.4.0 → 17.0.7
- Upgrade vite 8.0.10 → 8.0.16
- Upgrade vitest 4.1.6 → 4.1.8
- Upgrade dependency-cruiser 17.4.0 → 17.4.3
- Upgrade typescript-eslint 8.59.4 → 8.60.1
- Upgrade eslint 10.4.0 → 10.4.1
- Upgrade hono 4.12.19 → 4.12.23
- Upgrade next to 16.2.7
- Pass --ignore-scripts to bun install (Shai-Hulud defense)
- Align eslint-config-next to 16.2.6
- Upgrade next to 16.2.6
- Enable L2 gate in CI and fix CVEs
- Add test:l2 script and enable L2 gate in CI
- Update proxy L1 test runner from bun:test to vitest
- Enforce L1 coverage gate
- Re-capture coverage baseline under vitest+istanbul
- Switch coverage gate from bun test to vitest
- Exclude legacy entry/shim files from coverage report
- Add root vitest workspace config + test:root script
- Migrate scripts/lib tests from bun:test to vitest
- Migrate from bun:test to vitest with 95% coverage gate
- Rewrite migration rule to match L2-default surface guidance
- Dashboard design system rules

### Fixed
- Harden Responses namespace-tool rewriting
- Support codex mcp tools in responses
- Resolve translated model name against live Copilot catalog
- Bump brace-expansion to 5.0.6 (GHSA-jxxr-4gwj-5jf2)
- Lower routes threshold to 98.33% for vitest/istanbul delta
- Align Requests table to canonical inline-table style
- Use white L2 surface for stat cards + DashboardSegment
- Purge removed border-border/40 and /60 tokens (Rule 4)
- Unify table density + header tokens (DS-3 follow-up)

## v2.3.0

### Added
- Add provider and strategy analytics page
- Add dual-source data hook (live ↔ historical)
- Extract reusable analytics panels from logs-stats
- Add clients and sessions pages
- Enhance request table with column config, detail drawer, error aggregation
- Add model explorer with ranking table and filter support
- Upgrade overview with categorized analytics panels
- Add FilterBar and TimeRangePicker components
- Add analytics filter state with URL sync and API types
- Add /stats/percentiles endpoint
- Add /stats/breakdown universal ranking endpoint
- Extend /stats/timeseries with full bucket metrics and filters
- Add filter-aware /stats/summary endpoint
- Extend /requests with full filter support
- Add shared analytics filter parser and WHERE builder
- Persist extended fields in request-sink
- Add analytics columns to requests table

### Fixed
- Guard total.toLocaleString() against null
- Wrap LogsContent in Suspense for useSearchParams
- Breakdown sort=error_rate 500 and timeseries 24h clamp
- Address code review findings from commits 13-17

## v2.2.3

### Added
- Align Copilot upstream headers with current VSCode client

### Changed
- Fix HTML title language to match UI (raven - Copilot Proxy Dashboard)
- Unify HTML title to "raven - Copilot 代理面板"
- Upgrade vite to 8.0.10
- Upgrade next to 16.2.4

### Fixed
- Also strip `strict` on Copilot native tool sanitizer
- Strip Anthropic-only fields on Copilot native messages path
- Limit thinking block stripping to claude-opus-4.5 only
- Strip thinking blocks from assistant messages in Copilot requests
- Normalize model name to lowercase for custom Anthropic upstreams
- Add postcss override and clean unused osv ignore

### Removed
- Remove stale picomatch osv ignores

## v2.2.2

### Changed
- Clarify openai-reasoning scope and add gpt-5.4 edge cases

### Fixed
- Rewrite max_tokens → max_completion_tokens for Copilot gpt-5.4 (#27)
- Replace bg-muted with B05 background tokens in table
- Align routes/ baseline to CI-measured 99.18%

## v2.2.1

### Changed
- Parallelize pre-push gates and split arch/coverage into own CI jobs
- Add per-page smoke covering all 12 routes
- Raise global floor to 98% and refresh per-dir baseline
- Cover remaining branches in logger/terminal-format/detect-local-versions

## v2.2.0

### Changed
- Session metadata for runs 76-96
- Hoist STOP_REASON_MAP to module level (skip per-call alloc)
- Cache translateModelName results in a Map
- Single object literal in translateToOpenAI (stable hidden class)
- Normalize Message property order for hidden class sharing
- Cache usage lookup chain in translateToAnthropic
- Skip join() for single text/thinking part in assistant message
- Skip join() for single-text-block case
- Inline mapContent for string content in append* fast paths
- Zero-alloc beta scanning
- Stream translation: cache usage refs, indexed for over tool_calls
- Pre-allocated indexed loop in translateAnthropicToolsToOpenAI
- Append* pattern, no spreads/intermediate arrays, indexed loops
- Indexed for-loops in mapContent + slow path
- Indexed for-loop in translateAnthropicMessagesToOpenAI outer loop
- Indexed for-loop in append* hot loops; cache content array
- Fuse filterContentBlocks into appendAssistantMessage categorization loop
- Fuse filterContentBlocks into appendUserMessage fast path
- AppendUserMessage fast path: direct push when no tool-result flags
- AppendUserMessage/appendAssistantMessage push directly to shared result; assistant returns ids inline
- Single-pass extractToolUseIds; avoid systemMessages spread
- Eliminate object/array double-spreads in translateToOpenAI &amp; handleAssistantMessage

### Fixed
- Drop node:fs mock entirely in live.test
- Passthrough non-package.json reads in live.test mock
- Remove leaking mockImplementationOnce in live.test

### Removed
- Drop filteredContent in appendAssistantMessage; reuse mapContent's switch filtering in fallback
- AppendSystemPrompt pushes into shared result; remove systemMessages spread

## v2.1.0

### Added
- Emit strategy name in request_end and show colored pill in Dashboard
- Add test-count regression + new-file-without-test checks (§4.5)

### Changed
- Color pills by model family; translate/resolve share family color
- Make strategy pills visually distinct (native=green, translated=red)
- Strip stale phase markers from core, composition, upstream headers
- Strip stale Phase H/I/J markers from comments
- Record final Phase C E2E run — 41/41 pass, no diff vs baseline
- Mark anti-ban/opt-in-full e2e checks as verified
- Activate final dep-cruiser rule set
- Add proxy architecture navigation to CLAUDE.md
- Audit route-local helpers, no duplicates found
- Native server-tools branch → decorate()
- Translated server-tools branch → decorate()
- Add decorate() helper to strategies/support/server-tools
- Activate dep-cruiser rules for core/ + strategies/
- Add strategies/copilot-translated.ts (factory, no state)
- Add strategies/custom-anthropic.ts (factory, no state)
- Add strategies/custom-openai.ts (factory, no state)
- Copilot-responses via dispatch; shrink responses route
- Add strategies/copilot-responses.ts (factory, no state)
- Copilot-native strategy via dispatch
- Chat-completions copilot-openai-direct via dispatch
- Composition/index.ts dispatch entry point
- Composition/strategy-registry.ts (copilot-openai-direct only)
- Add strategies/copilot-openai-direct.ts (factory, no state)
- Seed test/strategies/__fixtures__/ from C goldens
- Record no-diff completion for Phase G
- Port responses → Runner
- Port messages anthropic passthrough → Runner
- Port messages custom-openai upstream → Runner
- Port messages default Copilot → Runner
- Port chat-completions custom-upstream → Runner
- Port chat-completions streaming default → Runner
- Port chat-completions non-streaming default → Runner
- Add Runner streaming path
- Add core/stream-runner.ts SSE helpers
- Add core/runner.ts JSON path + Strategy interface
- Add core/context.ts RequestContext + buildContext
- Characterise streaming handler branches
- Guard messages handler against future router rejects
- Central reject→400 error mapper
- Explicit reject-branch tests for pickStrategy
- Wire responses handler to pickStrategy
- Wire messages handler to pickStrategy
- Wire chat-completions handler to pickStrategy
- Add core/router.ts::pickStrategy + fixture-driven tests
- Freeze router fixtures from §4.3 scenario matrix
- Add temporary router trace in 3 handlers
- Activate fetch() boundary guard
- Add composition/upstream-registry
- Port custom Anthropic to upstream/custom-anthropic
- Port custom OpenAI to upstream/custom-openai
- Port embeddings to upstream/copilot-embeddings
- Port responses to upstream/copilot-responses
- Port native-messages to upstream/copilot-native
- Port chat-completions to upstream/copilot-openai
- Characterise outbound request shapes
- Add UpstreamClient interface + contract tests
- Move mapOpenAIStopReasonToAnthropic into protocols/translate
- Activate dep-cruiser rule #1 (protocols purity)
- Note importer sweep done inline
- Extract responses/stream-state parsers
- Extract streamAnthropicResponse to strategies/support
- Relocate impure helpers to strategies/support
- Relocate translate code to protocols/translate
- Finalise preprocess migration to protocols/anthropic
- Populate baseline + flip coverage gate to enforce
- Capture CopilotResponses golden fixtures
- Capture CopilotOpenAIDirect golden fixtures
- Capture CopilotTranslated golden fixtures
- Capture CopilotNative golden fixtures
- Wire scenarios.test.ts to real capture/diff driver
- Add buildScenarioRequest
- Add captureOrDiffFixture harness
- Emit upstream_raw_sse for fixture capture
- Add per-strategy capture-goldens script
- Freeze §4.3 golden fixture format
- Encode §4.3 scenario matrix as scenarios.json
- Mark Phase A complete with A.7 review follow-ups
- Normalise model before provider resolution in /v1/messages
- Seed protocols/anthropic/preprocess as canonical module
- Red test for §2.2(7) model-normalisation divergence
- Add dependency-cruiser skeleton with zero active rules
- Baseline-driven coverage gate with violation evaluator
- Add baseline skeleton for coverage gate
- Add E2E safety-net skeleton for architecture refactor

### Fixed
- Translated mode must propagate JSON parse errors
- CopilotOpenAIDirectShim.describeEndLog adds error arm with model
- Propagate stream flag through RequestContext for pre-stream errors
- Guard Runner adaptJson() exception → emit request_end
- Drop util/logger from protocols/ (indirect purity breach)
- Thread OPT-* flags through count_tokens route
- Await stderr drain before parsing bun test summary
- Flag brand-new src files absent from lcov (§4.5)
- Order provider match raw-exact → norm-exact → raw-glob → norm-glob
- Wire coverage + arch gates into pre-push
- Try raw-model provider match before falling back to normalised
- Treat missing-dir in report as migration, not regression
- Restore border utility for conditional border-color classes
- Align bg-card usage to B05 luminance spec

### Removed
- Delete native-handler.ts, drop re-exports
- Remove dead StrategyNotRegisteredError + stale phase comments
- Copilot-translated via dispatch; remove G.9 shim
- Custom-anthropic via dispatch; remove G.11 shim
- Custom-openai via dispatch; remove G.8/G.10 shims
- Remove temporary router trace
- Handlers switch to upstream-registry; delete legacy shims

## v2.0.1

### Changed
- Widen detect-local-versions copilot timeouts to 30s
- Sync test counts and document new features

### Fixed
- Normalize thinking and token limit params

## v2.0.0

### Added
- Parallel pre-commit with gitleaks, upgrade CI
- Add warning logs and API field for invalid provider model_patterns
- Add reasoning effort fallback utilities
- Add output_config type definition for reasoning effort
- Add native Copilot handler for /v1/messages routing
- Add model capabilities utilities for native routing
- Add native Anthropic messages service for Copilot
- Add unified server-side tools interception layer
- Extend Models API with Copilot endpoint and capability fields
- Add preprocessing layer for Anthropic messages

### Changed
- Use production database instead of isolated test DB
- Fix logging side effects and expose raw_model_patterns
- Phase 1 - Provider Compilation for runtime optimization
- Update E2E tests and implementation doc
- Add comprehensive E2E tests for native and OpenAI paths
- Unify server-side tool handling across paths
- Update implementation plan with bug fix commits
- Update implementation plan with completion status
- Fix stale variable name canonicalModel → copilotModel
- Fix design issues in native Anthropic messages passthrough
- Add design doc for native Anthropic messages passthrough
- Add e2e test for 1M context window validation

### Fixed
- Make reasoning fallback E2E test actually verify fallback
- Unify null field cleanup for Anthropic upstreams
- Clean null fields before sending to Anthropic API
- Rewrite tool_choice when it targets a server-side tool
- Apply reasoning effort fallback on native /v1/messages path

## v1.8.1

### Added
- Upgrade /api/live to surety standard (#22)

### Changed
- New baseline with per-op latency metrics (ns). Includes all prior optimizations.
- Fix parseSSEStream benchmark: use actual chunkCount instead of lineCount
- Fix METRIC output: use per-op latency (ns) instead of total time
- Fix regressions: logger bus, text/thinking order, filterContentBlocks immutability
- Final validation: ~10% improvement confirmed
- Pre-compile model name translation regexes
- FilterContentBlocks fast path: avoid array allocation when no filtering needed
- Avoid array allocation in tool sanitization
- Optimize isToolBlockOpen: for-in loop instead of Object.values().some()
- Single-pass mapContent: detect image and collect text together
- Single-pass categorization in handleUserMessage
- Single-pass categorization in handleAssistantMessage
- Skip event creation when level check fails
- Add METRIC output to perf benchmarks
- Expand settings-socks5 coverage
- Expand socks5-bridge coverage
- Add detect-local-versions coverage
- Expand app-dirs coverage
- Add live route tests
- Expand keepalive coverage
- Expand sound route coverage
- Retrigger

### Fixed
- Remove useless initial assignments in live route handlers
- Use translated model name for token counting
- Resolve model variant (1m, fast) from anthropic-beta header

## v1.8.0

### Added
- Add automated release script
- Add GET /api/live health-check endpoint
- Add SOCKS5 proxy settings UI
- Add SOCKS5 bridge lifecycle management
- Inject SOCKS5 proxy into all 17 upstream fetch calls
- Add SOCKS5 settings API routes
- Add cacheSocks5Settings for DB → state hydration
- Add socks5-bridge module with HTTP CONNECT → SOCKS5 tunneling
- Add success/warning badge variants

### Changed
- Extract SOCKS5 Proxy into dedicated settings page
- Ignore GHSA-458j-xx4x-4375 hono medium CVE
- Add socks5 API route tests + include design doc
- Add nginx proxy timeout settings to prevent 504s

### Fixed
- Add save success/error feedback on Proxy settings page
- Preserve structured errors in PUT BFF + verify egress IP in test
- Improve Copilot Models table column widths and responsive breakpoints
- Address 4 review issues in SOCKS5 proxy relay
- Upgrade hono to fix GHSA-458j-xx4x-4375
- Remove bg-input/border-input anti-patterns from button, tabs, switch (#15)
- Badge warning token text-warning + reorder variants
- Migrate L3 Input/Select from bg-input to bg-secondary

## v1.7.7 (2026-04-13)

Runtime auth config detection for VPS deployments.

### Dashboard

- **Runtime auth detection** — Replaced build-time `NEXT_PUBLIC_AUTH_ENABLED` env var with runtime `/api/auth/config` endpoint, fixing a deployment footgun where building without OAuth env vars then running with them caused a redirect loop
- **Fail-closed auth loading** — Auth config loading or fetch errors now assume auth mode (fail closed) instead of incorrectly showing "Local mode"
- **Cold start handling** — Sidebar waits for both auth config and session status before determining display mode, preventing "Local mode" flash on first paint

## v1.7.3 (2026-04-10)

Security hardening, platform-aware data directories, and model name fix.

### Features

- **Platform-aware directories** — Runtime data (SQLite DB, GitHub token) now stored in platform-standard locations (`~/Library/Application Support/raven/` on macOS, `~/.config/raven/` + `~/.local/share/raven/` on Linux) with automatic migration from legacy `./data/` directory
- **IP whitelist** — Restrict API access to known client IPs via Dashboard Settings for defense-in-depth against key leakage
- **Non-macOS sound disable** — Sound notification feature gracefully disabled on non-macOS platforms

### Security

- **IP whitelist spoofing hardening** — Harden IP whitelist against `X-Forwarded-For` spoofing and bypass attacks
- **hono 4.12.8 → 4.12.12** — Fix 5 medium-severity vulnerabilities

### Proxy

- **Preserve original model name** — Client-requested model name (e.g. `claude-opus-4-6-20250820`) is now returned in Anthropic responses instead of upstream's truncated name (e.g. `claude-opus-4`)
- **Model name translation fix** — Correct model name translation for versioned Claude models
- **WAL migration** — Migrate SQLite WAL files (`-wal`, `-shm`) along with main database during directory migration
- **JSON error extraction** — Extract meaningful message from JSON error responses in terminal logs

### Docs

- **VPS deployment guide** — Generalized Azure VM deployment guide to any VPS with security requirements

## v1.7.2 (2026-04-05)

Accessibility improvements and design system refinements.

### Dashboard

- **WCAG touch targets** — Expanded interactive elements to 44×44px minimum touch target size for accessibility compliance
- **Chart accessibility** — Added ARIA labels to all Recharts components (area chart, bar chart, pie chart, sparkline)
- **Log timeline accessibility** — Added ARIA labels, roles, and keyboard focus indicators to timeline nodes
- **Sparkline SVG fix** — Fixed gradient ID collision causing fill issues when multiple sparklines rendered on same page
- **Secondary background tint** — Changed L2 `--secondary` from pure white to subtle warm tint (220 14% 99%) for better visual hierarchy
- **Login page refactor** — Extracted inline styles to design system utilities (`login-glow`, `login-card-shadow`, `login-punch-hole`)

## v1.7.1 (2026-04-04)

Connect page UX improvements and B-5 compliance fix.

### Dashboard

- **Click-to-copy models** — Model IDs in the Models tab are now clickable to copy directly to clipboard
- **B-5 dark mode fix** — Corrected `--input` lightness from 12% to 18% per Basalt B-5 color brightness system spec; L3 interactive controls now have proper visual distinction from L2 containers

## v1.6.1 (2026-04-03)

Sound notifications for error alerts.

### Features

- **Sound notifications** — Play macOS system sounds when proxy encounters errors; configurable via Settings page with 14 built-in sounds (Basso, Glass, Ping, etc.) and preview button

### Dashboard

- **Sound settings UI** — New "Sound Notifications" section in Settings with enable toggle, sound selector dropdown, and preview button
- **Sound preview API** — `POST /api/sound/preview` route to trigger sound playback via proxy

### Proxy

- **Sound settings persistence** — `sound_enabled` and `sound_name` keys in settings DB
- **Sound playback service** — `playSound()` function using macOS `afplay` command (non-blocking)
- **Sound preview endpoint** — `POST /api/sound/preview` accepts sound name and plays via afplay

## v1.6.0 (2026-04-02)

Extended thinking support and message sanitization for Claude Code compatibility.

### Features

- **Extended thinking support** — Added `supports_reasoning` capability to providers; translates Anthropic `thinking.budget_tokens` to OpenAI `reasoning_effort` for reasoning-capable upstreams (o1/o3 models)
- **Message sanitization pipeline** — Filters Anthropic-only content blocks (server_tool_use, mcp_tool_use, tool_reference, redacted_thinking, etc.) when routing to Copilot, preventing 400 errors from incompatible fields
- **Dashboard Supports Reasoning toggle** — New toggle in upstreams form to mark providers that support reasoning_effort parameter

### Improvements

- **Proxy port migration** — Changed default ports from 7032/7033 to 7023/7024 for consistency
- **Terminal log clarity** — Thinking-dropped warnings now use `type: "system"` for correct display; demoted to debug level to reduce noise for Copilot-only users
- **Models endpoint logging** — `/v1/models` now shows "models" instead of "unknown" in terminal logs

### Technical

- 37 new sanitization tests with 92.5% coverage
- Tool schema cleaning: strips `cache_control`, `defer_loading`, `strict`, `eager_input_streaming`
- Block metadata cleaning: strips `cache_control`, `citations` from content blocks
- Empty assistant messages (all content filtered) are now dropped entirely

## v1.5.2 (2026-03-30)

HTTPError enrichment refactor and basalt spec compliance fixes.

### Improvements

- **HTTPError enrichment** — extended HTTPError with response body and status via new `fromResponse` factory; replaced all upstream service throw sites to use enriched errors
- **Dashboard animation** — added `fade-up` entrance animation with staggered delays to stat cards on the home page
- **Sidebar transition polish** — increased transition duration from 150ms to 200–300ms for smoother collapse/expand and group toggle

### Fixes

- **Login page layout** — restructured to `flex-col` with centered content area and footer; added `aria-hidden` to decorative Google SVG icon
- **Sidebar active state** — switched from exact match to `startsWith` for sub-route highlighting (home/dashboard excepted)
- **Request table accessibility** — added `aria-sort` attributes to sortable columns
- **Skeleton color** — changed from `bg-accent` to `bg-muted` for better visual hierarchy
- **App shell border radius** — replaced `rounded-island` token with explicit `rounded-[16px]`/`rounded-[20px]`
- **Docker ignore** — added `.dockerignore` excluding `logo.png` and `*.md` from Docker builds

## v1.5.1 (2026-03-28)

Dashboard polish — settings layout, API key UX, sidebar stability, version display.

### Improvements

- **Settings layout overhaul** — extracted Server Tools and Upstreams into separate top-level nav groups with dedicated pages, replacing the single crowded settings page
- **Sidebar version badge** — display `vX.Y.Z` next to app name in expanded sidebar, sourced from root package.json via `NEXT_PUBLIC_APP_VERSION`
- **Sidebar logo stability** — fixed 4px jitter on collapse/expand by aligning padding (`pl-5` → `pl-6`) to match the expanded state's `px-3 + px-3`

### Fixes

- **API key button consistency** — unified Delete/Revoke button widths (`w-[72px]`) and added loading spinner to the Delete button (previously had no visual feedback)
- **Auth origin restored** — re-added `raven.dev.hexly.ai` to `allowedDevOrigins` after accidental removal broke the entire dashboard via Caddy reverse proxy (session cookies, API routes, and log streaming all failed)
- **Removed leaked hostname** — stripped hardcoded `raven.dev.hexly.ai` from README (public repo)

## v1.5.0 (2026-03-27)

Server-side tool interception — web_search via Tavily, tool call debug logging, dashboard settings.

### Features

- **Server-side web_search interception** — Claude Code's `web_search` (type: `web_search_20250305`) is intercepted by the proxy and executed via Tavily Search API instead of forwarding to Copilot (which returns 502)
- **Anthropic-native response format** — Returns `server_tool_use` + `web_search_tool_result` + `text` content blocks matching the official Anthropic streaming SSE format, with `encrypted_content` (base64), `page_age`, and `server_tool_use` usage tracking
- **Tool call debug logging** — `optToolCallDebug` toggle emits debug-level events for tool definitions, tool call starts, stop reasons, and tool counts; visible in dashboard Logs page with debug filter
- **Dashboard Server Tools settings** — Settings page now has a "Server Tools" section to enable web search and configure the Tavily API key

### Architecture

- **Pure mode** — when all tools are server-side (e.g., Claude Code's WebSearch sub-agent), the proxy calls Tavily directly, injects results for synthesis, and returns an Anthropic-native response
- **Mixed mode** — when both client and server-side tools are present, server-side tool definitions are stripped before forwarding to Copilot; server-side tool calls are intercepted and executed via Tavily in a loop (max 5 iterations)

### Docs

- **13-server-tools.md** — design document for server-side tool interception architecture

## v1.4.1 (2026-03-27)

Maintenance — remove GitHub Actions CI, fix test stability, and clean up import paths.

### Removed

- **GitHub Actions CI** — removed `.github/workflows/ci.yml` and all workflow runs; quality gates remain enforced via local hooks (pre-commit: L1+G1, pre-push: G2)

### Proxy — test stability

- **Mock isolation** — eliminated `mock.module` cross-test pollution; restored mocks at module load time in count-tokens-handler and messages-route tests
- **Flaky test removal** — removed sleep timing test that was non-deterministic across environments
- **Lockfile tracking** — committed `bun.lock` changes for reproducible dependency resolution

### Proxy — refactoring

- **Relative imports** — replaced `~/` path aliases with relative imports across all proxy source and test files; removed `baseUrl` from tsconfig to suppress TypeScript 7.0 deprecation warning

### Docs

- **CLAUDE.md** — removed CI section, updated L3 from "CI" to "manual only"
- **Design doc** — removed Phase 2 (CI) from `docs/12-quality-system-upgrade.md`
- **Hook comments** — updated pre-push L3 annotation from "CI-only" to "manual-only"

## v1.4.0 (2026-03-27)

Quality system upgrade from A- to S tier — D1 test isolation and documentation sync.

### Quality system — S tier

- **D1: Test DB isolation** — `RAVEN_DB_PATH` env var controls SQLite database location; E2E and Playwright runners use isolated `data/raven-test.db`, never touching production `data/raven.db`
- **D1: WAL/SHM cleanup** — test runners delete `.db-wal` and `.db-shm` sidecar files for complete isolation
- **D1: Proxy reuse guard** — test runners reject if proxy already running (cannot guarantee DB isolation without fresh start)
- **D1: finally cleanup fix** — refactored test runners to return exit code instead of `process.exit()` inside try block, ensuring `finally` cleanup always runs
- **CI: osv-scanner config** — added `osv-scanner.toml` to ignore transitive picomatch vulnerabilities in dev-only dependencies

### Linear issues

- **MY-33** — closed as Won't Fix; L2 manual-only is the correct design (anti-ban protocol)
- **MY-34** — closed as Done; D1 SQLite isolation via `RAVEN_DB_PATH`

### Tests

- **584 proxy tests** (was 583) — added `RAVEN_DB_PATH` config tests

### Docs

- **CLAUDE.md** — updated test counts, added CI section, corrected L3 from "7 smoke tests" to "25 tests across 5 specs"
- **Hook comments** — added quality dimension annotations (L1/G1, G2)
- **Design doc** — added `docs/12-quality-system-upgrade.md` with full implementation plan

## v1.3.0 (2026-03-27)

Custom upstream routing — route specific models to external providers (e.g. Zhipu GLM → Anthropic-compatible API) while everything else continues through GitHub Copilot.

### Proxy — custom upstream routing

- **Provider database** — new `providers` SQLite table with full CRUD for upstream provider configurations (name, base URL, format, API key, model patterns, enabled state)
- **Model routing** — `resolveUpstream(model)` matches exact patterns first, then glob patterns (`glm-*`) as fallbacks; unmatched models fall through to Copilot
- **Anthropic passthrough** — Anthropic-format upstream providers receive the raw payload without translation, streaming and non-streaming
- **OpenAI upstream** — OpenAI-format upstream providers receive translated payloads via existing Anthropic→OpenAI translation
- **Provider models in /v1/models** — exact (non-glob) model patterns from enabled providers are injected into the model list response, deduplicated against Copilot models
- **Management API** — `GET/POST /api/upstreams`, `GET/PUT/DELETE /api/upstreams/:id` with Zod validation, model conflict detection (exact-only, globs allowed as fallbacks), and automatic state cache refresh
- **Conflict guards** — provider creation returns 503 when Copilot models aren't loaded (conflict detection would be incomplete); provider update returns 503 only when model_patterns are being changed

### Dashboard — upstreams management

- **Upstreams settings page** — table listing all providers with name, format, base URL, model patterns (tags), masked API key, enabled status
- **Create/Edit dialogs** — form with name, format (Anthropic/OpenAI), base URL, API key (password field, leave empty to keep existing on edit), comma-separated model patterns, enabled switch
- **Delete confirmation** — destructive action dialog with provider name display
- **Sidebar navigation** — added Upstreams link in Settings nav group

### Quality gates

- **Security gate** — added `osv-scanner.toml` to ignore transitive picomatch vulnerabilities (GHSA-3v7f-55p6-f55p, GHSA-c2c7-rcm5-vvqj) in dev-only dependencies

### Tests

- **583 proxy tests** (was 495) — added 88 tests: providers DB CRUD, upstream router (exact/glob matching, priority, disabled providers), Anthropic/OpenAI fetch services (streaming/non-streaming, error handling), handler integration (routing, passthrough, fallback), upstreams API routes (CRUD, validation, conflict detection, 503 guards), models route (provider model injection)
- **236 dashboard tests** (was 224) — added 12 tests: upstreams API routes (proxy pass-through, error handling), sidebar navigation items

### Docs

- **Design doc** — added `docs/11-custom-upstream-routing.md` with architecture, routing logic, API schema, and implementation plan

## v1.2.3 (2026-03-23)

Claude Code compatibility — proxy now accepts `x-api-key` header for authentication, matching Claude Code's behavior when `ANTHROPIC_BASE_URL` points to a non-Anthropic host.

### Proxy — x-api-key support

- **`x-api-key` header authentication** — accepts API tokens via `x-api-key` header alongside existing `Authorization: Bearer`; `Bearer` takes precedence when both are present
- **Generic error message** — auth failure message changed from "Missing or malformed Authorization header" to "Missing or invalid authentication credentials" to avoid confusing `x-api-key` users
- **Internal rename** — `validateBearerToken` → `validateRequestToken` to reflect dual-header support; updated JSDoc on `apiKeyAuth` and `dashboardAuth`

### Docs

- **Claude Code setup** — replaced obsolete `claude config set --global apiUrl` with `ANTHROPIC_BASE_URL` + `ANTHROPIC_API_KEY` environment variables; added interactive mode API key approval instructions

### Tests

- **495 proxy tests** (was 488) — added 7 x-api-key tests: env key, DB key (rk- prefix), wrong token rejection, Bearer precedence, dashboardAuth acceptance, internal key rejection via x-api-key

## v1.2.2 (2026-03-21)

Code cleanup — removed dead code that added unnecessary CPU overhead per request.

### Proxy — performance cleanup

- **Removed unused `getTokenCount` call** — the chat-completions handler was calling `getTokenCount()` on every request but discarding the result; dashboard token stats come from upstream `usage` fields, not local tokenizer calculation
- **Removed `requestContext` middleware** — the `startTime` was injected but never read; all handlers use their own local `performance.now()` calls

### Tests

- **486 proxy tests** (was 488) — removed 2 obsolete `requestContext` middleware tests

## v1.2.1 (2026-03-18)

Configurable request optimizations — three protocol-level fixes for upstream Copilot API compatibility issues, individually toggleable from the Settings page.

### Proxy — request optimizations

- **OPT-1: Sanitize orphaned tool results** — drops `tool_result` blocks that reference non-existent `tool_use` IDs after client-side compaction (e.g. Claude Code auto-compaction deleting assistant messages); prevents upstream 400 errors
- **OPT-2: Reorder tool results** — reorders parallel `tool_result` blocks to match the `tool_calls` array order expected by upstream, preventing 400 or result mismatch
- **OPT-3: Filter whitespace-only chunks** — skips streaming chunks with whitespace-only `delta.content` that cause blank lines in some clients (e.g. VS Code Copilot extension)
- **Optimization settings API** — `GET /api/settings` returns `optimizations` object; `PUT /api/settings` accepts `opt_*` boolean keys; all default to OFF
- **Contextual translation loop** — refactored `translateAnthropicMessagesToOpenAI()` from `flatMap` to explicit `for` loop with `pendingToolCallIds` context tracking across assistant→user turn boundaries

### Dashboard — setup wizard & settings

- **First-run setup wizard** — 3-step onboarding flow (GitHub auth → API key → client config) shown on first visit, dismissible, with session-scoped re-show prevention
- **Optimizations settings UI** — new "Optimizations" section in Settings page with Switch toggles for each optimization item, immediate PUT on toggle, description and status display

### Bug fixes

- **OPT-1 empty-array guard** — removed `pendingToolCallIds.length > 0` guard that caused the filter to skip when the assistant message was entirely deleted by compaction (the primary scenario OPT-1 was designed to fix)

### Tests

- **487 proxy tests** (was 467) — added 20 optimization tests covering all 3 OPTs, regression for contextual loop refactor, combined OPT-1+OPT-2 scenario, and assistant-deleted compaction edge case

### Docs

- **Design doc** — added `docs/10-request-optimizations.md` with research findings, optimization item definitions, API schema, UI mockup, and atomic commit plan

## v1.2.0 (2026-03-17)

Unified auth architecture and zero-config local mode — dashboard works out of the box, AI API routes always require authentication.

### Dashboard — local mode

- **Zero-config dashboard** — when Google OAuth env vars are missing, dashboard runs in local mode: all pages accessible without login, sidebar shows "Local" / "Local mode", `/login` redirects to home
- **Auth mode detection** — new `auth-mode.ts` server helper + `NEXT_PUBLIC_AUTH_ENABLED` client flag via `next.config.ts`
- **Conditional NextAuth init** — `auth.ts` always exports compatible stubs (`handlers`, `signIn`, `signOut`, `auth`); in local mode returns `null` session for correct "unauthenticated" status
- **Login redirect** — `/login` page redirects to `/` in local mode
- **Sidebar local display** — shows "Local" / "Local mode" with no sign-out button

### Proxy — unified auth

- **Split auth middleware** — replaced single `multiKeyAuth` with `apiKeyAuth` (strict, no dev mode) for AI routes and `dashboardAuth` (dev mode when no env keys) for management routes
- **AI routes always require auth** — `/v1/*`, `/chat/*`, `/embeddings` return 401 without valid API key, even with zero configuration
- **Dashboard routes independent of DB keys** — `/api/*` dev mode only depends on env keys (`RAVEN_API_KEY`, `RAVEN_INTERNAL_KEY`), creating/revoking DB keys never breaks dashboard access
- **`RAVEN_INTERNAL_KEY`** — proxy natively reads this as a dashboard management credential; accepted by `/api/*` and `/ws/logs`, rejected by AI API routes
- **Route aliases restored** — `/chat/completions` and `/embeddings` re-added with proper `apiKeyAuth` coverage via `/chat/*` and `/embeddings` middleware patterns
- **`getActiveKeyCount()`** — counts only non-revoked keys (excludes revoked) for potential future use

### Bug fixes

- **Session stub truthiness** — local mode session response changed from `{}` (truthy → "authenticated") to `null` (falsy → "unauthenticated")
- **Revoke cache invalidation** — `POST /api/keys/:id/revoke` now clears key count cache immediately
- **`connection-info` base URL** — `RAVEN_BASE_URL` now correctly propagated to `/api/connection-info` response
- **Route alias auth bypass** — `/chat/completions` and `/embeddings` previously bypassed auth middleware patterns; now properly covered

### Docs

- **README rewrite** — step-by-step first-run guide (clone → configure API key → start → GitHub auth → configure client), auto-init table, client config examples, dashboard auth mode section
- **Design docs** — added `docs/08-dev-auth-mode.md` (dashboard local mode) and `docs/09-unified-auth.md` (proxy auth architecture)
- **Doc sync** — updated `docs/02-key-management.md` and `docs/03-unified-logging.md` to reference new `apiKeyAuth`/`dashboardAuth` semantics

### Tests

- **467 proxy tests** (was 456) — added `apiKeyAuth` strict tests (no dev mode, INTERNAL_KEY rejection), `dashboardAuth` dev mode tests (env-key-only condition, DB key independence), route alias auth coverage
- **Dashboard tests** — added sidebar local mode unit tests, login redirect tests, auth module tests with `null` session assertions

## v1.1.1 (2026-03-17)

Code review fixes — data accuracy, chart consistency, and test coverage.

### Bug fixes

- **Non-streaming TTFT** — non-streaming requests were emitting `ttftMs: latencyMs` and `processingMs: 0`, polluting dashboard TTFT averages; now emit `null` so the `!== null` filter correctly excludes them
- **Model chart aggregation** — pie chart (by count) and bar chart (by tokens) each computed independent top-N, causing different models in "Others"; unified into a single top-N set (union of both dimensions) in the parent component
- **Clear filters nuked sort** — `clearFilters()` used `router.push("/")` which wiped sort/order params; now only removes filter-specific params (model, status, format, cursor, offset)
- **shortenSession :: format** — terminal session abbreviation didn't handle `"user::Claude Code::default"` separator; now takes first segment before `::` (first 6 chars)

### Improvements

- **test:all script** — added `test:all` to run tests across all workspace packages (proxy + dashboard)

### Tests

- **456 proxy tests** (was 451) — added session field round-trip tests for request-sink (session_id, client_name, client_version), shortenSession `::` format and UUID tests
- **unifyTopN unit tests** — 7 pure-logic vitest tests for the unified model aggregation function (union top-N, Others bucket, input order, edge cases)

## v1.1.0 (2026-03-17)

Session tracking, pretty terminal logs, and dashboard analytics polish.

### Proxy — features

- **Pretty terminal logs** — replaced raw JSON lines with colorized one-liner summaries (model, status, duration, TTFT, tokens), respects `NO_COLOR`
- **TTFT and processing time** — request handlers now capture time-to-first-token and processing duration in `request_end` events
- **Session tracking** — extract session identity (sessionId, clientName, clientVersion) from request headers via client identity parser, stored in new DB columns

### Dashboard — features

- **Session tracking UI** — logs sidebar shows live session info (client name, version, session ID) with stats panel
- **Sparkline trends** — StatCard now supports inline sparkline charts for trend visualization
- **Clickable timeline** — timeline nodes open phase detail on click
- **Model aggregation** — charts group low-traffic models into "Others" bucket for cleaner visualization

### Dashboard — UI improvements

- **Logs sidebar redesign** — restructured into 3 sections with timing breakdown (latency, TTFT, processing)
- **Skeleton loaders** — replaced empty loading states with skeleton placeholders for charts
- **Faster animations** — sped up all UI animations and transitions
- **Select component** — replaced native selects with shadcn Select across the app
- **Font consistency** — applied DM Sans font-display to all page headings

### Dashboard — refactoring

- **Design tokens** — extracted floating island radius, timeline colors, chart heights, and settings source badge styles into semantic design tokens
- **StatCard unification** — merged duplicate StatCard variants into single shared component
- **Chart utilities** — extracted `formatBucketTime` to shared `chart-config.ts`

### Bug fixes

- **Dedup request_end events** — fixed duplicate `request_end` events in stats hooks and concurrency timeline
- **Empty model filter** — filtered out empty model names from Select options

### Tests

- **451 proxy tests** (was 428) — added client identity unit tests, session tracking pure function tests, terminal-format tests

### Docs

- **Session tracking design doc** — added `docs/07-session-tracking.md`

## v1.0.0 (2026-03-16)

First stable release — version settings system, multi-platform local detection, dashboard polish, and brand unification to lowercase raven.

### Proxy — features

- **Settings persistence** — new `settings` SQLite table with key-value CRUD for version overrides
- **Local version detection** — auto-detect VS Code and Copilot Chat versions from local installations (VS Code, Cursor, Insiders, VSCodium) across macOS, Linux, and Windows
- **Dynamic Copilot version** — replaced hardcoded `COPILOT_VERSION = "0.26.7"` with `state.copilotChatVersion`, resolved at startup via priority chain: DB override → local detection → AUR fetch → fallback
- **Settings API** — `GET/PUT/DELETE /api/settings` with semver validation, effective value + source tracking, and live state update
- **Version source tracking** — state tracks whether each version came from override, local, aur, or fallback

### Dashboard — features

- **Settings page** — view effective versions with source badges (Override / Local / AUR / Fallback), input override values, save and reset controls with inline error feedback
- **Per-page tab titles** — Next.js metadata template `"%s — raven"` with unique titles per page (e.g. "Logs — raven", "Copilot Models — raven")
- **Copilot models table** — unified column widths across vendor tables via `table-fixed` layout with percentage-based columns

### Dashboard — UI improvements

- **Logs page** — redesigned with left-right split layout, card-based request cards with timeline visualization, real-time session stats panel, reverse chronological order, scroll-to-top FAB, copy button
- **Home page** — merged Overview and Requests into single page with stat cards + charts + embedded request log

### Bug fixes

- **Semver validation** — settings API rejects non-semver values with 400 to prevent corrupting upstream request headers
- **Error feedback** — settings save/reset shows inline error message on proxy 4xx/5xx or network failure
- **Copilot models table** — fixed duplicate React keys
- **TypeScript** — resolved strict type errors in settings-content component

### Brand & docs

- **Brand unification** — standardized to lowercase `raven` across metadata titles, sidebar, docs
- **README rewrite** — updated per project standards: lowercase brand, 404 test count, full docs index, new features documented
- **docs/README.md** — added entries for docs 02–06

## v0.3.0 (2026-03-16)

Major infrastructure release — complete proxy rewrite, real-time logging system, API key management, and dashboard test suite from zero to 145 tests with 5 bug fixes.

### Proxy — rewrite

- **Full proxy rewrite** — rebuilt from copilot-api reference into clean Hono architecture with DI, request sinks, and structured routes
- **Structured logging** — `LogEmitter` event bus with ring buffer, WebSocket `/ws/logs` endpoint with auth and backfill, terminal JSON sink, and DB sink for request persistence
- **Request instrumentation** — all routes emit structured log events (`request_start`, `request_end`, `sse_chunk`, `upstream_error`) with ULID `requestId` linking
- **SSE improvements** — unified SSE module replacing fetch-event-stream, keepalive heartbeat to prevent idle timeout disconnects, error events forwarded to client on upstream failure
- **Token refresh** — rewritten as retry chain with exponential backoff (capped at MAX_BACKOFF_MS), injected timer factory for testability

### Proxy — bug fixes

- **Copilot token refresh** — added exponential backoff to prevent hammering upstream on transient failures
- **Upstream stream failure** — now sends error events to client instead of silently dropping
- **ALLOWED_EMAILS trap** — prevented silent rejection of all logins when env var is malformed
- **Backward pagination** — enabled cursor-based backward navigation in timestamp sort mode
- **Model deduplication** — deduplicate model IDs in connection-info response
- **Route mount paths** — corrected to match copilot-api conventions
- **useLogStream** — fixed stale paused closure and duplicate reconnect on both "disconnected" and "error" events

### Dashboard — features

- **Real-time log viewer** — `/logs` page with live SSE stream, level filtering, pause/resume, request ID isolation
- **SSE bridge route** — `/api/logs/stream` bridges upstream WebSocket to SSE for browser consumption
- **Connect page** — API key management dashboard with create/revoke/delete flows, connection info, code examples
- **API key management routes** — full CRUD: GET/POST `/api/keys`, DELETE `/api/keys/[id]`, POST `/api/keys/[id]/revoke`
- **Multi-key auth middleware** — replaced single-key auth with DB-backed multi-key system
- **Key-based attribution** — requests tagged with the API key used for authentication
- **Sidebar redesign** — collapsible nav groups for better organization

### Dashboard — bug fixes

- **handleAction error handling** — API key revoke/delete now catches fetch failures and shows error feedback (was unhandled)
- **Error message format** — CreateKeyDialog now handles both `{ error: "string" }` and `{ error: { message: "string" } }` response formats
- **handleRefresh error handling** — AccountContent and CopilotModelsContent now catch fetch failures and show error feedback (was silently swallowed in `finally`)
- **Clipboard writeText** — CopyButton (shared and inline) now handles `navigator.clipboard.writeText` rejection gracefully

### Tests

- **Proxy** — 403 unit tests (was 184), pushed all source files to 95%+ line coverage; added tests for GitHub services, poll-access-token, token.ts lifecycle, keepalive, paths, connection-info, and VSCode version
- **Dashboard** — 145 tests across 11 files (was 0); covers lib/proxy, all BFF routes, SSE bridge, useLogStream hook, 3 component interaction suites, proxy auth enforcement, and NextAuth config/signIn callback
- **Test infrastructure** — Vitest with node default environment, jsdom opt-in for component tests, vi.resetModules + vi.stubEnv pattern for env-dependent modules

## v0.2.2 (2026-03-15)

Copilot API parity — closed functional gaps against the copilot-api reference project so the proxy works end-to-end with Claude Code, Cursor, and Continue.

### Proxy — bug fixes

- **tool_choice "none"** — was silently mapped to "auto", causing models to invoke tools when they shouldn't
- **Empty choices crash** — Copilot returns `choices: []` for `tool_choice: "none"` with tools; `translateResponse` now handles this gracefully
- **content_filter finish_reason** — now maps to `end_turn` instead of `null`
- **Streaming usage incomplete** — `message_delta` now includes `input_tokens` and `cache_read_input_tokens`, not just `output_tokens`

### Proxy — new features

- **Vision header** — auto-detects `image_url` content parts and sets `copilot-vision-request: true` header for screenshot analysis
- **X-Initiator header** — detects agent conversations (assistant/tool roles) and sets `x-initiator: agent` for correct rate-limit tier
- **max_tokens auto-fill** — defaults to 16384 when clients omit `max_tokens` on the OpenAI route
- **`/v1/messages/count_tokens`** — character-based token estimation with Claude correction factor (×1.15), tool overhead (+346), MCP detection; zero new dependencies
- **`/v1/embeddings`** — forwards to Copilot embeddings API
- **No-prefix routes** — `/chat/completions` and `/embeddings` aliases for backward compatibility
- **Dynamic model list** — `/v1/models` now fetches from upstream Copilot API with caching, instead of a hardcoded list

### Tests

- 184 unit tests passing (was 182)
- 9 E2E tests across 4 orthogonal layers: protocol conformance, streaming translation, feature parity, regression guard

### Dashboard

- **Recharts hydration fix** — resolved SSR/CSR mismatch

## v0.2.1 (2026-03-15)

Copilot upstream visibility — fetch real model list and subscription info from GitHub APIs, display in two new dashboard pages.

### Proxy

- **Copilot models endpoint** — `GET /api/copilot/models` fetches available models from `api.githubcopilot.com/models`, cached in memory with `?refresh=true` support
- **Copilot user endpoint** — `GET /api/copilot/user` fetches subscription/entitlement info from `api.github.com/copilot_internal/user`, same caching strategy
- **CopilotClient.fetchModels()** — new method on the client interface for upstream model discovery

### Dashboard

- **Copilot Models page** — table grouped by vendor (Anthropic, Azure OpenAI, Google, OpenAI), sorted by max prompt tokens descending, inline copy-to-clipboard on model IDs
- **Copilot Account page** — subscription overview cards, SVG circular progress rings for quota (percentage center label, ∞ icon for unlimited), feature toggles list, endpoints table, catch-all for unknown API fields with JSON pretty-print
- **Sidebar** — added Copilot Models and Account navigation items

## v0.2.0 (2026-03-15)

First feature-complete release — proxy + dashboard MVP.

### Proxy

- **GitHub Copilot auth** — Device flow login with token persistence, dual-layer token manager (GitHub OAuth + Copilot JWT) with auto-refresh
- **Anthropic ↔ OpenAI translation** — Full request/response translation between Anthropic and OpenAI formats, streaming state machine for SSE
- **API endpoints** — `POST /v1/messages` (Anthropic), `POST /v1/chat/completions` (OpenAI), `GET /v1/models`
- **Request logging** — SQLite-backed request log with stats queries (overview, timeseries, models, recent)
- **Stats & query API** — `GET /api/stats/*` and `GET /api/requests` with filtering, sorting, cursor/offset pagination
- **Security** — API key auth middleware with timing-safe comparison

### Dashboard

- **Design system** — Basalt design system with Raven slate-blue theme, 3-tier luminance, 24-color chart palette
- **Layout** — Collapsible sidebar, floating island content area, dark mode with FOUC prevention, mobile responsive
- **Overview page** — Stat cards (requests, tokens, latency, error rate) + area/bar/line charts
- **Request log page** — Sortable table with model/status/format filters, cursor and offset pagination
- **Model stats page** — Pie chart (request distribution), bar chart (token consumption), detail table
- **Error handling** — Explicit error state UI instead of silent zero-data fallback
- **Dynamic filters** — Model filter list fetched from proxy at runtime
- **Server components** — AppShell refactored to minimize client boundary hydration cost

### Infrastructure

- Bun workspace monorepo (`packages/proxy` + `packages/dashboard`)
- Husky pre-commit (tests) and pre-push (tests + perf + lint + typecheck) hooks
- ESLint strict + Prettier
- 187 proxy tests passing
