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

/**
 * Probe classification: `free` means the proxy reached OpenCode and the free quota answered,
 * `quota` means the proxy reached OpenCode but the free daily limit is exhausted, and `error`
 * means the probe failed.
 */
export const TestVerdict = Schema.Literals(["free", "quota", "error"]).annotate({
  identifier: "Proxy.TestVerdict",
})
export type TestVerdict = typeof TestVerdict.Type

/** Request for a live proxy probe. Omitting `profile` probes the direct connection. */
export interface TestInput extends Schema.Schema.Type<typeof TestInput> {}
export const TestInput = Schema.Struct({
  profile: optional(Schema.String),
}).annotate({ identifier: "Proxy.TestInput" })

/** Stage timings measured by one probe, in milliseconds. */
export interface TestTimings extends Schema.Schema.Type<typeof TestTimings> {}
export const TestTimings = Schema.Struct({
  resolveMs: Schema.Finite,
  requestMs: Schema.Finite,
  totalMs: Schema.Finite,
}).annotate({ identifier: "Proxy.TestTimings" })

/** Outcome of one probe through a profile or the direct connection. */
export interface TestResult extends Schema.Schema.Type<typeof TestResult> {}
export const TestResult = Schema.Struct({
  profile: optional(Schema.String),
  ok: Schema.Boolean,
  verdict: TestVerdict,
  status: optional(Schema.Finite),
  latencyMs: Schema.Finite,
  detail: optional(Schema.String),
  error: optional(Schema.String),
  timings: optional(TestTimings),
}).annotate({ identifier: "Proxy.TestResult" })
