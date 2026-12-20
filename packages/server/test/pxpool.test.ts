import { expect } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { Global } from "@opencode/util/global"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const writeConfig = async (directory: string, body: unknown) => {
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(path.join(directory, "opencode-fork.json"), JSON.stringify(body))
}

it.live("exposes PXPool catalog and leases through the experimental API and never returns the token", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-pxpool-api-")
    const config = path.join(tmp.path, "config")
    yield* Effect.promise(() =>
      writeConfig(config, {
        pxpool: { baseUrl: "http://pxpool.invalid", token: "secret-token", portRange: [19100, 19199] },
      }),
    )
    const requests: string[] = []
    const handler = yield* ServerFetch.make(
      {
        app: { version: "test" },
        database: { path: ":memory:" },
        config: { project: false, directory: config },
        fs: { filewatcher: false },
        models: { fetch: false },
        fetch: async (input) => {
          const url = new URL(input instanceof Request ? input.url : input.toString())
          requests.push(`${url.pathname}${url.search}`)
          if (url.pathname === "/api/v1/servers")
            return Response.json({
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
                  capabilities: { can_enable: true, can_check: true, constraints: {} },
                },
              ],
            })
          if (url.pathname === "/api/v1/instances") return Response.json({ api_version: 1, instances: [] })
          return Response.json({ error: "not found" }, { status: 404 })
        },
      },
      { overrides: [Global.node.replace(Global.layerWith({ config, state: path.join(tmp.path, "state") }))] },
    )
    const response = yield* Effect.promise(() =>
      handler(new Request("http://opencode.local/api/experimental/pxpool/catalog")),
    )
    expect(response.status).toBe(200)
    const body = yield* Effect.promise(() => response.json())
    expect(body).toMatchObject({
      data: {
        servers: [
          {
            id: "psiphon:1.2.3.4",
            family: "psiphon",
            countryName: "Germany",
            exitIp: "5.6.7.8",
            summaryVerdict: "PASS",
            opencodeVerdict: "OK",
            canEnable: true,
            canCheck: true,
          },
        ],
      },
    })
    expect(JSON.stringify(body)).not.toContain("secret-token")
    expect(requests).toContain("/api/v1/servers")

    const leases = yield* Effect.promise(() =>
      handler(new Request("http://opencode.local/api/experimental/pxpool/leases")),
    )
    expect(leases.status).toBe(200)
    expect(yield* Effect.promise(() => leases.json())).toMatchObject({ data: [] })
  }).pipe(Effect.scoped),
)

it.live("reports missing PXPool configuration as an invalid request", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-pxpool-api-missing-")
    const config = path.join(tmp.path, "config")
    yield* Effect.promise(() =>
      writeConfig(config, {
        pxpool: { baseUrl: "http://pxpool.invalid", tokenFile: path.join(tmp.path, "missing-token") },
      }),
    )
    const handler = yield* ServerFetch.make(
      {
        app: { version: "test" },
        database: { path: ":memory:" },
        config: { project: false, directory: config },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      { overrides: [Global.node.replace(Global.layerWith({ config, state: path.join(tmp.path, "state") }))] },
    )
    const response = yield* Effect.promise(() =>
      handler(new Request("http://opencode.local/api/experimental/pxpool/catalog")),
    )
    expect(response.status).toBe(400)
    expect(yield* Effect.promise(() => response.json())).toMatchObject({ _tag: "InvalidRequestError" })
  }).pipe(Effect.scoped),
)
