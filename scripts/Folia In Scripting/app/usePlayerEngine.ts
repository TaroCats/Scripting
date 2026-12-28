/**
 * Player engine: WebView lifecycle, bridge state, transport, timers and system integration.
 *
 * UI-only state (text field, sheets, confirmation) stays in PlayerView. Everything that
 * survives a re-render or talks to a native host lives here.
 */
import { useEffect, useRef, useState, Widget } from "scripting"
import { onRemoteSettings } from "../shared/cloudSettings"
import {
  clearPendingCommands,
  clearResumeSnapshot,
  KEY_SESSION,
  loadSettings,
  normalizePlayback,
  readPendingCommands,
  readPlayback,
  readQueue,
  readResumeSnapshot,
  withScheme,
  writeArtwork,
  writePlayback,
  writeQueue,
  writeResumeSnapshot,
} from "../shared/storage"
import type { CacheCategory, CacheUsage, PlaybackState, QueueSnapshot, Settings, TransportAction, WebPreferences } from "../shared/types"
import { buildWebPreferenceLiveScript, buildWebPreferencesScript, isLiveWebPreference } from "../shared/webPreferences"
import { flushAppLog } from "./appLog"
import { refreshArtwork } from "./artwork"
import {
  currentCacheUsage,
  ensureCacheStats,
  initCacheStats,
  refreshCacheStats,
  subscribeCacheStats,
} from "./cacheStats"
import { lemonPing } from "./lemonClient"
import { startLocalServer, type LocalServer } from "./localServer"
import { configureNativePlayer, disposeNativePlayer, getPlayMode, handleNativeCommand, nativeTransportReady, playQueueIndex, refreshNativeNowPlaying, resumePlayback, sendCacheCommand, setCacheUsageSink, setMediaCacheEnabled, setNativeMixWithOthers, setQueueSink, transportNativeQueue, transportNativeToggle } from "./nativePlayer"
import { ping as navidromePing } from "./navidromeClient"
import { deactivateLemonQueue, loadLemonLibrary } from "./lemonQueue"
import { deactivateNavidromeQueue, loadNavidromeLibrary } from "./navidromeQueue"
import { clearRemoteCommands, publishNowPlaying } from "./nowPlaying"
import { playerRuntime } from "./playerRuntime"
import { cleanupUnusedWebAssets, type WebAssetsReport } from "./webAssets"
import { startWebBundleWatcher, type WebBundleWatcher } from "./webBundleWatch"
import { createController, installControllerHooks, VIEWPORT_RESET_SCRIPT } from "./webview"

/** Ordered startup phases surfaced by the boot progress screen. */
export type BootStage = "server" | "bridges" | "session" | "page" | "ready"

/**
 * Bake the native-route flag into the page URL so the documentStart bridge reads the
 * correct value before React mounts its audio bridge. `handleNativeCommand` drops every
 * command while `enabled` is false, so the engine is also activated before loadURL().
 */
function withNativeFlag(base: string, enabled: boolean): string {
  const stripped = base.replace(/([?&])__foliaNative=[01](?:&|$)/g, "$1").replace(/[?&]$/, "")
  const sep = stripped.includes("?") ? "&" : "?"
  return stripped + sep + "__foliaNative=" + (enabled ? "1" : "0")
}

/**
 * Remove any legacy real-protocol config baked into the page URL by older builds. The
 * documentStart bridge now injects a virtual same-origin mirror config instead (BRIDGE_NATIVE),
 * so a real Navidrome address/account is never handed to the page. Stripping here also guarantees
 * a reload never stacks stale `__foliaNavi` parameters. Both music backends are now served by the
 * app-owned mirror, so this is intentionally source-agnostic.
 */
function stripLegacyNavidromeParam(base: string): string {
  return base.replace(/([?&])__foliaNavi=[^&]*(?:&|$)/g, "$1").replace(/[?&]$/, "")
}

export function usePlayerEngine(settings: Settings) {
  const [loading, setLoading] = useState(true)
  const [queue, setQueue] = useState<QueueSnapshot | null>(() => readQueue())
  // Read the in-memory snapshot only — the JSON file and directory scans live on the
  // background thread (cacheStats). A failed snapshot falls back to zeroed buckets.
  const [cacheUsage, setCacheUsage] = useState<CacheUsage>(() => currentCacheUsage())
  const [bootStage, setBootStage] = useState<BootStage>("server")
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState<PlaybackState | null>(readPlayback)

  const controllerRef = useRef<WebViewController | null>(null)
  const localServerRef = useRef<LocalServer | null>(null)
  const cacheStatsUnsubRef = useRef<(() => void) | null>(null)
  const sessionRef = useRef<string | null>(null)
  /** Bundle watcher: reloads the page when a newly synced web bundle lands on disk. */
  const bundleWatcherRef = useRef<WebBundleWatcher | null>(null)
  /** True while open() is loading a document, so a second reload request waits instead of racing. */
  const openingRef = useRef(false)
  /** A reload requested while open() was in flight; runs exactly once when that load settles. */
  const pendingOpenRef = useRef(false)
  const booted = useRef(false)
  /** Set at the start of shutdown so late timers cannot touch a disposed WebView. */
  const closed = useRef(false)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const meta = useRef({
    key: "",
    publishAt: 0,
    widgetAt: 0,
    playing: false,
    last: null as PlaybackState | null,
    artworkUrl: "",
  })
  /**
   * Boot-time resume is one-shot: the first app-owned queue sink (emitted right after the
   * controller is installed) restores the saved song. A later page/settings reload re-runs
   * syncMusicLibrary but must NOT restore a second time.
   */
  const resumeArmed = useRef(true)
  /**
   * Suppress resume writes while a silent restore settles. The "loaded" frame a new source emits
   * reports position 0 before onReadyToPlay applies the saved seek; persisting that frame would
   * destroy the exact progress we just restored.
   */
  const resumeGuardUntil = useRef(0)
  /** Last library source installed, used to invalidate a resume record across a backend switch. */
  const lastLibrarySource = useRef<"navidrome" | "lemon" | null>(null)

  if (controllerRef.current == null) controllerRef.current = createController()
  const controller = controllerRef.current

  /**
   * Every transport command — from the widget intent, the settings sheet or a queued pending
   * command — is executed by the APP's native player, never by driving JS in the page. The web
   * view is a state mirror + command source only (the project's iron rule): the real AVPlayer,
   * queue and toggle state all live here. This is why there is no `evaluateJavaScript` fallback
   * any more: a backgrounded / not-yet-mounted page has no say in what actually plays.
   */
  const executeTransport = async (action: TransportAction): Promise<string> => {
    if (closed.current) return "error"
    if (!nativeTransportReady()) {
      console.log("Folia: transport ignored, native player not ready")
      return "error"
    }
    try {
      // One line per widget transport: if a skip ever kills the script again, the CLI log shows
      // the exact command and whether it ran on the main thread right before the crash.
      console.log("Folia: transport " + action + " main=" + String(typeof Thread !== "undefined" && Thread.isMainThread))
      if (action === "toggle") {
        transportNativeToggle()
        return "native"
      }
      // next / prev resolve against the app-owned queue so the widget, the log and AVPlayer
      // all move to the same song. No app queue (e.g. library disabled) is an honest "none".
      return transportNativeQueue(action) ? "native" : "none"
    } catch (error) {
      console.log("Folia: native transport failed", String(error))
      return "error"
    }
  }

  // Widget taps can arrive in bursts. Serialising them keeps one reloading page from
  // receiving several overlapping evaluations, and keeps a slow handler from stacking up.
  const transportTail = useRef<Promise<string>>(Promise.resolve(""))
  const runTransport = (action: TransportAction): Promise<string> => {
    const task = transportTail.current.then(() => executeTransport(action))
    transportTail.current = task.catch(() => "error")
    return task
  }

  /**
   * AVPlayer creation, MediaPlayer.nowPlayingInfo writes and Widget.reloadAll are
   * MAIN-THREAD-ONLY on iOS. A ScriptSession handler is a system callback and may be dispatched
   * on a background queue (Scripting docs: "some system callbacks run off-main"). Running a skip
   * from that queue created AVPlayer / wrote the lock-screen panel off-main, which killed the
   * whole script with no JS stack trace — exactly the widget-next crash. Bridge every widget
   * transport onto the main thread and carry the async result back. Thread is a global runtime
   * API; access it defensively so an older runtime without it still works (JS is main-thread by
   * default there).
   */
  const runTransportOnMain = (action: TransportAction): Promise<string> => {
    if (typeof Thread === "undefined" || Thread.isMainThread !== false) return runTransport(action)
    return new Promise<string>((resolve) => {
      const fail = (error: unknown) => {
        console.log("Folia: transport main failed", String(error))
        resolve("error")
      }
      try {
        Thread.runInMain(() => {
          try {
            void runTransport(action).then(resolve, fail)
          } catch (error) {
            fail(error)
          }
        })
      } catch (error) {
        fail(error)
      }
    })
  }

  /**
   * Persist the boot-resume record from one app-owned state sample. Kept separate from
   * writePlayback(): the widget display snapshot needs no id/source, while resume does.
   * Corrupt/partial samples (no trackId, or a stale restored frame) are skipped rather than
   * overwriting a good record with an empty one.
   */
  const persistResume = (state: PlaybackState, at: number): void => {
    if (at < resumeGuardUntil.current) return
    const key = typeof state.trackId === "string" ? state.trackId : ""
    if (!key) return
    const id = key.indexOf("navidrome:") === 0 ? key.slice("navidrome:".length) : key
    if (!id) return
    writeResumeSnapshot({
      id,
      source: settingsRef.current.musicLibraryType,
      title: state.title,
      artist: state.artist,
      album: state.album,
      artwork: state.artwork,
      position: state.position,
      duration: state.duration,
      playing: state.playing,
      savedAt: at,
      playMode: getPlayMode(),
    })
  }

  /**
   * Called by the first app-owned queue sink at boot, i.e. synchronously after the selected
   * controller is installed and the cached library is pushed. Triggering resume from here (not
   * from the WebView `onFinish` callback) keeps the first fetch on the main JS execution queue —
   * the exact constraint behind the "Timer requires its active script..." stall.
   */
  const restoreFromQueueSink = (source: "navidrome" | "lemon") => {
    if (!resumeArmed.current) return
    resumeArmed.current = false
    const snapshot = readResumeSnapshot()
    if (snapshot == null) return
    if (snapshot.source !== source) {
      console.log("Folia resume: skipped, saved source " + snapshot.source + " != current " + source)
      return
    }
    // Guard the settle window: a Lemon ticket resolve plus AVPlayer ready can take several
    // seconds, and a "loaded" frame reports position 0 until onReadyToPlay applies the seek.
    resumeGuardUntil.current = Date.now() + 15000
    if (!resumePlayback(snapshot)) {
      console.log("Folia resume: no queue accepted the saved song " + snapshot.id)
    }
  }

  /**
   * Absolute URL of the app's own Subsonic mirror for the current track's cover. The native
   * cover cache (UIImage.fromURL) runs in the app process and cannot refresh the short-lived
   * token in Lemon's raw cover link or attach Navidrome's auth headers. The mirror re-reads live
   * credentials on every request and proxies the bytes, so the lock-screen / control-bar cover
   * stays valid. Returns "" when there is no stable track id (raw URL stays the fallback).
   */
  const nativeCoverDownloadUrl = (state: PlaybackState): string => {
    const server = localServerRef.current
    const rawId = typeof state.trackId === "string" ? state.trackId : ""
    if (server == null || !rawId) return ""
    // emit() prefixes bare ids with "navidrome:" for the page's song key; strip it so both
    // Navidrome numeric ids and Lemon index ids reach getCoverArt in their native form.
    const id = rawId.indexOf("navidrome:") === 0 ? rawId.slice("navidrome:".length) : rawId
    if (!id) return ""
    return server.url.replace(/\/+$/, "") + "/api/mirror/rest/getCoverArt?id=" +
      encodeURIComponent(id) + "&size=600"
  }

  const handleState = (raw: any) => {
    const state = normalizePlayback(raw)
    if (state == null) return
    const m = meta.current
    // `canNext` / `canPrev` belong in the key: the widget decides whether to draw the skip
    // buttons from them, and they only flip when the page (re)registers its handlers.
    const key =
      state.title +
      "|" +
      state.artist +
      "|" +
      (state.playing ? "1" : "0") +
      (state.canNext ? "|n" : "") +
      (state.canPrev ? "|p" : "")
    const changed = key !== m.key
    const nowMs = Date.now()
    m.last = state

    if (changed) {
      m.key = key
      setNow(state)
    }
    if (changed || nowMs - m.publishAt > 5000) {
      m.publishAt = nowMs
      writePlayback(state)
      // Persist on every track / play-pause change and at the same 5 s cadence as the display
      // snapshot. No extra timer is added to the 500 ms state path.
      persistResume(state, nowMs)
    }
    // The native engine owns the Now Playing panel and cover art; there is no Web Audio route
    // any more, so the page must never publish a competing (cover-less) entry here.
    // Download through the local mirror (live token / auth) while keeping the raw artwork URL as
    // the cache identity — NativeControls matches `coverInfo.url === state.artwork`, so changing
    // the identity would hide the cover even though the file exists. When the raw URL is empty
    // but we still have a track id, fall back to the mirror URL as both identity and source so
    // the lock-screen panel is not left blank on a cold start with a not-yet-ready token.
    const coverDownload = nativeCoverDownloadUrl(state)
    const coverIdentity = state.artwork || coverDownload
    if (coverIdentity !== m.artworkUrl) {
      m.artworkUrl = coverIdentity
      void refreshArtwork(coverIdentity, state, false, coverDownload || undefined)
    }
    if (state.playing !== m.playing) {
      m.playing = state.playing
      // Play/pause is a user action: refresh the widget immediately, no throttle.
      Widget.reloadAll()
      m.widgetAt = nowMs
      Device.setWakeLockEnabled(settingsRef.current.keepAwake && state.playing)
    } else if (changed && nowMs - m.widgetAt > 15000) {
      m.widgetAt = nowMs
      Widget.reloadAll()
    }
    if (changed) setError(null)
  }

  const open = async (targetUrl?: string) => {
    if (closed.current) return
    // A bundle update (or a second reload request) can arrive while a load is still in flight.
    // Loading twice would race two documents in one WebView, so defer instead and run exactly
    // one more open when the in-flight one settles.
    if (openingRef.current) {
      pendingOpenRef.current = true
      return
    }
    openingRef.current = true
    try {
      // The frontend is bundled in web/ and served locally - no online site needed.
      // A caller may still pass an explicit URL (kept for diagnostics / compatibility).
      let url = targetUrl
      if (!url) {
        try {
          if (localServerRef.current == null) localServerRef.current = startLocalServer()
          url = localServerRef.current.url
        } catch (error) {
          console.log("Folia: local server failed", String(error))
          setLoading(false)
          setError("本地网页服务启动失败：" + String(error))
          return
        }
      }
      if (!url) {
        setLoading(false)
        setError("还没有填写网页地址")
        return
      }
      // The native-route flag must be in the URL, not only assigned after load: the page's
      // audio bridge reads it on mount and decides then whether to hand audio to AVPlayer.
      url = withNativeFlag(url, settingsRef.current.nativePlayback)
      url = stripLegacyNavidromeParam(url)
      setLoading(true)
      setError(null)
      try {
        const ok = await controller.loadURL(url).catch(() => false)
        if (closed.current) return
        await controller.evaluateJavaScript(VIEWPORT_RESET_SCRIPT)
        setLoading(false)
        if (!ok) setError("打不开这个地址，检查网络或网址")
      } catch (error) {
        // loadURL can throw synchronously once the controller is disposed.
        console.log("Folia: open failed", String(error))
      }
    } finally {
      openingRef.current = false
      if (pendingOpenRef.current && !closed.current) {
        pendingOpenRef.current = false
        void open()
      }
    }
  }

  /** Replay widget commands that arrived while this script was not running. */
  const applyPendingCommands = () => {
    let pending: ReturnType<typeof readPendingCommands> = []
    try {
      pending = readPendingCommands()
      // Clear unconditionally, including entries readPendingCommands dropped as stale: a dead
      // command must not sit in shared storage being re-read on every boot.
      clearPendingCommands()
    } catch (error) {
      console.log("Folia: pending command read failed", String(error))
      return
    }
    if (pending.length === 0) return
    // Wait for the page to settle; the queue is replayed in order with a small gap so a
    // double skip is not swallowed by the player's own transition guard.
    const schedule = () => {
      pending.forEach((command, index) => {
        try {
          setTimeout(() => {
            void runTransport(command.action)
          }, 1200 + index * 600)
        } catch (error) {
          console.log("Folia: pending command schedule failed", String(error))
        }
      })
    }
    try {
      if (typeof Thread === "undefined" || Thread.isMainThread !== false) schedule()
      else Thread.runInMain(schedule)
    } catch (error) {
      console.log("Folia: pending command main dispatch failed", String(error))
      schedule()
    }
  }

  /**
   * Opt-in native audio route. Telling the page first matters: its audio bridge reads
   * `__foliaNativeMode` before deciding whether to play through the Web Audio graph.
   */
  const applyNativeMode = (enabled: boolean) => {
    if (closed.current) return
    void controller
      .evaluateJavaScript(`window.__foliaNativeMode = ${enabled ? "true" : "false"}`)
      .catch((error) => console.log("Folia: native mode flag failed", String(error)))
    handleNativeCommand({
      cmd: "activate",
      enabled,
      mixWithOthers: settingsRef.current.mixWithOthers,
    })
  }

  /** Toggle mix-with-others without a page reload: only reconfigures the audio session. */
  const setMixWithOthers = (value: boolean) => {
    settingsRef.current.mixWithOthers = value
    setNativeMixWithOthers(value)
  }

  // --- Cache management (web build owns the bytes; native UI drives the same service) --------
  /**
   * Settings opens piggyback on the cheap persisted-snapshot read. Incremental cache
   * events keep the snapshot current, so opening the sheet never forces a directory scan.
   */
  const refreshCacheUsage = () => {
    try {
      void ensureCacheStats()
    } catch (error) {
      // Called from the settings sheet's mount effect. A failure must never abort the effect.
      console.log("Folia: refresh cache failed " + String(error))
    }
  }
  /**
   * Manual "rescan" from settings: force one full background directory rebuild so cache files
   * written outside cacheStore (older builds, restored backups) are reconciled into the JSON
   * snapshot. The scan runs off the main thread; the refreshed usage arrives via the subscription.
   */
  const rescanCache = () => {
    try {
      void refreshCacheStats()
    } catch (error) {
      console.log("Folia: rescan cache failed " + String(error))
    }
  }
  /** Native end-of-track cache writes must follow the same switch as the page's cache service. */
  useEffect(() => {
    setMediaCacheEnabled(settings.mediaCacheEnabled)
  }, [settings.mediaCacheEnabled])
  /** Clear one cache category, then the page reports the new usage. */
  const clearCacheCategory = (category: CacheCategory) => sendCacheCommand("clear", { category })
  /** Clear every cache bucket (keeps song comments, matching the old web "clear all"). */
  const clearAllCaches = () => sendCacheCommand("clearAll")
  /** Toggle the web media-cache setting (arrives via a fresh usage push). */
  const setMediaCache = (enabled: boolean) => sendCacheCommand("mediaCache", { enabled })
  /** Set the web media-cache ceiling in GB (0 = no limit). */
  const setCacheLimitGb = (gb: number) => sendCacheCommand("cacheLimit", { gb })

  /** Play a mirrored queue row: hand the index to the page, which resolves the real source. */
  const playQueue = (index: number) => {
    if (closed.current) return
    playQueueIndex(index)
  }

  /**
   * Install exactly one app-owned queue: Navidrome OR Lemon, never both. Each loader registers
   * itself as the native controller; deactivating the other first guarantees a stale controller
   * cannot survive a library-type switch. A load already in flight aborts itself when its config
   * no longer matches (both loaders check this), so rapid switching is safe.
   */
  const syncMusicLibrary = () => {
    try {
      const s = settingsRef.current
      const restoreSource = s.musicLibraryType
      if (lastLibrarySource.current != null && lastLibrarySource.current !== restoreSource) {
        // A saved id only means something in the queue that produced it. Switching Navidrome ↔
        // Lemon would otherwise resolve it against the wrong library (or trigger a bogus lookup),
        // so invalidate the record. The first boot has no previous source and is left intact.
        clearResumeSnapshot()
      }
      lastLibrarySource.current = restoreSource
      const sink = (snapshot: QueueSnapshot) => {
        try {
          writeQueue(snapshot)
          if (!closed.current) setQueue(snapshot)
        } catch (error) {
          console.log("Folia: queue sink failed " + String(error))
        }
        // A sink call always follows setNativeQueueController() in both loaders, so this is the
        // earliest safe point to restore: the first fetch of a resume is issued on the main JS
        // execution queue from the boot flow, never from a WebView callback.
        restoreFromQueueSink(restoreSource)
      }
      if (s.musicLibraryType === "lemon") {
        deactivateNavidromeQueue()
        if (s.lemonEnabled) void loadLemonLibrary(s, sink)
        else deactivateLemonQueue()
      } else {
        deactivateLemonQueue()
        if (s.navidromeEnabled) void loadNavidromeLibrary(s, sink)
        else deactivateNavidromeQueue()
      }
    } catch (error) {
      // "保存" / reload calls this synchronously from the settings sheet; a bad stored library
      // snapshot must not escape into the button handler and terminate the script.
      console.log("Folia: sync library failed " + String(error))
    }
  }

  const boot = async () => {
    if (booted.current) return
    booted.current = true
    // Phase 1: bring up the bundled local web server first; open() reuses it. Reporting each
    // phase gives the boot screen honest progress instead of a single "loading" capsule.
    setBootStage("server")
    // Warm cache statistics on a background thread before the page can issue cache
    // requests. This cold-start pass does ONE full directory scan so cache files written
    // before this build (or outside cacheStore) are reconciled into the JSON snapshot;
    // the scan is off the main thread, so nothing here stalls the boot UI.
    void initCacheStats().catch((error: any) =>
      console.log("Folia: cache stats init failed " + String(error)))
    try {
      if (localServerRef.current == null) localServerRef.current = startLocalServer()
    } catch (error) {
      console.log("Folia: local server failed", String(error))
      setLoading(false)
      setError("本地网页服务启动失败：" + String(error))
      return
    }

    setBootStage("bridges")
    // The page keeps running while the app is off screen: never let WebKit suspend it.
    await controller.setSettings({ inactiveSchedulingPolicy: "none" }).catch((e) => {
      console.log("Folia: inactiveSchedulingPolicy failed", String(e))
    })

    // The wake lock follows playback, not merely the keep-awake preference.
    Device.setWakeLockEnabled(settingsRef.current.keepAwake && (readPlayback()?.playing ?? false))

    const finish = (event: any) => {
      try {
        if (event != null && event.isMainFrame === false) return
        setLoading(false)
        setBootStage("ready")
        // Re-apply after every (re)load: a fresh document loses a flag assigned by JS.
        // With the flag also in the URL this is now only a reinforcing write.
        applyNativeMode(settingsRef.current.nativePlayback)
        // The page DOM is ready now. Commands queued while the script was closed must wait
        // for this moment — a fixed timer after loadURL could fire before Folia mounts its
        // skip controls, which surfaced as a false "网页没有提供" on widget taps.
        applyPendingCommands()
        // NOTE: the Lemon revision check is intentionally NOT triggered from this onFinish
        // callback. A WebView event callback's active script is not on the main JS execution queue,
        // so a Timer-backed fetch() started here throws "Timer requires its active script on the
        // main JS execution queue" and stalls ~12-20s. loadLemonLibrary() already starts the
        // fire-and-forget refresh synchronously from the boot main flow (same as the Navidrome
        // queue, which never has this problem), so there is nothing to release on page ready.
      } catch (error) {
        console.log("Folia: page finish handler failed", String(error))
      }
    }
    const fail = (event: any) => {
      try {
        if (event != null && event.isMainFrame === false) return
        setLoading(false)
        setError("加载失败" + (event?.error?.message ? "：" + event.error.message : ""))
      } catch (error) {
        console.log("Folia: page fail handler failed", String(error))
      }
    }
    await installControllerHooks(controller, {
      onFinish: finish,
      onFail: fail,
      onTerminated: () => {
        try {
          if (closed.current) return
          console.log("Folia: web content process terminated, reloading")
          const schedule = () => setTimeout(() => void open(), 300)
          if (typeof Thread === "undefined" || Thread.isMainThread !== false) schedule()
          else Thread.runInMain(schedule)
        } catch (error) {
          console.log("Folia: terminated handler failed", String(error))
        }
      },
      onState: handleState,
      onNativeCommand: (raw) => {
        try {
          handleNativeCommand(raw)
        } catch (error) {
          console.log("Folia: native command callback failed", String(error))
        }
      },
    })
    configureNativePlayer(controller, handleState)
    // Queue UI sink: page-pushed queue snapshots update the native list in real time.
    setQueueSink((snapshot) => setQueue(snapshot))
    // Cache UI sink: page-pushed cache usage is recorded into the JSON stats store by
    // nativePlayer; the sheet is refreshed exclusively from the stats subscription so
    // there is a single source of truth for the displayed numbers.
    setCacheUsageSink(null)
    if (cacheStatsUnsubRef.current == null) {
      cacheStatsUnsubRef.current = subscribeCacheStats((usage) => setCacheUsage(usage))
    }
    // CRITICAL: arm the native engine BEFORE the page loads. handleNativeCommand drops
    // every command while `enabled` is false; if the page posts its "load" on mount
    // before loadFinish activates the engine, the song is silently lost — which was the
    // root cause of no Now Playing / no progress / no visualizer on the native route.
    handleNativeCommand({
      cmd: "activate",
      enabled: settingsRef.current.nativePlayback,
      mixWithOthers: settingsRef.current.mixWithOthers,
    })

    // App-owned mode: the selected backend (Navidrome or Lemon) builds the song list itself and
    // registers as the native queue controller, so skip / queue tap / end-of-song wrap all route
    // through the app queue. Falls back to the page queue when the selected backend is disabled.
    syncMusicLibrary()

    setBootStage("session")
    // Widget buttons talk to this instance through ScriptSession. A script identity owns a
    // single register slot (duplicate registration throws SCRIPT_SESSION_BUSY), so guard it:
    // a failed re-registration must never abort boot and leave the page unloaded.
    if (typeof ScriptSession !== "undefined") {
      try {
        const sessionId = ScriptSession.register(async (message: any) => {
          // Never let an exception escape into ScriptSession: the extension sees a handler
          // failure and retries, which is how a single bad tap turns into a crash loop.
          try {
            if (closed.current) return { ok: false, result: "closed" }
            const action = message?.action
            if (action === "toggle" || action === "next" || action === "prev") {
              const result = await runTransportOnMain(action)
              return { ok: result === "native", result }
            }
            if (action === "reload") {
              setBootStage("page")
              void open()
              return { ok: true, result: "reload" }
            }
            return { ok: false, result: "unknown" }
          } catch (error) {
            console.log("Folia: session command failed " + String(error))
            return { ok: false, result: "error" }
          }
        })
        sessionRef.current = sessionId
        Storage.set(KEY_SESSION, sessionId, { shared: true })
      } catch (error) {
        console.log("Folia: session register failed " + String(error))
      }
    }

    setBootStage("page")
    await open()

    // A new bundle can be synced onto the device while this instance keeps running (a CLI push
    // or the hourly remoteResource update). The page only picks it up after a reload, so watch
    // the bundle and reload once it has settled on a new fingerprint.
    if (bundleWatcherRef.current == null && !closed.current) {
      bundleWatcherRef.current = startWebBundleWatcher(() => {
        if (closed.current) return
        console.log("Folia: web bundle updated, reloading page")
        setBootStage("page")
        void open()
      })
    }
  }

  /** Re-assert the system Now Playing entry after resuming (native AVPlayer snapshot). */
  const refreshNowPlaying = async () => {
    refreshNativeNowPlaying()
  }

  /**
   * Give the page one last chance to persist a track heard only briefly. On the native route the
   * page owns the history localStorage, so this has to run while the WebView is still alive —
   * before PlayerView unmounts it for the closing placeholder, and before dispose().
   */
  const flushRecentPlay = async (): Promise<string> => {
    try {
      const result = await controller.evaluateJavaScript<string>(`
        return (function () {
          try {
            if (typeof window.__foliaFlushRecentPlay !== "function") return "missing"
            window.__foliaFlushRecentPlay()
            return "ok"
          } catch (error) {
            return String(error)
          }
        })()
      `)
      console.log("Folia: flush recent play -> " + String(result))
      return String(result)
    } catch (error) {
      console.log("Folia: flush recent play failed " + String(error))
      return "error"
    }
  }

  const shutdown = async () => {
    closed.current = true
    if (bundleWatcherRef.current != null) {
      bundleWatcherRef.current.stop()
      bundleWatcherRef.current = null
    }
    Device.setWakeLockEnabled(false)
    setQueueSink(null)
    setCacheUsageSink(null)
    if (cacheStatsUnsubRef.current != null) {
      cacheStatsUnsubRef.current()
      cacheStatsUnsubRef.current = null
    }
    deactivateNavidromeQueue()
    deactivateLemonQueue()
    disposeNativePlayer()
    if (sessionRef.current != null) {
      try {
        ScriptSession.unregister(sessionRef.current)
      } catch (e) {
        console.log("Folia: unregister session failed", String(e))
      }
      sessionRef.current = null
    }
    Storage.remove(KEY_SESSION, { shared: true })
    // Keep both the widget display snapshot and the boot-resume record at the final progress.
    // A record still inside the restore settle window is intentionally left untouched (its last
    // good value is the one we want to resume from next launch).
    const last = meta.current.last
    writePlayback(last)
    if (last != null) persistResume(last, Date.now())
    flushAppLog()
    publishNowPlaying(null)
    clearRemoteCommands()
    await flushRecentPlay()
    try {
      controller.dispose()
    } catch (error) {
      console.log("Folia: dispose failed", String(error))
    }
    if (localServerRef.current != null) {
      localServerRef.current.stop()
      localServerRef.current = null
    }
    playerRuntime.shutdown = null
    playerRuntime.refreshNowPlaying = null
  }

  const clearDisplay = () => {
    writePlayback(null)
    // Explicit "clear now playing" must also forget the resume point, otherwise the song would
    // silently come back on the next launch.
    clearResumeSnapshot()
    writeArtwork(null)
    publishNowPlaying(null)
    Widget.reloadAll()
    setNow(null)
  }

  /**
   * Test the currently configured music-library server. Built from the in-memory settings (which
   * the settings sheet updates on every keystroke), so a test reflects what the user just typed,
   * not the last saved config. The selected backend decides which protocol we validate.
   */
  const testConnection = async (current: Settings): Promise<{ ok: boolean; message: string }> => {
    if (current.musicLibraryType === "lemon") {
      const serverUrl = withScheme(current.lemonUrl, current.lemonTls).replace(/\/+$/, "")
      const username = (current.lemonUsername || "").trim()
      const password = current.lemonPassword || ""
      if (!serverUrl || !username || !password) {
        return { ok: false, message: "请先填写地址、用户名和密码" }
      }
      const ok = await lemonPing({ serverUrl, username, password, authMode: "password" })
      return { ok, message: ok ? "柠檬音乐连接成功" : "连接失败，请检查地址/账号/密码或 TLS 设置" }
    }
    const serverUrl = withScheme(current.navidromeUrl, current.navidromeTls).replace(/\/+$/, "")
    const username = (current.navidromeUsername || "").trim()
    const password = current.navidromePassword || ""
    if (!serverUrl || !username || !password) {
      return { ok: false, message: "请先填写地址、用户名和密码" }
    }
    const ok = await navidromePing({ serverUrl, username, password })
    return { ok, message: ok ? "Navidrome 连接成功" : "连接失败，请检查地址/账号/密码或 TLS 设置" }
  }

  /**
   * Clear everything the Folia web page persists inside the WebView — localStorage (its settings
   * cache), sessionStorage, the Cache API and IndexedDB — then reload so the page rebuilds from a
   * clean slate. The native app-owned catalogue/cache files are NOT touched here; this is only the
   * web-side cache the settings sheet labels "网页缓存".
   */
  const clearWebViewCache = async (): Promise<{ ok: boolean; message: string }> => {
    // evaluateJavaScript returns the value of a top-level `return`; an async IIFE used as a bare
    // expression yields a Promise that serialises to null, so return it explicitly. The synchronous
    // clears (localStorage/sessionStorage) happen immediately; Cache Storage / IndexedDB are
    // awaited where supported and skipped cleanly where the API is unavailable.
    const script = `
      return (async function () {
        var cleared = [];
        try { localStorage.clear(); cleared.push('localStorage'); } catch (e) {}
        try { sessionStorage.clear(); cleared.push('sessionStorage'); } catch (e) {}
        try {
          if (window.caches && typeof caches.keys === 'function') {
            var keys = await caches.keys();
            await Promise.all(keys.map(function (k) { return caches.delete(k); }));
            cleared.push('cacheStorage:' + keys.length);
          }
        } catch (e) {}
        try {
          if (window.indexedDB && typeof indexedDB.databases === 'function') {
            var dbs = await indexedDB.databases();
            await Promise.all(dbs.map(function (d) {
              return new Promise(function (resolve) {
                if (!d.name) { resolve(); return; }
                var req = indexedDB.deleteDatabase(d.name);
                req.onsuccess = req.onerror = req.onblocked = function () { resolve(); };
              });
            }));
            cleared.push('indexedDB:' + dbs.length);
          }
        } catch (e) {}
        return cleared.join(',');
      })()
    `
    try {
      const result = await controller.evaluateJavaScript<string>(script)
      console.log("Folia: cleared web cache -> " + String(result))
      reload()
      return { ok: true, message: "网页缓存已清空，页面正在重新加载" }
    } catch (error) {
      console.log("Folia: clear web cache failed " + String(error))
      return { ok: false, message: "清空失败：" + String(error) }
    }
  }

  /**
   * Remove stale hashed assets left behind by Scripting's remoteResource auto-update. Builds the
   * reference closure over the served bundle and deletes only unreferenced hashed files under
   * web/assets. No page reload is needed — the current DOM already loaded the files it uses.
   */
  const cleanupWebAssets = (): WebAssetsReport => {
    try {
      return cleanupUnusedWebAssets()
    } catch (error) {
      // The janitor recursively walks Script.directory/web; an unexpected host error must be
      // reported in the sheet, not thrown out of the button action.
      return {
        scanned: 0, referenced: 0, removed: 0, freedBytes: 0, removedNames: [],
        error: "清理失败：" + String(error),
      }
    }
  }

  const reload = () => {
    if (closed.current) return
    // The settings sheet commits via saveSettings() synchronously before calling reload(), but
    // React may not have re-rendered PlayerView yet, so settingsRef.current can still hold the
    // previous config. Read the freshly persisted value back so a just-saved URL/TLS/account or
    // library type takes effect on this reload instead of one frame late.
    settingsRef.current = loadSettings()
    // Re-run the app-owned library load so a changed account/URL or library type is picked up.
    // Each loader checks its cache fingerprint and does a full re-scan on mismatch, otherwise a
    // cache-first restore + background incremental refresh. Never clears the active queue.
    syncMusicLibrary()
    // Route through open() so the URL is rebuilt with the current native flag. A plain
    // controller.reload() would re-request the stale ?__foliaNative=0 URL after a toggle.
    setBootStage("page")
    void open()
  }

  // When iCloud restores settings from another device, re-run the app-owned library load and
  // WebView boot so the new server/account/UI preferences take effect immediately. Local edits
  // go through their own reload path, so this only fires for remote cloud pulls.
  useEffect(() => {
    return onRemoteSettings(() => {
      if (!closed.current && booted.current) reload()
    })
  }, [])

  /**
   * Push the app-owned interface preferences into the page's localStorage (fields without a
   * live bridge). The app is the source of truth; the Web stores only read these keys when
   * the bundle mounts. A preference change must be followed by reload() so the new values
   * take effect in the running page. 可视化 / 播放页设置 use setWebPreference instead.
   */
  const applyWebPreferences = async (preferences: WebPreferences): Promise<void> => {
    if (closed.current) return
    // Keep the ref in sync so a reload triggered immediately afterwards reads the new values
    // from Storage (the settings sheet has already persisted them) and never re-applies stale ones.
    settingsRef.current = { ...settingsRef.current, web: preferences }
    try {
      const written = await controller.evaluateJavaScript<number>(buildWebPreferencesScript(preferences))
      console.log("Folia: web preferences applied -> " + String(written))
    } catch (error) {
      console.log("Folia: web preferences failed " + String(error))
    }
  }

  /** Native settings sheet entry point: inject immediately, then reload the page. */
  const setWebPreferenceAndReload = async (preferences: WebPreferences): Promise<void> => {
    await applyWebPreferences(preferences)
    reload()
  }

  /**
   * Native settings sheet entry point for the live 可视化 / 播放页设置 fields: use the page's
   * exposed function so the change applies in-place without a reload. Falls back to the normal
   * localStorage injection + reload when the page has not installed the bridge.
   */
  const setWebPreference = async (
    preferences: WebPreferences,
    changedField?: keyof WebPreferences,
  ): Promise<void> => {
    if (changedField && isLiveWebPreference(changedField)) {
      if (closed.current) return
      settingsRef.current = { ...settingsRef.current, web: preferences }
      try {
        const applied = await controller.evaluateJavaScript<boolean>(
          buildWebPreferenceLiveScript(changedField, preferences[changedField]),
        )
        console.log("Folia: web preference applied live " + String(changedField) + " -> " + String(applied))
        if (applied === true) return
      } catch (error) {
        console.log("Folia: web preference live failed " + String(error))
      }
    }
    await setWebPreferenceAndReload(preferences)
  }

  const setWakeLock = (enabled: boolean) => {
    try {
      Device.setWakeLockEnabled(enabled)
    } catch (error) {
      console.log("Folia: wake lock failed " + String(error))
    }
  }

  playerRuntime.shutdown = shutdown
  playerRuntime.refreshNowPlaying = refreshNowPlaying

  return {
    controller,
    loading,
    bootStage,
    error,
    now,
    queue,
    cacheUsage,
    playQueue,
    refreshCacheUsage,
    rescanCache,
    clearCacheCategory,
    clearAllCaches,
    setMediaCache,
    setCacheLimitGb,
    isBooted: () => booted.current,
    boot,
    open,
    reload,
    setWebPreferenceAndReload,
    setWebPreference,
    testConnection,
    clearWebViewCache,
    cleanupWebAssets,
    runTransport,
    clearDisplay,
    flushRecentPlay,
    shutdown,
    setError,
    setWakeLock,
    setMixWithOthers,
  }
}

export type PlayerEngine = ReturnType<typeof usePlayerEngine>
