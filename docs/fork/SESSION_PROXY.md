# Per-Session Proxy Design

Living architecture document for selecting an outbound proxy per OpenCode session.

**Status:** Implemented for model traffic on branch `session-stats` (upstream baseline `a35f0dc445`). Real Psiphon/Proton endpoints remain unverified; see "Verified Implementation" and "Hypotheses Requiring Executable Verification".

**Upstream baseline:** `a35f0dc445` on `dev`.

## Goal

Allow an individual session to use a selected HTTP/HTTPS or SOCKS5 proxy while other sessions use another proxy or connect directly. Allow the user to switch the profile at any time from the running terminal session with `/proxy`, including an interactive list of the current selection, `Default`, and named profiles. Support concurrent sessions without changing process-global proxy state, and keep the fork easy to update from `anomalyco/opencode`.

The first implementation covers session-owned model traffic: primary calls, retries, compaction, title generation, generate flows, and provider-origin media requests that use the same executor. Tool, MCP, shell, authentication, telemetry, and application-update traffic require their own explicit adapters and are planned separately.

## User-Provided Information

The intended initial proxy targets are:

| Profile | Protocol | Endpoint |
| --- | --- | --- |
| `psiphon-socks5` | SOCKS5 | `192.168.1.55:10808` |
| `psiphon-http` | HTTP proxy for HTTP/HTTPS targets | `192.168.1.55:18080` |
| `proton-socks5` | SOCKS5 | `192.168.1.55:10809` |
| `proton-http` | HTTP proxy | `192.168.1.55:18081` |

Availability, authentication requirements, DNS behavior, and actual egress addresses have not been tested. The HTTP proxy URLs use `http://`; an HTTP proxy can tunnel an HTTPS target with CONNECT. A proxy URL should use `https://` only when the proxy itself expects TLS.

## Verified Facts

Source references below describe the upstream baseline unless noted otherwise.

- `Session.Info` already contains optional arbitrary JSON `metadata` (`packages/schema/src/session.ts:31`, `packages/schema/src/session-metadata.ts:3`). No database column or public SDK field is required to store a profile identifier there.
- Session creation accepts metadata through Core, the HTTP API, and the plugin host (`packages/core/src/session.ts:96`, `packages/protocol/src/groups/session.ts:196`, `packages/core/src/plugin/host.ts:612`). Session update accepts a replacement metadata object (`packages/protocol/src/groups/session.ts:348`).
- Children inherit the parent's metadata when creation input omits it; forks inherit it too (`packages/core/src/session.ts:323`, `packages/schema/src/session-metadata.ts:3`). A child given its own metadata receives that object instead of a merged copy.
- Built-in TUI slash commands with arguments execute locally through `KeymapCommand.run`; they are distinct from server commands sent as model input (`packages/tui/src/component/prompt/index.tsx:1310`). The existing `/rename` command updates a running session directly through `client.api.session.update` (`packages/tui/src/routes/session/index.tsx:1321`).
- The client data store applies `session.metadata.updated` by replacing the whole metadata record, so `/proxy` can display current state without an extra synchronization path (`packages/client/src/solid/data.ts:1006`).
- Primary model calls, retries, compaction, title generation, and generate flows share `SessionModelRequest` (`packages/core/src/session/model-request.ts:437`). It builds `request.http`, scoped HTTP middleware, and optional stateful WebSocket options.
- Every `@opencode/ai` provider HTTP request goes through `RequestExecutor`; caller-scoped middleware is an existing extension point (`packages/ai/src/route/executor-service.ts:46`, `packages/ai/src/route/send.ts:51`). The proposed Core integration does not require changing the AI public API.
- Primary and compaction execution provide `prepared.context`, while title and generate call the AI client without providing it (`packages/core/src/session/runner/step.ts:147`, `packages/core/src/session/compaction.ts:740`, `packages/core/src/session/title.ts:99`, `packages/core/src/session/generate.ts:153`). Proxy selection therefore belongs in `options.http` middleware for uniform model coverage, not only in `prepared.context`.
- Provider-specific AI SDK fetch behavior is forwarded through `model.fetch` (`packages/core/src/model-resolver.ts:634`, `packages/core/src/session/model-request.ts:521`). The built-in forwarder spreads request init into the custom fetch (`packages/core/src/aisdk.ts:326`).
- The default model HTTP layer overwrites `FetchHttpClient.RequestInit` with `{ timeout: false }` (`packages/core/src/effect/app-node-platform.ts:11`). Proxy request init must be merged with this value rather than silently discarded.
- Existing Node client-certificate code establishes an important transport constraint: a dispatcher from the npm `undici` package must be used with that package's own `fetch`, not Node's bundled fetch (`packages/core/src/effect/client-tls/client-tls.node.ts:5`).
- Stateful model WebSockets use a process-global pool and environment-derived HTTP proxy agents (`packages/core/src/session/model-transport.ts:47`, `packages/core/src/effect/websocket-constructor/websocket-constructor.node.ts:9`). They do not currently accept session proxy settings. Omitting the session WebSocket option selects the existing HTTP path.
- The Core package directly depends on `undici@8.12.3` (`packages/core/package.json:167`). The [pinned Undici ProxyAgent documentation](https://raw.githubusercontent.com/nodejs/undici/v8.12.3/docs/docs/api/ProxyAgent.md) confirms support for HTTP, HTTPS, and SOCKS5 and per-request dispatchers. The [pinned Fetch documentation](https://raw.githubusercontent.com/nodejs/undici/v8.12.3/docs/docs/api/Fetch.md) confirms `init.dispatcher`. No global dispatcher or additional SOCKS dependency is required for the Node transport.
- The pinned Bun `bun-v1.4.4` type declarations include per-request `fetch` proxy settings. Its environment-proxy tests reject SOCKS5; they do not establish whether every per-request proxy mode works. Bun is not currently on this machine's `PATH`, so runtime behavior remains unverified.
- Built-in `webfetch` captures the general Effect `HttpClient`, Code Mode calls `globalThis.fetch`, and MCP and shell have separate transports (`packages/core/src/tool/plugin/webfetch.ts:125`, `packages/core/src/codemode/fetch.ts:21`). Model request middleware alone does not route these paths.
- `DialogSelect` supports current-value marking and focus plus customizable empty rendering (`packages/tui/src/ui/dialog-select.tsx:29`, `packages/tui/src/ui/dialog-select.tsx:65`, `packages/tui/src/ui/dialog-select.tsx:183`, `packages/tui/src/ui/dialog-select.tsx:805`). Disabled options are removed from the displayed list (`packages/tui/src/ui/dialog-select.tsx:224`).
- Location-scoped list endpoints use `LocationQuery` and `Location.response(...)`; `websearch.providers` is an existing example (`packages/protocol/src/groups/websearch.ts:10`).

## Decisions

### 1. Store only a profile identifier in session metadata

Use this collision-resistant key:

```json
{
  "opencode-fork.proxyProfile": "psiphon-socks5"
}
```

- Absent key: preserve existing OpenCode network behavior.
- Present key: resolve and validate the named profile before every model request preparation.
- Unknown, malformed, or unsupported profile: fail before any network request. Never fall back to a direct connection.
- Persist the identifier, not the proxy URL or credentials. Resuming after restart uses the current profile definition.
- Children and forks inherit the identifier through existing metadata behavior. A creator supplying metadata must copy any other parent keys it wants to retain.
- Changing metadata affects the next prepared request; an in-flight exchange keeps its established transport.
- Updating an existing session requires read-merge-write of the complete metadata object because `session.update` replaces metadata. Clear the key to return to default behavior.

This avoids `Session.Info` additions and database migration changes. The interactive selector uses the separate read-only list API described below.

### 2. Keep named profiles in fork-owned configuration

Resolve `<Global.config>/opencode-fork.json` through the existing `Global.Service`. Start with one global file; project overlays and config watching are later enhancements.

```json
{
  "proxies": {
    "psiphon-socks5": { "url": "socks5://192.168.1.55:10808" },
    "psiphon-http": { "url": "http://192.168.1.55:18080" },
    "proton-socks5": { "url": "socks5://192.168.1.55:10809" },
    "proton-http": { "url": "http://192.168.1.55:18081" }
  }
}
```

Validate once at this boundary with Effect Schema. Accept only `http:`, `https:`, `socks5:`, and `socks:` initially. Read and validate during request preparation so edits take effect without a server restart. Redact userinfo from logs and errors. Do not write these endpoints into source code or session metadata.

### 3. Add one Location-scoped `SessionProxy` module

Create `packages/core/src/session/proxy.ts` with two responsibilities:

1. Resolve and validate a session's profile.
2. Build request-local HTTP transport state and cache dispatchers by canonical proxy URL plus relevant TLS settings.

The module may export a small Effect `Context.Reference` for the resolved request transport if that simplifies composition. It must not mutate `process.env`, call `setGlobalDispatcher`, or store a mutable global "current proxy". Dispatcher instances can be shared safely by requests resolving to the same transport and must be closed when the owning Location closes.

### 4. Compose proxy handling into `SessionModelRequest.options.http`

Wrap the existing plugin HTTP middleware rather than replacing it. For a selected profile, the wrapper:

1. Reads the request's existing TLS and fetch-init context.
2. Creates or reuses an Undici `ProxyAgent`, including client-certificate settings through `requestTls` when present.
3. Provides the matching npm `undici.fetch` and `dispatcher` to the downstream handler.
4. Prevents the generic client-certificate layer from replacing the proxy dispatcher after its settings have been incorporated.
5. Preserves redirect, timeout, streaming, and plugin response behavior.

Change `withoutBunTimeout` in `packages/core/src/effect/app-node-platform.ts` to merge `{ timeout: false }` into existing `FetchHttpClient.RequestInit` instead of replacing it. This is the only identified change needed in the shared model HTTP layer.

Using `options.http` covers title and generate as well as primary and compaction. It also composes with the existing `RequestExecutor` and avoids changes to `packages/ai` and the required Rust parity work in `packages/ai-rs`.

### 5. Use HTTP for proxied stateful model exchanges initially

When a proxy profile is active, omit the stateful WebSocket option so the existing HTTP transport carries the exchange. Add per-session WebSocket proxying later only after HTTP and SOCKS5 behavior is covered by tests. Realtime/voice transports are outside the first implementation.

### 6. Select profiles through session APIs and one read-only endpoint

Use existing APIs for mutations:

- New session: pass the metadata key in `session.create`.
- Existing session: merge the key through `session.update`.
- CLI: add `--proxy <profile>` to the common session-targeting path so interactive and non-interactive creation use the same behavior.
- TUI: add a built-in `/proxy` command that performs read-merge-write metadata updates.

Add one Location-scoped read-only endpoint for selector data:

```text
GET /api/experimental/proxy
identifier: experimental.proxy.list
query: LocationQuery
response: Location.response(Schema.Array(ProxyProfile))
```

`ProxyProfile` contains `{ id, url }`. Define its transport-safe shape in Schema, its experimental group in Protocol, and a small Server adapter over `SessionProxy`; do not expose Core to client runtime code. Remove URL userinfo before returning entries. This endpoint lists configuration and does not claim that an endpoint is reachable.

`Default` is a local selector option, not a configured profile. The current selection comes from session metadata. Direct `/proxy <profile>` selection checks the same list for immediate feedback; Core validation remains authoritative because SDK and plugin callers can set metadata directly and configuration can change after selection. Validate before session creation where possible.

### 7. Support interactive switching with `/proxy`

Implement a local TUI `KeymapCommand`, following `/rename`, in a fork-owned command module with one registration near the other session commands. Do not implement a server prompt command: those become model input and cannot reliably mutate local session state.

Use one selection routine for both direct arguments and dialog results. It reads the latest session metadata, preserves every unrelated key, and either writes the profile identifier or removes only the fork key for `Default`.

| Input | Behavior |
| --- | --- |
| `/proxy` | Fetch profiles and open `DialogSelect` with `Default` and every configured profile. Show redacted endpoint URLs, mark the current profile, and focus it; mark and focus `Default` when the metadata key is absent. |
| `/proxy <profile>` | Check the named profile against the list, then merge `opencode-fork.proxyProfile` into the latest metadata and persist it with `session.update`. |
| `/proxy default` | Remove only the proxy key, preserving every other metadata key, and return to existing OpenCode transport behavior. |

Selector behavior:

- While loading, show a loading state and prevent selection. On list failure, show an error toast without changing metadata.
- With no configured profiles, still show `Default` and explain that no proxy profiles are configured.
- If metadata names a profile missing from the returned configuration, show `Current profile "<id>" is unavailable` separately in the dialog and focus `Default`. Do not create a disabled row because `DialogSelect` omits disabled options from display.
- After a successful update, close the dialog and show a toast stating that the selection applies to the next model request. On update failure, show an error toast and retain the previous selection.

The command is accepted while a session is busy. Metadata updates take effect immediately, and the next prepared model request or retry resolves the new profile. An already active HTTP stream and its established connection continue; the command does not interrupt model output or running tools. Core reports unknown or unavailable profiles without direct fallback.

One-off URL input and automatic interruption/retry are separate enhancements.

## Verified Implementation (branch `session-stats`)

**Verified by code inspection, type checks, and automated tests:**

- Schema: `packages/schema/src/proxy.ts` defines `Proxy.Profile` (`{ id, url }`) and `Proxy.MetadataKey = "opencode-fork.proxyProfile"`; exported from `@opencode/schema`.
- Core service: `packages/core/src/session/proxy.ts` exports `SessionProxy.Service`/`node` (Location node, deps `FSUtil.node`, `Global.node`). It reads `<Global.config>/opencode-fork.json` on every `list`/`resolve` call, accepts `http:`, `https:`, `socks5:`, `socks:`, rejects paths/queries/fragments, rejects the reserved name `default`, sorts profiles by id, redacts URL userinfo for `list`, and caches one Undici `ProxyAgent` per canonical URL + TLS tuple with a Location-scoped finalizer that closes them.
- Node runtime adapter: `packages/core/src/session/proxy-agent.ts` uses the deep `undici/index.js` import (`ProxyAgent` + matching `fetch`) and passes client certificates through `requestTls`. `#proxy-agent` conditional import maps `workerd` to a stub (`proxy-agent.workerd.ts`) that fails closed with a descriptive error; `bun run probe:workerd` succeeds in `packages/server`.
- Transport composition: `packages/core/src/session/proxy-transport.ts` builds the request middleware: it reads `AI.CurrentTls`, obtains the dispatcher from `SessionProxy.Service.agent`, merges `FetchHttpClient.RequestInit` (`timeout:false` from `withoutBunTimeout`, `redirect` policy for TLS), and sends through Undici fetch. `SessionModelRequest` resolves the profile from `session.metadata[Proxy.MetadataKey]` before building the request, fails with `AIError.ProviderConfiguration` for missing/invalid profile, missing proxy service, or `model.fetch !== undefined` (fail-closed, no direct fallback), wraps plugin HTTP hooks around the proxy sender, and omits the stateful WebSocket option while a proxy is active.
- Shared HTTP layer: `packages/core/src/effect/app-node-platform.ts` `withoutBunTimeout` now merges `{ timeout: false }` into any existing `FetchHttpClient.RequestInit` instead of replacing it.
- Protocol/Server: `packages/protocol/src/groups/proxy.ts` defines group `server.proxy`, endpoint `GET /api/experimental/proxy` (`proxy.list`, OpenAPI id `experimental.proxy.list`, `LocationQuery`, `Location.response(Schema.Array(Proxy.Profile))`, error `ServiceUnavailableError`) and `POST /api/experimental/proxy/test` (`proxy.test`, id `experimental.proxy.test`, payload `Proxy.TestInput`, `Location.response(Proxy.TestResult)`). `packages/server/src/handlers/proxy.ts` adapts `SessionProxy.Service.list` and `ProxyProbe.Service.probe` (unknown/invalid profile → 400, probe failure → 503); registered in `packages/server/src/handlers.ts`.
- Proxy probe (D-018, D-020, D-021): `POST /api/experimental/proxy/test` is served by fork-owned `ProxyProbe` (`packages/core/src/session/proxy-probe.ts`), a Location node depending on `Session`, `SessionRunnerModel`, `SessionModelRequest`, `Plugin`, `Model`, `SessionProxy`, `Location`, and `aiClient`. `probe(profile?)` validates the profile through `SessionProxy.resolve` before creating a session, waits up to 10 s for plugin activation and the model catalog, picks a free OpenCode model (`big-pickle`, `deepseek-v4.1-flash-free`, `muse-spark-1.3-contributor-free` preferred), creates a temporary session (`title: "Proxy probe"`, deny-all permissions, `metadata["opencode-fork.proxyProfile"]` when a profile is given) with a fresh session ID, slug, and metadata on every call, prepares one request via `SessionModelRequest.generate` (`[Message.user("Reply with OK")]`) and sends exactly one `AI.generate` (10 s request timeout, 15 s overall) with no retry; the session is removed in `Effect.ensuring`. Results: `verdict: "free"` on success, `"quota"` for a `QuotaExceeded` `FreeUsageLimitError` (`ok: true`, status 429), `"error"` otherwise with a sanitized message; `timings { resolveMs, requestMs, totalMs }`; server logs `proxy test timing` with `sessionID` and `model`. `SessionProxy.Service.test(id?, url?)` (raw fetch probe, same verdicts and timings, 10 s timeout) remains in `packages/core/src/session/proxy.ts` and is still covered by its own tests. Schema types `Proxy.TestInput`/`Proxy.TestResult`/`Proxy.TestVerdict`/`Proxy.TestTimings` live in `packages/schema/src/proxy.ts`.
- Generated clients: `bun run generate` in `packages/client` (after `bun run generate` in `packages/protocol`) updated TypeScript and Rust clients; the promise client exposes `client.api.experimental.proxy.list({ location })` returning `{ location, data }` and `client.api.experimental.proxy.test({ location, profile })`.
- TUI: `packages/tui/src/component/session-proxy.tsx` implements `/proxy` (DialogSelect with `Default` + profiles, current marker, loading/locked, error, empty, unavailable-current states), `/proxy <profile>` / `/proxy default` (read-merge-write metadata preserving unrelated keys, toast on success/failure, no update on unknown profile), and the `Shift+T` action (`session.proxy.test`, keybind in `packages/tui/src/config/keybind.ts`) that tests the highlighted profile without closing the dialog, shows the running stage with seconds, and records `F`/`Q`/`E` verdict markers from `packages/tui/src/component/proxy-test-state.tsx` (TUI storage `proxy-tests`). Proxy and PXPool menu failures are logged with `useLog` (`role=cli`). `packages/tui/src/component/session-pxpool.tsx` implements the PXPool lease and catalog dialogs, including the catalog `Shift+T` probe (reuse a session lease or enable an `ephemeral` probe-only lease, show the stage with seconds, cap the tunnel wait at 20 s and the probe request at 20 s, call `POST /api/experimental/proxy/test` (server-side native probe budget: 10 s request, 15 s overall, 10 s cold-Location activation), release a probe-only lease; plain letters keep filtering the catalog). `packages/tui/src/app.tsx` registers `session.proxy` (`slash: { name: "proxy", arguments: true }`) and removes the `enabled` filter from `session.slug`/`session.stats`; those commands now show a warning toast when no session is open, so all three are visible on the home screen.
- Pre-session selection (D-015): `packages/tui/src/context/pending-proxy.tsx` holds the pending profile; `DialogProxy`/`runProxyCommand` support a session-less mode listing profiles for the current location and storing the pending value; `Prompt` (`packages/tui/src/component/prompt/index.tsx`) consumes it on session creation and passes `metadata["opencode-fork.proxyProfile"]` to `data.session.create`, which now accepts `metadata` in `packages/client/src/solid/data.ts`. On home the toast reads "for the next session"; in-session behavior is unchanged.
- Tests added and passing:
  - `packages/core/test/session-proxy.test.ts` — config parsing, redaction, fail-closed errors, agent caching/close, probe success against a local fixture, failure for an unreachable profile, and `free`/`quota`/`error` verdicts with timings (7 tests).
  - `packages/core/test/session-proxy-probe.test.ts` — native probe through a fresh temporary session and its removal, fresh identity/metadata per probe, free-limit refusal as `quota` without retry, network failure as `error` with one request, missing free model, fail closed for an unknown profile (6 tests).
  - `packages/core/test/session-model-request-proxy.test.ts` — no-profile pass-through, unknown profile, malformed metadata, custom `model.fetch`, proxy middleware and WebSocket omission (4 tests).
  - `packages/server/test/proxy.test.ts` — endpoint list/redaction, 503 on invalid config, probe result through the endpoint, 400 on an unknown profile (4 tests).
  - `packages/tui/test/session-proxy.test.tsx` — home visibility, selector selection + metadata preservation, direct `/proxy <profile>`, `/proxy default`, unknown profile, home selector flowing into session creation, home `/proxy <profile>`/`default` pending selection, `Shift+T` probe OK/failure without closing the dialog, PXPool catalog `Shift+T` probe releasing a probe-only lease (9 tests).
  - Existing fork tests still pass: `session-stats`, `session-slug` (TUI), `session-usage`, `debug-session-slug` (server), `session-model-request-hooks` (core).
- Type checks passed: `bun run typecheck` in `packages/core`, `packages/server`, `packages/tui`; `packages/protocol` experimental identifier test passed; `probe:workerd` passed.

**Not yet verified (hypotheses / pending executable checks):**

- Live HTTP/HTTPS/SOCKS5 streaming through a real local proxy fixture (including CONNECT and TLS). The four user-supplied Psiphon/Proton endpoints were probed through the fork's Undici transport against the OpenCode free-model endpoint on 2026-12-21: all four returned `ok: true` (HTTP 429 `FreeUsageLimitError`), confirming reachability; egress and DNS behavior measurements remain pending.
- Real provider flows (primary, retry, compaction, title, generate, provider media) through a proxy; only preparation/middleware selection is covered by unit tests.
- Concurrent sessions with different proxies and a direct session at the same time.
- `model.fetch` fail-closed covers providers with custom fetch; compatibility adapters are still deferred.
- CLI `--proxy <profile>` creation flag is not implemented; selection works through session metadata and the TUI.
- WebSocket proxying and non-model traffic (tools, MCP, shell, webfetch, Code Mode fetch) are not proxied.
- Bun runtime selection of the `#proxy-agent` default (undici) branch was exercised only by the core tests running under Bun 1.4.4 (agent creation, not an actual request through it).
- The pre-session selection flow was exercised by automated TUI tests and the rebuilt binary contains it, but it has not been walked through interactively in the installed TUI.

## Rejected or Deferred Alternatives

| Option | Assessment |
| --- | --- |
| Mutate `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` around a request | Rejected: process-global state is unsafe for concurrent sessions and cannot provide reliable request isolation. |
| Call `setGlobalDispatcher` per session | Rejected: same process-global race and cross-session leakage. |
| Run one OpenCode server process per proxy | Deferred operational fallback: little code reuse risk, but heavier lifecycle and does not provide per-session selection within one server. |
| Change provider `baseURL` to a gateway | Deferred: this configures a provider gateway rather than routing the original provider connection through the selected local proxy. |
| Add proxy options to `@opencode/ai` | Deferred: Core already owns Session context and middleware; changing AI would also require Rust capability parity. |
| Add proxy fields to `Session.Info` or extend its update contract | Deferred: existing opaque metadata already satisfies persistence, mutation, and inheritance. The separate read-only profile-list API does not require session schema changes. |
| Transparently proxy every tool and child process | Deferred: each transport needs an explicit adapter; arbitrary shell commands also require per-process environment or OS-level isolation. |

## Custom Fetch Constraint

A provider-specific terminal `model.fetch` can bypass the default AI HTTP layer. Passing an npm Undici dispatcher to an arbitrary custom fetch is unsafe: Node's bundled fetch cannot use that dispatcher, and a custom function may ignore unknown init fields.

For the first implementation, detect `model.fetch` together with a selected proxy and fail with a descriptive configuration error before sending. Add compatibility adapters only for concrete provider fetch implementations after tests demonstrate how they terminate requests. This fail-closed rule prevents an accidental direct connection.

## Hypotheses Requiring Executable Verification

- The deep npm `undici/index.js` import works under the pinned Bun runtime for streaming HTTP, HTTPS, SOCKS5, and `requestTls`. The existing Node client-certificate path uses this import, but Bun currently selects a different TLS implementation.
- The existing HTTP fallback supports every provider policy that can select a stateful WebSocket. Test representative providers before enabling the fallback broadly.
- Provider-origin URL media downloads inherit the same scoped HTTP middleware in every relevant route. Add a focused test rather than inferring this only from the executor contract.
- Concurrent requests using separate dispatchers remain isolated when title generation and a primary session call run concurrently.

These are implementation checks, not established facts.

## Test Plan

Before writing or changing tests, load the repository's `unit-tests` skill and follow package-specific test rules.

- Configuration: valid HTTP/HTTPS/SOCKS5 profiles, malformed URLs, unknown profiles, invalid metadata values, and credential redaction.
- Profile-list API: Location routing, response shape, deterministic entries, removal of URL userinfo, and configuration errors without credential leakage.
- Persistence: creation, resume, child inheritance, fork inheritance, explicit child override, and metadata-preserving updates.
- TUI command: `/proxy` opens the selector; current and `Default` highlighting; redacted endpoints; loading, list-error, and empty-profile states; unavailable current profile; direct and dialog selection; `/proxy default`; unrelated metadata preservation; update-error toasts; and execution while busy.
- Hot switching: an active stream keeps its original transport while the next request and a later retry use the newly selected profile.
- Transport: local HTTP and SOCKS5 proxy fixtures, HTTPS CONNECT, streaming responses, dispatcher reuse and shutdown, and no direct fallback after proxy failure.
- Model flows: primary, retry, compaction, title, generate, provider media download, and WebSocket-to-HTTP fallback.
- Isolation: two concurrent sessions with different proxies plus a direct session; include concurrent title generation.
- Compatibility: provider TLS, redirect policy, timeout merging, custom-fetch rejection, Node runtime, and Bun runtime.
- Real endpoints: run all four user-provided profiles against a controlled echo/IP endpoint and record results separately from fixture tests.
- Generated clients: after adding the Protocol/Server API, run `bun run generate` from `packages/client`; never edit generated files manually.
- Standard checks: focused tests and `bun typecheck` from affected package directories, then `bun run check` from the repository root after installing the pinned toolchain.

## Upstream Synchronization Strategy

Use `dev` as the fork integration branch and short-lived feature branches such as `session-proxy`. Keep `origin` as the fork and `upstream` as `anomalyco/opencode`.

For a published integration branch, prefer merge commits over rebasing or force-pushing:

```sh
git fetch upstream
git switch dev
git merge upstream/dev
# Resolve conflicts, run checks, then push origin dev.
```

Keep the expected fork surface small:

- Fork-owned: `packages/core/src/session/proxy.ts`, a TUI proxy command/dialog module, a proxy profile Schema module, a proxy Protocol group, a small Server route adapter, focused tests, and `docs/fork/*`.
- Small upstream touchpoints: `packages/core/src/session/model-request.ts`, `packages/core/src/effect/app-node-platform.ts`, the common CLI session-target path, one command registration in `packages/tui/src/routes/session/index.tsx`, API group and Server route registration, and the root `AGENTS.md` fork section.
- Generated: client SDK and Rust API outputs refreshed through the standard generator; never edit them manually.
- Avoid during the first implementation: session schema/database changes, `packages/ai`, `packages/ai-rs`, and provider-specific modules.

After each upstream merge:

1. Review conflicts in the touchpoints above and preserve both upstream transport fixes and request-local proxy behavior.
2. Review `git diff upstream/dev...dev --stat` for unexpected growth in fork-owned changes.
3. Run proxy isolation tests before the general checks; upstream changes to `SessionModelRequest`, `RequestExecutor`, fetch init, TLS, or WebSocket pooling require particular scrutiny.
4. If Protocol or Server API composition changed, regenerate clients with `bun run generate` from `packages/client` and review the generated diff.
5. Update this document's baseline and the backlog, and record any architecture change in `DECISIONS.md`.
