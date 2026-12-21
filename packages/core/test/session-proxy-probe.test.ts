import { expect } from "bun:test"
import { AIError, AssistantMessage, Usage } from "@opencode/ai/effect"
import { ChatCompletions } from "@opencode/ai/apis"
import { TestAI } from "@opencode/ai/testing"
import { languageModel } from "../../ai/test/lib/model"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { aiClient } from "@opencode/core/effect/app-node-platform"
import { Flag } from "@opencode/core/flag"
import { InstructionBuiltIns } from "@opencode/core/instructions/builtins"
import { InstructionDiscovery } from "@opencode/core/instruction-discovery"
import { Instructions } from "@opencode/core/instructions/index"
import { Location } from "@opencode/core/location"
import { Model } from "@opencode/core/model"
import { ModelsDev } from "@opencode/core/models-dev"
import { Plugin } from "@opencode/core/plugin"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Project } from "@opencode/core/project"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionModelRequest } from "@opencode/core/session/model-request"
import { SessionModelTransport } from "@opencode/core/session/model-transport"
import { SessionProxy } from "@opencode/core/session/proxy"
import { ProxyProbe } from "@opencode/core/session/proxy-probe"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { SessionStore } from "@opencode/core/session/store"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Context, Effect, Layer } from "effect"
import { tempGlobalLayer } from "./fixture/global"
import { location as makeLocation } from "./fixture/location"
import { offlineModels } from "./fixture/models"
import { testEffect } from "./lib/effect"
import { globalProjectNode } from "./lib/project"

const directory = AbsolutePath.make("/project")
const ref = Location.Ref.make({ directory })
const emptyInstructions = () => Effect.succeed(Instructions.empty)

const model = languageModel({
  id: "big-pickle",
  provider: "opencode",
  api: ChatCompletions.with({ baseURL: "https://opencode.ai/inference/openai/v1", metadataKey: "openai" }),
})

const resolvedModel = SessionRunnerModel.resolved(model, {
  capabilities: { tools: true, input: ["text"], output: ["text"] },
  cost: [],
  limit: { context: 200_000, output: 32_000 },
})

const freeModel = (providerID: string, id: string): Model.Info => ({
  ...Model.Info.default(Provider.ID.make(providerID), Model.ID.make(id)),
  cost: [],
})

type Generate = NonNullable<Parameters<typeof TestAI.layer>[0]["generate"]>

/** Mutable per-test state shared by the generated test layer. */
const state: {
  generate: Generate
  catalog: ReadonlyArray<Model.Info>
  resolved: string[]
  proxyFail: string | undefined
  requests: Array<{ readonly sessionID?: string; readonly headers?: Record<string, string> }>
} = {
  generate: () => Effect.succeed(okResponse()),
  catalog: [freeModel("opencode", "big-pickle")],
  resolved: [],
  proxyFail: undefined,
  requests: [],
}

const runner = Layer.succeed(
  SessionRunnerModel.Service,
  SessionRunnerModel.Service.of({
    select: (session) => Effect.fail(new SessionRunnerModel.ModelNotSelectedError({ sessionID: session.id })),
    resolve: () => Effect.succeed(resolvedModel),
  }),
)

const locationLayer = Layer.succeed(
  Location.Service,
  Location.Service.of(makeLocation(ref, { projectDirectory: directory })),
)

const transport = Layer.succeed(
  SessionModelTransport.Service,
  SessionModelTransport.Service.of({
    context: () => Context.empty(),
    close: () => Effect.void,
    closeAll: Effect.void,
  }),
)

const plugins = Layer.succeed(
  Plugin.Service,
  Plugin.Service.of({
    activate: () => Effect.void,
    list: () => Effect.succeed([]),
    gui: () => Effect.succeed(undefined),
    close: () => Effect.void,
    awaitActivation: Effect.void,
    hold: () => Effect.succeed(Effect.void),
  }),
)

const proxy: SessionProxy.Interface = {
  list: () => Effect.succeed([]),
  resolve: (id) => {
    if (state.proxyFail !== undefined)
      return Effect.fail(new SessionProxy.ProxyError({ message: `Proxy profile "${id}" is not configured` }))
    state.resolved.push(id)
    return Effect.succeed({
      id,
      url: "http://127.0.0.1:18080",
      display: "http://127.0.0.1:18080/",
      canonical: "http://127.0.0.1:18080/",
    })
  },
  agent: () => Effect.fail(new SessionProxy.ProxyError({ message: "unused in the fake" })),
  test: () => Effect.fail(new SessionProxy.ProxyError({ message: "unused in the fake" })),
}

const config = Config.testLayer()

const layer = AppNodeBuilder.build(
  LayerNode.group([
    Session.node,
    SessionStore.node,
    SessionModelRequest.node,
    SessionProxy.node,
    ProxyProbe.node,
    Model.node,
    PluginHooks.node,
    Bus.node,
    Database.node,
    FSUtil.node,
    Global.node,
    InstructionBuiltIns.node,
    InstructionDiscovery.node,
  ]),
  [
    Global.node.replace(tempGlobalLayer),
    Location.node.replace(locationLayer),
    Config.node.replace(config),
    Flag.node.replace(Flag.testLayer([], { app: { channel: "local" } })),
    Project.node.replace(globalProjectNode),
    SessionExecution.node.replace(SessionExecution.noopLayer),
    SessionModelTransport.node.replace(transport),
    SessionRunnerModel.node.replace(runner),
    Plugin.node.replace(plugins),
    ModelsDev.node.replace(ModelsDev.configured({ fetch: false, snapshot: false })),
    offlineModels,
    aiClient.replace(
      TestAI.layer({
        generate: (request) =>
          Effect.gen(function* () {
            state.requests.push({
              sessionID: request.http?.headers?.["x-opencode-session-id"],
              headers: request.http?.headers,
            })
            return yield* state.generate(request)
          }),
      }),
    ),
    InstructionBuiltIns.node.replace(Layer.mock(InstructionBuiltIns.Service, { load: emptyInstructions })),
    InstructionDiscovery.node.replace(
      Layer.mock(InstructionDiscovery.Service, {
        project: true,
        global: true,
        claude: true,
        load: emptyInstructions,
      }),
    ),
    Model.node.replace(
      Layer.succeed(Model.Service, {
        transform: () => Effect.die("unused in the fake"),
        reload: () => Effect.void,
        get: () => Effect.succeed(undefined),
        all: () => Effect.succeed(state.catalog),
        available: () => Effect.succeed(state.catalog),
        default: () => Effect.succeed(state.catalog[0]),
        small: () => Effect.succeed(undefined),
      }),
    ),
    SessionProxy.node.replace(Layer.succeed(SessionProxy.Service, proxy)),
  ],
).pipe(Layer.provideMerge(config))

const it = testEffect(layer)

function okResponse() {
  return {
    message: new AssistantMessage({ role: "assistant", content: [{ type: "text", text: "OK" }] }),
    usage: new Usage({ inputTokens: 1, outputTokens: 1, nonCachedInputTokens: 1 }),
    finish: { reason: "stop" as const },
  }
}

const freeLimit = () =>
  new AIError({
    reason: new AIError.QuotaExceeded({
      message: "Free usage limit reached",
      body: JSON.stringify({ type: "error", error: { type: "FreeUsageLimitError", message: "limit" } }),
      http: { url: "https://opencode.ai/inference/openai/v1/chat/completions", status: 429, headers: {} },
    }),
  })

const network = () =>
  new AIError({
    reason: new AIError.Network({ message: "Connection reset", transport: "http", operation: "read" }),
  })

const probe = (profile?: string) =>
  Effect.gen(function* () {
    const service = yield* ProxyProbe.Service
    return yield* service.probe(profile)
  })

const reset = Effect.sync(() => {
  state.generate = () => Effect.succeed(okResponse())
  state.catalog = [freeModel("opencode", "big-pickle")]
  state.resolved = []
  state.proxyFail = undefined
  state.requests = []
})

it.effect("sends one native request through a fresh temporary session and removes it", () =>
  Effect.gen(function* () {
    yield* reset
    const bus = yield* Bus.Service
    const created: Array<{ readonly sessionID: string; readonly slug: string }> = []
    const deleted: string[] = []
    const listener = yield* bus.listen((event) => {
      const data = event.data as { readonly sessionID: string; readonly slug: string }
      if (event.type === "session.created") created.push({ sessionID: data.sessionID, slug: data.slug })
      if (event.type === "session.deleted") deleted.push(data.sessionID)
      return Effect.void
    })
    const result = yield* probe()
    yield* listener
    expect(result).toMatchObject({ ok: true, verdict: "free" })
    expect(result.timings?.totalMs).toBeGreaterThanOrEqual(0)
    expect(state.requests).toHaveLength(1)
    expect(created).toHaveLength(1)
    expect(created[0]?.sessionID).toBe(state.requests[0]!.sessionID ?? "")
    expect(created[0]?.slug).toMatch(/^[a-z]+-[a-z]+$/)
    expect(deleted).toEqual([created[0]?.sessionID])
  }),
)

it.effect("creates a new session with fresh identity and metadata for every probe", () =>
  Effect.gen(function* () {
    yield* reset
    const bus = yield* Bus.Service
    const created: Array<{ readonly sessionID: string; readonly slug: string; readonly metadata?: unknown }> = []
    const listener = yield* bus.listen((event) => {
      if (event.type === "session.created") {
        const data = event.data as { readonly sessionID: string; readonly slug: string; readonly metadata?: unknown }
        created.push({ sessionID: data.sessionID, slug: data.slug, metadata: data.metadata })
      }
      return Effect.void
    })
    const first = yield* probe("psiphon-http")
    const second = yield* probe("psiphon-http")
    yield* listener
    expect(first).toMatchObject({ profile: "psiphon-http", ok: true, verdict: "free" })
    expect(second).toMatchObject({ profile: "psiphon-http", ok: true, verdict: "free" })
    // The probe validates the profile before creating a session, and request preparation resolves it again.
    expect(state.resolved.length).toBeGreaterThanOrEqual(2)
    expect(state.resolved.every((id) => id === "psiphon-http")).toBe(true)
    expect(created).toHaveLength(2)
    expect(created[0]?.sessionID).not.toBe(created[1]?.sessionID)
    expect(created[0]?.metadata).toEqual({ "opencode-fork.proxyProfile": "psiphon-http" })
    expect(state.requests).toHaveLength(2)
    expect(state.requests[0]?.sessionID).not.toBe(state.requests[1]?.sessionID)
  }),
)

it.effect("classifies a free-limit refusal as quota without retrying", () =>
  Effect.gen(function* () {
    yield* reset
    state.generate = () => Effect.fail(freeLimit())
    const result = yield* probe()
    expect(result).toMatchObject({ ok: true, verdict: "quota", status: 429 })
    expect(result.detail).toContain("free limit")
    expect(state.requests).toHaveLength(1)
  }),
)

it.effect("reports a network failure as an error and never sends a duplicate request", () =>
  Effect.gen(function* () {
    yield* reset
    state.generate = () => Effect.fail(network())
    const result = yield* probe()
    expect(result).toMatchObject({ ok: false, verdict: "error" })
    expect(result.error).toContain("Connection reset")
    expect(state.requests).toHaveLength(1)
  }),
)

it.effect("reports an error when no free OpenCode model is available", () =>
  Effect.gen(function* () {
    yield* reset
    state.catalog = []
    const result = yield* probe()
    expect(result).toMatchObject({ ok: false, verdict: "error", error: "No free OpenCode model is available" })
    expect(state.requests).toHaveLength(0)
  }),
)

it.effect("fails closed for an unknown profile before creating a session", () =>
  Effect.gen(function* () {
    yield* reset
    state.proxyFail = "missing"
    const bus = yield* Bus.Service
    let created = 0
    const listener = yield* bus.listen((event) => {
      if (event.type === "session.created") created++
      return Effect.void
    })
    const exit = yield* probe("missing").pipe(Effect.exit)
    yield* listener
    expect(exit._tag).toBe("Failure")
    expect(created).toBe(0)
    expect(state.requests).toHaveLength(0)
  }),
)
