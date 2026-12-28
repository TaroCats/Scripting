/**
 * Native Navidrome / Subsonic client.
 *
 * The app is the source of truth for Navidrome playback: it reads the connection from its
 * own Settings, signs Subsonic requests, fetches the library and builds the play queue.
 * The web page is no longer consulted for protocol parsing or list generation — it only
 * renders lyrics / visuals from the state the native engine pushes back over the bridge.
 *
 * Scripting runtime notes:
 * - `fetch()` is the WHATWG fetch (see dts/web-fetch.d.ts). `allowInsecureRequest` is required
 *   because most Navidrome installs run plain HTTP on the LAN while the WKWebView is HTTPS.
 * - `Data` / `Crypto` are globals (never import them from "scripting").
 * - `token = md5(password + salt)`; the "passwordHash" stored in Settings is the plain password
 *   (Subsonic token auth needs it, same convention as the web navidromeService).
 */
import { withScheme } from "../shared/storage"
import type { Settings } from "../shared/types"

export type NavidromeConfig = {
  serverUrl: string
  username: string
  password: string
  /**
   * Subsonic auth form. Normal Navidrome uses the salted md5 `t`+`s` token. Lemon Music
   * accepts `u`+`p` password auth (its login password works directly; `t`+`s` requires a
   * separately configured Subsonic connection password), so the Lemon client opts into `p`.
   */
  authMode?: "token" | "password"
}

/** A playable row fully resolved by the app (stream + cover URLs are ready for AVPlayer). */
export type NativeNavidromeTrack = {
  /** Subsonic media id. Stable across reloads, used as the queue key. */
  id: string
  title: string
  artist: string
  album: string
  /** Cover-art URL, forwarded to the native engine so the lock-screen panel can cache it. */
  artwork: string
  /** Seconds. */
  duration: number
  /** Signed stream URL AVPlayer opens directly. */
  streamUrl: string
  coverArtId: string
  albumId: string
  artistId: string
  /** Set when the audio was cached (from the persisted library JSON); drives the "本地" badge. */
  audioCachedAt?: number
}

type SubsonicSong = {
  id?: string
  title?: string
  name?: string
  artist?: string
  album?: string
  albumId?: string
  artistId?: string
  coverArt?: string
  duration?: number
}

/** Build the connection from the app's own settings. Returns null when Navidrome is off. */
export function readNavidromeConfig(settings: Settings): NavidromeConfig | null {
  if (!settings.navidromeEnabled) return null
  const serverUrl = withScheme(settings.navidromeUrl, settings.navidromeTls).replace(/\/+$/, "")
  const username = (settings.navidromeUsername || "").trim()
  const password = settings.navidromePassword || ""
  if (!serverUrl || !username || !password) return null
  return { serverUrl, username, password }
}

/** Subsonic requires a fresh random salt per signed request. 16 hex chars is plenty. */
function makeSalt(): string {
  let salt = ""
  for (let i = 0; i < 4; i++) {
    salt += Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0")
  }
  return salt
}

export function subsonicToken(password: string, salt: string): string {
  const data = Data.fromRawString(password + salt)
  return data != null ? Crypto.md5(data).toHexString() : ""
}

function authParams(config: NavidromeConfig, salt: string): Record<string, string> {
  if (config.authMode === "password") {
    return {
      u: config.username,
      p: config.password,
      v: "1.16.1",
      c: "FoliaScripting",
      f: "json",
    }
  }
  return {
    u: config.username,
    t: subsonicToken(config.password, salt),
    s: salt,
    v: "1.16.1",
    c: "FoliaScripting",
    f: "json",
  }
}

function buildUrl(
  config: NavidromeConfig,
  endpoint: string,
  extra: Record<string, string | number | undefined>,
): string {
  const all: Record<string, string | number | undefined> = {
    ...authParams(config, makeSalt()),
    ...extra,
  }
  const query = Object.keys(all)
    // Keep empty strings: search3 needs `query=""` to enumerate the whole library. Only
    // undefined/null are truly "not supplied"; "" is a meaningful value for that endpoint.
    .filter((key) => all[key] !== undefined && all[key] !== null)
    .map((key) => encodeURIComponent(key) + "=" + encodeURIComponent(String(all[key])))
    .join("&")
  return config.serverUrl + "/rest/" + endpoint + "?" + query
}

/**
 * Fetch a Subsonic endpoint and return its `subsonic-response` envelope, or null on failure.
 *
 * NOTE: no `timeout` is passed to `fetch()`. Scripting implements that option with a Timer, which
 * requires the script's active JS execution on the main queue. The incremental library refresh
 * now runs on a background thread and resumes off the main queue after its awaits, so a `timeout`
 * here throws "Timer requires its active script on the main JS execution queue" and aborts the
 * whole rescan. Transport-level timeouts still bound a hung request, so dropping it is safe.
 */
async function fetchJson(
  config: NavidromeConfig,
  endpoint: string,
  extra: Record<string, string | number | undefined> = {},
): Promise<any | null> {
  const url = buildUrl(config, endpoint, extra)
  try {
    const response = await fetch(url, { allowInsecureRequest: true })
    if (!response.ok) {
      console.log("Folia navidrome: " + endpoint + " HTTP " + response.status)
      return null
    }
    const body: any = await response.json()
    const root = body?.["subsonic-response"]
    if (!root || root.status !== "ok") {
      console.log("Folia navidrome: " + endpoint + " status=" + (root?.status ?? "none"))
      return null
    }
    return root
  } catch (error) {
    console.log("Folia navidrome: " + endpoint + " failed " + String(error))
    return null
  }
}

/** Connection test. */
export async function ping(config: NavidromeConfig): Promise<boolean> {
  return (await fetchJson(config, "ping")) != null
}

/**
 * Authoritative catalogue size reported by Navidrome: Subsonic `getScanStatus.count`.
 * Unlike the album / random / starred listings this is a single number with no pagination or
 * server-side size clamp, so it answers "how many songs does the server actually have".
 * It cannot build the queue by itself (no ids or stream URLs), but it is the ground truth to
 * verify a scan against — no more guessing from partial sources.
 *
 * NOTE: this is the server-wide scanned media count, not filtered per user, so a restricted
 * account may legitimately see fewer. Treat it as the upper bound / verification target.
 */
export async function fetchLibraryCount(config: NavidromeConfig): Promise<number | null> {
  const status = await fetchJson(config, "getScanStatus")
  const count = status?.scanStatus?.count
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) {
    // 0 means the server does not implement the scan count (e.g. lemon-music-ext). Treat it as
    // unknown rather than a real total, so callers don't compare against a bogus 0.
    console.log("Folia navidrome: getScanStatus count unavailable (" + String(count) + ")")
    return null
  }
  console.log("Folia navidrome: getScanStatus count=" + count)
  return Math.trunc(count)
}

/** Signed streaming URL for a song id (fresh salt each call is valid Subsonic auth). */
export function getStreamUrl(config: NavidromeConfig, songId: string): string {
  return buildUrl(config, "stream", { id: songId })
}

/**
 * Subsonic documents `duration` as seconds, but servers (and older Navidrome builds) have been
 * seen returning it as a numeric string or even "m:ss". `Number.isFinite` alone rejects every
 * string, which made every row fall back to 0 - the "all songs show the same time" bug.
 */
function parseDurationSeconds(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
  }
  if (typeof value === "string") {
    const text = value.trim()
    if (!text) return 0
    if (text.indexOf(":") >= 0) {
      const parts = text.split(":").map(part => Number(part.trim()))
      if (parts.length > 0 && parts.every(part => Number.isFinite(part))) {
        let seconds = 0
        for (const part of parts) seconds = seconds * 60 + part
        return Math.max(0, Math.round(seconds))
      }
      return 0
    }
    const numeric = Number(text)
    return Number.isFinite(numeric) ? Math.max(0, Math.round(numeric)) : 0
  }
  return 0
}

export function toTrack(config: NavidromeConfig, song: SubsonicSong): NativeNavidromeTrack | null {
  const id = typeof song.id === "string" ? song.id : ""
  if (!id) return null
  const coverArtId = typeof song.coverArt === "string" ? song.coverArt : ""
  return {
    id,
    title: song.title || song.name || "",
    artist: song.artist || "",
    album: song.album || "",
    artwork: coverArtId ? buildUrl(config, "getCoverArt", { id: coverArtId, size: 600 }) : "",
    duration: parseDurationSeconds(song.duration),
    streamUrl: getStreamUrl(config, id),
    coverArtId,
    albumId: typeof song.albumId === "string" ? song.albumId : "",
    artistId: typeof song.artistId === "string" ? song.artistId : "",
  }
}

/**
 * Resolve a single song by its stable Subsonic id. Used when the page asks to play a song whose
 * identity it knows (e.g. a row of an album / playlist / search view) but which is not in the
 * app's current queue. The app fetches and resolves the stream here - the page never builds a
 * stream URL itself - then appends it to the app-owned queue and plays it.
 */
export async function fetchTrackById(
  config: NavidromeConfig,
  songId: string,
): Promise<NativeNavidromeTrack | null> {
  if (!songId) return null
  const detail = await fetchJson(config, "getSong", { id: songId })
  const song = (detail?.song ?? null) as SubsonicSong | null
  if (song == null) return null
  return toTrack(config, song)
}

/**
 * Rebuild a playable track from persisted metadata. Stream/cover URLs are intentionally NOT
 * stored (they carry a fresh auth salt and can go stale); they are regenerated from the current
 * config on every load, so a cached library keeps working after restart or password change.
 */
export function hydrateCachedTrack(
  config: NavidromeConfig,
  cached: { id: string; title: string; artist: string; album: string; artwork: string; duration: number; coverArtId: string; albumId: string; artistId: string; audioCachedAt?: number },
): NativeNavidromeTrack {
  return {
    id: cached.id,
    title: cached.title,
    artist: cached.artist,
    album: cached.album,
    artwork: cached.coverArtId
      ? buildUrl(config, "getCoverArt", { id: cached.coverArtId, size: 600 })
      : cached.artwork,
    duration: cached.duration,
    streamUrl: getStreamUrl(config, cached.id),
    coverArtId: cached.coverArtId,
    albumId: cached.albumId,
    artistId: cached.artistId,
    ...(cached.audioCachedAt && cached.audioCachedAt > 0 ? { audioCachedAt: cached.audioCachedAt } : {}),
  }
}

/** Lightweight album reference from `getAlbumList2`, used to diff a cached library incrementally. */
export type NavidromeAlbumRef = {
  id: string
  songCount: number
}

/**
 * Enumerate the FULL album catalogue, paging with `getAlbumList2`. Unlike `fetchSongList` (a
 * starred/random/recent sample) this walks every album, so the app-owned queue can mirror the
 * whole library. `type=alphabetical` gives a stable order across pages; `songCount` lets the
 * caller skip albums whose track list has not changed.
 */
export async function fetchAllAlbumRefs(config: NavidromeConfig): Promise<NavidromeAlbumRef[]> {
  const refs: NavidromeAlbumRef[] = []
  const seen = new Set<string>()
  const size = 500
  let offset = 0
  let pages = 0
  // Navidrome clamps `size` to its own server limit (often < 500). Never use
  // `list.length < size` as the stop condition: that silently truncates the catalogue to the
  // first page. Advance by the number actually returned, and stop only on an empty page or a
  // page with no new ids (a server that ignores `offset` would otherwise loop forever).
  for (let guard = 0; guard < 2000; guard++) {
    const page = await fetchJson(config, "getAlbumList2", { type: "alphabetical", size, offset })
    if (page == null) break
    const list = (page?.albumList2?.album ?? []) as Array<{ id?: string; songCount?: number }>
    if (list.length === 0) break
    pages += 1
    let added = 0
    for (const album of list) {
      if (typeof album.id !== "string" || seen.has(album.id)) continue
      seen.add(album.id)
      const raw = album.songCount
      refs.push({
        id: album.id,
        songCount: typeof raw === "number" && Number.isFinite(raw) ? raw : 0,
      })
      added += 1
    }
    if (added === 0) break
    offset += list.length
  }
  console.log(
    "Folia navidrome: enumerated " + refs.length + " albums across " + (pages) + " pages "
    + "(requested size=" + size + ")",
  )
  return refs
}

/**
 * Fetch a large random sample. On servers where `getAlbumList2` under-reports (permissions,
 * missing album tags, offset caps) this is the most reliable way to reach the whole catalogue:
 * the legacy queue used `getRandomSongs(size=200)` and reached 200 songs, so a larger size reaches
 * more. Unioned with the album scan, it guarantees we never end up with fewer songs than before.
 */
export async function fetchRandomTracks(config: NavidromeConfig, size = 1000): Promise<NativeNavidromeTrack[]> {
  const random = await fetchJson(config, "getRandomSongs", { size })
  const songs = (random?.randomSongs?.song ?? []) as SubsonicSong[]
  const tracks: NativeNavidromeTrack[] = []
  const seen = new Set<string>()
  for (const song of songs) {
    const track = toTrack(config, song)
    if (track == null || seen.has(track.id)) continue
    seen.add(track.id)
    tracks.push(track)
  }
  console.log("Folia navidrome: getRandomSongs(size=" + size + ") returned " + tracks.length + " songs")
  return tracks
}

/**
 * Enumerate the ENTIRE song library with `search3` paging (empty query). This is the canonical
 * OpenSubsonic way to walk all songs for offline sync: one request per `songCount` page instead
 * of one `getAlbum` request per album. Navidrome supports it; older builds reject a truly empty
 * string and expect the literal `""`, so we retry with that form if the first page fails.
 *
 * Offset advances by the number actually returned, and we stop on an empty page or a page with
 * no new ids (a server that ignores songOffset would otherwise loop forever).
 */
export async function fetchAllSongsPaged(config: NavidromeConfig, pageSize = 500): Promise<NativeNavidromeTrack[]> {
  const tracks: NativeNavidromeTrack[] = []
  const seen = new Set<string>()
  let offset = 0
  let pages = 0
  let query = ""
  let quotedFallback = false
  for (let guard = 0; guard < 2000; guard++) {
    const data = await fetchJson(config, "search3", {
      query,
      songCount: pageSize,
      songOffset: offset,
      albumCount: 0,
      albumOffset: 0,
      artistCount: 0,
      artistOffset: 0,
    })
    if (data == null) {
      if (!quotedFallback) {
        // Older Navidrome wants the literal two-quote string. Restart from page 0.
        quotedFallback = true
        query = '""'
        offset = 0
        tracks.length = 0
        seen.clear()
        continue
      }
      break
    }
    const songs = (data?.searchResult3?.song ?? []) as SubsonicSong[]
    if (songs.length === 0) break
    pages += 1
    let added = 0
    for (const song of songs) {
      const track = toTrack(config, song)
      if (track == null || seen.has(track.id)) continue
      seen.add(track.id)
      tracks.push(track)
      added += 1
    }
    offset += songs.length
    // A page with no new ids means the server ignored songOffset — stop instead of looping.
    if (added === 0) break
  }
  console.log("Folia navidrome: search3 paged " + tracks.length + " songs across " + pages + " pages (query=" + JSON.stringify(query) + ")")
  return tracks
}

/**
 * All album ids from `getArtists`. Unlike `getAlbumList2` this is a single unpaginated response,
 * so it cannot lose albums to pagination limits. Used as another source in the full-scan union.
 */
export async function fetchAllAlbumIdsFromArtists(config: NavidromeConfig): Promise<string[]> {
  const data = await fetchJson(config, "getArtists")
  const ids: string[] = []
  const seen = new Set<string>()
  const indexes = (data?.artists?.index ?? []) as Array<{ artist?: Array<{ album?: Array<{ id?: string }> }> }>
  for (const group of indexes) {
    for (const artist of group.artist ?? []) {
      for (const album of artist.album ?? []) {
        if (typeof album.id !== "string" || seen.has(album.id)) continue
        seen.add(album.id)
        ids.push(album.id)
      }
    }
  }
  console.log("Folia navidrome: getArtists returned " + ids.length + " album ids")
  return ids
}

/**
 * Fetch starred/favorite songs. Used as a guaranteed supplement to the album scan: a server can
 * under-report albums via `getAlbumList2` (permissions, missing album tags, pagination caps), but
 * starred songs are always returned in full, so merging them prevents losing favourites.
 */
export async function fetchStarredTracks(config: NavidromeConfig): Promise<NativeNavidromeTrack[]> {
  const starred = await fetchJson(config, "getStarred2")
  const songs = (starred?.starred2?.song ?? []) as SubsonicSong[]
  const tracks: NativeNavidromeTrack[] = []
  const seen = new Set<string>()
  for (const song of songs) {
    const track = toTrack(config, song)
    if (track == null || seen.has(track.id)) continue
    seen.add(track.id)
    tracks.push(track)
  }
  return tracks
}

/** Expand one album into fully resolved tracks (stream + cover URLs ready for AVPlayer). */
export async function fetchAlbumTracks(config: NavidromeConfig, albumId: string): Promise<NativeNavidromeTrack[]> {
  const detail = await fetchJson(config, "getAlbum", { id: albumId })
  const songs = (detail?.album?.song ?? []) as SubsonicSong[]
  const tracks: NativeNavidromeTrack[] = []
  const seen = new Set<string>()
  for (const song of songs) {
    const track = toTrack(config, song)
    if (track == null || seen.has(track.id)) continue
    seen.add(track.id)
    tracks.push(track)
  }
  return tracks
}

/**
 * Build the app-owned song list. Sources are tried in order so a server with no starred songs
 * still yields a usable queue: starred → random → recent albums expanded into songs.
 *
 * Kept as a fallback for a first boot when the full-library scan is unavailable; normal startup
 * uses navidromeLibrary's cached full scan + incremental refresh instead.
 */
export async function fetchSongList(config: NavidromeConfig): Promise<NativeNavidromeTrack[]> {
  let songs: SubsonicSong[] = []

  const starred = await fetchJson(config, "getStarred2")
  songs = (starred?.starred2?.song ?? []) as SubsonicSong[]

  if (songs.length === 0) {
    const random = await fetchJson(config, "getRandomSongs", { size: 200 })
    songs = (random?.randomSongs?.song ?? []) as SubsonicSong[]
  }

  if (songs.length === 0) {
    const albums = await fetchJson(config, "getAlbumList2", { type: "recent", size: 30, offset: 0 })
    const list = (albums?.albumList2?.album ?? []) as Array<{ id?: string }>
    for (const album of list) {
      if (typeof album.id !== "string") continue
      const detail = await fetchJson(config, "getAlbum", { id: album.id })
      const more = (detail?.album?.song ?? []) as SubsonicSong[]
      if (more.length > 0) songs.push(...more)
    }
  }

  const tracks: NativeNavidromeTrack[] = []
  const seen = new Set<string>()
  for (const song of songs) {
    const track = toTrack(config, song)
    if (track == null || seen.has(track.id)) continue
    seen.add(track.id)
    tracks.push(track)
    if (tracks.length >= 2000) break
  }
  console.log("Folia navidrome: built queue with " + tracks.length + " songs")
  return tracks
}

/**
 * App mirror: relay a Subsonic endpoint using the APP's real credentials. The web page only
 * ever sends placeholder auth params; those are discarded here and every request is re-signed
 * from Settings. Reuses the exact auth/envelope logic above so nothing is reimplemented.
 */
export async function mirrorFetchJson(
  config: NavidromeConfig,
  endpoint: string,
  params: Record<string, string | number | undefined> = {},
): Promise<any | null> {
  return fetchJson(config, endpoint, params)
}

/** Signed cover-art URL for the app mirror (cover ids resolve against the real server). */
export function mirrorCoverArtUrl(config: NavidromeConfig, coverArtId: string, size?: number): string {
  return buildUrl(config, "getCoverArt", { id: coverArtId, ...(size != null ? { size } : {}) })
}
