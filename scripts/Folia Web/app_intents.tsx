import { AppIntentManager, AppIntentProtocol, Widget } from "scripting"
import { enqueuePendingCommand, KEY_SESSION, readPlayback, writePlayback } from "./shared/storage"
import type { TransportAction } from "./shared/types"

const TOGGLE_TIMEOUT_MS = 4000

/**
 * Ask the running player to perform a transport command.
 *
 * Returns `true` when the player session answered, `false` when it was unreachable and the
 * command had to be queued for the next launch. Widget buttons and the Live Activity share
 * this path so both behave identically.
 */
async function dispatch(action: TransportAction): Promise<boolean> {
  const session = Storage.get<string>(KEY_SESSION, { shared: true })
  if (session) {
    try {
      await ScriptSession.request(session, { action }, { timeout: TOGGLE_TIMEOUT_MS })
      Widget.reloadAll()
      return true
    } catch (error) {
      console.log("Folia intent: player session unreachable", String(error))
    }
  }

  enqueuePendingCommand(action)

  // Optimistic UI for play/pause only: the widget can flip its own icon. A skip has no
  // known next title, so the stored snapshot is left alone until the page reports again.
  if (action === "toggle") {
    const state = readPlayback()
    if (state != null) writePlayback({ ...state, playing: !state.playing, at: Date.now() })
  }
  Widget.reloadAll()
  return false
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
