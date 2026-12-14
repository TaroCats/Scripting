/**
 * Entry point: deep-link settings, page presentation and script lifetime.
 * All player behaviour lives in ./app/*; all persistence in ./shared/*.
 */
import { Navigation, Script, useState } from "scripting"
import { installAppLog } from "./app/appLog"
import { PlayerView } from "./app/PlayerView"

// Start capturing console output before any subsystem logs, so the settings log view sees the
// full startup sequence (server, bridges, session, page).
installAppLog()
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

  /**
   * Quit the whole app. PlayerView unmounts its WebView before calling this, so dispose()
   * no longer touches a live view. dispose() also closes the presented WebView page, which
   * is what actually makes present() resolve — dismiss() alone is not enough here.
   */
  const closeApp = async () => {
    try {
      if (playerRuntime.shutdown != null) await playerRuntime.shutdown()
    } finally {
      dismiss()
      // A presented page with an open sheet does not always resolve Navigation.present().
      // Exit explicitly so the script — and its UI, including the temporary blank view —
      // is actually removed instead of leaving a black page behind.
      Script.exit()
    }
  }

  return <PlayerView settings={settings} onSettings={persist} onClose={() => void closeApp()} />
}

async function main() {
  configureRemoteCommands()

  Script.onResume(() => {
    // Widget / URL-scheme re-entry. Only meaningful once the player engine has booted.
    if (playerRuntime.shutdown == null) return
    // On the native AVPlayer route the audio session is owned by nativePlayer.ts (ensureSession +
    // its interruption listener). BackgroundKeeper's configure()/keepAlive() target the Web Audio
    // route and would re-set the shared AVAudioSession, knocking a sounding AVPlayer back into
    // waitingToPlayAtSpecifiedRate. Re-assert the media entry via refreshNowPlaying, which routes
    // by audio path (native -> AVPlayer snapshot, web -> WebKit session republish).
    if (!loadSettings().nativePlayback) void acquireBackgroundAudio()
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
