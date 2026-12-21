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
        return json({
          location: { directory, project: { id: "proj_test", directory, canonical: directory } },
          data: profiles,
        })
      if (url.pathname === "/api/session") return json({ data: [], cursor: {} })
      return undefined
    },
  })

const proxyLocation = { directory, project: { id: "proj_test", directory, canonical: directory } }

/** Home fixture with a ready model so the first prompt creates a session. */
async function launchWithProxy() {
  const created: Array<Record<string, unknown>> = []
  const prompts: string[] = []
  const setup = await createAppFixture({
    width: 110,
    height: 34,
    args: {},
    config: { animations: false },
    fetch: async (url, request) => {
      if (url.pathname === "/api/agent")
        return json({
          location: proxyLocation,
          data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }],
        })
      if (url.pathname === "/api/provider")
        return json({ location: proxyLocation, data: [{ id: "demo", name: "Demo" }] })
      if (url.pathname === "/api/model")
        return json({
          location: proxyLocation,
          data: [{ id: "model", providerID: "demo", name: "Demo Model", variants: [] }],
        })
      if (url.pathname === "/api/experimental/proxy") return json({ location: proxyLocation, data: profiles })
      if (url.pathname === "/api/session" && request.method === "POST") {
        const record = (await request.json()) as Record<string, unknown>
        created.push(record)
        return json({
          data: {
            ...record,
            projectID: "proj_test",
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 0, updated: 0 },
          },
        })
      }
      if (/^\/api\/session\/[^/]+\/prompt$/.test(url.pathname)) {
        prompts.push(url.pathname.split("/")[3] ?? "")
        return json({ data: {} })
      }
      if (/^\/api\/session\/[^/]+\/(message|inbox|permission)$/.test(url.pathname))
        return json({ data: [], cursor: {} })
      if (/^\/api\/session\/[^/]+\/(agent|model)$/.test(url.pathname)) return new Response(null, { status: 204 })
      if (/^\/api\/session\/[^/]+$/.test(url.pathname)) {
        const record = created.find((item) => item.id === url.pathname.split("/")[3])
        if (!record) return json({ message: "not found" }, { status: 404 })
        return json({
          data: {
            ...record,
            projectID: "proj_test",
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 0, updated: 0 },
          },
        })
      }
      return undefined
    },
  })
  return { setup, created, prompts }
}

test("home lists the fork slash commands", async () => {
  await using setup = await homeFixture()
  await setup.waitForFrame((frame) => frame.includes("Ask anything"), { maxPasses: 100 })
  await setup.mockInput.typeText("/session")
  await setup.waitForFrame((frame) => frame.includes("/session-slug") && frame.includes("/session-stats"))
  // The prompt draft stash is module-global; clear the composer so later fixtures start empty.
  setup.mockInput.pressKey("c", { ctrl: true })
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
        return json({
          location: { directory, project: { id: "proj_test", directory, canonical: directory } },
          data: profiles,
        })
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
        return json({
          location: { directory, project: { id: "proj_test", directory, canonical: directory } },
          data: profiles,
        })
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

test("/proxy on home selects a proxy for the next session and clears after creation", async () => {
  const run = await launchWithProxy()
  await using setup = run.setup

  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("Demo Model"), { maxPasses: 200 })
  await setup.renderOnce()
  await setup.mockInput.typeText("/proxy")
  await setup.waitForFrame((frame) => frame.includes("Select proxy profile"), { maxPasses: 200 })
  setup.mockInput.pressEscape()
  await setup.renderOnce()
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) => frame.includes("Select proxy") && frame.includes("Default") && frame.includes("psiphon-http"),
    { maxPasses: 200 },
  )
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Proxy set to psiphon-http for the next session"))

  await setup.mockInput.typeText("hello")
  setup.mockInput.pressEnter()
  await setup.waitForFrame(() => run.created.length === 1)
  expect(run.created[0]).toMatchObject({ metadata: { "opencode-fork.proxyProfile": "psiphon-http" } })

  await setup.waitForFrame(() => run.prompts.length === 1)
  await setup.mockInput.typeText("/new")
  setup.mockInput.pressEnter()
  await Bun.sleep(100)
  await setup.renderOnce()
  await setup.mockInput.typeText("/proxy psiphon-socks5")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Proxy set to psiphon-socks5 for the next session"))
  await setup.mockInput.typeText("again")
  setup.mockInput.pressEnter()
  await setup.waitForFrame(() => run.created.length === 2)
  expect(run.created[1]).toMatchObject({ metadata: { "opencode-fork.proxyProfile": "psiphon-socks5" } })
})

test("/proxy <profile> and /proxy default on home set and clear the pending selection", async () => {
  const run = await launchWithProxy()
  await using setup = run.setup

  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("Demo Model"), { maxPasses: 200 })
  await setup.renderOnce()
  await setup.mockInput.typeText("/proxy psiphon-socks5")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Proxy set to psiphon-socks5 for the next session"))
  await setup.mockInput.typeText("/proxy default")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Proxy disabled for the next session"))
  await setup.mockInput.typeText("hello")
  setup.mockInput.pressEnter()
  await setup.waitForFrame(() => run.created.length === 1)
  expect(run.created[0]?.metadata).toBeUndefined()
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
        return json({
          location: { directory, project: { id: "proj_test", directory, canonical: directory } },
          data: profiles,
        })
      return undefined
    },
  })

  await setup.waitForFrame((frame) => frame.includes("Proxy select"))
  await setup.mockInput.typeText("/proxy missing")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes('Proxy profile "missing" is not configured'))
  expect(patched).toBe(false)
})

test("/proxy offers a new PXPool proxy that passes the OpenCode check and applies its profile", async () => {
  const metadata: NonNullable<SessionInfo["metadata"]> = { "fork.owner": "user" }
  const patches: Array<Record<string, unknown>> = []
  const enables: Array<Record<string, unknown>> = []
  const probes: Array<Record<string, unknown>> = []
  let leasePolls = 0
  const location = { directory, project: { id: "proj_test", directory, canonical: directory } }
  const lease = (status: "starting" | "active") => ({
    id: "pxl_test",
    profileId: "pxpool:psiphon:1.2.3.4",
    accessId: "psiphon:1.2.3.4",
    ...(status === "active" ? { instanceId: "s-pxpool-1" } : {}),
    owned: true,
    status,
    transport: "http",
    ...(status === "active"
      ? {
          httpUrl: "http://192.168.1.55:19100",
          socksUrl: "socks5://192.168.1.55:19101",
          httpPort: 19100,
          socksPort: 19101,
          exitIp: "5.6.7.8",
        }
      : {}),
    exitIps: status === "active" ? ["5.6.7.8"] : [],
    sessionIDs: [session.id],
    createdAt: 1,
    updatedAt: 1,
  })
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
      if (url.pathname === "/api/experimental/proxy") return json({ location, data: profiles })
      if (url.pathname === "/api/experimental/pxpool/leases" && request.method === "GET")
        return json({ location, data: [] })
      if (url.pathname === "/api/experimental/pxpool/leases" && request.method === "POST") {
        enables.push((await request.json()) as Record<string, unknown>)
        return json({ location, data: lease("starting") })
      }
      if (url.pathname === "/api/experimental/pxpool/leases/pxl_test") {
        leasePolls += 1
        return json({ location, data: lease(leasePolls > 1 ? "active" : "starting") })
      }
      if (url.pathname === "/api/experimental/pxpool/probes" && request.method === "POST") {
        probes.push((await request.json()) as Record<string, unknown>)
        return json({
          location,
          data: { profile: "pxpool:psiphon:1.2.3.4", ok: true, verdict: "free", status: 200, latencyMs: 42 },
        })
      }
      return undefined
    },
  })

  await setup.waitForFrame((frame) => frame.includes("Proxy select"))
  await setup.mockInput.typeText("/proxy")
  setup.mockInput.pressEscape()
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) => frame.includes("Select proxy") && frame.includes("Default") && frame.includes("psiphon-http"),
  )
  // Navigate to "New proxy (OpenCode check OK)" in the PXPool section and select it.
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Proxy set to pxpool:psiphon:1.2.3.4"), { maxPasses: 200 })
  expect(enables).toEqual([{ mode: "opencode", sessionID: session.id, transport: "http" }])
  expect(probes).toEqual([{ accessId: "psiphon:1.2.3.4", profile: "pxpool:psiphon:1.2.3.4" }])
  expect(patches).toEqual([
    { metadata: { "fork.owner": "user", "opencode-fork.proxyProfile": "pxpool:psiphon:1.2.3.4" } },
  ])
})

test("/proxy refuses a PXPool access whose OpenCode probe fails and releases its lease", async () => {
  const metadata: NonNullable<SessionInfo["metadata"]> = { "fork.owner": "user" }
  const patches: Array<Record<string, unknown>> = []
  const released: string[] = []
  let leasePolls = 0
  const location = { directory, project: { id: "proj_test", directory, canonical: directory } }
  const lease = (status: "starting" | "active") => ({
    id: "pxl_dead",
    profileId: "pxpool:psiphon:1.2.3.4",
    accessId: "psiphon:1.2.3.4",
    ...(status === "active" ? { instanceId: "s-pxpool-1" } : {}),
    owned: true,
    status,
    transport: "http",
    exitIps: [],
    sessionIDs: [session.id],
    createdAt: 1,
    updatedAt: 1,
  })
  await using setup = await createAppFixture({
    width: 110,
    height: 34,
    args: { sessionID: session.id },
    fetch: async (url, request) => {
      if (url.pathname === "/api/session") return json({ data: [{ ...session, metadata }], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) {
        if (request.method === "PATCH") {
          patches.push((await request.json()) as Record<string, unknown>)
          return new Response(null, { status: 204 })
        }
        return json({ data: { ...session, metadata } })
      }
      if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: [], cursor: {} })
      if (url.pathname === "/api/experimental/proxy") return json({ location, data: profiles })
      if (url.pathname === "/api/experimental/pxpool/leases" && request.method === "GET")
        return json({ location, data: [] })
      if (url.pathname === "/api/experimental/pxpool/leases" && request.method === "POST")
        return json({ location, data: lease("starting") })
      if (url.pathname === "/api/experimental/pxpool/leases/pxl_dead") {
        leasePolls += 1
        return json({ location, data: lease(leasePolls > 1 ? "active" : "starting") })
      }
      if (url.pathname === "/api/experimental/pxpool/leases/pxl_dead/release" && request.method === "POST") {
        released.push(url.pathname)
        return json({ location, data: { ...lease("active"), status: "released" } })
      }
      if (url.pathname === "/api/experimental/pxpool/probes" && request.method === "POST")
        return json({
          location,
          data: { profile: "pxpool:psiphon:1.2.3.4", ok: false, verdict: "error", latencyMs: 3000, error: "timeout" },
        })
      return undefined
    },
  })

  await setup.waitForFrame((frame) => frame.includes("Proxy select"))
  await setup.mockInput.typeText("/proxy")
  setup.mockInput.pressEscape()
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) => frame.includes("Select proxy") && frame.includes("Default") && frame.includes("psiphon-http"),
  )
  for (const _ of [1, 2, 3]) setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Failed to enable PXPool proxy"), { maxPasses: 200 })
  await setup.waitForFrame(() => released.length === 1, { maxPasses: 200 })
  expect(released).toEqual(["/api/experimental/pxpool/leases/pxl_dead/release"])
  expect(patches).toEqual([])
})

test("/proxy tests the highlighted profile with Shift+T without closing the dialog", async () => {
  const metadata: NonNullable<SessionInfo["metadata"]> = { "fork.owner": "user" }
  const tested: Array<Record<string, unknown>> = []
  let outcome: {
    ok: boolean
    verdict: "free" | "quota" | "error"
    status?: number
    latencyMs: number
    error?: string
  } = {
    ok: true,
    verdict: "free",
    status: 200,
    latencyMs: 120,
  }
  const location = { directory, project: { id: "proj_test", directory, canonical: directory } }
  await using setup = await createAppFixture({
    width: 110,
    height: 34,
    args: { sessionID: session.id },
    fetch: async (url, request) => {
      if (url.pathname === "/api/session") return json({ data: [{ ...session, metadata }], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: { ...session, metadata } })
      if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: [], cursor: {} })
      if (url.pathname === "/api/experimental/proxy") return json({ location, data: profiles })
      if (url.pathname === "/api/experimental/proxy/test" && request.method === "POST") {
        const body = (await request.json()) as Record<string, unknown>
        tested.push(body)
        return json({ location, data: { profile: body.profile, ...outcome } })
      }
      return undefined
    },
  })

  await setup.waitForFrame((frame) => frame.includes("Proxy select"))
  await setup.mockInput.typeText("/proxy")
  setup.mockInput.pressEscape()
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) => frame.includes("Select proxy") && frame.includes("Default") && frame.includes("psiphon-http"),
  )
  // Move to the first configured profile, then probe it with Shift+T.
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressKey("t", { shift: true })
  await setup.waitForFrame((frame) => frame.includes("Proxy test F (psiphon-http"), { maxPasses: 200 })
  expect(tested[0]).toEqual({ profile: "psiphon-http" })
  // The dialog stays open after the probe.
  expect(setup.captureCharFrame()).toContain("Select proxy")

  outcome = { ok: false, verdict: "error", latencyMs: 5, error: "HTTP 502" }
  setup.mockInput.pressKey("t", { shift: true })
  await setup.waitForFrame((frame) => frame.includes("Proxy test failed (psiphon-http): HTTP 502"), {
    maxPasses: 200,
  })
  expect(tested[1]).toEqual({ profile: "psiphon-http" })
  expect(setup.captureCharFrame()).toContain("Select proxy")

  outcome = { ok: true, verdict: "quota", status: 429, latencyMs: 80 }
  setup.mockInput.pressKey("t", { shift: true })
  await setup.waitForFrame(
    (frame) => frame.includes("Proxy test Q (psiphon-http, 80 ms)") && frame.includes("quota exhausted"),
    { maxPasses: 200 },
  )
  expect(tested[2]).toEqual({ profile: "psiphon-http" })
  expect(setup.captureCharFrame()).toContain("Select proxy")
})

test("PXPool catalog tests the highlighted access with Shift+T and releases a probe-only lease", async () => {
  const metadata: NonNullable<SessionInfo["metadata"]> = {}
  const tested: Array<Record<string, unknown>> = []
  const released: string[] = []
  const location = { directory, project: { id: "proj_test", directory, canonical: directory } }
  const lease = {
    id: "pxl_catalog",
    profileId: "pxpool:psiphon:5.6.7.8",
    accessId: "psiphon:5.6.7.8",
    owned: true,
    status: "active" as const,
    transport: "http" as const,
    httpUrl: "http://192.168.1.55:19100",
    socksUrl: "socks5://192.168.1.55:19101",
    httpPort: 19100,
    socksPort: 19101,
    exitIps: [],
    sessionIDs: [],
    createdAt: 1,
    updatedAt: 1,
  }
  await using setup = await createAppFixture({
    width: 110,
    height: 34,
    args: { sessionID: session.id },
    fetch: async (url, request) => {
      if (url.pathname === "/api/session") return json({ data: [{ ...session, metadata }], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: { ...session, metadata } })
      if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: [], cursor: {} })
      if (url.pathname === "/api/experimental/proxy") return json({ location, data: profiles })
      if (url.pathname === "/api/experimental/pxpool/leases" && request.method === "GET")
        return json({ location, data: [] })
      if (url.pathname === "/api/experimental/pxpool/catalog")
        return json({
          location,
          data: {
            generatedAt: "2026-12-20T00:00:00+00:00",
            warnings: {},
            stale: {},
            servers: [
              {
                id: "psiphon:5.6.7.8",
                family: "psiphon",
                channel: "WARP → Psiphon",
                countryCode: "DE",
                countryName: "Germany",
                exitIp: "5.6.7.8",
                exitIps: ["5.6.7.8"],
                summaryVerdict: "PASS",
                opencodeVerdict: "OK",
                canEnable: true,
                canCheck: true,
                verified: true,
                instances: [],
              },
            ],
          },
        })
      if (url.pathname === "/api/experimental/pxpool/leases" && request.method === "POST")
        return json({ location, data: lease })
      if (url.pathname === "/api/experimental/pxpool/leases/pxl_catalog") return json({ location, data: lease })
      if (url.pathname === "/api/experimental/pxpool/leases/pxl_catalog/release" && request.method === "POST") {
        released.push(url.pathname)
        return json({ location, data: { ...lease, status: "released" } })
      }
      if (url.pathname === "/api/experimental/pxpool/probes" && request.method === "POST") {
        const body = (await request.json()) as Record<string, unknown>
        tested.push(body)
        return json({
          location,
          data: { profile: body.profile, ok: true, verdict: "free", status: 200, latencyMs: 42 },
        })
      }
      return undefined
    },
  })

  await setup.waitForFrame((frame) => frame.includes("Proxy select"))
  await setup.mockInput.typeText("/proxy")
  setup.mockInput.pressEscape()
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) => frame.includes("Select proxy") && frame.includes("Default") && frame.includes("psiphon-http"),
  )
  // Move to "Browse PXPool catalog…" in the PXPool section and open it.
  for (const _ of [1, 2, 3, 4]) setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("PXPool catalog") && frame.includes("psiphon:5.6.7.8"))
  // Typing letters filters; Shift+T probes the highlighted access without closing the catalog.
  setup.mockInput.pressKey("t", { shift: true })
  await setup.waitForFrame((frame) => frame.includes("Proxy test F (psiphon:5.6.7.8, 42 ms)"), { maxPasses: 200 })
  expect(tested).toEqual([{ accessId: "psiphon:5.6.7.8", profile: "pxpool:psiphon:5.6.7.8" }])
  await setup.waitForFrame(() => released.length === 1, { maxPasses: 200 })
  expect(released).toEqual(["/api/experimental/pxpool/leases/pxl_catalog/release"])
  expect(setup.captureCharFrame()).toContain("PXPool catalog")
})

test("PXPool catalog hides dead accesses until the show-all toggle", async () => {
  const metadata: NonNullable<SessionInfo["metadata"]> = {}
  const location = { directory, project: { id: "proj_test", directory, canonical: directory } }
  const server = (id: string, extra: Record<string, unknown>) => ({
    id,
    family: "psiphon",
    channel: "WARP → Psiphon",
    countryName: "Germany",
    exitIps: [],
    canEnable: true,
    canCheck: true,
    instances: [],
    ...extra,
  })
  await using setup = await createAppFixture({
    width: 110,
    height: 34,
    args: { sessionID: session.id },
    fetch: async (url) => {
      if (url.pathname === "/api/session") return json({ data: [{ ...session, metadata }], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: { ...session, metadata } })
      if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: [], cursor: {} })
      if (url.pathname === "/api/experimental/proxy") return json({ location, data: profiles })
      if (url.pathname === "/api/experimental/pxpool/leases") return json({ location, data: [] })
      if (url.pathname === "/api/experimental/pxpool/catalog")
        return json({
          location,
          data: {
            generatedAt: "2026-12-20T00:00:00+00:00",
            warnings: {},
            stale: {},
            servers: [
              server("psiphon:1.1.1.1", { verified: true, opencodeVerdict: "OK" }),
              server("psiphon:2.2.2.2", { dead: true, opencodeVerdict: "OK" }),
              server("psiphon:3.3.3.3", { opencodeVerdict: "OK" }),
            ],
          },
        })
      return undefined
    },
  })

  await setup.waitForFrame((frame) => frame.includes("Proxy select"))
  await setup.mockInput.typeText("/proxy")
  setup.mockInput.pressEscape()
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) => frame.includes("Select proxy") && frame.includes("Default") && frame.includes("psiphon-http"),
  )
  for (const _ of [1, 2, 3, 4]) setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("PXPool catalog") && frame.includes("psiphon:1.1.1.1"))
  const verifiedFrame = setup.captureCharFrame()
  expect(verifiedFrame).not.toContain("psiphon:2.2.2.2")
  expect(verifiedFrame).not.toContain("psiphon:3.3.3.3")
  setup.mockInput.pressKey("o", { ctrl: true })
  await setup.waitForFrame((frame) => frame.includes("psiphon:2.2.2.2") && frame.includes("psiphon:3.3.3.3"))
})
