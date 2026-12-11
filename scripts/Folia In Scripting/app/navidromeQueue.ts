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
import {
  fetchSongList,
  fetchTrackById,
  getStreamUrl,
  readNavidromeConfig,
  type NavidromeConfig,
  type NativeNavidromeTrack,
} from "./navidromeClient"
import {
  clearNativeQueueController,
  handleNativeCommand,
  pushAppQueueState,
  setNativeQueueController,
  type NativeQueueController,
} from "./nativePlayer"

let tracks: NativeNavidromeTrack[] = []
let currentIndex = -1
let config: NavidromeConfig | null = null
let onChange: ((snapshot: QueueSnapshot) => void) | null = null

function snapshot(): QueueSnapshot {
  const list: QueueTrack[] = tracks.map((track) => ({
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
  }))
  const current = currentIndex >= 0 && currentIndex < tracks.length ? tracks[currentIndex] : null
  return { tracks: list, currentId: current ? current.id : "", at: Date.now() }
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

/** Load a resolved track into the native AVPlayer and refresh the highlighted row. */
function playAt(index: number): void {
  if (index < 0 || index >= tracks.length) return
  const track = tracks[index]
  currentIndex = index
  const src = track.streamUrl || (config ? getStreamUrl(config, track.id) : "")
  if (!src) return
  handleNativeCommand({
    cmd: "load",
    id: track.id,
    src,
    title: track.title,
    artist: track.artist,
    album: track.album,
    artwork: track.artwork,
    position: 0,
    duration: track.duration,
  })
  pushQueue()
}

/**
 * Move through the queue. `wrap` is true for forward/auto-advance so the last song returns to
 * the first (the reported bug); backward wraps to the last song for symmetry.
 */
function advance(delta: number, wrap: boolean): void {
  if (tracks.length === 0) return
  let next = currentIndex + delta
  if (next >= tracks.length) next = wrap ? 0 : tracks.length - 1
  if (next < 0) next = tracks.length - 1
  playAt(next)
}

const controller: NativeQueueController = {
  next: () => advance(1, true),
  prev: () => advance(-1, false),
  playIndex: (index) => playAt(index),
  // The page sends only a song's stable id, never a queue position: its own list may be a
  // different Navidrome view (album / playlist / search) whose indices do not line up with ours.
  // Resolve the id against OUR queue and play that exact song. If it is not in the queue yet,
  // fetch it by id here (the page never resolves streams) and append it before playing.
  playById: (id) => {
    const bare = id.indexOf("navidrome:") === 0 ? id.slice("navidrome:".length) : id
    const at = tracks.findIndex(track => track.id === bare)
    if (at >= 0) {
      playAt(at)
      return
    }
    const cfg = config
    if (cfg == null || !bare) return
    void (async () => {
      try {
        const track = await fetchTrackById(cfg, bare)
        if (track == null) {
          console.log("Folia navidrome queue: playById song not found " + bare)
          return
        }
        tracks.push(track)
        playAt(tracks.length - 1)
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
 * Fetch the library from Navidrome, build the queue, and hand control to the native engine.
 * Returns the number of songs loaded (0 when disabled or unreachable).
 */
export async function loadNavidromeLibrary(
  settings: Settings,
  onQueueChange: (snapshot: QueueSnapshot) => void,
): Promise<number> {
  const cfg = readNavidromeConfig(settings)
  config = cfg
  onChange = onQueueChange
  if (cfg == null) {
    tracks = []
    currentIndex = -1
    clearNativeQueueController()
    return 0
  }
  const list = await fetchSongList(cfg)
  tracks = list
  // Build the list only. Do NOT select track 0 at boot: applied on the page, a selected
  // currentIndex sets currentSong -> audioSrc -> native `load` -> auto-play, which made the
  // script start sounding on first launch with no user action. Leave nothing selected until
  // the user taps a row / skip / play; those paths call playAt() and set the index themselves.
  currentIndex = -1
  setNativeQueueController(controller)
  pushQueue()
  console.log("Folia navidrome queue: loaded " + tracks.length + " songs into the native queue")
  return tracks.length
}

/** Give the queue back to the web page when Navidrome is switched off. */
export function deactivateNavidromeQueue(): void {
  tracks = []
  currentIndex = -1
  config = null
  onChange = null
  clearNativeQueueController()
}

export function isNavidromeQueueActive(): boolean {
  return config != null && tracks.length > 0
}
