import { describe, expect } from "bun:test"
import { Agent } from "@opencode/schema/agent"
import { Model } from "@opencode/schema/model"
import { Project } from "@opencode/schema/project"
import { Provider } from "@opencode/schema/provider"
import { Session } from "@opencode/schema/session"
import { SessionEvent } from "@opencode/schema/session-event"
import { SessionMessage } from "@opencode/schema/session-message"
import { Money } from "@opencode/schema/money"
import { AbsolutePath } from "@opencode/core/schema"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { ProjectTable } from "@opencode/core/project/sql"
import { SessionMessageTable, SessionTable } from "@opencode/core/session/sql"
import { SessionTrip } from "@opencode/core/session/trip"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { DateTime, Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import { testEffect } from "./lib/effect"

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Database.node, Bus.node]), [
    Bus.node.replace(Bus.configured({ persist: true })),
  ]),
)
const projectID = Project.ID.make("usage-project")
const sessionID = Session.ID.make("ses_usage_root")
const otherID = Session.ID.make("ses_usage_other")
const forkID = Session.ID.make("ses_usage_fork")
const created = Date.UTC(2020, 0, 1)
const encodeMessage = Schema.encodeSync(SessionMessage.Info)
const directory = AbsolutePath.make("/usage")

function info(id: Session.ID, time = created) {
  return Session.Info.make({
    id,
    projectID,
    location: { directory },
    cost: Money.USD.make(0),
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: DateTime.makeUnsafe(time), updated: DateTime.makeUnsafe(time) },
  })
}

function assistant(id: string, time: number, scale = 1): typeof SessionMessageTable.$inferInsert {
  const encoded = encodeMessage(
    SessionMessage.Assistant.make({
      id: SessionMessage.ID.make(id),
      type: "assistant",
      agent: Agent.ID.make("build"),
      model: { id: Model.ID.make("test"), providerID: Provider.ID.make("test") },
      content: [],
      tokens: { input: 100 * scale, output: 40 * scale, reasoning: 10 * scale, cache: { read: 20 * scale, write: 5 * scale } },
      time: { created: DateTime.makeUnsafe(time), completed: DateTime.makeUnsafe(time + 1) },
    }),
  )
  const { id: messageID, type, ...data } = encoded
  return {
    id: SessionMessage.ID.make(messageID),
    session_id: sessionID,
    type,
    seq: time,
    time_created: encoded.time.created,
    data,
  }
}

describe("SessionTrip", () => {
  it.effect("aggregates all requests and token categories from session creation or a reset boundary", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      yield* db
        .insert(ProjectTable)
        .values({ id: projectID, worktree: directory, sandboxes: [] })
        .run()
        .pipe(Effect.orDie)
      yield* db
        .insert(SessionTable)
        .values([
          { id: sessionID, project_id: projectID, slug: "root", directory, version: "test", time_created: created },
          { id: otherID, project_id: projectID, slug: "other", directory, version: "test" },
          {
            id: forkID,
            project_id: projectID,
            fork_session_id: sessionID,
            slug: "fork",
            directory,
            version: "test",
            time_created: created + 3_000,
          },
        ])
        .run()
        .pipe(Effect.orDie)
      yield* db
        .insert(SessionMessageTable)
        .values([
          assistant("msg_usage_first", created + 1_000),
          assistant("msg_usage_without_tokens", created + 2_000, 0),
          { ...assistant("msg_usage_other", created + 1_000, 100), session_id: otherID },
          { ...assistant("msg_usage_fork_inherited", created + 1_000), session_id: forkID },
          { ...assistant("msg_usage_fork_new", created + 4_000), session_id: forkID },
        ])
        .run()
        .pipe(Effect.orDie)
      yield* TestClock.setTime(created + 3_000)
      const bus = yield* Bus.Service
      yield* bus.publish(SessionEvent.UsageRecorded, {
        sessionID,
        source: "generate",
        cost: Money.USD.make(0),
        tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } },
      })

      expect(yield* SessionTrip.get(info(sessionID))).toEqual({
        since: DateTime.makeUnsafe(created),
        requests: 3,
        tokens: { input: 101, output: 42, reasoning: 13, cache: { read: 24, write: 10 } },
      })
      expect(yield* SessionTrip.get(info(sessionID), created + 2_000)).toEqual({
        since: DateTime.makeUnsafe(created + 2_000),
        requests: 2,
        tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } },
      })
      expect(yield* SessionTrip.get(info(sessionID), created + 4_000)).toEqual({
        since: DateTime.makeUnsafe(created + 4_000),
        requests: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      expect(yield* SessionTrip.get(info(forkID, created + 3_000), 0)).toMatchObject({
        requests: 1,
        tokens: { input: 100, output: 40, reasoning: 10, cache: { read: 20, write: 5 } },
      })
      expect(yield* SessionTrip.get(info(otherID))).toMatchObject({ requests: 1 })
    }),
  )
})
