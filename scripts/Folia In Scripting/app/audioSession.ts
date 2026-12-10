/**
 * Background audio keep-alive for a WKWebView player.
 *
 * The session is configured exactly once. Re-running `configure()` while the page is
 * playing interrupts WebKit's own audio pipeline (the element flips to paused and the
 * user hears nothing), so periodic checks must only re-assert the background resource.
 */

let backgroundAudioHeld = false
let interruptionWatched = false
let sessionConfigured = false

export async function acquireBackgroundAudio(): Promise<boolean> {
  if (!interruptionWatched) {
    interruptionWatched = true
    try {
      // A phone call or another player deactivates the session; reactivate when it ends.
      SharedAudioSession.addInterruptionListener((type) => {
        if (type === "ended" && backgroundAudioHeld) {
          void SharedAudioSession.setActive(true).catch(() => {})
        }
      })
    } catch (error) {
      console.log("Folia: interruption listener failed", String(error))
    }
  }

  if (!sessionConfigured) {
    try {
      await SharedAudioSession.configure({ category: "playback", mode: "default" })
      sessionConfigured = true
    } catch (error) {
      console.log("Folia: audio session setup failed", String(error))
    }
  }

  try {
    const ok = await BackgroundKeeper.keepAlive("audio")
    backgroundAudioHeld = ok
    if (!ok) {
      const state = await BackgroundKeeper.getState().catch(() => null)
      console.log("Folia: keepAlive refused", JSON.stringify(state?.modeStates?.audio ?? null))
    }
    return ok
  } catch (error) {
    console.log("Folia: keepAlive failed", String(error))
    return false
  }
}

export async function releaseBackgroundAudio(): Promise<void> {
  backgroundAudioHeld = false
  try {
    await BackgroundKeeper.stopKeepAlive()
  } catch (error) {
    console.log("Folia: stopKeepAlive failed", String(error))
  }
}

/** Re-assert the background resource; iOS drops it on interruptions and route changes. */
export async function ensureBackgroundAudio(enabled: boolean): Promise<void> {
  if (!enabled) return
  try {
    const state = await BackgroundKeeper.getState()
    const audio = state.modeStates?.audio
    // `requested` is per-script; `status` is app-wide and goes interrupted on a call.
    if (state.requested && audio?.status === "active") {
      backgroundAudioHeld = true
      return
    }
  } catch (error) {
    console.log("Folia: getState failed", String(error))
  }
  await acquireBackgroundAudio()
}
