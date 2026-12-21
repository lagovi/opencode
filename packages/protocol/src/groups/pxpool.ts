import { Location } from "@opencode/schema/location"
import { Proxy } from "@opencode/schema/proxy"
import { Pxpool } from "@opencode/schema/pxpool"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ConflictError, InvalidRequestError, ServiceUnavailableError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

const errors = [InvalidRequestError, ConflictError, ServiceUnavailableError] as const

const annotations = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.pxpool.${identifier}`,
    summary,
    description: `${description} Experimental: may change without compatibility guarantees.`,
  })

export const PxpoolGroup = HttpApiGroup.make("server.pxpool")
  .add(
    HttpApiEndpoint.get("pxpool.catalog", "/api/experimental/pxpool/catalog", {
      query: Schema.Struct({
        ...LocationQuery.fields,
        refresh: Schema.optional(Schema.Literals(["0", "1"])),
      }),
      success: Location.response(Pxpool.Catalog),
      error: errors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        annotations(
          "catalog",
          "List PXPool accesses",
          "Return a compact PXPool catalog with checks, constraints, and active instances for proxy selection.",
        ),
      ),
  )
  .add(
    HttpApiEndpoint.post("pxpool.probe", "/api/experimental/pxpool/probes", {
      query: LocationQuery,
      payload: Pxpool.ProbeInput,
      success: Location.response(Proxy.TestResult),
      error: errors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        annotations(
          "probe",
          "Record a PXPool probe",
          "Probe a PXPool access through OpenCode and remember the result so dead accesses are hidden from the catalog.",
        ),
      ),
  )
  .add(
    HttpApiEndpoint.get("pxpool.leases", "/api/experimental/pxpool/leases", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Pxpool.Lease)),
      error: errors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        annotations(
          "leases",
          "List PXPool leases",
          "Return proxy leases started by this OpenCode server, including their local ports and status.",
        ),
      ),
  )
  .add(
    HttpApiEndpoint.get("pxpool.lease", "/api/experimental/pxpool/leases/:leaseID", {
      params: { leaseID: Schema.String },
      query: LocationQuery,
      success: Location.response(Pxpool.Lease),
      error: errors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotations("lease", "Get PXPool lease", "Return one PXPool lease and its current status.")),
  )
  .add(
    HttpApiEndpoint.post("pxpool.enable", "/api/experimental/pxpool/leases", {
      query: LocationQuery,
      payload: Pxpool.EnableInput,
      success: Location.response(Pxpool.Lease),
      error: errors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        annotations(
          "enable",
          "Enable PXPool access",
          "Start a PXPool lease for an access or for the best access whose OpenCode check passed. Returns immediately; poll the lease until it is active.",
        ),
      ),
  )
  .add(
    HttpApiEndpoint.post("pxpool.release", "/api/experimental/pxpool/leases/:leaseID/release", {
      params: { leaseID: Schema.String },
      query: LocationQuery,
      payload: Schema.Struct({}),
      success: Location.response(Pxpool.Lease),
      error: errors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        annotations(
          "release",
          "Release PXPool lease",
          "Stop a PXPool lease and disable its instance when this server created it.",
        ),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "pxpool",
      description: "Experimental PXPool proxy access routes.",
    }),
  )
