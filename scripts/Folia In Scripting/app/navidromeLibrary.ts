/**
 * App-owned full Navidrome library.
 *
 * The app is the single source of truth for the play queue. This module owns the *catalogue*
 * behind that queue: a full scan of Navidrome is persisted through the app's Storage API and
 * reused on every launch (offline, instant). Subsequent launches do an incremental diff —
 * only albums whose song count changed (or that were added/removed) are re-fetched — instead of
 * re-downloading the whole library.
 *
 * Persistence lives in shared/storage.ts (versioned + fingerprinted so a server/account switch
 * invalidates it). Stream/cover URLs are rebuilt from the current config on read, never stored.
 */
import {
  clearNavidromeLibrary,
  NAVIDROME_LIBRARY_VERSION,
  readNavidromeLibrary,
  writeNavidromeLibrary,
  type CachedLibraryTrack,
  type NavidromeLibraryCache,
} from "../shared/storage"
import { mergeAudioCachedFlags } from "./audioCacheFlag"
import {
  fetchAlbumTracks,
  fetchAllAlbumIdsFromArtists,
  fetchAllAlbumRefs,
  fetchAllSongsPaged,
  fetchLibraryCount,
  fetchRandomTracks,
  fetchStarredTracks,
  hydrateCachedTrack,
  type NavidromeAlbumRef,
  type NavidromeConfig,
  type NativeNavidromeTrack,
} from "./navidromeClient"

/**
 * How many `getAlbum` requests to run at once. A local/LAN Navidrome handles 8 concurrent
 * requests easily; this turns a serial N-request album walk into ~N/8 round-trips.
 */
const ALBUM_CONCURRENCY = 8

/**
 * Run `worker` over `items` with bounded concurrency, returning results in INPUT order.
 * Order matters: the merged result becomes the play queue, so a completed-later album must not
 * jump ahead of an earlier one. Progress is reported as each item finishes (completion order).
 */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  onProgress?: (done: number, total: number) => void,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  let done = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++
      if (i >= items.length) return
      try {
        results[i] = await worker(items[i], i)
      } finally {
        done += 1
        onProgress?.(done, items.length)
      }
    }
  })
  await Promise.all(runners)
  return results
}

/** Stable identity of the library: changing server or account must not reuse the old cache. */
export function libraryFingerprint(config: NavidromeConfig): string {
  return config.serverUrl.replace(/\/+$/, "") + "|" + config.username
}

/** Convert a resolved track to its compact, persistable form (no URLs). */
function toCached(track: NativeNavidromeTrack): CachedLibraryTrack {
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
    ...(track.audioCachedAt && track.audioCachedAt > 0 ? { audioCachedAt: track.audioCachedAt } : {}),
  }
}

/** What a library load produced, for logging / UI. */
export type LibraryLoadResult = {
  tracks: NativeNavidromeTrack[]
  /** true when a full scan ran (first boot, invalid cache, or forced). */
  fullScan: boolean
  /** true when a persisted cache was usable at load time. */
  fromCache: boolean
  syncedAt: number
  added: number
  removed: number
  updated: number
  /** Authoritative song count from getScanStatus.count, for completeness verification. */
  serverTotal: number | null
}

/** Read a valid cache for this config and rebuild playable tracks. Null when none/mismatch. */
export function loadCachedTracks(config: NavidromeConfig): { tracks: NativeNavidromeTrack[]; cache: NavidromeLibraryCache } | null {
  const cache = readNavidromeLibrary()
  if (cache == null) return null
  if (cache.fingerprint !== libraryFingerprint(config)) return null
  const tracks = cache.tracks.map((cached) => hydrateCachedTrack(config, cached))
  return { tracks, cache }
}

/**
 * Perform a full library scan: enumerate every album, expand its tracks, persist the snapshot.
 * Used on first boot and when the cache is missing/invalid. `onAlbum` reports progress.
 */
export async function fullScanLibrary(
  config: NavidromeConfig,
  onAlbum?: (done: number, total: number) => void,
): Promise<LibraryLoadResult> {
  const scanStartedAt = Date.now()

  // Authoritative total from the server, fetched in parallel with the scan. It is a single
  // number with no pagination/clamp, so it is the ground truth for "how many songs exist".
  const totalPromise = fetchLibraryCount(config).catch(() => null)
  // The album listings are cheap (a few pages) and give us the per-album songCount baseline the
  // incremental diff needs. Fire them alongside the song paging so nothing waits serially.
  const listPromise = fetchAllAlbumRefs(config).catch(() => [])
  const artistPromise = fetchAllAlbumIdsFromArtists(config).catch(() => [])

  // PRIMARY PATH: walk the whole catalogue with `search3` paging (empty query). A 1300-song
  // library is ~3 requests instead of one `getAlbum` per album. This is the OpenSubsonic-sanctioned
  // offline-sync enumeration and, unlike album listings, is not subject to their caps/filters.
  const paged = await fetchAllSongsPaged(config)
  const tracks: NativeNavidromeTrack[] = []
  const seen = new Set<string>()
  for (const track of paged) {
    if (seen.has(track.id)) continue
    seen.add(track.id)
    tracks.push(track)
  }
  const afterPaged = tracks.length

  const listRefs = await listPromise
  const artistIds = await artistPromise

  // FALLBACK: a server that rejects search3 (returns 0 songs) still gets the album union, expanded
  // with bounded concurrency. Kept for compatibility; never runs on a normal Navidrome install.
  let afterAlbums = 0
  if (tracks.length === 0) {
    const albumIds: string[] = []
    const albumIdSeen = new Set<string>()
    for (const ref of listRefs) {
      if (albumIdSeen.has(ref.id)) continue
      albumIdSeen.add(ref.id)
      albumIds.push(ref.id)
    }
    for (const id of artistIds) {
      if (albumIdSeen.has(id)) continue
      albumIdSeen.add(id)
      albumIds.push(id)
    }
    const albumTracksList = await mapLimit(
      albumIds,
      ALBUM_CONCURRENCY,
      (id) => fetchAlbumTracks(config, id),
      onAlbum,
    )
    for (const albumTracks of albumTracksList) {
      for (const track of albumTracks) {
        if (seen.has(track.id)) continue
        seen.add(track.id)
        tracks.push(track)
      }
    }
    afterAlbums = tracks.length
  }

  // Per-album songCount baseline for the incremental diff. search3 songs carry albumId but no
  // count, so getAlbumList2 still supplies it (artist-only albums start at 0).
  const albums: Record<string, number> = {}
  for (const ref of listRefs) albums[ref.id] = ref.songCount
  for (const id of artistIds) if (!(id in albums)) albums[id] = 0

  // Safety nets: random + starred are flat lists independent of any enumeration. Usually fully
  // absorbed by search3 now; kept as a cheap guarantee for servers that under-report paged songs.
  const [random, starred] = await Promise.all([
    fetchRandomTracks(config, 1000),
    fetchStarredTracks(config),
  ])
  let mergedRandom = 0
  let mergedStarred = 0
  for (const track of random) {
    if (seen.has(track.id)) continue
    seen.add(track.id)
    tracks.push(track)
    mergedRandom += 1
  }
  for (const track of starred) {
    if (seen.has(track.id)) continue
    seen.add(track.id)
    tracks.push(track)
    mergedStarred += 1
  }
  const serverTotal = await totalPromise
  console.log(
    "Folia navidrome library: full scan via=" + (afterPaged > 0 ? "search3" : "album-union")
    + " songs=" + afterPaged
    + " fallbackAlbums=" + afterAlbums
    + " +random=" + mergedRandom
    + " +starred=" + mergedStarred
    + " = " + tracks.length + " songs"
    + " in " + (Date.now() - scanStartedAt) + "ms"
    + (serverTotal != null ? " | SERVER_TOTAL=" + serverTotal + " COVERAGE=" + Math.round(tracks.length / serverTotal * 100) + "%" : ""),
  )
  const cache: NavidromeLibraryCache = {
    version: NAVIDROME_LIBRARY_VERSION,
    fingerprint: libraryFingerprint(config),
    albums,
    tracks: tracks.map(toCached),
    syncedAt: Date.now(),
  }
  // A download may have written a flag since this snapshot was built; merge the latest flags
  // from disk so a refresh never resurrects a stale "not cached" state.
  mergeAudioCachedFlags(cache, "navidrome")
  writeNavidromeLibrary(cache)
  console.log("Folia navidrome library: full scan saved " + tracks.length + " songs")
  return { tracks, fullScan: true, fromCache: false, syncedAt: cache.syncedAt, added: tracks.length, removed: 0, updated: 0, serverTotal }
}

/**
 * Incremental refresh against the persisted snapshot, using `search3` paging as the authoritative
 * view of the current catalogue. Because that view is complete (not a capped album listing), we
 * can safely ADD new songs and REMOVE songs that no longer exist — the add/delete behaviour the
 * app originally wanted. The previous add-only policy existed only because `getAlbumList2` could
 * under-report and deleting from it shrank the queue to 100.
 *
 * Guards: deletions only happen when search3 actually returned songs AND (when a server total is
 * available) the fetched set covers a sane fraction of it. If search3 fails, the cache is kept.
 */
export async function refreshLibrary(config: NavidromeConfig): Promise<LibraryLoadResult> {
  const refreshStartedAt = Date.now()

  const previous = loadCachedTracks(config)
  if (previous == null) return fullScanLibrary(config)

  const totalPromise = fetchLibraryCount(config).catch(() => null)
  const oldCache = previous.cache
  const oldAlbums = oldCache.albums

  // Authoritative current catalogue via paging. Unlike album listings this is complete, so it is
  // safe to reconcile both directions (add + remove) — the original intended behaviour.
  const paged = await fetchAllSongsPaged(config)
  const serverTotal = await totalPromise

  // Guard: if search3 returned nothing (rejected / transient failure), keep the cache untouched.
  // Never wipe a good library on a bad response — that is exactly what shrank it to 100 before.
  if (paged.length === 0) {
    console.log("Folia navidrome library: incremental refresh kept cache (search3 returned 0 songs)")
    return { tracks: previous.tracks, fullScan: false, fromCache: true, syncedAt: oldCache.syncedAt, added: 0, removed: 0, updated: 0, serverTotal }
  }

  // Only trust the fetched set as complete (and thus allow removals) when it covers a sane
  // fraction of the server total. Without a total we trust a non-empty paged result.
  const complete = serverTotal == null || paged.length >= serverTotal * 0.9

  const freshById = new Map<string, NativeNavidromeTrack>()
  for (const track of paged) if (!freshById.has(track.id)) freshById.set(track.id, track)

  // Keep cached order for songs still present (with refreshed metadata), append new songs after.
  const tracks: NativeNavidromeTrack[] = []
  const seen = new Set<string>()
  for (const track of previous.tracks) {
    if (complete && !freshById.has(track.id)) continue // removed on the server
    if (seen.has(track.id)) continue
    seen.add(track.id)
    const fresh = freshById.get(track.id)
    if (fresh == null) {
      tracks.push(track)
    } else if (track.audioCachedAt && track.audioCachedAt > 0) {
      // The freshly fetched server row has no cache flag; carry the persisted one forward so an
      // incremental refresh never silently drops the "本地" badge for an already-cached song.
      tracks.push({ ...fresh, audioCachedAt: track.audioCachedAt })
    } else {
      tracks.push(fresh)
    }
  }
  let added = 0
  for (const track of paged) {
    if (seen.has(track.id)) continue
    seen.add(track.id)
    tracks.push(track)
    added += 1
  }
  const removed = complete ? Math.max(0, previous.tracks.length + added - tracks.length) : 0
  const updated = Math.max(0, tracks.length - added - (previous.tracks.length - removed))

  // Rebuild the per-album count baseline from the current listings.
  const albums: Record<string, number> = { ...oldAlbums }
  const refs: NavidromeAlbumRef[] = await fetchAllAlbumRefs(config).catch(() => [])
  for (const ref of refs) albums[ref.id] = ref.songCount
  const artistIds = await fetchAllAlbumIdsFromArtists(config).catch(() => [])
  for (const id of artistIds) if (!(id in albums)) albums[id] = 0

  const cache: NavidromeLibraryCache = {
    version: NAVIDROME_LIBRARY_VERSION,
    fingerprint: libraryFingerprint(config),
    albums,
    tracks: tracks.map(toCached),
    syncedAt: Date.now(),
  }
  // A download may have written a flag since this snapshot was built; merge the latest flags
  // from disk so a refresh never resurrects a stale "not cached" state.
  mergeAudioCachedFlags(cache, "navidrome")
  writeNavidromeLibrary(cache)
  console.log(
    "Folia navidrome library: incremental refresh saved " + tracks.length + " songs "
    + "(added=" + added + " removed=" + removed + " updated=" + updated + ", complete=" + complete + ")"
    + " in " + (Date.now() - refreshStartedAt) + "ms"
    + (serverTotal != null ? " | SERVER_TOTAL=" + serverTotal + " COVERAGE=" + Math.round(tracks.length / serverTotal * 100) + "%" : ""),
  )
  return { tracks, fullScan: false, fromCache: true, syncedAt: cache.syncedAt, added, removed, updated, serverTotal }
}

/**
 * Persist a track that was played by id but was not in the scanned library (e.g. a song from an
 * album/playlist view the full scan had not cached). Keeps it across restarts; de-duplicated by id.
 */
export function rememberExtraTrack(config: NavidromeConfig, track: NativeNavidromeTrack): void {
  const cache = readNavidromeLibrary()
  if (cache == null || cache.fingerprint !== libraryFingerprint(config)) return
  if (cache.tracks.some((t) => t.id === track.id)) return
  cache.tracks.push(toCached(track))
  // Orphan tracks carry no album row in the incremental index; keep the album counts untouched.
  // A download may have written a flag since this snapshot was built; merge the latest flags
  // from disk so a refresh never resurrects a stale "not cached" state.
  mergeAudioCachedFlags(cache, "navidrome")
  writeNavidromeLibrary(cache)
}

/** Drop the persisted library (settings reset / Navidrome disabled). */
export function forgetLibrary(): void {
  clearNavidromeLibrary()
}
