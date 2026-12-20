# Fork Backlog

Evergreen plan for `lagovi/opencode`. Reorder and rewrite this file as work completes; do not preserve completed tasks as a historical log. Significant outcomes belong in `DECISIONS.md`.

## Now

- Implement PXPool integration Phase 1 from `docs/fork/PXPOOL_INTEGRATION.md`: Core `SessionPxpool` service (token/config, catalog cache, lease enable/job polling, port allocation, ownership, persistent lease store, release/reconcile), `SessionProxy.resolve` support for `pxpool:` profile ids, experimental catalog/lease endpoints, and `/proxy` catalog/enable/progress flow in the TUI.
- Provision the PXPool token locally (`~/.config/pxpool/web-token` with mode `0600` or `PXPOOL_WEB_TOKEN`) and verify a real enable/disable cycle on `19100+` without touching the existing manual instances.
- Verify live proxy transport through a local HTTP/HTTPS/SOCKS5 fixture under Bun and Node, including CONNECT/TLS and streaming.
- Exercise all four supplied Psiphon and Proton profiles and record measured reachability, egress, and DNS behavior.
- Verify primary, retry, compaction, title, generate, and provider-origin media requests through a proxy, and concurrent isolation between sessions with different proxies and a direct session.

## Next

- PXPool Phase 2: policy selectors with scoring/pinning, catalog refresh and check actions, explicit release/refcount tuning, Proton conflict confirmation, capacity pre-check, and CLI `--proxy pxpool:<access>`.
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

- Designed PXPool LAN API integration (`docs/fork/PXPOOL_INTEGRATION.md`, D-016): verified API reachability/auth/catalog/instances, live HTTP/SOCKS5 egress through an existing PXPool instance from curl and the fork's Undici transport, and the PXPool server job/ownership/port/constraint behavior; specified the `pxpool:` profile namespace, Core lease service, experimental endpoints, TUI flow, phases, and test plan. No implementation yet.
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
