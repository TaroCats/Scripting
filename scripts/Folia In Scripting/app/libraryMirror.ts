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
 *     OWN credentials (the page's placeholder auth params are discarded).
 *   - lemon: Lemon Music has its own OpenSubsonic API at `/rest/*`, so also relay. Never build
 *     a local translation layer: it invents track/album ids and makes the audio cache unstable.
 *     The relayed ids are the backend's stable ids (for Lemon, the library trackId UUID and the
 *     same id used as coverArt), so cached rows, queue entries and web requests all agree.
 *     Stream + cover are proxied through the backend so the page never sees its address/token.
 *
 * Why a local HTTP mirror instead of async bridge RPC: the web build constructs stream/cover
 * URLs synchronously (`new URL(...)`) in ~25 call sites. Keeping a synchronous URL contract
 * means those call sites need zero changes — they just point at an origin-local mirror.
 */
import { loadSettings } from "../shared/storage"
import { Path } from "scripting"
import {
  getStreamUrl,
  mirrorCoverArtUrl,
  mirrorFetchJson,
  readNavidromeConfig,
  type NavidromeConfig,
} from "./navidromeClient"
import { readLemonConfig, type LemonConfig } from "./lemonClient"
import { loadLemonCached } from "./lemonLibrary"
import { loadCachedTracks } from "./navidromeLibrary"
import { cacheBlobFilePath, cacheGetAsync } from "./cacheStore"

export type MirrorResult =
  | { kind: "json"; body: string }
  | {
      kind: "binary"
      body?: any
      /** File-backed body: streamed from disk without buffering the whole song in memory. */
      filePath?: string
      /** Byte offset inside `filePath` when a 206 Range slice was prepared from a local cache. */
      byteOffset?: number
      contentType: string
      status?: number
      contentLength?: number
      contentRange?: string
    }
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

/**
 * Post-process one relayed JSON envelope:
 *  - album lists get the cached per-album songs attached, so the web wall expands albums into
 *    one numbered song tile per track and taps play through `playSongId`;
 *  - getRandomSongs falls back to a shuffle of the cached library when the backend cannot
 *    answer it (Lemon), so the「随机」card still has a cover and a track count.
 */
function enrichMirrorResult(
  result: MirrorResult,
  endpoint: string,
  config: NavidromeConfig | LemonConfig,
  isLemon: boolean,
  params: Record<string, string>,
): MirrorResult {
  if (result.kind !== "json") return result
  try {
    const document = JSON.parse(result.body)
    let envelope = document && document["subsonic-response"]
    if (envelope == null || typeof envelope !== "object") return result
    if (endpoint === "getRandomSongs") {
      const list = envelope.randomSongs && envelope.randomSongs.song
      const count = Array.isArray(list) ? list.length : 0
      const wanted = Math.max(1, num(params.size, 100))
      if (envelope.status !== "ok" || count === 0) {
        const fallback = cachedRandomSongs(config, isLemon, wanted)
        if (fallback != null) {
          envelope = fallback
          document["subsonic-response"] = envelope
        }
      }
    } else if (ALBUM_SONG_ENDPOINTS[endpoint]) {
      enrichAlbumSongs(envelope, endpoint, albumSongIndex(config, isLemon))
    }
    return { kind: "json", body: JSON.stringify({ "subsonic-response": envelope }) }
  } catch {
    return result
  }
}

/** One cached library row as a Subsonic `<song>` object (the shape the web's album expansion reads). */
function mirrorSongFromTrack(track: {
  id: string
  title: string
  artist: string
  album: string
  duration?: number
  coverArtId?: string
  albumId?: string
  artistId?: string
}): Record<string, any> {
  return {
    id: track.id,
    parent: track.albumId || undefined,
    isDir: false,
    title: track.title,
    album: track.album,
    artist: track.artist,
    coverArt: track.coverArtId || undefined,
    duration: Math.max(0, Math.round(track.duration || 0)),
    albumId: track.albumId || undefined,
    artistId: track.artistId || undefined,
    contentType: "audio/mpeg",
    suffix: "mp3",
    path: "",
    size: 0,
  }
}

/** album id → its cached songs, plus the album's own per-song count. */
type AlbumSongIndex = Map<string, Record<string, any>[]>

/** Endpoints whose response carries album arrays that the web wall expands. */
const ALBUM_SONG_ENDPOINTS: Record<string, boolean> = {
  getAlbumList: true,
  getAlbumList2: true,
  getStarred2: true,
}

/** The cached library can change under us (sync/refresh), so rebuild the index after a minute. */
const ALBUM_SONG_INDEX_TTL_MS = 60_000

let cachedAlbumSongIndex: { key: string; at: number; index: AlbumSongIndex } | null = null

/**
 * Index the app's cached library (the same snapshot its queue is built from) by album id.
 * The home page asks for album lists; servers return albums WITHOUT their songs. The web's
 * Scripting wall only expands albums that carry `song`, so the mirror adds them here from the
  * cache instead of issuing one getAlbum round-trip per album. Some backends (notably Lemon's
  * search3 songs) omit albumId on cached rows, so also index by normalized album/artist.
 */
function normalizedAlbumKey(album: string, artist: string): string {
  const norm = (value: unknown) => String(value || "").trim().toLowerCase().replace(/\s+/g, " ")
  return norm(album) + "||" + norm(artist)
}

function albumSongIndex(config: NavidromeConfig | LemonConfig, isLemon: boolean): AlbumSongIndex {
  const fingerprint = (isLemon ? "lemon|" : "navidrome|") + config.serverUrl.replace(/\/+$/, "") + "|" + config.username
  const now = Date.now()
  if (cachedAlbumSongIndex != null
    && cachedAlbumSongIndex.key === fingerprint
    && now - cachedAlbumSongIndex.at < ALBUM_SONG_INDEX_TTL_MS) {
    return cachedAlbumSongIndex.index
  }
  const tracks = (isLemon ? loadLemonCached(config as LemonConfig) : loadCachedTracks(config))?.tracks ?? []
  const index: AlbumSongIndex = new Map()
  const push = (key: string, song: Record<string, any>): void => {
    if (!key) return
    let rows = index.get(key)
    if (rows == null) {
      rows = []
      index.set(key, rows)
    }
    rows.push(song)
  }
  for (const track of tracks) {
    const albumId = track.albumId || ""
    const song = mirrorSongFromTrack(track)
    push(albumId, song)
    const tuple = normalizedAlbumKey(track.album, track.artist)
    if (tuple !== "||" && tuple !== albumId) push(tuple, song)
  }
  cachedAlbumSongIndex = { key: fingerprint, at: now, index }
  return index
}

/**
 * Attach each album's cached songs to the album objects of a list response. Only endpoints that
 * answer with album arrays are touched; an album that already carries songs (e.g. `getAlbum`) is
 * left as the server sent it.
 */
function enrichAlbumSongs(envelope: Record<string, any>, endpoint: string, index: AlbumSongIndex): void {
  const attach = (list: any): void => {
    if (!Array.isArray(list)) return
    for (const album of list) {
      if (album == null || typeof album !== "object") continue
      const songs = index.get(String(album.id || ""))
        ?? index.get(normalizedAlbumKey(album.name ?? album.title, album.artist ?? album.albumArtist))
      if (songs == null || songs.length === 0) continue
      if (Array.isArray(album.song) && album.song.length > 0) continue
      album.song = songs.map((song) => ({ ...song }))
      if (typeof album.songCount !== "number") album.songCount = songs.length
    }
  }
  switch (endpoint) {
    case "getAlbumList": attach(envelope.albumList?.album); break
    case "getAlbumList2": attach(envelope.albumList2?.album); break
    case "getStarred2": attach(envelope.starred2?.album); break
    case "search3": attach(envelope.searchResult3?.album); break
    case "getArtist": attach(envelope.artist?.album); break
    case "getAlbum": attach(envelope.album ? [envelope.album] : null); break
    default: break
  }
}

/** Cached random songs envelope: the fallback when the backend answers getRandomSongs empty/failed. */
function cachedRandomSongs(
  config: NavidromeConfig | LemonConfig,
  isLemon: boolean,
  size: number,
): Record<string, any> | null {
  const tracks = (isLemon ? loadLemonCached(config as LemonConfig) : loadCachedTracks(config))?.tracks ?? []
  if (tracks.length === 0) return null
  const picked = shuffleInPlace(tracks.slice()).slice(0, Math.max(1, size))
  return {
    status: "ok",
    version: "1.16.1",
    type: "FoliaMirror",
    serverVersion: "1.0.0",
    randomSongs: { song: picked.map((track) => mirrorSongFromTrack(track)) },
  }
}

/**
 * Resolve a `Range: bytes=start-end` header against a known total length.
 * Returns null when the header is absent/unparseable, or `{ invalid: true }` for 416.
 */
function parseByteRange(range: string | undefined, total: number): { start: number; end: number } | { invalid: true } | null {
  if (!range || total <= 0) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim())
  if (match == null) return { invalid: true }
  const [, rawStart, rawEnd] = match
  let start: number
  let end: number
  if (rawStart === "") {
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true }
    start = Math.max(0, total - suffix)
    end = total - 1
  } else {
    start = Number(rawStart)
    end = rawEnd === "" ? total - 1 : Math.min(Number(rawEnd), total - 1)
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) return { invalid: true }
  }
  return { start, end }
}

let streamTempSeq = 0

/** Short unique hash used to name a per-request temp file (concurrent ranges must not collide). */
function streamTempName(url: string, range?: string): string {
  const basis = `${url}|${range ?? ""}|${++streamTempSeq}`
  let hash = 2166136261
  for (let i = 0; i < basis.length; i++) {
    hash ^= basis.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return "folia-mirror-" + hash.toString(36) + ".part"
}

/**
 * Serve a cached song straight from the app-owned audio cache: zero network, zero full-file
 * buffering. Both file-backed blob entries (current) and legacy base64 entries are supported.
 */
async function cachedStreamResult(trackId: string, range?: string): Promise<MirrorResult | null> {
  const bare =
    trackId.indexOf("navidrome:") === 0 || trackId.indexOf("lemon:") === 0
      ? trackId.slice(trackId.indexOf(":") + 1)
      : trackId
  if (!bare) return null
  let cached
  try {
    cached = await cacheGetAsync("audio_" + bare)
  } catch (error) {
    console.log("Folia mirror: cache lookup failed " + String(error))
    return null
  }
  if (!cached.found || cached.kind !== "blob") return null
  const contentType = cached.mime || "audio/mpeg"
  if (cached.file) {
    if (!FileManager.existsSync(cached.file)) return null
    const total = FileManager.statSync(cached.file).size
    const parsed = parseByteRange(range, total)
    if (parsed != null && "invalid" in parsed) {
      return { kind: "error", status: 416, body: "bytes */" + total }
    }
    const slice = parsed != null && !("invalid" in parsed) ? parsed : null
    const start = slice ? slice.start : 0
    const end = slice ? slice.end : total - 1
    const partial = slice != null
    return {
      kind: "binary",
      filePath: cached.file,
      byteOffset: start,
      contentType,
      status: partial ? 206 : 200,
      contentLength: Math.max(0, end - start + 1),
      contentRange: partial ? `bytes ${start}-${end}/${total}` : undefined,
    }
  }
  const data = Data.fromBase64String(cached.base64 || "")
  if (data == null || data.length === 0) return null
  const parsed = parseByteRange(range, data.length)
  if (parsed != null && "invalid" in parsed) {
    return { kind: "error", status: 416, body: "bytes */" + data.length }
  }
  const rangeSlice = parsed != null && !("invalid" in parsed) ? parsed : null
  const start = rangeSlice ? rangeSlice.start : 0
  const end = rangeSlice ? rangeSlice.end : data.length - 1
  const slice = rangeSlice ? data.slice(start, end + 1) : data
  return {
    kind: "binary",
    body: slice,
    contentType,
    status: rangeSlice ? 206 : 200,
    contentLength: slice.length,
    contentRange: rangeSlice ? `bytes ${start}-${end}/${data.length}` : undefined,
  }
}

/**
 * Proxy an upstream binary (audio / cover) through the app so no real URL reaches the page.
 * A large library makes the page request many covers/streams at once; give each upstream fetch a
 * generous deadline so a slow server under concurrent load does not fail a batch of tiles.
 * Audio streams are written chunk-by-chunk to a temp file and returned as a `FileEntity` path,
 * so a 30 MB song never becomes a 30 MB in-memory `Data` object.
 */
async function proxyBinary(url: string, range?: string, streamToFile = false): Promise<MirrorResult> {
  try {
    const response = await fetch(url, {
      timeout: 300,
      allowInsecureRequest: true,
      ...(range ? { headers: { Range: range } } : {}),
    })
    if (!response.ok && response.status !== 206) {
      return { kind: "error", status: 502, body: "upstream HTTP " + response.status }
    }
    const contentType = response.headers.get("content-type") || "application/octet-stream"
    const contentRange = response.headers.get("content-range") ?? undefined
    if (streamToFile) {
      const tempPath = Path.join(FileManager.temporaryDirectory, streamTempName(url, range))
      const writer = FileEntity.openNewForWriting(tempPath)
      const reader = response.dataStream.getReader()
      let written = 0
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          if (chunk.value != null && chunk.value.length > 0) {
            writer.write(chunk.value)
            written += chunk.value.length
          }
        }
        writer.close()
      } catch (error) {
        try { writer.close() } catch {}
        try { FileManager.removeSync(tempPath) } catch {}
        throw error
      } finally {
        reader.releaseLock()
      }
      return {
        kind: "binary",
        filePath: tempPath,
        contentType,
        status: response.status,
        contentLength: written,
        contentRange,
      }
    }
    const buffer = await response.arrayBuffer()
    return {
      kind: "binary",
      body: Data.fromArrayBuffer(buffer),
      contentType,
      status: response.status,
      contentLength: buffer.byteLength,
      contentRange,
    }
  } catch (error) {
    return { kind: "error", status: 502, body: "upstream failed: " + String(error) }
  }
}

/**
 * Entry point: resolve one Subsonic endpoint for the web mirror.
 * `params` must already have the placeholder auth keys stripped by the HTTP layer.
 *
 * Both backends expose OpenSubsonic, so there is no local catalogue translation. The selected
 * server receives the app's own credentials and returns its own stable ids/envelopes.
 */
export async function handleMirrorEndpoint(
  endpoint: string,
  params: Record<string, string>,
  range?: string,
): Promise<MirrorResult> {
  // Plugin-queue covers are raw third-party URLs (some plain http, blocked by ATS in UIImage),
  // so proxy them through the local mirror like the Navidrome/Lemon covers.
  if (endpoint === "getCoverArt" && typeof params.id === "string" && params.id.startsWith("plugin:")) {
    try {
      const { pluginCoverUrl } = require("./pluginQueue") as { pluginCoverUrl: (id: string) => string }
      const cover = pluginCoverUrl(params.id)
      if (cover) return proxyBinary(cover)
    } catch (error) {
      console.log("Folia mirror plugin cover failed", String(error))
    }
    return failed("plugin cover unavailable", 404)
  }
  const settings = loadSettings()
  const isLemon = settings.musicLibraryType === "lemon"
  const config = isLemon ? readLemonConfig(settings) : readNavidromeConfig(settings)
  if (config == null) return failed(isLemon ? "柠檬音乐未配置或未启用" : "Navidrome 未配置或未启用", 50)
  const relayed = await handleSubsonic(config, endpoint, params, range)
  return shuffleMirrorResponse(enrichMirrorResult(relayed, endpoint, config, isLemon, params))
}

/** Relay one endpoint with the app's real credentials; the page's fake auth is ignored. */
async function handleSubsonic(
  config: NavidromeConfig,
  endpoint: string,
  params: Record<string, string>,
  range?: string,
): Promise<MirrorResult> {
  if (endpoint === "stream") {
    const id = params.id || ""
    if (!id) return failed("missing id")
    const cached = await cachedStreamResult(id, range)
    if (cached != null) return cached
    return proxyBinary(getStreamUrl(config, id), range, true)
  }
  if (endpoint === "getCoverArt") {
    const id = params.id || ""
    if (!id) return failed("missing id")
    const size = params.size ? num(params.size, 600) : undefined
    const coverResult = await proxyBinary(mirrorCoverArtUrl(config, id, size))
    if (coverResult.kind === "error") console.log("Folia mirror cover failed: " + coverResult.status + " " + coverResult.body + " id=" + id + " size=" + String(size))
    return coverResult
  }
  const envelope = await mirrorFetchJson(config, endpoint, params)
  if (envelope == null) return failed("upstream unavailable", 99)
  return { kind: "json", body: JSON.stringify({ "subsonic-response": envelope }) }
}
