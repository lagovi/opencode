import { expect } from "bun:test"
import { Session } from "@opencode/schema/session"
import { SessionUsage } from "@opencode/schema/session-usage"
import { Effect, Schema } from "effect"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const SessionResponse = Schema.Struct({ data: Schema.toEncoded(Session.Info) })
const UsageResponse = Schema.Struct({ data: Schema.toEncoded(SessionUsage.Info) })

it.live("reads one session's usage through the experimental API", () =>
  Effect.gen(function* () {
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const request = (path: string, method = "GET", body?: unknown) =>
      Effect.promise(async () => {
        const response = await handler(
          new Request(`http://opencode.local${path}`, {
            method,
            headers: { "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
          }),
        )
        const text = await response.text()
        return { status: response.status, body: text ? JSON.parse(text) : null }
      })

    const created = yield* request("/api/session", "POST", { title: "Usage" })
    expect(created.status).toBe(200)
    const session = Schema.decodeUnknownSync(SessionResponse)(created.body).data
    const response = yield* request(`/api/experimental/session/${session.id}/usage?from=0`)
    expect(response.status).toBe(200)
    expect(Schema.decodeUnknownSync(UsageResponse)(response.body).data).toEqual({
      since: session.time.created,
      requests: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })

    const resetAt = session.time.created + 1_000
    const updated = yield* request(`/api/session/${session.id}`, "PATCH", {
      metadata: { "fork.owner": "user", "opencode-fork.usageResetAt": resetAt },
    })
    expect(updated.status).toBe(204)
    const reset = yield* request(`/api/experimental/session/${session.id}/usage?from=${resetAt}`)
    expect(reset.status).toBe(200)
    expect(Schema.decodeUnknownSync(UsageResponse)(reset.body).data).toMatchObject({ since: resetAt, requests: 0 })
    const stored = yield* request(`/api/session/${session.id}`)
    expect(Schema.decodeUnknownSync(SessionResponse)(stored.body).data.metadata).toEqual({
      "fork.owner": "user",
      "opencode-fork.usageResetAt": resetAt,
    })

    const missing = yield* request(`/api/experimental/session/${Session.ID.make("ses_missing_usage")}/usage`)
    expect(missing.status).toBe(404)
    expect(missing.body).toMatchObject({ _tag: "SessionNotFoundError" })
  }).pipe(Effect.scoped),
)
