export * as SessionProxy from "./proxy.js"

import path from "path"
import { Schema } from "effect"
import { Context, Effect, Layer, Option, Result } from "effect"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Proxy } from "@opencode/schema/proxy"
import { Pxpool } from "@opencode/schema/pxpool"
import { ProxyAgentFactory } from "#proxy-agent"
import type { Handle, Tls } from "./proxy-agent-types.js"
import { SessionPxpool } from "./pxpool.js"

/** Fork-owned configuration file, read from the global config directory on every lookup. */
export const CONFIG_FILE = "opencode-fork.json"

export class ProxyError extends Schema.TaggedError<ProxyError>()("SessionProxy.ProxyError", {
  message: Schema.String,
}) {}

export interface Resolved {
  readonly id: string
  readonly url: string
  readonly display: string
  readonly canonical: string
}

export interface Interface {
  /** Configured profiles with URL userinfo removed, sorted by id. */
  readonly list: () => Effect.Effect<ReadonlyArray<Proxy.Profile>, ProxyError>
  /** Resolve a profile identifier against the current configuration. */
  readonly resolve: (id: string) => Effect.Effect<Resolved, ProxyError>
  /** Reuse or create the Undici dispatcher and matching fetch for a resolved profile and TLS setting. */
  readonly agent: (profile: Resolved, tls?: Tls) => Effect.Effect<Handle, ProxyError>
  /** Send one probe request through the profile, or directly when the profile is omitted. */
  readonly test: (id?: string, url?: string) => Effect.Effect<Proxy.TestResult, ProxyError>
}

/** Probe target and payload: one minimal chat completion against the OpenCode free-model endpoint. */
export const TEST_URL = "https://opencode.ai/inference/openai/v1/chat/completions"
export const TEST_MODEL = "big-pickle"
export const TEST_TIMEOUT_MS = 10_000

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionProxy") {}

const ProfileConfig = Schema.Struct({
  url: Schema.String,
})

const ConfigFile = Schema.Struct({
  proxies: Schema.optional(Schema.Record(Schema.String, ProfileConfig)),
})

const decodeConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(ConfigFile), { onExcessProperty: "ignore" })

const SUPPORTED_PROTOCOLS = new Set(["http:", "https:", "socks5:", "socks:"])

const invalidUrl = (id: string, reason: string) => new ProxyError({ message: `Proxy profile "${id}" ${reason}` })

/** Parses and validates a proxy URL without ever echoing its value or credentials in an error. */
export function parseUrl(id: string, raw: string): URL | ProxyError {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return invalidUrl(id, "has an invalid URL")
  }
  if (!SUPPORTED_PROTOCOLS.has(url.protocol)) return invalidUrl(id, "uses an unsupported protocol")
  if (!url.hostname) return invalidUrl(id, "is missing a host")
  if ((url.protocol === "socks5:" || url.protocol === "socks:") && !url.port) return invalidUrl(id, "is missing a port")
  if (url.pathname !== "/" && url.pathname !== "") return invalidUrl(id, "must not include a path")
  if (url.search || url.hash) return invalidUrl(id, "must not include query parameters or a fragment")
  return url
}

/** Removes URL userinfo so endpoints can be displayed or returned to clients safely. */
export function redact(url: URL): string {
  const copy = new URL(url.href)
  copy.username = ""
  copy.password = ""
  return copy.href
}

/** Keeps a probe failure readable without echoing proxy credentials or long stacks. */
const sanitizeProbeError = (error: unknown) => {
  const cause = error instanceof Error ? (error.cause instanceof Error ? error.cause : error) : undefined
  const raw = cause?.message ?? String(error)
  return raw.replace(/\s+/g, " ").trim().slice(0, 200) || "Proxy probe failed"
}

const load = Effect.fnUntraced(function* (fs: FSUtil.Interface, global: Global.Interface) {
  const text = yield* fs
    .readFileStringSafe(path.join(global.config, CONFIG_FILE))
    .pipe(Effect.mapError(() => new ProxyError({ message: "Proxy configuration could not be read" })))
  if (text === undefined) return []
  const decoded = yield* decodeConfig(text).pipe(
    Effect.mapError(() => new ProxyError({ message: "Proxy configuration is invalid JSON or schema" })),
  )
  const profiles: Array<Resolved> = []
  for (const [id, item] of Object.entries(decoded.proxies ?? {})) {
    if (id.length === 0 || id !== id.trim()) return yield* Effect.fail(invalidUrl(id, "has an invalid profile name"))
    if (id.toLowerCase() === "default")
      return yield* Effect.fail(new ProxyError({ message: `Proxy profile name "default" is reserved` }))
    if (Pxpool.isProfileId(id))
      return yield* Effect.fail(
        new ProxyError({ message: `Proxy profile name prefix "${Pxpool.ProfilePrefix}" is reserved` }),
      )
    const url = parseUrl(id, item.url)
    if (url instanceof ProxyError) return yield* Effect.fail(url)
    profiles.push({ id, url: url.href, display: redact(url), canonical: url.href })
  }
  return profiles.sort((a, b) => a.id.localeCompare(b.id))
})

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const handles = new Map<string, Handle>()
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        const current = [...handles.values()]
        handles.clear()
        await Promise.allSettled(current.map((handle) => handle.close()))
      }),
    )

    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const pxpool = Option.getOrUndefined(yield* Effect.serviceOption(SessionPxpool.Service))

    const list: Interface["list"] = Effect.fn("SessionProxy.list")(function* () {
      const profiles = yield* load(fs, global)
      return profiles.map((profile) => ({ id: profile.id, url: profile.display }))
    })

    const resolve: Interface["resolve"] = Effect.fn("SessionProxy.resolve")(function* (id: string) {
      if (Pxpool.isProfileId(id)) {
        if (!pxpool)
          return yield* Effect.fail(new ProxyError({ message: "PXPool profiles are not available in this runtime" }))
        return yield* pxpool.resolve(id).pipe(Effect.mapError((error) => new ProxyError({ message: error.message })))
      }
      const profiles = yield* load(fs, global)
      const found = profiles.find((profile) => profile.id === id)
      if (!found) return yield* Effect.fail(new ProxyError({ message: `Proxy profile "${id}" is not configured` }))
      return found
    })

    const agent: Interface["agent"] = Effect.fn("SessionProxy.agent")(function* (profile: Resolved, tls?: Tls) {
      const key = JSON.stringify([profile.canonical, tls?.cert, tls?.key, tls?.passphrase])
      const cached = handles.get(key)
      if (cached) return cached
      const created = yield* Effect.try({
        try: () => ProxyAgentFactory.create(profile.url, tls),
        catch: () => new ProxyError({ message: `Failed to initialize proxy transport for profile "${profile.id}"` }),
      })
      if (!created)
        return yield* Effect.fail(new ProxyError({ message: "Proxy profiles are not supported on this runtime" }))
      handles.set(key, created)
      return created
    })

    const test: Interface["test"] = Effect.fn("SessionProxy.test")(function* (id?: string, url?: string) {
      const started = Date.now()
      const profile = id === undefined ? undefined : yield* resolve(id)
      const handle = profile === undefined ? undefined : yield* agent(profile)
      const resolveMs = Date.now() - started
      const send = handle?.fetch ?? globalThis.fetch
      const requestStarted = Date.now()
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          send(url ?? TEST_URL, {
            method: "POST",
            headers: { authorization: "Bearer public", "content-type": "application/json" },
            body: JSON.stringify({
              model: TEST_MODEL,
              messages: [{ role: "user", content: "Reply with OK" }],
              max_tokens: 1,
              stream: false,
            }),
            ...(handle === undefined ? {} : { dispatcher: handle.dispatcher }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(TEST_TIMEOUT_MS)]),
          } as RequestInit & { dispatcher?: unknown }),
        catch: (error) => new ProxyError({ message: sanitizeProbeError(error) }),
      }).pipe(Effect.result)
      const requestMs = Date.now() - requestStarted
      const timings = () => ({ resolveMs, requestMs, totalMs: Date.now() - started })
      const base = { ...(id === undefined ? {} : { profile: id }), latencyMs: Date.now() - started }
      if (Result.isFailure(response)) {
        const error = response.failure.message
        yield* Effect.logWarning("proxy test failed", { profile: id ?? "default", error })
        yield* Effect.logInfo("proxy test timing", { profile: id ?? "default", verdict: "error", ...timings() })
        return { ...base, ok: false, verdict: "error" as const, error, timings: timings() }
      }
      const status = response.success.status
      const body = yield* Effect.promise(() => response.success.text().catch(() => ""))
      const measured = timings()
      // 200 proves the model answered and the free quota is available. A 429 free-limit refusal still
      // proves the proxy reached OpenCode and authenticated, which is what reachability checks; any
      // other status is a failure.
      if (status === 429 && body.includes("FreeUsageLimitError")) {
        yield* Effect.logInfo("proxy test timing", { profile: id ?? "default", verdict: "quota", ...measured })
        return {
          ...base,
          ok: true,
          verdict: "quota" as const,
          status,
          detail: "OpenCode free limit reached; proxy is reachable",
          timings: measured,
        }
      }
      if (status >= 200 && status < 300) {
        yield* Effect.logInfo("proxy test timing", { profile: id ?? "default", verdict: "free", ...measured })
        return { ...base, ok: true, verdict: "free" as const, status, timings: measured }
      }
      const error = `HTTP ${status}`
      yield* Effect.logWarning("proxy test returned unexpected status", { profile: id ?? "default", status })
      yield* Effect.logInfo("proxy test timing", { profile: id ?? "default", verdict: "error", ...measured })
      return { ...base, ok: false, verdict: "error" as const, status, error, timings: measured }
    })

    return Service.of({ list, resolve, agent, test })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [FSUtil.node, Global.node, SessionPxpool.node],
})
