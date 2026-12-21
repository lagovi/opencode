import { expect } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Effect, Exit, Layer } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { SessionProxy } from "@opencode/core/session/proxy"
import { SessionPxpool } from "@opencode/core/session/pxpool"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { LayerNodePlatform } from "@opencode/util/effect/app-node-platform"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { tmpdirScoped } from "./fixture/tmpdir"
import { it } from "./lib/effect"

interface MockServer {
  catalog: unknown
  instances: unknown[]
  jobs: Record<string, unknown>
  requests: Array<{ method: string; path: string; body?: unknown; authorization?: string }>
  enableStatus?: number
  enableBody?: unknown
  failEnable?: string
  failAccesses?: string[]
  onEnable?: (body: unknown, path?: string) => void
  /** Keep the enable job running until this returns true; lets tests release a lease mid-enable. */
  holdEnable?: () => boolean
  /** Keep the disable job running until this returns true; lets tests observe a deferred release. */
  holdDisable?: () => boolean
  /** Keep the enable job running until this returns true; lets tests observe deferred cancellation. */
  onEnableRequest?: (body: unknown, path?: string) => void
  onDisableRequest?: (instanceId: string) => void
  disableRequests?: string[]
}

const defaultServer = (): MockServer => ({
  catalog: {
    api_version: 1,
    generated_at: "2026-12-20T00:00:00+00:00",
    warnings: {},
    stale: {},
    servers: [
      {
        id: "psiphon:1.2.3.4",
        family: "psiphon",
        channel: "WARP → Psiphon",
        server: "1.2.3.4",
        country_code: "DE",
        country_name: "Germany",
        exit: { ip: "5.6.7.8", ips: ["5.6.7.8"] },
        checks: {
          summary: { verdict: "PASS", ts: "2026-12-20T00:00:00+00:00" },
          opencode: { verdict: "OK", ts: "2026-12-20T00:00:00+00:00" },
          fraud_score: 10,
          latency_ms: 100,
        },
        status: { state: "unknown", instances: [], standard_access_id: null },
        capabilities: { can_enable: true, can_check: true, constraints: { mixed_port: false } },
      },
      {
        id: "psiphon:9.9.9.9",
        family: "psiphon",
        channel: "WARP → Psiphon",
        server: "9.9.9.9",
        exit: { ip: null, ips: [] },
        checks: { opencode: { verdict: "FAIL", ts: "2026-12-20T00:00:00+00:00" } },
        status: { state: "unknown", instances: [], standard_access_id: null },
        capabilities: { can_enable: true, can_check: true, constraints: {} },
      },
      {
        id: "lantern:auto",
        family: "lantern",
        channel: "DIRECT Lantern",
        server: "auto",
        exit: { ip: null, ips: [] },
        checks: { opencode: { verdict: "OK", ts: "2026-12-20T00:00:00+00:00" } },
        status: { state: "unknown", instances: [], standard_access_id: null },
        capabilities: { can_enable: true, can_check: true, constraints: { mixed_port: true } },
      },
      {
        id: "warp:direct",
        family: "warp",
        server: null,
        exit: { ip: "1.1.1.1", ips: ["1.1.1.1"] },
        checks: {},
        status: { state: "active", instances: [], standard_access_id: "warp:direct" },
        capabilities: { can_enable: false, can_check: false, constraints: { standard_access_only: true } },
      },
    ],
  },
  instances: [],
  jobs: {},
  requests: [],
})

const makeMockClient = (state: MockServer) =>
  HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url)
      const pathname = url.pathname
      const bodyText =
        request.body !== undefined && request.body._tag === "Uint8Array"
          ? new TextDecoder().decode(request.body.body)
          : undefined
      let body: unknown
      if (bodyText) {
        try {
          body = JSON.parse(bodyText)
        } catch {
          body = undefined
        }
      }
      state.requests.push({
        method: request.method,
        path: pathname,
        ...(body === undefined ? {} : { body }),
        authorization: request.headers["authorization"],
      })
      const json = (value: unknown, status = 200) =>
        HttpClientResponse.fromWeb(request, Response.json(value, { status }))
      if (pathname === "/api/v1/servers") return json(state.catalog)
      if (pathname === "/api/v1/instances") return json({ api_version: 1, instances: state.instances })
      if (pathname.endsWith("/enable") && request.method === "POST") {
        state.onEnableRequest?.(body, pathname)
        state.onEnable?.(body, pathname)
        if (state.enableStatus !== undefined) return json(state.enableBody ?? { error: "nope" }, state.enableStatus)
        const family = pathname.split("/")[4] ?? ""
        const selector = decodeURIComponent(pathname.split("/")[5] ?? "")
        const accessId = `${family}:${selector}`
        const failCode = state.failAccesses?.includes(accessId) ? "operation_failed" : state.failEnable
        const created = failCode
          ? undefined
          : {
              id: `s-test-${state.instances.length + 1}`,
              family: family || "psiphon",
              alive: true,
              status: "active",
              http_port: 19100,
              socks_port: 19101,
              exit_ip: "5.6.7.8",
              exit_ips: ["5.6.7.8"],
              ...(family === "proton" ? { config_id: selector } : { server: selector }),
              owner: "api",
            }
        if (created && !state.instances.some((item) => (item as { id?: string }).id === created.id))
          state.instances.push(created)
        state.jobs["job-enable"] = state.holdEnable?.()
          ? { status: "running" }
          : failCode
            ? {
                status: "failed",
                result: {
                  code: failCode,
                  guidance: "review current instances and close preserved non-active state before retry",
                },
              }
            : {
                status: "succeeded",
                result: {
                  instance: {
                    id: created?.id ?? "s-test-1",
                    http_port: 19100,
                    socks_port: 19101,
                    exit_ip: "5.6.7.8",
                    exit_ips: ["5.6.7.8"],
                  },
                },
              }
        return json({ job: { id: "job-enable", url: "/api/v1/jobs/job-enable" } }, 202)
      }
      if (pathname === "/api/v1/jobs/job-enable") {
        if (state.jobs["job-enable"] && (state.jobs["job-enable"] as { status?: string }).status === "running") {
          if (state.holdEnable?.()) return json({ job: { status: "running" } })
          state.jobs["job-enable"] = {
            status: "succeeded",
            result: {
              instance: {
                id: "s-test-1",
                http_port: 19100,
                socks_port: 19101,
                exit_ip: "5.6.7.8",
                exit_ips: ["5.6.7.8"],
              },
            },
          }
        }
        return json({ job: state.jobs["job-enable"] ?? { status: "running" } })
      }
      if (pathname.startsWith("/api/v1/instances/") && pathname.endsWith("/disable")) {
        const instanceId = decodeURIComponent(pathname.split("/")[4] ?? "")
        state.disableRequests?.push(instanceId)
        state.onDisableRequest?.(instanceId)
        state.jobs["job-disable"] = state.holdDisable?.() ? { status: "running" } : { status: "succeeded" }
        return json({ job: { id: "job-disable", url: "/api/v1/jobs/job-disable" } }, 202)
      }
      if (pathname === "/api/v1/jobs/job-disable") {
        if (state.jobs["job-disable"] && (state.jobs["job-disable"] as { status?: string }).status === "running") {
          if (state.holdDisable?.()) return json({ job: { status: "running" } })
          state.jobs["job-disable"] = { status: "succeeded" }
        }
        return json({ job: state.jobs["job-disable"] })
      }
      return json({ error: "not found" }, 404)
    }),
  )

const buildLayer = (state: MockServer, directory: string) =>
  Layer.fresh(
    AppNodeBuilder.build(LayerNode.group([SessionProxy.node, SessionPxpool.node, FSUtil.node, Global.node, Bus.node]), [
      Global.node.replace(
        Global.layerWith({
          home: path.join(directory, "home"),
          config: path.join(directory, "config"),
          state: path.join(directory, "state"),
          data: path.join(directory, "data"),
          cache: path.join(directory, "cache"),
          bin: path.join(directory, "bin"),
          log: path.join(directory, "log"),
          repos: path.join(directory, "repos"),
          tmp: path.join(directory, "tmp"),
        }),
      ),
      Database.node.replace(Database.configured({ path: ":memory:" })),
      LayerNodePlatform.httpClient.replace(Layer.succeed(HttpClient.HttpClient, makeMockClient(state))),
    ]),
  )

const prepare = (state: MockServer, directory: string) =>
  Effect.gen(function* () {
    yield* Effect.promise(async () => {
      await fs.mkdir(path.join(directory, "config"), { recursive: true })
      await fs.writeFile(
        path.join(directory, "config", "opencode-fork.json"),
        JSON.stringify({
          pxpool: {
            baseUrl: "http://pxpool.test",
            token: "test-token",
            portRange: [19100, 19199],
          },
        }),
      )
    })
    return buildLayer(state, directory)
  })

const waitActive = (pxpool: SessionPxpool.Interface, leaseID: string) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 50; attempt++) {
      const lease = yield* pxpool.lease(leaseID)
      if (lease.status === "active" || lease.status === "failed") return lease
      yield* Effect.sleep("10 millis")
    }
    return yield* pxpool.lease(leaseID)
  })

it.live("enables an access through a PXPool job, resolves the active lease, and releases owned instances", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-")).path
    const state = defaultServer()
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const proxy = yield* SessionProxy.Service.pipe(Effect.provide(context))
    const started = yield* pxpool.enable({ accessId: "psiphon:1.2.3.4", sessionID: "ses_a" })
    expect(started.status).toBe("starting")
    expect(started.profileId).toBe("pxpool:psiphon:1.2.3.4")
    const active = yield* waitActive(pxpool, started.id)
    expect(active).toMatchObject({
      status: "active",
      owned: true,
      instanceId: "s-test-1",
      httpPort: 19100,
      socksPort: 19101,
      exitIp: "5.6.7.8",
      httpUrl: "http://pxpool.test:19100",
      socksUrl: "socks5://pxpool.test:19101",
    })
    expect(state.requests[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/servers",
      authorization: "Bearer test-token",
    })
    const enableRequest = state.requests.find((request) => request.path.endsWith("/enable"))
    expect(enableRequest).toMatchObject({
      method: "POST",
      path: "/api/v1/servers/psiphon/1.2.3.4/enable",
      body: { port: 19100, socks_port: 19101 },
    })
    const resolved = yield* proxy.resolve("pxpool:psiphon:1.2.3.4")
    expect(resolved.url).toBe("http://pxpool.test:19100")
    const released = yield* pxpool.release({ leaseID: started.id })
    expect(released[0]?.status).toBe("released")
    expect(state.requests.some((request) => request.path === "/api/v1/instances/s-test-1/disable")).toBe(true)
    expect(yield* pxpool.leases()).toEqual([])
  }).pipe(Effect.scoped),
)

it.live("selects the best access whose OpenCode check passed and ignores non-enableable accesses", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-opencode-")).path
    const state = defaultServer()
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const lease = yield* pxpool.enable({ mode: "opencode" })
    expect(lease.accessId).toBe("psiphon:1.2.3.4")
    yield* waitActive(pxpool, lease.id)
  }).pipe(Effect.scoped),
)

it.live("reuses an existing alive instance without owning or disabling it", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-reuse-")).path
    const state = defaultServer()
    state.instances = [
      {
        id: "s-existing",
        family: "psiphon",
        alive: true,
        status: "active",
        http_port: 18090,
        socks_port: 18091,
        exit_ip: "8.8.8.8",
        exit_ips: ["8.8.8.8"],
        server: "1.2.3.4",
        owner: "manual",
      },
    ]
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const lease = yield* pxpool.enable({ accessId: "psiphon:1.2.3.4" })
    const active = yield* waitActive(pxpool, lease.id)
    expect(active).toMatchObject({
      status: "active",
      owned: false,
      instanceId: "s-existing",
      httpPort: 18090,
      socksPort: 18091,
      exitIp: "8.8.8.8",
    })
    expect(state.requests.some((request) => request.path.endsWith("/enable"))).toBe(false)
    yield* pxpool.release({ leaseID: lease.id })
    expect(state.requests.some((request) => request.path.endsWith("/disable"))).toBe(false)
  }).pipe(Effect.scoped),
)

it.live("marks a lease failed when the PXPool job fails and never exposes it through SessionProxy", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-fail-")).path
    const state = defaultServer()
    state.failEnable = "operation_failed"
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const proxy = yield* SessionProxy.Service.pipe(Effect.provide(context))
    const lease = yield* pxpool.enable({ accessId: "psiphon:1.2.3.4" })
    const failed = yield* waitActive(pxpool, lease.id)
    expect(failed.status).toBe("failed")
    expect(failed.error).toContain("operation_failed")
    const resolved = yield* proxy.resolve("pxpool:psiphon:1.2.3.4").pipe(Effect.exit)
    expect(Exit.isFailure(resolved)).toBe(true)
  }).pipe(Effect.scoped),
)

it.live("uses one mixed port for Lantern accesses", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-lantern-")).path
    const state = defaultServer()
    state.onEnable = (body) => {
      state.jobs["job-enable"] = {
        status: "succeeded",
        result: {
          instance: { id: "s-lantern", http_port: 19100, socks_port: 19100, exit_ip: "9.9.9.9", exit_ips: [] },
        },
      }
    }
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const lease = yield* pxpool.enable({ accessId: "lantern:auto" })
    yield* waitActive(pxpool, lease.id)
    const enableRequest = state.requests.find((request) => request.path.endsWith("/enable"))
    expect(enableRequest?.body).toEqual({ port: 19100 })
  }).pipe(Effect.scoped),
)

it.live("maps PXPool HTTP errors to typed failures without leaking the token", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-errors-")).path
    const state = defaultServer()
    state.enableStatus = 429
    state.enableBody = { error: "queue is full" }
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const lease = yield* pxpool.enable({ accessId: "psiphon:1.2.3.4" })
    const failed = yield* waitActive(pxpool, lease.id)
    expect(failed.status).toBe("failed")
    expect(failed.error).toContain("queue is full")
    expect(failed.error).not.toContain("test-token")
  }).pipe(Effect.scoped),
)

it.live("treats a quota verdict as available again after its local 03:00 reset", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-quota-reset-")).path
    const state = defaultServer()
    const layer = yield* prepare(state, directory)
    const now = Date.now()
    yield* Effect.promise(async () => {
      await fs.mkdir(path.join(directory, "state"), { recursive: true })
      await fs.writeFile(
        path.join(directory, "state", SessionPxpool.HEALTH_FILE),
        JSON.stringify({
          "psiphon:1.2.3.4": { verdict: "quota", at: now - 3_600_000, quotaResetAt: now - 1_000 },
          "lantern:auto": { verdict: "quota", at: now - 3_600_000, quotaResetAt: now + 3_600_000 },
        }),
      )
    })
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const catalog = yield* pxpool.catalog()
    const expired = catalog.servers.find((server) => server.id === "psiphon:1.2.3.4")
    const active = catalog.servers.find((server) => server.id === "lantern:auto")
    expect(expired?.probeVerdict).toBe("free")
    expect(expired?.verified).toBe(true)
    expect(active?.probeVerdict).toBe("quota")
    expect(active?.verified).toBe(true)
  }).pipe(Effect.scoped),
)

it.live("hides an access after a failed probe and prefers one whose local probe succeeded", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-probe-health-")).path
    const state = defaultServer()
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    yield* pxpool.recordProbe("psiphon:1.2.3.4", { verdict: "error", error: "tunnel down" })
    const afterFailure = yield* pxpool.catalog()
    const failedEntry = afterFailure.servers.find((server) => server.id === "psiphon:1.2.3.4")
    expect(failedEntry?.dead).toBe(true)
    expect(failedEntry?.probeVerdict).toBe("error")
    expect(failedEntry?.probeError).toBe("tunnel down")
    expect(failedEntry?.verified).toBe(false)
    yield* pxpool.recordProbe("lantern:auto", { verdict: "quota" })
    const afterSuccess = yield* pxpool.catalog()
    const lantern = afterSuccess.servers.find((server) => server.id === "lantern:auto")
    expect(lantern?.verified).toBe(true)
    expect(lantern?.dead).toBe(false)
    expect(lantern?.probeVerdict).toBe("quota")
  }).pipe(Effect.scoped),
)

it.live("excludes dead accesses from OpenCode-checked selection", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-probe-select-")).path
    const state = defaultServer()
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    yield* pxpool.recordProbe("psiphon:1.2.3.4", { verdict: "error", error: "dead" })
    const lease = yield* pxpool.enable({ mode: "opencode" })
    expect(lease.accessId).toBe("lantern:auto")
    yield* waitActive(pxpool, lease.id)
  }).pipe(Effect.scoped),
)

it.live("selects a reusable live access whose OpenCode check passed instead of starting a tunnel", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-reuse-select-")).path
    const state = defaultServer()
    const catalog = state.catalog as { servers: Array<Record<string, unknown>> }
    catalog.servers.push({
      id: "cloudflare:auto",
      family: "cloudflare",
      channel: "Psiphon → Cloudflare WARP",
      exit: { ip: "104.28.194.176", ips: ["104.28.194.176"] },
      checks: { opencode: { verdict: "OK", ts: "2026-12-20T00:00:00+00:00" }, summary: { verdict: "FAIL" } },
      status: { state: "active", instances: [], standard_access_id: null },
      capabilities: { can_enable: true, can_check: true, constraints: { automatic_selection: true } },
    })
    state.instances = [
      {
        id: "s-cf",
        family: "cloudflare",
        alive: true,
        status: "active",
        http_port: 19012,
        socks_port: 19013,
        exit_ip: "104.28.194.176",
        exit_ips: ["104.28.194.176"],
        owner: "api",
      },
    ]
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const lease = yield* pxpool.enable({ mode: "opencode" })
    const active = yield* waitActive(pxpool, lease.id)
    expect(active).toMatchObject({ accessId: "cloudflare:auto", status: "active", owned: false, httpPort: 19012 })
    expect(state.requests.some((request) => request.path.endsWith("/enable"))).toBe(false)
  }).pipe(Effect.scoped),
)

it.live("reuses an active lease instead of starting another access", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-reuse-lease-")).path
    const state = defaultServer()
    state.instances = [
      {
        id: "s-existing",
        family: "psiphon",
        alive: true,
        status: "active",
        http_port: 18202,
        socks_port: 18203,
        exit_ip: "8.8.8.8",
        exit_ips: ["8.8.8.8"],
        server: "1.2.3.4",
        owner: "manual",
      },
    ]
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const first = yield* pxpool.enable({ mode: "opencode" })
    const active = yield* waitActive(pxpool, first.id)
    expect(active.accessId).toBe("psiphon:1.2.3.4")
    const second = yield* pxpool.enable({ mode: "opencode" })
    expect(second.id).toBe(first.id)
    expect(state.requests.filter((request) => request.path.endsWith("/enable"))).toHaveLength(0)
  }).pipe(Effect.scoped),
)

it.live("keeps a probe-only ephemeral lease separate from session leases", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-ephemeral-")).path
    const state = defaultServer()
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const probe = yield* pxpool.enable({ accessId: "psiphon:1.2.3.4", ephemeral: true })
    expect(probe.ephemeral).toBe(true)
    const probeActive = yield* waitActive(pxpool, probe.id)
    expect(probeActive).toMatchObject({ status: "active", ephemeral: true, owned: true })

    const session = yield* pxpool.enable({ accessId: "psiphon:1.2.3.4", sessionID: "ses_a" })
    expect(session.id).not.toBe(probe.id)
    expect(session.ephemeral).toBeUndefined()
    const sessionActive = yield* waitActive(pxpool, session.id)
    expect(sessionActive).toMatchObject({ status: "active", owned: false, instanceId: "s-test-1" })

    // A probe may reuse a session lease instead of creating another one.
    const reused = yield* pxpool.enable({ accessId: "psiphon:1.2.3.4", ephemeral: true })
    expect(reused.id).toBe(session.id)
  }).pipe(Effect.scoped),
)

it.live("defers releasing a starting lease until the enable job finishes", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-cancel-")).path
    const state = defaultServer()
    state.disableRequests = []
    let hold = true
    state.holdEnable = () => hold
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const lease = yield* pxpool.enable({ accessId: "psiphon:1.2.3.4", ephemeral: true })
    expect(lease.status).toBe("starting")
    // Release while the enable job is still running: the lease is flagged, not disabled yet.
    const released = yield* pxpool.release({ leaseID: lease.id })
    expect(released[0]?.status).toBe("released")
    expect(yield* pxpool.leases()).toEqual([])
    expect(state.disableRequests).toEqual([])
    hold = false
    for (let attempt = 0; attempt < 100; attempt++) {
      if (state.disableRequests?.length === 1) break
      yield* Effect.sleep("50 millis")
    }
    expect(state.disableRequests).toEqual(["s-test-1"])
    expect(yield* pxpool.leases()).toEqual([])
  }).pipe(Effect.scoped),
)

it.live("keeps the ports of a releasing lease reserved for the next enable", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-ports-")).path
    const state = defaultServer()
    let hold = true
    state.holdEnable = () => hold
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const first = yield* pxpool.enable({ accessId: "psiphon:1.2.3.4", ephemeral: true })
    for (let attempt = 0; attempt < 50; attempt++) {
      if (state.requests.some((request) => request.path.endsWith("/enable"))) break
      yield* Effect.sleep("10 millis")
    }
    // The probe lease is released while its enable job is still running and its ports are still taken.
    yield* pxpool.release({ leaseID: first.id })
    yield* pxpool.enable({ accessId: "lantern:auto", ephemeral: true })
    for (let attempt = 0; attempt < 50; attempt++) {
      if (state.requests.filter((request) => request.path.endsWith("/enable")).length >= 2) break
      yield* Effect.sleep("10 millis")
    }
    const enables = state.requests.filter((request) => request.path.endsWith("/enable"))
    expect(enables.map((request) => request.body)).toEqual([{ port: 19100, socks_port: 19101 }, { port: 19102 }])
    hold = false
  }).pipe(Effect.scoped),
)

it.live("falls back to the next OpenCode-checked access when the first enable fails", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-pxpool-fallback-")).path
    const state = defaultServer()
    state.failAccesses = ["psiphon:1.2.3.4"]
    const layer = yield* prepare(state, directory)
    const context = yield* Layer.build(layer)
    const pxpool = yield* SessionPxpool.Service.pipe(Effect.provide(context))
    const lease = yield* pxpool.enable({ mode: "opencode" })
    const active = yield* waitActive(pxpool, lease.id)
    expect(active.accessId).toBe("lantern:auto")
    expect(active.status).toBe("active")
    const enables = state.requests.filter((request) => request.path.endsWith("/enable"))
    expect(enables.map((request) => request.path)).toEqual([
      "/api/v1/servers/psiphon/1.2.3.4/enable",
      "/api/v1/servers/lantern/auto/enable",
    ])
  }).pipe(Effect.scoped),
)
