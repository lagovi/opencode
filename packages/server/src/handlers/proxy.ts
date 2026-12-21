import { SessionProxy } from "@opencode/core/session/proxy"
import { ProxyProbe } from "@opencode/core/session/proxy-probe"
import { InvalidRequestError, ServiceUnavailableError } from "@opencode/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

export const ProxyHandler = HttpApiBuilder.group(Api, "server.proxy", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle(
        "proxy.list",
        Effect.fn("server.proxy.list")(function* () {
          const proxy = yield* SessionProxy.Service
          return yield* response(
            proxy
              .list()
              .pipe(
                Effect.mapError((error) => new ServiceUnavailableError({ message: error.message, service: "proxy" })),
              ),
          )
        }),
      )
      .handle(
        "proxy.test",
        Effect.fn("server.proxy.test")(function* (ctx) {
          const probe = yield* ProxyProbe.Service
          return yield* response(
            probe
              .probe(ctx.payload.profile)
              .pipe(
                Effect.mapError((error) =>
                  error.message.includes("is not configured") || error.message.includes("is not enabled")
                    ? new InvalidRequestError({ message: error.message, field: "profile" })
                    : new ServiceUnavailableError({ message: error.message, service: "proxy" }),
                ),
              ),
          )
        }),
      )
  }),
)
