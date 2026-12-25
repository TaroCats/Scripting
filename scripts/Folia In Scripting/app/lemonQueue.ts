/**
 * App-side Lemon Music play queue.
 *
 * This is the "lemon" backend counterpart of navidromeQueue: when the user selects the Lemon
 * library type, THIS controller becomes the native player's queue authority (skip, queue tap,
 * end-of-song wrap and play-by-id all route here). Selecting "navidrome" keeps the untouched
 * Subsonic queue instead. The two modules never call into each other and only one controller is
 * installed into nativePlayer at a time.
 *
 * Identity is the library index `trackId` (UUID), and playback uses a short-lived HMAC ticket
 * from POST /api/v1/play/url rather than a persisted token URL. The ticket is fetched on demand
 * so fast skipping cannot be broken by a slow, stale resolve.
 */
import type { QueueSnapshot, QueueTrack, Settings } from "../shared/types"
import { addAudioCacheFlagListener, backfillAudioCachedFlags, withAudioCachedFlags } from "./audioCacheFlag"
import { cacheHasAsync, scheduleCacheScan } from "./cacheStore"
import {
  lemonCoverUrl,
  lemonFallbackStreamUrl,
  lemonFetchTrackById,
  lemonPlayUrl,
  readLemonConfig,
  type LemonConfig,
  type LemonTrack,
} from "./lemonClient"
import {
  forgetLemonLibrary,
  fullLemonScan,
  loadLemonCached,
  refreshLemonLibrary,
  setLemonHydrator,
} from "./lemonLibrary"
import {
  clearNativeQueueController,
  getPlayMode,
  handleNativeCommand,
  nextQueueIndex,
  prevQueueIndex,
  pushAppQueueState,
  setNativeQueueController,
  type NativeQueueController,
} from "./nativePlayer"

let tracks: LemonTrack[] = []
// Mapped QueueTrack list is rebuilt only when the source array reference changes (cache restore,
// full scan, incremental refresh, appended playById track). All updates replace `tracks` with a
// new array, so a reference check is reliable; skips/replay/state-sync change only currentIndex
// and previously re-mapped ~2000 rows on every pushQueue(), which stuttered the queue sheet.
let mappedTracks: QueueTrack[] = []
let mappedTracksSource: LemonTrack[] | null = null
let currentIndex = -1
let config: LemonConfig | null = null
let onChange: ((snapshot: QueueSnapshot) => void) | null = null
/** Authoritative song count from /api/v1/library/scan-status, surfaced to the settings UI. */
let serverTotal: number | null = null
/** Monotonic token: a slow ticket resolve for an older song must not overwrite a newer load. */
let playSeq = 0
/**
 * Generation token for background refreshes. Bumped on load/deactivate and on each refresh so a
 * rescan finishing late (after a settings reload or backend switch) cannot overwrite the queue.
 */
let refreshSeq = 0

/**
 * Rebuild a cached row into a playable track. Cached rows store the trackId plus filePath (never a
 * token-bearing URL); the stream fallback and cover are regenerated from the live config/token so
 * a stale token can never be persisted. The ticket URL is resolved separately in playAt().
 */
setLemonHydrator((cached) => ({
  id: cached.id,
  title: cached.title,
  artist: cached.artist,
  album: cached.album,
  artwork: config ? lemonCoverUrl(config, cached.filePath ?? "") : cached.artwork,
  duration: cached.duration,
  streamUrl: config ? lemonFallbackStreamUrl(config, cached.filePath ?? "") : "",
  coverArtId: cached.coverArtId,
  albumId: cached.albumId,
  artistId: cached.artistId,
  filePath: cached.filePath ?? "",
  ...(cached.lyric ? { lyric: cached.lyric } : {}),
  ...(cached.audioCachedAt && cached.audioCachedAt > 0 ? { audioCachedAt: cached.audioCachedAt } : {}),
}))

function snapshot(): QueueSnapshot {
  // Reuse the mapped array on current-index-only changes so the queue sheet does not re-map
  // every row on each skip / replay / state sync.
  if (mappedTracksSource !== tracks) {
    mappedTracks = tracks.map((track) => ({
      id: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork: track.artwork,
      duration: track.duration,
      streamUrl: track.streamUrl,
      coverArtUrl: track.artwork,
      // Reuse the resolved-playback field so the native queue rows need no separate code path in
      // QueueView / writeQueue. For Lemon this is the index trackId (UUID).
      navidromeId: track.id,
      ...(track.audioCachedAt && track.audioCachedAt > 0 ? { audioCachedAt: track.audioCachedAt } : {}),
    }))
    mappedTracksSource = tracks
  }
  const list = mappedTracks
  const current = currentIndex >= 0 && currentIndex < tracks.length ? tracks[currentIndex] : null
  return {
    tracks: list,
    currentId: current ? current.id : "",
    at: Date.now(),
    ...(serverTotal != null ? { lemonTotal: serverTotal } : {}),
  }
}

function pushQueue(): void {
  const next = snapshot()
  try {
    onChange?.(next)
  } catch (error) {
    console.log("Folia lemon queue: sink failed " + String(error))
  }
  // Mirror the app-owned queue + current index into the page so its controller and lyrics render
  // from the very track the native engine is playing.
  try {
    pushAppQueueState(next, currentIndex)
  } catch (error) {
    console.log("Folia lemon queue: page sync failed " + String(error))
  }
}

/** Refresh in-memory rows when a persisted "本地" flag changes outside the queue. */
addAudioCacheFlagListener(() => {
  if (config == null || tracks.length === 0) return
  const next = withAudioCachedFlags(tracks, "lemon")
  if (next === tracks) return
  tracks = next
  pushQueue()
})

/** Resolve the real stream URL (a short-lived ticket) and load it into the native AVPlayer. */
async function playAt(index: number, position = 0, autoplay = true): Promise<void> {
  if (index < 0 || index >= tracks.length) return
  const track = tracks[index]
  const cfg = config
  const seq = ++playSeq
  // A cached song must not need the network: resolving a ticket first would block (and eventually
  // fail) offline before handleNativeCommand's cachedAudioFileFor() ever gets a chance to run.
  // On a cache hit leave src empty and let the native `load` command use the app-owned file.
  const cachedAudio = await cacheHasAsync("audio_" + track.id)
  const src = cachedAudio
    ? ""
    : cfg != null
      ? await lemonPlayUrl(cfg, track.id, track.filePath)
      : track.streamUrl
  // A newer play request (or a deactivation) superseded this one while the ticket resolved.
  if (seq !== playSeq || config !== cfg) return
  if (!src && !cachedAudio) {
    console.log("Folia lemon queue: no playable URL for " + track.id)
    return
  }
  currentIndex = index
  handleNativeCommand({
    cmd: "load",
    id: track.id,
    src,
    title: track.title,
    artist: track.artist,
    album: track.album,
    artwork: track.artwork,
    // Boot resume passes the saved second and (when the app was paused) autoplay=false so the
    // song is restored visibly but stays silent until the user presses play. Normal skips use
    // the defaults (0 / true) and are unchanged.
    position,
    autoplay,
    duration: track.duration,
  })
  pushQueue()
}

/**
 * fire-and-forget wrapper for every play path. playAt() resolves a short-lived ticket over the
 * network before touching AVPlayer; if that fetch or the load rejects, an unhandled promise
 * rejection is exactly the kind of stray error that tears down the JS runtime mid-command.
 * Contain it here so next/prev, index taps, repeat-one and playById are all safe.
 */
function safePlayAt(index: number, position = 0, autoplay = true): void {
  void playAt(index, position, autoplay).catch((error) => {
    console.log("Folia lemon queue: play failed " + String(error))
  })
}

/**
 * Move through the queue. Same app-owned mode rules as the Navidrome queue: sequential wraps,
 * shuffle picks a different row, and repeat-one replays on `ended` via `replay` instead.
 */
function advance(delta: number): void {
  if (tracks.length === 0) return
  const mode = getPlayMode()
  const next = delta > 0
    ? nextQueueIndex(mode, currentIndex, tracks.length)
    : prevQueueIndex(mode, currentIndex, tracks.length)
  safePlayAt(next)
}

const controller: NativeQueueController = {
  next: () => advance(1),
  prev: () => advance(-1),
  playIndex: (index) => { safePlayAt(index) },
  // 单曲循环: re-resolve a fresh ticket and reload the very same row from zero.
  replay: () => { if (currentIndex >= 0 && currentIndex < tracks.length) safePlayAt(currentIndex) },
  // The page sends a stable trackId, never a queue position: its own list may be a different view
  // whose indices do not line up with ours. Resolve against OUR queue; if it is not there yet,
  // look it up in the index and append before playing.
  playById: (id, options) => {
    // The page may send either a bare trackId or the canonical `navidrome:<id>` song key (the
    // shared Web route uses that prefix for every app-owned queue). Normalise before matching.
    const bare = id.indexOf("navidrome:") === 0 ? id.slice("navidrome:".length) : id
    const position = options?.position ?? 0
    const autoplay = options?.autoplay !== false
    const at = tracks.findIndex((track) => track.id === bare)
    if (at >= 0) {
      safePlayAt(at, position, autoplay)
      return
    }
    const cfg = config
    if (cfg == null || !bare) return
    void (async () => {
      const track = await lemonFetchTrackById(cfg, bare)
      if (config !== cfg || track == null) return
      // Replace the array so the snapshot's reference-based cache invalidates and re-maps the
      // new row; an in-place push would leave the cached list stale and hide this track.
      tracks = [...tracks, track]
      safePlayAt(tracks.length - 1, position, autoplay)
    })().catch((error) => {
      console.log("Folia lemon queue: playById lookup failed " + String(error))
    })
  },
  syncLoaded: (id) => {
    const bare = id.indexOf("navidrome:") === 0 ? id.slice("navidrome:".length) : id
    const at = tracks.findIndex((track) => track.id === bare)
    if (at >= 0 && at !== currentIndex) {
      currentIndex = at
      pushQueue()
    }
  },
}

/**
 * Load the app-owned Lemon library and build the queue. Cache-first: a persisted full scan is
 * applied synchronously so the queue is available offline; an incremental rescan then runs in
 * the background and swaps in any additions/removals while keeping the current song.
 */
export async function loadLemonLibrary(
  settings: Settings,
  onQueueChange: (snapshot: QueueSnapshot) => void,
): Promise<number> {
  const cfg = readLemonConfig(settings)
  config = cfg
  onChange = onQueueChange
  // Invalidate any refresh still in flight from a previous session/config before installing this one.
  refreshSeq += 1
  if (cfg == null) {
    playSeq += 1
    tracks = []
    currentIndex = -1
    serverTotal = null
    clearNativeQueueController()
    return 0
  }

  // CACHE-FIRST, ZERO NETWORK WAIT ON THE READ PATH. A persisted full scan is applied
  // synchronously so the queue is available on the very first frame — even if the Lemon server is
  // slow, offline, or mid-rescan. Login/refresh MUST NOT gate this read: the previous version
  // awaited lemonPing() here and a hung/timeout login stalled a perfectly usable cache.
  // Hydration regenerates stream/cover URLs from whatever token is currently in memory; a fresh
  // token is obtained by the background refresh below, which re-applies the queue when done.
  const cached = loadLemonCached(cfg)
  if (cached != null) {
    tracks = cached.tracks
    currentIndex = -1
    // The persisted cache does not store the server total; the background refresh fills it.
    serverTotal = null
    setNativeQueueController(controller)
    pushQueue()
    console.log("Folia lemon queue: restored " + tracks.length + " songs from cache (synced " + cached.cache.syncedAt + ", revision " + String(cached.cache.revision ?? "-") + ")")
    // One-time migration for pre-upgrade installs (audio blobs exist, flag does not). Off-main so
    // it cannot compete with first paint; the sheet then relies on the persisted flag only.
    void scheduleCacheScan(() => backfillAudioCachedFlags("lemon"))
      .catch((error) => console.log("Folia lemon queue: flag backfill failed " + String(error)))
    // Start the revision check HERE, from loadLemonLibrary's synchronous main-flow context — the
    // exact pattern navidromeQueue uses (and which never throws). The refresh is fire-and-forget:
    // its first fetch runs on the main JS execution queue, then awaits are non-blocking and the
    // CPU work is dispatched off-main. Do NOT defer this to the WebView onFinish callback: that
    // callback's active script is NOT on the main JS execution queue, so Scripting's Timer-backed
    // fetch() throws "Timer requires its active script on the main JS execution queue", hangs
    // ~12-20s, and stalls startup. Deferring was an attempt to protect first paint, but revision
    // unchanged is a single cheap scan-status request — it does not compete with rendering.
    refreshInBackground(cfg)
    return tracks.length
  }

  // No usable cache: a full index scan is unavoidable before the queue has any rows.
  // IMPORTANT: keep the fetch-bearing scan on the MAIN thread. Scripting's fetch() is backed by a
  // Timer that requires the active script on the main JS queue; running fullLemonScan() in
  // Thread.runInBackground throws "Timer requires its active script on the main JS execution
  // queue" on the first request. fetch() is async so awaiting it does not block UI anyway — the
  // expensive CPU work (JSON parse / flag merge / disk write) is what actually needs off-main,
  // and the incremental refresh below moves its flag re-read there. A failed scan is contained
  // here (never surfaced as an unhandled rejection into the settings/boot path).
  let result: Awaited<ReturnType<typeof fullLemonScan>>
  try {
    result = await fullLemonScan(cfg)
  } catch (error) {
    console.log("Folia lemon queue: full scan failed, queue stays empty " + String(error))
    return 0
  }
  if (config !== cfg) return tracks.length
  tracks = result.tracks
  serverTotal = result.serverTotal
  currentIndex = -1
  setNativeQueueController(controller)
  pushQueue()
  console.log("Folia lemon queue: full index scan loaded " + tracks.length + " songs into the native queue")
  void scheduleCacheScan(() => backfillAudioCachedFlags("lemon"))
    .catch((error) => console.log("Folia lemon queue: flag backfill failed " + String(error)))
  return tracks.length
}

/**
 * Rescan the library, then reconcile the queue while preserving the current song by id.
 *
 * THREAD MODEL (important — learned the hard way): refreshLemonLibrary() issues fetch() calls, and
 * Scripting's fetch() is backed by a Timer that requires the active script on the MAIN JS queue.
 * BOTH off-main (Thread.runInBackground) AND WebView event callbacks (onFinish) run with an active
 * script that is NOT on that queue — either one throws "Timer requires its active script on the
 * main JS execution queue" on the first request and hangs ~12-20s. So the chain is kicked off
 * synchronously from loadLemonLibrary's boot main flow (exactly like navidromeQueue, which never
 * has this problem). fetch() awaits are non-blocking; only the CPU-bound flag merge runs off-main,
 * then its result is applied back on the main thread. A generation token drops any result a newer
 * load/deactivate/refresh superseded while the rescan was in flight.
 */
function refreshInBackground(cfg: LemonConfig): void {
  const seq = ++refreshSeq
  // Mirror navidromeQueue.refreshInBackground exactly: start the async chain synchronously from
  // the caller's main-flow context (loadLemonLibrary), so the first fetch is issued while the
  // active script is on the main JS execution queue. Do NOT defer via a WebView callback, a
  // microtask, or runInBackground — Scripting's Timer-backed fetch() throws "Timer requires its
  // active script on the main JS execution queue" off that queue and hangs ~12-20s. The awaits
  // below are non-blocking; only the CPU-bound flag merge runs off-main, then its result is
  // applied on the main thread. A generation token drops results a newer load/deactivate/refresh
  // superseded while the rescan was in flight.
  void (async () => {
    // Fetch + revision check + persisted write on the MAIN thread (fetch needs the Timer's main
    // queue). fetch() awaits are non-blocking, so the page stays responsive throughout.
    const result = await refreshLemonLibrary(cfg)
    // Re-read flags from the freshly written library JSON so a concurrent backfill/download flag
    // is not lost on swap-in. Keep this on the main thread: withAudioCachedFlags reads Storage
    // (Timer-backed), and Thread.runInBackground has no active main-queue script — it throws
    // "Timer requires its active script on the main JS execution queue" and the whole apply
    // step dies, leaving tracks (and their stale, token-empty streamUrl) un-updated.
    const refreshedTracks = withAudioCachedFlags(result.tracks, "lemon")
    // Guard against stale/expired results at apply time, not just at dispatch time.
    if (seq !== refreshSeq || config !== cfg) return
    const currentId = currentIndex >= 0 && currentIndex < tracks.length ? tracks[currentIndex].id : ""
    tracks = refreshedTracks
    serverTotal = result.serverTotal
    currentIndex = currentId ? tracks.findIndex((t) => t.id === currentId) : -1
    pushQueue()
    console.log("Folia lemon queue: applied " + tracks.length + " songs from background rescan")
  })().catch((error) => {
    // Keep the cached queue on any refresh failure (offline / server error).
    console.log("Folia lemon queue: background rescan failed, keeping cache " + String(error))
  })
}

/** Drop the persisted Lemon library so the next launch performs a fresh full scan. */
export function resetLemonLibrary(): void {
  forgetLemonLibrary()
}

/** Give the queue back to the web page when Lemon is switched off. */
export function deactivateLemonQueue(): void {
  playSeq += 1
  refreshSeq += 1
  tracks = []
  currentIndex = -1
  config = null
  serverTotal = null
  onChange = null
  clearNativeQueueController()
}

export function isLemonQueueActive(): boolean {
  return config != null && tracks.length > 0
}

/**
 * The row the native engine is playing right now, or null when nothing is loaded.
 *
 * Read-only: the lyric-match sheet needs the exact track id / title / artist of the playing
 * song so a picked lyric lands on the same `lyric_mirror_<id>` entry the mirror serves.
 */
export function getCurrentLemonTrack(): LemonTrack | null {
  return currentIndex >= 0 && currentIndex < tracks.length ? tracks[currentIndex] : null
}

/**
 * Resolve a fresh stream URL for one Lemon track for the queue's manual download button.
 *
 * QueueTrack.streamUrl came from the cached-library hydration and can carry an EMPTY token
 * (lemonFallbackStreamUrl reads the in-memory auth token, which is null before the first login).
 * The download path therefore cannot use it: ask lemonPlayUrl for a short-lived ticket exactly
 * like playAt() does (it also force-logs-in before its fallback).
 */
export async function resolveLemonTrackStreamUrl(trackId: string): Promise<string> {
  const track = tracks.find((t) => t.id === trackId)
  const cfg = config
  if (track == null || cfg == null) return ""
  try {
    return await lemonPlayUrl(cfg, track.id, track.filePath)
  } catch (error) {
    console.log("Folia lemon queue: download stream url failed " + String(error))
    return track.streamUrl || ""
  }
}
