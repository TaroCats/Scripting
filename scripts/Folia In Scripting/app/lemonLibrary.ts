/**
 * App-owned Lemon library: full scan via Lemon's own v1 library index, persisted through the app
 * Storage API, reused on every launch, then checked for changes with a cheap revision probe.
 *
 * This is the "lemon" backend counterpart of navidromeLibrary. Selecting "lemon" in settings
 * routes here; selecting "navidrome" keeps the untouched Subsonic path. They share the same
 * NativeNavidromeTrack shape and queue infrastructure but never call into each other.
 *
 * The old /api/tag/scan path (re-walking directories, ~90s for 1702 files, filename-only metadata)
 * is deliberately gone: lemonFetchAllTracks() reads Lemon's SQLite tag index instead — ~35 pages
 * of 50 in about a second, with full artist/album/duration/genre/cover.
 */
import {
  LEMON_LIBRARY_VERSION,
  readLemonLibrary,
  writeLemonLibrary,
  clearLemonLibrary,
  type CachedLibraryTrack,
  type NavidromeLibraryCache,
} from "../shared/storage"
import { mergeAudioCachedFlags } from "./audioCacheFlag"
import {
  lemonFetchAllTracks,
  lemonLibraryStatus,
  type LemonConfig,
  type LemonTrack,
} from "./lemonClient"
import type { NativeNavidromeTrack } from "./navidromeClient"

export function lemonFingerprint(config: LemonConfig): string {
  return "lemon|" + config.serverUrl.replace(/\/+$/, "") + "|" + config.username
}

/** Compact, persistable form. `filePath` is kept so stream/cover URLs can be rebuilt with a fresh token. */
function toCached(track: LemonTrack): CachedLibraryTrack {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    artwork: track.artwork,
    duration: track.duration,
    coverArtId: track.coverArtId,
    albumId: track.albumId,
    artistId: track.artistId,
    ...(track.filePath ? { filePath: track.filePath } : {}),
    ...(track.lyric ? { lyric: track.lyric } : {}),
    ...(track.audioCachedAt && track.audioCachedAt > 0 ? { audioCachedAt: track.audioCachedAt } : {}),
  }
}

/** Mirror of LibraryLoadResult so the queue/engine can treat both backends identically. */
export type LemonLoadResult = {
  tracks: LemonTrack[]
  fullScan: boolean
  fromCache: boolean
  syncedAt: number
  added: number
  removed: number
  updated: number
  serverTotal: number | null
}

/**
 * Cached rows never persist a token-bearing URL. The queue module injects a hydrator that
 * rebuilds streamUrl/artwork from the live config + current token (avoids a circular import).
 */
let hydrateImpl: ((t: CachedLibraryTrack) => LemonTrack) | null = null
export function setLemonHydrator(fn: (t: CachedLibraryTrack) => LemonTrack): void {
  hydrateImpl = fn
}
function lemonHydrate(t: CachedLibraryTrack): LemonTrack {
  if (hydrateImpl != null) return hydrateImpl(t)
  return {
    id: t.id, title: t.title, artist: t.artist, album: t.album,
    artwork: t.artwork, duration: t.duration, streamUrl: "",
    coverArtId: t.coverArtId, albumId: t.albumId, artistId: t.artistId,
    filePath: t.filePath ?? "",
    ...(t.lyric ? { lyric: t.lyric } : {}),
    ...(t.audioCachedAt && t.audioCachedAt > 0 ? { audioCachedAt: t.audioCachedAt } : {}),
  }
}

function rebuild(cache: NavidromeLibraryCache): LemonTrack[] {
  return cache.tracks.map(lemonHydrate)
}

/** Read a valid cache for this config, rebuilding playable tracks. Null when none/mismatch. */
export function loadLemonCached(config: LemonConfig): { tracks: LemonTrack[]; cache: NavidromeLibraryCache } | null {
  const cache = readLemonLibrary()
  if (cache == null) return null
  if (cache.fingerprint !== lemonFingerprint(config)) return null
  return { tracks: rebuild(cache), cache }
}

/**
 * Full scan over Lemon's own index and persist the snapshot together with its revision, so a
 * later refresh can tell "nothing changed" from a single cheap scan-status probe.
 */
export async function fullLemonScan(config: LemonConfig): Promise<LemonLoadResult> {
  const started = Date.now()
  const { tracks, status } = await lemonFetchAllTracks(config)
  const cache: NavidromeLibraryCache = {
    version: LEMON_LIBRARY_VERSION,
    fingerprint: lemonFingerprint(config),
    albums: {},
    tracks: tracks.map(toCached),
    syncedAt: Date.now(),
    revision: status.revision,
  }
  // Merge flags written by a download since this snapshot was built; a background refresh must
  // never overwrite a just-recorded "本地" flag with its older view of the catalogue.
  mergeAudioCachedFlags(cache, "lemon")
  writeLemonLibrary(cache)
  console.log(
    "Folia lemon library: full index scan " + tracks.length + " songs in " + (Date.now() - started) + "ms"
    + " (total=" + status.total + ", revision=" + status.revision + ")",
  )
  return {
    tracks, fullScan: true, fromCache: false, syncedAt: cache.syncedAt,
    added: tracks.length, removed: 0, updated: 0,
    serverTotal: status.total > 0 ? status.total : null,
  }
}

/**
 * Incremental refresh. Lemon exposes a single `revision` that changes whenever the indexed
 * library changes. When it matches the cached revision we reuse the snapshot verbatim (no page
 * downloads at all); only a bump triggers a fresh index walk, reconciled add/remove by trackId.
 * A transient failure (empty index response) keeps the previous cache rather than wiping it.
 */
export async function refreshLemonLibrary(config: LemonConfig): Promise<LemonLoadResult> {
  const started = Date.now()
  const previous = loadLemonCached(config)
  const status = await lemonLibraryStatus(config)
  const oldRevision = previous?.cache.revision

  // GUARD: a failed status probe (login/transport error surfaces as revision=0) must never be
  // mistaken for "the library changed". Before this guard, a transient login failure produced
  // revision=0, which failed the equality check below and fell through to a full 35-page index
  // walk (~12-14s stall) even though the cached revision was still perfectly valid. When a usable
  // cache exists, keep it verbatim and let a later refresh retry instead of burning a full scan.
  if (status.revision <= 0 && previous != null) {
    console.log(
      "Folia lemon library: refresh kept cache (status probe unavailable, cached revision "
      + String(oldRevision ?? "-") + ")",
    )
    return {
      tracks: previous.tracks, fullScan: false, fromCache: true,
      syncedAt: previous.cache.syncedAt,
      added: 0, removed: 0, updated: 0,
      serverTotal: status.total > 0 ? status.total : null,
    }
  }

  // Unchanged index: reuse the cache, only refresh the reported server total for the UI.
  if (
    previous != null
    && oldRevision != null
    && status.revision > 0
    && status.revision === oldRevision
  ) {
    console.log("Folia lemon library: refresh skipped, revision unchanged (" + status.revision + ")")
    return {
      tracks: previous.tracks, fullScan: false, fromCache: true,
      syncedAt: previous.cache.syncedAt,
      added: 0, removed: 0, updated: 0,
      serverTotal: status.total > 0 ? status.total : null,
    }
  }

  const freshResult = await lemonFetchAllTracks(config)
  const fresh = freshResult.tracks
  if (fresh.length === 0) {
    console.log("Folia lemon library: refresh kept cache (index returned 0 songs)")
    return {
      tracks: previous?.tracks ?? [], fullScan: false, fromCache: true,
      syncedAt: previous?.cache.syncedAt ?? started,
      added: 0, removed: 0, updated: 0,
      serverTotal: freshResult.status.total > 0 ? freshResult.status.total : (status.total > 0 ? status.total : null),
    }
  }

  const freshById = new Map<string, LemonTrack>()
  for (const track of fresh) freshById.set(track.id, track)

  // Keep cached order for songs still present (with refreshed metadata), append new songs after.
  const merged: LemonTrack[] = []
  const seen = new Set<string>()
  for (const track of previous?.tracks ?? []) {
    if (!freshById.has(track.id) || seen.has(track.id)) continue
    seen.add(track.id)
    const fresh = freshById.get(track.id)
    if (fresh == null) {
      merged.push(track)
    } else if (track.audioCachedAt && track.audioCachedAt > 0) {
      // Carry the persisted cache flag onto the freshly indexed row so a background refresh
      // never drops the "本地" badge for a song that is still cached on disk.
      merged.push({ ...fresh, audioCachedAt: track.audioCachedAt })
    } else {
      merged.push(fresh)
    }
  }
  let added = 0
  for (const track of fresh) {
    if (seen.has(track.id)) continue
    seen.add(track.id)
    merged.push(track)
    added += 1
  }
  const removed = Math.max(0, (previous?.tracks.length ?? 0) + added - merged.length)

  const cache: NavidromeLibraryCache = {
    version: LEMON_LIBRARY_VERSION,
    fingerprint: lemonFingerprint(config),
    albums: {},
    tracks: merged.map(toCached),
    syncedAt: Date.now(),
    revision: freshResult.status.revision,
  }
  // Merge flags written by a download since this snapshot was built; a background refresh must
  // never overwrite a just-recorded "本地" flag with its older view of the catalogue.
  mergeAudioCachedFlags(cache, "lemon")
  writeLemonLibrary(cache)
  console.log(
    "Folia lemon library: refresh " + merged.length + " songs (added=" + added + " removed=" + removed
    + ", revision " + String(oldRevision ?? "-") + " -> " + freshResult.status.revision + ") in "
    + (Date.now() - started) + "ms",
  )
  return {
    tracks: merged, fullScan: false, fromCache: true, syncedAt: cache.syncedAt,
    added, removed, updated: 0,
    serverTotal: freshResult.status.total > 0 ? freshResult.status.total : null,
  }
}

export function forgetLemonLibrary(): void {
  clearLemonLibrary()
}
