# Session Identity and Debug Slug

Living document for the fork's session-identity debugging tools.

**Status:** Implemented on branch `session-stats` (originally developed on `session-slug`); focused and repository-wide verification passed.

**Upstream baseline:** `a35f0dc445` on `dev`.

## Verified Identity Model

OpenCode has three distinct session naming values:

- **Session ID** is the durable identity and database key. `Session.ID.create()` emits `ses_` followed by 26 characters (`packages/schema/src/session-id.ts:5`, `packages/schema/src/identifier.ts:3`). The first 12 hexadecimal characters encode an inverted timestamp-and-counter value for descending ordering; the remaining 14 characters are random base-62 characters (`packages/schema/src/identifier.ts:16`). The legacy validator accepts any string starting with `ses`; newly generated values use the canonical form above.
- **Slug** is a generated internal name such as `quiet-river`. `Slug.create()` independently selects one adjective and one noun with `Math.random()` and joins them with `-` (`packages/core/src/util/slug.ts:68`). Creation records the value in `session.created`, and the projector stores it in `session_v2.slug` (`packages/core/src/session.ts:324`, `packages/core/src/session/projector.ts:1016`). The column has no uniqueness constraint, so the generator does not guarantee cross-session uniqueness.
- **Title** is an optional display label. `/rename` changes it independently of the ID and slug.

The current `Session.Info` wire contract exposes the ID and title but not the slug (`packages/schema/src/session.ts:31`). The legacy V1 contract did include it (`packages/schema/src/v1/session.ts:534`).

## User-Visible Tools

- `/session-slug` opens the existing Debug dialog for the current session.
- `/debug` opens the same dialog through its existing entry point.
- The dialog shows `Session ID`, `Session slug`, and the `<adjective>-<noun>` generation format alongside the existing diagnostics.
- Press `r` or activate **regenerate slug** to generate a different value with the same `Slug.create()` generator used for new sessions.
- A success toast reports the new value. Loading and request failures leave the previous selection intact.
- Regeneration does not change the session ID, title, messages, or execution lifecycle.

## API and Persistence

Two experimental endpoints extend the existing debug group:

```text
GET  /api/experimental/debug/session/:sessionID/slug
POST /api/experimental/debug/session/:sessionID/slug/regenerate
```

Their identifiers are `experimental.debug.session.slug` and `experimental.debug.session.regenerateSlug`. Both return `{ "data": { "slug": "..." } }` over HTTP; the generated Promise client unwraps `data` and returns `{ slug }`.

`Session.regenerateSlug` reads the current value, generates until it differs, and publishes the internal durable `session.slug.changed` event (`packages/core/src/session.ts`). The projector updates the slug and `time_updated` (`packages/core/src/session/projector.ts`). The event belongs to `DurableDefinitions` but not the public event `Definitions`, so replay support does not expand the public event manifest.

The debug API avoids adding slug to stable `Session.Info`. Generated TypeScript and Rust clients are refreshed through the standard generators.

## Verified Checks

The following passed with Bun 1.4.4:

```sh
# From packages/core
bun run script/test.ts test/session-slug.test.ts

# From packages/server
bun test test/debug-session-slug.test.ts

# From packages/tui
bun test --timeout 30000 test/session-slug.test.tsx

# From packages/protocol
bun test test/experimental-identifiers.test.ts test/openapi-patterns.test.ts
```

Coverage includes:

- Canonical slug shape and a different regenerated value.
- Unchanged session ID and title.
- Durable replay into a fresh SQLite database.
- Missing-session errors for both HTTP operations.
- Real TUI input of `/session-slug`, debug rendering, and regeneration through the generated client.
- Experimental API naming and OpenAPI pattern checks.

Repository-wide verification also passed:

- `bun run check` from the repository root: all 35 lint and type-check tasks succeeded. The existing 68 warnings in `packages/ui` remain unchanged.
- `bun run --cwd packages/protocol check:generated`: generated OpenAPI output is current.
- `bun run --cwd packages/cli-rs cargo fmt --check`: generated Rust formatting is valid.
- Type checks passed in Schema, Core, Protocol, Client, Server, and TUI; `git diff --check` passed.

Generation requires both package pipelines when Protocol changes:

```sh
bun run --cwd packages/protocol generate
bun run --cwd packages/client generate
```

## Verification Boundary

The tests exercise real Core services, an in-process HTTP server, the generated client, and the production TUI against a fixture HTTP server. A separately installed OpenCode background server has not been exercised for this feature.

## Upstream Synchronization

Keep the debug endpoints in the existing debug Protocol/Server groups and keep regeneration in the Session domain. Do not replace the durable event with a direct database update: replay must preserve the value.

After upstream merges:

1. Recheck changes to `util/slug.ts`; regeneration intentionally follows the current new-session generator.
2. Recheck `SessionEvent` projection and durable inventory changes.
3. Regenerate Protocol and Client outputs when API composition changes.
4. Run `test/session-slug.test.ts` in Core, `test/debug-session-slug.test.ts` in Server, and `test/session-slug.test.tsx` in TUI.
