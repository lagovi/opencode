import { describe, expect, test } from "bun:test"
import { ProxyQuota } from "../src/session/proxy-quota.js"

describe("ProxyQuota", () => {
  test("computes the next local 03:00 reset", () => {
    const before = new Date(2026, 11, 21, 1, 30, 0).getTime()
    const after = new Date(2026, 11, 21, 3, 0, 0).getTime()
    const noon = new Date(2026, 11, 21, 11, 0, 0).getTime()
    expect(ProxyQuota.nextResetAt(before)).toBe(after)
    expect(ProxyQuota.nextResetAt(noon)).toBe(new Date(2026, 11, 22, 3, 0, 0).getTime())
    // Exactly at 03:00 the reset belongs to the next day.
    expect(ProxyQuota.nextResetAt(after)).toBe(new Date(2026, 11, 22, 3, 0, 0).getTime())
  })

  test("treats a quota verdict as available after its local reset", () => {
    const at = new Date(2026, 11, 21, 1, 30, 0).getTime()
    const resetAt = ProxyQuota.nextResetAt(at)
    expect(ProxyQuota.effectiveVerdict("quota", { at }, resetAt - 1)).toBe("quota")
    expect(ProxyQuota.effectiveVerdict("quota", { at }, resetAt)).toBe("free")
    expect(ProxyQuota.effectiveVerdict("error", { at }, resetAt + 1)).toBe("error")
    expect(ProxyQuota.effectiveVerdict("free", { at }, resetAt + 1)).toBe("free")
  })

  test("honors an explicit quotaResetAt", () => {
    const at = new Date(2026, 11, 21, 1, 30, 0).getTime()
    const explicit = at + 60_000
    expect(ProxyQuota.effectiveVerdict("quota", { at, quotaResetAt: explicit }, explicit - 1)).toBe("quota")
    expect(ProxyQuota.effectiveVerdict("quota", { at, quotaResetAt: explicit }, explicit)).toBe("free")
  })
})
