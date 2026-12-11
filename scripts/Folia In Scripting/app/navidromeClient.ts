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
import type { Settings } from "../shared/types"

export type NavidromeConfig = {
  serverUrl: string
  username: string
  password: string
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
  const serverUrl = (settings.navidromeUrl || "").trim().replace(/\/+$/, "")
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
    .filter((key) => all[key] !== undefined && all[key] !== "")
    .map((key) => encodeURIComponent(key) + "=" + encodeURIComponent(String(all[key])))
    .join("&")
  return config.serverUrl + "/rest/" + endpoint + "?" + query
}

/** Fetch a Subsonic endpoint and return its `subsonic-response` envelope, or null on failure. */
async function fetchJson(
  config: NavidromeConfig,
  endpoint: string,
  extra: Record<string, string | number | undefined> = {},
): Promise<any | null> {
  const url = buildUrl(config, endpoint, extra)
  try {
    const response = await fetch(url, { timeout: 20, allowInsecureRequest: true })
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

function toTrack(config: NavidromeConfig, song: SubsonicSong): NativeNavidromeTrack | null {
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
 * Build the app-owned song list. Sources are tried in order so a server with no starred songs
 * still yields a usable queue: starred → random → recent albums expanded into songs.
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
