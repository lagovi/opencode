import { expect } from "bun:test"
import { Session } from "@opencode/schema/session"
import { Effect, Schema } from "effect"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const SessionResponse = Schema.Struct({ data: Schema.toEncoded(Session.Info) })
const SlugResponse = Schema.Struct({ data: Schema.Struct({ slug: Schema.String }) })

it.live("reads and regenerates a session slug through the debug API", () =>
  Effect.gen(function* () {
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const request = (path: string, method: string, status: number, body?: unknown) =>
      Effect.promise(async () => {
        const response = await handler(
          new Request(`http://opencode.local${path}`, {
            method,
            headers: { "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
          }),
        )
        expect(response.status).toBe(status)
        return response.json()
      })

    const created = Schema.decodeUnknownSync(SessionResponse)(
      yield* request("/api/session", "POST", 200, { title: "Stable title" }),
    ).data
    const path = `/api/experimental/debug/session/${created.id}/slug`
    const initial = Schema.decodeUnknownSync(SlugResponse)(yield* request(path, "GET", 200)).data.slug
    const next = Schema.decodeUnknownSync(SlugResponse)(yield* request(`${path}/regenerate`, "POST", 200)).data.slug
    const stored = Schema.decodeUnknownSync(SlugResponse)(yield* request(path, "GET", 200)).data.slug
    const unchanged = Schema.decodeUnknownSync(SessionResponse)(
      yield* request(`/api/session/${created.id}`, "GET", 200),
    ).data

    expect(initial).toMatch(/^[a-z]+-[a-z]+$/)
    expect(next).toMatch(/^[a-z]+-[a-z]+$/)
    expect(next).not.toBe(initial)
    expect(stored).toBe(next)
    expect(unchanged).toMatchObject({ id: created.id, title: "Stable title" })

    const missing = `/api/experimental/debug/session/${Session.ID.make("ses_missing_slug")}/slug`
    expect(yield* request(missing, "GET", 404)).toMatchObject({ _tag: "SessionNotFoundError" })
    expect(yield* request(`${missing}/regenerate`, "POST", 404)).toMatchObject({ _tag: "SessionNotFoundError" })
  }).pipe(Effect.scoped),
)
