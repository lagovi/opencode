import { expect } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { SessionProxy } from "@opencode/core/session/proxy"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect, Layer } from "effect"
import { testEffect } from "./lib/effect"

const writeConfig = async (config: string) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-proxy-"))
  await fs.writeFile(path.join(directory, "opencode-fork.json"), config)
  return directory
}

const proxyLayer = (configDirectory: string) =>
  AppNodeBuilder.build(LayerNode.group([SessionProxy.node, FSUtil.node, Global.node]), [
    Global.node.replace(Global.layerWith({ config: configDirectory })),
  ])

const it = testEffect(Layer.empty)

it.effect("lists configured proxy profiles with credentials removed", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.promise(() =>
      writeConfig(
        JSON.stringify({
          proxies: {
            "psiphon-http": { url: "http://user:secret@192.168.1.55:18080" },
            "psiphon-socks5": { url: "socks5://192.168.1.55:10808" },
          },
        }),
      ),
    )
    const proxy = yield* SessionProxy.Service.pipe(Effect.provide(proxyLayer(directory)))
    const list = yield* proxy.list()
    expect(list).toEqual([
      { id: "psiphon-http", url: "http://192.168.1.55:18080/" },
      { id: "psiphon-socks5", url: "socks5://192.168.1.55:10808" },
    ])
    const resolved = yield* proxy.resolve("psiphon-http")
    expect(resolved.url).toContain("user:secret@")
    expect(resolved.display).not.toContain("secret")
  }),
)

it.effect("fails closed for an unknown profile, a missing config, and invalid entries", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "opencode-proxy-empty-")))
    const empty = yield* SessionProxy.Service.pipe(Effect.provide(proxyLayer(directory)))
    expect(yield* empty.list()).toEqual([])
    const missing = yield* empty.resolve("psiphon-http").pipe(Effect.exit)
    expect(missing._tag).toBe("Failure")

    const invalidDirectory = yield* Effect.promise(() =>
      writeConfig(JSON.stringify({ proxies: { broken: { url: "ftp://192.168.1.55:21" } } })),
    )
    const invalid = yield* SessionProxy.Service.pipe(Effect.provide(proxyLayer(invalidDirectory)))
    const listed = yield* invalid.list().pipe(Effect.exit)
    expect(listed._tag).toBe("Failure")
    const resolved = yield* invalid.resolve("broken").pipe(Effect.exit)
    expect(resolved._tag).toBe("Failure")
  }),
)

it.effect("rejects malformed JSON and reserved profile names without leaking values", () =>
  Effect.gen(function* () {
    const malformed = yield* Effect.promise(() => writeConfig("{not json"))
    const malformedProxy = yield* SessionProxy.Service.pipe(Effect.provide(proxyLayer(malformed)))
    const malformedResult = yield* malformedProxy.list().pipe(Effect.exit)
    expect(malformedResult._tag).toBe("Failure")

    const reserved = yield* Effect.promise(() =>
      writeConfig(JSON.stringify({ proxies: { Default: { url: "socks5://127.0.0.1:1080" } } })),
    )
    const reservedProxy = yield* SessionProxy.Service.pipe(Effect.provide(proxyLayer(reserved)))
    const reservedResult = yield* reservedProxy.list().pipe(Effect.exit)
    expect(reservedResult._tag).toBe("Failure")
  }),
)

it.effect("creates a cached proxy agent for http and socks5 profiles", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.promise(() =>
      writeConfig(
        JSON.stringify({
          proxies: {
            "http-proxy": { url: "http://127.0.0.1:18080" },
            "socks-proxy": { url: "socks5://127.0.0.1:10808" },
          },
        }),
      ),
    )
    const proxy = yield* SessionProxy.Service.pipe(Effect.provide(proxyLayer(directory)))
    const http = yield* proxy.resolve("http-proxy")
    const socks = yield* proxy.resolve("socks-proxy")
    const first = yield* proxy.agent(http)
    const again = yield* proxy.agent(http)
    const other = yield* proxy.agent(socks)
    expect(again).toBe(first)
    expect(other).not.toBe(first)
    expect(typeof first.fetch).toBe("function")
    yield* Effect.promise(() => Promise.all([first.close(), other.close()]))
  }),
)

it.live("probes the direct connection against a reachable endpoint", () =>
  Effect.gen(function* () {
    const server = Bun.serve({
      port: 0,
      fetch: () => Response.json({ data: [] }),
    })
    try {
      const directory = yield* Effect.promise(() => writeConfig(JSON.stringify({ proxies: {} })))
      const proxy = yield* SessionProxy.Service.pipe(Effect.provide(proxyLayer(directory)))
      const response = yield* proxy.test(undefined, `http://127.0.0.1:${server.port}/models`)
      expect(response).toMatchObject({ ok: true, verdict: "free", status: 200 })
      expect(response.latencyMs).toBeGreaterThanOrEqual(0)
      expect(response.timings?.totalMs).toBeGreaterThanOrEqual(0)
      expect(response.timings?.resolveMs).toBeGreaterThanOrEqual(0)
      expect(response.timings?.requestMs).toBeGreaterThanOrEqual(0)
    } finally {
      server.stop(true)
    }
  }),
)

it.live("reports an unreachable profile as a failed probe without throwing", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.promise(() =>
      writeConfig(JSON.stringify({ proxies: { "http-proxy": { url: "http://127.0.0.1:1" } } })),
    )
    const proxy = yield* SessionProxy.Service.pipe(Effect.provide(proxyLayer(directory)))
    const response = yield* proxy.test("http-proxy", "http://127.0.0.1:1/models")
    expect(response).toMatchObject({ profile: "http-proxy", ok: false, verdict: "error" })
    expect(response.error).toBeDefined()
    expect(response.timings).toBeDefined()
  }),
)

it.live("classifies a free-quota refusal as reachable and other statuses as errors", () =>
  Effect.gen(function* () {
    let status = 429
    let body = JSON.stringify({ error: { type: "FreeUsageLimitError", message: "Free usage limit reached" } })
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response(body, { status }),
    })
    try {
      const directory = yield* Effect.promise(() => writeConfig(JSON.stringify({ proxies: {} })))
      const proxy = yield* SessionProxy.Service.pipe(Effect.provide(proxyLayer(directory)))
      const url = `http://127.0.0.1:${server.port}/models`
      const quota = yield* proxy.test(undefined, url)
      expect(quota).toMatchObject({ ok: true, verdict: "quota", status: 429 })
      expect(quota.timings?.requestMs).toBeGreaterThanOrEqual(0)

      status = 429
      body = JSON.stringify({ error: { type: "OtherError" } })
      const otherQuota = yield* proxy.test(undefined, url)
      expect(otherQuota).toMatchObject({ ok: false, verdict: "error", status: 429, error: "HTTP 429" })

      status = 502
      body = "bad gateway"
      const failed = yield* proxy.test(undefined, url)
      expect(failed).toMatchObject({ ok: false, verdict: "error", status: 502, error: "HTTP 502" })
      expect(failed.timings).toBeDefined()
    } finally {
      server.stop(true)
    }
  }),
)
