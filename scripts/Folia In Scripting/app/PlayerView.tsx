/** Player screen: owns UI-only state and wires the settings sheet to the player engine. */
import { NavigationStack, VStack, useRef, useState } from "scripting"
import type { DeviceHingeContext, Settings } from "../shared/types"
import { PlayerSurface } from "./PlayerChrome"
import { QueueView } from "./QueueView"
import { SettingsView } from "./SettingsView"
import { usePlayerEngine } from "./usePlayerEngine"

type SheetKind = "none" | "settings" | "queue"

export function PlayerView(props: {
  settings: Settings
  onSettings: (settings: Settings) => void
  /** Quits the whole script/app. */
  onClose: () => void
}) {
  const engine = usePlayerEngine(props.settings)
  const [confirmClose, setConfirmClose] = useState(false)
  /** One sheet slot at the root; switch its content between settings and the play queue. */
  const [sheet, setSheet] = useState<SheetKind>("none")
  /** Unmount the WebView view before dispose() so no renderer touches a destroyed controller. */
  const [closing, setClosing] = useState(false)
  const hingeContextRef = useRef<DeviceHingeContext>({
    status: "closed",
    angle: { degrees: 0, radians: 0 },
  })
  // Mirror the hinge status into state so chrome offsets react to unfold/fold in real time.
  const [hingeStatus, setHingeStatus] = useState<DeviceHingeContext["status"]>("closed")

  const closeApp = () => {
    setClosing(true)
    setTimeout(() => props.onClose(), 60)
  }

  const settingsSheet = (
    <SettingsView
      settings={props.settings}
      now={engine.now}
      confirmClose={confirmClose}
      hingeStatus={hingeStatus}
      onSettings={props.onSettings}
      onConfirmClose={setConfirmClose}
      onClose={closeApp}
      onDone={() => setSheet("none")}
      onReload={() => engine.reload()}
      onTransport={(action) => void engine.runTransport(action)}
      onClearDisplay={engine.clearDisplay}
      onBackgroundAudio={(enabled) => engine.setBackgroundAudio(enabled)}
      onWakeLock={engine.setWakeLock}
      onMixWithOthers={(enabled) => engine.setMixWithOthers(enabled)}
      cacheUsage={engine.cacheUsage}
      onRefreshCache={engine.refreshCacheUsage}
      onClearCache={engine.clearCacheCategory}
      onClearAllCaches={engine.clearAllCaches}
      onMediaCache={engine.setMediaCache}
      onCacheLimit={engine.setCacheLimitGb}
    />
  )

  const queueSheet = (
    <QueueView
      queue={engine.queue}
      onPlayIndex={(index) => engine.playQueue(index)}
      onDone={() => setSheet("none")}
    />
  )

  const sheetContent = sheet === "queue" ? queueSheet : settingsSheet

  return (
    // The player *is* the page: no launch screen. The toolbar is the only chrome; the WebView
    // ignores the safe area, so the page runs edge to edge behind it. The settings sheet hangs
    // off this container so it survives the sheet presentation.
    <NavigationStack
      background="#09090b"
      statusBarHidden={true}
      // Track fold state so DUO can shift the floating chrome only while unfolded.
      // Scripting's context nests status under `hinge`; shared state stays flat.
      onHingeChange={(_old, next) => {
        const status = next?.hinge?.status ?? "closed"
        hingeContextRef.current = {
          status,
          angle: {
            degrees: next?.hinge?.angle?.degrees ?? 0,
            radians: next?.hinge?.angle?.radians ?? 0,
          },
        }
        setHingeStatus(status)
      }}
      // The nav bar's hit-test strip covers the page top and swallowed Folia's own
      // top-left back-button taps. Hide it at the root (like statusBarHidden); settings
      // now floats as a top-right button in PlayerChrome instead of a toolbar item.
      navigationBarVisibility="hidden"
      sheet={{
        isPresented: sheet !== "none",
        onChanged: (presented: boolean) => { if (!presented) setSheet("none") },
        content: sheetContent,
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
          hingeStatus={hingeStatus}
          onBoot={() => void engine.boot()}
          onSettings={() => setSheet("settings")}
          onQueue={() => setSheet("queue")}
          onRetry={() => void engine.open()}
        />
      )}
    </NavigationStack>
  )
}
