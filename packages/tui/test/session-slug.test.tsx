import { expect, test } from "bun:test"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"

const session = {
  id: "ses_slug_debug",
  title: "Slug debug",
  projectID: "proj_test",
  location: { directory },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 0, updated: 0 },
}

test("/session-slug shows the current slug and regenerates it from the debug dialog", async () => {
  await using setup = await createAppFixture({
    width: 110,
    height: 34,
    args: { sessionID: session.id },
    fetch: (url, request) => {
      if (url.pathname === "/api/session") return json({ data: [session], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
      if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/experimental/debug/session/${session.id}/slug`) {
        expect(request.method).toBe("GET")
        return json({ data: { slug: "quiet-river" } })
      }
      if (url.pathname === `/api/experimental/debug/session/${session.id}/slug/regenerate`) {
        expect(request.method).toBe("POST")
        return json({ data: { slug: "brave-comet" } })
      }
      return undefined
    },
  })

  await setup.waitForFrame((frame) => frame.includes("Slug debug"))
  await setup.mockInput.typeText("/session-slug")
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) =>
      frame.includes("Session ID") &&
      frame.includes(session.id) &&
      frame.includes("Session slug") &&
      frame.includes("quiet-river") &&
      frame.includes("<adjective>-<noun>") &&
      frame.includes("regenerate slug"),
  )

  setup.mockInput.pressKey("r")
  await setup.waitForFrame(
    (frame) => frame.includes("brave-comet") && frame.includes("Session slug changed to brave-comet"),
  )
  expect(setup.captureCharFrame()).toContain(session.id)
})
