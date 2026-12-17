export * as SessionTrip from "./trip.js"

import { sql } from "drizzle-orm"
import { DateTime, Effect } from "effect"
import { Event } from "@opencode/schema/event"
import { Session } from "@opencode/schema/session"
import { SessionEvent } from "@opencode/schema/session-event"
import { Database } from "../database/database.js"
import { EventTable } from "../event/sql.js"
import { SessionMessageTable } from "./sql.js"

type Aggregate = {
  requests: number
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}

export const get = Effect.fn("SessionTrip.get")(function* (session: Session.Info, from?: number) {
  const db = (yield* Database.Service).db
  const since = Math.max(DateTime.toEpochMillis(session.time.created), from ?? 0)
  const to = Date.now()
  const select = sql`
    SELECT
      count(*) AS requests,
      coalesce(sum(json_extract(source.data, '$.tokens.input')), 0) AS input,
      coalesce(sum(json_extract(source.data, '$.tokens.output')), 0) AS output,
      coalesce(sum(json_extract(source.data, '$.tokens.reasoning')), 0) AS reasoning,
      coalesce(sum(json_extract(source.data, '$.tokens.cache.read')), 0) AS cacheRead,
      coalesce(sum(json_extract(source.data, '$.tokens.cache.write')), 0) AS cacheWrite
    FROM source
  `
  const messages = yield* db
    .get<Aggregate>(sql`
      WITH source AS (
        SELECT data FROM ${SessionMessageTable}
        WHERE session_id = ${session.id}
          AND type = 'assistant'
          AND time_created >= ${since}
          AND time_created < ${to}
      )
      ${select}
    `)
    .pipe(Effect.orDie)
  const auxiliary = yield* db
    .get<Aggregate>(sql`
      WITH source AS (
        SELECT data FROM ${EventTable}
        WHERE aggregate_id = ${session.id}
          AND type = ${Event.versionedType(SessionEvent.UsageRecorded.type, SessionEvent.UsageRecorded.durable.version)}
          AND created >= ${since}
          AND created < ${to}
      )
      ${select}
    `)
    .pipe(Effect.orDie)
  return {
    since: DateTime.makeUnsafe(since),
    requests: (messages?.requests ?? 0) + (auxiliary?.requests ?? 0),
    tokens: {
      input: (messages?.input ?? 0) + (auxiliary?.input ?? 0),
      output: (messages?.output ?? 0) + (auxiliary?.output ?? 0),
      reasoning: (messages?.reasoning ?? 0) + (auxiliary?.reasoning ?? 0),
      cache: {
        read: (messages?.cacheRead ?? 0) + (auxiliary?.cacheRead ?? 0),
        write: (messages?.cacheWrite ?? 0) + (auxiliary?.cacheWrite ?? 0),
      },
    },
  }
})
