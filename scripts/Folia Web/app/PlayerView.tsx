/** Player screen: owns UI-only state and wires the settings sheet to the player engine. */
import { NavigationStack, VStack, useRef, useState } from "scripting"
import { normalizeUrl } from "../shared/storage"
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
  const [draftUrl, setDraftUrl] = useState(props.settings.url)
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

  const applyUrl = async () => {
    const url = normalizeUrl(draftUrl)
    if (url == null) {
      engine.setError("请填写以 http(s) 开头的完整地址")
      return
    }
    engine.setError(null)
    props.onSettings({ ...props.settings, url })
    // The WebView is already alive: reload it in place. Otherwise the first boot() loads it.
    if (engine.isBooted()) await engine.open(url)
    // Defer so the page is already loading when the sheet dismisses.
    setTimeout(() => setShowSettings(false), 0)
  }

  const settingsSheet = (
    <SettingsView
      settings={props.settings}
      now={engine.now}
      draftUrl={draftUrl}
      confirmClose={confirmClose}
      hingeStatus={hingeContextRef.current.status}
      onDraftUrl={setDraftUrl}
      onSettings={props.onSettings}
      onConfirmClose={setConfirmClose}
      onClose={closeApp}
      onDone={() => setShowSettings(false)}
      onApplyUrl={() => void applyUrl()}
      onReload={() => engine.reload()}
      onTransport={(action) => void engine.runTransport(action)}
      onClearDisplay={engine.clearDisplay}
      onBackgroundAudio={(enabled) => engine.setBackgroundAudio(enabled)}
      onWakeLock={engine.setWakeLock}
    />
  )

  return (
    // The player *is* the page: no launch screen. The toolbar is the only chrome; the WebView
    // ignores the safe area, so the page runs edge to edge behind it. The settings sheet hangs
    // off this container so it survives the sheet presentation.
    <NavigationStack
      background="#09090b"
      statusBarHidden={true}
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
          hasUrl={props.settings.url !== ""}
          loading={engine.loading}
          error={engine.error}
        onBoot={() => void engine.boot()}
        onSettings={() => setShowSettings(true)}
        onRetry={() => void engine.open()}
        />
      )}
    </NavigationStack>
  )
}
