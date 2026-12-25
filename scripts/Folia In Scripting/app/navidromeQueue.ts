/**
 * App-side Navidrome play queue.
 *
 * The app owns this queue (built from navidromeClient), so it is the authority for track
 * order, current index and end-of-list wrap-around. It registers itself as the native
 * player's queue controller: lock-screen skip, the queue sheet and end-of-song advance all
 * route here instead of into the web page. This is also where "last song wraps to the first"
 * is enforced (the old web queue only wrapped when loop mode was 'all').
 */
import type { QueueSnapshot, QueueTrack, Settings } from "../shared/types"
import { addAudioCacheFlagListener, backfillAudioCachedFlags, withAudioCachedFlags } from "./audioCacheFlag"
import { scheduleCacheScan } from "./cacheStore"
import {
  fetchTrackById,
  getStreamUrl,
  readNavidromeConfig,
  type NavidromeConfig,
  type NativeNavidromeTrack,
} from "./navidromeClient"
import {
  forgetLibrary,
  fullScanLibrary,
  loadCachedTracks,
  refreshLibrary,
  rememberExtraTrack,
} from "./navidromeLibrary"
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

let tracks: NativeNavidromeTrack[] = []
// The mapped QueueTrack list is rebuilt ONLY when the source array reference changes (cache
// restore, full scan, incremental refresh, or an appended playById track). All updates replace
// `tracks` with a new array rather than mutating it in place, so a reference check is a reliable
// invalidation signal. Skips/replay/state-sync change just currentIndex and previously re-mapped
// all ~2000 rows on every pushQueue(), which stuttered the queue sheet.
let mappedTracks: QueueTrack[] = []
let mappedTracksSource: NativeNavidromeTrack[] | null = null
let currentIndex = -1
let config: NavidromeConfig | null = null
let onChange: ((snapshot: QueueSnapshot) => void) | null = null
/** Authoritative Navidrome song count from getScanStatus.count, surfaced to the settings UI. */
let serverTotal: number | null = null
/** Monotonic token: a slow playById lookup for an older song must not overwrite a newer load. */
let playSeq = 0
/**
 * Generation token for incremental refreshes. Bumped on every load/deactivate and on every new
 * refresh so a background refresh that finishes late (after a settings reload or a backend switch)
 * cannot overwrite the queue with a stale snapshot.
 */
let refreshSeq = 0

function snapshot(): QueueSnapshot {
  // Reuse the mapped array whenever the source is unchanged, so a current-index-only change
  // does not allocate 2000 new QueueTrack objects (and lets QueueView's memo hold).
  if (mappedTracksSource !== tracks) {
    mappedTracks = tracks.map((track) => ({
      id: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork: track.artwork,
      duration: track.duration,
      // Native-only fields: let the queue row (and any future UI) reach the resolved URLs.
      streamUrl: track.streamUrl,
      coverArtUrl: track.artwork,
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
    ...(serverTotal != null ? { navidromeTotal: serverTotal } : {}),
  }
}

function pushQueue(): void {
  const next = snapshot()
  try {
    onChange?.(next)
  } catch (error) {
    console.log("Folia navidrome queue: sink failed " + String(error))
  }
  // The page has no independent queue any more: mirror the app-owned queue + current index so
  // its controller and lyrics render from the very track the native engine is playing.
  try {
    pushAppQueueState(next, currentIndex)
  } catch (error) {
    console.log("Folia navidrome queue: page sync failed " + String(error))
  }
}

/**
 * The persisted "本地" flag can change outside the queue (a cache clear / prune from settings, or
 * a stale entry being evicted). Refresh the in-memory rows from the library JSON so the snapshot
 * the sheet renders never disagrees with what is on disk. The array is replaced by reference so
 * snapshot()'s mapped-QueueTrack cache invalidates and reattaches the new flags.
 */
addAudioCacheFlagListener(() => {
  if (config == null || tracks.length === 0) return
  const next = withAudioCachedFlags(tracks, "navidrome")
  if (next === tracks) return
  tracks = next
  pushQueue()
})

/** Load a resolved track into the native AVPlayer and refresh the highlighted row. */
function playAt(index: number, position = 0, autoplay = true): void {
  if (index < 0 || index >= tracks.length) return
  const track = tracks[index]
  const src = track.streamUrl || (config ? getStreamUrl(config, track.id) : "")
  // Validate the source BEFORE moving currentIndex: on a failed resolve the highlight must stay
  // on the song that is actually sounding, otherwise skip/advance next start from the wrong row.
  if (!src) {
    console.log("Folia navidrome queue: no playable URL for " + track.id)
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
    // Boot resume passes the saved second and autoplay=false when the app was paused; ordinary
    // taps/skips keep the defaults (0 / true).
    position,
    autoplay,
    duration: track.duration,
  })
  pushQueue()
}

/**
 * Move through the queue. The app owns the play mode: sequential wraps forward to the first
 * and backward to the last; shuffle jumps to any different row. Repeat-one never calls advance
 * on auto-advance (nativePlayer replays instead), so a manual skip still moves on here.
 */
function advance(delta: number): void {
  if (tracks.length === 0) return
  const mode = getPlayMode()
  const next = delta > 0
    ? nextQueueIndex(mode, currentIndex, tracks.length)
    : prevQueueIndex(mode, currentIndex, tracks.length)
  playAt(next)
}

const controller: NativeQueueController = {
  next: () => advance(1),
  prev: () => advance(-1),
  playIndex: (index) => playAt(index),
  // 单曲循环: reload the very same row so AVPlayer starts it again from zero.
  replay: () => { if (currentIndex >= 0 && currentIndex < tracks.length) playAt(currentIndex) },
  // The page sends only a song's stable id, never a queue position: its own list may be a
  // different Navidrome view (album / playlist / search) whose indices do not line up with ours.
  // Resolve the id against OUR queue and play that exact song. If it is not in the queue yet,
  // fetch it by id here (the page never resolves streams) and append it before playing.
  playById: (id, options) => {
    const bare = id.indexOf("navidrome:") === 0 ? id.slice("navidrome:".length) : id
    const position = options?.position ?? 0
    const autoplay = options?.autoplay !== false
    const at = tracks.findIndex(track => track.id === bare)
    if (at >= 0) {
      playAt(at, position, autoplay)
      return
    }
    const cfg = config
    if (cfg == null || !bare) return
    const seq = ++playSeq
    void (async () => {
      try {
        const track = await fetchTrackById(cfg, bare)
        // A newer play / deactivation superseded this lookup while it was in flight. Never append
        // a stale song to a queue that has since been swapped or cleared (data-consistency guard,
        // mirroring lemonQueue.playSeq).
        if (seq !== playSeq || config !== cfg) return
        if (track == null) {
          console.log("Folia navidrome queue: playById song not found " + bare)
          return
        }
        // Replace the array so the snapshot's reference-based cache invalidates and re-maps the
        // new row; an in-place push would leave the cached list stale and hide this track.
        tracks = [...tracks, track]
        rememberExtraTrack(cfg, track)
        playAt(tracks.length - 1, position, autoplay)
      } catch (error) {
        console.log("Folia navidrome queue: playById failed " + String(error))
      }
    })()
  },
  // A load can also arrive from the page or the lock screen. Follow it with the highlighted row
  // so the queue, the page and the now-playing log all describe the very same song.
  syncLoaded: (id) => {
    // A page-originated load carries a namespaced playback key; the queue stores bare ids.
    const bare = id.indexOf("navidrome:") === 0 ? id.slice("navidrome:".length) : id
    const at = tracks.findIndex(track => track.id === bare)
    if (at >= 0 && at !== currentIndex) {
      currentIndex = at
      pushQueue()
    }
  },
}

/**
 * Load the app-owned library and build the queue. Cache-first: a persisted full scan is applied
 * synchronously so the queue is available offline and on the very first frame; an incremental
 * refresh then runs in the background and swaps in any additions/removals while keeping the song
 * the user is currently on. Returns the number of songs available immediately.
 */
export async function loadNavidromeLibrary(
  settings: Settings,
  onQueueChange: (snapshot: QueueSnapshot) => void,
): Promise<number> {
  const cfg = readNavidromeConfig(settings)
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

  // Build the list only. Do NOT select track 0 at boot: a selected currentIndex makes the page
  // load+auto-play on first launch. Leave nothing selected until the user taps a row / skip / play.
  const cached = loadCachedTracks(cfg)
  if (cached != null) {
    tracks = cached.tracks
    currentIndex = -1
    // The persisted cache does not store the server total; the background refresh below fills it.
    serverTotal = null
    setNativeQueueController(controller)
    pushQueue()
    console.log("Folia navidrome queue: restored " + tracks.length + " songs from cache (synced " + cached.cache.syncedAt + ")")
    // One-time migration: pre-upgrade installs have audio blobs in media_cache but no
    // audioCachedAt flag on the library rows. Backfill it off-main so their "本地" badge returns;
    // after this the sheet relies on the persisted flag only and never scans the directory.
    void scheduleCacheScan(() => backfillAudioCachedFlags("navidrome"))
      .catch((error) => console.log("Folia navidrome queue: flag backfill failed " + String(error)))
    void refreshInBackground(cfg)
    return tracks.length
  }

  // No usable cache: run a full scan before handing control to the engine. Keep the fetch-bearing
  // scan on the MAIN thread — Scripting's fetch() is Timer-backed and throws "Timer requires its
  // active script on the main JS execution queue" off-main. fetch() awaits are non-blocking, so
  // the UI stays responsive. A failure is contained here instead of escaping as an unhandled
  // rejection into the settings/boot caller.
  let result: Awaited<ReturnType<typeof fullScanLibrary>>
  try {
    result = await fullScanLibrary(cfg)
  } catch (error) {
    console.log("Folia navidrome queue: full scan failed, queue stays empty " + String(error))
    return 0
  }
  // The config may have changed while the scan was in flight; never install a stale library.
  if (config !== cfg) return tracks.length
  tracks = result.tracks
  serverTotal = result.serverTotal
  currentIndex = -1
  setNativeQueueController(controller)
  pushQueue()
  console.log("Folia navidrome queue: full scan loaded " + tracks.length + " songs into the native queue")
  // Even on a fresh full scan, pre-upgrade audio blobs may still be on disk; backfill their flags.
  void scheduleCacheScan(() => backfillAudioCachedFlags("navidrome"))
    .catch((error) => console.log("Folia navidrome queue: flag backfill failed " + String(error)))
  return tracks.length
}

/**
 * Incrementally refresh the persisted library, then reconcile the in-memory queue with it.
 * The current song is preserved by id (its position may shift as other albums change), so a
 * background refresh never interrupts what AVPlayer is sounding.
 *
 * THREAD MODEL (important — learned the hard way): refreshLibrary() issues fetch() calls, and
 * Scripting's fetch() is backed by a Timer that requires the active script on the MAIN JS queue.
 * Running it in Thread.runInBackground throws "Timer requires its active script on the main JS
 * execution queue" on the first request. So the network part stays on the main thread — fetch()
 * awaits are non-blocking and keep the page responsive. Only the CPU-bound flag merge is sent
 * off-main, then applied back on the main thread (React state + WebView bridge). A generation token
 * drops the result if a newer load/deactivate/refresh superseded this one.
 */
function refreshInBackground(cfg: NavidromeConfig): void {
  const seq = ++refreshSeq
  void (async () => {
    // Fetch + persisted write on the MAIN thread (fetch needs the Timer's main queue).
    const result = await refreshLibrary(cfg)
    // Re-read flags from the freshly-written library JSON so a concurrent backfill/download flag
    // is not lost on swap-in. Keep this on the main thread: withAudioCachedFlags reads Storage
    // (Timer-backed), and Thread.runInBackground has no active main-queue script — it throws
    // "Timer requires its active script on the main JS execution queue" and the apply step dies.
    const refreshedTracks = withAudioCachedFlags(result.tracks, "navidrome")
    // State swap + pushQueue touch React state and the WebView bridge: stay on the main thread.
    if (seq !== refreshSeq || config !== cfg) return
    const currentId = currentIndex >= 0 && currentIndex < tracks.length ? tracks[currentIndex].id : ""
    tracks = refreshedTracks
    serverTotal = result.serverTotal
    currentIndex = currentId ? tracks.findIndex((t) => t.id === currentId) : -1
    pushQueue()
    console.log("Folia navidrome queue: applied " + tracks.length + " songs from incremental refresh")
  })().catch((error) => {
    // Keep the cached queue on any refresh failure (offline / server error).
    console.log("Folia navidrome queue: incremental refresh failed, keeping cache " + String(error))
  })
}

/** Drop the persisted library so the next launch performs a fresh full scan. */
export function resetNavidromeLibrary(): void {
  forgetLibrary()
}

/** Give the queue back to the web page when Navidrome is switched off. */
export function deactivateNavidromeQueue(): void {
  playSeq += 1
  refreshSeq += 1
  tracks = []
  currentIndex = -1
  config = null
  serverTotal = null
  onChange = null
  clearNativeQueueController()
}

export function isNavidromeQueueActive(): boolean {
  return config != null && tracks.length > 0
}
