import { Location } from "@opencode/schema/location"
import { Proxy } from "@opencode/schema/proxy"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { InvalidRequestError, ServiceUnavailableError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

export const ProxyGroup = HttpApiGroup.make("server.proxy")
  .add(
    HttpApiEndpoint.get("proxy.list", "/api/experimental/proxy", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Proxy.Profile)),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.proxy.list",
          summary: "List proxy profiles",
          description:
            "Return configured outbound proxy profiles with URL credentials removed. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("proxy.test", "/api/experimental/proxy/test", {
      query: LocationQuery,
      payload: Proxy.TestInput,
      success: Location.response(Proxy.TestResult),
      error: [InvalidRequestError, ServiceUnavailableError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.proxy.test",
          summary: "Test a proxy profile",
          description:
            "Send one probe request to the OpenCode inference endpoint through a configured profile, or directly when no profile is given, and return whether it answered. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "proxy",
      description: "Location-scoped proxy profile routes.",
    }),
  )
