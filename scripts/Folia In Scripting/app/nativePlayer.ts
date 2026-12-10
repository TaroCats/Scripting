/**
 * Native audio engine for the "原生播放" (scripting playback) route.
 *
 * Design notes:
 * - `MediaPlayer` in Scripting is a Now Playing Center / remote-command facade; it does not
 *   decode audio. `AVPlayer` is the actual engine and accepts local paths or HTTP(S) URLs.
 * - The engine is opt-in (Settings → 原生播放). While disabled, every command is ignored and
 *   the WKWebView / Web Audio route stays authoritative, so the change is fully reversible.
 * - State is pushed back into the page through `window.__foliaNativeState(...)`; the page owns
 *   the queue, lyrics and visual presentation, this module only owns real audio output.
 */
import { artworkPath } from "../shared/storage"
import type { PlaybackState } from "../shared/types"

type SendState = (payload: Record<string, unknown>) => void

type LoadCommand = {
  cmd: "load"
  id: string
  src: string
  title?: string
  artist?: string
  album?: string
  artwork?: string
  position?: number
  headers?: Record<string, string>
}

type LocalStartCommand = {
  cmd: "loadLocalStart"
  id: string
  fileName: string
  title?: string
  artist?: string
  album?: string
  artwork?: string
  position?: number
}

type LocalChunkCommand = { cmd: "loadLocalChunk"; id: string; base64: string }
type LocalEndCommand = { cmd: "loadLocalEnd"; id: string }

type SimpleCommand =
  | { cmd: "play" }
  | { cmd: "pause" }
  | { cmd: "stop" }
  | { cmd: "seek"; position: number }
  | { cmd: "rate"; rate: number }
  | { cmd: "volume"; volume: number }

export type NativePlayerCommand = LoadCommand | LocalStartCommand | LocalChunkCommand | LocalEndCommand | SimpleCommand | { cmd: "activate"; enabled: boolean }

type Meta = { title: string; artist: string; album: string; id: string; artwork: string }

let player: AVPlayer | null = null
let sendState: SendState | null = null
let pageController: WebViewController | null = null
let enabled = false
let sessionReady = false
let pollTimer: ReturnType<typeof setInterval> | null = null
let meta: Meta = { title: "", artist: "", album: "", id: "", artwork: "" }
let pendingPosition = 0
let localChunks: string[] | null = null
let localMeta: Meta | null = null
let loggedNowPlayingTitle = ""

const EMPTY_STATE: PlaybackState = {
  title: "",
  artist: "",
  album: "",
  artwork: "",
  playing: false,
  position: 0,
  duration: 0,
  at: Date.now(),
}

/**
 * The native engine owns the lock-screen panel now. Reuse the cover the page already cached
 * into the shared container; fetching the artwork URL again here would duplicate work.
 */
function publishNativeNowPlaying(playback: PlaybackState): void {
  try {
    const noTrack = !playback.title && !playback.artist
    if (noTrack) {
      MediaPlayer.nowPlayingInfo = null
      MediaPlayer.playbackState = 3 as MediaPlayerPlaybackState
      return
    }
    let artwork: UIImage | undefined
    try {
      if (FileManager.existsSync(artworkPath())) {
        const loaded = UIImage.fromFile(artworkPath())
        if (loaded != null) artwork = loaded
      }
    } catch (error) {
      console.log("Folia native player: artwork failed", String(error))
    }
    MediaPlayer.nowPlayingInfo = {
      title: playback.title || playback.artist,
      artist: playback.artist || undefined,
      albumTitle: playback.album || undefined,
      artwork,
      mediaType: 0 as MediaType,
      isLiveStream: false,
      playbackRate: playback.playing ? 1 : 0,
      elapsedPlaybackTime: playback.position,
      playbackDuration: playback.duration > 0 ? playback.duration : undefined,
    }
    MediaPlayer.playbackState = (playback.playing ? 1 : 2) as MediaPlayerPlaybackState
    MediaPlayer.setAvailableCommands(["play", "pause", "togglePausePlay", "nextTrack", "previousTrack", "changePlaybackPosition"])
    // One-shot per track: prove the panel write actually ran and whether the cover was found.
    if (loggedNowPlayingTitle !== playback.title) {
      loggedNowPlayingTitle = playback.title
      console.log(
        "Folia native player: now playing written title=" + playback.title +
        " artwork=" + (artwork != null ? "yes" : "no") +
        " playing=" + playback.playing +
        " pos=" + playback.position.toFixed(1) + "/" + playback.duration.toFixed(1),
      )
    }
  } catch (error) {
    console.log("Folia native player: now playing failed", String(error))
  }
}

function post(payload: Record<string, unknown>): void {
  try {
    sendState?.(payload)
  } catch (error) {
    console.log("Folia native player: state post failed", String(error))
  }
}

/**
 * Read one AVPlayer numeric property defensively. Some Scripting/iOS versions throw from
 * `duration` / `currentTime` while the player is still resolving its item. If that throw
 * escapes into emit(), it kills BOTH the Now Playing write and the state push in one shot —
 * the exact "audio plays but no lock-screen panel and the progress bar is frozen" symptom.
 */
function safePlayerNumber(read: () => number): number {
  try {
    const value = read()
    return Number.isFinite(value) ? value : 0
  } catch (error) {
    console.log("Folia native player: player number read failed", String(error))
    return 0
  }
}

/**
 * Run one AVPlayer control operation without letting a Scripting/iOS runtime throw escape.
 * An unguarded play()/pause() throw leaves the UI claiming PAUSED while audio keeps sounding
 * (or the reverse), and kills the emit() that follows it — the exact "web buttons do nothing,
 * progress frozen, no panel" symptom. `activate` already wraps pause for this reason; every
 * other control path needs the same treatment.
 */
function safePlayerAction(label: string, action: () => void): void {
  try {
    action()
  } catch (error) {
    console.log("Folia native player: " + label + " failed", String(error))
  }
}

function currentPlaybackState(): PlaybackState {
  // Owns the audio even when AVPlayer momentarily refuses to hand back its properties: the
  // title/meta are set from the load command, so the panel and clock can still be published.
  if (player == null || (!meta.title && !meta.artist)) return EMPTY_STATE
  const duration = safePlayerNumber(() => player!.duration)
  const rawPosition = safePlayerNumber(() => player!.currentTime)
  const position = duration > 0 ? Math.min(Math.max(rawPosition, 0), duration) : Math.max(rawPosition, 0)
  let playing = false
  try {
    // The runtime exposes string statuses; the generated .d.ts models them as a numeric enum.
    // Accept both so a Scripting version change cannot silently freeze the play button.
    const status = player!.timeControlStatus as unknown
    playing = status === "playing" || status === 2
  } catch (error) {
    console.log("Folia native player: timeControlStatus read failed", String(error))
  }
  return {
    title: meta.title,
    artist: meta.artist,
    album: meta.album,
    artwork: "",
    playing,
    position,
    duration,
    at: Date.now(),
  }
}

function emit(state: "state" | "ready" | "ended" | "error" | "loaded", extra?: Record<string, unknown>): void {
  // Never let one failing subsystem take down the other: publishing Now Playing and pushing
  // state to the page are independent. Each is guarded so a throw in one still lets the other run.
  let playback: PlaybackState
  try {
    playback = currentPlaybackState()
  } catch (error) {
    console.log("Folia native player: state snapshot failed", String(error))
    playback = { ...EMPTY_STATE, title: meta.title, artist: meta.artist, album: meta.album, at: Date.now() }
  }
  try {
    publishNativeNowPlaying(playback)
  } catch (error) {
    console.log("Folia native player: now playing emit failed", String(error))
  }
  try {
    post({
      event: state,
      trackId: meta.id,
      title: playback.title,
      artist: playback.artist,
      album: playback.album,
      playing: playback.playing,
      position: playback.position,
      duration: playback.duration,
      at: playback.at,
      ...(extra ?? {}),
    })
  } catch (error) {
    console.log("Folia native player: state emit failed", String(error))
  }
}

async function ensureSession(): Promise<void> {
  if (sessionReady) return
  try {
    await SharedAudioSession.setCategory("playback", ["mixWithOthers"])
    await SharedAudioSession.setActive(true)
    sessionReady = true
  } catch (error) {
    console.log("Folia native player: audio session failed", String(error))
  }
}

function ensurePlayer(): AVPlayer {
  if (player != null) return player
  const next = new AVPlayer()
  next.onReadyToPlay = () => {
    if (pendingPosition > 0) {
      try { next.currentTime = pendingPosition } catch (error) { console.log("Folia native player: restore position failed", String(error)) }
      pendingPosition = 0
    }
    emit("ready")
  }
  next.onTimeControlStatusChanged = () => emit("state")
  next.onEnded = () => emit("ended")
  next.onError = (message: string) => emit("error", { message })
  player = next
  return next
}

function startPolling(): void {
  if (pollTimer != null) return
  pollTimer = setInterval(() => {
    if (!enabled || player == null) return
    emit("state")
  }, 500)
}

function stopPolling(): void {
  if (pollTimer == null) return
  clearInterval(pollTimer)
  pollTimer = null
}

function loadSource(src: string, nextMeta: Meta, position: number, headers?: Record<string, string>): void {
  const active = ensurePlayer()
  meta = nextMeta
  pendingPosition = Number.isFinite(position) && position > 0 ? position : 0
  void ensureSession().then(() => {
    const ok = headers && Object.keys(headers).length > 0
      ? active.setSource(src, { headers })
      : active.setSource(src)
    if (!ok) {
      emit("error", { message: "无法加载音源" })
      return
    }
    emit("loaded")
    safePlayerAction("auto-play", () => active.play())
  })
}

function finishLocalLoad(id: string): void {
  const chunks = localChunks
  const nextMeta = localMeta
  localChunks = null
  localMeta = null
  if (chunks == null || chunks.length === 0 || nextMeta == null) {
    emit("error", { message: "本地文件传输不完整", trackId: id })
    return
  }
  try {
    const data = Data.fromBase64String(chunks.join(""))
    if (data == null) throw new Error("empty data")
    const safeName = nextMeta.id.replace(/[^a-zA-Z0-9._-]/g, "_")
    const filePath = FileManager.temporaryDirectory + "/folia-native-" + safeName
    FileManager.writeAsDataSync(filePath, data)
    loadSource(filePath, nextMeta, pendingPosition)
  } catch (error) {
    emit("error", { message: "写入本地音频失败：" + String(error), trackId: id })
  }
}

/** Handle one command posted by the WebView bridge. */
export function handleNativeCommand(raw: any): void {
  if (raw == null || typeof raw !== "object" || typeof raw.cmd !== "string") return
  const command = raw as NativePlayerCommand

  // One line per command proves the page -> native channel is alive on a real device.
  // (The 500ms poll calls emit() directly, so it does not spam this.)
  if (command.cmd === "load" || command.cmd === "play" || command.cmd === "pause") {
    console.log("Folia native player: command " + command.cmd + " enabled=" + enabled + " hasPlayer=" + (player != null))
  }

  if (command.cmd === "activate") {
    console.log("Folia native player: activate " + command.enabled)
    enabled = command.enabled === true
    if (enabled) {
      void ensureSession()
      startPolling()
    } else {
      stopPolling()
      safePlayerAction("pause", () => player?.pause())
      emit("state")
    }
    return
  }

  // Before the user turns the route on, nothing may touch audio output.
  if (!enabled) return

  switch (command.cmd) {
    case "load": {
      const id = typeof command.id === "string" ? command.id : ""
      const src = typeof command.src === "string" ? command.src : ""
      if (!src) { emit("error", { message: "音源地址为空" }); return }
      loadSource(src, {
        id,
        title: command.title ?? "",
        artist: command.artist ?? "",
        album: command.album ?? "",
        artwork: command.artwork ?? "",
      }, Number(command.position) || 0, command.headers)
      break
    }
    case "loadLocalStart": {
      localChunks = []
      localMeta = {
        id: typeof command.id === "string" ? command.id : "track",
        title: command.title ?? "",
        artist: command.artist ?? "",
        album: command.album ?? "",
        artwork: command.artwork ?? "",
      }
      pendingPosition = Number(command.position) || 0
      break
    }
    case "loadLocalChunk": {
      if (localChunks == null) return
      if (typeof command.base64 === "string" && command.base64.length > 0) localChunks.push(command.base64)
      break
    }
    case "loadLocalEnd": {
      finishLocalLoad(typeof command.id === "string" ? command.id : "")
      break
    }
    case "play": {
      const active = ensurePlayer()
      void ensureSession()
      safePlayerAction("command play", () => active.play())
      emit("state")
      break
    }
    case "pause": {
      safePlayerAction("command pause", () => player?.pause())
      emit("state")
      break
    }
    case "stop": {
      safePlayerAction("command stop", () => player?.stop())
      emit("state")
      break
    }
    case "seek": {
      if (player == null) return
      const target = Number(command.position)
      if (!Number.isFinite(target)) return
      const duration = safePlayerNumber(() => player!.duration)
      const clamped = Math.min(Math.max(target, 0), duration > 0 ? duration : target)
      safePlayerAction("command seek", () => { if (player != null) player.currentTime = clamped })
      emit("state")
      break
    }
    case "rate": {
      const rate = Number(command.rate)
      if (player != null && Number.isFinite(rate) && rate > 0) {
        safePlayerAction("command rate", () => { if (player != null) player.rate = rate })
      }
      break
    }
    case "volume": {
      const volume = Number(command.volume)
      if (player != null && Number.isFinite(volume)) {
        const v = Math.min(Math.max(volume, 0), 1)
        safePlayerAction("command volume", () => { if (player != null) player.volume = v })
      }
      break
    }
  }
}

/** Register the state push channel and enable the engine. */
export function configureNativePlayer(
  controller: WebViewController,
  onState: (state: PlaybackState) => void,
): void {
  pageController = controller
  // Lock-screen commands are only registered on the native route. On the Web Audio route
  // WKWebView owns them, and registering a competing target used to flip iOS back to ±10 s.
  MediaPlayer.commandHandler = ((command: string) => {
    if (!enabled) return
    switch (command) {
      case "play": {
        const active = ensurePlayer()
        safePlayerAction("remote play", () => active.play())
        emit("state")
        break
      }
      case "pause":
        safePlayerAction("remote pause", () => player?.pause())
        emit("state")
        break
      case "togglePausePlay": {
        const active = ensurePlayer()
        // Match currentPlaybackState(): runtime may surface the enum as a string ("playing")
        // or its numeric value (2). "waiting" (1) is not yet sounding, so treat it as not playing.
        let isPlaying = false
        try {
          const status = active.timeControlStatus as unknown
          isPlaying = status === "playing" || status === 2
        } catch (error) {
          console.log("Folia native player: toggle status read failed", String(error))
        }
        safePlayerAction("remote toggle", () => { if (isPlaying) active.pause(); else active.play() })
        emit("state")
        break
      }
      case "nextTrack":
      case "previousTrack": {
        const direction = command === "nextTrack" ? "next" : "prev"
        void controller
          .evaluateJavaScript(`window.__foliaSkip && window.__foliaSkip('${direction}')`)
          .catch(() => {})
        break
      }
    }
  }) as any
  sendState = (payload) => {
    // Keep the page's own state pipeline (widget, Now Playing, artwork) fed by the native engine.
    // This callback writes storage / caches artwork / reloads the widget. Any throw here must NOT
    // stop the page state push below, which is what drives the progress bar and the visualizer.
    if (payload.event === "state" || payload.event === "ready" || payload.event === "loaded") {
      try {
        onState({
          title: String(payload.title ?? ""),
          artist: String(payload.artist ?? ""),
          album: String(payload.album ?? ""),
          // Forward the artwork URL so the engine can cache the cover into artworkPath();
          // publishNativeNowPlaying reads that file to fill the system Now Playing panel.
          artwork: meta.artwork,
          playing: payload.playing === true,
          position: Number(payload.position) || 0,
          duration: Number(payload.duration) || 0,
          canNext: true,
          canPrev: true,
          at: Number(payload.at) || Date.now(),
        })
      } catch (error) {
        console.log("Folia native player: engine onState failed", String(error))
      }
    }
    // Push to the page in its own guarded block. The page's __foliaNativeState listener updates
    // scriptingMediaShim (paused flag + extrapolated clock); without it the pseudo spectrum falls
    // back to the flat idle breath and the progress bar never advances.
    try {
      const serialized = JSON.stringify(payload).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")
      void controller.evaluateJavaScript(`window.__foliaNativeState && window.__foliaNativeState(${serialized})`).catch(() => {})
    } catch (error) {
      console.log("Folia native player: page state push failed", String(error))
    }
  }
}

/** Release native audio resources. Called on script shutdown. */
export function disposeNativePlayer(): void {
  stopPolling()
  sendState = null
  pageController = null
  enabled = false
  try { MediaPlayer.commandHandler = undefined } catch (error) { console.log("Folia native player: clear commands failed", String(error)) }
  try { player?.stop() } catch (error) { console.log("Folia native player: stop failed", String(error)) }
  try { player?.dispose() } catch (error) { console.log("Folia native player: dispose failed", String(error)) }
  player = null
  meta = { title: "", artist: "", album: "", id: "", artwork: "" }
  localChunks = null
  localMeta = null
}

export function isNativePlayerEnabled(): boolean {
  return enabled
}
