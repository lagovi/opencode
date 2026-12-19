import { Location } from "@opencode/schema/location"
import { Proxy } from "@opencode/schema/proxy"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ServiceUnavailableError } from "../errors.js"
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
  .annotateMerge(
    OpenApi.annotations({
      title: "proxy",
      description: "Location-scoped proxy profile routes.",
    }),
  )
