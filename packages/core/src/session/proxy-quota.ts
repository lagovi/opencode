export * as ProxyQuota from "./proxy-quota.js"

/** Local hour at which the OpenCode free-model quota is treated as reset. */
export const RESET_HOUR = 3

export type Verdict = "free" | "quota" | "error"

/** The next local `03:00` strictly after `at`. */
export function nextResetAt(at: number): number {
  const next = new Date(at)
  next.setHours(RESET_HOUR, 0, 0, 0)
  if (next.getTime() <= at) next.setDate(next.getDate() + 1)
  return next.getTime()
}

/**
 * Effective verdict for a stored probe result. A `quota` verdict stops applying at its local reset time
 * and the access is treated as available again (`free`); `error` verdicts are unaffected.
 */
export function effectiveVerdict(
  verdict: Verdict,
  input: { readonly at: number; readonly quotaResetAt?: number },
  now = Date.now(),
): Verdict {
  if (verdict !== "quota") return verdict
  const resetAt = input.quotaResetAt ?? nextResetAt(input.at)
  return now >= resetAt ? "free" : verdict
}

/** Local clock time of a reset, formatted as `HH:MM`. */
export function formatResetTime(at: number): string {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}
