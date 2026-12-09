/**
 * Entry point: deep-link settings, page presentation and script lifetime.
 * All player behaviour lives in ./app/*; all persistence in ./shared/*.
 */
import { Navigation, Script, useState } from "scripting"
import { PlayerView } from "./app/PlayerView"
import { acquireBackgroundAudio } from "./app/audioSession"
import { configureRemoteCommands } from "./app/nowPlaying"
import { playerRuntime } from "./app/playerRuntime"
import { loadSettings, normalizeUrl, saveSettings } from "./shared/storage"
import type { Settings } from "./shared/types"

function RootView() {
  const [settings, setSettings] = useState<Settings>(() => {
    const stored = loadSettings()
    // Deep link support: `scripting://run/Folia%20Web?url=...`.
    const injected = normalizeUrl(String(Script.queryParameters?.url ?? ""))
    if (injected != null && injected !== stored.url) {
      const next = { ...stored, url: injected }
      saveSettings(next)
      return next
    }
    return stored
  })
  const persist = (next: Settings) => {
    saveSettings(next)
    setSettings(next)
  }

  const dismiss = Navigation.useDismiss()

  /** Quit the whole app: tear the player down first, then dismiss the presented page. */
  const closeApp = async () => {
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 60))
    if (playerRuntime.shutdown != null) await playerRuntime.shutdown()
    // Resolving the present() promise lets main() reach Script.exit().
    dismiss()
  }

  return <PlayerView settings={settings} onSettings={persist} onClose={() => void closeApp()} />
}

async function main() {
  configureRemoteCommands()

  Script.onResume(() => {
    // Widget / URL-scheme re-entry. If the player is live, make sure the audio resource
    // survived the time we spent in the background, and re-assert the system media entry.
    if (playerRuntime.shutdown != null) void acquireBackgroundAudio()
    if (playerRuntime.refreshNowPlaying != null) void playerRuntime.refreshNowPlaying()
  })

  // Swiping the player away hides the UI instead of killing the script, so audio survives.
  if (Script.supportsMinimization()) Script.enableMinimize()

  await Navigation.present({
    element: <RootView />,
    swipeBackBehavior: "minimize",
    modalPresentationStyle: "fullScreen",
    // Edge swipe hides the UI instead of killing the script, so audio keeps playing.
  })

  if (playerRuntime.shutdown != null) await playerRuntime.shutdown()
  Script.exit()
}

main().catch((error) => {
  console.log("Folia: fatal", String(error))
  Script.exit()
})
