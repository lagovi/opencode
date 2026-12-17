import { createResource, createSignal, For, onCleanup, Show } from "solid-js"
import { useClient } from "../context/client"
import { useData } from "../context/data"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout } from "../ui/dialog"
import { useToast } from "../ui/toast"
import { Locale } from "../util/locale"
import { TokenUsage } from "@opencode/schema/token-usage"
import type { Context } from "@opencode/plugin/tui/context"

export const UsageResetMetadataKey = "opencode-fork.usageResetAt"

export function createSessionStats(sessionID: () => string | undefined, context: Pick<Context, "client" | "data">) {
  const client = context.client
  const data = context.data
  const [stats, { refetch }] = createResource(sessionID, async (id) => {
    const current = data.session.get(id) ?? (await data.session.sync(id), data.session.get(id))
    if (!current) throw new Error("Session not found")
    const reset = current.metadata?.[UsageResetMetadataKey]
    const from = Math.max(current.time.created, typeof reset === "number" && Number.isFinite(reset) ? reset : 0)
    return client.experimental.session.usage({ sessionID: id, from })
  })
  const refresh = (event: { data: { sessionID: string } }) => {
    if (event.data.sessionID !== sessionID()) return
    void refetch()
  }
  onCleanup(data.on("session.step.started", refresh))
  onCleanup(data.on("session.usage.updated", refresh))
  onCleanup(data.on("session.metadata.updated", refresh))

  return {
    stats,
    reset: async () => {
      const id = sessionID()
      const current = id ? data.session.get(id) : undefined
      if (!id || !current) throw new Error("Session not found")
      await client.session.update({
        sessionID: id,
        metadata: { ...current.metadata, [UsageResetMetadataKey]: Date.now() },
      })
      data.session.invalidate(id)
      await data.session.sync(id)
      return refetch()
    },
  }
}

export function DialogSessionStats(props: { sessionID: string }) {
  const theme = useTheme()
  const toast = useToast()
  const client = useClient()
  const data = useData()
  const usage = createSessionStats(() => props.sessionID, { client: client.api, data })
  const [resetting, setResetting] = createSignal(false)
  const entries = () => {
    const stats = usage.stats()
    if (!stats) return []
    return [
      { label: "Requests", value: Locale.number(stats.requests) },
      { label: "Input", value: Locale.number(stats.tokens.input) },
      { label: "Output", value: Locale.number(stats.tokens.output) },
      { label: "Reasoning", value: Locale.number(stats.tokens.reasoning) },
      { label: "Cache read", value: Locale.number(stats.tokens.cache.read) },
      { label: "Cache write", value: Locale.number(stats.tokens.cache.write) },
      { label: "Total tokens", value: Locale.number(TokenUsage.total(stats.tokens)) },
    ]
  }
  const reset = () => {
    if (resetting()) return
    setResetting(true)
    void usage
      .reset()
      .then(() => toast.show({ message: "Session usage counters reset", variant: "success" }))
      .catch(toast.error)
      .finally(() => setResetting(false))
  }
  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [{ bind: "r", title: "Reset session usage", group: "Dialog", run: reset }],
  }))

  return (
    <DialogLayout
      header={
        <DialogHeader
          title="Session usage"
          description={usage.stats() ? `Counting since ${Locale.datetime(usage.stats()!.since)}` : undefined}
        />
      }
      footer={{
        actions: {
          primary: [
            {
              title: resetting() ? "resetting…" : "reset counters",
              key: "r",
              disabled: resetting() || usage.stats.loading,
              onTrigger: reset,
            },
          ],
        },
      }}
    >
      <Show
        when={!usage.stats.error}
        fallback={<text fg={theme.text.feedback.error.base}>Failed to load session usage.</text>}
      >
        <Show when={entries().length > 0} fallback={<text fg={theme.text.muted}>Loading…</text>}>
          <For each={entries()}>
            {(entry) => (
              <box flexDirection="row" gap={1}>
                <text flexShrink={0} fg={theme.text.muted}>
                  {entry.label.padEnd(12)}
                </text>
                <text fg={theme.text.base}>{entry.value}</text>
              </box>
            )}
          </For>
        </Show>
      </Show>
    </DialogLayout>
  )
}
