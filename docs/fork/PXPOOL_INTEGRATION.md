# PXPool Integration Design

Design for integrating the fork with the PXPool LAN API (`PXPool LAN API v1`) so sessions can use PXPool-managed proxy accesses on demand.

**Status:** Phase 1 implemented (D-017); policy selectors and check/CLI actions remain Phase 2.

**Verified implementation (D-017):** fork-owned files are `packages/schema/src/pxpool.ts`, `packages/core/src/session/pxpool.ts`, `packages/protocol/src/groups/pxpool.ts`, `packages/server/src/handlers/pxpool.ts`, and `packages/tui/src/component/session-pxpool.tsx`; tests are `packages/core/test/session-pxpool.test.ts`, `packages/server/test/pxpool.test.ts`, and the PXPool case in `packages/tui/test/session-proxy.test.tsx`. Live verification reused the existing `proton:ca-free-21` instance through the OpenCode-checked selection; a Psiphon enable attempt failed inside PXPool after 90 s and surfaced sanitized. See D-017 for verified details and remaining Phase 2 items.

**Related documents:** [SESSION_PROXY.md](SESSION_PROXY.md), [DECISIONS.md](DECISIONS.md) (D-016), [BACKLOG.md](BACKLOG.md).

## Goal

Let an OpenCode fork session use a PXPool access (Psiphon, Proton, VPN Gate, Lantern, Cloudflare WARP, or standard WARP) as its per-session proxy:

1. List/select a PXPool access or a configured selection policy from `/proxy` (including the home screen before the first message).
2. Ask PXPool to enable the access on local ports and wait for the asynchronous job to finish.
3. Store the selection in the existing session metadata (`opencode-fork.proxyProfile`) so model requests go through the enabled local proxy.
4. Release the PXPool instance when it is no longer needed, without touching instances owned by other clients.

The integration must keep the existing static `opencode-fork.json` profiles working, fail closed on unavailable proxies, and preserve the fork's low-conflict upstream synchronization strategy.

## User-Provided Information (PXPool API Summary)

From the PXPool LAN API v1 document:

- Base URL: `http://192.168.1.55:8765` (server-local: `http://127.0.0.1:8765`). LAN-only, trusted network; no Internet publication.
- All `/api/v1/*` requests require `Authorization: Bearer <token>`. The token is on the server at `~/.config/pxpool/web-token` (mode `0600`) and can be printed with `ssh server pxpool web`. It must not be placed in URLs, query strings, cookies, or logs.
- Requests with a foreign `Origin` or `Sec-Fetch-Site` are rejected with `403`; a direct server-side HTTP client is required.
- Endpoints: `GET /api/v1/servers` (catalog, `?refresh=1` forces VPN Gate refresh), `GET /api/v1/status`, `GET /api/v1/instances`, `GET /api/v1/logs?n=50`, `GET /api/v1/jobs/<job-id>`, `POST /api/v1/servers/<family>/<selector>/enable`, `POST /api/v1/servers/<family>/<selector>/check`, `POST /api/v1/instances/<instance-id>/disable`, `POST /api/v1/instances/all/disable`, `POST /api/v1/proton/switch`.
- `enable` body: `{"port": 19010, "socks_port": 19011}` (Lantern uses one mixed port). Returns `202` with a job; the caller polls `job.url` until `succeeded`, `failed`, or `unknown`. `succeeded` carries `result.instance` with `http_port`, `socks_port`, `exit_ip`, `exit_ips`, `status`, `alive`.
- Ports: `1024–65535`, not in `{10808, 10809, 10812, 18080, 18081, 18092}`. For non-Lantern families `socks_port` must differ from `port`.
- One worker serializes `enable`/`disable`/`check`/`switch`; queue limit is 8 (`429` when full); operation timeout is 900 seconds. Do not send a duplicate enable while a job is active.
- Constraints exposed per catalog entry: `mixed_port` (Lantern), `shared_tunnel` (Proton uses the shared `tun0`, so selecting a Proton country switches the main Proton access), `standard_access_only` (`warp:direct`), `automatic_selection` (`cloudflare:auto`, `lantern:auto`).
- Catalog entries include `capabilities.can_enable`, `capabilities.can_check`, `checks.summary`, `checks.opencode`, `checks.fraud_score`, `checks.latency_ms`, `status.state`, `status.instances`, `status.standard_access_id`, `exit.ip`, `exit.ips`. `null` in checks or exit IP means "no data", not PASS; `stale`/`warnings` mean metadata is stale.
- Error codes: `400` validation, `401` bad/missing token, `403` cross-origin, `404` unknown route/job, `405` method, `409` check without active instance/standard access, `413` body > 16 KiB, `415` non-JSON, `429` queue full, `503` job store unavailable.
- `POST` bodies must be `application/json`, at most 16 KiB.

## Verified Facts

Checked during the design investigation (2026-12-20) from this machine and the PXPool server:

- `GET http://192.168.1.55:8765/api/v1/servers` without a token returns `401 {"error":"authentication required"}`, confirming the API is reachable from the workstation and enforces bearer auth.
- The server has `~/.config/pxpool/web-token` with mode `600` and size 44 bytes; the token file is **not** present locally at `~/.config/pxpool/web-token`. Local token provisioning is therefore a required setup step or the fork must read it from a configured path/environment.
- With the server token, the live catalog contained 527 entries: psiphon 428, vpngate 82, lantern 10, proton 5, cloudflare 1, warp 1. All entries advertised `supports_http: true` and `supports_socks: true`. Ten entries had `checks.summary.verdict == "PASS"`; seven had both `PASS` and `checks.opencode.verdict == "OK"`. `warnings.vpngate`/`stale.vpngate` reported stale cached VPN Gate data.
- `GET /api/v1/instances` returned three alive instances: `s-20261206-1434-bc6b` (proton, `mx-free-10`, HTTP 18200, SOCKS 18201, manual), `s-20261206-1508-1023` (proton, `ca-free-21`, HTTP 18202, SOCKS 18203, manual), and `s-20261219-0740-9615` (cloudflare, HTTP 19012, SOCKS 19013, owner `api`).
- Existing instance `19012/19013` worked from this machine: `curl -x http://192.168.1.55:19012 https://api.ipify.org` returned 200 with `104.28.226.170`; `curl -x socks5h://192.168.1.55:19013 https://api.ipify.org` returned 200 with the same IP. Repeated requests changed the egress IP, consistent with the automatic WARP selection.
- The fork's pinned Undici `ProxyAgent`/`fetch` (`undici@8.12.3`) successfully sent `https://api.ipify.org` through both `http://192.168.1.55:19012` and `socks5://192.168.1.55:19013` from Bun 1.4.4, returning 200. Undici's `Socks5ProxyAgent` encodes hostnames as SOCKS5 `ATYP=0x03` (domain), so `socks5://` performs remote DNS resolution (effectively `socks5h`). The fork's `SessionProxy.parseUrl` accepts `socks5:`/`socks:` and rejects `socks5h:`; dynamic PXPool profiles should use `socks5://` (or we may add `socks5h:` as an alias later).
- PXPool server implementation inspection (`~/Projects/pxpool/server/pxpool-web.py`, `pxpool-api.py`, `pxpool-spawn.py` over SSH) confirmed: `enable` runs `pxpool-spawn.py` with `--manual --owner api --http-port ... --socks-port ...`; one worker serializes operations; jobs survive restart as `unknown`; disable closes instances via `pxpool-spawn close`; `MAX_INSTANCES = 6`; `used_ports()` checks listeners via `ss -tln` and existing spawn states; spawn rejects occupied or standard ports; Proton `spawn-proton --country` switches the shared `tun0`; Lantern rejects distinct HTTP/SOCKS ports; `proton` catalog matching uses `config_id`.
- The fork currently has static per-session proxy support: `packages/core/src/session/proxy.ts` reads `<Global.config>/opencode-fork.json`, resolves profiles, caches Undici handles, and fails closed; `packages/core/src/session/model-request.ts` resolves `session.metadata["opencode-fork.proxyProfile"]` before every prepared model request and composes request-local HTTP middleware; `packages/tui/src/component/session-proxy.tsx` implements `/proxy` selector/direct/default plus home-screen pending selection; `packages/protocol/src/groups/proxy.ts` and `packages/server/src/handlers/proxy.ts` expose `GET /api/experimental/proxy`.
- The TUI has `PendingProxyProvider` for choosing a proxy before session creation; the first composer submit passes it as session-create metadata. This mechanism can carry a `pxpool:<access>` profile id unchanged.
- Core has a direct `httpClient` platform node (`@opencode/util/effect/app-node-platform`) and `FSUtil`/`Global` services; `SessionEvent.Deleted` and `SessionEvent.MetadataUpdated` exist, so lease cleanup and session-lifecycle reactions are feasible without new upstream event types.
- Core session metadata is replaced on `session.update`; `session.metadata.updated` events carry the full metadata object. Existing proxy code already performs read-merge-write to preserve unrelated keys.

## Integration Architecture

### 1. Profile namespace and metadata

Keep one session metadata key and one selection model:

```json
{
  "opencode-fork.proxyProfile": "pxpool:psiphon:31.3.154.204"
}
```

- Static profiles remain `<id>` from `opencode-fork.json` (`proxies.<id>.url`).
- PXPool profiles use the reserved prefix `pxpool:` followed by the PXPool access id (`family:selector`), for example `pxpool:cloudflare:auto` or `pxpool:proton:ca-free-21`.
- Reject static profile ids starting with `pxpool:` to keep the namespace unambiguous.
- `SessionProxy.resolve(id)` dispatches: `pxpool:` ids go to the PXPool lease registry; all other ids use the existing config file path. `SessionModelRequest` does not change: it already resolves metadata profiles before each prepared request and fails closed on resolution errors.
- The same metadata value works for session selection, pre-session pending selection, forks/children inheritance, and session resume.

### 2. Lease model

A PXPool access is not a fixed URL; enabling it creates an instance on the PXPool server with local ports. Model this as a lease owned by the fork's Core process:

```ts
interface Lease {
  id: string // fork-local lease id
  profileId: string // "pxpool:<accessId>"
  accessId: string // "family:selector"
  instanceId: string // PXPool instance id, e.g. "s-..."
  owned: boolean // true only if this fork created the instance
  host: string // PXPool host from baseUrl
  httpPort: number
  socksPort: number
  httpUrl: string // "http://192.168.1.55:19100"
  socksUrl: string // "socks5://192.168.1.55:19101"
  exitIp?: string
  exitIps: string[]
  transport: "http" | "socks5" // preferred URL for model traffic
  status: "starting" | "active" | "releasing" | "failed" | "released"
  ephemeral?: boolean // probe-only lease, never reused as a session proxy
  cancelRequested?: boolean // release requested while the enable job was running
  sessionID?: string // optional binding for refcounting
  createdAt: number
  updatedAt: number
  error?: string // sanitized user-facing error
}
```

Lease rules:

- **Reuse before create.** Before calling `enable`, inspect `GET /api/v1/instances` (or the catalog's `status.instances`) for an alive instance matching the same access (`family`, `server`/`config_id`, ports). If one exists, create a lease with `owned: false` and use its ports without calling `enable`. Never disable an instance with `owned: false`.
- **One lease per access.** Multiple sessions selecting the same access share one lease; `owned` and `instanceId` stay with the lease. Use an in-process single-flight map keyed by `accessId` so concurrent selections do not submit duplicate `enable` jobs.
- **Ownership tracking.** Only disable instances whose lease has `owned: true` and whose `instanceId` is recorded in the fork's lease state. Instances with `owner: "api"` created by other clients must not be touched.
- **Persist leases.** Store leases in `<Global.state>/opencode-fork-pxpool.json` (mode `0600`, atomic replace). On service start, reconcile the file with `GET /api/v1/instances`: drop leases whose instance is gone; keep active leases; if a recorded lease's owner process is no longer alive, optionally release it (configurable). On graceful shutdown, disable all leases owned by this process (default; configurable with `pxpool.releaseOnExit`).
- **Release policy.** Switching a session away from a PXPool profile or deleting the session decrements the lease reference; when no session references the lease, release it. To avoid killing an in-flight model stream, schedule release after a short idle grace period (for example 60 seconds) or on explicit release. `owned: false` leases are simply dropped from the registry without calling disable. Persist `releasing` state so a crash during release is reconcilable.
- **Fail closed when not active.** `SessionProxy.resolve("pxpool:<access>")` succeeds only when an active lease exists for that profile. If no active lease exists (for example after restart or release), model requests fail with an actionable message: "PXPool access is not enabled for profile ...; run /proxy to enable it." Do not silently fall back to direct traffic.

### 3. Core service: `SessionPxpool`

Add fork-owned Core modules, for example `packages/core/src/session/pxpool.ts` (plus a small HTTP client and lease store if split for readability):

- **Config loading** from the fork-owned `opencode-fork.json` (same file as static proxies, separate `pxpool` section). Keep static `proxies` parsing independent so a PXPool config problem does not break static profiles.
- **Direct HTTP client** for PXPool management traffic. Use the platform `httpClient`/direct fetch (not `AIHttpClient` and not session proxy middleware). Set `Authorization: Bearer <token>` and `Content-Type: application/json` for POST. Do not send `Origin`/`Sec-Fetch-Site`/cookies. Never log or return the token; read the token file per request (or on mtime change) so rotation works without restart.
- **API methods:** `catalog(refresh?)`, `instances()`, `status()`, `enable(accessId, ports)`, `disable(instanceId)`, `check(accessId)`, `job(jobId)`, `waitJob(jobId)`.
- **Catalog cache:** cache `GET /api/v1/servers` in memory for a short TTL (for example 60 seconds) and expose a refresh option. The catalog is ~794 KB; never fetch it on each model request. Model-request resolution reads only the lease registry.
- **`ensureLease(profileId, options)`:** validate access against the catalog (`capabilities.can_enable`; reject `warp:direct`), reuse an existing alive instance or an existing lease, allocate ports, POST `enable`, and run the job poller. Job polling uses 1–2 second intervals, respects the 900-second operation timeout, and stops on `succeeded`/`failed`/`unknown`. For `unknown`, re-read `/instances`/catalog and report the authoritative state. On `failed`, surface `result.code`, `guidance`, and `cleanup_required` without raw command output; do not loop immediate retries. On `429`/`409` back off and re-read instances/catalog.
- **Port allocation:** choose a pair from a fork-owned range, default `19100–19199`, excluding the standard ports, ports currently used by PXPool instances, and ports reserved by any lease that is not `failed` or `released` (including a `releasing` lease whose enable job is still running; the chosen ports are recorded on the lease before the enable request is sent). For Lantern (`mixed_port: true`) use one port (omit `socks_port` or pass the same port). If PXPool rejects a candidate as occupied (`400`), advance to the next candidate a bounded number of times; do not retry failed tunnel jobs blindly.
- **Constraints:** for Proton (`shared_tunnel: true`), reject switching to a different Proton access while another active Proton lease/session exists (or require explicit opt-in in config) so sessions do not silently change each other's exit. Surface `mixed_port`, `automatic_selection`, `standard_access_only`, and `requires_privileged_setup` warnings in catalog/lease data.
- **Capacity:** before enabling, check alive instance count against PXPool's limit (6); if full, return an actionable error instead of filling the queue. The PXPool server remains authoritative if the race is lost.
- **Lease invalidation:** when a lease is released or replaced, close/invalidate cached Undici dispatchers for its URLs in `SessionProxy` (or include the lease id in the agent cache key so a new lease on reused ports never reuses a stale agent).
- **Session lifecycle:** subscribe to `SessionEvent.Deleted` to drop session references and release unowned leases; optionally react to `SessionEvent.MetadataUpdated` to track references when sessions switch profiles.
- **Runtime guard:** PXPool integration is Node/server-side. On unsupported runtimes (workerd), fail closed with a clear "PXPool integration is unavailable in this runtime" error; use a conditional module/stub like the existing `#proxy-agent` pattern.

### 4. SessionProxy integration

Minimal changes, all in fork-owned files:

- `packages/core/src/session/proxy.ts`:
  - reserve the `pxpool:` prefix in static profile validation;
  - make `resolve(id)` delegate `pxpool:` ids to `SessionPxpool` (use `Effect.serviceOption` so tests and runtimes without the PXPool service still work for static profiles);
  - add a way to invalidate/evict cached agent handles for a URL/lease when a lease is released.
- `packages/core/src/session/proxy-transport.ts` and `packages/core/src/session/model-request.ts`: no changes needed for model traffic; they already consume `Resolved.url` and compose request-local middleware.
- `SessionProxy.node` dependency graph adds the fork-owned `SessionPxpool.node` (or the PXPool service is looked up optionally to keep existing tests/layers unchanged).

### 5. Protocol and Server API

Expose PXPool operations through fork-owned experimental endpoints (so the TUI and future CLI do not handle the PXPool token):

- `GET /api/experimental/pxpool/catalog` — compact catalog for UI selection: `generatedAt`, `warnings`, `stale`, `servers` (id, family, channel, server, country, exit IPs, checks summary/opencode/fraud/latency, status state/instances/standard access, capabilities/constraints), and configured policy selectors. Supports optional `refresh=1`.
- `GET /api/experimental/pxpool/leases` — current leases with status, access id, instance id, ports, URLs, exit IPs, ownership, sanitized error. Never include the token.
- `POST /api/experimental/pxpool/leases` — body `{ profileId?: string, accessId?: string, selector?: string, sessionID?: string, transport?: "http" | "socks5" }`. Validate synchronously (access exists/can_enable, capacity, Proton conflict, selector resolves) and start the asynchronous enable job; return the lease (`starting` or `active`). Errors map to `InvalidRequestError` (400), `ConflictError` (409 for queue/Proton conflict/check state), `ServiceUnavailableError` (503 for PXPool auth/network/config errors).
- `GET /api/experimental/pxpool/leases/:id` — poll lease status/progress.
- `POST /api/experimental/pxpool/leases/:id/release` — body `{}` or `{ sessionID?: string }`; schedule release (idempotent).
- Phase 2: `POST /api/experimental/pxpool/servers/:id/check` (or `leases/:id/check`) to run a full checker and refresh catalog checks.

Use the existing `LocationQuery`/`Location.response` pattern (PXPool config is global, but responses should match the existing experimental proxy endpoints), fork-owned Protocol group (`packages/protocol/src/groups/pxpool.ts`), Server handler (`packages/server/src/handlers/pxpool.ts`), and register them in `packages/protocol/src/api.ts` and `packages/server/src/handlers.ts`. Regenerate clients with `bun run generate` from `packages/client` (including the Rust client; `rustfmt` is available). Schema types live in fork-owned `packages/schema/src/pxpool.ts` and are exported from the schema package.

### 6. TUI flow

Extend the existing `/proxy` command/dialog rather than adding a second command:

- **Main `/proxy` selector** lists `Default`, static profiles from `opencode-fork.json`, configured PXPool selectors (policy names), and an entry to browse the PXPool catalog. Show the current selection; for a PXPool profile show the active lease summary (access, ports, exit IP, owned/reused).
- **PXPool catalog dialog** (`DialogPxpool`) loads `GET /api/experimental/pxpool/catalog` with a spinner, shows `warnings`/`stale`, supports search and family/country filtering, and displays per-access `channel`, country, exit IP, `PASS`/`FAIL`/unknown, `opencode` verdict, fraud score, and constraints. Entries with `can_enable: false` (`warp:direct`) are hidden or marked unavailable. Verified implementation (D-019, D-020, D-022): by default only `verified` accesses (live instance or successful local probe within 24 h) are listed; `dead` accesses (failed probe or failed tunnel start within 6 h) are hidden unless `Ctrl+O` (`session.proxy.show_all`) shows all. `Shift+T` probes the highlighted access through a session lease or an `ephemeral: true` probe-only lease (released afterwards) via `POST /api/experimental/pxpool/probes`, shows the stage with elapsed seconds (`checking existing leases` → `enabling PXPool access` → `waiting for the tunnel` capped at 20 s → `probing OpenCode through the proxy` capped at 20 s), logs stage timings, and renders `F`/`Q`/`E` verdict markers from TUI storage `proxy-tests`; plain letters continue to filter. Selecting an access probes it and applies the profile only when the probe passes. Releasing a `starting` owned lease sets `releasing`/`cancelRequested` and defers the PXPool disable until the enable job completes. Health persists in `<Global.state>/opencode-fork-pxpool-health.json`.
- **Selection flow:** selecting an access or selector calls `POST /api/experimental/pxpool/leases`; if the lease is `starting`, show a progress dialog with a spinner and poll `GET /leases/:id` (1–2 second interval). On `active`, update the session metadata (or pending pre-session selection) to `pxpool:<accessId>` and show a success toast with exit IP/ports. On failure, show a sanitized error/guidance toast and leave metadata unchanged. The enable job may take up to 900 seconds (Psiphon tunnel, browser checkers); the UI must remain responsive and allow closing the progress dialog.
- **Release:** `/proxy default` or selecting another profile releases the previous PXPool lease according to the refcount/grace policy; optionally add an explicit "Release PXPool access" action in the dialog/command (`/proxy release` or a dialog action).
- **Home screen / `/new`:** the existing `PendingProxyProvider` stores `pxpool:<accessId>` exactly like a static profile id. Enabling can happen when the user selects the PXPool entry on the home screen; the lease stays active until the first session binds or the user clears the pending selection.
- **Warnings:** show Proton shared-tunnel warning before switching Proton access; show Lantern mixed-port and automatic-selection notes; show VPN Gate privileged-setup/stale warnings.

### 7. Configuration

Extend the fork-owned `<Global.config>/opencode-fork.json`:

```json
{
  "proxies": {
    "psiphon-http": { "url": "http://192.168.1.55:18080" }
  },
  "pxpool": {
    "baseUrl": "http://192.168.1.55:8765",
    "tokenFile": "~/.config/pxpool/web-token",
    "portRange": [19100, 19199],
    "transport": "http",
    "releaseOnExit": true,
    "selectors": {
      "psiphon-de-pass": {
        "family": "psiphon",
        "country": "DE",
        "requireSummary": "PASS",
        "requireOpencode": "OK",
        "maxFraud": 75
      },
      "cloudflare-auto": { "family": "cloudflare" }
    }
  }
}
```

- `baseUrl` defaults to `http://192.168.1.55:8765` if the `pxpool` section is present without one; validate `http`/`https`, host, no query/fragment/userinfo.
- Token resolution order: `PXPOOL_WEB_TOKEN` env, then `pxpool.tokenFile` (default `~/.config/pxpool/web-token`, `~` expanded), then optional `pxpool.token` (discouraged). Warn/refuse if a token file is group/world-readable. Never print the token; read it on each request or on file mtime change so server rotation works.
- `portRange` must avoid standard ports and the PXPool default spawn range if desired; default `19100–19199` (the API document suggests `19100+`). PXPool's own automatic allocation uses `PORT_RANGE = range(18200, 18291, 2)` in `pxpool-spawn.py`, so `19100+` does not collide with automatic spawns unless an earlier fork lease still holds a port there.
- `selectors` are optional policy entries; resolving a selector filters `can_enable` entries by family/country/channel/checks and picks the best candidate (PASS + opencode OK first, low fraud, low latency). After resolution, pin the concrete `pxpool:<accessId>` in session metadata so a session does not change exit mid-conversation.
- `transport` defaults to `http`; `socks5` is supported and uses `socks5://` (Undici remote DNS). Lantern mixed-port leases use the same port for both URLs.

## Alternatives Considered

| Option                                                                    | Assessment                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TUI calls PXPool API directly                                             | Rejected: the bearer token would live in the TUI, leases would not survive/coordinate with Core, and model request resolution would not know active ports without extra state. Core + Protocol keeps token and lifecycle server-side.                                     |
| Lazily enable PXPool inside model request preparation                     | Rejected for the first implementation: enable jobs can take up to 900 seconds and serialize on the PXPool worker; blocking model requests is unacceptable. Selection in `/proxy` enables explicitly; model requests resolve only active leases and fail closed otherwise. |
| Write dynamic PXPool profiles into `opencode-fork.json`                   | Rejected: config file becomes runtime-mutated, ports change per enable, stale entries accumulate, and static config validation may fail on ephemeral entries. Keep static config immutable and leases in a separate state file.                                           |
| Use `HTTP_PROXY`/`ALL_PROXY` process environment as the integration point | Rejected for per-session use: process-global and breaks concurrent sessions; PXPool's own example uses child-process env, which does not fit one server serving multiple sessions.                                                                                        |
| Store a separate metadata key (`pxpoolAccess`)                            | Rejected: duplicates selection/precedence rules with `opencode-fork.proxyProfile`, complicates pre-session selection and switching, and risks conflicting static/dynamic keys. A reserved `pxpool:` namespace in the existing key is simpler.                             |
| Auto-release immediately on every switch                                  | Rejected for active sessions: disabling the port kills an in-flight stream. Use refcount + grace period or explicit release; only disable leases owned by this fork.                                                                                                      |
| Reuse every existing PXPool instance and disable it on release            | Rejected: manual/other-client instances must not be touched. Reuse is allowed for use (`owned: false`), but release only drops our registry entry.                                                                                                                        |

## Phased Plan

### Phase 1 — MVP

1. Config/token support in fork-owned Core (`pxpool` section, token resolution, redaction, direct HTTP client).
2. `SessionPxpool` Core service: catalog cache, compact catalog, instances/leases, single-flight enable, job polling, port allocation, ownership, persistent lease store, reconcile/release on shutdown, session-deleted cleanup.
3. `SessionProxy.resolve` support for `pxpool:` profile ids and agent invalidation.
4. Protocol/Server experimental endpoints for catalog, leases, release; regenerate clients.
5. TUI `/proxy` integration: PXPool catalog dialog, enable/progress flow, metadata update, release, home-screen pending selection; constraints warnings.
6. Tests: Core fake-PXPool tests (auth, 401/403/429, job success/failure/unknown, reuse/ownership, ports, single-flight, persistence, token redaction), Server endpoint tests, TUI tests, generated client/typechecks.
7. Docs: update `RUNNING.md` (token provisioning, config example, usage), `SESSION_PROXY.md`, `DECISIONS.md`, `BACKLOG.md`.

### Phase 2 — Policies and operations

- Policy selectors (`pxpool.selectors`) with scoring/filters and pinning; catalog refresh action; `check` job action and refreshed checks display.
- Explicit release command/dialog action; refcount/grace-period tuning; Proton conflict confirmation/opt-in; capacity pre-check and queue backoff.
- CLI/headless `--proxy pxpool:<access>` with ensure-on-start and release-on-exit.
- Optional health/status view using `GET /api/v1/status` and `/api/v1/logs`.

### Phase 3 — Advanced

- Automatic failover/rotation across matching accesses when a check fails, without changing the session's selected policy (if desired).
- Lease metrics/exit-IP history and UI footer indicator; remote/multi-server PXPool support if base URLs become per-project.
- Broader tool/process proxy coverage remains a separate existing backlog item.

## Test Plan

Follow the repository's package-local test rules; do not run `bun test` from the repository root.

- **Core unit tests with a fake PXPool server** (local `Bun.serve` or injected `HttpClient`): bearer header present and token never leaked; catalog compacting and stale/warnings; 401/403/429/400/503 handling; enable request body and port pair; job polling success/failed/unknown; reuse of an alive external instance (`owned: false`); ownership prevents disabling manual instances; port allocation skips standard/used ports and handles occupied-port 400; Lantern mixed port; Proton conflict guard; single-flight duplicate selection; lease persistence/reconcile and shutdown release; `SessionProxy.resolve` active vs inactive PXPool profile and fail-closed behavior; agent cache invalidation on release.
- **Server/Protocol tests:** catalog/leases/release endpoints with fake Core service or fake PXPool; location response; error mappings; no token in responses.
- **TUI:** `/proxy` includes `New proxy (OpenCode check OK)` and `Browse PXPool catalog…`; lease progress is polled while the dialog is open; selection applies to session metadata or pending pre-session selection. Implemented as `packages/tui/src/component/session-pxpool.tsx`.
- **Verified live (2026-12-20):** with the token in `~/.config/pxpool/web-token` (0600), `mode: "opencode"` selected `proton:ca-free-21` (live instance, `owned: false`, HTTP 18202), `SessionProxy.resolve` returned `http://192.168.1.55:18202`, and `https://api.ipify.org` through it returned `134.82.71.170`; release kept the manual instance alive. A Psiphon access enable failed inside PXPool after 90 s with `operation_failed`; the fork surfaced the sanitized guidance and released the lease.
- **PXPool selection fix (D-018, verified 2026-12-21):** the Psiphon failure was traced in the PXPool server log to `туннель не поднялся за 90 с`; the fork had skipped the healthy live `proton:ca-free-21` because it excluded every already-claimed access. `ensureLease` now excludes only failed leases, prefers active/starting leases and live instances, and `runEnable` tries up to 3 OpenCode-checked candidates when an enable returns `operation_failed`/`operation_timeout`, retrying port conflicts with the next port pair; failed attempts are logged. Unit tests cover active-lease reuse and fallback on a failed enable.
- **Open items:** Phase 2 policy selectors, `check` action, Proton shared-tunnel confirmation, capacity pre-check, and CLI `--proxy pxpool:<access>`. Catalog `Shift+T` probe with stage progress, timings, bounded tunnel wait, and verdict markers added (D-019, D-020).
- **Generated clients:** run `bun run generate` from `packages/client` after Protocol changes; typecheck affected packages.
- **Live verification (manual/opt-in, not CI):** provision local token, enable a PASS access on `19100+`, send a model request through the fork, verify egress/exit IP and session isolation, release and confirm `/api/v1/instances` no longer lists the fork-created instance; verify existing manual instances remain untouched.

## Security and Operational Notes

- Token: LAN trusted only; never in URLs/query/cookies/logs; local token file `0600` or env; read per request so rotation works; redact from errors and protocol responses.
- Management API traffic is direct server-side HTTP; it must not pass through the session proxy or `AIHttpClient`.
- Do not touch PXPool instances not created by this fork; record ownership in the lease file.
- PXPool queue is shared and serialized; avoid duplicate enable, respect `429`/`409`, no tight retry loops, and surface long-running job progress.
- Proton `shared_tunnel` is a cross-session hazard; default to refusing conflicting Proton switches until the user opts in.
- The PXPool server enforces a 6-instance spawn limit; reuse alive instances and release owned leases promptly.
- PXPool is LAN-only; do not expose the base URL or token beyond the trusted network. Plain HTTP is expected on this LAN.

## Open Questions / Assumptions

- Token provisioning on the client: we verified the token file is absent locally. The implementation should document `ssh server 'cat ~/.config/pxpool/web-token' > ~/.config/pxpool/web-token && chmod 600 ~/.config/pxpool/web-token` (or env/tokenFile configuration) rather than embedding SSH in the runtime.
- Port range conflicts are not fully observable from the API (PXPool checks `ss -tln` internally). Assumption: a bounded retry on `400` occupied-port validation is enough; failed tunnel jobs are not retried blindly.
- Lease refcount semantics depend on how sessions are closed/archived; the first implementation can release on explicit switch/release, session deletion, and process shutdown with a grace period, and refine refcounting after real usage.
- Whether to add `socks5h:` as an accepted alias in static config parsing; not required for PXPool if dynamic profiles use `socks5://`.
- Catalog `checks.*` freshness: policy defaults should require `summary == PASS` and `opencode == OK`, treat `null` as unknown, and surface `stale` warnings; exact default thresholds can be tuned in config.

## Upstream Synchronization Impact

Fork-owned files to add/change:

- `packages/schema/src/pxpool.ts` (new), `packages/core/src/session/pxpool*.ts` (new), `packages/protocol/src/groups/pxpool.ts` (new), `packages/server/src/handlers/pxpool.ts` (new), `packages/tui/src/component/session-pxpool.tsx` (new or extension of `session-proxy.tsx`), tests, docs.
- Existing fork-owned files: `packages/schema/src/proxy.ts` (reserved prefix/dynamic resolution types if needed), `packages/core/src/session/proxy.ts`, `packages/tui/src/component/session-proxy.tsx`.

Small upstream touchpoints expected: `packages/core/src/instance.ts` (register `SessionPxpool.node`), `packages/protocol/src/api.ts` (register `PxpoolGroup`), `packages/server/src/handlers.ts` (register `PxpoolHandler`). No changes expected in `packages/ai`, `packages/ai-rs`, database schema, or `SessionModelRequest`; client generation is handled by the standard `bun run generate` workflow.
