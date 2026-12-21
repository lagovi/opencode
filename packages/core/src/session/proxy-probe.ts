export * as ProxyProbe from "./proxy-probe.js"

import { AI, AIError, Message } from "@opencode/ai/effect"
import { Provider } from "@opencode/schema/provider"
import { Proxy } from "@opencode/schema/proxy"
import { Cause, Context, Duration, Effect, Exit, Layer, Option } from "effect"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Agent } from "../agent.js"
import { aiClient } from "../effect/app-node-platform.js"
import { Location } from "../location.js"
import { Model } from "../model.js"
import { Plugin } from "../plugin.js"
import { Session } from "../session.js"
import { SessionModelRequest } from "./model-request.js"
import { SessionRunnerModel } from "./runner/model.js"
import { SessionProxy } from "./proxy.js"

/** Free OpenCode models in the catalog's preferred order; mirrors `Model`'s default ordering. */
const PREFERRED_FREE = ["big-pickle", "deepseek-v4.1-flash-free", "muse-spark-1.3-contributor-free"]

/** Waiting for a cold Location's plugins and its model catalog must finish within this budget. */
export const PROBE_ACTIVATION_TIMEOUT_MS = 10_000
/** One native model request must finish within this budget. */
export const PROBE_REQUEST_TIMEOUT_MS = 10_000
/** Temporary session setup, model resolution, request preparation, and the request together. */
export const PROBE_TIMEOUT_MS = 15_000

export interface Interface {
  /**
   * Send one native OpenCode request through a fresh temporary headless session using the profile,
   * or directly when the profile is omitted. The session ID, slug, and request metadata are generated
   * anew for every call, and the temporary session is removed afterwards.
   */
  readonly probe: (profile?: string) => Effect.Effect<Proxy.TestResult, SessionProxy.ProxyError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ProxyProbe") {}

/** Keeps a probe failure readable without echoing credentials or long stacks. */
const sanitize = (error: unknown) => {
  const cause = error instanceof Error ? (error.cause instanceof Error ? error.cause : error) : undefined
  const raw = cause?.message ?? String(error)
  return raw.replace(/\s+/g, " ").trim().slice(0, 200) || "Proxy probe failed"
}

const freeModel = (models: ReadonlyArray<Model.Info>) => {
  const free = models.filter(
    (model) => model.providerID === Provider.ID.opencode && !model.cost.some((cost) => cost.input > 0),
  )
  return PREFERRED_FREE.flatMap((id) => free.find((model) => model.id === id) ?? [])[0] ?? free[0]
}

/** The provider's free-limit refusal proves the proxy reached OpenCode and authenticated. */
const isFreeLimit = (error: AIError) =>
  error.reason._tag === "QuotaExceeded" &&
  ((error.reason.body ?? "").includes("FreeUsageLimitError") ||
    error.reason.code?.toLowerCase() === "freeusagelimiterror")

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const runners = yield* SessionRunnerModel.Service
    const requests = yield* SessionModelRequest.Service
    const plugins = yield* Plugin.Service
    const catalog = yield* Model.Service
    const proxies = yield* SessionProxy.Service
    const llm = yield* AI.Service
    const location = yield* Location.Service

    const probe: Interface["probe"] = Effect.fn("ProxyProbe.probe")(function* (profile?: string) {
      const started = Date.now()
      // Fail closed on an unknown profile before creating a temporary session.
      if (profile !== undefined) yield* proxies.resolve(profile)
      const label = profile ?? "default"
      const base = { ...(profile === undefined ? {} : { profile }), latencyMs: 0 }
      let resolveMs = 0
      let requestMs = 0
      const timings = () => ({ resolveMs, requestMs, totalMs: Date.now() - started })
      const fail = Effect.fnUntraced(function* (input: {
        readonly error: string
        readonly status?: number
        readonly sessionID?: string
      }) {
        const measured = timings()
        yield* Effect.logWarning("proxy test failed", {
          profile: label,
          ...(input.status === undefined ? {} : { status: input.status }),
          error: input.error,
          ...(input.sessionID === undefined ? {} : { sessionID: input.sessionID }),
        })
        yield* Effect.logInfo("proxy test timing", {
          profile: label,
          verdict: "error",
          ...measured,
          ...(input.sessionID === undefined ? {} : { sessionID: input.sessionID }),
        })
        return {
          ...base,
          ok: false,
          verdict: "error" as const,
          ...(input.status === undefined ? {} : { status: input.status }),
          latencyMs: measured.totalMs,
          error: input.error,
          timings: measured,
        }
      })
      // Plugins populate the model catalog asynchronously on a cold Location; a probe waits for them,
      // as a native generate does, and bounds the wait.
      const ready = yield* Effect.gen(function* () {
        yield* plugins.awaitActivation
        return freeModel(yield* catalog.available())
      }).pipe(Effect.timeoutOption(Duration.millis(PROBE_ACTIVATION_TIMEOUT_MS)))
      if (Option.isNone(ready))
        return yield* fail({ error: `Probe timed out after ${PROBE_ACTIVATION_TIMEOUT_MS / 1000} s` })
      const model = ready.value
      if (model === undefined) return yield* fail({ error: "No free OpenCode model is available" })

      const created = yield* sessions
        .create({
          title: "Proxy probe",
          agent: Agent.defaultID,
          model: Model.Ref.make({ providerID: model.providerID, id: model.id }),
          ...(profile === undefined ? {} : { metadata: { [Proxy.MetadataKey]: profile } }),
          permissions: [{ action: "*", resource: "*", effect: "deny" }],
          location: Location.Ref.make({ directory: location.directory, workspaceID: location.workspaceID }),
        })
        .pipe(Effect.result)
      if (created._tag === "Failure") return yield* fail({ error: sanitize(created.failure) })
      const session = created.success

      // One request, no ModelRetry and no retry loop: a probe must never send a duplicate request.
      const work = Effect.gen(function* () {
        const resolved = yield* runners.resolve(session, () => catalog.available(), {
          kind: "generate",
          agent: Agent.defaultID,
        })
        const prepared = yield* requests.generate({
          session,
          agent: Agent.defaultID,
          model: resolved,
          system: [],
          messages: [Message.user("Reply with OK")],
        })
        resolveMs = Date.now() - started
        const requestStarted = Date.now()
        const response = yield* llm.generate(prepared.request, prepared.options).pipe(
          Effect.timeoutOption(Duration.millis(PROBE_REQUEST_TIMEOUT_MS)),
          Effect.ensuring(
            Effect.sync(() => {
              requestMs = Date.now() - requestStarted
            }),
          ),
        )
        return Option.isNone(response) ? "request-timeout" : "ok"
      }).pipe(
        Effect.onExit(() =>
          Effect.sync(() => {
            if (resolveMs === 0) resolveMs = Date.now() - started
          }),
        ),
        Effect.timeoutOption(Duration.millis(PROBE_TIMEOUT_MS)),
        Effect.exit,
        Effect.ensuring(
          sessions.remove(session.id).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("proxy probe session cleanup failed", { sessionID: session.id, cause }),
            ),
            Effect.uninterruptible,
          ),
        ),
      )
      const exit = yield* work
      if (Exit.isFailure(exit)) {
        if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.die(Cause.squash(exit.cause))
        const failure = Cause.squash(exit.cause)
        if (failure instanceof AIError) {
          const status = failure.status
          if (isFreeLimit(failure)) {
            const measured = timings()
            yield* Effect.logInfo("proxy test timing", {
              profile: label,
              verdict: "quota",
              ...measured,
              sessionID: session.id,
              model: `${model.providerID}/${model.id}`,
            })
            return {
              ...base,
              ok: true,
              verdict: "quota" as const,
              status,
              latencyMs: measured.totalMs,
              detail: "OpenCode free limit reached; proxy is reachable",
              timings: measured,
            }
          }
          return yield* fail({
            error: sanitize(failure.message || failure.reason._tag),
            ...(status === undefined ? {} : { status }),
            sessionID: session.id,
          })
        }
        return yield* fail({ error: sanitize(failure), sessionID: session.id })
      }
      const outcome = exit.value
      if (Option.isNone(outcome))
        return yield* fail({
          error: `Probe timed out after ${PROBE_TIMEOUT_MS / 1000} s`,
          sessionID: session.id,
        })
      if (outcome.value === "request-timeout")
        return yield* fail({
          error: `Probe request timed out after ${PROBE_REQUEST_TIMEOUT_MS / 1000} s`,
          sessionID: session.id,
        })
      const measured = timings()
      yield* Effect.logInfo("proxy test timing", {
        profile: label,
        verdict: "free",
        ...measured,
        sessionID: session.id,
        model: `${model.providerID}/${model.id}`,
      })
      return { ...base, ok: true, verdict: "free" as const, latencyMs: measured.totalMs, timings: measured }
    })

    return Service.of({ probe })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [
    Session.node,
    SessionRunnerModel.node,
    SessionModelRequest.node,
    Plugin.node,
    Model.node,
    SessionProxy.node,
    Location.node,
    aiClient,
  ],
})
