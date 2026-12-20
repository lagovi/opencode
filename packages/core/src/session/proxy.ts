export * as SessionProxy from "./proxy.js"

import path from "path"
import { Schema } from "effect"
import { Context, Effect, Layer, Option } from "effect"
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
}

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

    return Service.of({ list, resolve, agent })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [FSUtil.node, Global.node, SessionPxpool.node],
})
