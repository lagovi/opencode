# Fork Backlog

Evergreen plan for `lagovi/opencode`. Reorder and rewrite this file as work completes; do not preserve completed tasks as a historical log. Significant outcomes belong in `DECISIONS.md`.

## Now

- Review the proposed design in `SESSION_PROXY.md`, especially model-only initial coverage, global profiles, and fail-closed custom-fetch behavior.
- Verify npm Undici HTTP/HTTPS/SOCKS5 streaming under Bun and Node with the pinned Bun 1.4.4 toolchain.
- Create a `session-proxy` feature branch when implementation starts.
- Implement `SessionProxy`, `opencode-fork.json` validation, metadata parsing, dispatcher lifecycle, and fail-closed errors.
- Compose proxy handling into `SessionModelRequest`, preserve fetch init/TLS behavior, and select HTTP for proxied stateful exchanges.
- Add the common CLI `--proxy <profile>` selection using existing session metadata APIs.
- Add the experimental Location-scoped profile-list API with redacted URLs, then regenerate clients from `packages/client`.
- Add built-in TUI `/proxy`, `/proxy <profile>`, and `/proxy default`. Open a profile selector for `/proxy`, share metadata-preserving updates across all forms, and cover loading, error, empty, current, unavailable, and busy-session states from `SESSION_PROXY.md`.

## Next

- Add focused configuration, persistence, profile-list, selector, transport, model-flow, and concurrent-isolation tests from `SESSION_PROXY.md`.
- Verify primary, retry, compaction, title, generate, and provider media requests through local HTTP and SOCKS5 fixtures.
- Exercise all four supplied Psiphon and Proton profiles and record measured reachability, egress, and DNS behavior.
- Run focused Core checks and the canonical root `bun run check` before merging the feature branch.
- Extend request-local proxy handling to Effect-based `webfetch` and Code Mode `fetch` with explicit coverage tests.

## Later

- Define adapters for remote MCP, shell child processes, realtime/voice WebSockets, and other network paths that should follow a session.
- Add per-session WebSocket proxying if HTTP fallback is insufficient for a required provider.
- Add project-level profile overlays and config watching if global profiles become limiting.
- Add proxy authentication and secret-reference support without logging credentials.
- Add compatibility adapters for concrete provider custom-fetch implementations.
- Reassess remote or clustered session execution when upstream placement semantics become relevant.

## Completed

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
