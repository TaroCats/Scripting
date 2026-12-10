/** Player screen: owns UI-only state and wires the settings sheet to the player engine. */
import { NavigationStack, VStack, useRef, useState } from "scripting"
import type { DeviceHingeContext, Settings } from "../shared/types"
import { PlayerSurface } from "./PlayerChrome"
import { SettingsView } from "./SettingsView"
import { usePlayerEngine } from "./usePlayerEngine"

export function PlayerView(props: {
  settings: Settings
  onSettings: (settings: Settings) => void
  /** Quits the whole script/app. */
  onClose: () => void
}) {
  const engine = usePlayerEngine(props.settings)
  const [confirmClose, setConfirmClose] = useState(false)
  /** Settings is a sheet presented from the player's toolbar. */
  const [showSettings, setShowSettings] = useState(false)
  /** Unmount the WebView view before dispose() so no renderer touches a destroyed controller. */
  const [closing, setClosing] = useState(false)
  const hingeContextRef = useRef<DeviceHingeContext>({
    status: "closed",
    angle: { degrees: 0, radians: 0 },
  })

  const closeApp = () => {
    setClosing(true)
    setTimeout(() => props.onClose(), 60)
  }

  const settingsSheet = (
    <SettingsView
      settings={props.settings}
      now={engine.now}
      confirmClose={confirmClose}
      hingeStatus={hingeContextRef.current.status}
      onSettings={props.onSettings}
      onConfirmClose={setConfirmClose}
      onClose={closeApp}
      onDone={() => setShowSettings(false)}
      onReload={() => engine.reload()}
      onTransport={(action) => void engine.runTransport(action)}
      onClearDisplay={engine.clearDisplay}
      onBackgroundAudio={(enabled) => engine.setBackgroundAudio(enabled)}
      onWakeLock={engine.setWakeLock}
      onNativePlayback={(enabled) => engine.setNativePlayback(enabled)}
    />
  )

  return (
    // The player *is* the page: no launch screen. The toolbar is the only chrome; the WebView
    // ignores the safe area, so the page runs edge to edge behind it. The settings sheet hangs
    // off this container so it survives the sheet presentation.
    <NavigationStack
      background="#09090b"
      statusBarHidden={true}
      // The nav bar's hit-test strip covers the page top and swallowed Folia's own
      // top-left back-button taps. Hide it at the root (like statusBarHidden); settings
      // now floats as a top-right button in PlayerChrome instead of a toolbar item.
      navigationBarVisibility="hidden"
      sheet={{
        isPresented: showSettings,
        onChanged: setShowSettings,
        content: settingsSheet,
      }}
    >
      {closing ? (
        <VStack
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
          background="#09090b"
          ignoresSafeArea
        />
      ) : (
        <PlayerSurface
          controller={engine.controller}
          // The frontend is bundled locally; there is always a page to load.
          hasUrl={true}
          loading={engine.loading}
          bootStage={engine.bootStage}
          error={engine.error}
          onBoot={() => void engine.boot()}
          onSettings={() => setShowSettings(true)}
          onRetry={() => void engine.open()}
        />
      )}
    </NavigationStack>
  )
}
