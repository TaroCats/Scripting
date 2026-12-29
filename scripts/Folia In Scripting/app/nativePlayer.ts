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
import { cacheBlobFilePath, cacheGet, cachePutBlobFileAsync, emitCacheMutation } from "./cacheStore"
import { markAudioCached } from "./audioCacheFlag"
import { currentCacheUsage, recordPageCacheUsage } from "./cacheStats"
import { artworkPath, clearPendingCommands, readPendingCommands, readQueue, writeQueue } from "../shared/storage"
import type { CacheUsage, PlaybackState, QueueSnapshot, QueueTrack, ResumeSnapshot, TransportAction } from "../shared/types"

type SendState = (payload: Record<string, unknown>) => void
type SendQueue = (snapshot: QueueSnapshot) => void
/** notified whenever the page reports a fresh cache-usage snapshot */
type CacheUsageSink = (usage: CacheUsage) => void
/** Native control bar subscribes here to the app-owned playback snapshot (title/position/duration/playing). */
type PlaybackSink = (state: PlaybackState) => void

/**
 * A native-side queue controller (currently the app-owned Navidrome queue). When set, it is the
 * authority for skip / play-by-index / end-of-song advance, so those paths never fall back into
 * the web page and cannot double-advance. Clear it to hand control back to the page queue.
 */
export type NativeQueueController = {
  next: () => void
  prev: () => void
  playIndex: (index: number) => void
  /** Replay the current row from the top. 单曲循环 (repeat-one): on AVPlayer `ended` the engine
   *  calls this instead of `next()` so the same song sounds again. */
  replay?: () => void
  /** Play a song by its stable source id, resolved inside the app-owned queue. The page only
   *  knows a song's identity, never the queue's position: its own list can be a different
   *  Navidrome view (album / playlist / search) whose indices do not line up with the app's.
   *  `position` / `autoplay` are used by boot-time resume to restart at the saved second without
   *  forcing sound; normal page taps leave them at defaults (0 / true) and behave as before. */
  playById?: (id: string, options?: { position?: number; autoplay?: boolean }) => void
  /** Keep the queue's highlighted row on the song the native engine actually loaded. */
  syncLoaded?: (id: string) => void
}

/* ------------------------------------------------------------------ *
 * Play mode — app-owned, shared by skip / auto-advance / queue sheet.
 * The page never decides which song plays next: this is the single source
 * of truth for 顺序 / 随机 / 单曲循环.
 * ------------------------------------------------------------------ */
export type PlayMode = "sequential" | "shuffle" | "repeatOne"
export type NativePageView = "home" | "player" | "lattice"

const KEY_PLAY_MODE = "folia.playMode"
const PLAY_MODES: PlayMode[] = ["sequential", "shuffle", "repeatOne"]
let cachedPlayMode: PlayMode | null = null

export function getPlayMode(): PlayMode {
  if (cachedPlayMode != null) return cachedPlayMode
  let mode: PlayMode = "sequential"
  try {
    const raw = Storage.get<string>(KEY_PLAY_MODE)
    if (raw === "shuffle" || raw === "repeatOne") mode = raw
  } catch (error) {
    console.log("Folia play mode: read failed " + String(error))
  }
  cachedPlayMode = mode
  return mode
}

export function setPlayMode(mode: PlayMode): void {
  cachedPlayMode = mode
  try {
    Storage.set(KEY_PLAY_MODE, mode)
  } catch (error) {
    console.log("Folia play mode: save failed " + String(error))
  }
}

/** Sequential → shuffle → repeat-one → sequential. */
export function cyclePlayMode(): PlayMode {
  const current = getPlayMode()
  const next = PLAY_MODES[(PLAY_MODES.indexOf(current) + 1) % PLAY_MODES.length]
  setPlayMode(next)
  return next
}

/** Forward row for a manual skip or auto-advance. Sequential wraps to the first row;
 *  shuffle picks any different row. Repeat-one is handled by `replay` on `ended`, so a
 *  manual next still moves on while a song is repeating. */
export function nextQueueIndex(mode: PlayMode, current: number, length: number): number {
  if (length <= 0) return -1
  if (mode === "shuffle") {
    if (length === 1) return 0
    let next = current
    while (next === current) next = Math.floor(Math.random() * length)
    return next
  }
  return (current + 1) % length
}

/** Backward row. Sequential wraps to the last row; shuffle picks any different row. */
export function prevQueueIndex(mode: PlayMode, current: number, length: number): number {
  if (length <= 0) return -1
  if (mode === "shuffle") {
    if (length === 1) return 0
    let next = current
    while (next === current) next = Math.floor(Math.random() * length)
    return next
  }
  return current <= 0 ? length - 1 : current - 1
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
  | { cmd: "playById"; id: string; position?: number; autoplay?: boolean }

type QueueCommand = { cmd: "queue"; tracks: unknown; currentId?: string; at?: number }

export type NativePlayerCommand = LoadCommand | LocalStartCommand | LocalChunkCommand | LocalEndCommand | SimpleCommand | QueueCommand | { cmd: "activate"; enabled: boolean; mixWithOthers?: boolean }

type Meta = { title: string; artist: string; album: string; id: string; artwork: string }

let player: AVPlayer | null = null
let sendState: SendState | null = null
let sendQueue: SendQueue | null = null
let cacheUsageSink: CacheUsageSink | null = null
let playbackSink: PlaybackSink | null = null
/** UI activity ping (tap/scroll/key from the page) — resets the control bar's auto-collapse timer. */
let activitySink: (() => void) | null = null
/** Current WebView page view (`player` is Folia's lyrics/player panel). */
let pageView: NativePageView = "home"
let pageViewSink: ((view: NativePageView) => void) | null = null
let queueController: NativeQueueController | null = null
/** A Web playById tap that arrived before the library queue finished loading. */
let pendingPlayById: { id: string; position: number; autoplay: boolean } | null = null
let pageController: WebViewController | null = null
let enabled = false
let sessionReady = false
/** Set by an AVAudioSession interruption; the next play/load must re-activate the session. */
let sessionNeedsReactivation = false
/** Whether the user/system intended playback when an interruption began, so `ended` can resume it. */
let resumeAfterInterruption = false
/** Logical play intent; unlike timeControlStatus it survives the system pausing AVPlayer on interruption. */
let playbackRequested = false
/** Registered AVAudioSession interruption listener (kept so dispose can remove it). */
let interruptionListener: AudioSessionInterruptionListener | null = null
/** In-flight session activation; concurrent loads share one promise instead of re-entering setCategory/setActive. */
let sessionPromise: Promise<void> | null = null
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

/**
 * When a cache-backed local file is being loaded, keep the network source so an AVPlayer decode
 * failure (bad/generic MIME, torn blob, unsupported container) can transparently retry the stream
 * instead of leaving the song silent. `onReadyToPlay` clears it once the source resolves; the
 * fallback is consumed at most once so a failing stream cannot loop back into itself.
 */
type CacheFallback = {
  id: string
  src: string
  headers?: Record<string, string>
  position: number
  autoplay: boolean
  duration: number
}
let cacheFallback: CacheFallback | null = null

/**
 * Decoded cover cache. `publishNativeNowPlaying` runs on every 500 ms state tick; decoding a
 * 600×600 JPEG each time is the single most expensive thing in the idle loop and a major heat
 * source. The cover file only changes when a new track (re)writes it, so key the cache on the
 * file's size + mtime and reuse the decoded UIImage in between.
 */
let cachedArtwork: { key: string; image: UIImage } | null = null
/** Whether the now-playing remote commands were registered for the current panel lifetime. */
let commandsRegistered = false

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
      cachedArtwork = null
      commandsRegistered = false
      return
    }
    // Decode the cover at most once per file revision. This runs on every 500 ms state tick,
    // so re-decoding the JPEG each time would burn CPU continuously (a top heat source) for a
    // bitmap that does not change while the track plays. Key on size + mtime; on a cache hit
    // reuse the already-decoded UIImage and skip both the disk read and the decode entirely.
    let artwork: UIImage | undefined
    let artworkInfo = "none"
    try {
      const path = artworkPath()
      if (FileManager.existsSync(path)) {
        const stat = FileManager.statSync(path)
        const key = stat.size + ":" + stat.modificationDate
        if (cachedArtwork != null && cachedArtwork.key === key) {
          artwork = cachedArtwork.image
          artworkInfo = "cached"
        } else {
          const loaded = UIImage.fromFile(path)
          if (loaded != null) {
            cachedArtwork = { key, image: loaded }
            artwork = loaded
            artworkInfo = "yes"
          } else {
            cachedArtwork = null
            artworkInfo = "load-failed"
          }
        }
      } else {
        cachedArtwork = null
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
    // The supported command set never changes — no need to push it to the system every 500 ms.
    // Set it once on the first published frame; `noTrack` clears the flag so a later track
    // re-registers commands after the panel was torn down.
    if (!commandsRegistered) {
      MediaPlayer.setAvailableCommands(["play", "pause", "togglePausePlay", "nextTrack", "previousTrack", "changePlaybackPosition"])
      commandsRegistered = true
    }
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

/** Run an AVPlayer/session operation on the main thread regardless of the callback's queue. */
function runOnMainSafely(action: () => void): void {
  try {
    if (typeof Thread === "undefined" || Thread.isMainThread !== false) action()
    else Thread.runInMain(action)
  } catch (error) {
    console.log("Folia native player: main dispatch failed", String(error))
  }
}

/**
 * The single cover identity shared by the control bar, the page and the artwork cache.
 *
 * A restored queue row can carry no artwork URL (the cached library only stores metadata), so
 * `meta.artwork` is empty on the first resume frame. The engine then used to emit an empty
 * artwork to NativeControls while `handleState` cached the cover under the mirror URL — the
 * strict `coverInfo.url === state.artwork` check failed and the control bar stayed on its
 * placeholder until a WebView reload re-pushed the mirror cover from the page. Mint the same
 * mirror identity here so all three consumers compare one value from the very first frame.
 */
function playbackArtworkIdentity(): string {
  if (meta.artwork) return meta.artwork
  if (!meta.id) return ""
  const id = meta.id.indexOf("navidrome:") === 0 ? meta.id.slice("navidrome:".length) : meta.id
  if (!id) return ""
  return "/api/mirror/rest/getCoverArt?id=" + encodeURIComponent(id) + "&size=600"
}

/** 当前 AVPlayer 真正加载的歌曲 id，用于区分柠檬/音源队列与插件队列的当前行。 */
export function nowPlayingTrackId(): string {
  return player == null ? "" : String(meta.id || "")
}

function currentPlaybackState(): PlaybackState {
  // Owns the audio even when AVPlayer momentarily refuses to hand back its properties: the
  // title/meta are set from the load command, so the panel and clock can still be published.
  if (player == null || (!meta.title && !meta.artist)) {
    return { ...EMPTY_STATE, artwork: playbackArtworkIdentity(), at: Date.now() }
  }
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
    artwork: playbackArtworkIdentity(),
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

/** In-flight cache downloads by song id; the queue row's single button aborts through this. */
const cacheControllers = new Map<string, AbortController>()

/** Cancel an in-progress cache download. Returns true if one was actually running. */
export function cancelCacheDownload(id: string): boolean {
  const key = String(id || "")
  const controller = cacheControllers.get(key)
  if (!controller) return false
  cacheControllers.delete(key)
  controller.abort()
  console.log("Folia cache: cancelled " + key)
  return true
}

/** Whether a download is currently running for this song id. */
export function isCacheDownloading(id: string): boolean {
  return cacheControllers.has(String(id || ""))
}

/** Strip playback-source prefixes (`navidrome:`, `lemon:`) so cache keys always use the raw song id. */
export function bareAudioId(id: string): string {
  const raw = typeof id === "string" ? id : ""
  if (raw.startsWith("navidrome:") || raw.startsWith("lemon:")) return raw.slice(raw.indexOf(":") + 1)
  return raw
}

/**
 * Download one track's full audio into the app-owned cache under `audio_<id>` — the exact key the
 * settings sheet reads and the native queue row uses for its "本地" badge. Streams the body so the
 * queue button can show real progress, and installs an AbortController so the same button can cancel
 * in place. Shared by the automatic end-of-track write and the manual row button, so both paths
 * produce one canonical entry (no duplicate copies, no divergent key rules).
 */
export function cacheAudioTrack(
  id: string,
  src: string,
  onProgress?: (loaded: number, total: number) => void,
): Promise<boolean> {
  const key = bareAudioId(id)
  const url = String(src || "")
  if (!key || !/^https?:\/\//i.test(url)) return Promise.resolve(false)

  // A second tap on the same row supersedes the older attempt rather than racing two writes.
  cancelCacheDownload(key)
  const controller = new AbortController()
  cacheControllers.set(key, controller)

  return (async () => {
    const tempPath = cacheBlobFilePath("audio_" + key) + ".part"
    try {
      try { if (FileManager.existsSync(tempPath)) FileManager.removeSync(tempPath) } catch {}
      // Generous deadline: on a large library many tracks are cached back-to-back and a big
      // file on a slow link can exceed a short timeout. The AbortController still lets the user
      // cancel in place immediately, so a longer ceiling costs nothing in responsiveness.
      const response = await fetch(url, {
        timeout: 600,
        allowInsecureRequest: true,
        signal: controller.signal,
      })
      if (!response.ok) throw new Error("HTTP " + response.status)
      const total =
        Number(response.expectedContentLength ?? response.headers.get("content-length") ?? 0) || 0

      const reader = response.body.getReader()
      let loaded = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value && value.length > 0) {
          // Stream every chunk straight to disk. Previously all chunks were accumulated in a
          // JS array (26.9 MB for one song), then copied into a merged Uint8Array, then
          // base64-encoded (another ~36 MB string) — the peak killed the app at "saved audio".
          // FileManager.appendData takes a Data object, so at most one chunk is held at a time.
          const part = Data.fromUint8Array(value)
          if (part == null) throw new Error("empty audio chunk")
          await FileManager.appendData(tempPath, part)
          loaded += value.length
          onProgress?.(loaded, total)
        }
      }
      if (controller.signal.aborted) return false

      // Normalise the descriptor MIME with the source URL's extension when the server sends a
      // generic type (e.g. application/octet-stream), so cachedAudioFileFor() can pick the right
      // container extension for the offline copy even when no srcHint is available later.
      const mime = audioMimeFor(String(response.headers.get("content-type") ?? "audio/mpeg"), url)
      // Persist the streamed file as a file-backed blob: the descriptor JSON stays tiny and the
      // bytes are never read back as one consolidated string.
      const cacheEvents = await cachePutBlobFileAsync("audio_" + key, tempPath, loaded, mime, false)
      if (!cacheEvents.some((event) => event.kind === "put")) {
        console.log("Folia cache: save failed for " + key + " (no cache event)")
        return false
      }
      for (const event of cacheEvents) emitCacheMutation(event)
      // Back on the caller's (main) thread: persist the "本地" flag into the library JSON. This
      // touches Storage and refreshes the queue snapshot (a React state update), so it must run
      // on the main thread.
      markAudioCached(key)
      console.log("Folia cache: saved audio for " + key + " (" + loaded + " bytes)")
      return true
    } catch (error) {
      try { if (FileManager.existsSync(tempPath)) FileManager.removeSync(tempPath) } catch {}
      const cancelled = controller.signal.aborted || String(error).toLowerCase().includes("abort")
      console.log(
        "Folia cache: " + (cancelled ? "cancelled" : "save failed") + " for " + key + " " + String(error),
      )
      return false
    } finally {
      cacheControllers.delete(key)
    }
  })()
}

/**
 * AVPlayer plays the app-owned Navidrome stream directly, so the web `<audio>` element never
 * fires `ended` and its cache-on-finish path never runs. Cache the finished track here instead,
 * under `audio_<raw id>` — the same key the queue's "本地" badge and cachedAudioFileFor() read.
 * In app mode the playback side of the cache is native: a later load resolves this file through
 * cachedAudioFileFor() and plays it offline; the web build never reads audio bytes.
 */
function cacheCompletedTrack(): void {
  if (!mediaCacheEnabled) return
  void cacheAudioTrack(meta.id, lastLoadedSrc)
}

function emit(state: "state" | "ready" | "ended" | "error" | "loaded", extra?: Record<string, unknown>): void {
  // A finished track is the app's only cache-write opportunity: the page never sees `ended`.
  if (state === "ended") {
    playbackRequested = false
    cacheCompletedTrack()
  }
  // Never let one failing subsystem take down the other: publishing Now Playing and pushing
  // state to the page are independent. Each is guarded so a throw in one still lets the other run.
  let playback: PlaybackState
  try {
    playback = currentPlaybackState()
  } catch (error) {
    console.log("Folia native player: state snapshot failed", String(error))
    playback = { ...EMPTY_STATE, title: meta.title, artist: meta.artist, album: meta.album, artwork: playbackArtworkIdentity(), at: Date.now() }
  }
  try {
    publishNativeNowPlaying(playback)
  } catch (error) {
    console.log("Folia native player: now playing emit failed", String(error))
  }
  // Feed the native control bar from the SAME app-owned snapshot. Its sink is independent so a
  // throwing subscriber can never stop the page push below — same isolation as Now Playing.
  if (playbackSink != null) {
    try { playbackSink(playback) } catch (error) { console.log("Folia native player: control sink failed", String(error)) }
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
      artwork: playback.artwork,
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
  // 单曲循环 replays the current row instead of moving to the next one.
  if (state === "ended" && queueController != null) {
    try {
      if (getPlayMode() === "repeatOne" && typeof queueController.replay === "function") {
        console.log("Folia native player: repeat-one, replay current song")
        queueController.replay()
      } else {
        queueController.next()
      }
    } catch (error) {
      console.log("Folia native player: app queue advance failed", String(error))
    }
  }
}

/**
 * Handle AVAudioSession interruptions (phone call, WeChat voice message, Siri, another app's
 * exclusive audio, …). iOS pauses AVPlayer when the interruption begins but never resumes it on
 * its own: the app must re-activate the session and call play() after the interruption ends.
 */
function handleAudioInterruption(type: AudioSessionInterruptionType): void {
  try {
    if (type === "began") {
      sessionNeedsReactivation = true
      resumeAfterInterruption = playbackRequested || nativeIsPlaying()
      console.log("Folia native player: audio interruption began resume=" + String(resumeAfterInterruption))
      emit("state")
      return
    }
    if (type === "ended") {
      const shouldResume = resumeAfterInterruption
      resumeAfterInterruption = false
      console.log("Folia native player: audio interruption ended resume=" + String(shouldResume))
      if (!enabled || !shouldResume || !playbackRequested) return
      // The session was deactivated by the interruption. Re-activate it before play(), otherwise
      // AVPlayer can report "playing" while the output route stays silent.
      void ensureSession().then(() => {
        if (!enabled || !playbackRequested) return
        const active = player
        if (active == null || nativeIsPlaying()) return
        safePlayerAction("resume after interruption", () => active.play())
        emit("state")
      })
      return
    }
    console.log("Folia native player: audio interruption unknown")
  } catch (error) {
    console.log("Folia native player: interruption handler failed", String(error))
  }
}

function installInterruptionListener(): void {
  if (interruptionListener != null) return
  try {
    const listener: AudioSessionInterruptionListener = (type) => {
      runOnMainSafely(() => handleAudioInterruption(type))
    }
    SharedAudioSession.addInterruptionListener(listener)
    interruptionListener = listener
    console.log("Folia native player: audio interruption listener installed")
  } catch (error) {
    console.log("Folia native player: interruption listener failed", String(error))
  }
}

/**
 * Ensure the shared AVAudioSession is configured and active. `force` re-applies the category on
 * an already-active session (used when the mix setting changes); it never deactivates the session.
 */
async function ensureSession(force = false): Promise<void> {
  installInterruptionListener()
  if (sessionReady && !force && !sessionNeedsReactivation) return
  // Rapid skips fire several loads at once. Share one in-flight activation so we never issue
  // overlapping setCategory/setActive calls (which can tear down a session that just came up).
  if (sessionPromise != null) return sessionPromise
  sessionPromise = (async () => {
    try {
      // mixWithOthers OFF (default) is required for iOS to hand us the lock-screen / Dynamic
      // Island Now Playing panel. When it is ON the app merely mixes in the background and the
      // system withholds the panel — this is now a user-facing setting (Settings → 音频).
      await SharedAudioSession.setCategory("playback", mixWithOthers ? ["mixWithOthers"] : [])
      await SharedAudioSession.setActive(true)
      sessionReady = true
      sessionNeedsReactivation = false
      // Confirm what the session actually ended up with (async, diagnostic only).
      void SharedAudioSession.categoryOptions
        .then((opts: any) => console.log("Folia native player: session options " + JSON.stringify(opts)))
        .catch(() => {})
    } catch (error) {
      console.log("Folia native player: audio session failed", String(error))
    }
  })()
  try {
    await sessionPromise
  } finally {
    // Always clear the in-flight handle so a failed attempt can be retried.
    sessionPromise = null
  }
}

/**
 * Called when the user toggles the mix-with-others setting. The category is process-wide, so
 * re-apply it in place — never deactivate the session: setActive(false) would mute a sounding
 * AVPlayer, and toggle/play have no path to re-activate it here. While the engine is off we only
 * remember the value; activate()/ensureSession() applies it on the next launch.
 */
export function setNativeMixWithOthers(mix: boolean): void {
  mixWithOthers = mix === true
  // `enabled` here is the module-level engine flag, NOT the mix value. When the engine is off or
  // the session was never started, remember the value only — activate()/ensureSession() applies it.
  if (!enabled || !sessionReady) return
  // Re-apply the category on the already-active session for BOTH directions (on and off). Keep it
  // active throughout so a sounding AVPlayer is never muted; this is the exact bug where toggling
  // mix OFF used to call setActive(false) and leave playback silently dead.
  void ensureSession(true)
}

function ensurePlayer(): AVPlayer {
  if (player != null) return player
  const next = new AVPlayer()
  next.onReadyToPlay = () => {
    // The current source resolved — a cache-backed local file decoded fine, so no fallback needed.
    cacheFallback = null
    const wasLocal = lastLoadedSrc.indexOf("/") === 0 && lastLoadedSrc.indexOf("file://") !== 0
    console.log("Folia cache play: READY source=" + (wasLocal ? "CACHE" : "NETWORK"))
    if (pendingPosition > 0) {
      try { next.currentTime = pendingPosition } catch (error) { console.log("Folia native player: restore position failed", String(error)) }
      pendingPosition = 0
    }
    emit("ready")
  }
  next.onTimeControlStatusChanged = () => emit("state")
  next.onEnded = () => emit("ended")
  next.onError = (message: string) => {
    // A cached local file can pass setSource() yet fail to build an AVPlayerItem asynchronously
    // (extension/MIME mismatch, torn bytes). Retry the network stream once instead of leaving
    // the song silent. Consumed at most once; the retried stream has no fallback attached.
    const fb = cacheFallback
    if (fb != null) {
      cacheFallback = null
      console.log("Folia cache play: local file failed (" + message + "), falling back to stream for " + fb.id)
      loadSource(fb.src, meta, fb.position, fb.headers, fb.autoplay, fb.duration)
      return
    }
    emit("error", { message })
  }
  player = next
  return next
}

/**
 * Read whether AVPlayer is currently sounding. The runtime may surface `timeControlStatus` as a
 * string ("playing") or its numeric value (2); "waiting" (1) is not yet sounding, so it counts as
 * paused. Shared by the native command handler and the transport API used by widget intents so a
 * toggle can never disagree with the state snapshot the widget renders.
 */
function nativeIsPlaying(): boolean {
  if (player == null) return false
  try {
    const status = player.timeControlStatus as unknown
    return status === "playing" || status === 2
  } catch (error) {
    console.log("Folia native player: is-playing read failed", String(error))
    return false
  }
}

/**
 * App-native transport primitives. Widget intents reach these through the ScriptSession handler,
 * so play/pause/skip are executed by the app (the single source of truth) and never by evaluating
 * JS in the page. Kept independent of pageController so a widget tap works even before the page
 * has mounted its own transport buttons.
 */
export function transportNativePlay(): void {
  playbackRequested = true
  const active = ensurePlayer()
  void ensureSession()
  safePlayerAction("native play", () => active.play())
  emit("state")
}

export function transportNativePause(): void {
  playbackRequested = false
  safePlayerAction("native pause", () => player?.pause())
  emit("state")
}

export function transportNativeToggle(): void {
  const active = ensurePlayer()
  const isPlaying = nativeIsPlaying()
  playbackRequested = !isPlaying
  // Resuming must re-assert the session just like play(): after an interruption or a route change
  // the session can be inactive even though sessionReady is still true. ensureSession() checks
  // sessionNeedsReactivation, which the interruption listener sets.
  if (!isPlaying) void ensureSession()
  safePlayerAction("native toggle", () => { if (isPlaying) active.pause(); else active.play() })
  emit("state")
}

/** True when the app can actually execute a transport command in this process. */
export function nativeTransportReady(): boolean {
  return enabled
}

/**
 * Re-assert the system Now Playing panel on app resume. Touches neither playback nor the audio
 * session — the AVPlayer session is self-managed by ensureSession() (the Web Audio BackgroundKeeper
 * interruption listener was removed with that route).
 * emit("state") rebuilds the panel from the current AVPlayer snapshot and re-pushes it to the page.
 */
export function refreshNativeNowPlaying(): void {
  if (player == null) return
  emit("state")
}

/** Poll tick counter: while paused, only emit every 4th tick (~2 s) instead of every 500 ms. */
let pollTick = 0
/** Last poll-time state signature; skip Now Playing + WebView IPC when nothing audible changed. */
let lastPollSignature = ""

/**
 * A widget intent that could not reach the ScriptSession handler queues a pending command in
 * shared storage. Until now that queue was only replayed on the next cold boot — so a tap on
 * the home-screen widget while the app was alive but its session request timed out appeared
 * to do nothing, then skipped a song much later. Drain it from the already-running native
 * poll (same main-thread loop that pushes playback state) so the command lands while the
 * player is still alive.
 */
function consumePendingWidgetCommands(): void {
  try {
    const pending = readPendingCommands()
    if (pending.length === 0) return
    clearPendingCommands()
    console.log("Folia native player: pending widget commands " + pending.map((command) => command.action).join(","))
    for (const command of pending) {
      if (command.action === "toggle") transportNativeToggle()
      else if (command.action === "next" || command.action === "prev") transportNativeQueue(command.action)
    }
  } catch (error) {
    console.log("Folia native player: pending widget command failed " + String(error))
  }
}

function startPolling(): void {
  if (pollTimer != null) return
  pollTimer = setInterval(() => {
    if (!enabled || player == null) return
    pollTick++
    consumePendingWidgetCommands()
    // Paused + progress frozen: an emit every 500 ms is pure CPU/WebView IPC waste. Play/pause
    // transitions themselves emit immediately via onTimeControlStatusChanged, so the UI and the
    // lock-screen panel still flip at once. A slow tick keeps state mirrors / keep-alive honest.
    if (!nativeIsPlaying() && pollTick % 4 !== 0) return
    // Event-driven dedupe: only push when the visible playback state changed (position at 1 s
    // granularity). Keeps the progress bar smooth while avoiding ~2 redundant bridge messages
    // and Now Playing writes per second during playback or when paused.
    const playing = nativeIsPlaying()
    const position = Math.floor(safePlayerNumber(() => player!.currentTime))
    const duration = Math.floor(safePlayerNumber(() => player!.duration))
    const artwork = playbackArtworkIdentity()
    const signature = [
      String(playing), String(position), String(duration), meta.id, meta.title, meta.artist,
      meta.album, artwork, String(queueController != null),
    ].join("|")
    if (signature === lastPollSignature) return
    lastPollSignature = signature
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
  fallback?: Omit<CacheFallback, "id">,
): void {
  const active = ensurePlayer()
  playbackRequested = autoplay
  meta = nextMeta
  cacheFallback = fallback ? { id: nextMeta.id, ...fallback } : null
  metaDuration = Number.isFinite(duration) && duration > 0 ? duration : 0
  lastLoadedSrc = src
  // Clamp the restore target too: a snapshot whose duration was stale (or a hand-crafted load
  // command) must not seek past the end of the new stream. duration may still be 0 while a
  // network stream resolves, so cap the unknown-length case as well.
  const bounded = duration > 0 && position > duration ? duration : position
  pendingPosition = Number.isFinite(bounded) && bounded > 0
    ? Math.min(bounded, 24 * 60 * 60)
    : 0
  void ensureSession().then(() => {
    const local = src.indexOf("file://") !== 0 && src.indexOf("/") === 0
    const ok = headers && Object.keys(headers).length > 0
      ? active.setSource(src, { headers })
      : active.setSource(src)
    console.log("Folia native player: setSource " + (ok ? "OK" : "FAIL") + " local=" + local + " src=" + src)
    if (!ok) {
      // Synchronous rejection of a cache-backed local file: retry the stream immediately.
      const fb = cacheFallback
      if (fb != null) {
        cacheFallback = null
        console.log("Folia cache play: setSource failed, falling back to stream for " + fb.id)
        loadSource(fb.src, meta, fb.position, fb.headers, fb.autoplay, fb.duration)
        return
      }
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
  }).catch((error) => {
    // ensureSession() swallows its own errors, but setSource/emit inside the .then() must never
    // escape as an unhandled rejection — that used to take down the whole script mid-load.
    // Log only: pushing an "error" event into the page from this catch used to flip the Web UI
    // into a broken state mid-skip (page vanished after a widget next). The thread fix above is
    // the real remedy; do not re-introduce a second web push on the failure path.
    console.log("Folia native player: load failed " + String(error))
  })
}

const playableCacheCopies = new Map<string, { path: string; ext: string }>()

/** Sniff an audio container from the first bytes of a cached blob when its MIME is generic. */
function sniffAudioExtension(bytes: Uint8Array): string | null {
  if (bytes.length < 4) return null
  const tag = (offset: number, length: number): string => {
    let out = ""
    for (let i = offset; i < Math.min(offset + length, bytes.length); i++) {
      out += String.fromCharCode(bytes[i])
    }
    return out
  }
  if (tag(0, 4) === "fLaC") return ".flac"
  if (tag(0, 4) === "OggS") return ".ogg"
  if (tag(4, 4) === "ftyp") return ".m4a"
  if (tag(0, 4) === "RIFF" && tag(8, 4) === "WAVE") return ".wav"
  if (tag(0, 4) === "FORM" && (tag(8, 4) === "AIFF" || tag(8, 4) === "AIFC")) return ".aiff"
  if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return ".aac"
  if (tag(0, 3) === "ID3" || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return ".mp3"
  return null
}

/** Canonical MIME for a cached blob, derived from the response type or the stream URL extension. */
function audioMimeFor(mime: string, srcHint?: string): string {
  const ext = audioExtensionFor(mime, srcHint)
  const byExt: Record<string, string> = {
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".flac": "audio/flac",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".aiff": "audio/aiff",
  }
  return byExt[ext] ?? mime
}

/**
 * Map a cached track's recorded MIME type to a file extension AVPlayer can sniff.
 *
 * `AVPlayer.setSource(filePath, { headers })` has NO mime option — on a local file iOS infers the
 * container purely from the extension. Writing the base64 blob to an extension-less temp file is
 * exactly why a cached song "loads" (setSource returns true) yet never sounds: the AVPlayerItem
 * cannot build and `onError` fires asynchronously with no visible log. A conservative extension —
 * narrowed further by the original stream URL when the MIME is generic — makes those same bytes
 * playable offline.
 */
function audioExtensionFor(mime: string, srcHint?: string, header?: Uint8Array): string {
  const normalized = String(mime || "").split(";")[0].trim().toLowerCase()
  const direct: Record<string, string> = {
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/mpeg3": ".mp3",
    "audio/x-mp3": ".mp3",
    "audio/x-mpeg-3": ".mp3",
    "audio/mp4": ".m4a",
    "audio/m4a": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/aac": ".m4a",
    "audio/x-aac": ".m4a",
    "audio/aacp": ".m4a",
    "audio/mp4a-latm": ".m4a",
    "audio/alac": ".m4a",
    "audio/x-alac": ".m4a",
    "audio/flac": ".flac",
    "audio/x-flac": ".flac",
    "application/flac": ".flac",
    "application/x-flac": ".flac",
    "audio/wav": ".wav",
    "audio/wave": ".wav",
    "audio/x-wav": ".wav",
    "audio/vnd.wave": ".wav",
    "audio/ogg": ".ogg",
    "application/ogg": ".ogg",
    "audio/opus": ".ogg",
    "audio/aiff": ".aiff",
    "audio/x-aiff": ".aiff",
  }
  const exact = direct[normalized]
  if (exact != null) return exact
  // Generic MIME (e.g. application/octet-stream): keywords first, then the source URL path.
  if (normalized.indexOf("mpeg") >= 0 || normalized.indexOf("mp3") >= 0) return ".mp3"
  if (normalized.indexOf("mp4") >= 0 || normalized.indexOf("m4a") >= 0 || normalized.indexOf("aac") >= 0) return ".m4a"
  if (normalized.indexOf("flac") >= 0) return ".flac"
  if (normalized.indexOf("wav") >= 0) return ".wav"
  if (normalized.indexOf("ogg") >= 0 || normalized.indexOf("opus") >= 0) return ".ogg"
  if (header != null) {
    const sniffed = sniffAudioExtension(header)
    if (sniffed != null) return sniffed
  }
  if (srcHint) {
    try {
      const path = String(srcHint).split("?")[0].split("#")[0]
      const slash = path.lastIndexOf("/")
      const dot = path.lastIndexOf(".")
      if (dot > slash) {
        const ext = path.slice(dot).toLowerCase()
        if (/^\.(mp3|m4a|aac|flac|wav|ogg|opus|aiff|aif|caf)$/.test(ext)) return ext
      }
    } catch {
      // A bad srcHint only costs the extension hint; never break cache playback over it.
    }
  }
  return ".mp3"
}

/**
 * AVPlayer needs a local file whose extension matches its audio container. File-backed cache blobs
 * are stored as `.blob` for cache bookkeeping, so prepare a stable playable copy with the real
 * container extension (sniffed from the file header when the descriptor MIME is generic).
 */
function playableAudioFileFor(filePath: string, mime: string, srcHint: string | undefined, bare: string): string {
  const knownExt = /\.(mp3|m4a|aac|flac|wav|ogg|aiff|aif|caf)$/i.exec(filePath)?.[1]?.toLowerCase()
  if (knownExt) return filePath
  const bytes = FileManager.readAsBytesSync(filePath)
  const ext = audioExtensionFor(mime, srcHint, bytes)
  const cached = playableCacheCopies.get(filePath)
  if (cached != null && cached.ext === ext) {
    try {
      if (FileManager.existsSync(cached.path)) return cached.path
    } catch {}
  }
  const safeName = bare.replace(/[^a-zA-Z0-9._-]/g, "_")
  const playPath = FileManager.temporaryDirectory + "/folia-cache-" + safeName + ext
  FileManager.writeAsBytesSync(playPath, bytes)
  playableCacheCopies.set(filePath, { path: playPath, ext })
  console.log("Folia cache play: prepared " + ext + " copy for " + bare)
  return playPath
}

/**
 * Resolve a playable local file for a track from the app-owned audio cache.
 *
 * The cache is written by `cacheAudioTrack` under `audio_<id>` (raw id, matching the native queue
 * and the "本地" badge). On a hit the cached file is resolved to a temp file with the real audio
 * container extension and handed to AVPlayer, so an already-cached song plays back from disk
 * (offline, no stream request). This is the native playback side of the cache — the web build
 * never reads audio bytes in app mode.
 *
 * Returns null (caller falls back to the network `src`) on a miss, when caching is disabled, or on
 * any read/decode/write failure: a torn or oversized cache entry must never break playback.
 */
function cachedAudioFileFor(id: string, srcHint?: string): string | null {
  if (!mediaCacheEnabled) return null
  // The page addresses library songs as `navidrome:<id>` or `lemon:<id>`; the cache key is the raw id.
  const bare = bareAudioId(id)
  if (!bare) return null
  const key = "audio_" + bare
  try {
    const entry = cacheGet(key)
    if (!entry.found || entry.kind !== "blob" || (!entry.base64 && !entry.file)) {
      console.log("Folia cache play: MISS " + key + " (found=" + entry.found + ", kind=" + (entry.found ? entry.kind : "none") + ")")
      return null
    }
    // New file-backed cache entries point straight at the raw audio file; no base64 round trip.
    if (entry.file) {
      try {
        if (FileManager.existsSync(entry.file)) {
          const playPath = playableAudioFileFor(entry.file, entry.mime || "", srcHint, bare)
          console.log("Folia cache play: HIT " + key + " file=" + playPath)
          return playPath
        }
      } catch (error) {
        console.log("Folia cache play: FILE CHECK FAILED " + key + " " + String(error))
      }
      console.log("Folia cache play: MISSING FILE " + key + " " + entry.file)
      return null
    }
    const data = Data.fromBase64String(entry.base64)
    if (data == null) {
      console.log("Folia cache play: DECODE FAILED " + key)
      return null
    }
    // AVPlayer sniffs a local file's container from its extension; an extension-less temp file
    // sets fine but never decodes. Always append one derived from the cached MIME / source URL.
    const ext = audioExtensionFor(entry.mime, srcHint)
    const safeName = bare.replace(/[^a-zA-Z0-9._-]/g, "_")
    const filePath = FileManager.temporaryDirectory + "/folia-cache-" + safeName + ext
    FileManager.writeAsDataSync(filePath, data)
    console.log(
      "Folia cache play: HIT " + key + " mime=" + entry.mime + " ext=" + ext +
      " bytes=" + entry.base64.length + " path=" + filePath,
    )
    return filePath
  } catch (error) {
    console.log("Folia cache play: OPEN FAILED " + key + " " + String(error))
    return null
  }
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
  try {
    handleNativeCommandUnsafe(raw)
  } catch (error) {
    console.log("Folia native player: command failed", String(error))
  }
}

function handleNativeCommandUnsafe(raw: any): void {
  if (raw == null || typeof raw !== "object" || typeof raw.cmd !== "string") return
  const command = raw as NativePlayerCommand

  // One line per command proves the page -> native channel is alive on a real device.
  // (The 500ms poll calls emit() directly, so it does not spam this.)
  if (command.cmd === "load" || command.cmd === "play" || command.cmd === "pause") {
    console.log("Folia native player: command " + command.cmd + " enabled=" + enabled + " hasPlayer=" + (player != null))
  }

  // UI activity ping from the page (tap / scroll / key inside the WebView): restart the
  // native control bar's auto-collapse timer. Fire-and-forget; never blocks the bridge.
  if ((raw as any).cmd === "activity") {
    if (activitySink != null) {
      try { activitySink() } catch (error) { console.log("Folia native player: activity sink failed", String(error)) }
    }
    return
  }

  // Page navigation state from the WebView bridge. NativeControls uses this to turn the
  // play.house/lyrics button into a back-home button while the player/lyrics panel is open.
  if ((raw as any).cmd === "pageView") {
    const rawView = (raw as any).view
    const nextView: NativePageView = rawView === "player" || rawView === "lattice" ? rawView : "home"
    setNativePageView(nextView)
    return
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
        // Record the page's usage as an incremental hint in the JSON stats store.
        // The sheet reads stats from that store only; no Storage write or full scan here.
        recordPageCacheUsage(result)
        cacheUsageSink?.(currentCacheUsage())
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
      playbackRequested = false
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
      const position = Number(command.position) || 0
      const autoplay = command.autoplay !== false
      const duration = Number(command.duration) || 0
      // A cached song plays straight from the app-owned cache (offline-capable). Pass the stream
      // URL as a hint so a generic MIME still gets the right temp-file extension. The local file
      // needs no HTTP headers; on a miss or any cache failure we fall back to the network stream.
      const cachedFile = cachedAudioFileFor(id, src)
      const playSrc = cachedFile ?? src
      // The cached file is a complete track, so an empty network src is fine on a cache hit.
      if (!playSrc) { emit("error", { message: "音源地址为空" }); return }
      console.log("Folia cache play: load id=" + id + " source=" + (cachedFile ? "CACHE" : "NETWORK"))
      // Keep the app queue's highlighted row on whatever the native engine really loaded, so the
      // page and the now-playing log always describe the same song.
      try { queueController?.syncLoaded?.(id) } catch (error) { console.log("Folia native player: queue sync failed " + String(error)) }
      loadSource(playSrc, {
        id,
        title: command.title ?? "",
        artist: command.artist ?? "",
        album: command.album ?? "",
        artwork: command.artwork ?? "",
      }, position, cachedFile ? undefined : command.headers, autoplay, duration,
        // Keep the stream as a one-shot escape hatch if the local file decodes to nothing.
        cachedFile && src
          ? { src, headers: command.headers, position, autoplay, duration }
          : undefined)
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
    case "play":
      transportNativePlay()
      break
    case "pause":
      transportNativePause()
      break
    case "stop": {
      playbackRequested = false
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
      const requestedId = String(command.id ?? "")
      if (requestedId.startsWith("plugin:")) {
        try {
          const pluginQueue = require("./pluginQueue") as {
            playPluginQueueById: (id: string, options?: { position?: number; autoplay?: boolean }) => boolean
          }
          if (pluginQueue.playPluginQueueById(requestedId, {
            position: Number(command.position) || 0,
            autoplay: command.autoplay !== false,
          })) {
            enterPlayerPage()
            break
          }
        } catch (error) {
          console.log("Folia native player: plugin playById failed " + String(error))
        }
      }
      // A tap from any Navidrome view (album / playlist / search / Lattice poster). The page never
      // knows the app queue's layout - its own list can be a completely different view - so it sends
      // only the song's stable media id. The app-owned queue resolves that id to a row and plays it.
      const queue = queueController
      if (queue == null || typeof queue.playById !== "function") {
        // Web is UI only and has already handed us the tap. Hold it until syncMusicLibrary()
        // installs the controller so an early click is not lost.
        const id = String(command.id ?? "")
        if (id) {
          pendingPlayById = {
            id,
            position: Number(command.position) || 0,
            autoplay: command.autoplay !== false,
          }
          console.log("Folia native player: playById queued, waiting for app-owned queue " + id)
          enterPlayerPage()
        } else {
          console.log("Folia native player: playById ignored, empty id")
        }
        break
      }
      {
        try {
          queue.playById(String(command.id ?? ""), {
            position: Number(command.position) || 0,
            autoplay: command.autoplay !== false,
          })
        } catch (error) {
          console.log("Folia native player: command playById failed " + String(error))
        }
        // A user tap on a cover / play button must land on the player page (#player). Web is UI
        // only and cannot observe app-owned playback, so ask the page to navigate through the same
        // bridge call the lyrics button uses — `window.__foliaOpenLyrics()` is the call known to
        // land on #player.
        enterPlayerPage()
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
    // MediaPlayer remote commands (widget next/prev, lock screen, Control Center) are SYSTEM
    // callbacks. Scripting dispatches some system callbacks off the main queue, and everything
    // below touches main-thread-only APIs: AVPlayer, MediaPlayer.nowPlayingInfo and WKWebView via
    // evaluateJavaScript. Running a widget "next" off-main is exactly what produced
    // `now playing READBACK title=NULL` (the panel write was rejected) AND crashed the web UI.
    // Hop onto the main thread first so the whole async chain — queue.next() -> playAt() -> fetch
    // -> loadSource() -> emit() -> evaluateJavaScript() — resumes on the main thread too (async
    // I/O returns to the thread it was started from). One line per command proves the thread.
    const isMain = typeof Thread === "undefined" || Thread.isMainThread !== false
    console.log("Folia native player: remote " + command + " main=" + String(isMain))
    const handle = (): void => {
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
      case "play":
        transportNativePlay()
        break
      case "pause":
        transportNativePause()
        break
      case "togglePausePlay":
        // Same primitive the widget intent calls through the session handler — one toggle
        // implementation for remote commands and widget taps alike.
        transportNativeToggle()
        break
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
    // End of handle().
    }

    // System callbacks (widget AudioPlaybackIntent, lock screen, Control Center) are dispatched
    // by Scripting off the main queue. Everything in handle() touches main-thread-only APIs
    // (AVPlayer, MediaPlayer.nowPlayingInfo, WKWebView.evaluateJavaScript), so hop onto the main
    // thread first; async continuations started here (queue.next -> fetch -> load -> emit) resume
    // on the main thread too. Running a widget "next" off-main is what rejected the panel write
    // (READBACK title=NULL) and killed the WebContent process (page UI vanished).
    const runHandle = (): void => {
      try {
        handle()
      } catch (error) {
        console.log("Folia native player: remote command failed", String(error))
      }
    }
    try {
      if (isMain) {
        runHandle()
      } else {
        Thread.runInMain(runHandle)
      }
    } catch (error) {
      console.log("Folia native player: remote command dispatch failed", String(error))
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
          // Read it from the state payload so the app's own snapshot is the single source of
          // truth — if a future emit path forgets artwork, the engine sees the same gap we do.
          artwork: String(payload.artwork ?? meta.artwork ?? ""),
          playing: payload.playing === true,
          position: Number(payload.position) || 0,
          duration: Number(payload.duration) || 0,
          canNext: true,
          canPrev: true,
          // Keep the stable song key from emit() so the engine can persist a resume record that
          // identifies the track by id, not by a (possibly duplicated) title.
          ...(typeof payload.trackId === "string" && payload.trackId
            ? { trackId: payload.trackId }
            : {}),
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
    try { sink(currentCacheUsage()) } catch (error) { console.log("Folia cache bridge: initial usage push failed", String(error)) }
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
  if (controller != null) flushPendingPlayById()
}

export function clearNativeQueueController(): void {
  queueController = null
}

/** Replay the earliest Web playById tap that arrived before the app queue was ready. */
function flushPendingPlayById(): void {
  const pending = pendingPlayById
  if (pending == null || queueController == null) return
  pendingPlayById = null
  console.log("Folia native player: replaying queued playById " + pending.id)
  handleNativeCommand({
    cmd: "playById",
    id: pending.id,
    position: pending.position,
    autoplay: pending.autoplay,
  })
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
/**
 * A cover URL the WebView can always load, regardless of the upstream auth state.
 *
 * The library snapshots carry REMOTE cover URLs (Navidrome `getCoverArt` / Lemon `tag/cover`) with
 * an access token baked into the query. Handing those straight to the page means every <img> is a
 * cross-origin request with a token that can expire or be rotated by a background refresh, so a
 * cover silently turns into a broken image. Re-point the mirrored queue at the app's OWN HTTP
 * mirror instead: it is same-origin with the page, and `handleMirrorEndpoint` re-reads the current
 * config/token on every request, so the picture stays valid for the whole session. The native
 * engine keeps the original remote URL for its own AVPlayer/Now-Playing cache (widget still needs
 * a real URL) — only the page-facing copy is rewritten here.
 */
function pageCoverUrl(track: QueueTrack): string {
  const id = track.navidromeId || track.id
  // Preserve "this song has no cover": don't mint a mirror URL that would just 404 and cost a
  // request. The page renders its Disc placeholder for an empty artwork instead.
  if (!id || (!track.artwork && !track.coverArtUrl)) return ""
  return "/api/mirror/rest/getCoverArt?id=" + encodeURIComponent(id) + "&size=600"
}

export function pushAppQueueState(snapshot: QueueSnapshot, currentIndex: number): void {
  lastSourceQueueSnapshot = snapshot
  lastSourceQueueCurrentIndex = currentIndex
  postMergedQueue(-1)
}

let lastSourceQueueSnapshot: QueueSnapshot | null = null
let lastSourceQueueCurrentIndex = -1

/** 重新把「音源队列 + 插件队列」统一推送给 Web（插件队列增删改或切歌时调用）。 */
export function pushMergedAppQueue(pluginIndex = -1): void {
  postMergedQueue(pluginIndex)
}

function postMergedQueue(pluginIndex: number): void {
  const snapshot = lastSourceQueueSnapshot
  if (snapshot == null) return
  const pageTracks = snapshot.tracks.map((track) => {
    const cover = pageCoverUrl(track)
    if (!cover) return track
    return { ...track, artwork: cover, coverArtUrl: cover }
  })
  let pluginTracks: QueueTrack[] = []
  try {
    const pluginQueue = require("./pluginQueue") as { getPluginQueueTracks: () => QueueTrack[] }
    pluginTracks = pluginQueue.getPluginQueueTracks()
  } catch { /* plugin queue not loaded yet */ }
  const allTracks = [...pageTracks, ...pluginTracks]
  const activePlugin = pluginIndex >= 0 && pluginIndex < pluginTracks.length ? pluginTracks[pluginIndex] : null
  const effectiveIndex = activePlugin ? pageTracks.length + pluginIndex : lastSourceQueueCurrentIndex
  lastAppQueuePush = {
    event: "appQueue",
    tracks: allTracks,
    currentId: activePlugin ? activePlugin.id : snapshot.currentId,
    currentIndex: effectiveIndex,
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
export function playQueueById(
  id: string,
  options?: { position?: number; autoplay?: boolean },
): boolean {
  const queue = queueController
  if (queue != null && typeof queue.playById === "function") {
    try {
      queue.playById(String(id ?? ""), options)
      return true
    } catch (error) {
      console.log("Folia native player: app queue playById failed", String(error))
      return false
    }
  }
  console.log("Folia native player: playById ignored, no app-owned queue")
  return false
}

/**
 * Restore the last song from a persisted resume record. This is the single native-side entry the
 * engine calls during boot: it restores the play mode, clamps the saved second once more (the
 * storage layer already normalises, but the queue may have a different duration after a refresh),
 * and hands the id to the active app-owned queue.
 *
 * Returns true only when a queue actually accepted the request, so the caller can log / clear a
 * one-shot restore flag and avoid retrying forever when the library is disabled.
 */
export function resumePlayback(snapshot: ResumeSnapshot): boolean {
  if (!enabled) return false
  if (snapshot.playMode != null) setPlayMode(snapshot.playMode)
  const duration = Number.isFinite(snapshot.duration) && snapshot.duration > 0 ? snapshot.duration : 0
  const rawPosition = Number.isFinite(snapshot.position) && snapshot.position > 0 ? snapshot.position : 0
  const position = duration > 0 ? Math.min(rawPosition, duration) : Math.min(rawPosition, 24 * 60 * 60)
  const bare = snapshot.id.indexOf("navidrome:") === 0
    ? snapshot.id.slice("navidrome:".length)
    : snapshot.id
  const accepted = playQueueById(bare, { position, autoplay: snapshot.playing })
  if (accepted) {
    console.log(
      "Folia native player: resume " + bare + " at " + position.toFixed(1) + "/" +
      duration.toFixed(1) + " autoplay=" + snapshot.playing + " source=" + snapshot.source,
    )
  }
  return accepted
}

/** Release native audio resources. Called on script shutdown. */
export function disposeNativePlayer(): void {
  stopPolling()
  sendState = null
  sendQueue = null
  playbackSink = null
  pageViewSink = null
  pageView = "home"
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
  cacheFallback = null
  // A later activate()/boot must re-establish the session from scratch rather than trusting a
  // stale ready flag; drop any in-flight activation as well.
  sessionReady = false
  sessionNeedsReactivation = false
  resumeAfterInterruption = false
  playbackRequested = false
  sessionPromise = null
  if (interruptionListener != null) {
    try { SharedAudioSession.removeInterruptionListener(interruptionListener) } catch (error) { console.log("Folia native player: remove interruption listener failed", String(error)) }
    interruptionListener = null
  }
}

export function isNativePlayerEnabled(): boolean {
  return enabled
}

/* ------------------------------------------------------------------ *
 * Native control bar bridge.
 *
 * The bar is a native JSX view, not the WebView. Per the project rule the
 * app is the single source of truth: it READS the AVPlayer snapshot through
 * `subscribeNativePlayback` and WRITES only through these app-owned commands.
 * The WebView is never asked to play or seek — it is only told to show lyrics.
 * ------------------------------------------------------------------ */

/**
 * Subscribe the native control bar to the app-owned playback snapshot.
 * Fires immediately with the current state, then on every emit() (~500 ms while
 * playing, throttled while paused). Returns an unsubscribe function.
 */
export function subscribeNativePlayback(sink: PlaybackSink): () => void {
  playbackSink = sink
  // Seed from a fresh snapshot so the bar paints before the first poll tick.
  try { sink(currentPlaybackState()) } catch (error) { console.log("Folia native player: control seed failed", String(error)) }
  return () => {
    if (playbackSink === sink) playbackSink = null
  }
}

/**
 * Subscribe to UI activity pings from the page (tap / scroll / key etc.). The page posts
 * `{ cmd: "activity" }` over the bridge so the native control bar knows the user is still
 * interacting (even inside the WebView) and can restart its auto-collapse timer.
 */
export function subscribeActivity(sink: () => void): () => void {
  activitySink = sink
  return () => {
    if (activitySink === sink) activitySink = null
  }
}

function setNativePageView(view: NativePageView): void {
  if (pageView === view) return
  pageView = view
  console.log("Folia native player: page view " + view)
  if (pageViewSink != null) {
    try { pageViewSink(view) } catch (error) { console.log("Folia native player: page view sink failed", String(error)) }
  }
}

export function getNativePageView(): NativePageView {
  return pageView
}

export function subscribeNativePageView(sink: (view: NativePageView) => void): () => void {
  pageViewSink = sink
  try { sink(pageView) } catch (error) { console.log("Folia native player: page view sink failed", String(error)) }
  return () => {
    if (pageViewSink === sink) pageViewSink = null
  }
}

/** Seek the native player directly (seconds). Shares the exact clamp used by the page and remote scrubs. */
export function seekNative(position: number): void {
  seekTo(position)
}

/** Ask the WebView to reveal its lyrics panel. Web stays a UI layer: the app only issues the command. */
export function openLyricsPanel(): void {
  const controller = pageController
  if (controller == null) return
  void controller
    .evaluateJavaScript("window.__foliaOpenLyrics&&window.__foliaOpenLyrics()")
    .catch((error: any) => console.log("Folia native player: open lyrics failed " + String(error)))
}

/**
 * Ask the WebView to drop its in-memory lyric payload and read it again from the mirror.
 *
 * Used after the app rewrote a track's cached lyric (manual match): the page keeps the resolved
 * lyric on its song object, so a plain re-render would keep showing the old text.
 */
export function refreshLyricsPanel(): void {
  const controller = pageController
  if (controller == null) return
  void controller
    .evaluateJavaScript("window.__foliaRefreshLyrics&&window.__foliaRefreshLyrics()")
    .catch((error: any) => console.log("Folia native player: refresh lyrics failed " + String(error)))
}

/** Leave the WebView's lyrics/player page and return to Folia's home view. */
export function returnHomeFromLyricsPanel(): void {
  const controller = pageController
  if (controller == null) return
  void controller
    .evaluateJavaScript("window.__foliaGoHome&&window.__foliaGoHome()")
    .catch((error: any) => console.log("Folia native player: return home failed " + String(error)))
}

/**
 * Ask the page to show the player (#player). Same bridge call as the lyrics button:
 * `window.__foliaOpenLyrics()` is the Web-side entry that lands on #player. Used after a
 * user-initiated play (cover / play button) so the tap also opens the player page.
 */
function enterPlayerPage(): void {
  const controller = pageController
  if (controller == null) return
  void controller
    .evaluateJavaScript("window.__foliaOpenLyrics&&window.__foliaOpenLyrics()")
    .catch((error: any) => console.log("Folia native player: enter player failed " + String(error)))
}
