import { describe, expect } from "bun:test"
import path from "path"
import { asc, eq } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { EventTable } from "@opencode/core/event/sql"
import { Location } from "@opencode/core/location"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionTable } from "@opencode/core/session/sql"
import { SessionStore } from "@opencode/core/session/store"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { globalProjectNode } from "./lib/project"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, SessionProjector.node, SessionStore.node, Session.node]),
    [
      Bus.node.replace(Bus.configured({ persist: true })),
      Project.node.replace(globalProjectNode),
      SessionExecution.node.replace(SessionExecution.noopLayer),
    ],
  ),
)
const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })

describe("Session slug", () => {
  it.effect("regenerates and replays the slug without changing session identity", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const source = (yield* Database.Service).db
      const created = yield* session.create({ location, title: "Stable title" })
      const initial = yield* session.slug(created.id)
      const next = yield* session.regenerateSlug(created.id)

      expect(initial).toMatch(/^[a-z]+-[a-z]+$/)
      expect(next).toMatch(/^[a-z]+-[a-z]+$/)
      expect(next).not.toBe(initial)
      expect(yield* session.slug(created.id)).toBe(next)
      expect(yield* session.get(created.id)).toMatchObject({ id: created.id, title: "Stable title" })

      const events = (yield* source
        .select()
        .from(EventTable)
        .where(eq(EventTable.aggregate_id, created.id))
        .orderBy(asc(EventTable.seq))
        .all()
        .pipe(Effect.orDie)).map((event) => ({
        id: event.id,
        created: event.created,
        aggregateID: event.aggregate_id,
        seq: event.seq,
        type: event.type,
        data: event.data,
      }))
      const tmp = yield* tmpdirScoped()
      const targetLayer = AppNodeBuilder.build(
        LayerNode.group([Database.node, Bus.node, SessionProjector.node, SessionStore.node]),
        [
          Database.node.replace(Database.configured({ path: path.join(tmp.path, "target.sqlite") })),
          Bus.node.replace(Bus.configured({ persist: true })),
        ],
      )

      yield* Effect.gen(function* () {
        const db = (yield* Database.Service).db
        const targetBus = yield* Bus.Service
        yield* db
          .insert(ProjectTable)
          .values({ id: created.projectID, worktree: location.directory, sandboxes: [] })
          .run()
          .pipe(Effect.orDie)
        yield* Effect.forEach(events, (event) => targetBus.replay(event), { discard: true })

        const stored = yield* db
          .select({ id: SessionTable.id, slug: SessionTable.slug, title: SessionTable.title })
          .from(SessionTable)
          .where(eq(SessionTable.id, created.id))
          .get()
          .pipe(Effect.orDie)
        expect(stored).toEqual({ id: created.id, slug: next, title: "Stable title" })
      }).pipe(Effect.provide(Layer.fresh(targetLayer)))
    }),
  )

  it.effect("rejects slug reads and regeneration for an unknown session", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const sessionID = Session.ID.make("ses_missing_slug")
      const error = new Session.NotFoundError({ sessionID })

      expect(yield* Effect.flip(session.slug(sessionID))).toEqual(error)
      expect(yield* Effect.flip(session.regenerateSlug(sessionID))).toEqual(error)
    }),
  )
})
