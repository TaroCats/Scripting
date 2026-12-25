/**
 * App-owned Subsonic-compatible library mirror.
 *
 * This is the single bridge between the "zero-protocol" web page and the two real music
 * backends. The page is served a virtual Subsonic config whose serverUrl points at this app's
 * own local HTTP server (`<origin>/api/mirror`), and whose account is a meaningless placeholder.
 * Every Subsonic request the page makes therefore lands here — never at a real Navidrome/Lemon
 * server — and this module resolves it against whichever backend the user selected in settings:
 *
 *   - navidrome: transparently relay the endpoint to the real server, re-signed with the app's
 *     OWN credentials (the page's placeholder auth params are discarded). No protocol parsing is
 *     reimplemented — navidromeClient already owns Subsonic auth + JSON envelopes.
 *   - lemon: the Lemon API has no Subsonic surface, so translate from the app's fully-cached
 *     library (1700+ tracks) into Subsonic-shaped JSON. Search / albums / artists / songs are
 *     aggregated locally; lyrics are fetched on demand from Lemon's /api/v1/play/lyric (LRC),
 *     while favourites/scrobble degrade gracefully. Stream + cover are proxied through Lemon's
 *     signed URLs so the page never sees a Lemon address or token.
 *
 * Why a local HTTP mirror instead of async bridge RPC: the web build constructs stream/cover
 * URLs synchronously (`new URL(...)`) in ~25 call sites. Keeping a synchronous URL contract
 * means those call sites need zero changes — they just point at an origin-local mirror.
 */
import { loadSettings, readLemonLibrary, type CachedLibraryTrack } from "../shared/storage"
import {
  getStreamUrl,
  mirrorCoverArtUrl,
  mirrorFetchJson,
  readNavidromeConfig,
  type NavidromeConfig,
} from "./navidromeClient"
import { lemonCoverUrl, lemonLyric, lemonPlayUrl, readLemonConfig, type LemonConfig } from "./lemonClient"

export type MirrorResult =
  | { kind: "json"; body: string }
  | { kind: "binary"; body: any; contentType: string }
  | { kind: "error"; status: number; body: string }

/** Build a successful Subsonic envelope. */
function ok(body: Record<string, any> = {}): MirrorResult {
  return {
    kind: "json",
    body: JSON.stringify({
      "subsonic-response": {
        status: "ok",
        version: "1.16.1",
        type: "FoliaMirror",
        serverVersion: "1.0.0",
        ...body,
      },
    }),
  }
}

/**
 * The exact body a successful `getLyrics` answer uses, as a string.
 *
 * Exported so the app-owned lyric cache (lyricCache.ts) can persist a user-picked match in the
 * identical Subsonic envelope instead of hand-rolling a second shape that could drift.
 */
export function lemonLyricsBody(artist: string, title: string, value: string): string {
  const result = ok({ lyrics: { artist, title, value } })
  return result.kind === "json" ? result.body : ""
}

/** Build a failed Subsonic envelope. The web client treats this like any offline server. */
function failed(message: string, code = 0): MirrorResult {
  return {
    kind: "json",
    body: JSON.stringify({
      "subsonic-response": {
        status: "failed",
        version: "1.16.1",
        error: { code, message },
      },
    }),
  }
}

function num(value: string | undefined, fallback: number): number {
  if (value == null) return fallback
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback
}

/** Fisher-Yates shuffle, in place. */
function shuffleInPlace<T>(list: T[]): T[] {
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = list[i]
    list[i] = list[j]
    list[j] = tmp
  }
  return list
}

/**
 * The web Bravais wall expands `album.song` into one tile per song, so both the album array
 * and every song array decide the order the wall shows. Shuffle them in the JSON actually
 * returned to the page, so every fresh load is not the same fixed sequence.
 */
function shuffleMirrorSongOrder(response: any): void {
  if (response == null || typeof response !== "object") return
  const walk = (node: any): void => {
    if (node == null || typeof node !== "object") return
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    for (const key of Object.keys(node)) {
      const value = node[key]
      if (!Array.isArray(value)) {
        walk(value)
      } else if (key === "song" || key === "entry" || key === "album") {
        node[key] = shuffleInPlace(value)
        for (const item of node[key]) walk(item)
      } else {
        walk(value)
      }
    }
  }
  walk(response)
}

/** Shuffle a JSON mirror response (success or failure envelope) in place of its parsed body. */
function shuffleMirrorResponse(result: MirrorResult): MirrorResult {
  if (result.kind !== "json") return result
  try {
    const document = JSON.parse(result.body)
    shuffleMirrorSongOrder(document && document["subsonic-response"])
    return { kind: "json", body: JSON.stringify(document) }
  } catch {
    return result
  }
}

/** Group rows by a derived key, preserving first-seen order within each group. */
function groupBy(items: CachedLibraryTrack[], keyOf: (item: CachedLibraryTrack) => string): Map<string, CachedLibraryTrack[]> {
  const map = new Map<string, CachedLibraryTrack[]>()
  for (const item of items) {
    const key = keyOf(item)
    const list = map.get(key)
    if (list) list.push(item)
    else map.set(key, [item])
  }
  return map
}

/** Map a cached Lemon row into enough of a SubsonicSong for the web UI to render + play by id. */
function cachedToSong(track: CachedLibraryTrack): Record<string, any> {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    albumId: track.albumId || track.album,
    artistId: track.artistId || track.artist,
    // coverArt points back at the track id; getCoverArt resolves it to the row's filePath.
    coverArt: track.id,
    duration: track.duration,
    path: track.filePath || "",
    contentType: "audio/mpeg",
    suffix: "mp3",
  }
}

/** Read fresh cached Lemon rows for this exact account (never serve a stale server's library). */
function lemonCachedTracks(config: LemonConfig): CachedLibraryTrack[] {
  const cache = readLemonLibrary()
  if (cache == null) return []
  const expected = "lemon|" + config.serverUrl.replace(/\/+$/, "") + "|" + config.username
  if (cache.fingerprint !== expected) return []
  return cache.tracks
}

/**
 * Proxy an upstream binary (audio / cover) through the app so no real URL reaches the page.
 * A large library makes the page request many covers/streams at once; give each upstream fetch a
 * generous deadline so a slow server under concurrent load does not fail a batch of tiles.
 */
async function proxyBinary(url: string): Promise<MirrorResult> {
  try {
    const response = await fetch(url, { timeout: 300, allowInsecureRequest: true })
    if (!response.ok) {
      return { kind: "error", status: 502, body: "upstream HTTP " + response.status }
    }
    const buffer = await response.arrayBuffer()
    return {
      kind: "binary",
      body: Data.fromArrayBuffer(buffer),
      contentType: response.headers.get("content-type") || "application/octet-stream",
    }
  } catch (error) {
    return { kind: "error", status: 502, body: "upstream failed: " + String(error) }
  }
}

/**
 * Entry point: resolve one Subsonic endpoint for the web mirror.
 * `params` must already have the placeholder auth keys stripped by the HTTP layer.
 */
export async function handleMirrorEndpoint(
  endpoint: string,
  params: Record<string, string>,
): Promise<MirrorResult> {
  const settings = loadSettings()
  if (settings.musicLibraryType === "lemon") {
    const config = readLemonConfig(settings)
    if (config == null) return failed("柠檬音乐未配置或未启用", 50)
    return shuffleMirrorResponse(await handleLemon(config, endpoint, params))
  }
  const config = readNavidromeConfig(settings)
  if (config == null) return failed("Navidrome 未配置或未启用", 50)
  return shuffleMirrorResponse(await handleNavidrome(config, endpoint, params))
}

/** Navidrome mode: relay with the app's real credentials; the page's fake auth is ignored. */
async function handleNavidrome(
  config: NavidromeConfig,
  endpoint: string,
  params: Record<string, string>,
): Promise<MirrorResult> {
  if (endpoint === "stream") {
    const id = params.id || ""
    if (!id) return failed("missing id")
    return proxyBinary(getStreamUrl(config, id))
  }
  if (endpoint === "getCoverArt") {
    const id = params.id || ""
    if (!id) return failed("missing id")
    const size = params.size ? num(params.size, 600) : undefined
    return proxyBinary(mirrorCoverArtUrl(config, id, size))
  }
  const envelope = await mirrorFetchJson(config, endpoint, params)
  if (envelope == null) return failed("upstream unavailable", 99)
  return { kind: "json", body: JSON.stringify({ "subsonic-response": envelope }) }
}

/** Lemon mode: translate the cached library into Subsonic responses. */
async function handleLemon(
  config: LemonConfig,
  endpoint: string,
  params: Record<string, string>,
): Promise<MirrorResult> {
  // Endpoints that never need the catalogue.
  switch (endpoint) {
    case "ping":
      return ok()
    case "getOpenSubsonicExtensions":
      return ok({ openSubsonicExtensions: [] })
    case "getUser":
      return ok({ user: { username: config.username, email: "", isAdmin: true } })
    case "getMusicFolders":
      return ok({ musicFolders: { musicFolder: [{ id: 0, name: "Lemon Library" }] } })
    case "getLicense":
      return ok({ license: { valid: true, email: "", licenseExpires: "never" } })
    case "getStarred2":
      return ok({ starred2: { song: [] } })
    case "star":
    case "unstar":
    case "scrobble":
      return ok()
    case "getPlaylists":
      return ok({ playlists: { playlist: [] } })
    case "getLyrics": {
      // Resolve by stable song id first: the web page sends the exact id of the track the native
      // engine is playing, so we get that row's real title/artist/filePath. Only fall back to a
      // title+artist scan when no id was supplied (older web bundles). Match BOTH fields when
      // available — an OR match can pick a different song by the same artist (or same title).
      const id = params.id || ""
      const title = params.title || ""
      const artist = params.artist || ""
      const tracks = lemonCachedTracks(config)
      const track = (id ? tracks.find((t) => t.id === id) : null)
        ?? tracks.find((t) =>
          title && artist
            ? t.title === title && t.artist === artist
            : (title ? t.title === title : artist ? t.artist === artist : false))
        ?? null
      // Feed the row's real metadata into the dedicated `/api/play/lyric` path: Lemon's
      // buildMusicInfo reads name/singer (NOT title/artist) for its name-based lookup.
      const lyric = await lemonLyric(
        config,
        track?.lyric,
        track?.filePath,
        track?.title || title,
        track?.artist || artist,
      )
      return ok({
        lyrics: {
          artist: track?.artist || artist,
          title: track?.title || title,
          value: lyric ?? "",
        },
      })
    }
    case "getLyricsBySongId":
      // Lemon has no OpenSubsonic structured lyrics. Return an EMPTY list (status ok) instead of
      // failing: a failed response throws in the web client and aborts hydration before it ever
      // reaches the plain-text getLyrics fallback that actually serves Lemon's LRC text.
      return ok({ lyricsList: { structuredLyrics: [] } })
    case "getPlaylist":
    case "createPlaylist":
    case "deletePlaylist":
    case "updatePlaylist":
      return failed("not available in lemon mode", 0)
  }

  const tracks = lemonCachedTracks(config)

  switch (endpoint) {
    case "stream": {
      const id = params.id || ""
      const track = tracks.find((t) => t.id === id)
      if (track == null) return failed("song not found", 70)
      const url = await lemonPlayUrl(config, track.id, track.filePath || "")
      return proxyBinary(url)
    }
    case "getCoverArt": {
      const id = params.id || ""
      const track = tracks.find((t) => t.id === id)
        || tracks.find((t) => (t.albumId || t.album) === id)
      if (track == null || !track.filePath) return failed("cover not found", 70)
      const url = lemonCoverUrl(config, track.filePath)
      if (!url) return failed("cover unavailable", 0)
      return proxyBinary(url)
    }
    case "getSong": {
      const track = tracks.find((t) => t.id === (params.id || ""))
      if (track == null) return failed("song not found", 70)
      return ok({ song: cachedToSong(track) })
    }
    case "getAlbumList2": {
      const size = num(params.size, 50)
      const offset = num(params.offset, 0)
      const albums = Array.from(groupBy(tracks, (t) => t.album || t.albumId).entries()).map(([name, list]) => ({
        id: list[0].albumId || name,
        name,
        artist: list[0].artist,
        songCount: list.length,
        coverArt: list[0].id,
        // The Bravais wall shows one tile per song, not one per album. Include the songs here so
        // the page can expand an album into individual song tiles without a getAlbum round-trip
        // for every album. The cached library is already in memory, so this is cheap locally.
        song: list.map(cachedToSong),
      }))
      albums.sort((a, b) => String(a.name).localeCompare(String(b.name)))
      return ok({ albumList2: { album: albums.slice(offset, offset + size) } })
    }
    case "getAlbum": {
      const id = params.id || ""
      const list = tracks.filter((t) => (t.albumId || t.album) === id || t.id === id)
      if (list.length === 0) return failed("album not found", 70)
      const first = list[0]
      return ok({
        album: {
          id: first.albumId || first.album,
          name: first.album,
          artist: first.artist,
          songCount: list.length,
          coverArt: first.id,
          song: list.map(cachedToSong),
        },
      })
    }
    case "getArtists": {
      const groups = groupBy(tracks, (t) => t.artist || t.artistId)
      const indexes = Array.from(groups.entries()).map(([name, list]) => ({
        name: (name || "#").charAt(0).toUpperCase(),
        artist: [{
          id: list[0].artistId || name,
          name,
          albumCount: new Set(list.map((t) => t.album || t.albumId)).size,
        }],
      }))
      indexes.sort((a, b) => String(a.name).localeCompare(String(b.name)))
      return ok({ artists: { index: indexes } })
    }
    case "getArtist": {
      const id = params.id || ""
      const list = tracks.filter((t) => (t.artistId || t.artist) === id || t.id === id)
      if (list.length === 0) return failed("artist not found", 70)
      const albums = Array.from(groupBy(list, (t) => t.album || t.albumId).entries()).map(([name, songs]) => ({
        id: songs[0].albumId || name,
        name,
        songCount: songs.length,
        coverArt: songs[0].id,
      }))
      return ok({
        artist: {
          id: list[0].artistId || list[0].artist,
          name: list[0].artist,
          album: albums,
        },
      })
    }
    case "getRandomSongs": {
      const size = num(params.size, 100)
      const shuffled = shuffleInPlace(tracks.slice())
      return ok({ randomSongs: { song: shuffled.slice(0, size).map(cachedToSong) } })
    }
    case "search3": {
      const q = (params.query || "").trim().toLowerCase()
      const songCount = num(params.songCount, 20)
      const songOffset = num(params.songOffset, 0)
      const albumCount = num(params.albumCount, 0)
      const albumOffset = num(params.albumOffset, 0)
      const artistCount = num(params.artistCount, 0)
      const artistOffset = num(params.artistOffset, 0)
      let songs = tracks
      if (q && q !== '""') {
        songs = tracks.filter((t) =>
          t.title.toLowerCase().includes(q)
          || t.artist.toLowerCase().includes(q)
          || t.album.toLowerCase().includes(q))
      }
      const albums = Array.from(groupBy(tracks, (t) => t.album || t.albumId).entries()).map(([name, list]) => ({
        id: list[0].albumId || name,
        name,
        artist: list[0].artist,
        songCount: list.length,
        coverArt: list[0].id,
      }))
      const artists = Array.from(groupBy(tracks, (t) => t.artist || t.artistId).entries()).map(([name, list]) => ({
        id: list[0].artistId || name,
        name,
        albumCount: new Set(list.map((t) => t.album || t.albumId)).size,
      }))
      return ok({
        searchResult3: {
          song: songs.slice(songOffset, songOffset + songCount).map(cachedToSong),
          album: albums.slice(albumOffset, albumOffset + albumCount),
          artist: artists.slice(artistOffset, artistOffset + artistCount),
        },
      })
    }
    default:
      return failed("unsupported mirror endpoint: " + endpoint, 0)
  }
}
