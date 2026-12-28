/**
 * Persisted audio-cache flags for the app-owned library JSON.
 *
 * The queue is built straight from the source library cache (navidromeLibrary / lemonLibrary),
 * so the "本地" badge is derived from a flag stored on each library row
 * (`CachedLibraryTrack.audioCachedAt`) rather than from a per-open scan of the media_cache
 * directory. This module is the single writer of that flag:
 *
 *   - markAudioCached()   — called by nativePlayer after an audio blob is persisted.
 *   - clearAudioCached()  / clearAllAudioCached() — clear flags when the underlying bytes are
 *                          deleted / cleared / pruned (driven by cacheStore mutations).
 *   - audioCachedAtMap()  — read all flags back from the current source's library JSON.
 *
 * Every flag change notifies subscribed queue modules so their in-memory snapshot (and thus the
 * rendered sheet) stays accurate even when the underlying library rows are not re-hydrated.
 *
 * All Storage I/O here is synchronous and bounded: it runs off-main (inside nativePlayer's
 * background encode transaction) on the write path, and only on the low-frequency clear path
 * otherwise. A failed read/write is logged and swallowed — a stale badge is far better than a
 * crash in playback or settings.
 */
import {
  loadSettings,
  readLemonLibrary,
  writeLemonLibrary,
  readNavidromeLibrary,
  writeNavidromeLibrary,
  type NavidromeLibraryCache,
} from "../shared/storage"
import { addCacheMutationListener, listAudioCacheStampsAsync, type CacheMutationEvent } from "./cacheStore"

export type LibrarySource = "navidrome" | "lemon"

/** "navidrome:<id>" -> "<id>"; library rows and cache keys use the bare id. */
function bareId(id: string): string {
  const raw = typeof id === "string" ? id : ""
  return raw.indexOf("navidrome:") === 0 || raw.indexOf("lemon:") === 0
    ? raw.slice(raw.indexOf(":") + 1)
    : raw
}

/** Accept either a raw id or an "audio_<id>" cache key. */
function idFromCacheKey(key: string): string {
  const raw = typeof key === "string" ? key : ""
  return raw.indexOf("audio_") === 0 ? bareId(raw.slice("audio_".length)) : bareId(raw)
}

function currentSource(): LibrarySource {
  try {
    return loadSettings().musicLibraryType === "lemon" ? "lemon" : "navidrome"
  } catch (error) {
    console.log("Folia audio flag: settings read failed " + String(error))
    return "navidrome"
  }
}

function readLibrary(source: LibrarySource): NavidromeLibraryCache | null {
  try {
    return source === "lemon" ? readLemonLibrary() : readNavidromeLibrary()
  } catch (error) {
    console.log("Folia audio flag: library read failed " + String(error))
    return null
  }
}

function writeLibrary(source: LibrarySource, cache: NavidromeLibraryCache): void {
  try {
    if (source === "lemon") writeLemonLibrary(cache)
    else writeNavidromeLibrary(cache)
  } catch (error) {
    console.log("Folia audio flag: library write failed " + String(error))
  }
}

/**
 * Run `fn` on the main thread, or inline when already there. Any work that touches React state,
 * the WebView bridge or other UI-bound APIs must go through this when it can originate off-main.
 */
export function runOnMain(fn: () => void): void {
  const guarded = (): void => {
    try {
      fn()
    } catch (error) {
      // A runInMain callback does not propagate its throw back to the caller's promise chain, so
      // contain it here or it becomes an uncaught exception on the main thread.
      console.log("Folia: main-thread update failed " + String(error))
    }
  }
  const thread = typeof Thread !== "undefined" ? (Thread as any) : null
  if (thread != null && thread.isMainThread === false && typeof thread.runInMain === "function") {
    thread.runInMain(guarded)
  } else {
    guarded()
  }
}

const flagListeners = new Set<() => void>()

/** Queue modules subscribe here to refresh their snapshot after a flag change. */
export function addAudioCacheFlagListener(listener: () => void): () => void {
  flagListeners.add(listener)
  return () => {
    flagListeners.delete(listener)
  }
}

function notifyFlagListeners(): void {
  // A cache prune can clear flags from inside cachePut's background transaction. Queue listeners
  // push a React state update, so always deliver them on the main thread regardless of caller.
  runOnMain(() => {
    for (const listener of flagListeners) {
      try {
        listener()
      } catch (error) {
        console.log("Folia audio flag: listener failed " + String(error))
      }
    }
  })
}

/**
 * Merge flags persisted since `cache` was built back into it, right before a library refresh
 * writes it to disk. Without this, a background refresh that started before a download finished
 * would overwrite the freshly written flag with its older snapshot. Skipped when the fingerprint
 * differs — switching servers/accounts must never carry flags over to a different catalogue.
 */
export function mergeAudioCachedFlags(cache: NavidromeLibraryCache, source: LibrarySource): void {
  const disk = readLibrary(source)
  if (disk == null || disk.fingerprint !== cache.fingerprint) return
  const flags = new Map<string, number>()
  for (const track of disk.tracks) {
    if (typeof track.audioCachedAt === "number" && track.audioCachedAt > 0) {
      flags.set(track.id, track.audioCachedAt)
    }
  }
  if (flags.size === 0) return
  for (const track of cache.tracks) {
    const at = flags.get(track.id)
    if (at != null) track.audioCachedAt = at
  }
}

const BACKFILL_PREFIX = "folia.audioFlagBackfilled."

/**
 * One-time migration for installs upgraded from the directory-scan badge logic: their audio
 * blobs are already in media_cache but the library rows carry no `audioCachedAt`. Fill the flag
 * from those entries so historical cached songs keep showing "本地". Marked per source (switching
 * backends must migrate that backend too); after this runs, normal operation never scans again.
 * Best-effort: any failure is logged and simply retried on the next launch.
 */
export async function backfillAudioCachedFlags(source: LibrarySource): Promise<void> {
  const markKey = BACKFILL_PREFIX + source
  try {
    if (Storage.get<boolean>(markKey) === true) return
  } catch {
    // A failed marker read must not skip migration; fall through and scan.
  }
  let stamps: Awaited<ReturnType<typeof listAudioCacheStampsAsync>>
  try {
    stamps = await listAudioCacheStampsAsync()
  } catch (error) {
    console.log("Folia audio flag: backfill scan failed " + String(error))
    return
  }
  const byId = new Map<string, number>()
  for (const stamp of stamps) {
    const prev = byId.get(stamp.id)
    if (prev == null || stamp.timestamp > prev) byId.set(stamp.id, stamp.timestamp)
  }
  const cache = readLibrary(source)
  if (cache == null) return
  let changed = false
  for (const track of cache.tracks) {
    if (typeof track.audioCachedAt === "number" && track.audioCachedAt > 0) continue
    const at = byId.get(track.id)
    if (at != null && at > 0) {
      track.audioCachedAt = at
      changed = true
    }
  }
  if (changed) writeLibrary(source, cache)
  try {
    Storage.set(markKey, true)
  } catch (error) {
    console.log("Folia audio flag: backfill marker failed " + String(error))
  }
  if (changed) notifyFlagListeners()
}

/** All cached track ids -> timestamp, read straight from the persisted library JSON. */
export function audioCachedAtMap(source: LibrarySource = currentSource()): Map<string, number> {
  const map = new Map<string, number>()
  const cache = readLibrary(source)
  if (cache == null) return map
  for (const track of cache.tracks) {
    if (typeof track.audioCachedAt === "number" && track.audioCachedAt > 0) {
      map.set(track.id, track.audioCachedAt)
    }
  }
  return map
}

/**
 * Return a tracks array whose `audioCachedAt` matches the latest persisted flags. Reuses the
 * original array/rows when nothing changed, so the queue's reference-cached snapshot stays valid.
 */
export function withAudioCachedFlags<T extends { id: string; audioCachedAt?: number }>(
  tracks: T[],
  source: LibrarySource,
): T[] {
  const flags = audioCachedAtMap(source)
  let changed = false
  const next = tracks.map((track) => {
    const at = flags.get(track.id) ?? 0
    if ((track.audioCachedAt ?? 0) === at) return track
    changed = true
    if (at > 0) return { ...track, audioCachedAt: at }
    const copy = { ...track }
    delete copy.audioCachedAt
    return copy
  })
  return changed ? next : tracks
}

/** Record (or refresh) the cache flag for a track after its audio bytes were written. */
export function markAudioCached(id: string): void {
  const bare = bareId(id)
  if (!bare) return
  const source = currentSource()
  const cache = readLibrary(source)
  if (cache == null) return
  const now = Date.now()
  let changed = false
  for (const track of cache.tracks) {
    if (track.id === bare) {
      track.audioCachedAt = now
      changed = true
      break
    }
  }
  if (!changed) return
  writeLibrary(source, cache)
  notifyFlagListeners()
}

/** Clear flags for the given audio cache keys / raw ids. */
export function clearAudioCached(keys: string[]): void {
  if (!Array.isArray(keys) || keys.length === 0) return
  const ids = new Set<string>()
  for (const key of keys) {
    const bare = idFromCacheKey(key)
    if (bare) ids.add(bare)
  }
  if (ids.size === 0) return
  const source = currentSource()
  const cache = readLibrary(source)
  if (cache == null) return
  let changed = false
  for (const track of cache.tracks) {
    if (ids.has(track.id) && track.audioCachedAt) {
      delete track.audioCachedAt
      changed = true
    }
  }
  if (!changed) return
  writeLibrary(source, cache)
  notifyFlagListeners()
}

/** Clear every cache flag in the current source's library JSON. */
export function clearAllAudioCached(): void {
  const source = currentSource()
  const cache = readLibrary(source)
  if (cache == null) return
  let changed = false
  for (const track of cache.tracks) {
    if (track.audioCachedAt) {
      delete track.audioCachedAt
      changed = true
    }
  }
  if (!changed) return
  writeLibrary(source, cache)
  notifyFlagListeners()
}

/**
 * Keep the persisted flags honest when the underlying audio bytes go away.
 * "put" is deliberately ignored: nativePlayer calls markAudioCached() explicitly after the write
 * succeeds, so reacting to puts here would race with that call and rewrite the flag twice.
 */
addCacheMutationListener((event: CacheMutationEvent) => {
  if (event.kind === "delete") {
    clearAudioCached(event.keys)
  } else if (event.kind === "clearAll") {
    clearAllAudioCached()
  } else if (event.kind === "clearCategory" && event.category === "media") {
    clearAllAudioCached()
  }
})
