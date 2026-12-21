# Running and Installing the Fork

Instructions for running `lagovi/opencode` from the `session-stats` branch.

## Verified Scope

- The changes target **OpenCode V2**: the TypeScript CLI/TUI and its server. The monorepo package version is `2.5.1`; the upstream baseline is `a35f0dc445` on `dev`.
- The branch contains session-slug debugging/regeneration, persistent request/token statistics with manual reset, and per-session proxy selection (`/proxy` and `opencode-fork.json`).
- The implementation is in shared Schema, Core, Protocol, Server, Client, CLI/TUI, and generated Rust API code. It is not Linux-specific.
- The build script defines targets for Linux, macOS, and Windows on x64 and ARM64, including Linux musl and x64 baseline variants.
- Verification was performed on **Linux x64** with Bun `1.4.4`. Local headless builds succeeded and the resulting executables reported branch-specific development versions. macOS, Windows, ARM64, and musl artifacts have not been built or tested in this fork session.
- `packages/desktop` (OpenCode Rune) has no fork-specific UI changes. The commands below use the V2 terminal interface.

The version embedded in a development binary identifies the branch and build time; it is not the npm package version. The public `@opencode/cli` npm package does not contain these fork changes.

## Run on the Current Linux Machine

The repository is at `/home/uzzzver/Projects/opencode-fork`.

Install Bun 1.4.4 if it is not already available:

```sh
curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4"
export PATH="$HOME/.bun/bin:$PATH"
bun --version
```

Install dependencies and start the fork:

```sh
cd /home/uzzzver/Projects/opencode-fork
bun install --frozen-lockfile
bun run dev .
```

Replace `.` with another project directory when needed. Use `bun run dev`, which starts the branch's own code. The `dev:live` script intentionally connects the TUI to the installed background OpenCode service and is therefore unsuitable for testing the fork's new server endpoints.

A Linux x64 binary has also been built locally. It is ignored by Git and is available only in this working tree:

```sh
cd /home/uzzzver/Projects/opencode-fork
./packages/cli/dist/cli-linux-x64/bin/opencode --version
./packages/cli/dist/cli-linux-x64/bin/opencode .
```

## Build Version and Free Models

The OpenCode inference gateway checks the `User-Agent` version and rejects `0.0.0-*` preview builds for free models with HTTP 426 `UpgradeRequired`. `./install-fork` therefore builds with `OPENCODE_VERSION=<package.json version>-fork.<UTC timestamp>` (for example `2.5.1-fork.202612190800`) and `OPENCODE_CHANNEL=session-stats`. The channel keeps the fork's own service registration and database; the semver version keeps free-model requests past the gateway version check.

## Proxy Profiles

Create `~/.config/opencode/opencode-fork.json` (or `$XDG_CONFIG_HOME/opencode/opencode-fork.json`) with named profiles:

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

### PXPool accesses

PXPool accesses are selected from the same `/proxy` dialog. Configuration lives in the same file under `pxpool`:

```json
{
  "pxpool": {
    "baseUrl": "http://192.168.1.55:8765",
    "tokenFile": "~/.config/pxpool/web-token",
    "portRange": [19100, 19199],
    "transport": "http",
    "releaseOnExit": true
  }
}
```

Token resolution order is `PXPOOL_WEB_TOKEN`, then the token file (default `~/.config/pxpool/web-token`, mode `0600`), then inline `pxpool.token`. To provision the token locally from the PXPool server:

```sh
mkdir -p ~/.config/pxpool
ssh server 'cat ~/.config/pxpool/web-token' > ~/.config/pxpool/web-token
chmod 600 ~/.config/pxpool/web-token
```

In `/proxy`:

- `New proxy (OpenCode check OK)` enables the best PXPool access whose `checks.opencode.verdict` is `OK` (preferring one with a live instance or a recent successful local probe, and skipping accesses whose local probe or tunnel start recently failed), polls until the lease is active, probes the access through OpenCode, and stores `pxpool:<family>:<selector>` in the session metadata or pending pre-session selection only if the probe passed.
- `Browse PXPool catalog…` lists only verified accesses by default (a live PXPool instance or a recent successful local OpenCode probe); `Ctrl+O` toggles showing all accesses, including unverified and recently failed ones, which are marked `dead`/`unverified` in the row. Selecting an access enables it, probes it through OpenCode, and applies the profile only on a passing probe; a failed probe releases the lease.
- `/proxy pxpool:<access>` selects a PXPool profile only when an active lease already exists for it.
- A PXPool profile resolves to the lease's local HTTP or SOCKS5 URL; when no lease is active, model requests fail closed with a message to enable it through `/proxy`.

### Testing a proxy from the menu

In the `/proxy` selector, highlight a profile and press `Shift+T`. The fork starts a temporary headless OpenCode session for the probe (`POST /api/experimental/proxy/test`, 10 s request timeout, 15 s overall, 10 s cold-Location activation budget), sends exactly one native free-model request through that profile's proxy middleware with freshly generated session ID/slug/metadata, removes the session afterwards, and shows `Proxy test F (<profile>, <ms> ms) · <total> ms` (quota available), `Proxy test Q (...)` (quota exhausted, warning variant), or `Proxy test failed (<profile>): <reason> · <total> ms`; the dialog stays open. `Default` tests the direct connection. A PXPool entry tests only an active lease; the `New proxy` and `Browse` entries ask you to pick a concrete profile first.

After a probe, the profile row shows a colored bold letter in the gutter and a matching label on the right: green `F` (`quota available`), yellow `Q` (`quota exhausted`), red `E` (`error`). Results are stored in the TUI storage `proxy-tests` and persist across dialog openings. A `Q` verdict is only valid until the next local 03:00 (`ProxyQuota.nextResetAt` in `packages/core/src/session/proxy-quota.ts`, stored as `quotaResetAt`); after that boundary the row and the PXPool catalog treat the access as `F`/`quota available` again, and the server-side health file does the same when it reads a stored `quota` record. The gateway's own `retry-after` header is not used for this reset.

In `Browse PXPool catalog…`, highlight an access and press `Shift+T` (plain letters keep filtering the list). The dialog description and action title show the current stage with elapsed seconds: `checking existing leases` → `enabling PXPool access` → `waiting for the tunnel` (capped at 20 s) → `probing OpenCode through the proxy` (capped at 20 s). The fork reuses a session lease for that access if one exists; otherwise it enables a probe-only lease marked `ephemeral: true` (never reused as a session proxy), waits for it to become active, probes it through `POST /api/experimental/pxpool/probes` (which runs the native headless-session probe and records the result in the server-side health file `~/.local/state/opencode/opencode-fork-pxpool-health.json`), and releases the probe-only lease afterwards. A failed probe marks the access `dead` for 6 hours so the catalog hides it; a successful probe marks it `verified` for 24 hours. On a tunnel timeout the lease is released and the failure is shown; if the enable job is still running, the release is deferred until PXPool finishes creating the instance and then disables it. The result is shown as `Proxy test F/Q (<access>, <ms> ms)` or `Proxy test failed (<access>): <reason>`, the same `F`/`Q`/`E` marker appears in the catalog list, and the catalog stays open.

The probe does not hard-code a request: it selects a free OpenCode model from the catalog, prepares the request through `SessionModelRequest` (the same path a normal message uses, including the proxy middleware), and sends one `AI.generate` call with no retry. A successful reply is `verdict: free`; a 429 `FreeUsageLimitError` (`QuotaExceeded`) is `verdict: quota` (the proxy reached and authenticated against OpenCode); any other failure is `verdict: error`. A direct `curl` from this machine without any proxy also returned the same 429 `FreeUsageLimitError` with `retry-after` of about an hour, so the daily limit is keyed by IP/UTC day, not by the request format.

### Logs

- `~/.local/share/opencode/log/opencode.log` contains both server entries (`role=server`, for example `Failed to drain Session ...`) and CLI/TUI entries (`role=cli`). Proxy menu and PXPool menu failures are now logged there through the TUI logger instead of being shown only as a toast.
- Probe profiling: the server logs `proxy test timing` with `resolveMs`, `requestMs`, `totalMs`, the verdict, `sessionID`, and `model`; `proxy test failed` records the sanitized error; the TUI logs `proxy test finished` / `PXPool proxy test finished` with the verdict and timings, and PXPool failures include the stage timings (`leaseLookupMs`, `enableRequestMs`, `tunnelWaitMs`, `probeMs`, `totalMs`).
- PXPool probe health: `~/.local/state/opencode/opencode-fork-pxpool-health.json` stores the last local probe verdict, timestamp, and error per access; the catalog marks an access `verified` (live instance or successful probe within 24 h) or `dead` (failed probe or failed tunnel start within 6 h), and OpenCode-checked selection skips `dead` accesses. The PXPool server log (`~/.local/share/pxpool/pxpool.log` on `server`) shows why tunnels fail: `туннель не поднялся за 90 с`, `Lantern не поднялся: ...`, `не удалось зарезервировать VPN Gate: TCP-сервер ... не найден`.
- A one-off request error through a local proxy should appear in this file; check the timestamp and the `role` field.

On the home screen (fresh launch or after `/new`), before any message is sent:

- `/proxy` opens the same selector; `/proxy <profile>` and `/proxy default` set or clear the pending selection. The toast says "for the next session". The first message creates the session with that profile in its metadata.

Inside an open session:

- `/proxy` opens a selector with `Default` and every configured profile; the current profile is marked and the redacted endpoint is shown.
- `/proxy <profile>` selects a profile directly; `/proxy default` returns to the existing transport and removes only the fork metadata key.
- The selection is stored in session metadata and applies to the next model request; it does not interrupt an active stream or tools. Unknown or invalid profiles fail closed before any network request.
- `/session-slug` and `/session-stats` are also available from the home screen; they warn when no session is open.

Rebuild or reinstall after pulling new fork code so the installed `opencodefork` binary includes these changes:

```sh
cd /home/uzzzver/Projects/opencode-fork
./install-fork
```

## Install on a Remote Machine

Install Git and Bun 1.4.4, then clone the published feature branch:

```sh
git clone --branch session-stats --single-branch https://github.com/lagovi/opencode.git
cd opencode
```

Run the fork installer from Bash on Linux/macOS or Git Bash on Windows:

```sh
./install-fork
```

The installer installs dependencies, builds the current platform, copies the executable to `$HOME/.opencode/bin/opencodefork`, and adds that directory to the shell configuration when needed. It uses the existing OpenCode installer for PATH handling. The separate command name preserves an existing `opencode` installation and does not create the upstream `opencode2` shim.

Open a new terminal if the current shell does not yet include the install directory in `PATH`, then run the command from any project directory:

```sh
opencodefork --version
cd /path/to/project
opencodefork
```

To install an already built executable without rebuilding:

```sh
./install-fork --binary packages/cli/dist/cli-linux-x64/bin/opencode
```

Use the path for the actual target. For development without installing the command, use the source entrypoint instead:

```sh
bun install --frozen-lockfile
bun run dev /path/to/project
```

For a standalone headless CLI/TUI executable without installing it, build the native target directly:

```sh
bun run --cwd packages/cli script/build.ts --single --skip-web-ui
```

`--single` selects the current OS and architecture. `--skip-web-ui` omits the separate Rune web assets; the terminal interface and fork server functionality are included.

## Build Targets

The build script accepts an exact target through `OPENCODE_TARGET`, for example:

```sh
OPENCODE_TARGET=linux-arm64 bun run --cwd packages/cli script/build.ts --skip-web-ui
```

| Target value              | Output executable                                             |
| ------------------------- | ------------------------------------------------------------- |
| `linux-x64`               | `packages/cli/dist/cli-linux-x64/bin/opencode`                |
| `linux-x64-baseline`      | `packages/cli/dist/cli-linux-x64-baseline/bin/opencode`       |
| `linux-arm64`             | `packages/cli/dist/cli-linux-arm64/bin/opencode`              |
| `linux-x64-musl`          | `packages/cli/dist/cli-linux-x64-musl/bin/opencode`           |
| `linux-x64-baseline-musl` | `packages/cli/dist/cli-linux-x64-baseline-musl/bin/opencode`  |
| `linux-arm64-musl`        | `packages/cli/dist/cli-linux-arm64-musl/bin/opencode`         |
| `darwin-x64`              | `packages/cli/dist/cli-darwin-x64/bin/opencode`               |
| `darwin-x64-baseline`     | `packages/cli/dist/cli-darwin-x64-baseline/bin/opencode`      |
| `darwin-arm64`            | `packages/cli/dist/cli-darwin-arm64/bin/opencode`             |
| `windows-x64`             | `packages/cli/dist/cli-windows-x64/bin/opencode.exe`          |
| `windows-x64-baseline`    | `packages/cli/dist/cli-windows-x64-baseline/bin/opencode.exe` |
| `windows-arm64`           | `packages/cli/dist/cli-windows-arm64/bin/opencode.exe`        |

These entries are supported build-script targets, not a claim that every artifact has passed platform testing. Build and test on the destination OS/architecture before relying on an unverified target.

## Verification Boundary

Focused Core, Protocol, Server, and TUI tests, generated-client checks, Rust formatting, and the repository-wide lint/type checks passed on Linux x64. The standalone binary was built and its `--version` command was exercised.

The fork installer test passed ten consecutive runs with an isolated home directory. A complete `./install-fork` run also installed dependencies, built the binary, updated an isolated `.bashrc`, and successfully invoked `opencodefork --version` from `/tmp` after loading that configuration. The installer also stops and restarts a running `opencodefork` service around the binary replacement to avoid `Text file busy`. The installed binary reports `v2.5.1-fork.202612190800`; free-model requests now reach the normal quota response instead of the `UpgradeRequired` version error.

The installed `opencodefork` binary (`2.5.1-fork.202612202355`) includes the proxy probe endpoint, the `Shift+T` probe in `/proxy` and the PXPool catalog, and the PXPool selection fix; the restarted service answered `POST /api/experimental/proxy/test` for `psiphon-http` with `ok: true`. Interactive end-to-end provider requests through the binary and real proxy endpoints have not been tested.
