import { expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"

const session = {
  id: "ses_proxy_select",
  title: "Proxy select",
  projectID: "proj_test",
  location: { directory },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 0, updated: 0 },
}

const profiles = [
  { id: "psiphon-http", url: "http://192.168.1.55:18080/" },
  { id: "psiphon-socks5", url: "socks5://192.168.1.55:10808" },
]

const homeFixture = () =>
  createAppFixture({
    width: 110,
    height: 34,
    args: {},
    fetch: async (url) => {
      if (url.pathname === "/api/experimental/proxy")
        return json({ location: { directory, project: { id: "proj_test", directory, canonical: directory } }, data: profiles })
      if (url.pathname === "/api/session") return json({ data: [], cursor: {} })
      return undefined
    },
  })

test("home lists the fork slash commands", async () => {
  await using setup = await homeFixture()
  await setup.waitForFrame((frame) => frame.includes("Ask anything"), { maxPasses: 100 })
  await setup.mockInput.typeText("/session")
  await setup.waitForFrame((frame) => frame.includes("/session-slug") && frame.includes("/session-stats"))
})

test("/proxy selects a profile from the dialog and preserves unrelated metadata", async () => {
  const metadata: NonNullable<SessionInfo["metadata"]> = { "fork.owner": "user" }
  let patch: Record<string, unknown> | undefined
  await using setup = await createAppFixture({
    width: 110,
    height: 34,
    args: { sessionID: session.id },
    fetch: async (url, request) => {
      if (url.pathname === "/api/session") return json({ data: [{ ...session, metadata }], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) {
        if (request.method === "PATCH") {
          patch = (await request.json()) as Record<string, unknown>
          return new Response(null, { status: 204 })
        }
        return json({ data: { ...session, metadata } })
      }
      if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: [], cursor: {} })
      if (url.pathname === "/api/experimental/proxy")
        return json({ location: { directory, project: { id: "proj_test", directory, canonical: directory } }, data: profiles })
      return undefined
    },
  })

  await setup.waitForFrame((frame) => frame.includes("Proxy select"))
  await setup.mockInput.typeText("/proxy")
  setup.mockInput.pressEscape()
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) =>
      frame.includes("Select proxy") &&
      frame.includes("Default") &&
      frame.includes("psiphon-http") &&
      frame.includes("socks5://192.168.1.55:10808"),
  )
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Proxy set to psiphon-http"))
  expect(patch).toEqual({
    metadata: { "fork.owner": "user", "opencode-fork.proxyProfile": "psiphon-http" },
  })
})

test("/proxy <profile> selects directly and /proxy default clears only the fork key", async () => {
  const metadata: NonNullable<SessionInfo["metadata"]> = {
    "fork.owner": "user",
    "opencode-fork.proxyProfile": "psiphon-socks5",
  }
  const patches: Array<Record<string, unknown>> = []
  await using setup = await createAppFixture({
    width: 110,
    height: 34,
    args: { sessionID: session.id },
    fetch: async (url, request) => {
      if (url.pathname === "/api/session") return json({ data: [{ ...session, metadata }], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) {
        if (request.method === "PATCH") {
          const body = (await request.json()) as Record<string, unknown>
          patches.push(body)
          Object.assign(metadata, (body.metadata as Record<string, unknown>) ?? {})
          return new Response(null, { status: 204 })
        }
        return json({ data: { ...session, metadata } })
      }
      if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: [], cursor: {} })
      if (url.pathname === "/api/experimental/proxy")
        return json({ location: { directory, project: { id: "proj_test", directory, canonical: directory } }, data: profiles })
      return undefined
    },
  })

  await setup.waitForFrame((frame) => frame.includes("Proxy select"))
  await setup.mockInput.typeText("/proxy psiphon-http")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Proxy set to psiphon-http"))
  await setup.mockInput.typeText("/proxy default")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Proxy disabled for the next model request"))
  expect(patches[0]).toEqual({ metadata: { "fork.owner": "user", "opencode-fork.proxyProfile": "psiphon-http" } })
  expect(patches[1]).toEqual({ metadata: { "fork.owner": "user" } })
})

test("/proxy rejects an unknown profile without updating metadata", async () => {
  const metadata: NonNullable<SessionInfo["metadata"]> = { "fork.owner": "user" }
  let patched = false
  await using setup = await createAppFixture({
    width: 110,
    height: 34,
    args: { sessionID: session.id },
    fetch: async (url, request) => {
      if (url.pathname === "/api/session") return json({ data: [{ ...session, metadata }], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) {
        if (request.method === "PATCH") {
          patched = true
          return new Response(null, { status: 204 })
        }
        return json({ data: { ...session, metadata } })
      }
      if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: [], cursor: {} })
      if (url.pathname === "/api/experimental/proxy")
        return json({ location: { directory, project: { id: "proj_test", directory, canonical: directory } }, data: profiles })
      return undefined
    },
  })

  await setup.waitForFrame((frame) => frame.includes("Proxy select"))
  await setup.mockInput.typeText("/proxy missing")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes('Proxy profile "missing" is not configured'))
  expect(patched).toBe(false)
})
