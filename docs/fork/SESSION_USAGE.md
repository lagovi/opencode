# Per-Session Usage Trip Counter

Living design and verification record for persistent session request/token statistics and manual reset.

**Status:** Implemented on `session-stats`; focused and repository-wide verification passed.

**Branch base:** The `session-stats` branch also contains the preceding `session-slug` changes.

**Upstream baseline:** `a35f0dc445` on `dev`.

## User Requirements

- Continuously display request and consumed-token counts for the current session.
- Provide a token breakdown.
- Let the user reset the visible counters to zero, like a car's trip odometer.
- Count from session creation until the user selects a reset point; do not erase history.

## Verified Facts

- `Session.Info.tokens` aggregates usage, but it has no request count or adjustable baseline (`packages/schema/src/session.ts`).
- Each assistant message represents one model step. `session.step.ended` records its token usage; failed steps may have no usage (`packages/schema/src/session-event.ts`).
- Title generation, explicit generation, and compaction publish internal `session.usage.recorded` events with a source and token usage.
- TUI transcripts are paginated. Summing `data.session.message.list()` would omit unloaded history (`packages/client/src/solid/data.ts`).
- Existing `Session.Metadata` accepts arbitrary JSON, persists through session events, and is inherited by children and forks (`packages/schema/src/session-metadata.ts`).
- The existing global experimental SessionStats endpoint has different scope and accounting rules; title and generate usage are not included in its aggregate.

## Design

Add an isolated read-only `SessionTrip` Core aggregator and experimental API:

```text
GET /api/experimental/session/:sessionID/usage?from=<unix-ms>
experimental.session.usage
```

The response contains `requests`, `tokens`, and the effective `since` timestamp. Tokens retain the existing `TokenUsage.Info` categories: input, output, reasoning, cache read, and cache write. The total is their sum, including both cache categories.

`requests` is the number of assistant steps plus `session.usage.recorded` events. It includes calls that return no usage and auxiliary title/generate/compaction calls. The default lower bound is the session's creation time, which excludes inherited pre-fork history. An explicit reset bound is clamped to that creation time. No tool calls, user prompts, or subagent sessions are included.

The TUI stores only the reset timestamp in the existing metadata key `opencode-fork.usageResetAt`. Reset preserves every other metadata key. It does not delete messages, durable events, or aggregate session totals.

The existing prompt footer always shows `N req · N tokens` for a routed session. It refreshes on step and usage events. `/session-stats` opens a dialog with the same live resource, a row per token category, the total, the effective start time, and an `r` reset action. The compact footer links to this dialog by mouse; narrow layouts retain the short summary while the dialog keeps the full breakdown.

## Interpretation

“Requests” means model API calls, not user-entered prompts. Failed model calls count as requests even when the provider reports no tokens. Usage appears after the corresponding projected request/event is available; in-flight token totals are not estimated.

## Verified Checks

The following passed with Bun 1.4.4:

- Core `test/session-trip.test.ts`: complete request/token aggregation, a step without token usage, auxiliary generate usage, reset boundaries, session isolation, and the fork creation boundary.
- Core `test/session-usage.test.ts`: all four pre-existing provider usage/cost tests still pass alongside the trip test.
- Server `test/session-usage.test.ts`: zero-usage response, input range handling, durable metadata reset storage with unrelated-key preservation, and missing-session 404.
- Protocol experimental identifier and OpenAPI pattern tests: 2 passed.
- TUI `test/session-stats.test.tsx`: real `/session-stats` input, persistent footer summary, all token rows, reset through `r`, metadata preservation, zeroed values, and live footer refresh through `session.metadata.updated`.
- TUI `test/feature-plugins/prompt-footer.test.tsx` and `test/session-slug.test.tsx`: the combined run passed all 7 tests, including the existing goal, shortcut, subagent, shell, and layout scenarios.
- `bun run --cwd packages/protocol check:generated` and `bun run --cwd packages/cli-rs cargo fmt --check` passed.
- Root `bun run check` passed all 35 lint/type-check tasks. The existing `packages/ui` warnings remain unchanged.
- `git diff --check` passed.

Reset uses the existing PATCH Session endpoint, then invalidates and re-reads the session before refreshing usage. This removes dependence on whether the metadata event or HTTP response arrives first.

## Verification Boundary

Tests exercise the real Core aggregator and an in-process HTTP server. TUI tests use the production application and a fixture HTTP server/event stream. A separately installed OpenCode background server has not been exercised with this build.

## Upstream Synchronization

Keep the aggregator in a fork-owned `session/trip.ts` (the existing `session/usage.ts` owns provider usage normalization and cost calculation) and its small schema in `session-usage.ts`. Use the existing Session Protocol/Server groups and metadata update endpoint. After upstream merges, recheck Step/UsageRecorded accounting, event inventory visibility, footer layout, and generated-client changes. Do not replace the timestamp baseline with a client-local message reduction.
