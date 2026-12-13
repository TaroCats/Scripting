/** Player screen: owns UI-only state and wires the settings sheet to the player engine. */
import { NavigationStack, VStack, useMemo, useRef, useState } from "scripting"
import type { DeviceHingeContext, Settings } from "../shared/types"
import { appLogCount, appLogText, clearAppLog } from "./appLog"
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
  // Bumping this recomputes logCount after a manual clear (the log buffer lives outside state).
  const [logRefresh, setLogRefresh] = useState(0)
  const logCount = useMemo(() => appLogCount(), [logRefresh])

  const closeApp = async () => {
    // Flush the page's playback history while the WebView is still mounted. The closing
    // placeholder unmounts it in a moment, after which evaluateJavaScript hits a dead view.
    await engine.flushRecentPlay()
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
      onWebPreference={(web) => {
        props.onSettings({ ...props.settings, web })
        void engine.setWebPreferenceAndReload(web)
      }}
      onTestConnection={(settings) => engine.testConnection(settings)}
      onClearWebViewCache={() => { void engine.clearWebViewCache() }}
      onCleanupWebAssets={() => engine.cleanupWebAssets()}
      onCopyLogs={() => { void Pasteboard.setString(appLogText()) }}
      onClearLogs={() => { clearAppLog(); setLogRefresh((n) => n + 1) }}
      logCount={logCount}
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
      navidromeTotal={engine.queue?.navidromeTotal ?? null}
      lemonTotal={engine.queue?.lemonTotal ?? null}
      navidromeSynced={engine.queue?.tracks.length ?? 0}
    />
  )

  // engine.now ticks every 500 ms; without this memo the whole 1700-row queue List would be
  // rebuilt on every tick and the panel would stutter / jump while the user scrolls it.
  // Only a real queue snapshot change should re-create the sheet; the callback goes through a
  // ref so it always reaches the newest engine closure without invalidating the memo.
  const playQueueRef = useRef(engine.playQueue)
  playQueueRef.current = engine.playQueue
  const queueSheet = useMemo(
    () => (
      <QueueView
        queue={engine.queue}
        onPlayIndex={(index) => playQueueRef.current(index)}
        onDone={() => setSheet("none")}
      />
    ),
    [engine.queue],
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
