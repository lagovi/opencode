# Running and Installing the Fork

Instructions for running `lagovi/opencode` from the `session-stats` branch.

## Verified Scope

- The changes target **OpenCode V2**: the TypeScript CLI/TUI and its server. The monorepo package version is `2.5.1`; the upstream baseline is `a35f0dc445` on `dev`.
- The branch contains session-slug debugging/regeneration and persistent request/token statistics with manual reset. Per-session proxying remains a design task in `SESSION_PROXY.md`.
- The implementation is in shared Schema, Core, Protocol, Server, Client, CLI/TUI, and generated Rust API code. It is not Linux-specific.
- The build script defines targets for Linux, macOS, and Windows on x64 and ARM64, including Linux musl and x64 baseline variants.
- Verification was performed on **Linux x64** with Bun `1.4.4`. A local headless build succeeded and the resulting executable reported `opencode v0.0.0-session-stats-202612170246`. macOS, Windows, ARM64, and musl artifacts have not been built or tested in this fork session.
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

## Install on a Remote Machine

Use a machine supported by the build script and install Git and Bun 1.4.4. Then clone the published feature branch:

```sh
git clone --branch session-stats --single-branch https://github.com/lagovi/opencode.git
cd opencode
bun install --frozen-lockfile
```

For development or repeated source-based use, launch it with:

```sh
bun run dev /path/to/project
```

For a standalone headless CLI/TUI executable, build the native target:

```sh
bun run --cwd packages/cli script/build.ts --single --skip-web-ui
```

`--single` selects the current OS and architecture. `--skip-web-ui` omits the separate Rune web assets; the terminal interface and fork server functionality are included.

On a remote **Linux x64 glibc** machine, install the result as a separate command:

```sh
install -Dm755 packages/cli/dist/cli-linux-x64/bin/opencode "$HOME/.local/bin/opencode-fork"
export PATH="$HOME/.local/bin:$PATH"
opencode-fork --version
opencode-fork /path/to/project
```

The separate `opencode-fork` name avoids replacing an existing `opencode` installation. Add the `PATH` export to the shell startup file for future login shells. For Linux ARM64, use `cli-linux-arm64` instead; for musl systems, build with the matching target below.

## Build Targets

The build script accepts an exact target through `OPENCODE_TARGET`, for example:

```sh
OPENCODE_TARGET=linux-arm64 bun run --cwd packages/cli script/build.ts --skip-web-ui
```

| Target value | Output executable |
| --- | --- |
| `linux-x64` | `packages/cli/dist/cli-linux-x64/bin/opencode` |
| `linux-x64-baseline` | `packages/cli/dist/cli-linux-x64-baseline/bin/opencode` |
| `linux-arm64` | `packages/cli/dist/cli-linux-arm64/bin/opencode` |
| `linux-x64-musl` | `packages/cli/dist/cli-linux-x64-musl/bin/opencode` |
| `linux-x64-baseline-musl` | `packages/cli/dist/cli-linux-x64-baseline-musl/bin/opencode` |
| `linux-arm64-musl` | `packages/cli/dist/cli-linux-arm64-musl/bin/opencode` |
| `darwin-x64` | `packages/cli/dist/cli-darwin-x64/bin/opencode` |
| `darwin-x64-baseline` | `packages/cli/dist/cli-darwin-x64-baseline/bin/opencode` |
| `darwin-arm64` | `packages/cli/dist/cli-darwin-arm64/bin/opencode` |
| `windows-x64` | `packages/cli/dist/cli-windows-x64/bin/opencode.exe` |
| `windows-x64-baseline` | `packages/cli/dist/cli-windows-x64-baseline/bin/opencode.exe` |
| `windows-arm64` | `packages/cli/dist/cli-windows-arm64/bin/opencode.exe` |

These entries are supported build-script targets, not a claim that every artifact has passed platform testing. Build and test on the destination OS/architecture before relying on an unverified target.

## Verification Boundary

Focused Core, Protocol, Server, and TUI tests, generated-client checks, Rust formatting, and the repository-wide lint/type checks passed on Linux x64. The standalone binary was built and its `--version` command was exercised. A separately installed background server and interactive end-to-end provider requests through that binary have not been tested.
