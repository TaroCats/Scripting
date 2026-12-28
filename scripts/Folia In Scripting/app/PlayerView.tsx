/** Player screen: owns UI-only state and wires the settings and queue sheets to the player engine. */
import {
  Device,
  NavigationStack,
  VStack,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "scripting"
import type { DeviceHingeContext, Settings } from "../shared/types"
import { appLogCount, appLogText, clearAppLog } from "./appLog"
import { PlayerSurface } from "./PlayerChrome"
import { QueueView } from "./QueueView"
import {
  createSettingsSheetSession,
  resetSettingsSheetSession,
  SettingsSheet,
  type SettingsSheetSession,
  type SettingsSheetSource,
  type SettingsViewProps,
} from "./SettingsView"
import { usePlayerEngine } from "./usePlayerEngine"

type SheetKind = "none" | "settings" | "queue"
/** Shape of Scripting's `onHingeChange` context (nested `hinge`), distinct from shared flat state. */
type ScriptingHingeContext = {
  hinge: {
    status: "closed" | "partiallyOpen" | "fullyOpen" | "unknown"
    angle: { degrees: number; radians: number }
  } | null
}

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
  // Owned by the host, NOT by SettingsView: even if Scripting's sheet presenter rebuilds the
  // content tree on a parent render, the selected tab and connection draft stay intact.
  const settingsSessionRef = useRef<SettingsSheetSession>(createSettingsSheetSession())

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
    onDone: () => { resetSettingsSheetSession(settingsSessionRef.current); setSheet("none") },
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
  const isPlaying = engine.now?.playing ?? false
  const cacheUsage = engine.cacheUsage
  const navidromeTotal = engine.queue?.navidromeTotal ?? null
  const lemonTotal = engine.queue?.lemonTotal ?? null
  const navidromeSynced = engine.queue?.tracks.length ?? 0
  // The sheet content element must keep one identity for the whole PlayerView lifetime.
  // Previously any settings/cache/log change created a new <SettingsView> element, which
  // re-presented the sheet and reset its local `tabIndex` to 0 (tabview 1). Live values now
  // travel through a stable source so SettingsView re-renders in place and keeps its tab,
  // connection draft and test result. Engine 500 ms ticks only notify when a value changed.
  const settingsPropsRef = useRef<SettingsViewProps | null>(null)
  settingsPropsRef.current = {
    settings: props.settings,
    isPlaying,
    hingeStatus,
    onSettings: (next) => actions.current.onSettings(next),
    onClose: () => actions.current.onClose(),
    onDone: () => actions.current.onDone(),
    onReload: () => actions.current.onReload(),
    onWebPreference: (web, changedField) => actions.current.onWebPreference(web, changedField),
    onTestConnection: (settings) => actions.current.onTestConnection(settings),
    onClearWebViewCache: () => actions.current.onClearWebViewCache(),
    onCleanupWebAssets: () => actions.current.onCleanupWebAssets(),
    onCopyLogs: () => actions.current.onCopyLogs(),
    onClearLogs: () => actions.current.onClearLogs(),
    logCount,
    onTransport: (action) => actions.current.onTransport(action),
    onClearDisplay: () => actions.current.onClearDisplay(),
    onWakeLock: (enabled) => actions.current.onWakeLock(enabled),
    onMixWithOthers: (enabled) => actions.current.onMixWithOthers(enabled),
    cacheUsage,
    onRefreshCache: () => actions.current.onRefreshCache(),
    onRescanCache: () => actions.current.onRescanCache(),
    onClearCache: (category) => actions.current.onClearCache(category),
    onClearAllCaches: () => actions.current.onClearAllCaches(),
    onMediaCache: (enabled) => actions.current.onMediaCache(enabled),
    onCacheLimit: (gb) => actions.current.onCacheLimit(gb),
    navidromeTotal,
    lemonTotal,
    navidromeSynced,
  }
  const settingsListenersRef = useRef<Set<(value: SettingsViewProps) => void>>(new Set())
  const settingsSheetSource = useMemo<SettingsSheetSource>(
    () => ({
      get: () => settingsPropsRef.current!,
      subscribe: (listener) => {
        settingsListenersRef.current.add(listener)
        return () => { settingsListenersRef.current.delete(listener) }
      },
    }),
    [],
  )
  useEffect(() => {
    const current = settingsPropsRef.current
    if (current == null) return
    for (const listener of settingsListenersRef.current) listener(current)
  }, [
    props.settings, isPlaying, hingeStatus, logCount, cacheUsage,
    navidromeTotal, lemonTotal, navidromeSynced,
  ])
  const settingsSheet = useMemo(
    () => <SettingsSheet source={settingsSheetSource} session={settingsSessionRef.current} />,
    [settingsSheetSource],
  )

  // engine.now ticks every 500 ms; without this memo the whole 1700-row queue List would be
  // rebuilt on every tick and the panel would stutter / jump while the user scrolls it.
  // Only a real queue snapshot change should re-create the sheet; the callback goes through a
  // ref so it always reaches the newest engine closure without invalidating the memo.
  const playQueueRef = useRef(engine.playQueue)
  playQueueRef.current = engine.playQueue
  const onSheetDone = useCallback(() => setSheet("none"), [])
  const queueSheet = useMemo(
    () => (
      <QueueView
        queue={engine.queue}
        onPlayIndex={(index) => playQueueRef.current(index)}
        onDone={onSheetDone}
      />
    ),
    [engine.queue, onSheetDone],
  )

  const sheetContent = useMemo(
    () => (sheet === "queue" ? queueSheet : settingsSheet),
    [sheet, queueSheet, settingsSheet],
  )
  const sheetPresented = sheet !== "none"
  const onSheetChanged = useCallback((presented: boolean) => {
    if (!presented) {
      resetSettingsSheetSession(settingsSessionRef.current)
      setSheet("none")
    }
  }, [])
  // Root cause of the settings reload: passing a fresh `sheet` object on every PlayerView
  // render (engine ticks, props.settings changes) makes Scripting's modal presenter rebuild
  // the sheet and remount SettingsView, resetting TabView to tab 0. Keep the presentation
  // object's identity stable for the whole time a given sheet is open; its content is already
  // stable and receives live values through `settingsSheetSource`.
  const sheetPresentation = useMemo(
    () => ({
      isPresented: sheetPresented,
      onChanged: onSheetChanged,
      content: sheetContent,
    }),
    [sheetPresented, onSheetChanged, sheetContent],
  )
  // Keep every NavigationStack prop stable across engine ticks / settings commits so the host
  // never re-applies the sheet modifier while the settings sheet is open.
  const onHingeChange = useCallback((_old: ScriptingHingeContext, next: ScriptingHingeContext) => {
    // Scripting's context nests status under `hinge`; shared state stays flat.
    const hinge = next?.hinge
    const status = hinge?.status ?? "closed"
    hingeContextRef.current = {
      status,
      angle: {
        degrees: hinge?.angle?.degrees ?? 0,
        radians: hinge?.angle?.radians ?? 0,
      },
    }
    setHingeStatus(status)
  }, [])

  return (
    // The player *is* the page: no launch screen. The toolbar is the only chrome; the WebView
    // ignores the safe area, so the page runs edge to edge behind it. The settings sheet hangs
    // off this container so it survives the sheet presentation.
    <NavigationStack
      background="#09090b"
      statusBarHidden={true}
      // Track fold state for the settings screen's hinge hint.
      // Scripting's context nests status under `hinge`; shared state stays flat.
      onHingeChange={onHingeChange}
      // Queue and settings entries live in the player's navigation toolbar.
      sheet={sheetPresentation}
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
          onSettings={() => setSheet("settings")}
          onQueue={() => setSheet("queue")}
          onRetry={() => void engine.open()}
        />
      )}
    </NavigationStack>
  )
}
