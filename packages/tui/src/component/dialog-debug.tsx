import { createMemo, createResource, createSignal, For } from "solid-js"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { useRoute } from "../context/route"
import { useLocal } from "../context/local"
import { useClient } from "../context/client"
import { useClipboard } from "../context/clipboard"
import { useToast } from "../ui/toast"
import { describeOS, describeTerminal } from "../util/system"
import { useTuiApp } from "../context/runtime"
import { useNewDesigns } from "../config"

export function DialogDebug() {
  const theme = useTheme()
  const dialog = useDialog()
  const route = useRoute()
  const local = useLocal()
  const client = useClient()
  const clipboard = useClipboard()
  const toast = useToast()
  const app = useTuiApp()
  const newDesigns = useNewDesigns()
  const [copied, setCopied] = createSignal(false)
  const [regenerating, setRegenerating] = createSignal(false)

  dialog.setSize("large")

  const sessionID = () => (route.data.type === "session" ? route.data.sessionID : undefined)
  const [slug, { mutate: setSlug }] = createResource(sessionID, async (id) => {
    const response = await client.api.experimental.debug.session.slug({ sessionID: id })
    return response.slug
  })
  const slugValue = () => {
    if (!sessionID()) return "n/a"
    if (slug.error) return "failed to load"
    return slug() ?? "loading…"
  }
  const entries = createMemo(() => {
    const model = local.model.current()
    return [
      { label: "Version", value: `${app.version} (${app.channel})` },
      { label: "Date", value: new Date().toISOString() },
      { label: "OS", value: describeOS() },
      { label: "Terminal", value: describeTerminal() },
      { label: "Session ID", value: sessionID() ?? "n/a" },
      { label: "Session slug", value: slugValue() },
      { label: "Slug format", value: sessionID() ? "<adjective>-<noun>" : "n/a" },
      { label: "Model", value: model ? `${model.providerID}/${model.modelID}` : "n/a" },
    ]
  })

  const copy = () => {
    const text = entries()
      .map((entry) => `${entry.label}: ${entry.value}`)
      .join("\n")
    void clipboard
      .write(text)
      .then(() => {
        setCopied(true)
        toast.show({ message: "Debug info copied to clipboard", variant: "info" })
      })
      .catch(toast.error)
  }

  const regenerate = () => {
    const id = sessionID()
    if (!id || slug.loading || regenerating()) return
    setRegenerating(true)
    void client.api.experimental.debug.session
      .regenerateSlug({ sessionID: id })
      .then((response) => {
        setSlug(response.slug)
        toast.show({ message: `Session slug changed to ${response.slug}`, variant: "success" })
      })
      .catch(toast.error)
      .finally(() => setRegenerating(false))
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      { bind: newDesigns() ? "c" : "return", title: "Copy debug info", group: "Dialog", run: copy },
      { bind: "r", title: "Regenerate session slug", group: "Dialog", run: regenerate },
    ],
  }))

  const copyAction = () => ({
    title: copied() ? "✓ copied" : "copy",
    key: newDesigns() ? "c" : "enter",
    color: copied() ? theme.text.feedback.success.base : undefined,
    onTrigger: copy,
  })
  const regenerateAction = () => ({
    title: regenerating() ? "regenerating…" : "regenerate slug",
    key: "r",
    onTrigger: regenerate,
    disabled: !sessionID() || slug.loading || regenerating(),
  })

  return (
    <DialogLayout
      header={<DialogHeader title="Debug" description="Share this when reporting an issue" />}
      footer={{
        actions: { secondary: sessionID() ? [regenerateAction()] : [], primary: [copyAction()] },
        get children() {
          if (newDesigns()) return undefined
          return <text fg={theme.text.muted}>Share this when reporting an issue.</text>
        },
      }}
    >
      {/* No click-to-copy here: releasing a mouse selection must trigger the
          global copy-on-select so users can copy a single value, e.g. the session id. */}
      <For each={entries()}>
        {(entry) => (
          <box flexDirection="row" gap={1}>
            <text flexShrink={0} fg={theme.text.muted}>
              {entry.label.padEnd(12)}
            </text>
            <text fg={theme.text.base} wrapMode="word">
              {entry.value}
            </text>
          </box>
        )}
      </For>
    </DialogLayout>
  )
}
