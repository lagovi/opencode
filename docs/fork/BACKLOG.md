# Fork Backlog

Evergreen plan for `lagovi/opencode`. Reorder and rewrite this file as work completes; do not preserve completed tasks as a historical log. Significant outcomes belong in `DECISIONS.md`.

## Now

- Rebuild the installed binary with the native headless-session probe (D-021) and walk through the installed TUI: `/proxy` → `Shift+T` and `Browse PXPool catalog…` → `Shift+T`; confirm stage text, `F`/`Q`/`E` markers, bounded 20 s tunnel wait, `proxy test timing` log lines with `sessionID`/`model`, and that no `Proxy probe` session remains in the session list.
- Verify live proxy transport through a local HTTP/HTTPS/SOCKS5 fixture under Bun and Node, including CONNECT/TLS and streaming.
- Exercise all four supplied Psiphon and Proton profiles and record measured reachability, egress, and DNS behavior. (Live probe through the OpenCode free-model endpoint already returns `ok: true` for all four; egress/DNS measurements are still pending.)
- Verify primary, retry, compaction, title, generate, and provider-origin media requests through a proxy, and concurrent isolation between sessions with different proxies and a direct session.

## Next

- PXPool Phase 2: policy selectors with scoring/pinning, catalog refresh and check actions, explicit release/refcount tuning, Proton conflict confirmation, capacity pre-check, and CLI `--proxy pxpool:<access>`.
- PXPool follow-ups from live testing: surface PXPool `operation_failed` guidance with an actionable hint, add a "release PXPool access" action, and expose which access the fallback selected.
- Consider showing the per-profile probe timings (`resolveMs`/`requestMs`) in the menu detail or a debug view; the marker currently shows only the verdict letter and the toast shows latency and total time.
- Add the common CLI `--proxy <profile>` selection using existing session metadata APIs.
- Add compatibility adapters for concrete provider custom-fetch implementations.
- Extend request-local proxy handling to Effect-based `webfetch` and Code Mode `fetch` with explicit coverage tests.
- Add selector tests for loading, list-error, empty-profile, and unavailable-current-profile states, plus busy-session switching.

## Later

- Define adapters for remote MCP, shell child processes, realtime/voice WebSockets, and other network paths that should follow a session.
- Add per-session WebSocket proxying if HTTP fallback is insufficient for a required provider.
- Add project-level profile overlays and config watching if global profiles become limiting.
- Add proxy authentication and secret-reference support without logging credentials.
- Reassess remote or clustered session execution when upstream placement semantics become relevant.

## Completed

- Reworked the proxy probe to use a fresh temporary native headless session (D-021): new `ProxyProbe` Location node (`packages/core/src/session/proxy-probe.ts`) validates the profile before creating a session, waits up to 5 s for plugin activation and the model catalog, picks a free OpenCode model, creates a `Proxy probe` session with fresh ID/slug/metadata, prepares one request via `SessionModelRequest` (proxy middleware), sends exactly one `AI.generate` without retries (10 s request, 12 s overall), removes the session, and classifies `free`/`quota`/`error` with `timings`; `POST /api/experimental/proxy/test` now uses `ProxyProbe`; TUI probe timeout raised to 20 s. Verified by Core tests (28 across 4 files, including 6 new `session-proxy-probe` tests), Server tests (6), TUI tests (9), and Core/Server typechecks. Live quota evidence: direct `curl` without proxy and through all four proxies/live PXPool instances returned the same 429 `FreeUsageLimitError` (daily IP/UTC limit). PXPool tunnel failures (`туннель не поднялся за 90 с`, VPN Gate TCP server not found, `порт уже занят: 19100`) are on the PXPool server side; possible `portRange`/19100 collision is an unverified hypothesis.
- Added probe stage progress with elapsed seconds, profiling, bounded fast probes, and `F`/`Q`/`E` verdict markers (D-020): `SessionProxy.test` returns `verdict` (`free`/`quota`/`error`) and `timings` (`resolveMs`/`requestMs`/`totalMs`) with a 10 s timeout; `DialogPxpoolCatalog` shows `checking existing leases` → `enabling PXPool access` → `waiting for the tunnel` (20 s cap) → `probing OpenCode through the proxy`, logs stage timings, and uses `ephemeral: true` probe leases that are never reused as session proxies; releasing a `starting` lease defers the PXPool disable until the enable job finishes (`cancelRequested`); the TUI storage `proxy-tests` keeps the last verdict per profile/access and renders a colored `F` (free), `Q` (quota exhausted), or `E` (error) letter. Verified by Core tests (11 + 7 + 4), Server tests (6), TUI tests (9), and Core/Server/TUI typechecks; `./install-fork` rebuilt `opencodefork` (`2.5.1-fork.202612202355`), and the live service returned `verdict: "quota"` with timings.
- Moved the proxy probe shortcut to `Shift+T` and added the probe to `Browse PXPool catalog…`: highlights an access, reuses an active lease or enables a probe-only lease, calls `POST /api/experimental/proxy/test`, releases a probe-created lease, and keeps the catalog open. Verified by `packages/tui/test/session-proxy.test.tsx` (9 tests), TUI typecheck, and `./install-fork` rebuilding `opencodefork` (`2.5.1-fork.202612202227`). See D-019.
- Added a live proxy probe (`SessionProxy.test`, `POST /api/experimental/proxy/test`, `t` in `/proxy`), persisted proxy/PXPool menu failures in the log, and fixed PXPool access selection (reuse active leases, fall back across up to 3 OpenCode-checked accesses on failed enable). Verified by Core/Server/TUI tests, package typechecks, and live probes through all four profiles; `./install-fork` rebuilt and reinstalled `opencodefork` (`2.5.1-fork.202612202116`) and the live service answered `POST /api/experimental/proxy/test` with `ok: true` for `psiphon-http`. See D-018.
- Implemented PXPool integration Phase 1 and the `/proxy` OpenCode-checked menu item (D-017): `SessionPxpool` Core service (config/token, catalog cache, lease jobs, port allocation, ownership, persistent state, reconciliation, release), `pxpool:` profile resolution in `SessionProxy`, experimental catalog/lease endpoints, regenerated TS/Rust clients, TUI `New proxy (OpenCode check OK)` and `Browse PXPool catalog…` flows, and tests in Core/Server/TUI. Verified live with the user-provided token in `~/.config/pxpool/web-token` (0600): the OpenCode-checked flow reused live `proton:ca-free-21` (`owned: false`), resolved `http://192.168.1.55:18202`, and returned egress `134.82.71.170`; a Psiphon enable failed inside PXPool after 90 s and was surfaced sanitized. Installed binary not yet rebuilt.
- Designed PXPool LAN API integration (`docs/fork/PXPOOL_INTEGRATION.md`, D-016): verified API reachability/auth/catalog/instances, live HTTP/SOCKS5 egress through an existing PXPool instance from curl and the fork's Undici transport, and the PXPool server job/ownership/port/constraint behavior; specified the `pxpool:` profile namespace, Core lease service, experimental endpoints, TUI flow, phases, and test plan.
- Added pre-session proxy selection: `/proxy` on the home screen (fresh launch or after `/new`) chooses a profile for the next created session through `PendingProxyProvider`; the first composer submit passes it in session-create metadata. TUI and client typechecks passed; `session-proxy.test.tsx` has 6 passing tests. `./install-fork` rebuilt `opencodefork` (`2.5.1-fork.202612190940`) and restarted the service. See D-015 and `RUNNING.md`.
- Fixed free-model access: the gateway rejected the fork's `0.0.0-*` User-Agent with HTTP 426. `install-fork` now builds with a semver fork version while keeping the `session-stats` channel, and restarts the running service around installation. See D-014 and `RUNNING.md`.
- Pushed `session-stats` with the `/proxy` selector and command-visibility fixes; canonical root `bun run check` passed (35/35 typecheck tasks, including `@opencode/plugin-s3-artifacts`), and `./install-fork` rebuilt and reinstalled `opencodefork` into `$HOME/.opencode/bin` (the stale `$HOME/.local/bin/opencodefork` was removed). The installed service was restarted and `GET /api/experimental/proxy` returned all four profiles.
- Implemented per-session proxy selection: `opencode-fork.json` profiles, `SessionProxy` Core service and Undici dispatcher cache, fail-closed profile resolution in `SessionModelRequest`, proxy middleware, experimental `GET /api/experimental/proxy`, generated clients, and TUI `/proxy` selector/direct/default forms; fixed fork command visibility on the home screen. See `SESSION_PROXY.md` and D-011/D-012.
- Added `install-fork`: dependency installation, native build, `opencodefork` command installation, and PATH setup through the upstream installer; focused tests and a complete isolated Linux x64 installation passed. See `RUNNING.md` and D-010.
- Implemented persistent per-session request/token totals, `/session-stats` details, and metadata-backed manual reset with `r`; Core/HTTP/TUI tests and repository-wide checks passed on `session-stats`. See `SESSION_USAGE.md` and D-009.
- Implemented `/session-slug` and Debug-dialog slug inspection/regeneration with durable persistence, experimental APIs, generated clients, and Core/HTTP/TUI tests; repository-wide lint and type checks passed on `session-slug`. See `SESSION_IDENTITY.md` and D-008.
- Confirmed the built-in TUI slash-command and `DialogSelect` mechanisms; specified hot profile switching and interactive selection through `/proxy`.
- Specified a proposed experimental read-only profile-list API with Location routing and credential redaction.
- Defined the recommended per-session proxy architecture, verification plan, and upstream synchronization strategy.
- Traced session metadata creation, update, inheritance, model HTTP middleware, WebSocket transport, and major tool network boundaries at upstream commit `a35f0dc445`.
- Verified that the pinned Undici version supports per-request HTTP, HTTPS, and SOCKS5 proxy dispatchers.
- Created the GitHub fork at `lagovi/opencode` and cloned it with full history.
- Configured `origin` for the fork and `upstream` for `anomalyco/opencode` on branch `dev`.
- Established the documentation working agreement and evergreen fork documents.
