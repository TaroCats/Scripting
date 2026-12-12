/**
 * Native Lemon Music (柠檬音乐) HTTP API client — v1 library-index API.
 *
 * IMPORTANT: this client uses the `/api/v1/library/*` endpoints backed by Lemon's own
 * better-sqlite3 index (lx-music.db). Those are READ queries over tags Lemon already parsed:
 * 1702 tracks in ~35 pages of 50, ~0.17s per page, with full artist/album/duration/genre/cover.
 *
 * Do NOT use /api/paths + /api/tag/scan here: tag/scan is a WRITE operation that re-walks the
 * directory and re-parses tags (~90s for 1702 files here) and only recovers metadata from
 * filenames. That was an early wrong turn and is deliberately absent from this client.
 *
 * This module is INDEPENDENT of navidromeClient — selecting "lemon" routes here; selecting
 * "navidrome" keeps the untouched Subsonic path. The two backends never blend.
 */
import { withScheme } from "../shared/storage"
import type { Settings } from "../shared/types"
import type { NativeNavidromeTrack } from "./navidromeClient"

export type LemonConfig = {
  serverUrl: string
  username: string
  password: string
}

/**
 * Read the Lemon connection only when the user selected the "lemon" library type and enabled it.
 * These fields are separate from the Navidrome ones, so switching back and forth never mixes a
 * Subsonic URL with a Lemon account (and vice versa).
 */
export function readLemonConfig(settings: Settings): LemonConfig | null {
  if (settings.musicLibraryType !== "lemon" || !settings.lemonEnabled) return null
  const serverUrl = withScheme(settings.lemonUrl, settings.lemonTls).replace(/\/+$/, "")
  const username = (settings.lemonUsername || "").trim()
  const password = settings.lemonPassword || ""
  if (!serverUrl || !username || !password) return null
  return { serverUrl, username, password }
}

/**
 * A playable Lemon row. `filePath` is kept for the cover endpoint and the stream fallback;
 * `lyric` is the LRC text Lemon extracted from embedded tags / a sidecar `.lrc` at scan time.
 * It is the ONLY reliable source of lyrics for local library songs: Lemon's /play/lyric
 * endpoint ignores name/singer and returns empty for `source: 'local'`.
 */
export type LemonTrack = NativeNavidromeTrack & { filePath: string; lyric?: string }

type LemonAuth = { token: string; expiresAt: number }
/** Runtime auth kept in memory only: a stale token must never outlive the app process. */
const authByServer: Record<string, LemonAuth> = {}

function key(config: LemonConfig): string {
  return config.serverUrl.replace(/\/+$/, "") + "|" + config.username
}

/** Fetch JSON from a Lemon v1 endpoint with Bearer auth. Null on any failure. */
async function lemonFetch(
  config: LemonConfig,
  path: string,
  init: { method?: string; body?: any; timeout?: number } = {},
): Promise<any | null> {
  const token = await lemonToken(config)
  if (!token) return null
  const headers: Record<string, string> = { Authorization: "Bearer " + token }
  let body: string | undefined
  if (init.body !== undefined) {
    headers["Content-Type"] = "application/json"
    body = JSON.stringify(init.body)
  }
  try {
    const response = await fetch(config.serverUrl + path, {
      method: init.method ?? "GET",
      headers,
      body,
      timeout: init.timeout ?? 25,
      allowInsecureRequest: true,
    })
    if (!response.ok) {
      console.log("Folia lemon: " + path + " HTTP " + response.status)
      return null
    }
    const json: any = await response.json()
    if (json && (json.code === "UNAUTHORIZED" || json.error === "unauthorized")) {
      authByServer[key(config)] = { token: "", expiresAt: 0 }
      return null
    }
    return json
  } catch (error) {
    console.log("Folia lemon: " + path + " failed " + String(error))
    return null
  }
}

/** A valid Bearer token, logging in (or refreshing) when needed. */
async function lemonToken(config: LemonConfig, force = false): Promise<string | null> {
  const k = key(config)
  const existing = authByServer[k]
  const now = Date.now()
  if (!force && existing && existing.token && existing.expiresAt > now + 60_000) {
    return existing.token
  }
  try {
    const response = await fetch(config.serverUrl + "/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: config.username, password: config.password }),
      timeout: 20,
      allowInsecureRequest: true,
    })
    if (!response.ok) {
      console.log("Folia lemon: login HTTP " + response.status)
      return null
    }
    const json: any = await response.json()
    const token = typeof json?.token === "string" ? json.token : ""
    if (!token) {
      console.log("Folia lemon: login returned no token")
      return null
    }
    // Servers return expiresAt in epoch seconds; tolerate ms too.
    const raw = json.expiresAt
    const expiresAt = typeof raw === "number" && Number.isFinite(raw)
      ? (raw > 1e12 ? raw : raw * 1000)
      : now + 24 * 60 * 60 * 1000
    authByServer[k] = { token, expiresAt }
    console.log("Folia lemon: login ok, token valid until " + new Date(expiresAt).toISOString())
    return token
  } catch (error) {
    console.log("Folia lemon: login failed " + String(error))
    return null
  }
}

/** Connection test: a successful login proves the v1 API + credentials. */
export async function lemonPing(config: LemonConfig): Promise<boolean> {
  return (await lemonToken(config)) != null
}

/**
 * Long-lived fallback stream URL. Verified on the real server: /api/play/local accepts `?token=`
 * in the query string, so AVPlayer needs no custom headers. `access_token` / `t` / `_t` do NOT
 * work. Normally `lemonPlayUrl()` supplies a short-lived HMAC `ticket` instead; this fallback is
 * synchronous (used while hydrating cached rows) and never persisted.
 */
export function lemonFallbackStreamUrl(config: LemonConfig, filePath: string): string {
  const token = authByServer[key(config)]?.token ?? ""
  return config.serverUrl + "/api/play/local?path=" + encodeURIComponent(filePath)
    + "&token=" + encodeURIComponent(token)
}

/** Embedded cover art. `?token=` works here too (verified: 200 image/jpeg). */
export function lemonCoverUrl(config: LemonConfig, filePath: string): string {
  const token = authByServer[key(config)]?.token ?? ""
  if (!filePath || !token) return ""
  return config.serverUrl + "/api/v1/tag/cover?path=" + encodeURIComponent(filePath)
    + "&token=" + encodeURIComponent(token)
}

/** Short-lived ticket cache, so replaying a song within the ticket TTL needs no extra request. */
type Ticket = { url: string; expiresAt: number }
const ticketByTrack: Record<string, Ticket> = {}

/**
 * Resolve the real playback URL for one track: POST /api/v1/play/url with a trackId returns
 * `/api/play/local?trackId=<uuid>&ticket=<HMAC>` (2h by default). Falls back to the long-lived
 * token URL if the ticket endpoint is unavailable.
 */
export async function lemonPlayUrl(config: LemonConfig, trackId: string, filePath: string): Promise<string> {
  const ck = key(config) + "|" + trackId
  const cached = ticketByTrack[ck]
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.url
  const data = await lemonFetch(config, "/api/v1/play/url", {
    method: "POST",
    body: { trackId },
  })
  if (typeof data?.url !== "string" || !data.url) {
    return lemonFallbackStreamUrl(config, filePath)
  }
  const url = /^https?:\/\//i.test(data.url) ? data.url : config.serverUrl + data.url
  ticketByTrack[ck] = { url, expiresAt: Date.now() + 2 * 60 * 60 * 1000 - 60_000 }
  return url
}

export type LemonLibraryStatus = { total: number; revision: number }

/** Index metadata: authoritative track count + a revision used for cheap incremental checks. */
export async function lemonLibraryStatus(config: LemonConfig): Promise<LemonLibraryStatus> {
  const data = await lemonFetch(config, "/api/v1/library/scan-status")
  const total = Number(data?.scan?.trackCount ?? 0)
  const revision = Number(data?.revision ?? 0)
  return {
    total: Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0,
    revision: Number.isFinite(revision) ? Math.trunc(revision) : 0,
  }
}

const PAGE_SIZE = 50 // server clamps to 50 regardless of the requested pageSize

function rowToTrack(config: LemonConfig, row: any): LemonTrack | null {
  const trackId = String(row?.trackId ?? row?.id ?? "")
  if (!trackId) return null
  const filePath = String(row?.filePath ?? "")
  const duration = Number(row?.duration)
  return {
    id: trackId,
    title: String(row?.title ?? row?.parsedTitle ?? row?.fileName ?? ""),
    artist: String(row?.artist ?? row?.parsedArtist ?? ""),
    album: String(row?.album ?? ""),
    artwork: lemonCoverUrl(config, filePath),
    duration: Number.isFinite(duration) && duration > 0 ? Math.trunc(duration) : 0,
    streamUrl: lemonFallbackStreamUrl(config, filePath),
    coverArtId: "",
    albumId: String(row?.album ?? ""),
    artistId: String(row?.artist ?? ""),
    filePath,
    // The library index row carries the LRC text Lemon parsed at scan time. Keep it so the
    // Subsonic mirror can serve getLyrics without a fragile name-based lookup.
    ...(typeof row?.lyric === "string" && row.lyric.trim() ? { lyric: row.lyric } : {}),
  }
}

async function fetchTrackPage(config: LemonConfig, page: number): Promise<any[]> {
  const data = await lemonFetch(config, `/api/v1/library/tracks?page=${page}&limit=${PAGE_SIZE}`)
  return Array.isArray(data?.data) ? data.data : []
}

/** Minimal promise-pool: Lemon's index is fast, a small pool keeps full scan near one second. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
    for (;;) {
      const i = cursor++
      if (i >= items.length) return
      results[i] = await fn(items[i])
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * Enumerate the whole indexed library. Each page is a read against Lemon's SQLite index, so the
 * entire 1702-song catalogue arrives in ~6s sequentially, often ~1s with the small page pool.
 */
export async function lemonFetchAllTracks(config: LemonConfig): Promise<{
  tracks: LemonTrack[]
  status: LemonLibraryStatus
}> {
  const status = await lemonLibraryStatus(config)
  const pages = Math.max(1, Math.ceil(status.total / PAGE_SIZE))
  const pageNumbers = Array.from({ length: pages }, (_unused, i) => i + 1)
  const pageRows = await mapLimit(pageNumbers, 6, (page) => fetchTrackPage(config, page))
  const tracks: LemonTrack[] = []
  const seen = new Set<string>()
  for (const rows of pageRows) {
    for (const row of rows) {
      const track = rowToTrack(config, row)
      if (track == null || seen.has(track.id)) continue
      seen.add(track.id)
      tracks.push(track)
    }
  }
  console.log("Folia lemon: library index built " + tracks.length + " tracks from " + pages + " pages (total=" + status.total + ", revision=" + status.revision + ")")
  return { tracks, status }
}

/** Resolve one trackId into a playable row (playById fallback for a row not in the cache). */
export async function lemonFetchTrackById(config: LemonConfig, trackId: string): Promise<LemonTrack | null> {
  if (!trackId) return null
  const data = await lemonFetch(config, "/api/v1/library/tracks/" + encodeURIComponent(trackId))
  return rowToTrack(config, data?.data)
}

/**
 * Resolve LRC lyrics for a Lemon track. Verified against lemon-muisc's server source:
 *
 *   - `POST /api/tag/read { filePath }` -> `{ ok, data: meta }`, and `meta.lyric` is the LRC text
 *     Lemon extracted from the embedded USLT/lyrics tag or a sidecar `.lrc`. This is the ONLY
 *     reliable source for local-library songs — `readMetaLite` (used by the index) always emits
 *     `lyric: ''`, and `POST /api/play/lyric` explicitly returns empty for `source === 'local'`
 *     and ignores `name`/`singer` entirely (it only echoes a supplied `lyric`, or resolves
 *     ONLINE songs by songId + a non-local source).
 *
 * Priority:
 *   1. `cachedLyric` — the library index already carried a non-empty lyric (rare, but use it).
 *   2. `filePath` — call `/api/tag/read` and read `data.lyric`. This is the "try to fetch when not
 *      cached" path the app mirror needs.
 *   3. nothing usable -> null, so the caller can leave lyrics empty instead of showing junk.
 *
 * We deliberately do NOT send `{ name, singer, source: 'local' }` to `/api/play/lyric`: that is
 * the exact request the old (broken) implementation used and it always came back empty.
 */
export async function lemonLyric(
  config: LemonConfig,
  cachedLyric?: string,
  filePath?: string,
): Promise<string | null> {
  const pick = (raw: unknown): string | null =>
    typeof raw === "string" && raw.trim() ? raw : null

  // 1. Already in the library index — no network needed.
  const cached = pick(cachedLyric)
  if (cached) return cached

  // 2. Fetch from the file itself (embedded tag / sidecar .lrc) via Lemon's tag reader.
  const path = (filePath || "").trim()
  if (!path) return null
  const data = await lemonFetch(config, "/api/v1/tag/read", {
    method: "POST",
    body: { filePath: path },
    timeout: 60,
  })
  return pick(data?.data?.lyric)
}
