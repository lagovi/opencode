import { expect, test } from "bun:test"
import type { OpenCodeEvent, SessionInfo } from "@opencode/client"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"

const session = {
  id: "ses_usage_stats",
  title: "Usage stats",
  projectID: "proj_test",
  location: { directory },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 0, updated: 0 },
}

test("session usage stays in the footer and resets from /session-stats", async () => {
  const metadata: NonNullable<SessionInfo["metadata"]> = { "proxy.profile": "default", "fork.owner": "user" }
  let resetAt: number | undefined
  let updatedMetadata: SessionInfo["metadata"]
  let publish: ((event: OpenCodeEvent) => void) | undefined
  await using setup = await createAppFixture({
    width: 110,
    height: 34,
    args: { sessionID: session.id },
    fetch: async (url, request) => {
      if (url.pathname === "/api/session") return json({ data: [{ ...session, metadata }], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) {
        if (request.method === "PATCH") {
          const body = (await request.json()) as { metadata: NonNullable<SessionInfo["metadata"]> }
          updatedMetadata = body.metadata
          Object.assign(metadata, body.metadata)
          resetAt = body.metadata["opencode-fork.usageResetAt"] as number
          publish?.({
            id: "evt_usage_reset",
            type: "session.metadata.updated",
            created: resetAt,
            durable: { aggregateID: session.id, seq: 1, version: 1 },
            data: { sessionID: session.id, metadata: body.metadata },
          })
          return new Response(null, { status: 204 })
        }
        return json({ data: { ...session, metadata } })
      }
      if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/experimental/session/${session.id}/usage`) {
        const from = Number(url.searchParams.get("from") ?? 0)
        const zero = resetAt !== undefined && from >= resetAt
        return json({
          data: {
            since: from,
            requests: zero ? 0 : 2,
            tokens: zero
              ? { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
              : { input: 100, output: 40, reasoning: 10, cache: { read: 20, write: 5 } },
          },
        })
      }
      return undefined
    },
  })

  publish = (event) => setup.events.emit(event)
  await setup.waitForFrame((frame) => frame.includes("2 req · 175 tokens"))
  await setup.mockInput.typeText("/session-stats")
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) =>
      frame.includes("Session usage") &&
      frame.includes("Requests") &&
      frame.includes("Input") &&
      frame.includes("100") &&
      frame.includes("Output") &&
      frame.includes("Reasoning") &&
      frame.includes("Cache read") &&
      frame.includes("Cache write") &&
      frame.includes("Total tokens") &&
      frame.includes("reset counters"),
  )

  setup.mockInput.pressKey("r")
  await setup.waitForFrame(
    (frame) => frame.includes("0 req · 0 tokens") && frame.includes("Session usage counters reset"),
  )
  expect(resetAt).toBeNumber()
  expect(updatedMetadata).toMatchObject({
    "proxy.profile": "default",
    "fork.owner": "user",
    "opencode-fork.usageResetAt": resetAt,
  })
  expect(setup.captureCharFrame()).toContain("0")
})
