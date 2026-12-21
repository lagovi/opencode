import { expect, test } from "bun:test"
import { proxyTestLabel, proxyTestVerdict, type ProxyTestState } from "../src/component/proxy-test-state"

const at = new Date(2026, 11, 21, 1, 30, 0).getTime()
const resetAt = new Date(2026, 11, 21, 3, 0, 0).getTime()

test("a quota verdict becomes available after the local 03:00 reset", () => {
  const state: ProxyTestState = { verdict: "quota", at }
  expect(proxyTestVerdict(state, resetAt - 1)).toBe("quota")
  expect(proxyTestLabel(state, resetAt - 1)).toBe("quota exhausted")
  expect(proxyTestLabel(state, resetAt)).toBe("quota available")
  expect(proxyTestVerdict(state, resetAt)).toBe("free")
})

test("error and free verdicts are unaffected by the reset", () => {
  expect(proxyTestVerdict({ verdict: "error", at }, resetAt + 1)).toBe("error")
  expect(proxyTestVerdict({ verdict: "free", at }, resetAt + 1)).toBe("free")
})

test("an explicit quotaResetAt overrides the derived reset time", () => {
  const state: ProxyTestState = { verdict: "quota", at, quotaResetAt: at + 60_000 }
  expect(proxyTestVerdict(state, at + 59_999)).toBe("quota")
  expect(proxyTestVerdict(state, at + 60_000)).toBe("free")
})
