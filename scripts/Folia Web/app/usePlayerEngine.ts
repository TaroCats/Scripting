/**
 * Player engine: WebView lifecycle, bridge state, transport, timers and system integration.
 *
 * UI-only state (text field, sheets, confirmation) stays in PlayerView. Everything that
 * survives a re-render or talks to a native host lives here.
 */
import { useRef, useState, Widget } from "scripting"
import {
  clearPendingCommands,
  KEY_SESSION,
  normalizePlayback,
  readPendingCommands,
  readPlayback,
  writeArtwork,
  writePlayback,
} from "../shared/storage"
import type { PlaybackState, Settings, TransportAction } from "../shared/types"
import { acquireBackgroundAudio, ensureBackgroundAudio, releaseBackgroundAudio } from "./audioSession"
import { refreshArtwork } from "./artwork"
import { clearRemoteCommands, publishNowPlaying } from "./nowPlaying"
import { playerRuntime } from "./playerRuntime"
import { createController, installControllerHooks, VIEWPORT_RESET_SCRIPT } from "./webview"

export function usePlayerEngine(settings: Settings) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState<PlaybackState | null>(readPlayback)

  const controllerRef = useRef<WebViewController | null>(null)
  const sessionRef = useRef<string | null>(null)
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
    nowPlayingAt: 0,
    keepTimer: null as ReturnType<typeof setInterval> | null,
    panelTimer: null as ReturnType<typeof setInterval> | null,
  })

  if (controllerRef.current == null) controllerRef.current = createController()
  const controller = controllerRef.current

  /**
   * Play/pause drives the media element directly. Skipping is different: the queue lives in
   * the page, so it has to trigger the nexttrack / previoustrack flow (BRIDGE_TRANSPORT).
   */
  const executeTransport = async (action: TransportAction): Promise<string> => {
    if (closed.current) return "error"
    const attempt = async (): Promise<string> => {
      try {
        // A backgrounded page can make getState() return null. That is NOT a disposed
        // controller — and it is exactly when a widget tap arrives, so still try the JS.
        const state = await controller.getState().catch(() => null)
        if (state != null && state.isDisposed) return "error"
        const script =
          action === "toggle"
            ? `return (function () {
                if (typeof window.__foliaToggle !== 'function') return 'none';
                return window.__foliaToggle();
              })()`
            : `return (function () {
                if (typeof window.__foliaSkip !== 'function') return 'none';
                return window.__foliaSkip('${action}');
              })()`
        return await controller.evaluateJavaScript<string>(script)
      } catch (error) {
        console.log("Folia: transport failed", String(error))
        return "error"
      }
    }

    let result = await attempt()
    // Widget taps often land while the page is foregrounding or Folia is switching views;
    // the labelled control can appear a beat later. One short retry avoids a false error.
    // Safe: a successful click returns "click" immediately, so a retry only happens when
    // nothing was clicked yet — no risk of a double skip.
    if (action !== "toggle" && (result === "none" || result === "error" || result === "handler-error")) {
      await new Promise<void>((resolve) => setTimeout(resolve, 450))
      result = await attempt()
    }

    if (action === "toggle") {
      if (result === "none") setError("网页里还没有可播放的音频")
    } else if (result === "none" || result === "error" || result === "handler-error") {
      setError(action === "next" ? "网页没有提供下一曲" : "网页没有提供上一曲")
    }
    return result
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
   * Switching tabs detaches the WKWebView from the window. Even with an active audio
   * session WebKit may pause the media element, so resume when the bridge state says
   * we should still be playing.
   */
  const resyncPlayback = async () => {
    if (!meta.current.playing) return
    await controller
      .evaluateJavaScript<string>(`return (function () {
        var el = window.__foliaMedia;
        if (!el || !el.paused) return 'noop';
        el.play();
        return 'resumed';
      })()`)
      .catch(() => "error")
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
    }
    if (changed || nowMs - m.nowPlayingAt > 5000) {
      m.nowPlayingAt = nowMs
      publishNowPlaying(state)
    }
    if (state.artwork !== m.artworkUrl) {
      m.artworkUrl = state.artwork
      void refreshArtwork(state.artwork, state)
    }
    if (state.playing !== m.playing) {
      m.playing = state.playing
      // Play/pause is a user action: refresh the widget immediately, no throttle.
      Widget.reloadAll()
      m.widgetAt = nowMs
      Device.setWakeLockEnabled(settingsRef.current.keepAwake && state.playing)
      if (state.playing) void ensureBackgroundAudio(settingsRef.current.backgroundAudio)
    } else if (changed && nowMs - m.widgetAt > 15000) {
      m.widgetAt = nowMs
      Widget.reloadAll()
    }
    if (changed) setError(null)
  }

  const open = async (targetUrl?: string) => {
    if (closed.current) return
    const url = targetUrl ?? settingsRef.current.url
    if (!url) {
      setLoading(false)
      setError("还没有填写网页地址")
      return
    }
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
  }

  /** Replay widget commands that arrived while this script was not running. */
  const applyPendingCommands = () => {
    const pending = readPendingCommands()
    if (pending.length === 0) return
    clearPendingCommands()
    // Wait for the page to settle; the queue is replayed in order with a small gap so a
    // double skip is not swallowed by the player's own transition guard.
    pending.forEach((command, index) => {
      setTimeout(() => {
        void runTransport(command.action)
      }, 1200 + index * 600)
    })
  }

  const boot = async () => {
    if (booted.current) return
    booted.current = true

    // The page keeps running while the app is off screen: never let WebKit suspend it.
    await controller.setSettings({ inactiveSchedulingPolicy: "none" }).catch((e) => {
      console.log("Folia: inactiveSchedulingPolicy failed", String(e))
    })

    if (settingsRef.current.backgroundAudio) void acquireBackgroundAudio()
    // The wake lock follows playback, not merely the keep-awake preference.
    Device.setWakeLockEnabled(settingsRef.current.keepAwake && (readPlayback()?.playing ?? false))

    const finish = (event: any) => {
      if (event != null && event.isMainFrame === false) return
      setLoading(false)
      // The page DOM is ready now. Commands queued while the script was closed must wait
      // for this moment — a fixed timer after loadURL could fire before Folia mounts its
      // skip controls, which surfaced as a false "网页没有提供" on widget taps.
      applyPendingCommands()
    }
    const fail = (event: any) => {
      if (event != null && event.isMainFrame === false) return
      setLoading(false)
      setError("加载失败" + (event?.error?.message ? "：" + event.error.message : ""))
    }
    await installControllerHooks(controller, {
      onFinish: finish,
      onFail: fail,
      onTerminated: () => {
        if (closed.current) return
        console.log("Folia: web content process terminated, reloading")
        setTimeout(() => void open(), 300)
      },
      onState: handleState,
    })

    // Widget buttons talk to this instance through ScriptSession.
    if (typeof ScriptSession !== "undefined") {
      sessionRef.current = ScriptSession.register(async (message: any) => {
        // Never let an exception escape into ScriptSession: the extension sees a handler
        // failure and retries, which is how a single bad tap turns into a crash loop.
        try {
          if (closed.current) return { ok: false, result: "closed" }
          const action = message?.action
          if (action === "toggle" || action === "next" || action === "prev") {
            const result = await runTransport(action)
            return { ok: result !== "error" && result !== "none" && result !== "handler-error", result }
          }
          if (action === "reload") {
            controller.reload()
            return { ok: true, result: "reload" }
          }
          return { ok: false, result: "unknown" }
        } catch (error) {
          console.log("Folia: session command failed", String(error))
          return { ok: false, result: "error" }
        }
      })
      Storage.set(KEY_SESSION, sessionRef.current, { shared: true })
    }

    await open()

    // Watchdog: the system drops the audio resource on interruptions and route changes.
    meta.current.keepTimer = setInterval(() => {
      if (meta.current.playing && settingsRef.current.backgroundAudio) {
        void ensureBackgroundAudio(settingsRef.current.backgroundAudio)
      }
    }, 30000)

    // The page keeps re-publishing its own video-flavoured session, so the panel is
    // re-asserted faster than the 5s sample cadence. Without this it flips back to ±10 s
    // for a few seconds after every WebKit update.
    meta.current.panelTimer = setInterval(() => {
      if (meta.current.last != null) publishNowPlaying(meta.current.last)
    }, 1000)
  }

  /** Re-assert the system entry after WebKit re-registers its own session on resume. */
  const refreshNowPlaying = async () => {
    if (meta.current.last != null) publishNowPlaying(meta.current.last)
  }

  const shutdown = async () => {
    closed.current = true
    if (meta.current.panelTimer != null) {
      clearInterval(meta.current.panelTimer)
      meta.current.panelTimer = null
    }
    if (meta.current.keepTimer != null) {
      clearInterval(meta.current.keepTimer)
      meta.current.keepTimer = null
    }
    Device.setWakeLockEnabled(false)
    await releaseBackgroundAudio()
    if (sessionRef.current != null) {
      try {
        ScriptSession.unregister(sessionRef.current)
      } catch (e) {
        console.log("Folia: unregister session failed", String(e))
      }
      sessionRef.current = null
    }
    Storage.remove(KEY_SESSION, { shared: true })
    writePlayback(meta.current.last)
    publishNowPlaying(null)
    clearRemoteCommands()
    try {
      controller.dispose()
    } catch (error) {
      console.log("Folia: dispose failed", String(error))
    }
    playerRuntime.shutdown = null
    playerRuntime.refreshNowPlaying = null
  }

  const clearDisplay = () => {
    writePlayback(null)
    writeArtwork(null)
    publishNowPlaying(null)
    Widget.reloadAll()
    setNow(null)
  }

  const reload = () => {
    if (closed.current) return
    setLoading(true)
    try {
      controller.reload()
    } catch (error) {
      console.log("Folia: reload failed", String(error))
    }
  }

  const setBackgroundAudio = (enabled: boolean) => {
    if (enabled) void acquireBackgroundAudio()
    else void releaseBackgroundAudio()
  }

  const setWakeLock = (enabled: boolean) => {
    Device.setWakeLockEnabled(enabled)
  }

  playerRuntime.shutdown = shutdown
  playerRuntime.refreshNowPlaying = refreshNowPlaying

  return {
    controller,
    loading,
    error,
    now,
    isBooted: () => booted.current,
    boot,
    open,
    reload,
    runTransport,
    resyncPlayback,
    clearDisplay,
    shutdown,
    setError,
    setBackgroundAudio,
    setWakeLock,
  }
}

export type PlayerEngine = ReturnType<typeof usePlayerEngine>
