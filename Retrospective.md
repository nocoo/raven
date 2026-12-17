# Retrospective

Accident narratives and original lessons. Historical instructions below describe their time; the current handbook and its local-isolation contract take precedence.

## 2026-12-18: Unconstrained flex rows and missing shrink guards overlapped secondary TUI tabs

Checking only `OverviewView` at `140x42` missed identical Yoga layout collapses across the remaining TUI tabs inside the `136x33` inner viewport: `CopilotView` crushed its top hero when the model catalog expanded—drawing `[Chat:ON] [MCP:ON] [Ignore:ON]` over `premium_interactions` with underlying `n` glyphs bleeding through `gap={1}`—while `ConnectView` (keys), `AnalyticsView` (requests/keys), `LogsView`, and `SettingsView` either crushed table headers to height 0, wrapped URLs and log IDs across rows, or clipped right-pane Braille charts due to missing `flexShrink={0}` on headers/hero rows, missing `minHeight={0}` on scroll wrappers, and missing `flexBasis={0}` + `minWidth={0}` on split panes. Every secondary view now enforces `flexShrink={0}` on fixed bands, `minHeight={0}` on expandable scroll containers, `flexBasis={0}` + `minWidth={0}` on split panes, single-line `<text>` feature pills without transparent gaps, and `136x33` `testRender` regression checks across all tabs.

## 2026-12-17: Bun filter stripped TTY and OpenTUI borders/flexShrink clipped TUI layout

Root `package.json` invoked `dev:proxy`, `start:proxy`, and `tui` through `bun run --filter`. Bun's `--filter` runner always pipes child stdio behind a multiplexer (`│ ...` / `└─ Running...`), setting `process.stdout.isTTY` and `process.stdin.isTTY` to `undefined` so interactive `bun run start:proxy` stayed in plain log mode and `bun run tui` exited with `raven tui requires an interactive TTY terminal.`. Single-package interactive scripts must use `bun run --cwd <dir> <script>` (with `--cwd` after `run` so Bun forwards flags such as `--help` and `--no-tui`) and be verified inside a real PTY, while dual-process `dev`/`start` (`--filter '*'`) stays multiplexed. Standalone `@raven/tui` also assumed `RAVEN_INTERNAL_KEY` was exported in the shell or located in `packages/tui/.env.local`, whereas existing configurations store it in `packages/proxy/.env.local` and `packages/dashboard/.env.local`; an allowlisted `.env.local` fallback (`RAVEN_INTERNAL_KEY`, `RAVEN_PROXY_URL`, `RAVEN_PORT`) now resolves sibling env files without overriding explicit env vars or loading unrelated secrets.

Inspecting a `140x42` OpenTUI `captureCharFrame()` snapshot also exposed three renderer behaviors missed by substring-only checks at `180x55`: `BoxRenderable` enables all four borders whenever `border={false}` is passed alongside `borderStyle` or `borderColor` (which framed the fourth `BigKpiStrip` cell), unsized `<box>` children default to `flexShrink: 1` (crushing `TopBar` tabs, `FooterBar` borders, and host/strip rows), and bordered `ChipButton`s consumed extra rows. Tests and layout verification now assert unbroken rendering at `140x42` and inspect full rendered frames.

## 2026-11-14: A task PATH with spaces broke an env argument

The first authorized push attempt passed `PATH=/tmp/raven-node-v26.13.1/bin:$PATH` as an unquoted argument to env. Cindy's task-bin path contains Application Support, so shell word splitting made env try to execute the remaining path fragment. It exited 127 before Git or hooks started; no push occurred. Quote the entire env assignment as `"PATH=/tmp/raven-node-v26.13.1/bin:$PATH"` when forwarding the task-local runtime through direnv, preserving the normal hook path.

## 2026-11-14: Whole-landmark text and shared rail state misled UI checks

The full UI runner compared the entire breadcrumb landmark with the expected group, but the desktop contract includes a Home link before that group. A real immutable 5ef97da/Basalt 3.3.1 diagnostic at desktop/mobile widths confirmed the existing shape, matching published Breadcrumbs semantics and the unit tests. Target the terminal aria-current node for the unchanged group assertion; separately require the desktop Home destination and its absence in the compact mobile trail. Do not remove the Home ancestor or change expected group strings to accommodate a locator mistake.

The next reached failure came from leaving the sidebar collapsed after its geometry case while later pages assumed an expanded rail. Restore and verify the expanded state at that case's end without removing collapsed assertions. The full isolated production UI runner then passed all 27 checkpoints, including both themes and every existing viewport/navigation case. Keep each shared browser scenario's stated starting state intact.

## 2026-11-14: Persisted sidebar state changed the first hydration tree

The sidebar preference hook used an SSR default of expanded but read localStorage in the first client state initializer. A saved collapsed preference changed the initial navigation from grouped rows to flat icon rows, producing React hydration error #418 on desktop and mobile full loads. Restore the preference in an effect after the matching initial render; persist only explicit collapse changes so restoration never overwrites a saved true value with the server default.

The immutable 5ef97da/Basalt 3.3.1 baseline reproduced the error for saved true on both settings and connect at desktop/mobile widths, while false produced no page errors. The fixed production-build isolated HTTP/SQLite browser regression covers all eight combinations, storage writes, toggles, reloads and responsive navigation with no page or console errors. This regression does not establish a green full workflow: the subsequent existing breadcrumb assertion independently expects Monitor where the application renders HomeMonitor.

The same investigation confirmed that Basalt 3.3.1 and 3.3.4 already own state-dependent navigation padding. The user explicitly approved removing only the extra nav shorthand 8px assertion; row padding, geometry, interactions and recorded measurements remain. This is adoption of the upstream contract, not a package fix or proof that the old assertion passed.

## 2026-11-14: Avatar automation assumed an unpublished DOM slot

The Basalt 3.3.4 browser acceptance initially selected `[data-slot='avatar']` without inspecting the published Avatar implementation. The real component does not emit that attribute, so the run stopped on a locator timeout before measuring geometry. The test now locates the published default `.h-basalt-9.w-basalt-9` root. A second locator mistake looked up the menu opener in the accessibility tree while the modal intentionally hid the background; the opener lookup now includes hidden elements for its `aria-controls` assertion. Read the selected artifact's rendered attributes and modal accessibility behavior before introducing component selectors; distinguish locator failures from measured visual defects. No application or package styles were changed.

## 2026-11-09: Local mirror limits and Docker evidence were overstated

The Docker pre-release check replaced Compose's default npm registry with a Tencent mirror because that mirror worked on this machine. The mirror limitation was local, not a project-wide requirement, so the default change would have forced all users onto a third-party registry and its availability and trust boundary. Docker examples now leave the registry override empty and document the mirror as an explicit local fallback when the default source is blocked or incomplete.

The same check described its synthetic environment too broadly. `docker compose --env-file` layers values over the process environment rather than replacing it, so the command did not prove that every same-named environment value was absent or synthetic. The initial test attempted to solve this by calling Docker Compose from the ordinary scripts suite with an allowlisted environment and `/dev/null`; that would make Docker CLI availability and Unix path semantics a repository-wide test prerequisite even though the project contract does not require Docker. Portable unit tests remain static and run without Docker; real `docker compose config` parsing belongs in the manual Docker acceptance record, with no skipped or conditional test.

The verification record also compressed several distinct gaps into one success: the tested source was v3.3.1 at commit `5a7d0b1` on linux/arm64, the stopped service was a single Next process, and no real-account production bootstrap, dual-process startup, Caddy or host-port path, or amd64 run had occurred. Record each observed boundary exactly; do not infer credential isolation, full bootstrap, architecture coverage or network publication from a narrower fixture.

## 2026-11-06: A version check invoked package resolution

During release verification, `bunx --bun playwright --version` unexpectedly resolved and downloaded a transient package rather than only inspecting the workspace installation. The tracked lockfile and manifests remained unchanged. For installed workspace tools, inspect the package manifest or invoke the workspace's `node_modules/.bin` directly; reserve package resolution for explicitly configured mirror installs.

## 2026-09-23: Page width was the wrong level for form readability

The follow-up hierarchy pass consistently capped configuration pages at 80rem,
but left analytics and tables full width. User review rejected the resulting
change in heading and content edges between routes. Consistency within a page
family did not establish consistency across the application.

The revised composition uses one full-width shell for every Dashboard route.
Task cards, two-column container grids and field-level widths handle readability.
Single-card titles and actions stay inside their card, while optional details
expand in place. Regression checks now compare every page to the island's actual
available width, including ultrawide displays, instead of asserting two width
modes that encoded the rejected design.

## 2026-09-23: A local layout fix did not establish site-wide consistency

The first hierarchy pass capped Routing, General and only the Code tab in
Connect. Comparable Proxy, Server Tools and Account pages retained full-width
forms, and the Settings title disagreed with the sidebar's General label. User
review exposed that the page family had not been treated as one system.

The shell now derives navigation from sidebar groups and owns each page's width,
including loading/error states and every tab. Configuration sections share one
responsive grid. Verification covers every sidebar destination, not only the
originally named pages. New shell tests initially omitted the existing log-dock
provider; restoring the real provider composition fixed the test setup.

## 2026-09-23: Dashboard hierarchy verification caught a client-boundary error

Matching loading skeletons to the new analytics cards introduced compound Basalt
components into a server-rendered module. Type checking passed, but production
prerendering failed with an undefined element. The skeleton module now declares
its client boundary, like the interactive panels it mirrors. Compound exports
must be checked in a production render, not only through their TypeScript types.

The first full Dashboard test run overlapped the production build and reported
36 failures, predominantly five-second timeouts across changed and unchanged
components. A two-worker rerun still timed out under heavy host load. The two
affected files passed alone, followed by all 808 tests and all four coverage
thresholds with one worker. Verification separates builds from coverage and
limits workers when the host is busy. Test timeouts, assertions, coverage
thresholds and commit hooks remain unchanged; failed runs are not passing
evidence.

## 2026-09-22: Audit commands used the development checkout

Several delegated audit commands used the default development directory instead of the dedicated baseline worktree. One coverage run regenerated ignored reports and observed the coordinator's unfinished contract tests; those results were discarded as baseline evidence. All reported baseline checks were rerun at the pinned revision with an explicit working directory. No tracked production files were changed by the auditor.

Concurrent full hook probes and development checks also amplified machine contention and test timeouts. Heavy audit probes were stopped; the final development hook passed with two Vitest workers after moving two existing tests' module initialization outside their per-test timeout. Every future audit command must specify its working directory, and full-suite runs owned by the same task must be coordinated. Formal audit evidence remains in nmem.

## 2026-09-22: Dashboard verification used the wrong runtime

A targeted Dashboard test command invoked Vitest through Bun directly. Its jsdom workers failed during environment setup with an EventTarget error, so that run was discarded. Repeating the same checks under Node, as the Dashboard package script specifies, passed. Proxy tests require Bun for SQLite; Dashboard component tests require the package's Node runner. During route removal, a fresh TypeScript check also caught stale fixture types that an incremental invocation had not reported; final verification includes a fresh check and production build.

A UTC-only timestamp fix passed component tests but still failed Chrome hydration: the server's Intl formatter inserted "at" while Chrome inserted a comma. Monitor now uses a shared ISO-based UTC formatter. The final browser check uses a different time zone from the server and asserts that there are no hydration errors; matching time zones alone is insufficient verification.

The populated production fixture did not expose a development SSR failure: Monitor actions passed a server-component child into Basalt's Radix Slot, and fresh document requests through Caddy returned 500. Restarting Next did not fix it. Making the interactive Monitor panels an explicit client boundary restored document rendering. Local verification must include direct Caddy document loads as well as the production fixture and client navigation.

## 2026-09-22: Build credentials polluted isolated unit tests

The final protocol-repair verification harness reused its synthetic build credentials for Dashboard unit tests. Two tests failed because they intentionally omit `NEXTAUTH_SECRET` or `RAVEN_INTERNAL_KEY`, but inherited the harness values. The first run stopped after these failures; its results were not presented as a successful final verification. No real credentials, provider calls or daily development state were involved.

The harness now removes authentication keys from the Dashboard unit-test environment, while retaining isolated state paths and an unreachable proxy URL. Build commands keep their synthetic credentials. Production code, test assertions, coverage thresholds and timeout settings were unchanged. Verification environments must distinguish build inputs from variables that individual tests control, including missing-variable cases.

## 2026-09-22: Overlay contents rendered outside the viewport

The request drawer and setup dialog passed `relative` to Basalt content components, overriding their default `fixed` positioning through Tailwind class merging. The backdrop remained visible while the request drawer started below the viewport. Existing component tests found the error text in the DOM but could not detect its off-screen geometry. Removing the positioning overrides restores the library's viewport anchoring; fixed positioning also anchors the absolute close controls. Browser verification must check viewport bounds, scrolling and dismissal for overlays, not only text presence.

The first focused verification command combined a root-relative Vitest config with `--root`, resolving the package directory twice. It failed before running tests. Running the package's Node-based Vitest command from the package directory passed; no failed startup result was counted as test evidence.

## 2026-09-22: A local SOCKS test still had an external destination

During R3 coverage review, an inherited test named "exercises temp bridge handler with real SOCKS5 proxy" was found to forward its locally accepted tunnel to the public IP-echo endpoint chosen by production code. Earlier whole-suite runs included this test; the latency-only assertion did not establish whether the external lookup succeeded and cannot substantiate complete network isolation. No real model credentials were used by this test.

The test now rejects outbound fetch by default and uses a local fixture receiver plus deterministic HTTP results. Real socket assertions cover CONNECT 200, malformed-request 400, connection-failure 502 and tunnel closure. Final verification was rerun after this change. A local proxy listener does not imply a local destination; both ends of a test tunnel must be controlled.

## 2026-09-22: Routing component tests missed browser geometry

The time editor's End select rendered all 49 options, but the real browser could not click early options because the popup extended outside the viewport. Basalt already supplied the Popper positioning and scroll viewport; the integration lacked its available-height cap. The fix uses those existing facilities, with no force-click or custom scrolling implementation.

A second production-browser review found a 3,222-pixel mobile document with the application confined to its 844-pixel viewport. The Basalt Shell and ContentIsland lacked the positioning contexts required by the installed integration guide, allowing absolute screen-reader labels from long rule forms to contribute overflow outside the island. Adding `relative` to those containers confines their descendants; the mobile header now retains the page title while omitting ancestor breadcrumbs that overlapped it. Component regressions cover keyboard/focus and responsive draft preservation. The isolated browser runner additionally checks popup bounds, document/body height, island scrolling and screen-reader-label offset parents.

## 2026-09-22: Unified test execution used incompatible runtimes

The package suites passed, but `test:root` forced every Vitest project through Bun. Twenty-four Dashboard jsdom files then failed before their tests could start. The root command now reuses the existing package runners and separately runs the scripts project: Bun for Proxy/scripts and Node for Dashboard. The complete selection passed without changing exclusions or thresholds.

A subsequent normal pre-commit rejected a rule-deletion test that exceeded its existing five-second timeout under load. The test rendered a weekly timetable unrelated to deletion. It now uses a small all-day fixture while preserving cancel, reference-conflict, successful-delete and exact-request assertions; asynchronous UI assertions wait for completion. One focused check was mistakenly invoked through the full-scope coverage command: its 11 tests passed, but coverage correctly failed and was not counted as a passing gate. The unchanged complete commit gates remain the acceptance check.

## 2026-09-23: An internal status request reached the user

While coordinating browser verification, the coordinator sent a worker-status question through the user-input tool. The user was asked to supply information that belonged in the agent mailbox. No application state changed. The coordinator clarified that no response was needed and continued verification. Internal coordination must use the worker mailbox; user-input tools are reserved for missing user decisions or information.

## 2026-09-23: Local dates disagreed during hydration

The Routing acceptance runner now forces its isolated Next server to UTC while Chrome uses Asia/Shanghai. Its interactions passed, but a fresh Connect load reported React hydration error 418 because key dates were rendered directly in both environments and fell on different calendar days. Requests and Analytics already deferred local formatting until hydration; Connect and the account assignment date now use the same component. A regression checks server placeholders, a browser day rollover, the valid zero timestamp and zero recovery errors. The browser run must pass its error assertion as well as its interaction checks.

## 2026-09-23: Repeated full-gate UI timeouts under load

Repeated commits were rejected by five-second Dashboard interaction timeouts while
all other gates passed. Simplifying fixture setup alone did not solve repeated
accessible-name scans over 49 options. The keyboard test now caches option nodes
while preserving visibility, labels, focus, keyboard navigation and midnight
assertions. Another interaction timed out under concurrent load; limiting Vitest
workers to two passed the complete unchanged gate. Inspect fixture/query cost and
runner concurrency before repeating expensive checks; do not raise timeouts or
reduce assertions to obtain a commit.

## 2026-09-23: Live acceptance needed a send guard and safe bootstrap

Inspecting telemetry after generation can detect an internal replay, but cannot
prevent the second network send. The bounded live runner now requires a temporary
sidecar that allows one upstream send per case and closes on the first HTTP or
transport failure. Production replay policy remains unchanged. Bootstrap reuses
the daily Proxy's effective version headers rather than performing fresh version
discovery; credentials enter the runner through private files or non-echoing stdin.
Two new stdin validation tests initially supplied array rows to a parameterized
test as a single array argument, which the runner expanded. Object rows fixed
the fixture; those failed runs were not counted as passing evidence.

The first sidecar launch assumed a documented local environment file existed;
inspection showed neither environment key was configured, and startup rejected
before HTTP. The sidecar now validates the supplied database key before network
access and protects its management plane with an ephemeral in-memory credential
when needed. Bun environment-file flags use the `--env-file=path` form; the
space-separated attempted invocation printed help without starting the script.
Check local configuration presence before treating example paths as real files.

A subsequent local-only launch exposed Bun SQLite's flag behavior: passing
`create: false` without `readwrite: true` provides no valid open mode. The sidecar
now explicitly opens the existing database read/write, with a regression proving
accounting writes remain possible while missing paths never create a database.
Startup failures identify their stage without dumping credentials or responses.

## 2026-09-23: Native SSE was rejected by a converted-envelope assertion

The live Gemini stream returned HTTP 200, the complete marker, usage, a stop
reason and `[DONE]`, but the harness rejected its absent `object` discriminator.
The v2.6.0 native strategy passed these upstream chunks through unchanged. The
JSON assertion already recognized this native behavior; the SSE assertion did
not. Both now allow only an absent native discriminator while rejecting wrong
values, missing converted discriminators, errors and incomplete streams. The
original failed report remains unchanged; saved captures can be reviewed offline
without spending another model request or normalizing production output.

The next batch passed seven cases before Claude's native Messages SSE hit a
related assumption: the harness tried to JSON-parse Copilot's final `[DONE]`
after a valid `message_stop`. The v2.6.0 native strategy also preserved this
sentinel. Native Messages validation now permits exactly one final eventless
sentinel only after semantic completion; translated streams, early or repeated
sentinels and data after completion remain rejected. The batch stopped after
eight actual sends and its original report is preserved for offline review.

## 2026-09-23: Live conversion exposed an incomplete Responses SSE contract

The first translated Gemini Responses stream returned complete text but omitted
`response.created`, output-item/content-part lifecycles, correlation indices and
the final response discriminator. Existing converter tests checked selected
events rather than a complete client stream. The real acceptance stopped after
two sends; its failed report was retained without relabeling it as a pass.

The shared Chat-to-Responses adapter now emits ordered, correlated lifecycle
events for text and tools, preserves incomplete finish reasons, and waits until
DONE or normal EOF to include a late usage trailer. The same adapter serves
Messages-backed conversion; native paths remain untouched. Offline regressions
cover mixed and interleaved output, metadata arriving after arguments, missing
tool metadata, truncation, late errors and single finalization. Responses usage
can remain null when the selected non-quota conversion did not request usage;
the acceptance policy still requires usage where that case promised it.

## 2026-09-23: Release installation hit missing mirror artifacts

The 3.0.0 release entry updated version metadata, then stopped before committing
or publishing because the Microsoft package mirror returned 404 for three locked
packages. A successful generic registry probe had not established availability
of those exact artifacts. Bun 1.4.2 also wrote mirror tarball URLs into the lock
despite using a temporary registry environment variable.

The recovery compared the entire lock with HEAD, confirmed dependency versions
and integrity values were unchanged, and removed only the generated mirror URLs.
The existing Tencent-scoped local cache then completed
`bun install --offline --frozen-lockfile` successfully, without network downloads
or hook bypass. Publication continued from the interrupted metadata stage with
normal checks. Future release preparation should check exact cached artifacts
and inspect the complete lock diff; a temporary registry is not proof that Bun
will leave resolution URLs unchanged. No application workaround was needed.

## 2026-09-23: Release runtime checks needed fresh development state

The 3.0.0 production build and 18 isolated browser checks passed, but restarting
the daily Dashboard reused old `.next/dev` state after dependency relinking and
failed to compile generated Google-font imports. Moving only that generated
development directory to a recoverable private temporary location and restarting
Dashboard fixed the error. The production build, application source and font
configuration were unchanged; both live components and the HTTPS General page
then reported 3.0.0. Inspect generated state before changing working source to
compensate for a local development-cache failure.

Bun's HTTPS client did not trust the existing local certificate; system curl did.
Verification used curl without disabling TLS or changing certificates/Keychain.
The release database backup was created through SQLite's backup operation with
private permissions. Its initial read-only integrity probe could not initialize
the standalone WAL-mode file; opening the completed, inactive backup with
`immutable=1` passed `PRAGMA quick_check`. Never apply immutable mode to the
running database or confuse that local probe failure with an upstream API error.

## 2026-09-23: A combined schedule test exhausted the CI time budget

The documentation-only commit `119562e` failed Dashboard CI because one schedule
test exceeded its unchanged 5-second limit. The identical test had taken 4.695s
in the successful `2adba3a` release run, leaving only 305ms of headroom; the next
Ubuntu run took 5.624s. Its real-timer userEvent interactions already used
`delay: null`. The only asynchronous lookup waited for the opened Select option;
there were no fake timers or polling assertions in this scenario. The recent
keyboard-fixture optimization changed a different test.

Local step instrumentation showed steady progress through selection, copying,
navigation, cancellation and creation, including 417 computed-style calls. A
bounded CPU-quota probe (15ms runnable per 200ms, applied only to the owned test
process group) reproduced the original timeout at 5.245s around cancellation.
This establishes sensitivity to cumulative work and scheduling, not an observed
async deadlock. It is a controlled stress reproduction, not an exact Ubuntu
hardware reproduction. An initial probe throttled runner startup and was
discarded; the useful probe began at the test body. Its first completed failure
also exposed a diagnostic cleanup signal after runner shutdown; the harness
stopped throttling before shutdown for subsequent comparisons.

The fix keeps start-day editing, copying under fresh identities and inspecting
the copied period together, but tests cancellation and empty-weekday creation
independently from explicit fixtures. Queries inside the copy modal now use its
accessible dialog scope. Existing interactions remain covered, with stronger
assertions for copied values, cancellation without mutations and preservation
of existing periods. The new exact creation assertion was corrected against
`availableWindow`'s existing 60-minute default before verification; production
behavior was not changed to match a guessed fixture.

The 17-test editor file passed five consecutive complete runs. Three identical
quota runs passed all three affected scenarios; the longest case took
4.221–4.245s. The normal parallel `bun run test:all` passed all 835 Dashboard
and 2,614 Proxy tests with coverage enabled; full lint and typecheck also passed.
Temporary instrumentation stayed outside the final diff. No global
or local timeout, retry, fake timer, coverage scope or worker setting changed.
The 3.0.0 application code, version, tag and Release remain untouched. Treat
near-timeout green tests as a warning: isolate independent behaviors and measure
their work before increasing a timeout or blaming a race.

## 2026-09-23: Push docks need container-based page layouts

Restoring the Logs push dock exposed a layout assumption that was invisible at
full page width: Monitor and Routing still chose columns from viewport media
queries. With navigation and the dock open at 1280px, Routing's 330px content
island overflowed to 502px. Named page, panel and editor container queries now
choose layouts from the space actually available, including loading skeletons.
The isolated browser check opens Logs across every sidebar destination in both
themes, checks island overflow and verifies the stream/statistics column order.

The first auto-refresh browser assertion tried to locate a background control
while a modal request drawer correctly hid it from the accessibility tree. The
test now checks that the detail survives a real RSC refresh, then closes the
drawer before inspecting the preserved interval. Production behavior was not
changed to accommodate the mistaken assertion.

An initial full Dashboard run overlapped local compilation and machine-wide
load above 41, producing widespread five-second timeouts across existing files.
A complete two-worker coverage run passed without changing timeout, coverage,
assertions or CI configuration. Keep expensive local verification bounded on a
shared machine; require normal hooks and exact-release CI before publication is
considered verified.

The release script's `bun install` converted 517 empty registry fields to the
temporary corporate mirror, despite resolving no dependency changes. Publication
was stopped during pre-push; remote main remained at `28f9d5d` and no 3.0.1 tag
existed. The unpublished release commit was corrected only after comparing the
normalized lockfile byte-for-byte with the prior lockfile plus its workspace
version change. A temporary mirror environment is not proof of a portable
lockfile. Inspect the generated lockfile before a combined install/commit/push
pipeline can publish it, and finish interrupted release stages explicitly.

Exact-version browser verification also caught a 2.14px false header-alignment
failure: two sequential browser calls sampled the name field and save button
at different points in the shared entry animation. Read both rectangles in one
browser evaluation, preserving the original 1px alignment tolerance. Do not
weaken geometry assertions or add fixed sleeps to hide cross-frame sampling.

## 2026-09-23 — Logs acceptance needs the real local stream

The new Native/Translated browser assertion failed because the isolated runner
served only Hono HTTP routes. Logs uses Bun WebSocket upgrades, bridged by the
Dashboard BFF to SSE; the panel had always remained disconnected in that runner.
Inspection of the failure snapshot and both transport handlers separated the
missing fixture capability from a production regression. Wire the existing
WebSocket handler into the isolated server with synthetic internal-key validation,
then assert rendered badges from real fixture request events. An empty panel can
prove shell geometry, but not populated card surfaces or live-log behavior.

## 2026-09-23 — Test responsive cards against their container

A temporary local browser check incorrectly expected one General column at a
1280px viewport. The shared grid uses a 57rem container query, so the available
island width, including sidebar state, determines its columns. The check now
compares columns and available width in one browser evaluation. Same-row card
heights are also sampled together before and after disclosures. Do not infer
container-query behavior from viewport width alone or change production layout
to satisfy an incorrect test assumption.

## 2026-09-23 — Keep local HTTPS checks in the browser trust boundary

The v3.0.2 runtime check loaded the Caddy HTTPS page successfully, but its
Playwright APIRequestContext health request failed certificate verification.
That Node-side transport did not share Chromium's local certificate trust;
curl and both running services were healthy. Fetching the same-origin health
endpoint from the already-validated browser passed. Do not change certificates,
Keychain trust or disable TLS verification to accommodate a test transport.
Record the lesson before tagging and verify CI on the final release head.

The source-archive check also incorrectly expected a commit hash in its root
directory. GitHub's release download used `raven-3.0.2/`. Verify the remote tag's
peeled commit and compare archived file bytes with that pinned Git revision;
the archive directory name is not revision evidence. Version manifests, lockfile,
release notes and changed production files matched. This follow-up is docs-only;
the published v3.0.2 tag remains on its already-green release revision.

## Undated entries migrated from the previous handbook


- `eea1083` mixed model list fix (proxy feature) with e2e test model update (test) in one commit. Should have been two: one for `models.ts`, one for `proxy.e2e.test.ts`. Always split source changes and test changes into separate commits when they serve different purposes.
- `6ea7485` wrongly switched `copilot_internal/user` from GitHub OAuth token to Copilot JWT, causing 401. Root cause: assumed all copilot_internal endpoints use the same auth — they don't. Both `/copilot_internal/v2/token` and `/copilot_internal/user` on `api.github.com` require `token ${githubOAuth}`, not `Bearer ${copilotJwt}`. Always verify auth by curl-testing the real endpoint before committing auth changes.
- `f477dcc` stream translator emitted `input: ""` (empty string) instead of `input: {}` (empty object) in `content_block_start` for `tool_use` blocks. Anthropic protocol requires an object. Clients silently failed to render tool calls (e.g. AskUserQuestion). Root cause: wrote the literal without checking the Anthropic SSE spec. Always verify emitted event shapes against the protocol spec or a known-good reference implementation.
- `a7c6fcf` deleted `RAVEN_API_KEY` env var support and `multiKeyAuth` env path entirely, breaking backward compatibility and removing `/api/*` auth. Three compounding errors: (1) removed a design-doc-mandated backward compat path without consulting the doc, (2) widened dev mode to "DB empty = no auth" which is a security regression when env key is set but DB has no keys yet, (3) left `/api/*` management endpoints unauthenticated while they should share the same auth. Root cause: user said "remove RAVEN_API_KEY" and I complied without cross-checking the design doc's compatibility requirements. Always re-read the design doc before making protocol-level changes, even if the user requests them conversationally.
- `34ae0f7` dashboard 56 tests FAIL blocking pre-commit. Root cause: someone ran `pnpm install` inside `packages/dashboard/` after `bun install`, creating a `.pnpm/` store alongside bun's `.bun/` symlinks. `react` resolved from `.pnpm/` (pnpm copy) while `@testing-library/react` resolved from root `.bun/` (bun copy) — two physical React instances = "Invalid hook call" on all component/hook tests. Fix: `rm -rf packages/dashboard/node_modules && bun install`. Also added `turbopack.root` to next.config.ts since Turbopack lost workspace root inference after the reinstall. Rule: never mix package managers in a monorepo; this project uses bun exclusively.
- `d15e6e6` + `8b9aad1` added dot→hyphen model-ID translation (`claude-opus-4.8` → `claude-opus-4-8`) to Raven's `/v1/models` route, then native `adaptChunk`/`adaptJson` + `preprocess.ts` — both reverted same-day (`d0c647e`, `809c3c3`), net zero. Root cause: assumed the "Opus 4 instead of Opus 4.8" display glitch was Raven's to fix. It is **not** — Copilot upstream accepts both dot and hyphen forms; the display name is resolved client-side by `ccstatusline`'s `includes()` matching, which only recognizes the hyphen form. Correct fix lives in the **cc switch** client config (use `claude-opus-4-8`), and Raven stays a passthrough on model IDs. Rule: when a symptom only manifests in a client's display, confirm the upstream actually mishandles the value before adding translation logic to the proxy — don't make Raven compensate for a client-side resolver. The "fix + revert" pair is a closed investigation, not an open bug.
- v2.5.0 release: local pre-push reported L1 coverage ✅ while CI `check-coverage.ts` failed (protocols/ floor + untested new files + global regression vs `docs/20-baseline.json`). Root cause: `scripts/pre-push.ts` ran bare `bun run --filter @raven/proxy test` (vitest % thresholds only) and never invoked the §4.5 baseline gate that CI uses. Fix: pre-commit + pre-push both run `gate:coverage` → `scripts/check-coverage.ts`; unit test locks the wiring. Rule: any hook labeled "coverage" must call the same entrypoint as CI — never a weaker substitute.

## 2026-09-24: A pane resize targeted another workspace

During Raven repair coordination, `herdr pane resize --current` resolved to the
UI-focused Giraffe pane instead of the Raven coordinator. Its width changed. A
subsequent reverse resize did not establish restoration of the original ratio,
so further changes to that workspace stopped and the limitation was reported.
No files or processes in that workspace were modified. Raven was then laid out
using explicit pane IDs.

Tool subprocesses must not assume that `--current` carries the parent agent's
pane identity. Use the verified workspace-qualified pane ID for layout changes,
check the returned target, and capture the original layout before mutations.

## 2026-09-24: Completed streams were overwritten by cancellation

Read-only jp1 investigation found that Bun reports downstream disconnects as
`AbortError: The connection was closed.`. The Runner propagated cancellation
correctly, but continued reading after protocol completion and unconditionally
replaced its outcome with an abort in `finally`. A local Bun/Hono reproduction
received the complete Chat-to-Responses answer and `[DONE]` with HTTP 200, then
cancelled its reader; Raven logged error/502 with complete token usage. Generic
internal failures also had different HTTP and logged statuses (500 versus 502).

Strategies now identify their upstream terminator; the Runner delivers all
translated terminal events before finishing and releases the upstream iterator.
A parsed terminal alone is insufficient: cancellation during footer delivery
remains cancelled. Usage-only Chat trailers precede `[DONE]` and must be retained.
Known HTTP failures and independent timeouts retain their identity during abort
races, including the native effort-repair wrapper. Server-tool replay records its
outcome after delivery. Cancelled requests have a separate neutral status, while
started SSE retains HTTP 200 and generic error logs match the response mapping.

Regression coverage uses synthetic upstreams, real loopback Bun HTTP for the
completion race, and all native/conversion paths. An initial test harness passed
`forwardError` directly to Hono's oppositely ordered error callback; the harness
was corrected before recording the four expected product failures. Verify the
failure mechanism before treating a red test as reproduction evidence.

During local version preparation, Bun's offline lockfile refresh still expanded
the temporary registry override into mirror tarball URLs. Those URLs were removed
before staging; the resulting lockfile was byte-compared with the previous lock
plus only the workspace version increment. Offline resolution prevents network
access, but does not by itself prevent registry metadata drift.

The production-browser run initially stopped on an ambiguous `Upstreams`
heading locator: both the shell and page content expose that heading. The
screenshot showed a healthy workbench. Scope the assertion to `main` instead of
changing the page or weakening the visibility check.

Local 3.0.3 preparation passed 2,727 Proxy tests, 879 Dashboard tests and 248
script tests, the unchanged coverage baseline, strict types, lint, architecture
and OSV/gitleaks checks. Proxy coverage was 98.50/95.73/98.32/99.27 percent and
Dashboard coverage was 99.13/97.02/98.92/99.17 percent (statements/branches/
functions/lines). A production build in a separate source/dependency copy and
21 isolated Routing browser checkpoints passed with synthetic credentials,
private SQLite and local fixture upstreams. This is scoped local verification,
not a new complete L1/L2/L3 audit or live-provider proof. Version, lockfile and
release notes are prepared locally; no push, tag, publication or deployment ran.

## 2026-09-24 — Upstream catalog schemas and action feedback

A provider returned HTTP 200 with `models[].slug`, but discovery accepted only
`data[].id` and reported 503. A mocked route test reproduced that failure before
the parser changed. Both envelopes now preserve raw IDs and metadata; malformed
entries still reject the entire replacement and retain the last good cache.

The model card mixed a structured Basalt Well with unstructured header content.
Basalt removes root padding for structured cards, leaving some content against
the edge. Header/Body slots now own spacing consistently. Upstream feedback also
lived above every tab, separating results from their actions. The view model now
tags results with their action, and each operation renders feedback in its card.
Advanced connection settings start collapsed even with saved overrides.

Verify actual card geometry and feedback placement in the browser, including
visible text sizes, narrow screens, both themes and keyboard disclosures. Wait
for the selected tab indicator before capturing screenshots; an immediate image
after a tab click can capture the previous indicator position. Tests use private
per-run state and local fixture upstreams, including the slug-based catalog.

## 2026-09-24 — Copy-dialog spacing and multiplier defaults

The copy dialog relied on Basalt's outer padding and footer margin but provided
no gap between its description and options. Explicit section gaps now separate
the header, choices and actions. The quota editor also created redundant 1×
periods even though accounting already defaults to 1× outside overrides. It now
shows that baseline, starts new periods at 2× and omits 1× periods on save.

A fresh browser profile initially left the setup wizard open, making background
controls inaccessible to role locators. Reuse the documented dismissal key in
the temporary profile before checking an existing screen. The read-only guard
also counted Next.js stack-frame requests as data writes; classify framework
diagnostics separately while continuing to block application mutations. Visual
checks use unsaved drafts in a separate browser context, leaving saved settings
and the user's session untouched.

## 2026-09-24 — Dashboard density and aligned metrics

Independently spaced flex rows placed P95 and error percentages at different
horizontal positions as values changed. Shared grid columns now align every
metric to the right. Permanent key-ID rows and width-capped descriptions also
consumed space without helping routine scanning; identities and longer chart
explanations now use hover/focus hints while names and key URLs stay intact.

The first selector test exposed Radix's generated `aria-labelledby` taking
precedence over a supplied `aria-label`. Clear that generated association when
providing a distinct accessible identity, and verify the rendered accessible
name rather than assuming the JSX prop determines it.

Browser checks and the full Dashboard suite initially overlapped, and multiple
tests hit their five-second timeout. During repeated 30-day statistics reads,
the local development services also stopped responding. The exact bottleneck
was not established. Only the task-owned process group was restarted; subsequent
browser checks used 24-hour reads and ran separately from full tests. Use bounded
reads for visual inspection and isolated fixtures for broad statistics checks.

The separate full test run still had 12 timeouts with default concurrency on
this 18-core machine. Four workers removed those standalone timeouts, but the
combined pre-commit run still timed out one shell test. Dashboard concurrency is
bounded at two workers without changing selection, isolation, timeouts or
coverage floors. Size concurrency for the combined gate workload.
The hover test also stopped pointer simulation immediately after leaving the
trigger. Radix creates a hover bridge on exit and checks subsequent pointer
movement; sharing a `userEvent` instance alone did not resolve it. The unit test
uses Escape between hover and keyboard-focus scenarios. A browser check with
continuous pointer movement verifies exit against actual element bounds.

## 2026-09-24 — Release build dependency isolation

Copying the entire installed dependency tree for the v3.0.4 build spent minutes
copying unused package versions and overlapped a commit check that timed out.
The owned copy process was stopped. A frozen install in the isolated source
directory reused the cache, with the exact installed lucide-react package
hard-linked into that directory because its pinned version was absent from both
the cache and allowed mirror. The subsequent offline frozen install passed.
Prefer a frozen isolated install over copying a whole dependency store; run
resource-heavy preparation, builds and quality gates sequentially.

The production browser check also measured the island immediately after a
desktop-to-mobile resize, before the responsive sidebar update settled. Its
failure screenshot already showed the finished mobile layout. The layout helper
now waits for the existing geometry conditions before recording and asserting
them; overflow limits and viewport coverage remain unchanged.

The full browser workflow then caught a real regression when selecting a key:
TooltipTrigger and TabsTrigger shared one element, so the tooltip's `data-state`
overwrote the tab's active state and hid Basalt's selection indicator. Key tabs
now use native title hints and keep their distinct accessible names. The unit
test checks the active data-state as well as aria-selected; the browser workflow
continues checking the visible indicator's geometry.

One rebuild command retained the checkout working directory after copying a
file to the isolated tree. That build completed in the checkout; the release
artifact was rebuilt separately in the intended directory. Pass the build's
working directory explicitly in a separate invocation from file copying.

Full-page navigation could also expose server-rendered headings before client
hydration applied the saved theme and mobile shell. The browser page sweep now
waits for those interactive controls before checking layout, and includes page
errors and the last geometry measurement in failure output.
The initial Upstreams heading locator is scoped to the page frame: `main` also
contains the shell heading, so it is not a sufficiently narrow landmark.
All viewport changes wait for the corresponding navigation control before
measuring any geometry, including feedback placement outside the layout helper.

## 2026-09-24 — Dependency upgrade gate contention

The jsdom 30.1.1 upgrade passed all 885 Dashboard tests in a standalone coverage
run, but two combined pre-commit runs timed out on different UI tests. The first
run also overlapped dependency preparation and tests in another repository.
Avoiding our own preparation overlap reduced failures but did not eliminate
them. Proxy tests had no worker limit on this 18-core host, while Dashboard was
already limited to two. Bound Proxy to four workers so the combined gate leaves
capacity for UI interactions. Keep every test, the five-second timeout and all
coverage thresholds unchanged; validate the full hook, not just a standalone
suite, before treating the resource change as effective.

## 2026-09-26 — Distinguish mapped IPv4 from translated IPv6

While building the shared IP admission core, the initial normalization matched
any canonical address beginning with `::ffff:`. A new adversarial test proved
that `::ffff:0:192.0.2.1` was incorrectly shortened to an unrelated IPv4 address.
This was found before the new core was enabled in the request path. The parser
now requires exactly the two trailing hexadecimal groups of the IPv4-mapped
format; other IPv6 addresses retain their identity. The regression test pins
both forms. Address-family conversions must validate the complete canonical
shape, never just a textual prefix.

## 2026-09-26 — Verify chart and dialog geometry

The first IP dashboard browser run passed interaction and overflow checks, but
reviewing its screenshots showed an undersized chart with no visible time axis
or legend and a narrow log detail dialog. Basalt's AreaChart defaults to compact
geometry, and DialogContent has a width preset independent of max-width classes.
The browser regression now checks visible ticks, legend identity, plot width and
dialog width; the missing-axis assertion failed before the fix. Explicit public
chart props and the dialog size preset correct the layout. Interaction success
alone is insufficient evidence of readable data visualization.

## 2026-09-26 — Check transitions between adjacent action hints

The first Connect icon-action pass opened each tooltip but retained the previous
hint when the pointer moved directly to its neighbor. Both the component test
and browser reproduced the shared hover-grace behavior. These hints contain no
interactive content, so disabling hoverable content closes them on trigger exit.
The regression checks the transition between adjacent actions, not just opening
an isolated tooltip; keyboard activation still opens the policy dialog.

The commit gate also rejected Playwright's `exact` locator option in a Testing
Library role query. Runtime test success did not validate the helper's types;
use each library's declared options and retain the separate typecheck gate.

## 2026-09-26 — Reuse only missing release dependencies

The v3.0.6 isolated install found eleven locked packages absent from the allowed
mirror. Copying the entire installed store repeated the v3.0.4 mistake above;
a premature install also ran before that copy finished. The owned copy was
stopped, only those exact package versions were hard-linked, and the subsequent
offline frozen install passed. Read previous release failures before preparing
dependencies and await completion before starting dependent checks.

## 2026-09-26 — Render management pages with runtime configuration

The isolated production check built without management credentials and then
started with synthetic credentials. Settings remained an error page: configuration
validation failed before its uncached fetch, allowing Next to prerender and cache
the caught error. Development and builds with local credentials hid the defect.
The application layout now requires request-time rendering. Keep credential-free
builds followed by isolated runtime credentials as release verification; do not
pass daily credentials into a build to conceal a prerendering failure.

## 2026-09-26 — Keep quota interaction regressions focused

Release CI completed the proxy checks but the Dashboard quota-editing scenario
exceeded its five-second deadline at 5.38 seconds. It combined enabling quota,
editing limits and local reset time, and configuring a multiplier timetable.
Split reset editing and timetable editing into independently saved scenarios,
retaining the exact UTC payload and single-request assertions. The timeout and
coverage requirements remain unchanged; local passing runs alone did not prove
the combined interaction budget was suitable for the Linux CI runner.

## 2026-10-13 - Verify Basalt geometry, not only upgrade compatibility

The Basalt 3 upgrade passed navigation, overflow and avatar checks, but retained
old navigation spacing overrides and missed a 16px logo shift during collapse.
Comparing Raven with Zhe also exposed a mistaken comparison baseline: Zhe's
40px custom link rows are not Basalt's 34px navigation contract. Package version
and working routes do not establish design conformity. Remove consumer-owned
spacing, centering and theme-control duplicates when the installed package owns
them. Browser regressions now check row height, insets, gaps, stable logo geometry,
mobile control targets and drawer focus restoration against the installed API.

## 2026-10-14 - Update every package geometry assertion

The Basalt 3.1 upgrade updated the browser's sidebar geometry expectations but
missed a component test tied to the old row classes. The pre-commit hook rejected
both expanded and collapsed cases. Check component and browser assertions
together against the published package when geometry changes; search the whole
test tree rather than guessed filenames. The new contract uses 38px sidebar
rows with 8px vertical padding, while collapsed items retain their 34px width.

## 2026-10-22 - Do not infer restart permission from a local preview request

While preparing the Basalt upgrade preview, the existing Raven processes on
7023/7024 were identified and stopped to replace their older build. The user
then explicitly requested that running Bun processes remain untouched. No
other project's processes were stopped, but confirming ownership alone did
not establish that interruption was acceptable. Inspect and reuse an existing
preview when possible; ask before stopping a running service to replace it.

## 2026-10-22 - Check spacing tokens during minor Basalt upgrades

The 3.2.1 upgrade passed types, unit tests and the production build, but the
isolated browser check still expected the 3.1 navigation gap of 2px. The
published design contract now uses 4px container-spacing multiples and a
4px navigation gap. Update the exact browser expectation and its checkpoint
description together; do not override library spacing to preserve an old test.

Independent review also found that ordinary card headers now omit bottom
padding, squeezing closed disclosure cards. Use the published header-as-trigger
composition with a native heading outside the button and explicit unpadded
card roots. Browser checks cover all four affected disclosures in both states;
API compatibility alone does not validate a new presentation contract.

The trigger's default border reset and the heading's last-child relationship
also require explicit solid borders and square open-state bottom corners.
Verify computed borders and radii, not just the presence of state classes.

## 2026-10-22 - Keep production preview builds separate from active servers

An existing production-mode Dashboard remained running while the upgrade was
built into the same `.next` directory. The health endpoint and page HTML still
returned 200, but the process retained an old static-resource inventory and
returned 404 for a newly referenced client bundle. A healthy API is not proof
that the preview is usable. Check for an active production server before an
in-place build; use an isolated build directory or obtain restart approval
first. Once the user prohibits stopping running Bun processes, preserve them
and request a user-managed restart rather than silently replacing the service.

## 2026-10-28 - Verify decision dialects and credential destinations separately

The initial Systemone integration draft reused Raven's account-derived Copilot
base URL. An authorized one-request diagnostic showed that this credential's
token response selects the enterprise API host. The successful native request
used that destination; it did not establish the personal-account host's behavior.
Capture validated token destinations with the token, including refresh and stale
generation handling, rather than guessing from model names or catalog visibility.

Official TypeAgent code uses a different decision model and `/v1/decisions`
array dialect. It must not override model-specific `/v1/systemone` evidence or
justify inventing missing response fields. Keep native wire bodies unchanged.
Offline gates also caught a test fixture using the token-grant field name for
the bootstrap option; assert both initialization and refresh boundaries, not
just the HTTP client's payload. No production service was modified or restarted.

Independent review reproduced three pre-commit defects with synthetic inputs:
HTTP-200 semantic errors bypassed redaction, the shared collector charged nested
extension usage, and ordinary JSON parsing rounded request integers. Fixes now
classify semantic failures before redaction, restrict Systemone accounting to
top-level usage and preserve numeric source text using native JSON support.
Regression tests and read-only re-review passed; no live credential leaked.

## 2026-10-31 - Stop verification when a patch fails

A test patch used a repository-relative path from the proxy directory and
failed, but the following test command still ran the old tests. Apply patches
from the repository root and chain dependent verification with `&&`; check that
the intended tests were added before treating a passing run as evidence.

## 2026-10-31 - Check sandbox limits before lowering them

The isolated review runner lowered the per-user process limit below the number
of existing processes and could not launch the test or its cleanup command.
The temporary directory was removed separately. Check platform support and
current per-user usage before setting limits; do not treat an unstarted test as
verification or run untrusted code without all required isolation controls.

## 2026-10-31 - Typecheck new regression fixtures

The new refresh regression tests ran successfully but their native request
fixture omitted required typed fields, blocking the pre-commit gate. Run the
project typecheck as well as focused tests before treating a change as ready.

## 2026-11-06 - Use the package Vitest configuration

A focused verification used the nonexistent root Vitest project name `proxy` and failed before running tests. Proxy has no named workspace project; run focused tests from `packages/proxy` using its own Vitest configuration instead, and verify that the intended tests actually ran.

## 2026-11-06 - Stop live diagnostics at the first upstream error

A typed-model probe continued to send two embedding requests after the first upstream 400, despite the project's stop-on-first-error rule. The client runner also only stopped for selected HTTP statuses. Future diagnostics must stop on any failed response, transport failure or invalid output, and production-process replay cannot be ruled out without an upstream guard. A single successful array-input probe does not establish why a previous string-input request failed.

## 2026-11-06 - Resolve an agent name before dispatching work

A coordinator tried to name a newly split coding pane `coding`. Herdr rejected
the rename because that name already belonged to a pane in another workspace,
but the following `agent prompt coding ...` still resolved to that other pane.
The dependency task was therefore delivered to an unrelated agent, which ran
for eleven minutes and left uncommitted Vite/Vitest edits in this repository's
working tree before its own controller closed the pane. The coordinator then
saw an intermediate state of local commits plus staged manifest and lockfile
edits that looked like out-of-scope work.

Agent names are unique per Herdr server, not per workspace. Treat a failed
rename as a hard error and stop before sending anything. Use a project-prefixed
name (`raven-coding`) and dispatch by the returned `pane_id`, verifying the
pane's `pane_id`, `cwd` and `workspace_id` together in `agent list` first.
Never address an agent in another workspace. On recovery, confirm the
misdirected pane is gone and no process still writes the tree, then audit and
adopt the related edits instead of discarding them. Intermediate staged files
from a single shared working tree are not evidence of scope drift; judge the
final commits and a clean `git status`.
