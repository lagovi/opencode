import { expect } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Proxy } from "@opencode/schema/proxy"
import { Effect, Schema } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const ProxyListResponse = Schema.Struct({
  location: Schema.Unknown,
  data: Schema.Array(Proxy.Profile),
})

it.live("lists proxy profiles through the experimental API with credentials removed", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-proxy-api-")))
    const config = path.join(root.path, "config")
    yield* Effect.promise(async () => {
      await fs.mkdir(config, { recursive: true })
      await fs.writeFile(
        path.join(config, "opencode-fork.json"),
        JSON.stringify({
          proxies: {
            "psiphon-socks5": { url: "socks5://192.168.1.55:10808" },
            "psiphon-http": { url: "http://user:secret@192.168.1.55:18080" },
          },
        }),
      )
    })
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      config: { project: false, directory: config },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const response = yield* Effect.promise(() => handler(new Request("http://opencode.local/api/experimental/proxy")))
    expect(response.status).toBe(200)
    const body = Schema.decodeUnknownSync(ProxyListResponse)(yield* Effect.promise(() => response.json()))
    expect(body.data).toEqual([
      { id: "psiphon-http", url: "http://192.168.1.55:18080/" },
      { id: "psiphon-socks5", url: "socks5://192.168.1.55:10808" },
    ])
    expect(JSON.stringify(body)).not.toContain("secret")
  }).pipe(Effect.scoped),
)

it.live("reports invalid proxy configuration as a service error", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-proxy-api-bad-")))
    const config = path.join(root.path, "config")
    yield* Effect.promise(async () => {
      await fs.mkdir(config, { recursive: true })
      await fs.writeFile(path.join(config, "opencode-fork.json"), JSON.stringify({ proxies: { bad: { url: "nope" } } }))
    })
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      config: { project: false, directory: config },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const response = yield* Effect.promise(() => handler(new Request("http://opencode.local/api/experimental/proxy")))
    expect(response.status).toBe(503)
    expect(yield* Effect.promise(() => response.json())).toMatchObject({ _tag: "ServiceUnavailableError" })
  }).pipe(Effect.scoped),
)

it.live("probes a configured profile through the experimental API", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-proxy-test-api-")))
    const config = path.join(root.path, "config")
    yield* Effect.promise(async () => {
      await fs.mkdir(config, { recursive: true })
      await fs.writeFile(
        path.join(config, "opencode-fork.json"),
        JSON.stringify({ proxies: { "http-proxy": { url: "http://127.0.0.1:1" } } }),
      )
    })
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      config: { project: false, directory: config },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const response = yield* Effect.promise(() =>
      handler(
        new Request("http://opencode.local/api/experimental/proxy/test", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ profile: "http-proxy" }),
        }),
      ),
    )
    expect(response.status).toBe(200)
    const body = yield* Effect.promise(() => response.json())
    expect(body).toMatchObject({ data: { profile: "http-proxy", ok: false } })
    expect(body.data.error).toBeDefined()
  }).pipe(Effect.scoped),
)

it.live("rejects an unknown proxy profile on the test endpoint", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-proxy-test-missing-")))
    const config = path.join(root.path, "config")
    yield* Effect.promise(async () => {
      await fs.mkdir(config, { recursive: true })
      await fs.writeFile(path.join(config, "opencode-fork.json"), JSON.stringify({ proxies: {} }))
    })
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      config: { project: false, directory: config },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const response = yield* Effect.promise(() =>
      handler(
        new Request("http://opencode.local/api/experimental/proxy/test", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ profile: "missing" }),
        }),
      ),
    )
    expect(response.status).toBe(400)
    expect(yield* Effect.promise(() => response.json())).toMatchObject({ _tag: "InvalidRequestError" })
  }).pipe(Effect.scoped),
)
