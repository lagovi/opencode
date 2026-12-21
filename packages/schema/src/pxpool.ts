export * as Pxpool from "./pxpool.js"

import { Schema } from "effect"
import { optional } from "./schema.js"

/** Profile id prefix for PXPool-managed accesses stored in session proxy metadata. */
export const ProfilePrefix = "pxpool:"

export const profileId = (accessId: string) => `${ProfilePrefix}${accessId}`
export const isProfileId = (id: string) => id.startsWith(ProfilePrefix)
export const accessIdFromProfile = (id: string) => id.slice(ProfilePrefix.length)

export interface Constraints extends Schema.Schema.Type<typeof Constraints> {}
export const Constraints = Schema.Struct({
  mixedPort: Schema.Boolean,
  sharedTunnel: Schema.Boolean,
  standardAccessOnly: Schema.Boolean,
  automaticSelection: Schema.Boolean,
}).annotate({ identifier: "Pxpool.Constraints" })

export interface Instance extends Schema.Schema.Type<typeof Instance> {}
export const Instance = Schema.Struct({
  id: Schema.String,
  alive: Schema.Boolean,
  httpPort: optional(Schema.Finite),
  socksPort: optional(Schema.Finite),
  owner: optional(Schema.String),
}).annotate({ identifier: "Pxpool.Instance" })

export interface Server extends Schema.Schema.Type<typeof Server> {}
export const Server = Schema.Struct({
  id: Schema.String,
  family: Schema.String,
  channel: optional(Schema.String),
  server: optional(Schema.String),
  countryCode: optional(Schema.String),
  countryName: optional(Schema.String),
  exitIp: optional(Schema.String),
  exitIps: Schema.Array(Schema.String),
  summaryVerdict: optional(Schema.String),
  summaryCheckedAt: optional(Schema.String),
  opencodeVerdict: optional(Schema.String),
  opencodeCheckedAt: optional(Schema.String),
  /** Last local OpenCode probe result for this access. */
  probeVerdict: optional(Schema.String),
  probeAt: optional(Schema.Finite),
  probeError: optional(Schema.String),
  /** True when a live instance exists or a recent local probe succeeded. */
  verified: optional(Schema.Boolean),
  /** True when a recent local probe or tunnel start failed and no live instance exists. */
  dead: optional(Schema.Boolean),
  fraudScore: optional(Schema.Finite),
  latencyMs: optional(Schema.Finite),
  state: optional(Schema.String),
  canEnable: Schema.Boolean,
  canCheck: Schema.Boolean,
  constraints: optional(Constraints),
  instances: Schema.Array(Instance),
}).annotate({ identifier: "Pxpool.Server" })

export interface Catalog extends Schema.Schema.Type<typeof Catalog> {}
export const Catalog = Schema.Struct({
  generatedAt: Schema.String,
  warnings: Schema.Record(Schema.String, Schema.String),
  stale: Schema.Record(Schema.String, Schema.Boolean),
  servers: Schema.Array(Server),
}).annotate({ identifier: "Pxpool.Catalog" })

export const LeaseStatus = Schema.Literals(["starting", "active", "failed", "releasing", "released"]).annotate({
  identifier: "Pxpool.LeaseStatus",
})
export type LeaseStatus = typeof LeaseStatus.Type

export const Transport = Schema.Literals(["http", "socks5"]).annotate({ identifier: "Pxpool.Transport" })
export type Transport = typeof Transport.Type

export interface Lease extends Schema.Schema.Type<typeof Lease> {}
export const Lease = Schema.Struct({
  id: Schema.String,
  profileId: Schema.String,
  accessId: Schema.String,
  instanceId: optional(Schema.String),
  owned: Schema.Boolean,
  ephemeral: optional(Schema.Boolean),
  cancelRequested: optional(Schema.Boolean),
  status: LeaseStatus,
  transport: optional(Transport),
  httpUrl: optional(Schema.String),
  socksUrl: optional(Schema.String),
  httpPort: optional(Schema.Finite),
  socksPort: optional(Schema.Finite),
  exitIp: optional(Schema.String),
  exitIps: Schema.Array(Schema.String),
  pendingJobUrl: optional(Schema.String),
  error: optional(Schema.String),
  sessionIDs: Schema.Array(Schema.String),
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
}).annotate({ identifier: "Pxpool.Lease" })

export const EnableInput = Schema.Struct({
  mode: optional(Schema.Literals(["opencode", "access"])),
  accessId: optional(Schema.String),
  sessionID: optional(Schema.String),
  transport: optional(Transport),
  ephemeral: optional(Schema.Boolean),
  /** Access ids the caller already found dead; `mode: "opencode"` skips them. */
  exclude: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "Pxpool.EnableInput" })
export type EnableInput = typeof EnableInput.Type

export const ReleaseInput = Schema.Struct({
  leaseID: optional(Schema.String),
  profileId: optional(Schema.String),
  sessionID: optional(Schema.String),
  force: optional(Schema.Boolean),
}).annotate({ identifier: "Pxpool.ReleaseInput" })
export type ReleaseInput = typeof ReleaseInput.Type

export const ProbeInput = Schema.Struct({
  accessId: Schema.String,
  /** Profile to probe; defaults to `pxpool:<accessId>`. */
  profile: optional(Schema.String),
}).annotate({ identifier: "Pxpool.ProbeInput" })
export type ProbeInput = typeof ProbeInput.Type
