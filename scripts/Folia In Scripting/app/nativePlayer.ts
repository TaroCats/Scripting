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
import { cachePut } from "./cacheStore"
import { artworkPath, readCacheUsage, readQueue, writeCacheUsage, writeQueue } from "../shared/storage"
import type { CacheUsage, PlaybackState, QueueSnapshot } from "../shared/types"

type SendState = (payload: Record<string, unknown>) => void
type SendQueue = (snapshot: QueueSnapshot) => void
/** notified whenever the page reports a fresh cache-usage snapshot */
type CacheUsageSink = (usage: CacheUsage) => void

/**
 * A native-side queue controller (currently the app-owned Navidrome queue). When set, it is the
 * authority for skip / play-by-index / end-of-song advance, so those paths never fall back into
 * the web page and cannot double-advance. Clear it to hand control back to the page queue.
 */
export type NativeQueueController = {
  next: () => void
  prev: () => void
  playIndex: (index: number) => void
  /** Play a song by its stable source id, resolved inside the app-owned queue. The page only
   *  knows a song's identity, never the queue's position: its own list can be a different
   *  Navidrome view (album / playlist / search) whose indices do not line up with the app's. */
  playById?: (id: string) => void
  /** Keep the queue's highlighted row on the song the native engine actually loaded. */
  syncLoaded?: (id: string) => void
}

type LoadCommand = {
  cmd: "load"
  id: string
  src: string
  title?: string
  artist?: string
  album?: string
  artwork?: string
  position?: number
  /** Seconds from the queue's metadata, used until AVPlayer resolves the stream's own duration. */
  duration?: number
  headers?: Record<string, string>
  /** Playback intent. Defaults to true: an explicit tap / skip / auto-advance must sound. The page
   *  sends false when it is only restoring a remembered song at boot with no user action. */
  autoplay?: boolean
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
  /** Same playback intent as `load`; see the note there. */
  autoplay?: boolean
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
  | { cmd: "next" }
  | { cmd: "prev" }
  | { cmd: "playIndex"; index: number }
  | { cmd: "playById"; id: string }

type QueueCommand = { cmd: "queue"; tracks: unknown; currentId?: string; at?: number }

export type NativePlayerCommand = LoadCommand | LocalStartCommand | LocalChunkCommand | LocalEndCommand | SimpleCommand | QueueCommand | { cmd: "activate"; enabled: boolean; mixWithOthers?: boolean }

type Meta = { title: string; artist: string; album: string; id: string; artwork: string }

let player: AVPlayer | null = null
let sendState: SendState | null = null
let sendQueue: SendQueue | null = null
let cacheUsageSink: CacheUsageSink | null = null
let queueController: NativeQueueController | null = null
let pageController: WebViewController | null = null
let enabled = false
let sessionReady = false
let mixWithOthers = false
let pollTimer: ReturnType<typeof setInterval> | null = null
let meta: Meta = { title: "", artist: "", album: "", id: "", artwork: "" }
let pendingPosition = 0
let localChunks: string[] | null = null
let localMeta: Meta | null = null
let localAutoplay = true
let loggedNowPlayingTitle = ""
/** Last app-owned queue push, replayed when the page (re)mounts and asks for it. */
let lastAppQueuePush: Record<string, unknown> | null = null
/** Source of the currently loaded track. Needed to cache it when AVPlayer reports `ended`. */
let lastLoadedSrc = ""
/** Length from the load command; AVPlayer.duration is 0 until a network stream resolves. */
let metaDuration = 0
/** Mirrors Settings.mediaCacheEnabled; cache writes follow the user's switch. */
let mediaCacheEnabled = true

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
    // Artwork A/B was inconclusive: removing it did NOT restore the panel (READBACK even went
    // NULL on a playing=false frame). So keep production behaviour — load the cached cover —
    // and report in `artworkInfo` whether it was actually loaded. This keeps the cover working
    // while the WebView-ownership probe below determines why the panel never appears.
    let artwork: UIImage | undefined
    let artworkInfo = "none"
    try {
      if (FileManager.existsSync(artworkPath())) {
        const loaded = UIImage.fromFile(artworkPath())
        if (loaded != null) artwork = loaded
        artworkInfo = loaded != null ? "yes" : "load-failed"
      } else {
        artworkInfo = "file-missing"
      }
    } catch (error) {
      artworkInfo = "error:" + String(error)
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
        " artwork=" + artworkInfo +
        " playing=" + playback.playing +
        " pos=" + playback.position.toFixed(1) + "/" + playback.duration.toFixed(1),
      )
      // Read back the dictionary from the system. If the write was silently rejected (e.g. an
      // incompatible artwork image makes iOS drop the whole dictionary), the title comes back
      // null here even though no exception was thrown. This is the decisive ownership/validity probe.
      try {
        const back: any = MediaPlayer.nowPlayingInfo
        console.log(
          "Folia native player: now playing READBACK title=" +
          (back?.title ?? "NULL") + " state=" + String(MediaPlayer.playbackState),
        )
      } catch (error) {
        console.log("Folia native player: now playing readback failed", String(error))
      }
      // Same one-shot cadence as the readback: prove whether WKWebView still holds its own
      // media session / playing element and is therefore stealing the panel from MediaPlayer.
      probeWebViewMedia()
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
  // AVPlayer reports 0 until a network stream resolves its metadata. Keep the length the queue
  // already knows so the page's progress bar is not stuck at 00:00 during that window.
  const duration = safePlayerNumber(() => player!.duration) || metaDuration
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

/** Mirror the "缓存歌曲" switch so end-of-track writes honour the user's setting. */
export function setMediaCacheEnabled(enabled: boolean): void {
  mediaCacheEnabled = enabled
}

/**
 * AVPlayer plays the app-owned Navidrome stream directly, so the web `<audio>` element never
 * fires `ended` and its cache-on-finish path never runs. Cache the finished track here instead,
 * under the exact key the web build uses (`audio_<songKey>`), so the bytes land in the app store
 * the settings sheet reads and a later web read can find them.
 */
function cacheCompletedTrack(): void {
  if (!mediaCacheEnabled) return
  const src = lastLoadedSrc
  const id = meta.id
  if (!id || !/^https?:\/\//i.test(src)) return
  void (async () => {
    try {
      const response = await fetch(src, { timeout: 30, allowInsecureRequest: true })
      if (!response.ok) throw new Error("HTTP " + response.status)
      const bytes = await response.bytes()
      const data = Data.fromUint8Array(bytes)
      if (data == null) throw new Error("empty audio data")
      const mime = String((response as any).headers?.get?.("content-type") ?? "audio/mpeg")
      cachePut("audio_" + id, "blob", data.toBase64String(), mime)
      console.log("Folia cache: saved audio for " + id)
    } catch (error) {
      console.log("Folia cache: audio save failed for " + id + " " + String(error))
    }
  })()
}

function emit(state: "state" | "ready" | "ended" | "error" | "loaded", extra?: Record<string, unknown>): void {
  // A finished track is the app's only cache-write opportunity: the page never sees `ended`.
  if (state === "ended") cacheCompletedTrack()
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
  // When the app owns the queue (Navidrome mode), `ended` advances right here via the controller.
  // Downgrade the event pushed to the page so its own queue handler does not skip a second song.
  const pageEvent = state === "ended" && queueController != null ? "state" : state
  // The page identifies songs by getPlaybackSongKey (`navidrome:<id>`) while queue.playAt stores
  // a bare Navidrome id. Push one canonical key so a state tick is never mistaken for a new track.
  const pageTrackId =
    queueController != null && meta.id && meta.id.indexOf(":") < 0
      ? "navidrome:" + meta.id
      : meta.id
  try {
    post({
      event: pageEvent,
      trackId: pageTrackId,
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
  // Auto-advance belongs to the app-owned queue when present. This is the single source of
  // truth for end-of-song skip in Navidrome mode (page never sees the raw `ended` event above).
  if (state === "ended" && queueController != null) {
    try {
      queueController.next()
    } catch (error) {
      console.log("Folia native player: app queue advance failed", String(error))
    }
  }
}

async function ensureSession(): Promise<void> {
  if (sessionReady) return
  try {
    // mixWithOthers OFF (default) is required for iOS to hand us the lock-screen / Dynamic
    // Island Now Playing panel. When it is ON the app merely mixes in the background and the
    // system withholds the panel — this is now a user-facing setting (Settings → 实验).
    await SharedAudioSession.setCategory("playback", mixWithOthers ? ["mixWithOthers"] : [])
    await SharedAudioSession.setActive(true)
    sessionReady = true
    // Confirm what the session actually ended up with (async, diagnostic only).
    void SharedAudioSession.categoryOptions
      .then((opts: any) => console.log("Folia native player: session options " + JSON.stringify(opts)))
      .catch(() => {})
  } catch (error) {
    console.log("Folia native player: audio session failed", String(error))
  }
}

/**
 * Called when the user toggles the mix-with-others setting. The category is process-wide, so
 * re-apply it: deactivate, set the new category, then reactivate (only while the engine is on).
 */
export function setNativeMixWithOthers(enabled: boolean): void {
  mixWithOthers = enabled === true
  sessionReady = false
  void (async () => {
    try {
      if (enabled) {
        await SharedAudioSession.setCategory("playback", mixWithOthers ? ["mixWithOthers"] : [])
        await SharedAudioSession.setActive(true)
        sessionReady = true
      } else {
        await SharedAudioSession.setActive(false)
      }
      void SharedAudioSession.categoryOptions
        .then((opts: any) => console.log("Folia native player: session options " + JSON.stringify(opts)))
        .catch(() => {})
    } catch (error) {
      console.log("Folia native player: session reconfigure failed", String(error))
    }
  })()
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

function loadSource(
  src: string,
  nextMeta: Meta,
  position: number,
  headers?: Record<string, string>,
  autoplay = true,
  duration = 0,
): void {
  const active = ensurePlayer()
  meta = nextMeta
  metaDuration = Number.isFinite(duration) && duration > 0 ? duration : 0
  lastLoadedSrc = src
  pendingPosition = Number.isFinite(position) && position > 0 ? position : 0
  void ensureSession().then(() => {
    const ok = headers && Object.keys(headers).length > 0
      ? active.setSource(src, { headers })
      : active.setSource(src)
    if (!ok) {
      emit("error", { message: "无法加载音源" })
      return
    }
    // A freshly set source starts at zero (or at `pendingPosition`, applied in onReadyToPlay).
    // Without this the page would anchor the new song's progress at the previous track's tail.
    emit("loaded", { position: 0 })
    // Only start sounding when this load carries an explicit playing intent. A silent restore
    // (the page rehydrating its remembered song at boot) loads the source so cover, duration,
    // lyrics and the progress bar all render, but leaves AVPlayer paused until the user presses
    // play. Default true keeps every explicit tap / skip / auto-advance sounding unchanged.
    if (autoplay) safePlayerAction("auto-play", () => active.play())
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
    loadSource(filePath, nextMeta, pendingPosition, undefined, localAutoplay)
  } catch (error) {
    emit("error", { message: "写入本地音频失败：" + String(error), trackId: id })
  }
}

/**
 * One-shot WebView media-state probe. WKWebView can hold its own media session and steal the
 * lock-screen panel from Scripting's MediaPlayer even when the JS-side mediaSession was cleared
 * at documentStart. Reading it back from the page proves who iOS considers the now-playing owner.
 */
function probeWebViewMedia(): void {
  const controller = pageController
  if (controller == null) return
  // This Scripting build does not return JS values through evaluateJavaScript (even `1+1`
  // resolves to NULL). So instead of reading a return value, EXECUTE a script that pushes the
  // result back over the working page->native `foliaNative` message channel.
  const script =
    "(function(){" +
    "try{" +
    "var out={msMeta:'none',msState:'?',audioSession:'?',audios:0,playing:0};" +
    "try{var m=navigator.mediaSession;if(m){out.msMeta=(m.metadata&&m.metadata.title)||'none';out.msState=m.playbackState||'?'}}" +
    "catch(e){out.msState='err:'+e}" +
    "try{out.audioSession=(navigator.audioSession&&navigator.audioSession.type)||'none'}" +
    "catch(e){out.audioSession='err:'+e}" +
    "try{var a=document.querySelectorAll('audio,video');out.audios=a.length;" +
    "for(var i=0;i<a.length;i++){if(!a[i].paused&&!a[i].ended)out.playing++}}" +
    "catch(e){}" +
    "window.__foliaNativeCommand&&window.__foliaNativeCommand({cmd:'__mediaProbe',data:out})" +
    "}catch(e){window.__foliaNativeCommand&&window.__foliaNativeCommand({cmd:'__mediaProbe',data:{error:String(e)}})}}" +
    ")()"
  void controller.evaluateJavaScript(script)
    .catch((e: any) => console.log("Folia native player: WEBVIEW MEDIA push failed " + String(e)))
}

/**
 * Apply one seek target to AVPlayer with a single shared clamp. Used by both the page's
 * `seek` command and the system Now Playing drag (`changePlaybackPosition`) so a scrub from
 * either side lands on exactly the same, duration-clamped position.
 */
function seekTo(targetRaw: number): void {
  if (player == null) return
  const target = Number(targetRaw)
  if (!Number.isFinite(target)) return
  const duration = safePlayerNumber(() => player!.duration)
  const clamped = Math.min(Math.max(target, 0), duration > 0 ? duration : target)
  safePlayerAction("seek", () => { if (player != null) player.currentTime = clamped })
  emit("state")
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

  // Page-pushed WebView media-state probe. evaluateJavaScript cannot return values in this
  // Scripting build, so the page posts its media-session state back over this channel instead.
  if ((raw as any).cmd === "__mediaProbe") {
    console.log("Folia native player: WEBVIEW MEDIA " + JSON.stringify((raw as any).data))
    return
  }

  // Cache management is owned by the web build (same IndexedDB/asset service functions the old
  // web settings sheet used). The native sheet sends an op through `window.__foliaCacheBridge`;
  // the page answers with the resulting usage snapshot over this channel. Always accept it,
  // independent of `enabled` (cache UI is not tied to the audio engine).
  if ((raw as any).cmd === "__cacheResult") {
    const result = raw as any
    if (result.ok === false) {
      console.log("Folia cache bridge: " + result.op + " failed " + String(result.error ?? ""))
    } else {
      try {
        const usage = writeCacheUsage(result)
        cacheUsageSink?.(usage)
      } catch (error) {
        console.log("Folia cache bridge: result store failed " + String(error))
      }
    }
    return
  }

  // The page installs its state listener after documentStart; an early appQueue push is lost.
  // Replay the last snapshot on request so the page always starts from the app-owned queue.
  if ((raw as any).cmd === "__appQueueRequest") {
    if (lastAppQueuePush != null) post(lastAppQueuePush)
    // A page reload restarts the web clock from zero; push a current state snapshot so the
    // progress bar restores immediately instead of waiting up to one 500 ms poll cycle.
    emit("state")
    return
  }

  // The page mirrors its play queue so the native app can list/drive it. Accept regardless of
  // `enabled`: the queue is page-owned data, and the UI must stay in sync even while paused.
  if (command.cmd === "queue") {
    // In Navidrome mode the app builds the queue itself. A page-pushed queue (the page mounts
    // before its appQueue mirror arrives) must not overwrite the native queue sheet or create a
    // second "current song" source.
    if (queueController != null) return
    const snapshot = writeQueue({
      tracks: command.tracks,
      currentId: command.currentId,
      at: command.at,
    })
    if (snapshot != null) {
      try { sendQueue?.(snapshot) } catch (error) { console.log("Folia native player: queue push failed", String(error)) }
    }
    return
  }

  if (command.cmd === "activate") {
    console.log("Folia native player: activate " + command.enabled)
    if (typeof command.mixWithOthers === "boolean" && command.mixWithOthers !== mixWithOthers) {
      mixWithOthers = command.mixWithOthers
      sessionReady = false
    }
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
      // Keep the app queue's highlighted row on whatever the native engine really loaded, so the
      // page and the now-playing log always describe the same song.
      try { queueController?.syncLoaded?.(id) } catch (error) { console.log("Folia native player: queue sync failed " + String(error)) }
      loadSource(src, {
        id,
        title: command.title ?? "",
        artist: command.artist ?? "",
        album: command.album ?? "",
        artwork: command.artwork ?? "",
      }, Number(command.position) || 0, command.headers, command.autoplay !== false, Number(command.duration) || 0)
      break
    }
    case "loadLocalStart": {
      localChunks = []
      localAutoplay = command.autoplay !== false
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
      seekTo(Number(command.position))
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
    case "next":
    case "prev": {
      // Web UI skip button. The app-owned queue is the single source of truth: resolve and load
      // the neighbour here so the page, the log and AVPlayer all move to the same song.
      const queue = queueController
      if (queue != null) {
        try {
          if (command.cmd === "next") queue.next()
          else queue.prev()
        } catch (error) {
          console.log("Folia native player: command skip failed " + String(error))
        }
      }
      break
    }
    case "playIndex": {
      // A tap on a non-current row (e.g. a Lattice poster). The page cannot resolve the stream
      // itself once the app owns the queue; hand the row index to the app controller, which
      // loads it through playAt() and re-pushes the mirrored queue/current index to the page.
      const queue = queueController
      if (queue != null) {
        try {
          queue.playIndex(Math.trunc(Number(command.index)) || 0)
        } catch (error) {
          console.log("Folia native player: command playIndex failed " + String(error))
        }
      } else {
        console.log("Folia native player: playIndex ignored, no app-owned queue")
      }
      break
    }
    case "playById": {
      // A tap from any Navidrome view (album / playlist / search / Lattice poster). The page never
      // knows the app queue's layout - its own list can be a completely different view - so it sends
      // only the song's stable media id. The app-owned queue resolves that id to a row and plays it.
      const queue = queueController
      if (queue != null && typeof queue.playById === "function") {
        try {
          queue.playById(String(command.id ?? ""))
        } catch (error) {
          console.log("Folia native player: command playById failed " + String(error))
        }
      } else {
        console.log("Folia native player: playById ignored, no app-owned queue")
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
  MediaPlayer.commandHandler = ((command: string, event?: any) => {
    if (!enabled) return
    // Scripting passes the drag target on the event: MediaPlayerChangePlaybackPositionCommandEvent
    // exposes `positionTime` (seconds). Accept a couple of aliases for version tolerance. Log the
    // raw event once so a real-device run can confirm the exact shape if a future OS changes it.
    const seekFromEvent = (): void => {
      const raw = typeof event === "number"
        ? event
        : (event?.positionTime ?? event?.time ?? event?.position)
      let dumped = "none"
      try { dumped = JSON.stringify(event) ?? "none" } catch (e) { dumped = String(event) }
      console.log("Folia native player: remote seek event=" + dumped)
      seekTo(Number(raw))
    }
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
        // The app-owned queue (Navidrome) is authoritative: no WebView round-trip, and its
        // `next()` wraps the last song back to the first.
        const queue = queueController
        if (queue != null) {
          try {
            if (direction === "next") queue.next()
            else queue.prev()
            break
          } catch (error) {
            console.log("Folia native player: app queue skip failed", String(error))
          }
        }
        // Otherwise prefer the page-side queue control (real handleNextTrack / handlePrevTrack),
        // falling back to the legacy labelled-button click only for older bundles.
        void controller
          .evaluateJavaScript(
            "(function(){" +
            "if (window.__foliaNativeQueue && typeof window.__foliaNativeQueue['" + direction + "'] === 'function') " +
            "{ window.__foliaNativeQueue['" + direction + "'](); return 'queue'; } " +
            "return window.__foliaSkip ? window.__foliaSkip('" + direction + "') : 'none';" +
            "})()",
          )
          .catch(() => {})
        break
      }
      case "changePlaybackPosition": {
        // Lock-screen / Control Center / Dynamic Island scrub: the target time is on the event.
        seekFromEvent()
        break
      }
      default: {
        // Some Scripting versions may surface the drag under a different command name while still
        // passing a position on the event. Handle that too, and log unknowns so a device run can
        // confirm the exact command string / event shape instead of failing silently.
        const raw = typeof event === "number"
          ? event
          : (event?.positionTime ?? event?.time ?? event?.position)
        if (raw !== undefined && Number.isFinite(Number(raw))) seekFromEvent()
        else console.log("Folia native player: remote command unhandled=" + command)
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

/** Register the sink that refreshes the native cache settings sheet on every page push. */
export function setCacheUsageSink(sink: CacheUsageSink | null): void {
  cacheUsageSink = sink
  if (sink != null) {
    try { sink(readCacheUsage()) } catch (error) { console.log("Folia cache bridge: initial usage push failed", String(error)) }
  }
}

/**
 * Ask the page's Folia cache service to run an op. Results arrive asynchronously through
 * `__cacheResult` -> `cacheUsageSink`. Safe before the page exists (no-op).
 */
export function sendCacheCommand(op: string, payload: Record<string, unknown> = {}): void {
  const controller = pageController
  if (controller == null) return
  const args = JSON.stringify(payload).replace(/</g, "\\u003c")
  const script =
    "window.__foliaCacheBridge&&window.__foliaCacheBridge.request(" +
    JSON.stringify(op) + "," + args + ")"
  void controller.evaluateJavaScript(script).catch((error: any) =>
    console.log("Folia cache bridge: send failed " + String(error)))
}

/** Register the native queue UI's sink so page pushes update the list in real time. */
export function setQueueSink(sink: SendQueue | null): void {
  sendQueue = sink
  if (sink != null) {
    const current = readQueue()
    if (current != null) {
      try { sink(current) } catch (error) { console.log("Folia native player: initial queue push failed", String(error)) }
    }
  }
}

/** Register an app-owned queue controller (Navidrome). Clears it when passed null. */
export function setNativeQueueController(controller: NativeQueueController | null): void {
  queueController = controller
}

export function clearNativeQueueController(): void {
  queueController = null
}

/** Skip via the app-owned queue when present. Returns false so callers can fall back to page JS. */
export function transportNativeQueue(direction: "next" | "prev"): boolean {
  const queue = queueController
  if (queue == null) return false
  try {
    if (direction === "next") queue.next()
    else queue.prev()
    return true
  } catch (error) {
    console.log("Folia native player: transport queue failed", String(error))
    return false
  }
}

/**
 * Push the app-owned queue (Navidrome) to the page so it can render the current song, the
 * controller and the lyrics from the SAME source the native engine is playing. Without this the
 * page keeps its own stale `currentSong`/`playQueue` (from its pre-takeover playSong flow) and
 * the lock-panel controller / lyrics show the wrong or no track. `sendState` forwards non-state
 * events straight to `window.__foliaNativeState` in the page, where the bridge consumes it.
 */
export function pushAppQueueState(snapshot: QueueSnapshot, currentIndex: number): void {
  lastAppQueuePush = {
    event: "appQueue",
    tracks: snapshot.tracks,
    currentId: snapshot.currentId,
    currentIndex,
    at: snapshot.at,
  }
  post(lastAppQueuePush)
}

/**
 * Play a queue row by index. The app-owned queue (Navidrome) resolves the source itself;
 * otherwise hand the index to the page, which resolves the real audio source.
 */
export function playQueueIndex(index: number): void {
  const queue = queueController
  if (queue != null) {
    try {
      queue.playIndex(index)
      return
    } catch (error) {
      console.log("Folia native player: app queue playIndex failed", String(error))
    }
  }
  const controller = pageController
  if (controller == null) return
  void controller
    .evaluateJavaScript(
      "(function(){return window.__foliaNativeQueue && typeof window.__foliaNativeQueue.playIndex === " +
      "'function' ? window.__foliaNativeQueue.playIndex(" + index + ") : 'none'})()",
    )
    .catch(() => {})
}

/**
 * Play a queue row by stable source id. The page sends an identity (e.g. `navidrome:123` or a
 * bare `123`), never a position: its own list may be a different Navidrome view whose indices do
 * not line up with the app queue. The app-owned queue resolves the id and drives AVPlayer itself.
 */
export function playQueueById(id: string): void {
  const queue = queueController
  if (queue != null && typeof queue.playById === "function") {
    try {
      queue.playById(String(id ?? ""))
      return
    } catch (error) {
      console.log("Folia native player: app queue playById failed", String(error))
    }
  }
  console.log("Folia native player: playById ignored, no app-owned queue")
}

/** Release native audio resources. Called on script shutdown. */
export function disposeNativePlayer(): void {
  stopPolling()
  sendState = null
  sendQueue = null
  queueController = null
  pageController = null
  enabled = false
  try { MediaPlayer.commandHandler = undefined } catch (error) { console.log("Folia native player: clear commands failed", String(error)) }
  try { player?.stop() } catch (error) { console.log("Folia native player: stop failed", String(error)) }
  try { player?.dispose() } catch (error) { console.log("Folia native player: dispose failed", String(error)) }
  player = null
  meta = { title: "", artist: "", album: "", id: "", artwork: "" }
  metaDuration = 0
  localChunks = null
  localMeta = null
}

export function isNativePlayerEnabled(): boolean {
  return enabled
}
