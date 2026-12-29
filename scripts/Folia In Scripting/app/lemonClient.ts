/**
 * Native Lemon Music (柠檬音乐) client — its built-in OpenSubsonic (1.16.1) API.
 *
 * Lemon exposes standard `/rest/*` endpoints (search3 / getSong / stream / getCoverArt /
 * getLyricsBySongId / getScanStatus ...). The song id there is its stable library `trackId`
 * UUID — the exact same identity the cache and native queue use. Do NOT translate a cached
 * library into fake Subsonic JSON: that layer re-created ids (and album ids) and broke the
 * audio cache whenever its mapping changed. Everything catalogue-shaped goes to `/rest`; only
 * Lemon's own additions with no OpenSubsonic equivalent (manual lyric match) use `/api/v1`.
 */
import { withScheme } from "../shared/storage"
import type { Settings } from "../shared/types"
import {
  getStreamUrl,
  mirrorFetchJson,
  mirrorCoverArtUrl,
  toTrack as subsonicSongToTrack,
  type NativeNavidromeTrack,
} from "./navidromeClient"

export type LemonConfig = {
  serverUrl: string
  username: string
  password: string
  authMode: "password"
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
  return { serverUrl, username, password, authMode: "password" }
}

/**
 * A playable Lemon row. `filePath` is retained for display only; stream/cover URLs come from
 * the OpenSubsonic song id (`id`) and `coverArtId` (which Lemon sets to the same song id).
 */
export type LemonTrack = NativeNavidromeTrack & { filePath: string; lyric?: string }

type LemonAuth = { token: string; expiresAt: number }
/**
 * Runtime auth kept in memory only: a stale token must never outlive the app process.
 *
 * Only the manual lyric-match pair (`/api/v1/tag/match` + `match-apply`) and the online lyric
 * fallback still need Lemon's Bearer API. Everything catalogue/playback-shaped uses OpenSubsonic
 * `/rest/*` with `u`+`p` and never touches this token.
 */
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

/** 调用柠檬音乐 v1 API 删除曲库文件（用于搜索结果「移除」的危险操作）。 */
export async function lemonDeleteLibraryFiles(config: LemonConfig, filePaths: string[]): Promise<boolean> {
    const paths = filePaths.map((path) => String(path || "")).filter(Boolean)
    if (!paths.length) return false
    const result = await lemonFetch(config, "/api/v1/library/delete-files", {
        method: "POST",
        body: { filePaths: paths },
    })
    return result != null
}

/** A valid Bearer token, logging in (or refreshing) when needed. */

/**
 * 触发柠檬音乐服务端的云端下载：把 Subsonic search3 返回的在线歌曲扩展字段还原为
 * 柠檬主体 downloadTasks 的任务对象，交给柠檬自己的在线音源在服务端拉流入库。
 */
export async function lemonAddCloudDownloadTask(config: LemonConfig, song: Record<string, unknown>, selectedQuality?: string): Promise<unknown> {
    const str = (key: string): string => String(song[key] ?? "").trim()
    let source = str("source")
    let songId = str("songId")
    // 柠檬服务端未输出扩展字段时，从 Subsonic 在线歌曲的 `path`（online/<source>:<songId>）
    // 或 `ol-<base64url(source:songId)>` id 还原真实平台与歌曲 id。
    if (!source || !songId) {
        let key = str("path")
        if (key.startsWith("online/")) key = key.slice("online/".length)
        else {
            const id = str("id")
            if (id.startsWith("ol-")) {
                try {
                    const b64 = id.slice(3).replace(/-/g, "+").replace(/_/g, "/")
                    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4)
                    key = Data.fromBase64String(padded)?.toDecodedString("utf8") || ""
                } catch {}
            }
        }
        const colon = key.indexOf(":")
        if (colon > 0) {
            if (!source) source = key.slice(0, colon)
            if (!songId) songId = key.slice(colon + 1)
        }
    }
    if (!source || source === "local" || !songId) {
        // 本地库歌曲没有 source / songId（已存在于柠檬云端音乐库，无需云端下载）。
        const id = str("id")
        if (!id.startsWith("ol-")) return { ok: true, skipped: "local" }
        // 在线歌曲但无法从 Subsonic child 还原时，直接用柠檬自己的 /api/v1/search 取原始音源条目。
        const keyword = str("title") || str("name")
        const artist = str("artist") || str("singer")
        console.log("Folia lemon: cloud download fallback search " + keyword + " id=" + id + " path=" + str("path"))
        let found: Record<string, unknown> | null = null
        for (const candidateSource of ["wy", "kg", "kw", "tx", "mg"]) {
            try {
                const res = await lemonFetch(config, `/api/v1/search?keyword=${encodeURIComponent(keyword)}&source=${candidateSource}&limit=30`)
                const list = Array.isArray(res?.data?.list) ? res.data.list : []
                found = list.find((item: any) => {
                    if (String(item?.name || item?.title || "").trim() !== keyword.trim()) return false
                    if (artist && String(item?.singer || item?.artist || "").trim() !== artist.trim()) return false
                    return true
                }) || null
                if (found) break
            } catch {}
        }
        if (!found) throw new Error("未能在柠檬在线音源中找到该歌曲，无法发起云端下载")
        return lemonAddCloudDownloadTask(config, { ...found, title: keyword, artist, album: str("album") }, selectedQuality)
    }
    let types = Array.isArray(song.types) ? song.types : []
    if (!types.length) {
        const suffix = str("suffix")
        const bitRate = Number(song.bitRate) || 0
        const q = suffix === "flac" ? "flac" : (bitRate >= 300 || suffix === "mp3" ? "320k" : "128k")
        const size = Number(song.size) || 0
        types = [{ type: q, format: suffix || "mp3", ...(size > 0 ? { size: (size / 1048576).toFixed(1) + "MB" } : {}) }]
    }
    const qualitys = Array.isArray(song.qualitys)
        ? song.qualitys.map(String)
        : types.map((item: any) => String(item?.type || "")).filter(Boolean)
    const preferred = selectedQuality || (qualitys.includes("flac") ? "flac" : (qualitys.includes("320k") ? "320k" : (qualitys[0] || "320k")))
    const img = str("img") || str("picUrl") || (str("coverArt") ? mirrorCoverArtUrl(config, str("coverArt")) : "")
    const task = {
        name: str("title") || "未命名",
        singer: str("artist") || "未知歌手",
        source,
        album: str("album"),
        albumArtist: str("albumArtist") || str("artist"),
        year: str("year"),
        genre: str("genre"),
        comment: str("comment"),
        desc: str("desc"),
        publishTime: str("publishTime"),
        interval: str("interval"),
        quality: preferred,
        songId,
        hash: str("hash"),
        songmid: str("songmid"),
        strMediaMid: str("strMediaMid"),
        copyrightId: str("copyrightId"),
        albumAudioId: str("albumAudioId"),
        duration: str("duration"),
        musicId: str("musicId"),
        rid: str("rid"),
        dcTargetId: str("dcTargetId"),
        albumId: str("rawAlbumId") || str("albumMid") || str("albummid"),
        albumMid: str("albumMid") || str("rawAlbumId"),
        albummid: str("albummid") || str("albumMid") || str("rawAlbumId"),
        id: songId,
        img,
        picUrl: str("picUrl") || img,
        types,
        qualitys,
        qualityPolicy: "none",
        qualityFloor: "",
        preferredQuality: preferred,
        autoCascade: false,
        deferExistAsk: false,
        batchId: "",
        listName: "",
        replacePath: "",
        forceOverwrite: false,
    }
    const result = await lemonFetch(config, "/api/v1/download/add", {
        method: "POST",
        body: { tasks: [task] },
    })
    if (!result || (result as any).error) {
        throw new Error((result as any)?.error || "柠檬云端下载请求失败")
    }
    return result
}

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

/** Connection test: OpenSubsonic ping (uses the same u+p auth as every /rest call). */
export async function lemonPing(config: LemonConfig): Promise<boolean> {
  return (await mirrorFetchJson(config, "ping")) != null
}

/** OpenSubsonic `/rest/stream` URL for a stable song id. Replayable, so cached rows hydrate offline. */
export function lemonFallbackStreamUrl(config: LemonConfig, trackId: string): string {
  return trackId ? getStreamUrl(config, trackId) : ""
}

/**
 * Cover path for a Lemon song. Lemon uses the song id as the coverArt id for local tracks.
 *
 * Deliberately the app's OWN mirror path, not a backend URL: OpenSubsonic `u`+`p` auth puts the
 * account password in the query string, and this value is persisted (library cache, queue
 * snapshot, playback state) and used as the cover cache identity. The local mirror re-signs every
 * request from live settings, so nothing credential-bearing is ever written to storage.
 */
export function lemonCoverUrl(_config: LemonConfig, coverArtId: string, size = 600): string {
  if (!coverArtId) return ""
  return "/api/mirror/rest/getCoverArt?id=" + encodeURIComponent(coverArtId) + "&size=" + size
}

/** Playback URL. The OpenSubsonic stream endpoint takes the stable song id directly. */
export async function lemonPlayUrl(config: LemonConfig, trackId: string, _filePath?: string): Promise<string> {
  return getStreamUrl(config, trackId)
}

export type LemonLibraryStatus = { total: number; revision: number }

/** Standard getScanStatus: authoritative track count + last scan timestamp as the revision. */
export async function lemonLibraryStatus(config: LemonConfig): Promise<LemonLibraryStatus> {
  const root = await mirrorFetchJson(config, "getScanStatus")
  const total = Number(root?.scanStatus?.count ?? 0)
  // Lemon returns lastScan as an ISO timestamp (OpenSubsonic), not a number.
  const rawLast = root?.scanStatus?.lastScan
  const lastScan = typeof rawLast === "string" ? Date.parse(rawLast) : Number(rawLast ?? 0)
  const totalSafe = Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0
  const lastSafe = Number.isFinite(lastScan) && lastScan > 0 ? Math.trunc(lastScan) : 0
  return {
    total: totalSafe,
    revision: lastSafe > 0 ? lastSafe + totalSafe : totalSafe,
  }
}

const PAGE_SIZE = 1000 // Lemon's searchLibrary clamps songCount to 1000

function songToTrack(config: LemonConfig, song: any): LemonTrack | null {
  const base = subsonicSongToTrack(config, song)
  if (base == null) return null
  const filePath = String(song?.path ?? "")
  return {
    ...base,
    // Never persist a backend URL carrying u/p auth: the mirror path is credential-free.
    artwork: lemonCoverUrl(config, base.coverArtId || base.id),
    filePath,
    ...(typeof song?.lyric === "string" && song.lyric.trim() ? { lyric: song.lyric } : {}),
  }
}

async function fetchSearchSongPage(config: LemonConfig, offset: number): Promise<any[]> {
  const root = await mirrorFetchJson(config, "search3", {
    query: "",
    songCount: PAGE_SIZE,
    songOffset: offset,
    albumCount: 0,
    albumOffset: 0,
    artistCount: 0,
    artistOffset: 0,
  })
  return Array.isArray(root?.searchResult3?.song) ? root.searchResult3.song : []
}

/**
 * Enumerate the whole library through OpenSubsonic search3. Per the OpenSubsonic spec an empty
 * query returns every local song; Lemon serves it from its SQLite index, so this is the same fast
 * read without the old v1 translation layer.
 */
export async function lemonFetchAllTracks(config: LemonConfig): Promise<{
  tracks: LemonTrack[]
  status: LemonLibraryStatus
}> {
  const status = await lemonLibraryStatus(config)
  const tracks: LemonTrack[] = []
  const seen = new Set<string>()
  let offset = 0
  let pages = 0
  for (let guard = 0; guard < 1000; guard++) {
    const songs = await fetchSearchSongPage(config, offset)
    if (songs.length === 0) break
    pages += 1
    let added = 0
    for (const song of songs) {
      const track = songToTrack(config, song)
      if (track == null || seen.has(track.id)) continue
      seen.add(track.id)
      tracks.push(track)
      added += 1
    }
    if (added === 0) break
    offset += songs.length
  }
  console.log("Folia lemon: OpenSubsonic search3 indexed " + tracks.length + " tracks from " + pages + " pages (total=" + status.total + ", revision=" + status.revision + ")")
  return { tracks, status }
}

/** Resolve one trackId into a playable row (playById fallback for a row not in the cache). */
export async function lemonFetchTrackById(config: LemonConfig, trackId: string): Promise<LemonTrack | null> {
  if (!trackId) return null
  const root = await mirrorFetchJson(config, "getSong", { id: trackId })
  return root?.song ? songToTrack(config, root.song) : null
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
 *   1. `cachedLyric` — non-empty lyric already carried by the caller.
 *   2. Standard OpenSubsonic `getLyrics` with `{ artist, title }`.
 *   3. Lemon's `/api/v1/play/lyric` online lookup by `{ name, singer, source: 'local' }`.
 *   4. `/api/v1/tag/read { filePath }` → `data.lyric` — embedded/sidecar lyrics.
 *   5. nothing usable -> null, so the caller leaves lyrics empty instead of showing junk.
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

  // 2. Standard OpenSubsonic lyric lookup.
  if (name || singer) {
    const root = await mirrorFetchJson(config, "getLyrics", { artist: singer, title: name })
    const found = pick(root?.lyrics?.value)
    if (found) return found
  }

  // 3. Lemon's online lyric API. Need at least a name (or singer) for the server's name-based lookup;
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

  // 4. Fallback: embedded tag / sidecar .lrc read straight from the file.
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
