export * as SessionPxpool from "./pxpool.js"

import path from "path"
import { Context, Effect, Layer, Option, Schema, Stream } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { httpClient } from "@opencode/util/effect/app-node-platform"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Pxpool } from "@opencode/schema/pxpool"
import { Bus } from "../bus.js"
import { SessionEvent } from "./event.js"
import { ProxyQuota } from "./proxy-quota.js"

/** Fork-owned configuration file shared with static proxy profiles. */
export const CONFIG_FILE = "opencode-fork.json"
/** Lease registry persisted in the global state directory. */
export const STATE_FILE = "opencode-fork-pxpool.json"
export const DEFAULT_BASE_URL = "http://192.168.1.55:8765"
export const DEFAULT_TOKEN_FILE = "~/.config/pxpool/web-token"

const DEFAULT_PORT_RANGE: readonly [number, number] = [19100, 19199]
const STANDARD_PORTS = new Set([10808, 10809, 10812, 18080, 18081, 18092])
const CATALOG_TTL_MS = 60_000
const JOB_POLL_MS = 1_500
const JOB_TIMEOUT_MS = 900_000
const RELEASE_TIMEOUT_MS = 60_000
const MAX_PORT_ATTEMPTS = 4
const MAX_ACCESS_ATTEMPTS = 3
/** PXPool's own OpenCode check is trusted as a hint only while it is fresh. */
const CHECK_FRESH_MS = 14 * 86_400_000
/** A successful local probe (OpenCode answered through the access) is trusted for this long. */
const PROBE_TRUST_MS = 24 * 3_600_000
/** A failed local probe or failed tunnel start hides the access for this long. */
const DEAD_TTL_MS = 6 * 3_600_000

export const HEALTH_FILE = "opencode-fork-pxpool-health.json"

const HealthRecord = Schema.Struct({
  verdict: Schema.Literals(["free", "quota", "error"]),
  at: Schema.Finite,
  /** Local time at which a `quota` verdict stops applying; derived from `at` when absent. */
  quotaResetAt: Schema.optional(Schema.Finite),
  error: Schema.optional(Schema.String),
})
type HealthRecord = typeof HealthRecord.Type
const decodeHealth = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Record(Schema.String, HealthRecord)))

/** Applies the local 03:00 quota reset to a stored probe record. */
const effectiveProbe = (probe: HealthRecord, now: number): HealthRecord => {
  if (probe.verdict !== "quota") return probe
  const quotaResetAt = probe.quotaResetAt ?? ProxyQuota.nextResetAt(probe.at)
  return {
    ...probe,
    quotaResetAt,
    verdict: ProxyQuota.effectiveVerdict(probe.verdict, { at: probe.at, quotaResetAt }, now),
  }
}

export type ErrorCode = "invalid" | "conflict" | "unavailable" | "not_found"

export class PxpoolError extends Schema.TaggedError<PxpoolError>()("SessionPxpool.PxpoolError", {
  message: Schema.String,
  code: Schema.Literals(["invalid", "conflict", "unavailable", "not_found"]),
}) {}

const fail = (message: string, code: ErrorCode = "unavailable") => new PxpoolError({ message, code })

const PxpoolConfig = Schema.Struct({
  baseUrl: Schema.optional(Schema.String),
  token: Schema.optional(Schema.String),
  tokenFile: Schema.optional(Schema.String),
  portRange: Schema.optional(Schema.Tuple([Schema.Finite, Schema.Finite])),
  transport: Schema.optional(Pxpool.Transport),
  releaseOnExit: Schema.optional(Schema.Boolean),
})
type PxpoolConfig = typeof PxpoolConfig.Type

const ConfigFile = Schema.Struct({
  pxpool: Schema.optional(PxpoolConfig),
})

const decodeConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(ConfigFile), { onExcessProperty: "ignore" })
const decodeLeases = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Pxpool.Lease)))

interface Settings {
  readonly baseUrl: string
  readonly host: string
  readonly token: string
  readonly portRange: readonly [number, number]
  readonly transport: Pxpool.Transport
  readonly releaseOnExit: boolean
}

export interface Interface {
  /** Compact PXPool catalog for UI selection. */
  readonly catalog: (refresh?: boolean) => Effect.Effect<Pxpool.Catalog, PxpoolError>
  /** Current leases, oldest first. */
  readonly leases: () => Effect.Effect<ReadonlyArray<Pxpool.Lease>, PxpoolError>
  readonly lease: (leaseID: string) => Effect.Effect<Pxpool.Lease, PxpoolError>
  /**
   * Start (or reuse) a lease for an access. With `mode: "opencode"` selects the best catalog access
   * whose OpenCode check passed. Returns immediately with a starting lease; poll `lease` for progress.
   */
  readonly enable: (input: Pxpool.EnableInput) => Effect.Effect<Pxpool.Lease, PxpoolError>
  /** Release leases by id, profile, or session binding. Owned instances are disabled on PXPool. */
  readonly release: (input: Pxpool.ReleaseInput) => Effect.Effect<ReadonlyArray<Pxpool.Lease>, PxpoolError>
  /** Resolve an active `pxpool:<access>` profile to its local proxy URL. Fails closed otherwise. */
  readonly resolve: (
    profileId: string,
  ) => Effect.Effect<{ id: string; url: string; display: string; canonical: string }, PxpoolError>
  /** Remember the last local probe result for an access so the catalog can hide dead ones. */
  readonly recordProbe: (
    accessId: string,
    result: { readonly verdict: "free" | "quota" | "error"; readonly error?: string },
  ) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionPxpool") {}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
const text = (value: unknown): string | undefined => (typeof value === "string" && value.length > 0 ? value : undefined)
const number = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined
const bool = (value: unknown): boolean => value === true
const stringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : []

function parseServer(raw: unknown): Pxpool.Server | undefined {
  const item = record(raw)
  if (!item) return undefined
  const id = text(item.id)
  const family = text(item.family)
  if (!id || !family) return undefined
  const exit = record(item.exit)
  const checks = record(item.checks)
  const summary = record(checks?.summary)
  const opencode = record(checks?.opencode)
  const status = record(item.status)
  const capabilities = record(item.capabilities)
  const constraints = record(capabilities?.constraints)
  const instances = Array.isArray(status?.instances) ? status.instances : []
  const channel = text(item.channel)
  const server = text(item.server)
  const countryCode = text(item.country_code)
  const countryName = text(item.country_name)
  const exitIp = text(exit?.ip)
  const summaryVerdict = text(summary?.verdict)
  const summaryCheckedAt = text(summary?.ts)
  const opencodeVerdict = text(opencode?.verdict)
  const opencodeCheckedAt = text(opencode?.ts)
  const fraudScore = number(checks?.fraud_score)
  const latencyMs = number(checks?.latency_ms)
  const state = text(status?.state)
  return {
    id,
    family,
    ...(channel === undefined ? {} : { channel }),
    ...(server === undefined ? {} : { server }),
    ...(countryCode === undefined ? {} : { countryCode }),
    ...(countryName === undefined ? {} : { countryName }),
    ...(exitIp === undefined ? {} : { exitIp }),
    exitIps: stringArray(exit?.ips),
    ...(summaryVerdict === undefined ? {} : { summaryVerdict }),
    ...(summaryCheckedAt === undefined ? {} : { summaryCheckedAt }),
    ...(opencodeVerdict === undefined ? {} : { opencodeVerdict }),
    ...(opencodeCheckedAt === undefined ? {} : { opencodeCheckedAt }),
    ...(fraudScore === undefined ? {} : { fraudScore }),
    ...(latencyMs === undefined ? {} : { latencyMs }),
    ...(state === undefined ? {} : { state }),
    canEnable: bool(capabilities?.can_enable),
    canCheck: bool(capabilities?.can_check),
    ...(constraints === undefined
      ? {}
      : {
          constraints: {
            mixedPort: bool(constraints.mixed_port),
            sharedTunnel: bool(constraints.shared_tunnel),
            standardAccessOnly: bool(constraints.standard_access_only),
            automaticSelection: bool(constraints.automatic_selection),
          },
        }),
    instances: instances.flatMap((entry): Pxpool.Instance[] => {
      const value = record(entry)
      const instanceID = text(value?.id)
      if (!value || !instanceID) return []
      const httpPort = number(value.http_port)
      const socksPort = number(value.socks_port)
      const owner = text(value.owner)
      return [
        {
          id: instanceID,
          alive: bool(value.alive),
          ...(httpPort === undefined ? {} : { httpPort }),
          ...(socksPort === undefined ? {} : { socksPort }),
          ...(owner === undefined ? {} : { owner }),
        },
      ]
    }),
  }
}

function parseCatalog(raw: unknown): Pxpool.Catalog {
  const body = record(raw) ?? {}
  const warnings = record(body.warnings) ?? {}
  const stale = record(body.stale) ?? {}
  const servers = Array.isArray(body.servers) ? body.servers : []
  return {
    generatedAt: text(body.generated_at) ?? new Date().toISOString(),
    warnings: Object.fromEntries(
      Object.entries(warnings).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    ),
    stale: Object.fromEntries(
      Object.entries(stale).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"),
    ),
    servers: servers.flatMap((entry) => {
      const parsed = parseServer(entry)
      return parsed ? [parsed] : []
    }),
  }
}

interface RawInstance {
  readonly id: string
  readonly family: string
  readonly alive: boolean
  readonly status: string
  readonly httpPort?: number
  readonly socksPort?: number
  readonly exitIp?: string
  readonly exitIps: string[]
  readonly server?: string
  readonly selectedServer?: string
  readonly configId?: string
  readonly owner?: string
}

function parseInstance(raw: unknown): RawInstance | undefined {
  const item = record(raw)
  const id = text(item?.id)
  const family = text(item?.family)
  if (!item || !id || !family) return undefined
  const httpPort = number(item.http_port)
  const socksPort = number(item.socks_port)
  const exitIp = text(item.exit_ip)
  const server = text(item.server)
  const selectedServer = text(item.selected_server)
  const configId = text(item.config_id)
  const owner = text(item.owner)
  return {
    id,
    family,
    alive: bool(item.alive),
    status: text(item.status) ?? "unknown",
    ...(httpPort === undefined ? {} : { httpPort }),
    ...(socksPort === undefined ? {} : { socksPort }),
    ...(exitIp === undefined ? {} : { exitIp }),
    exitIps: stringArray(item.exit_ips),
    ...(server === undefined ? {} : { server }),
    ...(selectedServer === undefined ? {} : { selectedServer }),
    ...(configId === undefined ? {} : { configId }),
    ...(owner === undefined ? {} : { owner }),
  }
}

function matchesAccess(accessId: string, instance: RawInstance) {
  const separator = accessId.indexOf(":")
  if (separator <= 0) return false
  const family = accessId.slice(0, separator)
  const selector = accessId.slice(separator + 1)
  if (family === "warp") return false
  if (family === "proton") return instance.family === "proton" && instance.configId === selector
  if (family === "lantern")
    return instance.family === "lantern" && (instance.server === selector || instance.selectedServer === selector)
  // Cloudflare and WARP-like automatic accesses have no selector field; any alive instance of that family serves them.
  if (family === "cloudflare") return instance.family === "cloudflare"
  return instance.family === family && instance.server === selector
}

const expandHome = (home: string, file: string) =>
  file === "~" ? home : file.startsWith("~/") ? path.join(home, file.slice(2)) : file

const loadSettings = Effect.fnUntraced(function* (fs: FSUtil.Interface, global: Global.Interface) {
  const content = yield* fs
    .readFileStringSafe(path.join(global.config, CONFIG_FILE))
    .pipe(Effect.mapError(() => fail("PXPool configuration could not be read")))
  let config: PxpoolConfig = {}
  if (content !== undefined) {
    const decoded = yield* decodeConfig(content).pipe(
      Effect.mapError(() => fail("PXPool configuration is invalid JSON or schema")),
    )
    config = decoded.pxpool ?? {}
  }
  const baseUrl = config.baseUrl ?? DEFAULT_BASE_URL
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    return yield* Effect.fail(fail("PXPool baseUrl is invalid", "invalid"))
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname)
    return yield* Effect.fail(fail("PXPool baseUrl must be an http(s) URL with a host", "invalid"))
  if (url.search || url.hash)
    return yield* Effect.fail(fail("PXPool baseUrl must not have query or fragment", "invalid"))

  const tokenFile = expandHome(global.home, config.tokenFile ?? DEFAULT_TOKEN_FILE)
  const fileToken = yield* fs.readFileStringSafe(tokenFile).pipe(Effect.orElseSucceed(() => undefined))
  const token = process.env.PXPOOL_WEB_TOKEN?.trim() || fileToken?.trim() || config.token?.trim()
  if (!token) return yield* Effect.fail(fail("PXPool token is not configured", "invalid"))

  const range = config.portRange ?? DEFAULT_PORT_RANGE
  const [start, end] = range
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1024 || end > 65535 || start > end)
    return yield* Effect.fail(fail("PXPool portRange is invalid", "invalid"))

  return {
    baseUrl: url.origin,
    host: url.hostname,
    token,
    portRange: [start, end] as const,
    transport: config.transport ?? "http",
    releaseOnExit: config.releaseOnExit ?? true,
  } satisfies Settings
})

const sanitize = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 200)

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const http = yield* HttpClient.HttpClient
    const scope = yield* Effect.scope
    const bus = Option.getOrUndefined(yield* Effect.serviceOption(Bus.Service))
    const leases = new Map<string, Pxpool.Lease>()
    const health = new Map<string, HealthRecord>()
    let catalogCache: { readonly at: number; readonly value: Pxpool.Catalog } | undefined
    let loaded = false
    let loadPromise: Promise<void> | undefined
    let persistChain: Promise<void> = Promise.resolve()
    const stateFile = path.join(global.state, STATE_FILE)
    const healthFile = path.join(global.state, HEALTH_FILE)

    const persist = () => {
      const snapshot = JSON.stringify([...leases.values()], null, 2)
      persistChain = persistChain
        .then(() => Effect.runPromise(fs.writeWithDirs(stateFile, snapshot, 0o600)))
        .catch(() => {})
      return persistChain
    }

    const persistHealth = () => {
      const snapshot = JSON.stringify(Object.fromEntries(health), null, 2)
      persistChain = persistChain
        .then(() => Effect.runPromise(fs.writeWithDirs(healthFile, snapshot, 0o600)))
        .catch(() => {})
      return persistChain
    }

    const ensureLoaded = () =>
      Effect.promise(async () => {
        if (loaded) return
        if (loadPromise) return loadPromise
        loadPromise = (async () => {
          try {
            const raw = await Effect.runPromise(
              fs.readFileStringSafe(stateFile).pipe(Effect.orElseSucceed(() => undefined)),
            )
            if (raw) {
              const decoded = await Effect.runPromise(decodeLeases(raw).pipe(Effect.orElseSucceed(() => [])))
              for (const lease of decoded) {
                if (lease.status === "released") continue
                // A lease left "starting" or "releasing" by a previous process can never complete; mark it failed.
                const restored =
                  lease.status === "starting" || lease.status === "releasing"
                    ? { ...lease, status: "failed" as const, error: "interrupted" }
                    : lease
                leases.set(restored.id, restored)
              }
            }
            const rawHealth = await Effect.runPromise(
              fs.readFileStringSafe(healthFile).pipe(Effect.orElseSucceed(() => undefined)),
            )
            if (rawHealth) {
              const decoded = await Effect.runPromise(decodeHealth(rawHealth).pipe(Effect.orElseSucceed(() => ({}))))
              for (const [id, value] of Object.entries(decoded)) health.set(id, value)
            }
          } catch {
            // A corrupt state file must not prevent startup.
          } finally {
            loaded = true
            loadPromise = undefined
          }
        })()
        return loadPromise
      })

    const updateLease = (lease: Pxpool.Lease) => {
      leases.set(lease.id, lease)
      void persist()
      return lease
    }

    const requestJson = (settings: Settings, method: "GET" | "POST", pathname: string, body?: unknown) =>
      Effect.gen(function* () {
        const base = HttpClientRequest.make(method)(`${settings.baseUrl}${pathname}`).pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.setHeader("Authorization", `Bearer ${settings.token}`),
        )
        const request = body === undefined ? base : HttpClientRequest.bodyJsonUnsafe(base, body)
        return yield* HttpClient.withScope(http)
          .execute(request)
          .pipe(
            Effect.flatMap((response) =>
              response.text.pipe(
                Effect.map((raw) => {
                  let parsed: unknown = undefined
                  try {
                    parsed = raw.length > 0 ? JSON.parse(raw) : undefined
                  } catch {
                    parsed = undefined
                  }
                  return { status: response.status, body: parsed }
                }),
              ),
            ),
            Effect.scoped,
            Effect.timeoutOrElse({
              duration: "30 seconds",
              orElse: () => Effect.fail(fail("PXPool request timed out")),
            }),
            Effect.mapError((error) =>
              error instanceof PxpoolError ? error : fail(`PXPool request failed: ${sanitize(String(error))}`),
            ),
          )
      })

    const checkStatus = (status: number, body: unknown, action: string): Effect.Effect<void, PxpoolError> => {
      if (status >= 200 && status < 300) return Effect.void
      const message = sanitize(text(record(body)?.error) ?? `HTTP ${status}`)
      if (status === 401 || status === 403)
        return Effect.fail(fail(`PXPool rejected credentials: ${message}`, "unavailable"))
      if (status === 429) return Effect.fail(fail(`PXPool queue is full: ${message}`, "conflict"))
      if (status === 409) return Effect.fail(fail(`PXPool conflict: ${message}`, "conflict"))
      if (status === 400) return Effect.fail(fail(`PXPool rejected ${action}: ${message}`, "invalid"))
      if (status === 404) return Effect.fail(fail(`PXPool not found: ${message}`, "not_found"))
      return Effect.fail(fail(`PXPool ${action} failed: ${message}`, "unavailable"))
    }

    const fetchInstances = (settings: Settings) =>
      Effect.gen(function* () {
        const response = yield* requestJson(settings, "GET", "/api/v1/instances")
        yield* checkStatus(response.status, response.body, "instances")
        const list = record(response.body)?.instances
        return (Array.isArray(list) ? list : []).flatMap((item) => {
          const parsed = parseInstance(item)
          return parsed ? [parsed] : []
        })
      })

    const fetchCatalog = (settings: Settings, refresh: boolean) =>
      Effect.gen(function* () {
        const response = yield* requestJson(settings, "GET", refresh ? "/api/v1/servers?refresh=1" : "/api/v1/servers")
        yield* checkStatus(response.status, response.body, "catalog")
        return parseCatalog(response.body)
      })

    const waitJob = (settings: Settings, jobUrl: string, timeoutMs: number) =>
      Effect.gen(function* () {
        const deadline = Date.now() + timeoutMs
        while (true) {
          const response = yield* requestJson(settings, "GET", jobUrl)
          yield* checkStatus(response.status, response.body, "job")
          const job = record(record(response.body)?.job)
          const status = text(job?.status)
          if (status === "succeeded" || status === "failed" || status === "unknown") return job
          if (Date.now() >= deadline) return undefined
          yield* Effect.sleep(`${JOB_POLL_MS} millis`)
        }
      })

    const reconcileLeases = () =>
      Effect.gen(function* () {
        const settings = yield* loadSettings(fs, global).pipe(Effect.orElseSucceed(() => undefined))
        if (!settings) return
        const instances = yield* fetchInstances(settings).pipe(Effect.orElseSucceed(() => undefined))
        if (!instances) return
        const alive = new Set(instances.filter((instance) => instance.alive).map((instance) => instance.id))
        for (const lease of [...leases.values()]) {
          if (lease.status !== "active" || !lease.instanceId) continue
          // Another process may have disabled the instance; a stale lease must not keep claiming it is usable.
          if (!alive.has(lease.instanceId)) {
            updateLease({
              ...lease,
              status: "failed",
              error: "PXPool instance is no longer alive",
              updatedAt: Date.now(),
            })
          }
        }
      })

    const usedPorts = (instances: readonly RawInstance[]) => {
      const used = new Set<number>(STANDARD_PORTS)
      for (const instance of instances) {
        if (instance.httpPort !== undefined) used.add(instance.httpPort)
        if (instance.socksPort !== undefined) used.add(instance.socksPort)
      }
      for (const lease of leases.values()) {
        // A releasing lease may still own an in-flight enable job whose instance will appear on its port.
        if (lease.status === "failed" || lease.status === "released") continue
        if (lease.httpPort !== undefined) used.add(lease.httpPort)
        if (lease.socksPort !== undefined) used.add(lease.socksPort)
      }
      return used
    }

    const nextPorts = (settings: Settings, used: Set<number>, mixed: boolean, skip = 0) => {
      const [start, end] = settings.portRange
      const candidates: Array<{ httpPort: number; socksPort: number }> = []
      for (let port = start; port <= end; port += mixed ? 1 : 2) {
        if (used.has(port)) continue
        if (mixed) {
          candidates.push({ httpPort: port, socksPort: port })
          continue
        }
        if (port + 1 > end || used.has(port + 1)) continue
        candidates.push({ httpPort: port, socksPort: port + 1 })
      }
      return candidates[skip]
    }

    const leaseUrls = (settings: Settings, httpPort: number, socksPort: number, transport: Pxpool.Transport) => ({
      httpUrl: `http://${settings.host}:${httpPort}`,
      socksUrl: `socks5://${settings.host}:${socksPort}`,
      transport,
    })

    const releaseLease = (lease: Pxpool.Lease, settings: Settings | undefined) =>
      Effect.gen(function* () {
        if (lease.status === "releasing" || lease.status === "released") return
        // A lease whose enable job is still running cannot be disabled yet: flag it so runEnable
        // closes the instance as soon as PXPool finishes creating it.
        if (lease.status === "starting" && lease.owned) {
          updateLease({ ...lease, status: "releasing", cancelRequested: true, updatedAt: Date.now() })
          return
        }
        updateLease({ ...lease, status: "releasing", updatedAt: Date.now() })
        if (lease.owned && lease.instanceId && settings) {
          yield* Effect.gen(function* () {
            const response = yield* requestJson(
              settings,
              "POST",
              `/api/v1/instances/${encodeURIComponent(lease.instanceId!)}/disable`,
              {},
            )
            if (response.status >= 200 && response.status < 300) {
              const job = record(record(response.body)?.job)
              const jobUrl = text(job?.url) ?? text(record(response.body)?.job_url)
              if (jobUrl) yield* waitJob(settings, jobUrl, RELEASE_TIMEOUT_MS).pipe(Effect.ignore)
              return
            }
            yield* Effect.logWarning("PXPool release returned an unexpected status", {
              leaseID: lease.id,
              instanceId: lease.instanceId,
              status: response.status,
            })
          }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("failed to release PXPool lease", {
                leaseID: lease.id,
                instanceId: lease.instanceId,
                error: error.message,
              }),
            ),
          )
        }
        leases.delete(lease.id)
        void persist()
      })

    const activeLeaseFor = (accessId: string, ephemeral: boolean) => {
      let probe: Pxpool.Lease | undefined
      for (const lease of leases.values()) {
        if (lease.accessId !== accessId) continue
        if (lease.status !== "active" && lease.status !== "starting") continue
        // A probe-only lease is never reused as a session proxy; a probe prefers a session lease and
        // falls back to an existing probe lease only when no session lease exists.
        if (lease.ephemeral === true) {
          if (ephemeral) probe ??= lease
          continue
        }
        return lease
      }
      return probe
    }

    const leaseIdFor = () => `pxl_${crypto.randomUUID().slice(0, 8)}`

    const runEnable = (
      settings: Settings,
      leaseID: string,
      accessId: string,
      transport: Pxpool.Transport,
      fallbacks: readonly string[] = [],
    ) => {
      const current = () => leases.get(leaseID)
      const markFailed = (error: string) => {
        const lease = current()
        if (!lease) return
        if (lease.cancelRequested) {
          leases.delete(lease.id)
          void persist()
          return
        }
        // A tunnel that failed to start is dead for a while: hide it from the catalog and auto-selection.
        health.set(lease.accessId, { verdict: "error", at: Date.now(), error: sanitize(error) })
        void persistHealth()
        updateLease({ ...lease, status: "failed", error, updatedAt: Date.now() })
      }
      const markAlive = (candidate: string) => {
        if (!health.has(candidate)) return
        health.delete(candidate)
        void persistHealth()
      }

      const attempt = (candidate: string) =>
        Effect.gen(function* () {
          const failed = (error: string, retryable: boolean) => ({ ok: false as const, error, retryable })
          const separator = candidate.indexOf(":")
          const family = separator > 0 ? candidate.slice(0, separator) : ""
          const selector = separator > 0 ? candidate.slice(separator + 1) : ""
          if (!family || !selector) return failed("Invalid PXPool access id", false)
          const catalog = yield* fetchCatalog(settings, false).pipe(Effect.orElseSucceed(() => undefined))
          const entry = catalog?.servers.find((server) => server.id === candidate)
          if (!entry) return failed(`PXPool access "${candidate}" is not in the catalog`, false)
          if (!entry.canEnable) return failed(`PXPool access "${candidate}" cannot be enabled`, false)
          const instances = yield* fetchInstances(settings).pipe(Effect.orElseSucceed(() => [] as RawInstance[]))
          const existing = instances.find(
            (instance) => instance.alive && instance.httpPort !== undefined && matchesAccess(candidate, instance),
          )
          if (existing && existing.httpPort !== undefined) {
            const socksPort = existing.socksPort ?? existing.httpPort
            markAlive(candidate)
            const lease = current()
            if (lease)
              updateLease({
                ...lease,
                instanceId: existing.id,
                owned: false,
                status: "active",
                httpPort: existing.httpPort,
                socksPort,
                ...leaseUrls(settings, existing.httpPort, socksPort, transport),
                ...(existing.exitIp === undefined ? {} : { exitIp: existing.exitIp }),
                exitIps: existing.exitIps.length > 0 ? existing.exitIps : existing.exitIp ? [existing.exitIp] : [],
                updatedAt: Date.now(),
              })
            return { ok: true as const }
          }
          const mixed = entry.constraints?.mixedPort === true
          const used = usedPorts(instances)
          let lastError = "No free PXPool port in the configured range"
          for (let portAttempt = 0; portAttempt < MAX_PORT_ATTEMPTS; portAttempt++) {
            const ports = nextPorts(settings, used, mixed, portAttempt)
            if (!ports) break
            used.add(ports.httpPort)
            used.add(ports.socksPort)
            // Reserve the port on the lease before the request so a concurrent enable cannot pick it too.
            const reserved = current()
            if (reserved)
              updateLease({ ...reserved, httpPort: ports.httpPort, socksPort: ports.socksPort, updatedAt: Date.now() })
            const body = mixed ? { port: ports.httpPort } : { port: ports.httpPort, socks_port: ports.socksPort }
            const pathname = `/api/v1/servers/${encodeURIComponent(family)}/${encodeURIComponent(selector)}/enable`
            const response = yield* requestJson(settings, "POST", pathname, body)
            if (response.status === 400) {
              lastError = sanitize(text(record(response.body)?.error) ?? "port rejected")
              continue
            }
            yield* checkStatus(response.status, response.body, "enable")
            const job = record(record(response.body)?.job)
            const jobUrl = text(job?.url) ?? text(record(response.body)?.job_url)
            if (!jobUrl) return failed("PXPool did not return a job", false)
            const finished = yield* waitJob(settings, jobUrl, JOB_TIMEOUT_MS)
            if (!finished) return failed("PXPool enable timed out", true)
            const status = text(finished.status)
            const result = record(finished.result)
            if (status === "succeeded") {
              const instance = record(result?.instance)
              const instanceID = text(instance?.id)
              const httpPort = number(instance?.http_port) ?? ports.httpPort
              const socksPort = number(instance?.socks_port) ?? ports.socksPort
              const exitIp = text(instance?.exit_ip)
              const exitIps = stringArray(instance?.exit_ips)
              markAlive(candidate)
              const lease = current()
              if (lease) {
                const active = updateLease({
                  ...lease,
                  ...(instanceID === undefined ? {} : { instanceId: instanceID }),
                  owned: instanceID !== undefined,
                  status: "active",
                  httpPort,
                  socksPort,
                  ...leaseUrls(settings, httpPort, socksPort, transport),
                  ...(exitIp === undefined ? {} : { exitIp }),
                  exitIps: exitIps.length > 0 ? exitIps : exitIp ? [exitIp] : [],
                  updatedAt: Date.now(),
                })
                if (active.cancelRequested) {
                  // The caller released this lease while the enable job was still running.
                  yield* releaseLease(active, settings)
                  return { ok: true as const }
                }
              }
              return { ok: true as const }
            }
            if (status === "unknown") {
              const latest = yield* fetchInstances(settings).pipe(Effect.orElseSucceed(() => [] as RawInstance[]))
              const found = latest.find(
                (instance) => instance.alive && instance.httpPort !== undefined && matchesAccess(candidate, instance),
              )
              if (found && found.httpPort !== undefined) {
                const socksPort = found.socksPort ?? found.httpPort
                markAlive(candidate)
                const lease = current()
                if (lease)
                  updateLease({
                    ...lease,
                    instanceId: found.id,
                    owned: false,
                    status: "active",
                    httpPort: found.httpPort,
                    socksPort,
                    ...leaseUrls(settings, found.httpPort, socksPort, transport),
                    ...(found.exitIp === undefined ? {} : { exitIp: found.exitIp }),
                    exitIps: found.exitIps,
                    updatedAt: Date.now(),
                  })
                return { ok: true as const }
              }
              return failed("PXPool operation was interrupted", false)
            }
            const code = text(result?.code)
            const guidance = text(result?.guidance)
            const error = sanitize(`PXPool enable failed${code ? ` (${code})` : ""}${guidance ? `: ${guidance}` : ""}`)
            // Tunnel/startup failures are worth one more candidate; queue and conflict errors are not.
            return failed(error, code === "operation_failed" || code === "operation_timeout")
          }
          return failed(lastError, false)
        })

      return Effect.gen(function* () {
        const candidates = [accessId, ...fallbacks].slice(0, MAX_ACCESS_ATTEMPTS)
        let lastError = "PXPool enable failed"
        for (const candidate of candidates) {
          const lease = current()
          if (!lease) return
          if (candidate !== accessId) {
            updateLease({
              ...lease,
              accessId: candidate,
              profileId: Pxpool.profileId(candidate),
              instanceId: undefined,
              owned: true,
              error: undefined,
              updatedAt: Date.now(),
            })
          }
          const result = yield* attempt(candidate)
          if (result.ok) return
          lastError = result.error
          yield* Effect.logWarning("PXPool enable attempt failed", {
            leaseID,
            accessId: candidate,
            error: result.error,
          })
          if (!result.retryable) break
        }
        markFailed(lastError)
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const lease = leases.get(leaseID)
            if (lease?.cancelRequested) {
              leases.delete(leaseID)
              void persist()
            } else if (lease) {
              updateLease({ ...lease, status: "failed", error: error.message, updatedAt: Date.now() })
            }
            yield* Effect.logWarning("PXPool enable failed", { leaseID, accessId, error: error.message })
          }),
        ),
        Effect.forkIn(scope, { startImmediately: true }),
      )
    }

    const scoreAccess = (server: Pxpool.Server) => {
      const checkedAt = server.opencodeCheckedAt ? Date.parse(server.opencodeCheckedAt) : NaN
      // Stale checks are weak evidence: tunnel starts are slow and mostly fail, so fresh checks win.
      const ageDays = Number.isFinite(checkedAt) ? Math.max(0, (Date.now() - checkedAt) / 86_400_000) : 365
      return (
        (server.summaryVerdict === "PASS" ? 0 : 1000) +
        (ageDays <= CHECK_FRESH_MS / 86_400_000 ? 0 : 500) +
        Math.min(ageDays, 30) * 10 +
        (server.fraudScore ?? 500) +
        Math.min(server.latencyMs ?? 1000, 500) / 100
      )
    }

    const selectAccesses = (
      catalog: Pxpool.Catalog,
      instances: readonly RawInstance[],
      exclude: ReadonlySet<string>,
      preferred: ReadonlySet<string>,
    ) => {
      const now = Date.now()
      const candidates = catalog.servers.filter((server) => {
        if (!server.canEnable || server.opencodeVerdict !== "OK" || exclude.has(server.id)) return false
        const stored = health.get(server.id)
        const probe = stored === undefined ? undefined : effectiveProbe(stored, now)
        if (probe !== undefined && probe.verdict === "error" && now - probe.at <= DEAD_TTL_MS) return false
        return true
      })
      const rank = (server: Pxpool.Server) => {
        const stored = health.get(server.id)
        const probe = stored === undefined ? undefined : effectiveProbe(stored, now)
        const probedOk = probe !== undefined && probe.verdict !== "error" && now - probe.at <= PROBE_TRUST_MS
        const live =
          preferred.has(server.id) ||
          server.instances.some((instance) => instance.alive) ||
          instances.some((instance) => instance.alive && matchesAccess(server.id, instance))
        // A live instance or a recent successful local probe beats PXPool's stale catalog checks.
        return (live || probedOk ? 0 : 1) * 10_000 + scoreAccess(server)
      }
      return [...candidates].sort((left, right) => rank(left) - rank(right)).map((server) => server.id)
    }

    const ensureLease = (input: Pxpool.EnableInput) =>
      Effect.gen(function* () {
        yield* ensureLoaded()
        const settings = yield* loadSettings(fs, global)
        let accessId = input.accessId
        let fallbacks: string[] = []
        if (!accessId && input.mode === "opencode") {
          const catalog = yield* fetchCatalog(settings, false)
          const instances = yield* fetchInstances(settings).pipe(Effect.orElseSucceed(() => [] as RawInstance[]))
          // Active leases are reusable and should win over starting a new tunnel. Only failed leases are skipped
          // so a retry does not keep choosing an access whose enable just failed.
          const failed = new Set(
            [...leases.values()].filter((lease) => lease.status === "failed").map((lease) => lease.accessId),
          )
          for (const id of input.exclude ?? []) failed.add(id)
          const active = new Set(
            [...leases.values()]
              .filter((lease) => lease.status === "active" || lease.status === "starting")
              .map((lease) => lease.accessId),
          )
          const ranked = selectAccesses(catalog, instances, failed, active)
          const selected = ranked[0]
          if (!selected)
            return yield* Effect.fail(fail("No PXPool access passing the OpenCode check is available", "conflict"))
          accessId = selected
          fallbacks = ranked.slice(1, MAX_ACCESS_ATTEMPTS)
        }
        if (!accessId) return yield* Effect.fail(fail("PXPool access id is required", "invalid"))
        if (!/^[a-z0-9_-]+:.+$/i.test(accessId))
          return yield* Effect.fail(fail("PXPool access id must look like family:selector", "invalid"))
        const existing = activeLeaseFor(accessId, input.ephemeral === true)
        if (existing) {
          if (input.sessionID && !existing.sessionIDs.includes(input.sessionID)) {
            return updateLease({
              ...existing,
              sessionIDs: [...existing.sessionIDs, input.sessionID],
              updatedAt: Date.now(),
            })
          }
          return existing
        }
        const now = Date.now()
        const lease: Pxpool.Lease = {
          id: leaseIdFor(),
          profileId: Pxpool.profileId(accessId),
          accessId,
          owned: true,
          ...(input.ephemeral ? { ephemeral: true } : {}),
          status: "starting",
          transport: input.transport ?? settings.transport,
          exitIps: [],
          sessionIDs: input.sessionID ? [input.sessionID] : [],
          createdAt: now,
          updatedAt: now,
        }
        updateLease(lease)
        yield* runEnable(settings, lease.id, accessId, lease.transport ?? settings.transport, fallbacks)
        return lease
      })

    const release = Effect.fn("SessionPxpool.release")(function* (input: Pxpool.ReleaseInput) {
      yield* ensureLoaded()
      const settings = yield* loadSettings(fs, global).pipe(Effect.orElseSucceed(() => undefined))
      const affected: Pxpool.Lease[] = []
      for (const lease of [...leases.values()]) {
        if (input.leaseID !== undefined && lease.id !== input.leaseID) continue
        if (input.profileId !== undefined && lease.profileId !== input.profileId) continue
        if (input.sessionID !== undefined && !lease.sessionIDs.includes(input.sessionID)) continue
        affected.push(lease)
      }
      const result: Pxpool.Lease[] = []
      for (const lease of affected) {
        if (input.sessionID !== undefined && !input.force) {
          const remaining = lease.sessionIDs.filter((id) => id !== input.sessionID)
          if (remaining.length > 0) {
            result.push(updateLease({ ...lease, sessionIDs: remaining, updatedAt: Date.now() }))
            continue
          }
        }
        yield* releaseLease(lease, settings)
        result.push({ ...lease, status: "released", updatedAt: Date.now() })
      }
      return result
    })

    const catalog = Effect.fn("SessionPxpool.catalog")(function* (refresh = false) {
      yield* ensureLoaded()
      const settings = yield* loadSettings(fs, global)
      const base =
        !refresh && catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS
          ? catalogCache.value
          : yield* fetchCatalog(settings, refresh)
      if (base !== catalogCache?.value) catalogCache = { at: Date.now(), value: base }
      const now = Date.now()
      const live = (server: Pxpool.Server) => server.instances.some((instance) => instance.alive)
      const servers = base.servers.map((server) => {
        const stored = health.get(server.id)
        const probe = stored === undefined ? undefined : effectiveProbe(stored, now)
        const probedOk = probe !== undefined && probe.verdict !== "error" && now - probe.at <= PROBE_TRUST_MS
        const probedDead = probe !== undefined && probe.verdict === "error" && now - probe.at <= DEAD_TTL_MS
        const alive = live(server)
        // PXPool's catalog checks can be weeks old; only a live instance or our own recent probe proves the access works.
        const verified = alive || probedOk
        const dead = !alive && probedDead
        return {
          ...server,
          ...(probe === undefined
            ? {}
            : {
                probeVerdict: probe.verdict,
                probeAt: probe.at,
                ...(probe.error === undefined ? {} : { probeError: probe.error }),
              }),
          verified,
          dead,
        }
      })
      return { ...base, servers }
    })

    const recordProbe: Interface["recordProbe"] = Effect.fn("SessionPxpool.recordProbe")(function* (accessId, result) {
      yield* ensureLoaded()
      const at = Date.now()
      health.set(accessId, {
        verdict: result.verdict,
        at,
        ...(result.verdict === "quota" ? { quotaResetAt: ProxyQuota.nextResetAt(at) } : {}),
        ...(result.error === undefined ? {} : { error: sanitize(result.error) }),
      })
      void persistHealth()
    })

    const listLeases = Effect.fn("SessionPxpool.leases")(function* () {
      yield* ensureLoaded()
      yield* reconcileLeases()
      return [...leases.values()]
        .filter((lease) => lease.status !== "released" && lease.status !== "releasing")
        .sort((left, right) => left.createdAt - right.createdAt)
    })

    const getLease = Effect.fn("SessionPxpool.lease")(function* (leaseID: string) {
      yield* ensureLoaded()
      const lease = leases.get(leaseID)
      if (!lease) return yield* Effect.fail(fail(`PXPool lease "${leaseID}" was not found`, "not_found"))
      if (lease.status === "active" && lease.instanceId) yield* reconcileLeases()
      return leases.get(leaseID) ?? lease
    })

    const resolve = Effect.fn("SessionPxpool.resolve")(function* (profileId: string) {
      yield* ensureLoaded()
      const accessId = Pxpool.accessIdFromProfile(profileId)
      for (const lease of leases.values()) {
        if (lease.profileId !== profileId) continue
        if (lease.status === "starting") return yield* Effect.fail(fail(`PXPool proxy "${accessId}" is still starting`))
        if (lease.status !== "active") continue
        const url = lease.transport === "socks5" ? (lease.socksUrl ?? lease.httpUrl) : (lease.httpUrl ?? lease.socksUrl)
        if (!url) continue
        return { id: profileId, url, display: url, canonical: `${url}#${lease.id}` }
      }
      return yield* Effect.fail(fail(`PXPool proxy "${accessId}" is not enabled; run /proxy to enable it`, "invalid"))
    })

    if (bus) {
      yield* Effect.forkScoped(
        bus
          .subscribe(SessionEvent.Deleted)
          .pipe(
            Stream.runForEach((event) =>
              release({ sessionID: event.data.sessionID }).pipe(
                Effect.catch((error) => Effect.logWarning("failed to release PXPool lease", { error })),
              ),
            ),
          ),
      )
    }

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* ensureLoaded()
        const settings = yield* loadSettings(fs, global).pipe(Effect.orElseSucceed(() => undefined))
        if (!settings?.releaseOnExit) return
        for (const lease of [...leases.values()]) {
          if (lease.status === "active" && lease.owned) {
            yield* releaseLease(lease, settings).pipe(Effect.ignore)
          }
        }
      }).pipe(Effect.ignore),
    )

    return Service.of({
      catalog,
      leases: listLeases,
      lease: getLease,
      enable: ensureLease,
      release,
      resolve,
      recordProbe,
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [FSUtil.node, Global.node, httpClient, Bus.node],
})
