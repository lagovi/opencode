import type { OpenCodeClient, SessionInfo } from "@opencode/client"
import type { Context } from "@opencode/plugin/tui/context"
import { createResource, createSignal, Show } from "solid-js"
import { useClient } from "../context/client"
import { useData } from "../context/data"
import { useTheme } from "../context/theme"
import { DIALOG_LIST_INSET, DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useToast } from "../ui/toast"
import { errorMessage } from "../util/error"

/** Session metadata key that stores the selected proxy profile identifier. */
export const ProxyProfileMetadataKey = "opencode-fork.proxyProfile"

/** Selector value for the direct-connection option. Not a configured profile. */
export const DEFAULT_PROXY = "default"

function metadataOf(session: SessionInfo | undefined): NonNullable<SessionInfo["metadata"]> {
  return session?.metadata ?? {}
}

/** Writes the proxy profile key while preserving every unrelated metadata key. */
export async function selectProxyProfile(
  client: Pick<OpenCodeClient, "session">,
  data: Pick<Context, "data">["data"],
  sessionID: string,
  profile: string | undefined,
) {
  const current = data.session.get(sessionID) ?? ((await data.session.sync(sessionID)), data.session.get(sessionID))
  if (!current) throw new Error("Session not found")
  const metadata = { ...metadataOf(current) }
  if (profile === undefined) delete metadata[ProxyProfileMetadataKey]
  else metadata[ProxyProfileMetadataKey] = profile
  await client.session.update({ sessionID, metadata })
  data.session.invalidate(sessionID)
  await data.session.sync(sessionID)
}

export function DialogProxy(props: { sessionID: string }) {
  const theme = useTheme()
  const dialog = useDialog()
  const client = useClient()
  const data = useData()
  const toast = useToast()
  const [saving, setSaving] = createSignal(false)
  const [profiles] = createResource(
    () =>
      data.session.get(props.sessionID)?.location?.directory ?? data.location.default().directory,
    async (directory) => {
      const response = await client.api.experimental.proxy.list({ location: { directory } })
      return response.data
    },
  )
  const current = () => {
    const session = data.session.get(props.sessionID)
    const value = metadataOf(session)[ProxyProfileMetadataKey]
    return typeof value === "string" && value.length > 0 ? value : DEFAULT_PROXY
  }
  const apply = (profile: string | undefined) => {
    if (saving()) return
    setSaving(true)
    void selectProxyProfile(client.api, data, props.sessionID, profile)
      .then(() => {
        dialog.clear()
        toast.show({
          message:
            profile === undefined
              ? "Proxy disabled for the next model request"
              : `Proxy set to ${profile} for the next model request`,
          variant: "success",
        })
      })
      .catch((error) => toast.show({ message: `Failed to change proxy: ${errorMessage(error)}`, variant: "error" }))
      .finally(() => setSaving(false))
  }
  const options = (): DialogSelectOption<string>[] => {
    const list = profiles() ?? []
    const active = current()
    const entries: DialogSelectOption<string>[] = [
      {
        title: "Default",
        value: DEFAULT_PROXY,
        description: "Use the existing OpenCode transport",
        current: active === DEFAULT_PROXY,
      },
    ]
    for (const profile of list) {
      entries.push({
        title: profile.id,
        value: profile.id,
        description: profile.url,
        current: active === profile.id,
      })
    }
    return entries
  }
  const unavailable = () => {
    const active = current()
    if (active === DEFAULT_PROXY) return undefined
    const list = profiles()
    if (list === undefined) return undefined
    return list.some((profile) => profile.id === active) ? undefined : active
  }
  const loading = () => profiles.loading
  const failed = () => profiles.error
  const focusCurrent = () => current() !== DEFAULT_PROXY && (profiles() ?? []).some((item) => item.id === current())

  return (
    <Show
      when={!failed()}
      fallback={
        <DialogLayout header={<DialogHeader title="Select proxy" description="Failed to load proxy profiles" />}>
          <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
            <text fg={theme.text.feedback.error.base}>{errorMessage(profiles.error)}</text>
          </box>
        </DialogLayout>
      }
    >
      <DialogSelect
        title="Select proxy"
        description={
          unavailable()
            ? `Current profile "${unavailable()}" is unavailable`
            : !loading() && !failed() && (profiles() ?? []).length === 0
              ? "No proxy profiles are configured"
              : undefined
        }
        locked={loading() || saving()}
        current={current()}
        focusCurrent={focusCurrent()}
        options={options()}
        emptyView={
          <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET} flexDirection="column">
            <text fg={theme.text.muted}>No proxy profiles are configured</text>
          </box>
        }
        onSelect={(option) => {
          if (option.value === DEFAULT_PROXY) apply(undefined)
          else apply(option.value)
        }}
      />
    </Show>
  )
}

/** Handles `/proxy` without arguments (selector) and `/proxy <profile>` (direct selection). */
export async function runProxyCommand(
  input: string | undefined,
  context: {
    readonly sessionID: string | undefined
    readonly dialog: ReturnType<typeof useDialog>
    readonly client: Pick<OpenCodeClient, "session" | "experimental">
    readonly data: Pick<Context, "data">["data"]
    readonly toast: ReturnType<typeof useToast>
  },
) {
  const sessionID = context.sessionID
  if (!sessionID) {
    context.toast.show({ message: "Open a session first", variant: "warning" })
    return
  }
  const argument = input?.trim()
  if (!argument) {
    context.dialog.replace(() => <DialogProxy sessionID={sessionID} />)
    return
  }
  const profile = argument.toLowerCase() === DEFAULT_PROXY ? undefined : argument
  if (profile === undefined) {
    await selectProxyProfile(context.client, context.data, sessionID, undefined)
      .then(() =>
        context.toast.show({ message: "Proxy disabled for the next model request", variant: "success" }),
      )
      .catch((error) =>
        context.toast.show({ message: `Failed to change proxy: ${errorMessage(error)}`, variant: "error" }),
      )
    return
  }
  try {
    const response = await context.client.experimental.proxy.list({
      location: {
        directory:
          context.data.session.get(sessionID)?.location?.directory ?? context.data.location.default().directory,
      },
    })
    if (!response.data.some((item) => item.id === profile)) {
      context.toast.show({ message: `Proxy profile "${profile}" is not configured`, variant: "error" })
      return
    }
    await selectProxyProfile(context.client, context.data, sessionID, profile)
    context.toast.show({
      message: `Proxy set to ${profile} for the next model request`,
      variant: "success",
    })
  } catch (error) {
    context.toast.show({ message: `Failed to change proxy: ${errorMessage(error)}`, variant: "error" })
  }
}
