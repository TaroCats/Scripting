import { AppIntentManager, AppIntentProtocol, Widget } from "scripting"
import { enqueuePendingCommand, KEY_SESSION } from "./shared/storage"
import type { TransportAction } from "./shared/types"

// A widget tap must feel instant. The handler executes locally in the app process, so 2 s is
// already generous; the old 8 s value only made a stale session look like a hung widget.
const TOGGLE_TIMEOUT_MS = 2000

type SessionReply = { ok?: boolean; result?: string } | null

function reloadWidgetsSafely(): void {
  try {
    Widget.reloadAll()
  } catch (error) {
    console.log("Folia intent: widget reload failed " + String(error))
  }
}

function queuePendingSafely(action: TransportAction): void {
  try {
    enqueuePendingCommand(action)
  } catch (error) {
    console.log("Folia intent: enqueue failed " + String(error))
  }
}

/**
 * Ask the running player to perform a transport command.
 *
 * Returns `true` only when the app's session handler confirms it executed the command.
 * Returns `false` when the session was unreachable (script suspended / not launched —
 * `ScriptSession.request` cannot wake it, per Scripting docs) or the handler rejected it.
 * All widget buttons share this path so they behave identically.
 *
 * IMPORTANT: this function never fakes playback state. The app is the single source of truth.
 * Flipping the shared playback snapshot here used to make the widget icon change with no audio,
 * and then flip a second time when the queued command was replayed on next launch — a guaranteed
 * double-toggle. State changes only ever come back from the app through `writePlayback`.
 */
async function dispatch(action: TransportAction): Promise<boolean> {
  try {
    const session = Storage.get<string>(KEY_SESSION, { shared: true })
    if (session) {
      try {
        const reply = (await ScriptSession.request(session, { action }, { timeout: TOGGLE_TIMEOUT_MS })) as SessionReply
        if (reply?.ok === true) {
          reloadWidgetsSafely()
          return true
        }
        // Session answered but refused (empty queue / player not ready / unknown action).
        // Do not pretend it worked — log the exact result and let the widget re-read real state.
        console.log("Folia intent: player rejected " + action + " -> " + String(reply?.result ?? "unknown"))
        reloadWidgetsSafely()
        return false
      } catch (error) {
        // Stale session id: the script was suspended or exited. This is a platform limitation —
        // register/request do not wake a suspended app. Queue the command for next launch below.
        console.log("Folia intent: player session unreachable " + String(error))
      }
    }

    // The only honest fallback: remember the intent and replay it when the app boots. Never
    // mutate the shared playback snapshot here — that is the app's state, not the widget's.
    queuePendingSafely(action)
    console.log("Folia intent: " + action + " queued for next launch")
    reloadWidgetsSafely()
    return false
  } catch (error) {
    // An AppIntent must never throw into the system callback: a failed intent should only
    // leave the widget unchanged, never take the host app or the extension down with it.
    console.log("Folia intent: dispatch failed " + String(error))
    reloadWidgetsSafely()
    return false
  }
}

/*
 * One intent family: `AudioPlaybackIntent` for home-screen widgets. iOS treats the tap as a
 * transport action and does not bring the app forward. The lock screen / Dynamic Island are
 * the system's own Now Playing UI (driven by MediaPlayer in index.tsx), so no second
 * intent family is needed.
 */

export const FoliaTogglePlaybackIntent = AppIntentManager.register({
  name: "FoliaTogglePlayback",
  protocol: AppIntentProtocol.AudioPlaybackIntent,
  perform: async () => {
    await dispatch("toggle")
  },
})

export const FoliaNextTrackIntent = AppIntentManager.register({
  name: "FoliaNextTrack",
  protocol: AppIntentProtocol.AudioPlaybackIntent,
  perform: async () => {
    await dispatch("next")
  },
})

export const FoliaPreviousTrackIntent = AppIntentManager.register({
  name: "FoliaPreviousTrack",
  protocol: AppIntentProtocol.AudioPlaybackIntent,
  perform: async () => {
    await dispatch("prev")
  },
})
