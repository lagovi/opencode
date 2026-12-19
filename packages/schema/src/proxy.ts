export * as Proxy from "./proxy.js"

import { Schema } from "effect"

/** Session metadata key that stores the selected proxy profile identifier. */
export const MetadataKey = "opencode-fork.proxyProfile"

/** One configured proxy profile, with URL userinfo removed for client display. */
export interface Profile extends Schema.Schema.Type<typeof Profile> {}
export const Profile = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
}).annotate({ identifier: "Proxy.Profile" })
