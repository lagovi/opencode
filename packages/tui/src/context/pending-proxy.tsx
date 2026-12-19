import { createSignal } from "solid-js"
import { createSimpleContext } from "./helper"

/**
 * Proxy profile chosen before a session exists (home screen or after `/new`).
 * The first session created from the composer takes the value and clears it.
 */
export const { use: usePendingProxy, provider: PendingProxyProvider } = createSimpleContext({
  name: "PendingProxy",
  init: () => {
    const [profile, setProfile] = createSignal<string | undefined>()
    return {
      get profile() {
        return profile()
      },
      set(next: string | undefined) {
        setProfile(next)
      },
      take() {
        const current = profile()
        setProfile(undefined)
        return current
      },
    }
  },
})
