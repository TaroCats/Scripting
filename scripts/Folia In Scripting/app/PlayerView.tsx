/** Player screen: owns UI-only state and wires the settings sheet to the player engine. */
import { Device, NavigationStack, VStack, useEffect, useMemo, useRef, useState } from "scripting"
import type { DeviceHingeContext, Settings } from "../shared/types"
import { appLogCount, appLogText, clearAppLog } from "./appLog"
import { PlayerSurface } from "./PlayerChrome"
import { QueueView } from "./QueueView"
import { SettingsView, type SettingsViewProps } from "./SettingsView"
import { usePlayerEngine } from "./usePlayerEngine"

type SheetKind = "none" | "settings" | "queue"

/** Sheet callbacks, held behind a ref so the sheet element stays stable across engine ticks. */
type SettingsActions = Pick<
  SettingsViewProps,
  | "onSettings" | "onClose" | "onDone" | "onReload" | "onWebPreference" | "onTestConnection"
  | "onClearWebViewCache" | "onCleanupWebAssets" | "onCopyLogs" | "onClearLogs"
  | "onTransport" | "onClearDisplay" | "onWakeLock" | "onMixWithOthers"
  | "onRefreshCache" | "onRescanCache" | "onClearCache" | "onClearAllCaches" | "onMediaCache" | "onCacheLimit"
>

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

  // Follow the device's physical orientation unless the user pins the app to portrait.
  useEffect(() => {
    Device.supportedInterfaceOrientations = props.settings.keepPortrait ? ["portrait"] : ["all"]
  }, [props.settings.keepPortrait])
  // Hand the orientation back to the user's system setting when the player screen goes away.
  useEffect(() => () => {
    Device.supportedInterfaceOrientations = Device.userConfiguredInterfaceOrientations
  }, [])

  const closeApp = async () => {
    // Flush the page's playback history while the WebView is still mounted. The closing
    // placeholder unmounts it in a moment, after which evaluateJavaScript hits a dead view.
    await engine.flushRecentPlay()
    setClosing(true)
    setTimeout(() => props.onClose(), 60)
  }

  // All sheet callbacks are rebuilt from the current closure every render but held behind a
  // stable ref, so the memoised sheet element can survive engine state ticks without ever
  // calling a stale engine/settings function.
  const buildActions = (): SettingsActions => ({
    onSettings: props.onSettings,
    onClose: closeApp,
    onDone: () => setSheet("none"),
    onReload: () => engine.reload(),
    onWebPreference: (web, changedField) => {
      props.onSettings({ ...props.settings, web })
      void engine.setWebPreference(web, changedField)
    },
    onTestConnection: (settings) => engine.testConnection(settings),
    onClearWebViewCache: () => { void engine.clearWebViewCache() },
    onCleanupWebAssets: () => engine.cleanupWebAssets(),
    onCopyLogs: () => {
      try {
        void Pasteboard.setString(appLogText())
      } catch (error) {
        console.log("Folia: copy logs failed " + String(error))
      }
    },
    onClearLogs: () => { clearAppLog(); setLogRefresh((n) => n + 1) },
    onTransport: (action) => void engine.runTransport(action),
    onClearDisplay: () => engine.clearDisplay(),
    onWakeLock: (enabled) => engine.setWakeLock(enabled),
    onMixWithOthers: (enabled) => engine.setMixWithOthers(enabled),
    onRefreshCache: () => engine.refreshCacheUsage(),
    onRescanCache: () => engine.rescanCache(),
    onClearCache: (category) => engine.clearCacheCategory(category),
    onClearAllCaches: () => engine.clearAllCaches(),
    onMediaCache: (enabled) => engine.setMediaCache(enabled),
    onCacheLimit: (gb) => engine.setCacheLimitGb(gb),
  })
  const actionsRef = useRef<SettingsActions>(buildActions())
  actionsRef.current = buildActions()
  const actions = actionsRef
  // engine.now ticks every 500 ms. Rebuilding the sheet element on every tick re-rendered the
  // whole SettingsView twice a second and re-ran its mount-time cache scan whenever the host
  // re-presented the sheet. Only real settings/UI state changes should recreate it.
  const isPlaying = engine.now?.playing ?? false
  const cacheUsage = engine.cacheUsage
  const navidromeTotal = engine.queue?.navidromeTotal ?? null
  const lemonTotal = engine.queue?.lemonTotal ?? null
  const navidromeSynced = engine.queue?.tracks.length ?? 0
  const settingsSheet = useMemo(
    () => (
      <SettingsView
        settings={props.settings}
        isPlaying={isPlaying}
        confirmClose={confirmClose}
        hingeStatus={hingeStatus}
        onSettings={(next) => actions.current.onSettings(next)}
        onConfirmClose={setConfirmClose}
        onClose={() => actions.current.onClose()}
        onDone={() => actions.current.onDone()}
        onReload={() => actions.current.onReload()}
        onWebPreference={(web, changedField) => actions.current.onWebPreference(web, changedField)}
        onTestConnection={(settings) => actions.current.onTestConnection(settings)}
        onClearWebViewCache={() => actions.current.onClearWebViewCache()}
        onCleanupWebAssets={() => actions.current.onCleanupWebAssets()}
        onCopyLogs={() => actions.current.onCopyLogs()}
        onClearLogs={() => actions.current.onClearLogs()}
        logCount={logCount}
        onTransport={(action) => actions.current.onTransport(action)}
        onClearDisplay={() => actions.current.onClearDisplay()}
        onWakeLock={(enabled) => actions.current.onWakeLock(enabled)}
        onMixWithOthers={(enabled) => actions.current.onMixWithOthers(enabled)}
        cacheUsage={cacheUsage}
        onRefreshCache={() => actions.current.onRefreshCache()}
        onRescanCache={() => actions.current.onRescanCache()}
        onClearCache={(category) => actions.current.onClearCache(category)}
        onClearAllCaches={() => actions.current.onClearAllCaches()}
        onMediaCache={(enabled) => actions.current.onMediaCache(enabled)}
        onCacheLimit={(gb) => actions.current.onCacheLimit(gb)}
        navidromeTotal={navidromeTotal}
        lemonTotal={lemonTotal}
        navidromeSynced={navidromeSynced}
      />
    ),
    [
      props.settings, isPlaying, confirmClose, hingeStatus, logCount, cacheUsage,
      navidromeTotal, lemonTotal, navidromeSynced,
    ],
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
