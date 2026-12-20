import { describe, expect } from "bun:test"
import { AIError, SystemPart } from "@opencode/ai/effect"
import { ChatCompletions } from "@opencode/ai/apis"
import { SessionModelRequest } from "@opencode/core/session/model-request"
import { SessionModelTransport } from "@opencode/core/session/model-transport"
import { SessionProxy } from "@opencode/core/session/proxy"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { Agent } from "@opencode/schema/agent"
import { Location } from "@opencode/schema/location"
import { Money } from "@opencode/schema/money"
import { Project } from "@opencode/schema/project"
import { Proxy } from "@opencode/schema/proxy"
import { AbsolutePath } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { Context, DateTime, Effect, Layer } from "effect"
import { languageModel } from "../../ai/test/lib/model"
import { testEffect } from "./lib/effect"
import { PluginTestLayer } from "./plugin/fixture"

const it = testEffect(PluginTestLayer)

const model = SessionRunnerModel.resolved(
  languageModel({
    id: "gpt-5.5",
    provider: "test",
    api: ChatCompletions.with({ baseURL: "https://api.openai.com/v1" }),
  }),
  {
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    cost: [],
    limit: { context: 200_000, output: 32_000 },
  },
)

const session = (metadata?: Session.Info["metadata"]) =>
  Session.Info.make({
    id: Session.ID.make("ses_proxy_model"),
    projectID: Project.ID.global,
    cost: Money.USD.zero,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
    location: Location.Ref.make({ directory: AbsolutePath.make("/project") }),
    ...(metadata === undefined ? {} : { metadata }),
  })

const transport = SessionModelTransport.Service.of({
  context: () => Context.empty(),
  close: () => Effect.void,
  closeAll: Effect.void,
})

const profile = {
  id: "known",
  url: "http://127.0.0.1:18080",
  display: "http://127.0.0.1:18080/",
  canonical: "http://127.0.0.1:18080/",
}

const proxy: SessionProxy.Interface = {
  list: () => Effect.succeed([{ id: profile.id, url: profile.display }]),
  resolve: (id) =>
    id === profile.id
      ? Effect.succeed(profile)
      : Effect.fail(new SessionProxy.ProxyError({ message: `Proxy profile "${id}" is not configured` })),
  agent: () => Effect.fail(new SessionProxy.ProxyError({ message: "unused" })),
  test: () => Effect.fail(new SessionProxy.ProxyError({ message: "unused" })),
}

const requestLayer = SessionModelRequest.layer.pipe(
  Layer.provide(Layer.succeed(SessionProxy.Service, proxy)),
  Layer.provide(Layer.succeed(SessionModelTransport.Service, transport)),
)

const prepare = (metadata: Session.Info["metadata"], fetch?: typeof globalThis.fetch) =>
  Effect.gen(function* () {
    const requests = yield* SessionModelRequest.Service
    return yield* requests.primary({
      session: session(metadata),
      agent: Agent.ID.make("build"),
      model: fetch === undefined ? model : { ...model, fetch },
      system: [SystemPart.make("system")],
      messages: [],
    })
  }).pipe(Effect.provide(requestLayer))

describe("SessionModelRequest proxy selection", () => {
  it.effect("leaves requests unchanged without a proxy profile", () =>
    Effect.gen(function* () {
      const prepared = yield* prepare(undefined)
      expect(prepared.options.http).toBeUndefined()
    }),
  )

  it.effect("fails closed for an unknown profile before any network request", () =>
    Effect.gen(function* () {
      const result = yield* prepare({ [Proxy.MetadataKey]: "missing" }).pipe(Effect.exit)
      expect(result._tag).toBe("Failure")
      if (result._tag === "Failure") {
        const error = result.cause.reasons.find((reason) => reason._tag === "Fail")
        expect(error?.error).toBeInstanceOf(AIError)
      }
    }),
  )

  it.effect("fails closed for malformed metadata and custom provider fetch", () =>
    Effect.gen(function* () {
      const malformed = yield* prepare({ [Proxy.MetadataKey]: 42 }).pipe(Effect.exit)
      expect(malformed._tag).toBe("Failure")
      const customFetch = yield* prepare(
        { [Proxy.MetadataKey]: "known" },
        Object.assign(() => Promise.reject(new Error("unused")), { preconnect: () => {} }),
      ).pipe(Effect.exit)
      expect(customFetch._tag).toBe("Failure")
    }),
  )

  it.effect("provides proxy middleware for a configured profile and drops websocket options", () =>
    Effect.gen(function* () {
      const requests = yield* SessionModelRequest.Service
      const prepared = yield* requests.primary({
        session: session({ [Proxy.MetadataKey]: "known" }),
        agent: Agent.ID.make("build"),
        model,
        system: [SystemPart.make("system")],
        messages: [],
        webSocket: "session",
      })
      expect(prepared.options.http).toBeDefined()
      expect(prepared.options.webSocket).toBeUndefined()
    }).pipe(Effect.provide(requestLayer)),
  )
})
