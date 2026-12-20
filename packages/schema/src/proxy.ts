export * as Proxy from "./proxy.js"

import { Schema } from "effect"
import { optional } from "./schema.js"

/** Session metadata key that stores the selected proxy profile identifier. */
export const MetadataKey = "opencode-fork.proxyProfile"

/** One configured proxy profile, with URL userinfo removed for client display. */
export interface Profile extends Schema.Schema.Type<typeof Profile> {}
export const Profile = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
}).annotate({ identifier: "Proxy.Profile" })

/** Request for a live proxy probe. Omitting `profile` probes the direct connection. */
export interface TestInput extends Schema.Schema.Type<typeof TestInput> {}
export const TestInput = Schema.Struct({
  profile: optional(Schema.String),
}).annotate({ identifier: "Proxy.TestInput" })

/** Outcome of one probe through a profile or the direct connection. */
export interface TestResult extends Schema.Schema.Type<typeof TestResult> {}
export const TestResult = Schema.Struct({
  profile: optional(Schema.String),
  ok: Schema.Boolean,
  status: optional(Schema.Finite),
  latencyMs: Schema.Finite,
  detail: optional(Schema.String),
  error: optional(Schema.String),
}).annotate({ identifier: "Proxy.TestResult" })
