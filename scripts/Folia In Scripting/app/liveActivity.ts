/**
 * Lifecycle manager for the self-rendered playback Live Activity.
 *
 * The system Now Playing panel is withdrawn when "与其他应用混音" is ON. In that mode this
 * module keeps a Folia Live Activity (Dynamic Island + Lock Screen) in sync with the app-owned
 * playback state. It is driven from the engine's 500 ms state tick, but only pushes an update
 * when a *visible* field changes (or periodically to re-anchor the progress timer) — so the
 * static-snapshot Live Activity stays accurate without flooding ActivityKit.
 */
import { artworkBlurExists, artworkBlurPath, artworkExists, artworkPath, readArtwork } from "../shared/storage"
import type { PlaybackState } from "../shared/types"
import { coverTheme } from "../theme"
import { FoliaPlaybackLiveActivity, type FoliaLiveState } from "../live_activity"

const PERIODIC_REANCHOR_MS = 20000

/** One instance for the whole script process; the factory is cheap but listeners are per-instance. */
const activity = FoliaPlaybackLiveActivity()

let started = false
let lastState: FoliaLiveState | null = null
let lastKey = ""
let lastSyncAt = 0
/** Serialise start/update/end so a tap-driven state tick can never interleave them. */
let chain: Promise<void> = Promise.resolve()

function enqueue(task: () => Promise<void>): void {
  chain = chain
    .then(task)
    .catch((error) => console.log("Folia live activity: task failed " + String(error)))
}

function buildState(s: PlaybackState): FoliaLiveState {
  const info = readArtwork()
  const theme = coverTheme(info?.color)
  return {
    title: s.title || "Folia",
    artist: s.artist || "未播放",
    album: s.album || "",
    playing: s.playing,
    at: s.at > 0 ? s.at : Date.now(),
    position: s.position,
    duration: s.duration,
    // The native engine always enables both, but honour the snapshot when present.
    canPrev: s.canPrev !== false,
    canNext: s.canNext !== false,
    accent: theme.accent,
    background: theme.background,
    surface: theme.surface,
    coverPath: artworkExists() ? artworkPath() : "",
    blurPath: artworkBlurExists() ? artworkBlurPath() : "",
  }
}

/** Visible fields only — position/at drift is handled by the Date-window progress meter. */
function visibleKey(s: FoliaLiveState): string {
  return [
    s.title,
    s.artist,
    s.album,
    s.playing ? 1 : 0,
    Math.round(s.duration),
    s.canPrev ? 1 : 0,
    s.canNext ? 1 : 0,
    s.coverPath,
    s.blurPath,
    s.accent,
  ].join("|")
}

function hasTrack(state: FoliaLiveState): boolean {
  return Boolean(state.title && state.title !== "Folia" && (state.artist !== "未播放" || state.duration > 0))
}

/**
 * Live Activity renders in a separate process and can only read image files that were declared
 * as resources at start/update time. Without this the `Image filePath` slots (cover / backdrop)
 * stay blank even though the files exist in the app group directory. Widgets don't need it, but
 * Live Activities do.
 */
function imageResources(state: FoliaLiveState): string[] {
  const files = [state.coverPath, state.blurPath].filter((p) => Boolean(p))
  return Array.from(new Set(files))
}

/** End the activity immediately (mix disabled, display cleared, or script shutting down). */
export function stopPlaybackLiveActivity(): void {
  if (!started && lastState == null) return
  enqueue(async () => {
    if (!started) return
    const ok = await activity.end(lastState ?? undefined, { dismissTimeInterval: 0 })
    console.log("Folia live activity: ended " + ok)
    started = false
    lastState = null
    lastKey = ""
    lastSyncAt = 0
  })
}

/**
 * Reconcile the Live Activity with the current playback snapshot.
 * `enabled` must be the live value of settings.mixWithOthers.
 */
export function syncPlaybackLiveActivity(playback: PlaybackState | null, enabled: boolean): void {
  if (!enabled || playback == null) {
    stopPlaybackLiveActivity()
    return
  }
  const state = buildState(playback)
  if (!hasTrack(state)) {
    stopPlaybackLiveActivity()
    return
  }
  const key = visibleKey(state)
  const now = Date.now()
  const changed = key !== lastKey
  const dueForReanchor = state.playing && now - lastSyncAt >= PERIODIC_REANCHOR_MS

  if (started && !changed && !dueForReanchor) {
    lastState = state
    return
  }

  lastState = state
  lastSyncAt = now
  if (!started) {
    enqueue(async () => {
      const ok = await activity.start(state, { resources: imageResources(state) })
      console.log("Folia live activity: start " + ok + " title=" + state.title + " cover=" + (state.coverPath || "none"))
      if (ok) {
        started = true
        lastKey = key
      } else {
        // A failed start must be retried on a later tick (e.g. Activities disabled at boot).
        lastKey = ""
      }
    })
    return
  }
  if (changed || dueForReanchor) {
    lastKey = key
    enqueue(async () => {
      // Re-declare resources on every update: a new track swaps in a new cover file that the
      // render process has not seen yet, and must be registered before filePath can resolve.
      await activity.update(state, { resources: imageResources(state) })
    })
  }
}
