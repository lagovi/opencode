import type { PxpoolLease, PxpoolServer, ProxyTestResult, ProxyTestVerdict } from "@opencode/client"
import { ProxyQuota } from "@opencode/core/session/proxy-quota"
import { createEffect, createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import { useClient } from "../context/client"
import { useData } from "../context/data"
import { useLocation } from "../context/location"
import { useLog } from "../context/log"
import { useTheme } from "../context/theme"
import { DIALOG_LIST_INSET, DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useToast } from "../ui/toast"
import { errorMessage } from "../util/error"
import { Spinner } from "./spinner"
import {
  PROXY_TEST_MARKERS,
  proxyTestFooterColor,
  proxyTestLabel,
  proxyTestMarker,
  useProxyTests,
} from "./proxy-test-state"
import { DEFAULT_PROXY, selectProxyProfile } from "./session-proxy"

const LEASE_POLL_MS = 750
/** A probe must stay fast: it never waits for a PXPool tunnel longer than this. */
const PROBE_ENABLE_TIMEOUT_MS = 20_000
const PROBE_TIMEOUT_MS = 20_000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const elapsed = (started: number) => `${((Date.now() - started) / 1000).toFixed(1)} s`

function proxyDirectory(
  sessionID: string | undefined,
  data: ReturnType<typeof useData>,
  location: ReturnType<typeof useLocation>,
) {
  return (
    (sessionID ? data.session.get(sessionID)?.location?.directory : undefined) ??
    location.ref?.directory ??
    data.location.default().directory
  )
}

function serverDescription(server: PxpoolServer) {
  const parts = [
    server.channel,
    server.countryName ?? server.countryCode,
    server.exitIp,
    server.verified ? "verified" : undefined,
    server.dead ? "dead" : undefined,
    server.probeVerdict ? `probe ${server.probeVerdict}` : undefined,
    server.summaryVerdict ? `summary ${server.summaryVerdict}` : undefined,
    server.opencodeVerdict ? `opencode ${server.opencodeVerdict}` : undefined,
    server.fraudScore !== undefined ? `fraud ${Math.round(server.fraudScore)}` : undefined,
    server.latencyMs !== undefined ? `${Math.round(server.latencyMs)} ms` : undefined,
  ]
  return parts.filter((part): part is string => typeof part === "string" && part.length > 0).join(" · ")
}

function serverRank(server: PxpoolServer) {
  return (
    (server.verified ? 0 : 5000) +
    (server.dead ? 10_000 : 0) +
    (server.opencodeVerdict === "OK" ? 0 : 1000) +
    (server.summaryVerdict === "PASS" ? 0 : 200) +
    (server.fraudScore ?? 500) +
    Math.min(server.latencyMs ?? 1000, 500) / 100
  )
}

/**
 * Enables a PXPool access (an explicit one or the best one whose OpenCode check passed), waits for the
 * lease to become active, and applies the resulting `pxpool:<access>` profile to the session or to the
 * pending pre-session selection. Closing the dialog stops waiting; the lease remains in the server registry.
 */
export function DialogPxpoolLease(props: {
  accessId?: string
  mode?: "opencode" | "access"
  sessionID?: string
  pending?: string
  directory?: string
  onSelect?: (profile: string | undefined) => void
}) {
  const theme = useTheme()
  const dialog = useDialog()
  const client = useClient()
  const data = useData()
  const location = useLocation()
  const toast = useToast()
  const log = useLog({ component: "pxpool" })
  const [lease, setLease] = createSignal<PxpoolLease>()
  const [error, setError] = createSignal<string>()
  const [phase, setPhase] = createSignal<"enabling" | "waiting" | "probing" | "applying" | "failed">("enabling")
  let disposed = false
  onCleanup(() => {
    disposed = true
  })

  const apply = async (profile: string) => {
    if (!props.sessionID) {
      props.onSelect?.(profile)
      return
    }
    await selectProxyProfile(client.api, data, props.sessionID, profile)
  }

  const run = async () => {
    const directory = props.directory ?? proxyDirectory(props.sessionID, data, location)
    let activeLeaseID: string | undefined
    try {
      const response = await client.api.experimental.pxpool.enable({
        location: { directory },
        mode: props.accessId ? "access" : (props.mode ?? "opencode"),
        accessId: props.accessId,
        sessionID: props.sessionID,
        transport: "http",
      })
      let current = response.data
      if (disposed) return
      setLease(current)
      setPhase("waiting")
      while (!disposed) {
        if (current.status === "active") break
        if (current.status === "failed" || current.status === "released" || current.status === "releasing") {
          throw new Error(current.error ?? `PXPool lease ${current.status}`)
        }
        await sleep(LEASE_POLL_MS)
        if (disposed) return
        const polled = await client.api.experimental.pxpool.lease({
          leaseID: current.id,
          location: { directory },
        })
        current = polled.data
        if (disposed) return
        setLease(current)
      }
      if (disposed) return
      activeLeaseID = current.id
      setPhase("probing")
      const probe = await client.api.experimental.pxpool.probe({
        location: { directory },
        accessId: current.accessId,
        profile: current.profileId,
      })
      if (disposed) return
      if (!probe.data.ok) {
        throw new Error(`OpenCode probe failed: ${probe.data.error ?? "connection error"}`)
      }
      setPhase("applying")
      const profile = current.profileId
      await apply(profile)
      if (disposed) return
      activeLeaseID = undefined
      const suffix = props.sessionID ? "for the next model request" : "for the next session"
      const detail = current.exitIp ? ` (exit ${current.exitIp})` : ""
      dialog.clear()
      toast.show({ message: `Proxy set to ${profile}${detail} ${suffix}`, variant: "success" })
    } catch (cause) {
      if (activeLeaseID) {
        // A lease that failed its OpenCode probe must not linger and consume a PXPool port.
        await client.api.experimental.pxpool
          .release({ leaseID: activeLeaseID, location: { directory } })
          .catch(() => undefined)
      }
      if (disposed) return
      const message = errorMessage(cause)
      setError(message)
      setPhase("failed")
      log.warn("PXPool enable failed", { accessId: props.accessId, error: message })
      toast.show({ message: `Failed to enable PXPool proxy: ${message}`, variant: "error" })
    }
  }

  void run()

  const title = () => (props.accessId ? "PXPool proxy" : "New PXPool proxy")
  const description = () => {
    if (phase() === "failed") return "PXPool access could not be enabled"
    if (phase() === "enabling") return "Requesting a PXPool access…"
    if (phase() === "probing") return "Checking the proxy through OpenCode…"
    if (phase() === "applying") return "Applying the verified proxy…"
    const current = lease()
    if (!current) return "Waiting for PXPool…"
    if (current.status === "starting") return "Waiting for PXPool to enable the access…"
    return "PXPool access is active"
  }

  return (
    <DialogLayout
      header={<DialogHeader title={title()} description={description()} />}
      footer={{
        get children() {
          return (
            <text fg={theme.text.muted}>
              {phase() === "failed" ? "Press esc to close" : "Press esc to stop waiting"}
            </text>
          )
        },
      }}
    >
      <Show when={phase() === "failed"} fallback={<LeaseDetails lease={lease()} accessId={props.accessId} />}>
        <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET} flexDirection="column" gap={1}>
          <text fg={theme.text.feedback.error.base} wrapMode="word">
            {error()}
          </text>
        </box>
      </Show>
    </DialogLayout>
  )
}

function LeaseDetails(props: { lease: PxpoolLease | undefined; accessId?: string }) {
  const theme = useTheme()
  const rows = createMemo(() => {
    const lease = props.lease
    const entries: Array<{ label: string; value: string }> = [
      { label: "Access", value: lease?.accessId ?? props.accessId ?? "best OpenCode-checked access" },
      { label: "Status", value: lease?.status ?? "requesting" },
    ]
    if (lease?.httpUrl) entries.push({ label: "HTTP", value: lease.httpUrl })
    if (lease?.socksUrl) entries.push({ label: "SOCKS", value: lease.socksUrl })
    if (lease?.exitIp) entries.push({ label: "Exit IP", value: lease.exitIp })
    return entries
  })
  return (
    <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET} flexDirection="column" gap={1}>
      <Spinner color={theme.text.feedback.info.base}>
        {props.lease?.status === "active" ? "Applying proxy…" : "Waiting for PXPool…"}
      </Spinner>
      <For each={rows()}>
        {(entry) => (
          <box flexDirection="row" gap={1}>
            <text flexShrink={0} fg={theme.text.muted}>
              {entry.label.padEnd(8)}
            </text>
            <text fg={theme.text.base} wrapMode="word">
              {entry.value}
            </text>
          </box>
        )}
      </For>
    </box>
  )
}

/** Searchable PXPool catalog; selecting an access enables it and then applies its `pxpool:` profile. */
export function DialogPxpoolCatalog(props: {
  sessionID?: string
  pending?: string
  directory?: string
  onSelect?: (profile: string | undefined) => void
}) {
  const theme = useTheme().surface("dialog")
  const dialog = useDialog()
  const client = useClient()
  const data = useData()
  const location = useLocation()
  const toast = useToast()
  const log = useLog({ component: "pxpool" })
  const [tests, updateTests] = useProxyTests()
  const [showAll, setShowAll] = createSignal(false)
  const [testing, setTesting] = createSignal<{ accessId: string; stage: string; started: number }>()
  const [tick, setTick] = createSignal(0)
  createEffect(() => {
    if (!testing()) return
    const timer = setInterval(() => setTick((value) => value + 1), 250)
    onCleanup(() => clearInterval(timer))
  })
  const directory = () => props.directory ?? proxyDirectory(props.sessionID, data, location)
  const [catalog] = createResource(directory, async (directory) => {
    const response = await client.api.experimental.pxpool.catalog({ location: { directory } })
    return response.data
  })
  const servers = createMemo(() => {
    const value = catalog()
    if (!value) return []
    const list = showAll() ? value.servers : value.servers.filter((server) => !server.dead && server.verified)
    return list
      .filter((server) => server.canEnable)
      .sort((left, right) => {
        const rank = serverRank(left) - serverRank(right)
        return rank !== 0 ? rank : left.id.localeCompare(right.id)
      })
  })
  const record = (accessId: string, verdict: ProxyTestVerdict, result?: ProxyTestResult) => {
    const at = Date.now()
    void updateTests((draft) => {
      draft.results[accessId] = {
        verdict,
        ...(result?.latencyMs === undefined ? {} : { latencyMs: result.latencyMs }),
        ...(result?.detail === undefined ? {} : { detail: result.detail }),
        at,
        ...(verdict === "quota" ? { quotaResetAt: ProxyQuota.nextResetAt(at) } : {}),
      }
    })
  }
  const options = (): DialogSelectOption<string>[] =>
    servers().map((server) => ({
      title: server.id,
      value: server.id,
      description: serverDescription(server),
      searchText: `${server.family} ${server.countryName ?? ""} ${server.countryCode ?? ""} ${server.channel ?? ""}`,
      category: server.family,
      current: false,
      gutter: proxyTestMarker(theme, tests.results[server.id]),
      footer: proxyTestLabel(tests.results[server.id]),
      footerColor: proxyTestFooterColor(theme, tests.results[server.id]),
    }))
  const warnings = () => {
    const value = catalog()
    if (!value) return []
    const stale = Object.entries(value.stale)
      .filter((entry) => entry[1])
      .map(([key, _value]) => `${key} metadata is stale`)
    const messages = Object.values(value.warnings)
    return [...new Set([...stale, ...messages])]
  }
  const test = async (accessId: string) => {
    const active = testing()
    if (active) return
    const started = Date.now()
    const timings: Record<string, number> = {}
    let previousKey: string | undefined
    let stageStarted = started
    const stage = (name: string, key: string) => {
      const now = Date.now()
      if (previousKey) timings[previousKey] = now - stageStarted
      previousKey = key
      stageStarted = now
      setTesting({ accessId, stage: name, started })
    }
    stage("checking existing leases", "leaseLookupMs")
    let createdLeaseID: string | undefined
    const currentDirectory = directory()
    try {
      const existing = await client.api.experimental.pxpool.leases({ location: { directory: currentDirectory } })
      let lease = existing.data.find(
        (item) => item.accessId === accessId && (item.status === "active" || item.status === "starting"),
      )
      if (lease) {
        stage("probing OpenCode through the proxy", "probeMs")
      } else {
        stage("enabling PXPool access", "enableRequestMs")
        const enabled = await client.api.experimental.pxpool.enable({
          location: { directory: currentDirectory },
          mode: "access",
          accessId,
          transport: "http",
          ephemeral: true,
        })
        lease = enabled.data
        createdLeaseID = lease.id
        stage("waiting for the tunnel", "tunnelWaitMs")
        const deadline = Date.now() + PROBE_ENABLE_TIMEOUT_MS
        while (lease.status === "starting") {
          if (Date.now() >= deadline) {
            await client.api.experimental.pxpool
              .release({ leaseID: lease.id, location: { directory: currentDirectory } })
              .catch(() => undefined)
            throw new Error(`PXPool did not bring the access up within ${PROBE_ENABLE_TIMEOUT_MS / 1000} s`)
          }
          await sleep(LEASE_POLL_MS)
          const polled = await client.api.experimental.pxpool.lease({
            leaseID: lease.id,
            location: { directory: currentDirectory },
          })
          lease = polled.data
        }
        stage("probing OpenCode through the proxy", "probeMs")
      }
      if (lease.status !== "active") throw new Error(lease.error ?? `PXPool lease ${lease.status}`)
      const response = await Promise.race([
        client.api.experimental.pxpool.probe({
          location: { directory: currentDirectory },
          accessId,
          profile: lease.profileId,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("probe request timed out")), PROBE_TIMEOUT_MS),
        ),
      ])
      timings.probeMs = Date.now() - stageStarted
      previousKey = undefined
      const result = response.data
      record(accessId, result.verdict, result)
      const total = Date.now() - started
      log.info("PXPool proxy test finished", {
        accessId,
        verdict: result.verdict,
        totalMs: total,
        ...timings,
      })
      if (result.ok) {
        const detail = result.detail ? ` · ${result.detail}` : ""
        const variant = result.verdict === "quota" ? "warning" : "success"
        toast.show({
          message: `Proxy test ${PROXY_TEST_MARKERS[result.verdict].letter} (${accessId}, ${result.latencyMs} ms)${detail} · ${total} ms`,
          variant,
        })
        return
      }
      const reason = result.error ?? `HTTP ${result.status ?? "?"}`
      log.warn("PXPool proxy test failed", {
        accessId,
        status: result.status,
        error: result.error,
        totalMs: total,
        ...timings,
      })
      toast.show({ message: `Proxy test failed (${accessId}): ${reason} · ${total} ms`, variant: "error" })
    } catch (error) {
      const message = errorMessage(error)
      record(accessId, "error")
      const total = Date.now() - started
      if (previousKey && timings[previousKey] === undefined) timings[previousKey] = Date.now() - stageStarted
      log.warn("PXPool proxy test failed", { accessId, error: message, totalMs: total, ...timings })
      toast.show({ message: `Proxy test failed (${accessId}): ${message} · ${total} ms`, variant: "error" })
    } finally {
      if (createdLeaseID) {
        // A probe-only lease is released so repeated tests do not consume PXPool instance slots.
        await client.api.experimental.pxpool
          .release({ leaseID: createdLeaseID, location: { directory: currentDirectory } })
          .catch((error) => {
            log.warn("failed to release PXPool test lease", {
              accessId,
              leaseID: createdLeaseID,
              error: errorMessage(error),
            })
          })
      }
      setTesting(undefined)
    }
  }
  const progress = () => {
    tick()
    const current = testing()
    if (!current) return undefined
    return `${current.stage} (${elapsed(current.started)})`
  }
  return (
    <Show
      when={!catalog.error}
      fallback={
        <DialogLayout header={<DialogHeader title="PXPool catalog" description="Failed to load the PXPool catalog" />}>
          <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
            <text fg={theme.text.feedback.error.base} wrapMode="word">
              {errorMessage(catalog.error)}
            </text>
          </box>
        </DialogLayout>
      }
    >
      <DialogSelect
        title="PXPool catalog"
        titlePlaceholder="Search PXPool accesses"
        searchInTitle
        description={
          progress() ??
          (warnings().length > 0
            ? warnings().join(" · ")
            : showAll()
              ? "All PXPool accesses, including unverified and dead ones"
              : "Only verified PXPool accesses (live instance, recent check, or passed probe)")
        }
        locked={catalog.loading}
        options={options()}
        actions={[
          {
            command: "session.proxy.test",
            title: progress() ?? "test",
            bind: "shift+t",
            disabled: () => testing() !== undefined,
            onTrigger: (option) => void test(option.value),
          },
          {
            command: "session.proxy.show_all",
            title: showAll() ? "hide dead" : "show all",
            selection: "none",
            onTrigger: () => setShowAll((value) => !value),
          },
        ]}
        emptyView={
          catalog.loading ? (
            <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
              <Spinner>Loading PXPool catalog…</Spinner>
            </box>
          ) : (
            <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
              <text fg={theme.text.muted}>
                {showAll()
                  ? "No PXPool accesses can be enabled"
                  : "No verified PXPool accesses; press ctrl+o to show all"}
              </text>
            </box>
          )
        }
        onSelect={(option) => {
          dialog.replace(() => (
            <DialogPxpoolLease
              accessId={option.value}
              sessionID={props.sessionID}
              pending={props.pending}
              directory={props.directory}
              onSelect={props.onSelect}
            />
          ))
        }}
        onCancel={() => dialog.clear()}
      />
    </Show>
  )
}

/** Special selector values used by the proxy dialog to open PXPool flows. */
export const PXPOOL_NEW = "__pxpool_new__"
export const PXPOOL_BROWSE = "__pxpool_browse__"

/** True when the selected proxy profile is a PXPool-managed profile id. */
export const isPxpoolProfile = (profile: string | undefined) => profile?.startsWith("pxpool:") === true

export { DEFAULT_PROXY }
