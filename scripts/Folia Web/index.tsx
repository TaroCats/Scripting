import {
  Button,
  Device,
  Form,
  HStack,
  Image,
  Navigation,
  NavigationStack,
  ProgressView,
  Script,
  Section,
  Text,
  TextField,
  Toggle,
  VStack,
  WebView,
  Widget,
  ZStack,
  useRef,
  useState,
} from "scripting"
import {
  bridgeScript,
  clearPendingCommands,
  KEY_SESSION,
  artworkExists,
  artworkPath,
  artworkBlurExists,
  artworkBlurPath,
  formatTime,
  loadSettings,
  normalizePlayback,
  normalizeUrl,
  readArtwork,
  readPendingCommands,
  readPlayback,
  saveSettings,
  writeArtwork,
  writePlayback,
  type PlaybackState,
  type Settings,
  type TransportAction,
  type DeviceHingeContext,
} from "./shared"
import { pickAccent } from "./theme"

const ACCENT = "#4C8DFF"

/* ------------------------------------------------------- remote commands ---- */

/**
 * The system panel's button set.
 *
 * `MediaPlayer.commandHandler` is never assigned: on iOS it stores the callback but never
 * delivers a command (verified three times, including a one-shot assignment at load). The
 * targets therefore belong to WebKit — its media session is what actually receives the
 * lock-screen taps, and it calls the page's own nexttrack / previoustrack handlers.
 *
 * So all this layer does is decide *which* buttons iOS draws, once, at load.
 */
try {
  MediaPlayer.setAvailableCommands([
    "play",
    "pause",
    "togglePausePlay",
    "nextTrack",
    "previousTrack",
    "changePlaybackPosition",
  ])
} catch (error) {
  console.log("Folia: remote commands failed", String(error))
}

let shutdownPlayer: (() => Promise<void>) | null = null
/** Re-publishes the Now Playing entry; used when the app returns to the foreground. */
let refreshNowPlaying: (() => Promise<void>) | null = null

let artworkInFlight: string | null = null


/* ------------------------------------------------------------ keep-alive ---- */

let backgroundAudioHeld = false
let interruptionWatched = false
let sessionConfigured = false

/**
 * Audio playback inside a WKWebView still runs in this process, so the app needs the
 * `playback` audio session category plus the background audio resource — otherwise
 * iOS suspends the whole app (and the page with it) as soon as the screen locks.
 *
 * The session is configured exactly once. Re-running `configure()` while the page is
 * playing interrupts WebKit's own audio pipeline (the element flips to paused and the
 * user hears nothing), so never re-apply it from a periodic check.
 */
async function acquireBackgroundAudio(): Promise<boolean> {
  if (!interruptionWatched) {
    interruptionWatched = true
    try {
      // A phone call or another player deactivates the session; reactivate when it ends.
      SharedAudioSession.addInterruptionListener((type) => {
        if (type === "ended" && backgroundAudioHeld) {
          void SharedAudioSession.setActive(true).catch(() => {})
        }
      })
    } catch (error) {
      console.log("Folia: interruption listener failed", String(error))
    }
  }

  if (!sessionConfigured) {
    try {
      await SharedAudioSession.configure({ category: "playback", mode: "default" })
      sessionConfigured = true
    } catch (error) {
      console.log("Folia: audio session setup failed", String(error))
    }
  }

  try {
    const ok = await BackgroundKeeper.keepAlive("audio")
    backgroundAudioHeld = ok
    if (!ok) {
      const state = await BackgroundKeeper.getState().catch(() => null)
      console.log("Folia: keepAlive refused", JSON.stringify(state?.modeStates?.audio ?? null))
    }
    return ok
  } catch (error) {
    console.log("Folia: keepAlive failed", String(error))
    return false
  }
}

async function releaseBackgroundAudio(): Promise<void> {
  backgroundAudioHeld = false
  try {
    await BackgroundKeeper.stopKeepAlive()
  } catch (error) {
    console.log("Folia: stopKeepAlive failed", String(error))
  }
}

/* -------------------------------------------------------------- webview ---- */

function createController(): WebViewController {
  const controller = new WebViewController({
    allowsInlineMediaPlayback: true,
    ignoresViewportScaleLimits: true,
    mediaTypesRequiringUserActionForPlayback: "none",
    allowsPictureInPictureMediaPlayback: true,
    allowsAirPlayForMediaPlayback: true,
  })
  controller.shouldAllowRequest = async (request: any) => /^(https?|about|data|blob):/i.test(request.url)
  return controller
}

/* -------------------------------------------------------------- player ---- */

function PlayerView(props: {
  settings: Settings
  onSettings: (settings: Settings) => void
  /** Quits the whole script/app. */
  onClose: () => void
}) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState<PlaybackState | null>(readPlayback)
  const [draftUrl, setDraftUrl] = useState(props.settings.url)
  const [confirmClose, setConfirmClose] = useState(false)
  /** Settings is a sheet triggered from the player's toolbar. */
  const [showSettings, setShowSettings] = useState(false)

  const controllerRef = useRef<WebViewController | null>(null)
  const sessionRef = useRef<string | null>(null)
  /** Decoded cover, kept per track: the Now Playing panel is re-published every few seconds. */
  const artworkImageRef = useRef<{ url: string; image: UIImage | null }>({ url: "", image: null })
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
  const booted = useRef(false)
  const settingsRef = useRef(props.settings)
  const hingeContextRef = useRef<DeviceHingeContext>({
    status: "closed",
    angle: { degrees: 0, radians: 0 },
  })
  settingsRef.current = props.settings

  if (controllerRef.current == null) controllerRef.current = createController()
  const controller = controllerRef.current

  /**
   * Play/pause drives the media element directly. Skipping is different: the queue lives in
   * the page, so it has to run the `nexttrack` / `previoustrack` handler the page registered
   * on `navigator.mediaSession` (captured by BRIDGE_TRANSPORT).
   */
  const runTransport = async (action: TransportAction): Promise<string> => {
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

    const result = await controller.evaluateJavaScript<string>(script).catch(() => "error")
    if (action === "toggle") {
      if (result === "none") setError("网页里还没有可播放的音频")
    } else if (result === "none" || result === "error" || result === "handler-error") {
      setError(action === "next" ? "网页没有提供下一曲" : "网页没有提供上一曲")
    }
    return result
  }

  /**
   * Cache the cover in the app group so both extensions can draw it, and keep the accent
   * picked from its palette for the widget / island theme.
   */
  const refreshArtwork = async (url: string) => {
    if (!url) return
    const cached = readArtwork()
    if (cached != null && cached.url === url && artworkExists()) return
    if (artworkInFlight === url) return
    artworkInFlight = url
    try {
      const image = await UIImage.fromURL(url)
      if (image == null) return
      const thumb = image.preparingThumbnail({ width: 600, height: 600 }) ?? image
      const data = thumb.toJPEGData(0.85)
      if (data == null) return
      await FileManager.writeAsData(artworkPath(), data)

      // Pre-blurred backdrop for the medium / large widgets. It has to be generated at a
      // decent size: `Image` ignores `scaleToFill` when upscaling a tiny bitmap, so a 120px
      // blur renders as a small square in the middle of the card instead of filling it.
      const small = image.preparingThumbnail({ width: 600, height: 600 }) ?? thumb
      const blurred = small.blurred(48) ?? small
      const blurData = blurred.toJPEGData(0.7)
      if (blurData != null) await FileManager.writeAsData(artworkBlurPath(), blurData)
      const color = pickAccent(
        image.dominantColors(6).map((entry) => ({ hex: entry.color.hex, fraction: entry.fraction })),
      )
      writeArtwork({ url, filePath: artworkPath(), color, at: Date.now() })
      // New cover → new colors: repaint the widget and refresh the system panel's artwork.
      Widget.reloadAll()
      if (meta.current.last != null) void publishNowPlaying(meta.current.last)
    } catch (error) {
      console.log("Folia: artwork cache failed", String(error))
    } finally {
      if (artworkInFlight === url) artworkInFlight = null
    }
  }

  /**
   * Publish the current track to the system Now Playing centre.
   *
   * This *is* the lock screen / Control Center / Dynamic Island presentation: the script
   * ships no custom Live Activity. Two things make iOS draw the music layout rather than
   * the video one (±10 s skip buttons):
   *
   * - `mediaType: MediaType.audio` — the panel style follows the media type.
   * - the enabled command set never contains `skipForward` / `skipBackward`.
   *
   * Both are re-asserted on every publish: WKWebView publishes its own session as web/video
   * content and re-registers its commands, so a one-shot configuration is lost within
   * seconds and the panel flips back to ±10 s.
   */
  const publishNowPlaying = async (state: PlaybackState | null) => {
    try {
      if (state == null || (!state.title && !state.artist)) {
        MediaPlayer.nowPlayingInfo = null
        MediaPlayer.playbackState = MediaPlayerPlaybackState.stopped
        return
      }
      // Decoding the cover on every publish would be wasteful; it only changes per track.
      if (artworkImageRef.current.url !== state.artwork) {
        artworkImageRef.current = {
          url: state.artwork,
          image: artworkExists() ? UIImage.fromFile(artworkPath()) : null,
        }
      }
      const artwork = artworkImageRef.current.image
      MediaPlayer.nowPlayingInfo = {
        title: state.title || state.artist,
        artist: state.artist || undefined,
        albumTitle: state.album || undefined,
        artwork: artwork ?? undefined,
        // Music, not video: this is what selects the track-skip panel instead of ±10 s.
        mediaType: MediaType.audio,
        isLiveStream: false,
        playbackRate: state.playing ? 1 : 0,
        elapsedPlaybackTime: state.position,
        playbackDuration: state.duration > 0 ? state.duration : undefined,
      }
      // The setter lands asynchronously; reading it back immediately still shows the old
      // value. Nothing to wait for — the panel picks it up on the next run loop.
      MediaPlayer.playbackState = state.playing
        ? MediaPlayerPlaybackState.playing
        : MediaPlayerPlaybackState.paused
    } catch (error) {
      console.log("Folia: now playing failed", String(error))
    }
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

  /** Re-assert the background resource; iOS drops it on interruptions and route changes. */
  const ensureKeepAlive = async () => {
    if (!settingsRef.current.backgroundAudio) return
    try {
      const state = await BackgroundKeeper.getState()
      const audio = state.modeStates?.audio
      // `requested` is per-script; `status` is app-wide and goes interrupted on a call.
      if (state.requested && audio?.status === "active") {
        backgroundAudioHeld = true
        return
      }
    } catch (error) {
      console.log("Folia: getState failed", String(error))
    }
    await acquireBackgroundAudio()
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

    // System Now Playing panel: this *is* the lock screen / Control Center presentation.
    if (changed || nowMs - m.nowPlayingAt > 5000) {
      m.nowPlayingAt = nowMs
      void publishNowPlaying(state)
    }

    if (state.artwork !== m.artworkUrl) {
      m.artworkUrl = state.artwork
      void refreshArtwork(state.artwork)
    }

    if (state.playing !== m.playing) {
      m.playing = state.playing
      // Play/pause is a user action: refresh the widget immediately, no throttle.
      Widget.reloadAll()
      m.widgetAt = nowMs
      Device.setWakeLockEnabled(settingsRef.current.keepAwake && state.playing)
      if (state.playing) {
        void ensureKeepAlive()
      }
    } else if (changed && nowMs - m.widgetAt > 15000) {
      m.widgetAt = nowMs
      Widget.reloadAll()
    }

    if (changed) setError(null)
  }
  const js = `
    (function () {
      var content = 'width=device-width, initial-scale=1, viewport-fit=cover';
      var metas = document.querySelectorAll('meta[name="viewport"]');
      // 删掉所有旧的，避免多条并存时 WebKit 只认第一条
      for (var i = 0; i < metas.length; i++) { metas[i].remove(); }
      var m = document.createElement('meta');
      m.name = 'viewport';
      m.content = content;
      document.head.appendChild(m);
      // 强制一次重排，让 WebKit 重新读 viewport
      void document.documentElement.offsetWidth;
      return m.content;
    })();
  `
  
  const open = async (targetUrl?: string) => {
    const url = targetUrl ?? settingsRef.current.url
    if (!url) {
      setLoading(false)
      setError("还没有填写网页地址")
      return
    }
    setLoading(true)
    setError(null)
    const ok = await controller.loadURL(url).catch(() => false)
    await controller.evaluateJavaScript(js)
    setLoading(false)
    if (!ok) setError("打不开这个地址，检查网络或网址")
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
    }
    const fail = (event: any) => {
      if (event != null && event.isMainFrame === false) return
      setLoading(false)
      setError("加载失败" + (event?.error?.message ? "：" + event.error.message : ""))
    }

    await controller.addEventListener("loadFinish", finish)
    await controller.addEventListener("loadError", fail)
    // WebKit kills the page process under memory pressure; bring the UI back automatically.
    await controller.addEventListener("webContentProcessTerminated", () => {
      console.log("Folia: web content process terminated, reloading")
      setTimeout(() => void open(), 300)
    })
    await controller.addScriptMessageHandler("foliaState", (raw: any) => {
      handleState(raw)
    })
    await controller.addUserScript({ source: bridgeScript(), injectionTime: "documentStart" })

    // Widget buttons talk to this instance through ScriptSession.
    if (typeof ScriptSession !== "undefined") {
      sessionRef.current = ScriptSession.register(async (message: any) => {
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
      })
      Storage.set(KEY_SESSION, sessionRef.current, { shared: true })
    }

    await open()
    applyPendingCommands()

    // Watchdog: the system drops the audio resource on interruptions and route changes.
    meta.current.keepTimer = setInterval(() => {
      if (meta.current.playing && settingsRef.current.backgroundAudio) void ensureKeepAlive()
    }, 30000)

    // The page keeps re-publishing its own video-flavoured session, so the panel is
    // re-asserted faster than the 5s sample cadence. Without this it flips back to ±10 s
    // for a few seconds after every WebKit update.
    meta.current.panelTimer = setInterval(() => {
      if (meta.current.last != null) void publishNowPlaying(meta.current.last)
    }, 3000)
  }

  /**
   * Re-assert the system entry. WebKit registers its own media session again whenever it
   * comes back to the foreground, which would restore the ±10 s panel.
   */
  refreshNowPlaying = async () => {
    if (meta.current.last != null) await publishNowPlaying(meta.current.last)
  }

  shutdownPlayer = async () => {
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
    await publishNowPlaying(null)
    try {
      MediaPlayer.commandHandler = undefined
    } catch (error) {
      console.log("Folia: release remote commands failed", String(error))
    }
    controller.dispose()
    shutdownPlayer = null
  }

  const applyUrl = async () => {
    const url = normalizeUrl(draftUrl)
    if (url == null) {
      setError("请填写以 http(s) 开头的完整地址")
      return
    }
    setError(null)
    const next = { ...props.settings, url }
    settingsRef.current = next
    props.onSettings(next)

    if (booted.current) {
      // The WebView is already alive: reload it in place.
      await open()
    }
    // Otherwise the Folia page mounts for the first time and boot() loads it.

    // Defer so the page is already loading when the sheet dismisses.
    setTimeout(() => setShowSettings(false), 0)
  }

  const reload = async () => {
    setLoading(true)
    controller.reload()
  }

  /* ---- player tab ---- */

  /* ---- player ---- */

  const hasUrl = props.settings.url !== ""

  const notConfiguredView = (
    <VStack
      spacing={14}
      padding={{ horizontal: 32 }}
      frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "center" }}
      background="#09090b"
      ignoresSafeArea
    >
      <Image systemName="music.note.list" foregroundStyle="secondaryLabel" font="largeTitle" />
      <Text font="headline" fontWeight="semibold" multilineTextAlignment="center">
        还没有配置网页地址
      </Text>
      <Text font="footnote" foregroundStyle="secondaryLabel" multilineTextAlignment="center" lineLimit={3}>
        先在「设置」里填写已部署的 Folia 网页地址，回到这里就能加载播放器。
      </Text>
      <Button title="去设置" action={() => setShowSettings(true)} buttonStyle="borderedProminent" />
    </VStack>
  )

  const playerView = (
    // Fill the whole screen: the ZStack (and the WebView inside) opt out of the safe area,
    // so the page runs under the notch and down to the last pixel. The toolbar floats above
    // it instead of reserving a strip.
    <ZStack
      frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      background="#09090b"
      ignoresSafeArea
      navigationBarTitleDisplayMode="inline"
      toolbarBackgroundVisibility="hidden"
      toolbar={{
        topBarTrailing: (
          <Button
            action={() => setShowSettings(true)}
            buttonStyle="plain"
            accessibilityLabel="设置"
          >
            <Image systemName="gearshape.fill" font="body" />
          </Button>
        ),
      }}
    >
      {hasUrl ? (
        <WebView
          controller={controller}
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
          preferredColorScheme="dark"
          onAppear={() => void boot()}
          overlay={
            <ZStack
              ignoresSafeArea
              frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
              // Never intercept taps meant for the page below.
              allowsHitTesting={error != null}
            >
              {loading ? (
                <HStack
                  spacing={7}
                  padding={{ horizontal: 12, vertical: 7 }}
                  background={{ style: "rgba(28,28,34,0.86)", shape: "capsule" }}
                >
                  <ProgressView progressViewStyle="circular" controlSize="small" tint="white" />
                  <Text font="caption2" foregroundStyle="white">
                    正在加载…
                  </Text>
                </HStack>
              ) : null}
              {error != null ? (
                <HStack
                  spacing={8}
                  padding={{ horizontal: 12, vertical: 8 }}
                  background={{ style: "rgba(28,28,34,0.92)", shape: "capsule" }}
                >
                  <Image systemName="exclamationmark.triangle.fill" foregroundStyle="systemOrange" font="caption" />
                  <Text font="caption2" foregroundStyle="white" lineLimit={2} frame={{ maxWidth: 220 }}>
                    {error}
                  </Text>
                  <Button title="重试" action={() => void open()} buttonStyle="borderless" controlSize="small" />
                </HStack>
              ) : null}
            </ZStack>
          }
        />
      ) : (
        notConfiguredView
      )}
    </ZStack>
  )

  /* ---- settings ---- */

  const settingsSheet = (
    <NavigationStack background="#09090b">
      <Form
        navigationBarTitleDisplayMode="inline"
        toolbar={{
          topBarLeading: (
            <Button title="关闭" action={() => setConfirmClose(true)} />
          ),
          principal: (
            <Text font="headline" fontWeight="semibold">
              设置
            </Text>
          ),
          topBarTrailing: <Button title="完成" action={() => setShowSettings(false)} />,
        }}
        confirmationDialog={{
          title: "关闭 Folia？",
          message: <Text font="footnote">正在播放的内容会停止，锁屏/灵动岛的播放信息也会消失。</Text>,
          isPresented: confirmClose,
          onChanged: setConfirmClose,
          actions: (
            <VStack>
              <Button title="关闭应用" role="destructive" action={props.onClose} />
              <Button title="取消" role="cancel" action={() => setConfirmClose(false)} />
            </VStack>
          ),
        }}
      >
        <Section title="网页">
          <TextField
            title="地址"
            value={draftUrl}
            onChanged={setDraftUrl}
            keyboardType="URL"
            textInputAutocapitalization="never"
            autocorrectionDisabled
            submitLabel="go"
            onSubmit={() => void applyUrl()}
          />
          <Button title="保存并重载" action={() => void applyUrl()} />
          <Button title="只重载" action={() => void reload()} />
        </Section>

        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">运行</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              后台保活会占用系统的后台音频资源，关掉后切到后台可能被系统挂起。
            </Text>
          }
        >
          <Toggle
            title="后台保活"
            value={props.settings.backgroundAudio}
            onChanged={(value) => {
              props.onSettings({ ...props.settings, backgroundAudio: value })
              if (value) void acquireBackgroundAudio()
              else void releaseBackgroundAudio()
            }}
          />
          <Toggle
            title="播放时保持屏幕常亮"
            value={props.settings.keepAwake}
            onChanged={(value) => {
              props.onSettings({ ...props.settings, keepAwake: value })
              Device.setWakeLockEnabled(value && (now?.playing ?? false))
            }}
          />
        </Section>

        <Section title="界面">
          <Toggle
            title="全屏铺满（含刘海）"
            value={props.settings.edgeToEdge}
            onChanged={(value) => props.onSettings({ ...props.settings, edgeToEdge: value })}
          />
          {hingeContextRef.current.status === "partiallyOpen" ? (
            <HStack spacing={6}>
              <Image systemName="ipad.landscape" foregroundStyle="secondaryLabel" font="caption" />
              <Text font="footnote" foregroundStyle="secondaryLabel">
                铰链半开：左右分屏布局
              </Text>
            </HStack>
          ) : null}
        </Section>

        <Section header={<Text font="footnote" foregroundStyle="secondaryLabel">上游</Text>}>
          <Button
            title="打开 Folia 上游 Release"
            action={() => Safari.openURL("https://github.com/chthollyphile/folia-major/releases/latest")}
          />
        </Section>

        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">正在播放</Text>}
          footer={
            now != null && now.duration > 0 ? (
              <Text font="footnote" foregroundStyle="secondaryLabel" monospacedDigit>
                {formatTime(now.position)} / {formatTime(now.duration)} · {now.playing ? "播放中" : "已暂停"}
              </Text>
            ) : undefined
          }
        >
          <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text font="subheadline" fontWeight="semibold" lineLimit={1}>
              {now?.title || "—"}
            </Text>
            <Text font="footnote" foregroundStyle="secondaryLabel" lineLimit={1}>
              {now?.artist || "网页里开始播放后这里会有信息"}
            </Text>
          </VStack>
          <Button title="上一曲" action={() => void runTransport("prev")} />
          <Button title={now?.playing ? "暂停" : "播放"} action={() => void runTransport("toggle")} />
          <Button title="下一曲" action={() => void runTransport("next")} />
          <Button
            title="清空小组件"
            action={() => {
              writePlayback(null)
              writeArtwork(null)
              void publishNowPlaying(null)
              Widget.reloadAll()
              setNow(null)
            }}
          />
        </Section>
      </Form>
    </NavigationStack>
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
      {playerView}
    </NavigationStack>
  )
}

/* ---------------------------------------------------------------- root ---- */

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
    if (shutdownPlayer != null) await shutdownPlayer()
    // Resolving the present() promise lets main() reach Script.exit().
    dismiss()
  }

  return (
    <PlayerView
      settings={settings}
      onSettings={persist}
      onClose={() => {
        void closeApp()
      }}
    />
  )
}

async function main() {
  Script.onResume(() => {
    // Widget / URL-scheme re-entry. If the player is live, make sure the audio resource
    // survived the time we spent in the background, and re-assert the system media entry.
    if (shutdownPlayer != null) void acquireBackgroundAudio()
    if (refreshNowPlaying != null) void refreshNowPlaying()
  })

  // Swiping the player away hides the UI instead of killing the script, so audio survives.
  if (Script.supportsMinimization()) Script.enableMinimize()

  await Navigation.present({
    element: <RootView />,
    swipeBackBehavior: "minimize",
    modalPresentationStyle: "fullScreen",
    // Edge swipe hides the UI instead of killing the script, so audio keeps playing.
  })

  if (shutdownPlayer != null) await shutdownPlayer()
  Script.exit()
}

main().catch((error) => {
  console.log("Folia: fatal", String(error))
  Script.exit()
})
