import { SessionPxpool } from "@opencode/core/session/pxpool"
import { ConflictError, InvalidRequestError, ServiceUnavailableError } from "@opencode/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

const mapError = (error: SessionPxpool.PxpoolError) => {
  if (error.code === "conflict") return new ConflictError({ message: error.message })
  if (error.code === "unavailable") return new ServiceUnavailableError({ message: error.message, service: "pxpool" })
  return new InvalidRequestError({ message: error.message })
}

export const PxpoolHandler = HttpApiBuilder.group(Api, "server.pxpool", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle(
        "pxpool.catalog",
        Effect.fn("server.pxpool.catalog")(function* (ctx) {
          const pxpool = yield* SessionPxpool.Service
          return yield* response(pxpool.catalog(ctx.query.refresh === "1").pipe(Effect.mapError(mapError)))
        }),
      )
      .handle(
        "pxpool.leases",
        Effect.fn("server.pxpool.leases")(function* () {
          const pxpool = yield* SessionPxpool.Service
          return yield* response(pxpool.leases().pipe(Effect.mapError(mapError)))
        }),
      )
      .handle(
        "pxpool.lease",
        Effect.fn("server.pxpool.lease")(function* (ctx) {
          const pxpool = yield* SessionPxpool.Service
          return yield* response(pxpool.lease(ctx.params.leaseID).pipe(Effect.mapError(mapError)))
        }),
      )
      .handle(
        "pxpool.enable",
        Effect.fn("server.pxpool.enable")(function* (ctx) {
          const pxpool = yield* SessionPxpool.Service
          return yield* response(pxpool.enable(ctx.payload).pipe(Effect.mapError(mapError)))
        }),
      )
      .handle(
        "pxpool.release",
        Effect.fn("server.pxpool.release")(function* (ctx) {
          const pxpool = yield* SessionPxpool.Service
          return yield* response(
            pxpool.release({ ...ctx.payload, leaseID: ctx.params.leaseID }).pipe(
              Effect.mapError(mapError),
              Effect.flatMap((leases) =>
                leases[0]
                  ? Effect.succeed(leases[0])
                  : Effect.fail(
                      new InvalidRequestError({
                        message: `PXPool lease "${ctx.params.leaseID}" was not found`,
                        field: "leaseID",
                      }),
                    ),
              ),
            ),
          )
        }),
      )
  }),
)
