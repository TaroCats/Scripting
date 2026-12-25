/**
 * Device network-path state for the native queue sheet.
 *
 * `Device.getNetworkState()` is the system default-path state (not an internet probe):
 * "unsatisfied" / "requiresConnection" is what iOS reports while offline. We only use it to
 * dim + disable rows whose audio is NOT cached — cached rows keep playing offline.
 *
 * Every read is defensive: an unavailable API simply leaves the queue fully enabled, the same
 * behaviour as before this hook existed.
 */
import { useEffect, useState } from "scripting"

function isOfflineState(state: unknown): boolean {
  const status = (state as { status?: string } | null | undefined)?.status
  return status === "unsatisfied" || status === "requiresConnection"
}

export function useNetworkOffline(): boolean {
  const [offline, setOffline] = useState(false)

  useEffect(() => {
    let alive = true
    const apply = (state: unknown) => {
      if (!alive) return
      setOffline(isOfflineState(state))
    }
    try {
      if (typeof Device !== "undefined" && typeof Device.getNetworkState === "function") {
        void Device.getNetworkState().then(apply).catch(() => {})
        const listener = (state: Device.NetworkState) => apply(state)
        Device.addNetworkChangeListener(listener)
        return () => {
          alive = false
          try { Device.removeNetworkChangeListener(listener) } catch {}
        }
      }
    } catch (error) {
      console.log("Folia network: state unavailable " + String(error))
    }
    return () => { alive = false }
  }, [])

  return offline
}
