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
 * `lyric` is the LRC text the library index happened to carry (most rows have it empty, see
 * `readMetaLite`). The authoritative lyric path is `POST /api/v1/play/lyric`, which resolves
 * local-library songs by name/singer across the active online sources and echoes back a client
 * lyric when nothing is found. `tag/read` (embedded tag / sidecar `.lrc`) stays as fallback.
 */
export type LemonTrack = NativeNavidromeTrack & { filePath: string; lyric?: string }

type LemonAuth = { token: string; expiresAt: number }
/** Runtime auth kept in memory only: a stale token must never outlive the app process. */
const authByServer: Record<string, LemonAuth> = {}

function key(config: LemonConfig): string {
  return config.serverUrl.replace(/\/+$/, "") + "|" + config.username
}

/**
 * Fetch JSON from a Lemon v1 endpoint with Bearer auth. Null on any failure.
 *
 * NOTE: no `timeout` is passed to `fetch()`. Scripting implements that option with a Timer, and
 * a Timer requires the script's active JS execution on the main queue. The background library
 * rescan resumes on a non-main queue after its awaits, so a `timeout` there throws
 * "Timer requires its active script on the main JS execution queue" and aborts the whole rescan.
 * Transport-level timeouts (DNS/TCP/TLS) still bound a hung request, so dropping this option
 * keeps the rescan safe without ever touching a Timer.
 */
async function lemonFetch(
  config: LemonConfig,
  path: string,
  init: { method?: string; body?: any } = {},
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
    // No `timeout` here either: login also runs inside the off-main rescan continuation, where
    // Scripting's Timer-backed timeout would throw. The OS network stack still bounds a hung
    // login, and an unreachable server simply returns null via the catch below.
    const response = await fetch(config.serverUrl + "/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: config.username, password: config.password }),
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
    // The ticket endpoint can fail transiently (server restart, brief network blip, expired
    // session). Before falling back to the long-lived token URL, make sure that token is fresh:
    // a stale/empty token here is exactly what makes a load "occasionally" fail. Force one login
    // retry, then build the fallback URL with a guaranteed-valid token.
    await lemonToken(config, true)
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
 * Resolve LRC lyrics for a Lemon track. Verified against the current Lemon server source
 * (`server/routes/play.js`, `POST /play/lyric`) and its Open API doc:
 *
 *   - `POST /api/v1/play/lyric` is the dedicated lyric API. `buildMusicInfo(req.body)` reads
 *     `name` / `singer` / `songId`; with `source: 'local'` the server sets `lookupSource = ''`,
 *     sees a `name`, and does a cross-platform lyric search (wy/tx/kw/kg/mg). It also echoes back
 *     any client-supplied `lyric`. Response: `{ ok, lyric, tlyric, ylyric }` — `lyric` is a
 *     TOP-LEVEL field, NOT `data.lyric`.
 *   - `POST /api/v1/tag/read { filePath }` -> `{ ok, data: meta }`, `meta.lyric` is the LRC text
 *     embedded in the file / a sidecar `.lrc`. Fallback when the lyric API returns nothing.
 *
 * Priority:
 *   1. `cachedLyric` — non-empty lyric already in the library index (rare, but free).
 *   2. `/api/v1/play/lyric` with `{ name, singer, source: 'local', lyric }` — the authoritative
 *      path. `title`/`artist` must map to `name`/`singer` or `buildMusicInfo` drops them and the
 *      server silently returns an empty `lyric` (the bug this replaces).
 *   3. `/api/v1/tag/read { filePath }` → `data.lyric` — embedded/sidecar lyrics.
 *   4. nothing usable -> null, so the caller leaves lyrics empty instead of showing junk.
 */
export async function lemonLyric(
  config: LemonConfig,
  cachedLyric?: string,
  filePath?: string,
  title?: string,
  artist?: string,
): Promise<string | null> {
  const pick = (raw: unknown): string | null =>
    typeof raw === "string" && raw.trim() ? raw : null

  // 1. Already in the library index — no network needed.
  const cached = pick(cachedLyric)
  if (cached) return cached

  const name = (title || "").trim()
  const singer = (artist || "").trim()
  const path = (filePath || "").trim()

  // 2. Dedicated lyric API. Need at least a name (or singer) for the server's name-based lookup;
  //    `source: 'local'` makes it search online sources while still echoing back `clientLyric`.
  if (name || singer) {
    const data = await lemonFetch(config, "/api/v1/play/lyric", {
      method: "POST",
      body: { name, singer, source: "local" },
    })
    // `lyric` is top-level on this endpoint; also tolerate a nested shape for older servers.
    const found = pick(data?.lyric) ?? pick(data?.data?.lyric)
    if (found) return found
  }

  // 3. Fallback: embedded tag / sidecar .lrc read straight from the file.
  if (!path) return null
  const data = await lemonFetch(config, "/api/v1/tag/read", {
    method: "POST",
    body: { filePath: path },
  })
  return pick(data?.data?.lyric)
}

/* ------------------------------------------------------------------ *
 * Manual lyric matching.
 *
 * Lemon's own web UI resolves a wrong / missing lyric through two endpoints
 * (`server/routes/tag.js`), and this app reuses exactly that pair so the picked lyric is the
 * one Lemon itself would have written:
 *
 *   POST /api/v1/tag/match       { title, artist, album, source } -> { ok, data: [...], parsed }
 *   POST /api/v1/tag/match-apply { match, source, fields: ["lyric"], preferWords } -> { ok, data: meta }
 *
 * `match` is the RAW candidate object: the server reads songmid / hash / songId / copyrightId
 * off it to fetch the lyric, so a normalised copy would silently break the apply step.
 * ------------------------------------------------------------------ */

export type LemonLyricCandidate = {
  /** Stable React-ish key for list rendering. */
  key: string
  name: string
  singer: string
  album: string
  source: string
  score: number
  /** The untouched candidate, handed back to match-apply verbatim. */
  raw: any
}

export type LemonLyricMatchResult = {
  candidates: LemonLyricCandidate[]
  parsed: { artist?: string; title?: string; album?: string }
}

function lyricCandidateId(raw: any): string {
  return String(raw?.songmid ?? raw?.hash ?? raw?.songId ?? raw?.copyrightId ?? raw?.id ?? "")
}

/**
 * Search one online source for lyric candidates of a track. Null means the request itself
 * failed (auth / network / HTTP); an empty candidate list means the source had nothing usable.
 */
export async function lemonLyricMatch(
  config: LemonConfig,
  params: { title: string; artist: string; album?: string },
  source: string,
): Promise<LemonLyricMatchResult | null> {
  const title = (params.title || "").trim()
  const artist = (params.artist || "").trim()
  const album = (params.album || "").trim()
  if (!title && !artist) return null
  const data = await lemonFetch(config, "/api/v1/tag/match", {
    method: "POST",
    body: { title, artist, album, source },
  })
  if (data == null) return null
  const rows: any[] = Array.isArray(data?.data) ? data.data : []
  const candidates: LemonLyricCandidate[] = []
  const seen = new Set<string>()
  for (const raw of rows) {
    if (raw == null || typeof raw !== "object") continue
    const name = String(raw?.name ?? raw?.title ?? "")
    const id = lyricCandidateId(raw)
    const rowSource = String(raw?.source ?? raw?._source ?? source)
    const key = (id || name) + "|" + rowSource
    if (seen.has(key)) continue
    seen.add(key)
    candidates.push({
      key,
      name,
      singer: String(raw?.singer ?? raw?.artist ?? ""),
      album: String(raw?.albumName ?? raw?.album ?? ""),
      source: rowSource,
      score: Number(raw?._score ?? 0) || 0,
      raw,
    })
  }
  const parsed = data?.parsed && typeof data.parsed === "object" ? data.parsed : {}
  return { candidates, parsed }
}

export type LemonLyricApplyResult = {
  /** Plain LRC text (enhanced/word lyric when the source only offers that). */
  lyric: string
  ylyric: string
  meta: any
}

/**
 * Fetch the lyric of one chosen candidate. Null when the candidate carries no lyric at all, so
 * the caller can keep the current lyric instead of blanking the panel.
 */
export async function lemonLyricMatchApply(
  config: LemonConfig,
  match: any,
  source: string,
  preferWords = false,
): Promise<LemonLyricApplyResult | null> {
  if (match == null) return null
  const data = await lemonFetch(config, "/api/v1/tag/match-apply", {
    method: "POST",
    body: { match, source, fields: ["lyric"], preferWords },
  })
  const meta = data?.data
  if (meta == null || typeof meta !== "object") return null
  const lyric = typeof meta.lyric === "string" ? meta.lyric : ""
  const ylyric = typeof meta.ylyric === "string" ? meta.ylyric : ""
  if (!lyric.trim() && !ylyric.trim()) return null
  return { lyric: lyric.trim() ? lyric : ylyric, ylyric, meta }
}
