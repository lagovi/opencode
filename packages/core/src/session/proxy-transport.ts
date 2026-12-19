export * as SessionProxyTransport from "./proxy-transport.js"

import { AI, AIError, ProviderID, type HttpMiddleware } from "@opencode/ai/effect"
import { Effect, Option } from "effect"
import { FetchHttpClient, HttpClient, type HttpClientRequest } from "effect/http"
import type { SessionProxy } from "./proxy.js"

/**
 * Sends a provider request through the selected profile's Undici dispatcher and matching fetch,
 * bypassing the default model HTTP client. Existing RequestInit values (Bun timeout, redirect
 * policy) are preserved, and a client certificate is folded into the proxy tunnel handshake.
 */
export const send =
  (
    proxies: SessionProxy.Interface,
    profile: SessionProxy.Resolved,
    provider: string,
    request: HttpClientRequest.HttpClientRequest,
  ) =>
    Effect.gen(function* () {
      const tls = yield* AI.CurrentTls
      const handle = yield* proxies.agent(profile, tls ?? undefined).pipe(
        Effect.mapError(
          (error) =>
            new AIError({
              reason: new AIError.ProviderConfiguration({
                provider: ProviderID.make(provider),
                message: error.message,
              }),
            }),
        ),
      )
      const init = Option.getOrElse(yield* Effect.serviceOption(FetchHttpClient.RequestInit), () => ({})) as RequestInit & {
        timeout?: boolean
      }
      return yield* HttpClient.execute(request).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(FetchHttpClient.Fetch, handle.fetch),
        Effect.provideService(FetchHttpClient.RequestInit, {
          ...init,
          dispatcher: handle.dispatcher,
          // A followed redirect would present a client certificate to whatever host the server names.
          ...(tls ? { redirect: init.redirect === "manual" ? "manual" : "error" } : {}),
        } as RequestInit),
      )
    })

/** Composes the proxy sender with an existing middleware, keeping hook ordering. */
export const middleware = (
  proxies: SessionProxy.Interface,
  profile: SessionProxy.Resolved,
  provider: string,
  inner?: HttpMiddleware,
): HttpMiddleware => {
  const outer: HttpMiddleware = (request) => send(proxies, profile, provider, request)
  return inner === undefined
    ? outer
    : (request, handler) => inner(request, (sent) => outer(sent, handler))
}
