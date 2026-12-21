import type { OpenCodeClient, SessionInfo } from "@opencode/client"
import type { Context } from "@opencode/plugin/tui/context"
import { ProxyQuota } from "@opencode/core/session/proxy-quota"
import { createEffect, createResource, createSignal, onCleanup, Show } from "solid-js"
import { useClient } from "../context/client"
import { useData } from "../context/data"
import { useLocation } from "../context/location"
import { useLog } from "../context/log"
import { useTheme } from "../context/theme"
import { DIALOG_LIST_INSET, DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useToast } from "../ui/toast"
import { errorMessage } from "../util/error"
import {
  PROXY_TEST_MARKERS,
  proxyTestFooterColor,
  proxyTestLabel,
  proxyTestMarker,
  useProxyTests,
} from "./proxy-test-state"
import { DialogPxpoolCatalog, DialogPxpoolLease, PXPOOL_BROWSE, PXPOOL_NEW, isPxpoolProfile } from "./session-pxpool"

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
  const current = data.session.get(sessionID) ?? (await data.session.sync(sessionID), data.session.get(sessionID))
  if (!current) throw new Error("Session not found")
  const metadata = { ...metadataOf(current) }
  if (profile === undefined) delete metadata[ProxyProfileMetadataKey]
  else metadata[ProxyProfileMetadataKey] = profile
  await client.session.update({ sessionID, metadata })
  data.session.invalidate(sessionID)
  await data.session.sync(sessionID)
}

/**
 * Lists proxy profiles and applies the selection either to an existing session
 * (metadata update) or to the pending pre-session selection (`onSelect`).
 */
export function DialogProxy(props: {
  sessionID?: string
  pending?: string
  onSelect?: (profile: string | undefined) => void
}) {
  const theme = useTheme().surface("dialog")
  const dialog = useDialog()
  const client = useClient()
  const data = useData()
  const location = useLocation()
  const toast = useToast()
  const log = useLog({ component: "proxy" })
  const [tests, updateTests] = useProxyTests()
  const [saving, setSaving] = createSignal(false)
  const [testing, setTesting] = createSignal<{ value: string; stage: string; started: number }>()
  const [tick, setTick] = createSignal(0)
  createEffect(() => {
    if (!testing()) return
    const timer = setInterval(() => setTick((value) => value + 1), 250)
    onCleanup(() => clearInterval(timer))
  })
  const [profiles] = createResource(
    () =>
      (props.sessionID ? data.session.get(props.sessionID)?.location?.directory : undefined) ??
      location.ref?.directory ??
      data.location.default().directory,
    async (directory) => {
      const response = await client.api.experimental.proxy.list({ location: { directory } })
      return response.data
    },
  )
  const [leases] = createResource(
    () =>
      (props.sessionID ? data.session.get(props.sessionID)?.location?.directory : undefined) ??
      location.ref?.directory ??
      data.location.default().directory,
    async (directory) => {
      try {
        const response = await client.api.experimental.pxpool.leases({ location: { directory } })
        return response.data
      } catch {
        // PXPool is optional; a runtime without it or an unconfigured token still shows static profiles.
        return []
      }
    },
  )
  const directory = () =>
    (props.sessionID ? data.session.get(props.sessionID)?.location?.directory : undefined) ??
    location.ref?.directory ??
    data.location.default().directory
  const activeLease = () => {
    const profile = current()
    return (leases() ?? []).find((lease) => lease.profileId === profile && lease.status === "active")
  }
  const current = () => {
    if (!props.sessionID) return props.pending ?? DEFAULT_PROXY
    const session = data.session.get(props.sessionID)
    const value = metadataOf(session)[ProxyProfileMetadataKey]
    return typeof value === "string" && value.length > 0 ? value : DEFAULT_PROXY
  }
  const leaseSummary = (profile: string) => {
    const lease = (leases() ?? []).find((item) => item.profileId === profile)
    if (!lease) return "PXPool access (not enabled in this server)"
    if (lease.status === "starting") return "PXPool access is starting…"
    if (lease.status === "failed") return `PXPool access failed${lease.error ? `: ${lease.error}` : ""}`
    if (lease.status !== "active") return `PXPool access is ${lease.status}`
    const url = lease.httpUrl ?? lease.socksUrl ?? ""
    const exit = lease.exitIp ? ` · exit ${lease.exitIp}` : ""
    return `${url}${exit}${lease.owned ? " · owned" : " · reused"}`
  }
  const pxpoolProfile = () => {
    const profile = current()
    if (!isPxpoolProfile(profile)) return undefined
    const lease = activeLease()
    if (lease) return profile
    // Keep a starting lease selectable; a failed or missing one is flagged unavailable below.
    const pending = (leases() ?? []).find((item) => item.profileId === profile && item.status === "starting")
    return pending ? profile : undefined
  }
  const apply = (profile: string | undefined) => {
    if (saving()) return
    setSaving(true)
    const finish = () => {
      dialog.clear()
      toast.show({
        message: props.sessionID
          ? profile === undefined
            ? "Proxy disabled for the next model request"
            : `Proxy set to ${profile} for the next model request`
          : profile === undefined
            ? "Proxy disabled for the next session"
            : `Proxy set to ${profile} for the next session`,
        variant: "success",
      })
    }
    const fail = (error: unknown) => {
      const message = errorMessage(error)
      log.warn("failed to change proxy", { profile: profile ?? DEFAULT_PROXY, error: message })
      toast.show({ message: `Failed to change proxy: ${message}`, variant: "error" })
    }
    if (!props.sessionID) {
      try {
        props.onSelect?.(profile)
        finish()
      } catch (error) {
        fail(error)
      } finally {
        setSaving(false)
      }
      return
    }
    void selectProxyProfile(client.api, data, props.sessionID, profile)
      .then(finish)
      .catch(fail)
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
    const selectedPxpool = current()
    if (isPxpoolProfile(selectedPxpool) && !list.some((profile) => profile.id === selectedPxpool))
      entries.push({
        title: selectedPxpool,
        value: selectedPxpool,
        description: leaseSummary(selectedPxpool),
        current: true,
      })
    for (const profile of list) {
      const result = tests.results[profile.id]
      entries.push({
        title: profile.id,
        value: profile.id,
        description: profile.url,
        current: active === profile.id,
        gutter: proxyTestMarker(theme, result),
        footer: proxyTestLabel(result),
        footerColor: proxyTestFooterColor(theme, result),
      })
    }
    entries.push(
      {
        title: "New proxy (OpenCode check OK)",
        value: PXPOOL_NEW,
        description: "Enable a PXPool access whose OpenCode check passed",
        category: "PXPool",
      },
      {
        title: "Browse PXPool catalog…",
        value: PXPOOL_BROWSE,
        description: "Pick any enableable PXPool access",
        category: "PXPool",
      },
    )
    return entries
  }
  const unavailable = () => {
    const active = current()
    if (active === DEFAULT_PROXY) return undefined
    if (isPxpoolProfile(active)) return pxpoolProfile() === active ? undefined : active
    const list = profiles()
    if (list === undefined) return undefined
    return list.some((profile) => profile.id === active) ? undefined : active
  }
  const loading = () => profiles.loading
  const failed = () => profiles.error
  const focusCurrent = () => {
    const active = current()
    if (active === DEFAULT_PROXY) return false
    if (isPxpoolProfile(active)) return true
    return (profiles() ?? []).some((item) => item.id === active)
  }
  const openPxpool = (value: string) => {
    dialog.replace(() =>
      value === PXPOOL_NEW ? (
        <DialogPxpoolLease
          sessionID={props.sessionID}
          pending={props.pending}
          directory={directory()}
          onSelect={props.onSelect}
        />
      ) : (
        <DialogPxpoolCatalog
          sessionID={props.sessionID}
          pending={props.pending}
          directory={directory()}
          onSelect={props.onSelect}
        />
      ),
    )
  }
  const test = (value: string) => {
    if (testing()) return
    if (value === PXPOOL_NEW || value === PXPOOL_BROWSE) {
      toast.show({ message: "Select a proxy profile to test", variant: "warning" })
      return
    }
    const profile = value === DEFAULT_PROXY ? undefined : value
    const label = profile ?? DEFAULT_PROXY
    const started = Date.now()
    const record = (verdict: "free" | "quota" | "error") => {
      const at = Date.now()
      void updateTests((draft) => {
        draft.results[label] = {
          verdict,
          at,
          ...(verdict === "quota" ? { quotaResetAt: ProxyQuota.nextResetAt(at) } : {}),
        }
      })
    }
    setTesting({ value, stage: "probing OpenCode through the proxy", started })
    const request =
      profile && isPxpoolProfile(profile)
        ? client.api.experimental.pxpool.probe({
            location: { directory: directory() },
            accessId: profile.slice("pxpool:".length),
            profile,
          })
        : client.api.experimental.proxy.test({ location: { directory: directory() }, profile })
    void request
      .then((response) => {
        const result = response.data
        const total = Date.now() - started
        const timings = result.timings
        record(result.verdict)
        log.info("proxy test finished", {
          profile: label,
          verdict: result.verdict,
          totalMs: total,
          ...(timings ? { ...timings } : {}),
        })
        if (result.ok) {
          const detail = result.detail ? ` · ${result.detail}` : ""
          const variant = result.verdict === "quota" ? "warning" : "success"
          toast.show({
            message: `Proxy test ${PROXY_TEST_MARKERS[result.verdict].letter} (${label}, ${result.latencyMs} ms)${detail} · ${total} ms`,
            variant,
          })
          return
        }
        const reason = result.error ?? `HTTP ${result.status ?? "?"}`
        log.warn("proxy test failed", { profile: label, status: result.status, error: result.error, totalMs: total })
        toast.show({ message: `Proxy test failed (${label}): ${reason} · ${total} ms`, variant: "error" })
      })
      .catch((error) => {
        const message = errorMessage(error)
        record("error")
        log.warn("proxy test request failed", { profile: label, error: message, totalMs: Date.now() - started })
        toast.show({
          message: `Proxy test failed (${label}): ${message} · ${Date.now() - started} ms`,
          variant: "error",
        })
      })
      .finally(() => setTesting(undefined))
  }
  const hasProfiles = () => (profiles() ?? []).length > 0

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
            : !loading() && !failed() && !hasProfiles()
              ? "No static proxy profiles are configured; PXPool accesses are available above"
              : props.sessionID
                ? undefined
                : "Applies to the next session created from this screen"
        }
        locked={loading() || saving()}
        current={current()}
        focusCurrent={focusCurrent()}
        options={options()}
        actions={[
          {
            command: "session.proxy.test",
            title: () => {
              tick()
              const current = testing()
              return current ? `${current.stage} (${((Date.now() - current.started) / 1000).toFixed(1)} s)` : "test"
            },
            bind: "shift+t",
            disabled: () => testing() !== undefined,
            onTrigger: (option) => test(option.value),
          },
        ]}
        onSelect={(option) => {
          if (option.value === DEFAULT_PROXY) apply(undefined)
          else if (option.value === PXPOOL_NEW || option.value === PXPOOL_BROWSE) openPxpool(option.value)
          else apply(option.value)
        }}
      />
    </Show>
  )
}

/**
 * Handles `/proxy` without arguments (selector) and `/proxy <profile>` (direct selection).
 * With a session it writes session metadata; without one it stores the pending selection
 * that the next created session inherits.
 */
export async function runProxyCommand(
  input: string | undefined,
  context: {
    readonly sessionID: string | undefined
    readonly directory: string
    readonly pendingProxy: { readonly profile: string | undefined; set(profile: string | undefined): void }
    readonly dialog: ReturnType<typeof useDialog>
    readonly client: Pick<OpenCodeClient, "session" | "experimental">
    readonly data: Pick<Context, "data">["data"]
    readonly toast: ReturnType<typeof useToast>
    readonly log?: { warn(message: string, tags?: Readonly<Record<string, unknown>>): void }
  },
) {
  const sessionID = context.sessionID
  const argument = input?.trim()
  if (!argument) {
    context.dialog.replace(() =>
      sessionID ? (
        <DialogProxy sessionID={sessionID} />
      ) : (
        <DialogProxy pending={context.pendingProxy.profile} onSelect={(profile) => context.pendingProxy.set(profile)} />
      ),
    )
    return
  }
  const profile = argument.toLowerCase() === DEFAULT_PROXY ? undefined : argument
  const setPending = () => {
    context.pendingProxy.set(profile)
    context.toast.show({
      message:
        profile === undefined ? "Proxy disabled for the next session" : `Proxy set to ${profile} for the next session`,
      variant: "success",
    })
  }
  const fail = (message: string, error?: string) => {
    context.log?.warn("proxy command failed", { error: error ?? message })
    context.toast.show({ message, variant: "error" })
  }
  if (profile === undefined) {
    if (!sessionID) {
      setPending()
      return
    }
    await selectProxyProfile(context.client, context.data, sessionID, undefined)
      .then(() => context.toast.show({ message: "Proxy disabled for the next model request", variant: "success" }))
      .catch((error) => fail(`Failed to change proxy: ${errorMessage(error)}`, errorMessage(error)))
    return
  }
  try {
    const directory =
      (sessionID ? context.data.session.get(sessionID)?.location?.directory : undefined) ?? context.directory
    if (isPxpoolProfile(profile)) {
      const leases = await context.client.experimental.pxpool.leases({ location: { directory } })
      const active = leases.data.some((lease) => lease.profileId === profile && lease.status === "active")
      if (!active) {
        fail(`PXPool proxy "${profile}" is not enabled; use /proxy to enable it`)
        return
      }
    } else {
      const response = await context.client.experimental.proxy.list({ location: { directory } })
      if (!response.data.some((item) => item.id === profile)) {
        fail(`Proxy profile "${profile}" is not configured`)
        return
      }
    }
    if (!sessionID) {
      setPending()
      return
    }
    await selectProxyProfile(context.client, context.data, sessionID, profile)
    context.toast.show({
      message: `Proxy set to ${profile} for the next model request`,
      variant: "success",
    })
  } catch (error) {
    fail(`Failed to change proxy: ${errorMessage(error)}`, errorMessage(error))
  }
}
