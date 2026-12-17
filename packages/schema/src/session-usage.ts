export * as SessionUsage from "./session-usage.js"

import { Schema } from "effect"
import { DateTimeUtcFromMillis, NonNegativeInt } from "./schema.js"
import { TokenUsage } from "./token-usage.js"

export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  since: DateTimeUtcFromMillis,
  requests: NonNegativeInt,
  tokens: TokenUsage.Info,
}).annotate({ identifier: "SessionUsage.Info" })
