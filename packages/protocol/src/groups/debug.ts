import { Location } from "@opencode/schema/location"
import { Session } from "@opencode/schema/session"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { InvalidRequestError, SessionNotFoundError, UnknownError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

const SessionSlug = Schema.Struct({
  data: Schema.Struct({ slug: Schema.String }),
})

export const DebugGroup = HttpApiGroup.make("server.debug")
  .add(
    HttpApiEndpoint.get("debug.session.slug", "/api/experimental/debug/session/:sessionID/slug", {
      params: { sessionID: Session.ID },
      success: SessionSlug,
      error: SessionNotFoundError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.debug.session.slug",
        summary: "Get session slug",
        description:
          "Read the generated internal slug for a session. Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("debug.session.regenerateSlug", "/api/experimental/debug/session/:sessionID/slug/regenerate", {
      params: { sessionID: Session.ID },
      success: SessionSlug,
      error: SessionNotFoundError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.debug.session.regenerateSlug",
        summary: "Regenerate session slug",
        description:
          "Generate and persist a fresh adjective-noun slug with the new-session generator, keeping the session ID and history unchanged. Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("debug.heapDump", "/api/debug/heap-dump", {
      query: Schema.Struct({
        directory: Schema.String.pipe(
          Schema.optional,
          Schema.annotate({
            description:
              "Absolute server-local directory to write the snapshot into, created when missing. Defaults to the server's log directory.",
          }),
        ),
      }),
      success: Schema.Struct({
        path: Schema.String,
        pid: Schema.Int,
        memory: Schema.Struct({
          rss: Schema.Number,
          heapTotal: Schema.Number,
          heapUsed: Schema.Number,
          external: Schema.Number,
          arrayBuffers: Schema.Number,
        }).annotate({
          description:
            "The server process's memory in bytes, read just before the snapshot (Node's process.memoryUsage()). rss covers native memory the snapshot cannot show.",
        }),
      }),
      error: [InvalidRequestError, UnknownError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "debug.heapDump",
        summary: "Write a heap snapshot",
        description:
          "Write a JavaScript heap snapshot of the server process into its log directory, or the requested directory, and return the server-local path once the file is complete. Pauses the server while the heap serializes and can temporarily increase its memory use. The snapshot can contain credentials, prompts, and file contents.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("debug.location", "/api/debug/location", {
      success: Schema.Array(Location.PublicRef),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "debug.location.list",
        summary: "List loaded locations",
        description: "List locations currently loaded by the server.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.delete("debug.location.evict", "/api/debug/location", {
      query: LocationQuery,
      success: HttpApiSchema.NoContent,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "debug.location.evict",
          summary: "Evict a loaded location",
          description: "Dispose the requested location's cached services so its next use boots them fresh.",
        }),
      ),
  )
  .annotateMerge(OpenApi.annotations({ title: "debug" }))
