import { TextAttributes } from "@opentui/core"
import type { ProxyTestVerdict } from "@opencode/client"
import { useStorage } from "../context/storage"
import { useTheme } from "../context/theme"

/** Last probe result per profile or PXPool access, persisted in the TUI storage. */
export type ProxyTestState = {
  verdict: ProxyTestVerdict
  latencyMs?: number
  detail?: string
  at: number
}

type ProxyTestStore = { results: Record<string, ProxyTestState> }

export const PROXY_TEST_MARKERS: Record<ProxyTestVerdict, { letter: string; label: string }> = {
  free: { letter: "F", label: "quota available" },
  quota: { letter: "Q", label: "quota exhausted" },
  error: { letter: "E", label: "error" },
}

export function useProxyTests() {
  return useStorage().store<ProxyTestStore>("proxy-tests", { initial: { results: {} } })
}

export function proxyTestColor(theme: ReturnType<typeof useTheme>, verdict: ProxyTestVerdict) {
  if (verdict === "free") return theme.text.feedback.success.base
  if (verdict === "quota") return theme.text.feedback.warning.base
  return theme.text.feedback.error.base
}

/** Colored single-letter marker for the last probe result of a profile/access. */
export function proxyTestMarker(theme: ReturnType<typeof useTheme>, result: ProxyTestState | undefined) {
  if (!result) return undefined
  const color = proxyTestColor(theme, result.verdict)
  const letter = PROXY_TEST_MARKERS[result.verdict].letter
  return () => (
    <text fg={color} attributes={TextAttributes.BOLD}>
      {letter}
    </text>
  )
}
