# Decision Log

Append significant decisions in reverse chronological order. Include verified context, alternatives when relevant, and consequences. Do not record hypotheses as decisions.

## D-023 — Reset `quota` verdicts at the local 03:00 boundary

**Date:** 2026-12-21

**Status:** Implemented and verified by Core/TUI tests, package typechecks, and the rebuilt installed binary (`2.5.1-fork.202612210820`); live probe of three `free` accesses pending the gateway quota reset

**Source:** User said `verdict: "quota"` must reset at 03:00 local time and the address should then be treated as simply working, and asked to probe addresses through the fork's mechanism until the first three fully working ones return an answer from the free model.

- **Verified quota facts (live, 2026-12-21 08:02–08:45 UTC / 11:02–11:45 local):** a direct `curl` with no proxy to `https://opencode.ai/inference/openai/v1/chat/completions` (`authorization: Bearer public`, `model: big-pickle`, `max_tokens: 1`) returns `HTTP/2 429` with `FreeUsageLimitError` and `retry-after` 3787–4317 s; `deepseek-v4.1-flash-free` returns the same 429; `muse-spark-1.3-contributor-free` returns `400` `Model is unavailable`. The fork's own probes at 08:00–08:15 UTC (`default`, `psiphon-http`, live PXPool leases `proton:ca-free-21`, `proton:mx-free-10`, `cloudflare:auto`) all returned `verdict: "quota"`. Through the four static proxies (`psiphon-http` 18080, `psiphon-socks5` 10808, `proton-http` 18081, `proton-socks5` 10809) at 08:44 UTC the gateway still returned `429` with `retry-after` 3924–4214 s. At 09:10 UTC the direct request returned `429` with `retry-after` 4411 s; a background poller ran from 11:20 to 13:50 local (08:20–10:50 UTC) and every 5-minute check still returned `429` with `retry-after` 3606–4411 s, and the 10:55 UTC check returned `429` with `retry-after` 4266 s, so the free quota did not reset at 03:00 local (or at 11:00–13:50 local either); other free models either returned the same `429` (`hy4-flash-free`, `nemotron-3.5-lightning-free`) or `400 Model is unavailable` (`kimi-k2.5-free`, `glm-5.3-flash-free`, `mimo-v2.5-free`, `beam-free`, `step-5-preview-free`). So at 11:00–11:45 local the quota was still exhausted, which means the observed gateway reset did not happen at 03:00 local; the 03:00 boundary is a user-requested local rule, not a measured gateway behavior. **Verified across exits:** the same `429` with `retry-after` 3600–4400 s came from three distinct PXPool exit IPs (`217.138.213.54`, `205.147.22.16`, `104.28.194.176`) and from the direct connection, so the limit is not keyed by this machine's IP; it is either keyed by the shared `Bearer public` credential or enforced gateway-wide. **Hypothesis, not verified:** the gateway limit behaves like a rolling window rather than a fixed daily reset: at 00:37 UTC `retry-after` was ~3900–4400 s and at 10:55 UTC it was still 3606–4411 s, i.e. always about an hour ahead, and 03:00 local equals 00:00 UTC, so the requested 03:00 local reset did not match an observed gateway reset. No other OpenCode process was sending model traffic during the poll (the official 2.2.4 service has no sessions after 2026-12-19, and the fork DB has none after 2026-12-20 20:28 UTC). The 03:00 local rule is implemented as requested and the gateway `retry-after` is not used.
- **Shared helper:** new `packages/core/src/session/proxy-quota.ts` (`ProxyQuota`): `RESET_HOUR = 3`, `nextResetAt(at)` returns the next local 03:00 strictly after `at`, `effectiveVerdict(verdict, {at, quotaResetAt?}, now)` maps `quota` to `free` once `now >= quotaResetAt` (derived from `at` when absent) and leaves `free`/`error` untouched, `formatResetTime(at)` formats the local reset clock.
- **Server health and catalog (`packages/core/src/session/pxpool.ts`):** `HealthRecord` gains optional `quotaResetAt`; `recordProbe` stores `quotaResetAt = ProxyQuota.nextResetAt(at)` for a `quota` verdict; `effectiveProbe(probe, now)` is applied in `catalog()` and `selectAccesses()`, so a `quota` record past its reset is reported as `probeVerdict: "free"` and stays `verified`; `dead`/`error` records are unaffected.
- **TUI (`packages/tui/src/component/proxy-test-state.tsx`, `session-proxy.tsx`, `session-pxpool.tsx`):** `ProxyTestState` gains optional `quotaResetAt`, stored on every `quota` probe result; new `proxyTestVerdict`, `proxyTestLabel`, `proxyTestFooterColor` apply the reset when rendering the gutter letter (`Q` → `F`), footer label (`quota exhausted` → `quota available`), and color in both `/proxy` and `Browse PXPool catalog…`.
- **Tests and checks:** new `packages/core/test/proxy-quota.test.ts` (3 tests: next local 03:00, reset boundary, explicit `quotaResetAt`); `packages/core/test/session-pxpool.test.ts` 15 pass (new: `treats a quota verdict as available again after its local 03:00 reset`); new `packages/tui/test/proxy-test-state.test.ts` (3 tests); `packages/tui/test/session-proxy.test.tsx` 11 pass. Typecheck: `packages/core` (2,276 files), `packages/server` (1,799 files), `packages/tui` (2,190 files) passed. Prettier run on changed files. Commit `d25aa6389a feat(proxy): reset quota verdicts at local 03:00`.
- **Installed binary:** `./install-fork` rebuilt and reinstalled `opencodefork` as `2.5.1-fork.202612210820` (requires the toolchain `bun` on `PATH`; the bare shell does not have `bun`).
- **Not verified live:** the health file is loaded at server startup, so a hand-edited `quotaResetAt` in `opencode-fork-pxpool-health.json` does not change the running catalog until the service restarts; the reset logic for stored records is covered by the Core test that seeds the health file before building the layer, and the TUI reset is covered by `proxy-test-state.test.ts`.
- **Long-running check (2026-12-21 13:56 → 2026-12-23 00:37 local):** a background poller ran 209 gateway checks every 10 minutes; every one returned `429 FreeUsageLimitError` and none returned `200`. At 2026-12-22 21:40 UTC the direct request still returned `429` with `retry-after` 3755 s, the four static proxies returned `429`, and fresh native probes through `POST /api/experimental/pxpool/probes` for the three live PXPool accesses returned `verdict: "quota"` (`proton:ca-free-21` 1626 ms, `proton:mx-free-10` 1701 ms, `cloudflare:auto` 6570 ms). The health file recorded those three `quota` records with `quotaResetAt: 1797984000000` (2026-12-23 03:00 local), and the catalog reported `verified: 3`, `dead: 0` (the three Psiphon `error` records aged past `DEAD_TTL_MS`). PXPool itself has three alive instances (`s-20261206-1434-bc6b`, `s-20261206-1508-1023`, `s-20261219-0740-9615`), Proton and WARP pool health checks pass, Psiphon pool health fails; the newest `opencode` OK check in the PXPool catalog is 88.9 h old (`cloudflare:auto`), so no third-party exit has a recent free-model success either. No three `verdict: "free"` accesses could be found while the gateway returns 429 on every exit tried.
- **Live check (rebuilt `2.5.1-fork.202612210820`, 08:21 UTC):** the catalog returned 529 entries with `verified: 3` (`proton:ca-free-21`, `proton:mx-free-10`, `cloudflare:auto`, all `probeVerdict: "quota"`) and `dead: 3` (`psiphon:135.125.164.181`, `psiphon:31.3.154.204`, `psiphon:31.3.154.145`, tunnel start `operation_failed`). The health file contains those six records. A background script is waiting for the gateway 429 to clear (next check after `retry-after`), then probes the live leases and catalog candidates through `POST /api/experimental/pxpool/probes` until three `verdict: "free"` results are found; its outcome is not yet known.

**Consequences:** A stored `quota` verdict no longer sticks until a new probe: after 03:00 local the UI and the server-side catalog treat the access as quota-available, so a user who sees `Q` in the evening sees `F` in the morning. The rule is local-time based and independent of the gateway's `retry-after`, which at 11:00 local still asked for about an hour; the user's observation that the quota resets at 03:00 local is not confirmed by the live gateway responses. Trade-off: a probe that runs before 03:00 and a `Q` marker that turns into `F` do not prove the gateway will accept the next request; the first request after the boundary can still be refused, and the probe verdict is then recorded again.

## D-022 — Hide dead PXPool accesses and verify a proxy before applying it

**Date:** 2026-12-21

**Status:** Implemented and verified by Core/Server/TUI tests, package typechecks, and a live check on the rebuilt installed binary (`2.5.1-fork.202612210601`)

**Source:** User reported that probing still ended with `waiting for the tunnel` for 20 s followed by an error and asked why the app shows addresses that are dead and cannot establish a connection, instead of testing them beforehand and only offering working ones.

- **Verified catalog facts (live, `GET /api/v1/servers` on 2026-12-21 05:06 UTC):** 529 entries, 528 with `can_enable: true`; `opencode` verdicts: 285 `OK`, 67 `FAIL`, 176 absent; only 3 entries had live instances (`proton:ca-free-21`, `proton:mx-free-10`, `cloudflare:auto`); only 2 `opencode OK` entries were checked within the last 7 days (`cloudflare:auto` 2 days, `proton:ca-free-36` 6 days), and 285 within 30 days, so most `opencode OK` verdicts are weeks old. PXPool's own spawn log shows why tunnels fail: `spawn-psiphon ... "туннель не поднялся за 90 с"`, `spawn-lantern ... "Lantern не поднялся: lantern connect control command failed"`, `spawn-vg ... "не удалось зарезервировать VPN Gate: TCP-сервер ... не найден"`. Live enable tests through the fork API: `psiphon:172.232.194.219` (fresh PASS/OK) failed after 92 s with `operation_failed`; `proton:ca-free-36` became active in 10 s and its native probe returned `verdict: "quota"`. PXPool's own `WAIT_TUNNEL = 90` s, so a 20 s client cut-off abandons jobs that PXPool is still working on.
- **Server-side probe health:** new `SessionPxpool.recordProbe(accessId, {verdict, error?})` and health file `<Global.state>/opencode-fork-pxpool-health.json` (`0600`, loaded at startup, written atomically) keep the last local probe result per access. The catalog response now carries `summaryCheckedAt`/`opencodeCheckedAt`, plus derived `verified` (live instance or successful local probe within `PROBE_TRUST_MS = 24 h`) and `dead` (no live instance and a failed probe or failed tunnel start within `DEAD_TTL_MS = 6 h`), with `probeVerdict`/`probeAt`/`probeError` echoed. A tunnel start failure (`markFailed`) records a `dead` entry; a successful enable/reuse clears it. `selectAccesses` skips `dead` accesses, ranks live/probed accesses first, and penalizes stale `opencode` checks (`CHECK_FRESH_MS = 14 days`); `EnableInput.exclude` lets a caller exclude known-dead accesses. `scoreAccess` prefers fresh checks.
- **Probe endpoint:** new experimental `POST /api/experimental/pxpool/probes` (`Pxpool.ProbeInput {accessId, profile?}`, success `Proxy.TestResult`) runs `ProxyProbe.Service.probe(profile)` (the native temporary headless session) and records the verdict through `recordProbe`. TS and Rust clients regenerated; `packages/protocol/test/experimental-identifiers.test.ts` passes. `/proxy`'s `Shift+T` uses this endpoint for `pxpool:` profiles.
- **TUI catalog and apply flow:** `DialogPxpoolCatalog` filters to `verified && !dead` by default, shows `verified`/`dead`/`probe <verdict>` in the row description and ranks verified first; new `session.proxy.show_all` (`Ctrl+O`) toggles showing all accesses, and the empty view explains the toggle. `Shift+T` in the catalog probes via `POST /api/experimental/pxpool/probes` so results feed the health file. `DialogPxpoolLease` now probes the active lease through `POST /api/experimental/pxpool/probes` and applies the profile only when `ok`; on a failed probe it releases the lease and shows `Failed to enable PXPool proxy: OpenCode probe failed: ...` with new stages `Checking the proxy through OpenCode…` / `Applying the verified proxy…`. `New proxy (OpenCode check OK)` therefore no longer hands out an address that cannot carry a connection.
- **Tests and checks:** `packages/core/test/session-pxpool.test.ts` 14 pass (new: `hides an access after a failed probe and prefers one whose local probe succeeded`, `excludes dead accesses from OpenCode-checked selection`); `packages/tui/test/session-proxy.test.tsx` 11 pass (new: `/proxy refuses a PXPool access whose OpenCode probe fails and releases its lease`, `PXPool catalog hides dead accesses until the show-all toggle`; existing PXPool tests updated for the probes endpoint); `packages/server/test/pxpool.test.ts` + `proxy.test.ts` 6 pass. Typecheck: `packages/core` (2,274 files incl. tests), `packages/server` (1,798 files), `packages/tui` (2,188 files).
- **Live check (`2.5.1-fork.202612210601`):** the catalog returned 529 entries with `verified: 3` (the three live instances) and `dead: 0`; `POST /api/experimental/pxpool/probes` for `proton:ca-free-21` through its reused live lease returned `ok: true, verdict: "quota", status: 429, latencyMs: 1716`; `~/.local/state/opencode/opencode-fork-pxpool-health.json` recorded `{verdict: "quota", at: ...}` and the catalog then showed `probeVerdict: "quota"`. Interactive TUI walkthrough not yet done.

**Consequences:** The catalog and `New proxy` now show and apply only accesses with current evidence of working: a live instance or a passing OpenCode probe; dead ones are hidden until `Ctrl+O` and are skipped by auto-selection for 6 hours. A proxy profile is never applied before the OpenCode probe succeeds, and a failed probe releases its lease so ports are not leaked. Trade-offs: a fresh install starts with an empty verified list (only live-instance accesses and those probed with `Shift+T`/selected appear), and the first selection of an access costs one tunnel start plus one probe; the catalog's default view depends on the health file persisted in the server state directory.

## D-021 — Probe proxies through a fresh native headless session

**Date:** 2026-12-21

**Status:** Implemented and verified by unit/API/TUI tests, package typechecks, and live probes through the rebuilt installed binaries (`2.5.1-fork.202612210428`, `2.5.1-fork.202612210450`)

**Source:** User challenged the earlier conclusion that HTTP 429 `FreeUsageLimitError` was not caused by the probe request and asked to send the probe request by starting a background headless OpenCode session, so the request is formed 100% natively and stays correct if the request format changes; each probe must start a new session with freshly generated metadata and must never send a duplicate request.

- **Verified quota facts (before this change):** a direct `curl` from this machine, with no proxy, to `https://opencode.ai/inference/openai/v1/chat/completions` with `authorization: Bearer public`, `model: big-pickle`, `max_tokens: 1` returned `HTTP/2 429` with body `{"type":"error","error":{"type":"FreeUsageLimitError",...}}` and `retry-after` of about 3900–4400 s (`date: Mon, 21 Dec 2026 00:37 UTC`, retry around 01:47 UTC). Through all four configured proxies (`192.168.1.55:18080`, `:10808`, `:18081`, `:10809`) and live PXPool instances (`proton:ca-free-21` 18202, `proton:mx-free-10` 18200, `cloudflare:auto` 19012) the response was the same 429. Changing the User-Agent or the free model (`deepseek-v4.1-flash-free`) did not change the result. Conclusion: the 429 is the daily free-model limit keyed by IP/UTC day, not the format of the fork's request.
- **Verified PXPool tunnel facts:** the PXPool server log (`~/.local/share/pxpool/pxpool.log` on `server`) contains `spawn-psiphon ... ok:false error:"туннель не поднялся за 90 с"`, `spawn-vg ... "не удалось зарезервировать VPN Gate: TCP-сервер 221.44.205.161 не найден для выбранной страны"`, and `spawn-lantern`/`spawn-proton ... "порт уже занят: 19100"`. `WAIT_TUNNEL = 90` in `~/Projects/pxpool/server/pxpool-spawn.py`. PXPool allocates automatic ports from `PORT_RANGE = range(18200, 18291, 2)`, so it does not pick `19100` on its own. **Verified root cause of the `19100` collisions (fork bug):** the TUI probe gives up after 20 s and releases its lease while the PXPool enable job is still running; `releaseLease` marks that `starting` lease `releasing` with `cancelRequested: true`, but `usedPorts` in `packages/core/src/session/pxpool.ts` only counted `active` and `starting` leases. The next probe therefore allocated the same `19100/19101` pair, and when PXPool finished the first enable job (Lantern instance `s-20261221-0332-155e` on `19100`, 03:32:35 local), the following `spawn-lantern` and `spawn-proton` calls failed with `порт уже занят: 19100` (03:32:40 and 03:32:42 local), producing `operation_failed` and the `review current instances and close preserved non-active state before retry` guidance.
- **Native probe:** new fork-owned `packages/core/src/session/proxy-probe.ts` exports `ProxyProbe` (`Service` tag `@opencode/ProxyProbe`, `probe(profile?)`) and `node`, a Location node depending on `Session`, `SessionRunnerModel`, `SessionModelRequest`, `Plugin`, `Model`, `SessionProxy`, `Location`, and `aiClient`; registered in `packages/core/src/instance.ts` after `SessionProxy.node`. `probe(profile?)` validates the profile through `SessionProxy.resolve` before creating a session (fail closed), waits up to `PROBE_ACTIVATION_TIMEOUT_MS = 10 s` for `Plugin.awaitActivation` and the model catalog (5 s proved too short: the first probe after a service restart timed out on a cold Location, while the next probe succeeded), and picks a free OpenCode model (`providerID === opencode`, no input cost; preferred order `big-pickle`, `deepseek-v4.1-flash-free`, `muse-spark-1.3-contributor-free`). It creates a temporary session titled `Proxy probe` with `agent: build`, `model: opencode/<free model>`, deny-all permissions, the current Location, and `metadata["opencode-fork.proxyProfile"]` when a profile was given. `Session.create` generates a fresh session ID, slug, and metadata for every call. The probe then calls `SessionRunnerModel.resolve`, `SessionModelRequest.generate` with `[Message.user("Reply with OK")]` (which applies the proxy middleware and session metadata), and exactly one `AI.generate` call (`PROBE_REQUEST_TIMEOUT_MS = 10 s`, `PROBE_TIMEOUT_MS = 15 s` overall) with no retry or duplicate request. The temporary session is removed in `Effect.ensuring` with `Effect.uninterruptible`; cleanup failures are logged as `proxy probe session cleanup failed`.
- **Classification and profiling:** success is `verdict: "free"`; an `AIError` with `reason._tag === "QuotaExceeded"` and `FreeUsageLimitError` in the body or code is `ok: true, verdict: "quota", status: 429, detail: "OpenCode free limit reached; proxy is reachable"`; any other failure is `ok: false, verdict: "error"` with a sanitized message (max 200 chars). Results carry `timings { resolveMs, requestMs, totalMs }`; the server logs `proxy test timing` (verdict, timings, `sessionID`, `model`) and `proxy test failed`. `packages/server/src/handlers/proxy.ts` `proxy.test` now calls `ProxyProbe.Service.probe` with the same 400/503 mapping. `SessionProxy.test` (raw fetch) is kept because `packages/core/test/session-proxy.test.ts` still covers it. TUI `PROBE_TIMEOUT_MS` in `packages/tui/src/component/session-pxpool.tsx` is raised from 10 s to 20 s so the client waits longer than the server budget.
- **Port reservation fix (`packages/core/src/session/pxpool.ts`):** `usedPorts` now reserves the ports of every lease that is not `failed` or `released`, including `releasing` leases whose enable job is still running; `runEnable` records the chosen ports on the lease before sending the enable request (not only after a job URL is returned); restored leases left in `releasing` state by a previous process are marked `failed` like `starting` ones. New test in `packages/core/test/session-pxpool.test.ts` — `keeps the ports of a releasing lease reserved for the next enable` (12 tests total in that file).
- **Tests and checks:** new `packages/core/test/session-proxy-probe.test.ts` (6 tests: one native request through a fresh temporary session and its removal; fresh session ID/metadata per probe; free-limit refusal classified as `quota` without retry; network failure as `error` with one request; no free model; fail closed for an unknown profile before creating a session) passes. `packages/core` tests (`session-proxy-probe`, `session-proxy`, `session-pxpool`, `session-model-request-proxy`) 28 pass; `packages/server` `proxy.test.ts` + `pxpool.test.ts` 6 pass; `packages/tui` `session-proxy.test.tsx` 9 pass. Typecheck: `packages/core` (2,274 files, including `tsconfig.tests.json`), `packages/server` (1,798 files) passed.
- **Live check (`2.5.1-fork.202612210428`):** `POST /api/experimental/proxy/test` returned `ok: true, verdict: "quota", status: 429` for `psiphon-http` (`resolveMs: 5186, requestMs: 465, totalMs: 5671`), `psiphon-socks5` (`resolveMs: 137, requestMs: 358, totalMs: 516`), and `proton-http` (`resolveMs: 52, requestMs: 3205, totalMs: 3291`). The log has `proxy test timing` entries with `sessionID=ses_...` and `model=opencode/big-pickle`; `GET /api/session/ses_d692323f1ffeed6FL0s1CsNdO5` (a probe session) returned 404, and `GET /api/session` lists no `Proxy probe` session. On the `2.5.1-fork.202612210435` rebuild, the first probe after the service restart failed with `Probe timed out after 5 s` on a cold Location; subsequent probes returned `verdict: "quota"` for `psiphon-socks5` (718 ms) and `proton-socks5` (1479 ms). The activation budget was raised to 10 s and the overall budget to 15 s (still below the TUI's 20 s client timeout); the probe tests pass after the change. On the final `2.5.1-fork.202612210450` rebuild, the very first probe after the service restart returned `verdict: "quota"` for `psiphon-http` (`resolveMs: 5127, requestMs: 494, totalMs: 5649`) instead of the cold-Location timeout, and `GET /api/session` listed no `Proxy probe` sessions.

**Consequences:** The probe now uses OpenCode's own request construction and proxy middleware, so it tracks upstream request-format changes automatically and cannot be blamed for hand-built request mismatches. Each probe leaves no session behind and sends exactly one request. The trade-off is a heavier probe (temporary session creation and removal, plugin activation wait on a cold Location) and dependence on the free OpenCode model catalog being loaded within 5 s. Interactive use in the installed TUI has not been walked through by hand yet.

## D-020 — Show probe stages, timings, fast bounded probes, and verdict markers

**Date:** 2026-12-21

**Status:** Implemented and verified by unit/API/TUI tests and package typechecks; installed binary rebuilt (`2.5.1-fork.202612202355`)

**Source:** User saw a long-hanging `testing` label in `Browse PXPool catalog…`, the probe ended with an unrecorded error, and asked for (1) a short stage description instead of `testing`, (2) probe profiling, (3) reasonably fast probes, (4) finding the error in the logs, (5) a colored letter marker after each probe, and (6) statuses for error, quota exhausted, and quota available

- **Root cause of the slow probe (verified in logs):** `~/.local/share/opencode/log/opencode.log` contains `PXPool proxy test failed ... accessId=psiphon:135.125.140.24 ... PXPool enable failed (operation_failed): review current instances and close preserved non-active state before retry` (23:14:03) and earlier `PXPool enable attempt failed ... accessId=psiphon:185.150.118.149` (23:07:53) and `vpngate:221.44.205.161` (23:12:18). The PXPool server log (`~/.local/share/pxpool/pxpool.log` on `server`) shows `spawn-psiphon ... ok:false ... error:"туннель не поднялся за 90 с (см. tunnel.log в каталоге)"` and `spawn-vg ... error:"не удалось зарезервировать VPN Gate: TCP-сервер 221.44.205.161 не найден для выбранной страны"`. `WAIT_TUNNEL = 90` s in `pxpool-spawn.py`; the PXPool API cannot cancel a running enable job.
- **Verdicts and timings:** `Proxy.TestVerdict = "free" | "quota" | "error"` and `Proxy.TestTimings { resolveMs, requestMs, totalMs }` added to `packages/schema/src/proxy.ts`; `Proxy.TestResult` now carries required `verdict` and optional `timings`. `SessionProxy.test` (`packages/core/src/session/proxy.ts`) measures resolve/request/total time, lowers `TEST_TIMEOUT_MS` from 20 s to 10 s, returns `verdict: "free"` for 2xx, `verdict: "quota"` for 429 with `FreeUsageLimitError`, and `verdict: "error"` otherwise, and logs `proxy test timing` with the verdict and timings. Protocol/TS/Rust clients regenerated.
- **Fast bounded PXPool probe and ephemeral leases:** `DialogPxpoolCatalog` (`packages/tui/src/component/session-pxpool.tsx`) shows a live stage with elapsed seconds (`checking existing leases` → `enabling PXPool access` → `waiting for the tunnel` → `probing OpenCode through the proxy`) in the description and the `Shift+T` action title, and logs stage timings (`leaseLookupMs`, `enableRequestMs`, `tunnelWaitMs`, `probeMs`, `totalMs`). The tunnel wait is capped at 20 s (`PROBE_ENABLE_TIMEOUT_MS`) and the probe request at 10 s (`PROBE_TIMEOUT_MS`); on timeout the probe lease is released and the failure is shown. Probe-created leases carry `ephemeral: true` (`Pxpool.EnableInput.ephemeral`, `Pxpool.Lease.ephemeral`); `activeLeaseFor` never reuses an ephemeral lease for a session, while a probe prefers a session lease and falls back to an existing probe lease. Releasing a `starting` owned lease now marks it `releasing` with `cancelRequested: true` and defers the PXPool disable until `runEnable` finishes creating the instance (`packages/core/src/session/pxpool.ts`); `listLeases` hides `releasing` leases.
- **Markers and status labels:** new `packages/tui/src/component/proxy-test-state.tsx` persists the last result per profile/access in TUI storage `proxy-tests` (`{ results: Record<string, ProxyTestState> }`) and renders a colored bold letter in the `DialogSelect` gutter: `F` green (`quota available`), `Q` yellow (`quota exhausted`), `E` red (`error`), with the matching footer label and color. Toasts are `Proxy test F/Q/E (<label>, <ms> ms) · <total> ms` (quota uses the warning variant) or `Proxy test failed (<label>): <reason> · <total> ms`.
- Verified: `packages/core`, `packages/server`, `packages/tui` typechecks passed; `packages/core/test/session-pxpool.test.ts` (11 tests, including ephemeral-lease separation and deferred release of a starting lease), `packages/core/test/session-proxy.test.ts` (7 tests, including `free`/`quota`/`error` verdicts and timings), `packages/core/test/session-model-request-proxy.test.ts` (4 tests), `packages/server/test/proxy.test.ts` + `pxpool.test.ts` (6 tests), and `packages/tui/test/session-proxy.test.tsx` (9 tests, including F/Q/E toasts) all pass.

**Consequences:** A catalog probe now fails fast (≤ 20 s tunnel wait + ≤ 10 s probe) instead of hanging for the 90 s PXPool tunnel timeout, and shows what it is doing and how long each stage took. Probe-only leases cannot leak into session proxy selection and are disabled once an in-flight enable finishes. Verdict markers persist across dialog openings. `./install-fork` rebuilt and reinstalled `opencodefork` (`2.5.1-fork.202612202355`) and restarted the service; the live service answered `POST /api/experimental/proxy/test` for `psiphon-http` with `ok: true, verdict: "quota"`, `latencyMs: 6116`, `timings: { resolveMs: 70, requestMs: 6046, totalMs: 6124 }`. Interactive use of the stage line and markers in the installed TUI has not been walked through by hand yet.

## D-019 — Move the proxy probe to Shift+T and support it in the PXPool catalog

**Date:** 2026-12-21

**Status:** Implemented and verified by TUI tests, typecheck, and the rebuilt installed binary

**Source:** User request that proxy testing also work in `Browse PXPool catalog`, where plain letters filter the list, and that the shortcut change from `t` to `Shift+T`

- `session.proxy.test` now defaults to `shift+t` in `packages/tui/src/config/keybind.ts`, and both `DialogProxy` (`session-proxy.tsx`) and `DialogPxpoolCatalog` (`session-pxpool.tsx`) bind their `test` action to `shift+t`. Plain letters keep filtering the catalog list.
- `DialogPxpoolCatalog` implements the probe for the highlighted access: it reuses an existing `active`/`starting` lease for that access when present; otherwise it calls `POST /api/experimental/pxpool/leases` with `{ mode: "access", accessId, transport: "http" }`, polls `GET /api/experimental/pxpool/leases/:id` every 750 ms until the lease leaves `starting` (120 s cap), then calls `POST /api/experimental/proxy/test` with the lease's `pxpool:<access>` profile. A lease created only for the probe is released afterwards (`POST .../release`), so repeated tests do not consume PXPool instance slots; a pre-existing lease is left untouched.
- Toasts reuse the `/proxy` wording: `Proxy test OK (<access>, <ms> ms)` with optional detail, or `Proxy test failed (<access>): <reason>`; failures are logged with `useLog({ component: "pxpool" })`. The catalog dialog stays open.
- Verified: `packages/tui` typecheck passed (2,186 files); `packages/tui/test/session-proxy.test.tsx` now has 9 passing tests, including the updated `/proxy` `Shift+T` test and a new catalog test asserting the probe request, the release of the probe-only lease, and the dialog staying open.

**Consequences:** Users can probe any enableable PXPool access from the catalog before selecting it. A probe of an access without a live instance starts a PXPool tunnel (up to the PXPool enable timeout) and releases it afterwards. `./install-fork` rebuilt and reinstalled `opencodefork` (`2.5.1-fork.202612202227`) and restarted the service; interactive use of `Shift+T` in the installed TUI has not been walked through by hand yet.

## D-018 — Add a live proxy probe (`t`), log proxy/PXPool failures, and make PXPool access selection resilient

**Date:** 2026-12-21

**Status:** Implemented and verified by unit/API/TUI tests, live probes, and the rebuilt installed binary

**Source:** User asked (1) whether errors are logged after a one-off failure through a local proxy, (2) for a `t` shortcut in the `/proxy` menu that sends a test message through the selected proxy without leaving the menu, and (3) why PXPool returned `PXPool enable failed (operation_failed): review current instances and close preserved non-active state before retry`

- **Error logging (verified):** server-side model request failures are written to `~/.local/share/opencode/log/opencode.log` (for example `Failed to drain Session ...`). The only error around the reported time was `FreeUsageLimitError: Free usage limit reached`, not a proxy failure. `/proxy` and PXPool menu failures were previously shown only as toasts and lost; the TUI now logs them through `useLog` (`role=cli` entries in the same log file) in `session-proxy.tsx`, `session-pxpool.tsx`, and `runProxyCommand` (via `app.tsx`).
- **Proxy probe:** `SessionProxy.Service.test(id?, url?)` sends one minimal chat completion (`model: big-pickle`, `max_tokens: 1`, `stream: false`) to `https://opencode.ai/inference/openai/v1/chat/completions` through the resolved profile's cached Undici dispatcher (or `globalThis.fetch` for `Default`), with a 20 s timeout. A 2xx response or a 429 containing `FreeUsageLimitError` is `ok: true` (the proxy reached and authenticated against OpenCode; the free daily limit is a separate condition); network errors and other statuses are `ok: false` with a sanitized `error`. Exposed as `POST /api/experimental/proxy/test` (`Proxy.TestInput`/`Proxy.TestResult` in `packages/schema/src/proxy.ts`); clients regenerated. TUI `DialogSelect` action `session.proxy.test` bound to `t` calls it and toasts `Proxy test OK (...)` / `Proxy test failed (...)` without closing the dialog; PXPool entries test only an active lease, and `PXPool` pseudo-items ask the user to pick a concrete profile.
- **PXPool `operation_failed` root cause (verified on the PXPool server log):** the enable job for `psiphon:135.125.164.181` failed with `туннель не поднялся за 90 с (см. tunnel.log в каталоге)`. The fork chose Psiphon because `ensureLease` excluded every already-claimed access id, including the live external lease `proton:ca-free-21` (`owned: false`, instance `s-20261206-1508-1023`), and the only other live instance (`cloudflare:auto`) had `summary FAIL`.
- **PXPool selection fix:** `ensureLease` now excludes only failed leases, passes active/starting leases and live instances as `preferred`, and ranks candidates (preferred first, then PASS/OpenCode OK/fraud/latency). `runEnable` tries up to `MAX_ACCESS_ATTEMPTS = 3` candidates: on `operation_failed`/`operation_timeout` it advances to the next candidate, on a 400 port conflict it retries with the next port pair, and it logs each failed attempt and the final failure. Failed enable still releases the lease and returns the sanitized error.
- Verified: typecheck in `packages/core` (2,272 files) and `packages/server` (1,797 files); `packages/protocol/test/experimental-identifiers.test.ts`; `packages/core/test/session-pxpool.test.ts` (9 tests, including active-lease reuse and fallback on failed enable), `session-proxy.test.ts` (probe OK and unreachable), `session-model-request-proxy.test.ts`; `packages/server/test/proxy.test.ts` and `pxpool.test.ts`; `packages/tui/test/session-proxy.test.tsx` (8 tests, including `t` keeping the dialog open). Live probe through the four configured profiles returned `ok: true` for `psiphon-http` (539 ms), `psiphon-socks5` (346 ms), `proton-http` (1532 ms), and `proton-socks5` (1348 ms), each with HTTP 429 `FreeUsageLimitError`.

**Consequences:** Users can verify a proxy from the menu in one keypress and failures are now persisted in the log. PXPool flows reuse a healthy existing lease instead of starting a fragile tunnel, and survive a single failed access enable. `./install-fork` rebuilt and reinstalled `opencodefork` (`2.5.1-fork.202612202116`, later `2.5.1-fork.202612202227` with D-019) and restarted the service; `POST /api/experimental/proxy/test` on the live service returned `ok: true` for `psiphon-http` (HTTP 429 `FreeUsageLimitError`, 6.4 s). Interactive use of the probe shortcut in the installed TUI has not been walked through by hand yet.

## D-017 — Implement PXPool integration Phase 1 and add an OpenCode-checked proxy menu item

**Date:** 2026-12-20

**Status:** Implemented and verified by unit/API/TUI tests and one live enable/reuse/resolve cycle; installed binary not rebuilt yet

**Source:** User request to integrate PXPool LAN API v1, provision the bearer token, and add a `/proxy` menu item that switches to a new proxy address passing the OpenCode check

- Implemented fork-owned `packages/schema/src/pxpool.ts`, `packages/core/src/session/pxpool.ts` (`SessionPxpool`), `packages/protocol/src/groups/pxpool.ts`, `packages/server/src/handlers/pxpool.ts`, and `packages/tui/src/component/session-pxpool.tsx`; wired them into `packages/core/src/instance.ts`, `packages/core/src/session/proxy.ts` (`SessionProxy.node` now depends on `SessionPxpool.node`), `packages/protocol/src/api.ts`, `packages/protocol/src/client.ts`, `packages/server/src/handlers.ts`, and `packages/client/script/generate.ts` (client generation).
- `SessionPxpool` reads `<Global.config>/opencode-fork.json` `pxpool` section (`baseUrl` default `http://192.168.1.55:8765`, token file default `~/.config/pxpool/web-token`, `portRange` default `19100–19199`, `transport`, `releaseOnExit`). Token resolution: `PXPOOL_WEB_TOKEN`, then token file, then inline `pxpool.token`; the token is never returned or logged. Leases are persisted in `<Global.state>/opencode-fork-pxpool.json` with mode `0600`; stale active leases are reconciled against `GET /api/v1/instances` and marked failed if the instance is gone. Only owned instances are disabled on release or shutdown.
- Experimental endpoints: `GET /api/experimental/pxpool/catalog?refresh=0|1`, `GET /api/experimental/pxpool/leases`, `GET /api/experimental/pxpool/leases/:leaseID`, `POST /api/experimental/pxpool/leases`, `POST /api/experimental/pxpool/leases/:leaseID/release`. `POST /leases` accepts `{mode?: "opencode"|"access", accessId?, sessionID?, transport?}` and returns immediately with a `starting` lease; `mode: "opencode"` selects the best `can_enable` access whose `checks.opencode.verdict == "OK"`, preferring an access with a live PXPool instance (instant reuse) before scoring by `summary` PASS, fraud score, and latency. Clients were regenerated (`bun run generate`), including the Rust API files.
- `SessionProxy.resolve("pxpool:<access>")` resolves only active leases and fails closed otherwise; static profile ids starting with `pxpool:` are rejected. Model requests required no change.
- TUI `/proxy` menu now includes `New proxy (OpenCode check OK)` (starts `mode: "opencode"` lease, polls lease status, applies `pxpool:<accessId>` to session metadata or the pending pre-session selection) and `Browse PXPool catalog…` (searchable list of `can_enable` accesses, with `summary`/`opencode` verdicts, fraud, latency, exit IP, warnings/stale; selecting starts that access). `pxpool:<access>` is accepted by `/proxy <profile>` only when an active lease exists; current PXPool selection shows lease summary and is marked unavailable when no active/starting lease exists.
- Verified locally: `packages/core` typecheck passed (2,272 files); `packages/schema`, `packages/protocol`, `packages/server`, `packages/client`, `packages/tui` typechecks passed; `packages/core/test/session-pxpool.test.ts` (7 tests) and `session-proxy.test.ts` (4 tests) pass; `packages/server/test/pxpool.test.ts` (2 tests) and `proxy.test.ts` pass; `packages/tui/test/session-proxy.test.tsx` (7 tests) passes. Live against `http://192.168.1.55:8765` with the user-provided token written to `~/.config/pxpool/web-token` (0600): `mode: "opencode"` selected and reused the existing live `proton:ca-free-21` instance (`owned: false`, HTTP 18202), `SessionProxy.resolve` returned `http://192.168.1.55:18202`, and a request through it returned an egress IP (`134.82.71.170`); release left the manual instance alive. A first live attempt against `psiphon:31.3.154.204` failed inside PXPool with `operation_failed` after 90 s (`туннель не поднялся за 90 с`); the failure was surfaced sanitized and the lease was released. The PXPool server restarted several times during the day, and the job state file showed the failed job persisted.
- Token provisioning: the local token file `~/.config/pxpool/web-token` was created from the token the user provided (mode `0600`); the token is not committed. For another machine, copy it from the server or set `PXPOOL_WEB_TOKEN`.

**Consequences:** Sessions can now select a PXPool access from `/proxy`; the OpenCode-checked item prefers already-running accesses, which makes switching fast and avoids the slow/fragile Psiphon tunnel start when a checked live instance exists. TUI polls lease status while the progress dialog is open; closing it stops polling but leaves the lease in the server registry (release happens on session deletion or shutdown when `releaseOnExit` is true). Phase 2 items (policy selectors, check action, Proton conflict confirmation, CLI `--proxy`) remain in the backlog. The installed `opencodefork` binary has not been rebuilt with these changes yet.

## D-016 — Integrate PXPool LAN API as dynamic per-session proxy accesses

**Date:** 2026-12-20

**Status:** Design proposed; implementation not started

**Source:** User request to integrate the fork with the PXPool LAN API v1 (`http://192.168.1.55:8765`)

- PXPool exposes a catalog of proxy accesses (`GET /api/v1/servers`) and creates temporary local HTTP/SOCKS5 instances through asynchronous jobs (`POST /api/v1/servers/<family>/<selector>/enable`, polled via `GET /api/v1/jobs/<id>`; disable via `POST /api/v1/instances/<id>/disable`). It requires a bearer token (`~/.config/pxpool/web-token` on the server, `0600`) and is LAN-only.
- Verified live: the API rejects missing tokens with 401; the catalog has 527 entries (psiphon 428, vpngate 82, lantern 10, proton 5, cloudflare 1, warp 1) with 10 PASS and 7 PASS + opencode OK; three alive instances exist (two Proton, one Cloudflare). Existing instance ports `19012/19013` work from this machine through `curl` and through the fork's pinned Undici `ProxyAgent`/`fetch` for both `http://` and `socks5://`; Undici sends hostnames as SOCKS5 domain addresses (remote DNS). The local token file is absent, so client-side token provisioning is required.
- Architecture choice: keep the existing `opencode-fork.proxyProfile` metadata key and add a reserved `pxpool:<family>:<selector>` namespace. Core gets a fork-owned `SessionPxpool` service that owns the PXPool token, catalog cache, port allocation, single-flight enable jobs, a persistent lease registry with ownership flags, and release/reconciliation. `SessionProxy.resolve` dispatches `pxpool:` ids to active leases and fails closed when no lease is active. Static `opencode-fork.json` profiles remain unchanged.
- Only instances created by the fork (`owned: true`) are disabled on release; alive instances created by others are reused without disabling. Proton's shared `tun0`, Lantern's mixed port, automatic selection, and capacity limits are handled explicitly.
- TUI extends `/proxy` with a PXPool catalog dialog, lease progress polling, metadata/pending selection updates, and release. Protocol/Server get fork-owned experimental catalog/lease endpoints; clients are regenerated with the standard generator.

**Consequences:** Enabling a PXPool access is explicit in `/proxy` rather than lazy inside model requests, because jobs can take up to 900 seconds and serialize on the PXPool worker. Dynamic ports never mutate `opencode-fork.json`; they live in a separate `0600` lease state file. Full design, alternatives, phases, test plan, and security notes are in `docs/fork/PXPOOL_INTEGRATION.md`. Open assumptions: token provisioning path, bounded port-conflict retry, and lease refcount grace policy.

## D-015 — Select a proxy before a session exists

**Date:** 2026-12-19

**Status:** Implemented and verified by TUI tests; rebuilt and reinstalled locally

**Source:** User request to choose a proxy on a fresh launch or after `/new` before the first message is sent

- The TUI previously required an open session for `/proxy` and wrote `session.metadata["opencode-fork.proxyProfile"]` through `session.update`.
- Added a small fork-owned context, `packages/tui/src/context/pending-proxy.tsx`, holding a pending profile id for the next session. `PendingProxyProvider` wraps `<App />` in `packages/tui/src/app.tsx`.
- `DialogProxy` and `runProxyCommand` in `packages/tui/src/component/session-proxy.tsx` accept an optional session. On home (no session) they list profiles using the current location directory, store the selection in the pending context, and toast "for the next session"; inside a session they still update session metadata and toast "for the next model request".
- `Prompt` consumes the pending value once on session creation (`packages/tui/src/component/prompt/index.tsx`) and passes it as `metadata: { "opencode-fork.proxyProfile": profile }` to `data.session.create`. On create failure the pending selection is restored unless a newer one was chosen.
- `packages/client/src/solid/data.ts` `data.session.create` now accepts `metadata` and includes it in the optimistic record; the generated `SessionCreateInput` and server handler already supported metadata, so no Protocol/Server change was needed.
- Verified: `bun run typecheck` in `packages/tui` and `packages/client`; `packages/tui/test/session-proxy.test.tsx` (6 tests) covers home selector selection flowing into `POST /api/session`, `/proxy <profile>` and `/proxy default` on home, and the existing in-session metadata behavior.

**Consequences:** Proxy selection works before the first message from a fresh launch and after `/new`. `/new` does not itself clear a pending selection; the pending value is consumed by the first created session. Only sessions created from the composer prompt receive it; other creation paths (if any) would need the same metadata handoff. `./install-fork` rebuilt `opencodefork` as `2.5.1-fork.202612190940` with the new strings and restarted the service; the live `GET /api/experimental/proxy` returned all four profiles. Interactive use of the new flow in the installed TUI was not exercised by hand.

## D-014 — Fork builds use a semver version so free models pass the gateway version check

**Date:** 2026-12-19

**Status:** Implemented and verified against the live OpenCode inference gateway

**Source:** User report that the fork could not use free models

- Free models on `https://opencode.ai/inference/...` are gated by the request `User-Agent` (`opencode/<channel>/<version>/<artifact>`). A `0.0.0-*` version is treated as an outdated client and rejected with HTTP 426 `UpgradeRequired: Update OpenCode to the latest version to use free models`.
- The upstream build script derives `0.0.0-<channel>-<timestamp>` for any non-`latest` branch, so the `session-stats` fork failed that check. Verified by direct gateway probes: `opencode/session-stats/0.0.0-session-stats-202612190555/cli` → 426, while `opencode/session-stats/2.5.1/cli`, `opencode/session-stats/2.5.1-fork.202612190555/cli`, and `opencode/latest/2.2.4/cli` passed the version check and returned only the normal 429 quota response when the daily free limit was reached.
- `install-fork` now exports `OPENCODE_VERSION=<package.json version>-fork.<UTC timestamp>` (for example `2.5.1-fork.202612190800`) while keeping `OPENCODE_CHANNEL=session-stats`, so service registration and database isolation remain fork-specific. The installed binary was rebuilt and its service restarted.
- No Core or AI changes are required; `App.useragent` continues to send the build version.

**Consequences:** Fork builds present a semver version to the gateway. Free-model calls now reach the normal quota check (`FreeUsageLimitError` 429) instead of `UpgradeRequired` 426; actual availability still depends on the shared free-tier daily quota. Source-checkout runs (`bun run dev`) still embed version `local` and were not re-verified against the gateway.

## D-013 — Reinstall the fork command and restart the installed service

**Date:** 2026-12-19

**Status:** Implemented and verified locally on Linux x64

**Source:** User report that fork commands were missing in the installed binary; pre-push typecheck failure

- The earlier `~/.local/bin/opencodefork` binary predated the `/proxy` work and shadowed the installer target. `./install-fork` now installs to `$HOME/.opencode/bin/opencodefork`, adds that directory to `~/.bashrc`, and the stale `~/.local/bin/opencodefork` was removed.
- `packages/core/src/session/proxy.ts` passed `onExcessProperty` to `Schema.fromJsonString` instead of `Schema.decodeUnknownEffect`; the pre-push `bun run check` failed on `@opencode/plugin-s3-artifacts` typecheck. The option moved to the decode call.
- The installed background service (`opencodefork serve --service`) was restarted after reinstall; its password is in `~/.config/opencode/service-session-stats.json`.

**Consequences:** `opencodefork --version` reports `0.0.0-session-stats-202612190555`. A proxy profile file was created at `~/.config/opencode/opencode-fork.json` with the four Psiphon/Proton endpoints from D-002; real connectivity remains unverified.

## D-012 — Per-session proxy implementation

**Date:** 2026-12-19

**Status:** Implemented for model traffic; live proxy and real endpoint verification pending

**Source:** User requirement and D-004/D-007 implementation

Implemented the proposed per-session proxy design:

- Profiles live in `<Global.config>/opencode-fork.json` under `proxies.<id>.url`, validated on every lookup; only `http:`, `https:`, `socks5:`, and `socks:` are accepted, `default` is reserved, and URL userinfo is stripped from `list` output.
- Selection is stored as `session.metadata["opencode-fork.proxyProfile"]`; Core resolves it before each prepared model request and fails closed with `AIError.ProviderConfiguration` for unknown/invalid profiles, unavailable proxy service, or providers with a custom `model.fetch`.
- `SessionProxy` is a Location-scoped Core service that caches Undici `ProxyAgent` dispatchers per canonical URL and TLS tuple and closes them with the Location. Node uses the deep `undici/index.js` import (`ProxyAgent` + matching `fetch`); workerd gets a fail-closed stub through the `#proxy-agent` conditional import.
- `SessionModelRequest` composes a proxy middleware into `options.http`, wrapping existing plugin HTTP hooks; when a proxy is active the stateful WebSocket option is omitted so the existing HTTP path is used. Client certificates are passed to `ProxyAgent.requestTls` and the redirect policy remains fail-closed.
- `withoutBunTimeout` in `packages/core/src/effect/app-node-platform.ts` now merges `{ timeout: false }` into existing `FetchHttpClient.RequestInit` instead of overwriting it.
- The read-only endpoint `GET /api/experimental/proxy` (`experimental.proxy.list`) returns redacted profiles through a Location-scoped Protocol group and Server handler; clients were regenerated.

**Consequences:** Model requests in a session with a profile use only the configured proxy; there is no direct fallback. Tools, MCP, shell, `webfetch`, Code Mode `fetch`, realtime/voice WebSockets, and the CLI `--proxy` creation flag remain outside this implementation. Live transport, concurrent isolation, and the four real Psiphon/Proton endpoints still need executable verification; see `SESSION_PROXY.md` and `BACKLOG.md`.

## D-011 — Fork session commands stay visible on home

**Date:** 2026-12-19

**Status:** Implemented; TUI tests passed

**Source:** User report that fork commands were not visible or working, and verified TUI command filtering

`/session-slug` and `/session-stats` were registered with `enabled: () => route.data.type === "session"`, so on the home route they were filtered out of the reachable command list. Remove `enabled` from both commands and the new `/proxy` command, and check the route inside `run`, showing a warning toast "Open a session first" when no session is open. `/proxy` is a local `KeymapCommand` with `slash: { name: "proxy", arguments: true }`, a `DialogSelect` selector for `/proxy`, direct `/proxy <profile>`, and `/proxy default` to remove only the fork metadata key while preserving unrelated metadata.

**Consequences:** All fork commands are discoverable from the home screen and palette; commands that need a session explain the requirement instead of silently disappearing. Command execution does not depend on the current route, so switching tabs while a dialog is open does not hide the command.

## D-010 — Install the fork as opencodefork

**Date:** 2026-12-17

**Status:** Implemented; focused and complete isolated installation checks passed

**Source:** User requirement and verified upstream installer behavior

Add a fork-owned `install-fork` Bash entrypoint that installs dependencies, builds the current platform, and delegates local-binary installation to the existing upstream `install` script. Allow that script to override the destination command through `OPENCODE_INSTALL_APP`; its default remains `opencode`. Install the fork as `opencodefork` and skip the upstream `opencode2` compatibility shim for renamed installations.

**Consequences:** After cloning, `./install-fork` creates `$HOME/.opencode/bin/opencodefork` and uses the established shell-configuration logic for PATH. An existing `opencode` command is preserved. The integration keeps only small generic changes in the upstream installer. Linux x64 is verified; macOS and Git Bash on Windows use the same paths but remain unverified.

## D-009 — Session usage as a durable trip-counter view

**Date:** 2026-12-17

**Status:** Implemented; focused and repository-wide verification passed

**Source:** User requirement and verified Session usage/accounting code

Interpret requests as model API calls, including assistant steps and auxiliary title/generate/compaction usage events. Compute complete request and token totals on the server instead of reducing the TUI's paginated transcript. Add an isolated experimental read endpoint and a persistent footer summary plus `/session-stats` details.

Store the reset timestamp in existing Session metadata under `opencode-fork.usageResetAt`; without it, aggregate from session creation. Preserve all history and unrelated metadata. Count all five token categories, including cache reads and writes.

**Consequences:** Reset survives client restarts and does not rekey or rewrite session history. The feature adds one experimental read API and generated-client updates but no database migration or reset-specific Core event. The `session-stats` branch also includes the preceding slug changes.

## D-008 — Debug and regenerate the session slug

**Date:** 2026-12-16

**Status:** Implemented; focused and repository-wide verification passed

**Source:** User instruction and verified Session identity code

Treat the generated `adjective-noun` slug as the requested internal session name. Keep the durable `ses_…` ID and display title independent. Add `/session-slug` as a second entry into the existing Debug dialog, show the current slug and generation pattern, and allow regeneration with `r`.

Use isolated experimental debug endpoints for reading and regeneration. Persist changes through the internal durable `session.slug.changed` event and existing projector. Generate with `Slug.create()` until the value differs from the current slug; preserve the same cross-session uniqueness behavior as new sessions.

**Consequences:** The feature does not rekey messages or other session relations, does not interrupt execution, and does not expand stable `Session.Info` or the public event manifest. It adds two experimental APIs, generated-client updates, Core/Protocol/Server/TUI tests, and `SESSION_IDENTITY.md`.

## D-007 — Read-only proxy profile API

**Date:** 2026-12-16

**Status:** Proposed after source investigation

**Source:** User requirement for an interactive profile list

Expose configured profiles through `GET /api/experimental/proxy` with identifier `experimental.proxy.list`. Use the existing `LocationQuery` and `Location.response(...)` conventions. Return `{ id, url }` entries, with URL userinfo removed. The selector derives `Default` and the current selection from session metadata; Core remains the authoritative validator before model requests.

**Consequences:** The selector has a narrow, Location-scoped data source without exposing credentials or extending `Session.Info`. This adds one isolated Schema/Protocol/Server API and a generated-client refresh. Metadata updates still use `session.update`.

## D-006 — Interactive proxy switching

**Date:** 2026-12-16

**Status:** Requirement accepted; command semantics proposed

**Source:** User instruction

A running terminal session must support switching its proxy through a new slash command. Implement `/proxy` as a local TUI `KeymapCommand`, using the existing `/rename` and `session.update` pattern.

Proposed syntax: `/proxy` opens a `DialogSelect` containing `Default` and all named profiles, marks the current selection, and shows redacted endpoints. `/proxy <profile>` selects a named profile directly, and `/proxy default` removes only the fork metadata key. The selector and direct forms share one metadata update path. The command works while busy and applies to the next prepared request or retry; it does not interrupt an active stream or tools. Preserve unrelated metadata during every update.

**Consequences:** Interactive selection and fast argument forms are part of the first implementation. The list requires the read-only API in D-007; loading, failure, empty, and unavailable-current-profile states need explicit handling.

## D-005 — Upstream synchronization policy

**Date:** 2026-12-16

**Status:** Proposed

Use `dev` as the long-lived fork integration branch and short-lived feature branches for changes. Merge `upstream/dev` into `dev`; do not rebase or force-push a published integration branch. Keep implementation in fork-owned modules and minimize edits to upstream files.

**Consequences:** Metadata persistence requires no database changes or `Session.Info` additions, and transport integration requires no AI or Rust API changes. The selector adds an isolated experimental list API and generated-client refresh. Expected small upstream touchpoints and the post-merge checklist are documented in `SESSION_PROXY.md`.

## D-004 — Per-session proxy architecture

**Date:** 2026-12-16

**Status:** Proposed after source investigation

- Store a namespaced proxy profile identifier in existing `Session.metadata`.
- Keep named endpoints in a separate global `opencode-fork.json` file.
- Resolve profiles in a Location-scoped Core module and use per-request Undici dispatchers with their matching fetch implementation.
- Compose transport handling into `SessionModelRequest.options.http`; merge fetch init where the existing Bun timeout layer currently replaces it.
- Use the existing HTTP path for proxied stateful model exchanges until WebSocket proxying is implemented.
- Fail closed on unknown profiles and incompatible provider custom fetch implementations.
- Cover model traffic first, then add explicit adapters for tools, MCP, shell, and other network paths.

**Consequences:** Concurrent sessions can use different proxies without process-global mutation. The design requires no database, `Session.Info`, AI, or Rust API changes. The selector adds a narrow experimental list API and generated-client types. Bun compatibility, WebSocket fallback coverage, and media inheritance remain executable verification items listed in `SESSION_PROXY.md`.

## D-003 — Documentation and session continuity

**Date:** 2026-12-16

**Status:** Accepted

**Source:** User instruction

- Think and write documentation in English; communicate with the user in Russian.
- Use the root `AGENTS.md` fork section as the compact entry point for a fresh agent session.
- Maintain `docs/fork/BACKLOG.md` and the fork section of `AGENTS.md` as evergreen documents.
- Keep this decision log and update relevant documentation after every completed work phase.
- Label verified facts, user-provided information, and hypotheses separately.

**Consequences:** Root `AGENTS.md` receives only a small fork-specific section to limit upstream conflicts. Detailed project documentation lives under `docs/fork/`.

## D-002 — Initial proxy targets

**Date:** 2026-12-16

**Status:** Accepted as configuration inputs; connectivity unverified

**Source:** User-provided information

| Name            | Protocol   | Endpoint             |
| --------------- | ---------- | -------------------- |
| Psiphon         | SOCKS5     | `192.168.1.55:10808` |
| Psiphon         | HTTP/HTTPS | `192.168.1.55:18080` |
| Proton via gost | SOCKS5     | `192.168.1.55:10809` |
| Proton via gost | HTTP       | `192.168.1.55:18081` |

**Consequences:** The design must support both HTTP and SOCKS5 proxies and multiple named local-network endpoints. These entries are not yet verified runtime profiles and must not be treated as reachable until tested.

## D-001 — Fork and upstream layout

**Date:** 2026-12-16

**Status:** Accepted and verified locally

- Upstream: `https://github.com/anomalyco/opencode.git`
- Fork/origin: `https://github.com/lagovi/opencode.git`
- Default development branch: `dev`
- The local clone retains full Git history for upstream synchronization.

**Consequences:** Base fork work on `origin/dev`; fetch from `upstream` and assess every integration against the current upstream `dev`. Keep fork-specific implementation isolated and edits to upstream-owned files minimal.
