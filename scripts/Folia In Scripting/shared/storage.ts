/**
 * Shared Storage keys and persistence helpers.
 * The playback snapshot and cover are written with `{ shared: true }` so the widget
 * extension can read them; settings stay private to the main script.
 */
import {
  type ArtworkInfo,
  type CacheUsage,
  type PendingCommand,
  type PlaybackState,
  type QueueSnapshot,
  type ResumeSnapshot,
  type Settings,
  type TransportAction,
} from "./types"
import { DEFAULT_WEB_PREFERENCES, normalizeWebPreferences } from "./webPreferences"

/** Playback snapshot is shared so the widget extension can read it. */
export const KEY_PLAYBACK = "folia.playback"
/** Cached cover art (file + extracted accent), shared with the widget. */
export const KEY_ARTWORK = "folia.artwork"
/** ScriptSession id published by the main app for widget intents. */
export const KEY_SESSION = "folia.session"
/** A widget command queued while the player script was not running. */
export const KEY_PENDING_ACTION = "folia.pendingAction"
/**
 * Boot-time playback resume record. Private to the app (the widget only reads the display-only
 * `KEY_PLAYBACK` snapshot); resume needs the song identity + source, which must not leak into a
 * widget that cannot resolve a queue.
 */
export const KEY_RESUME = "folia.resume"
const KEY_SETTINGS = "folia.settings"

const ARTWORK_FILE_NAME = "folia-artwork.jpg"
/** Pre-blurred copy of the cover, used as the widget's frosted backdrop. */
const ARTWORK_BLUR_FILE_NAME = "folia-artwork-blur.jpg"

/** Same path in the app and in the extensions: the app group is the only shared place. */
export function artworkPath(): string {
  return FileManager.appGroupDocumentsDirectory + "/" + ARTWORK_FILE_NAME
}

/**
 * Blurred backdrop path.
 *
 * The blur is baked here rather than applied with `blur()` inside the widget: a widget view
 * with a blur modifier renders unreliably (it either ignores the effect or paints over its
 * siblings), while a plain bitmap always draws.
 */
export function artworkBlurPath(): string {
  return FileManager.appGroupDocumentsDirectory + "/" + ARTWORK_BLUR_FILE_NAME
}

export function readArtwork(): ArtworkInfo | null {
  const raw = Storage.get<ArtworkInfo>(KEY_ARTWORK, { shared: true })
  if (raw == null || typeof raw !== "object" || typeof raw.filePath !== "string") return null
  return raw
}

export function writeArtwork(info: ArtworkInfo | null): void {
  if (info == null) {
    Storage.remove(KEY_ARTWORK, { shared: true })
    return
  }
  Storage.set(KEY_ARTWORK, info, { shared: true })
}

/** True when the cached file still exists, so the widget does not render a blank frame. */
export function artworkExists(): boolean {
  try {
    return FileManager.existsSync(artworkPath())
  } catch (error) {
    return false
  }
}

/** The blurred backdrop is only written together with the cover; guard it the same way. */
export function artworkBlurExists(): boolean {
  try {
    return FileManager.existsSync(artworkBlurPath())
  } catch (error) {
    return false
  }
}

function isTransportAction(value: unknown): value is TransportAction {
  return value === "toggle" || value === "next" || value === "prev"
}

/**
 * A queued widget command is only meaningful for a short window. Replaying a toggle or skip
 * hours later would fight the user's current playback (e.g. skip two songs on next launch),
 * so stale commands are dropped instead of silently executed.
 */
const MAX_PENDING_AGE_MS = 5 * 60 * 1000

/**
 * Queued widget commands, oldest first. Accepts the legacy single-action shape
 * (`{ action, at }`) so a pending command survives an upgrade.
 */
export function readPendingCommands(): PendingCommand[] {
  const raw = Storage.get<any>(KEY_PENDING_ACTION, { shared: true })
  if (raw == null || typeof raw !== "object") return []
  const list: any[] = Array.isArray(raw.actions) ? raw.actions : [raw]
  const commands: PendingCommand[] = []
  const now = Date.now()
  for (const item of list) {
    if (!isTransportAction(item?.action)) continue
    const at = Number.isFinite(item?.at) ? Number(item.at) : now
    if (now - at > MAX_PENDING_AGE_MS) continue
    commands.push({ action: item.action, at })
  }
  return commands
}

export function clearPendingCommands(): void {
  Storage.remove(KEY_PENDING_ACTION, { shared: true })
}

/**
 * Remember a command that arrived while the player was not running. Only the last few
 * are kept: they all land on the same page, so a long backlog is meaningless.
 */
export function enqueuePendingCommand(action: TransportAction): void {
  const commands = readPendingCommands()
  commands.push({ action, at: Date.now() })
  Storage.set(KEY_PENDING_ACTION, { actions: commands.slice(-4) }, { shared: true })
}

export const DEFAULT_SETTINGS: Settings = {
  url: "",
  keepAwake: true,
  edgeToEdge: true,
  keepPortrait: false,
  nativePlayback: true,
  mixWithOthers: false,
  // Existing installs upgrade to the original Navidrome backend; lemon is strictly opt-in.
  musicLibraryType: "navidrome",
  navidromeEnabled: false,
  navidromeUrl: "",
  navidromeTls: false,
  navidromeUsername: "",
  navidromePassword: "",
  lemonEnabled: false,
  lemonUrl: "",
  lemonTls: false,
  lemonUsername: "",
  lemonPassword: "",
  mediaCacheEnabled: true,
  mediaCacheLimitGb: 0,
  web: { ...DEFAULT_WEB_PREFERENCES },
}

export function loadSettings(): Settings {
  // A Storage read can fail on a locked/full container. Fall back to defaults instead of
  // throwing out of RootView's initialiser (that would kill the app before any UI appears).
  let raw: Partial<Settings> | null = null
  try {
    raw = Storage.get<Partial<Settings>>(KEY_SETTINGS)
  } catch (error) {
    console.log("Folia settings: load failed " + String(error))
  }
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SETTINGS }
  return {
    url: typeof raw.url === "string" ? raw.url : DEFAULT_SETTINGS.url,
    keepAwake: typeof raw.keepAwake === "boolean" ? raw.keepAwake : DEFAULT_SETTINGS.keepAwake,
    edgeToEdge: typeof raw.edgeToEdge === "boolean" ? raw.edgeToEdge : DEFAULT_SETTINGS.edgeToEdge,
    keepPortrait:
      typeof raw.keepPortrait === "boolean" ? raw.keepPortrait : DEFAULT_SETTINGS.keepPortrait,
    // Native playback is now always on; the settings toggle was removed. Ignore any
    // stale stored `false` so existing installs are upgraded to the native route.
    nativePlayback: true,
    mixWithOthers:
      typeof raw.mixWithOthers === "boolean" ? raw.mixWithOthers : DEFAULT_SETTINGS.mixWithOthers,
    musicLibraryType:
      raw.musicLibraryType === "lemon" ? "lemon" : "navidrome",
    navidromeEnabled:
      typeof raw.navidromeEnabled === "boolean" ? raw.navidromeEnabled : DEFAULT_SETTINGS.navidromeEnabled,
    navidromeUrl: typeof raw.navidromeUrl === "string" ? raw.navidromeUrl : DEFAULT_SETTINGS.navidromeUrl,
    // Older configs embedded the scheme in navidromeUrl. Infer the toggle so those installs keep
    // working; new configs store a scheme-less host and rely on this flag.
    navidromeTls:
      typeof raw.navidromeTls === "boolean"
        ? raw.navidromeTls
        : /^https:\/\//i.test(typeof raw.navidromeUrl === "string" ? raw.navidromeUrl : ""),
    navidromeUsername:
      typeof raw.navidromeUsername === "string" ? raw.navidromeUsername : DEFAULT_SETTINGS.navidromeUsername,
    navidromePassword:
      typeof raw.navidromePassword === "string" ? raw.navidromePassword : DEFAULT_SETTINGS.navidromePassword,
    lemonEnabled:
      typeof raw.lemonEnabled === "boolean" ? raw.lemonEnabled : DEFAULT_SETTINGS.lemonEnabled,
    lemonUrl: typeof raw.lemonUrl === "string" ? raw.lemonUrl : DEFAULT_SETTINGS.lemonUrl,
    lemonTls:
      typeof raw.lemonTls === "boolean"
        ? raw.lemonTls
        : /^https:\/\//i.test(typeof raw.lemonUrl === "string" ? raw.lemonUrl : ""),
    lemonUsername:
      typeof raw.lemonUsername === "string" ? raw.lemonUsername : DEFAULT_SETTINGS.lemonUsername,
    lemonPassword:
      typeof raw.lemonPassword === "string" ? raw.lemonPassword : DEFAULT_SETTINGS.lemonPassword,
    mediaCacheEnabled:
      typeof raw.mediaCacheEnabled === "boolean" ? raw.mediaCacheEnabled : DEFAULT_SETTINGS.mediaCacheEnabled,
    mediaCacheLimitGb:
      typeof raw.mediaCacheLimitGb === "number" && Number.isFinite(raw.mediaCacheLimitGb) && raw.mediaCacheLimitGb >= 0
        ? raw.mediaCacheLimitGb
        : DEFAULT_SETTINGS.mediaCacheLimitGb,
    web: normalizeWebPreferences(raw.web),
  }
}

export function saveSettings(settings: Settings): void {
  try {
    Storage.set(KEY_SETTINGS, settings)
  } catch (error) {
    // Called synchronously from every settings toggle; a Storage failure must show a log line
    // rather than escape the button action and terminate the script.
    console.log("Folia settings: save failed " + String(error))
  }
}

export function readPlayback(): PlaybackState | null {
  return Storage.get<PlaybackState>(KEY_PLAYBACK, { shared: true })
}

export function writePlayback(state: PlaybackState | null): void {
  if (state == null) {
    Storage.remove(KEY_PLAYBACK, { shared: true })
    return
  }
  Storage.set(KEY_PLAYBACK, state, { shared: true })
}

/* ------------------------------------------------------------------ *
 * Boot-time playback resume.
 *
 * The display snapshot above (KEY_PLAYBACK) is enough for the widget but not for resuming: it has
 * no song id and no library source, so the app could not decide which queue to restore from. This
 * record keeps that context plus a bounded position. Every read/write is defensive because a
 * torn Storage write or an old-schema record must never abort boot — the worst case is "start
 * fresh with no song restored", never a crash loop.
 * ------------------------------------------------------------------ */

/** A record older than a month is noise: silently resuming a song heard weeks ago is wrong. */
const MAX_RESUME_AGE_MS = 30 * 24 * 60 * 60 * 1000
/** Sanity ceiling when the saved duration is unknown (0), so a corrupt value cannot seek to Infinity. */
const MAX_RESUME_POSITION = 24 * 60 * 60

/** Validate/normalise an untrusted resume record. Returns null on any structural problem. */
export function normalizeResumeSnapshot(raw: any): ResumeSnapshot | null {
  if (!raw || typeof raw !== "object") return null
  const id = typeof raw.id === "string" ? raw.id.trim() : ""
  if (!id) return null
  const source = raw.source === "lemon" ? "lemon" : raw.source === "navidrome" ? "navidrome" : ""
  if (!source) return null
  const durationRaw = Number(raw.duration)
  const duration = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : 0
  const positionRaw = Number(raw.position)
  const position = Number.isFinite(positionRaw) && positionRaw > 0 ? positionRaw : 0
  const savedAtRaw = Number(raw.savedAt)
  // A clock jump or torn write can leave a timestamp far in the future; treat it as unknown so
  // the freshness check below still behaves sensibly.
  const savedAt = Number.isFinite(savedAtRaw) && savedAtRaw > 0 && savedAtRaw <= Date.now() + 60000
    ? savedAtRaw
    : Date.now()
  const str = (v: unknown): string => (typeof v === "string" ? v : "")
  const mode = raw.playMode
  return {
    id,
    source,
    title: str(raw.title),
    artist: str(raw.artist),
    album: str(raw.album),
    artwork: str(raw.artwork),
    position: duration > 0
      ? Math.min(position, duration)
      : Math.min(position, MAX_RESUME_POSITION),
    duration,
    playing: raw.playing === true,
    savedAt,
    ...(mode === "sequential" || mode === "shuffle" || mode === "repeatOne"
      ? { playMode: mode }
      : {}),
  }
}

export function readResumeSnapshot(): ResumeSnapshot | null {
  let raw: any = null
  try {
    raw = Storage.get<any>(KEY_RESUME)
  } catch (error) {
    console.log("Folia resume: read failed " + String(error))
    return null
  }
  const snapshot = normalizeResumeSnapshot(raw)
  if (snapshot == null) return null
  if (Date.now() - snapshot.savedAt > MAX_RESUME_AGE_MS) {
    clearResumeSnapshot()
    return null
  }
  return snapshot
}

/** Store one normalised record. Returns the record actually written, or null on failure. */
export function writeResumeSnapshot(raw: ResumeSnapshot | null): ResumeSnapshot | null {
  if (raw == null) {
    clearResumeSnapshot()
    return null
  }
  const snapshot = normalizeResumeSnapshot(raw)
  if (snapshot == null) return null
  try {
    Storage.set(KEY_RESUME, snapshot)
  } catch (error) {
    // Called from the 500 ms state tick; a full/locked container must not tear down playback.
    console.log("Folia resume: write failed " + String(error))
  }
  return snapshot
}

export function clearResumeSnapshot(): void {
  try {
    Storage.remove(KEY_RESUME)
  } catch (error) {
    console.log("Folia resume: clear failed " + String(error))
  }
}

const KEY_CACHE_USAGE = "folia.cacheUsage"

export const EMPTY_CACHE_USAGE: CacheUsage = {
  playlist: 0,
  lyrics: 0,
  cover: 0,
  media: 0,
  analysis: 0,
  volumeBalance: 0,
  mediaCount: 0,
}

/**
 * Legacy Storage-backed cache-usage snapshot. Kept only for backward compatibility with
 * older snapshots; the app now persists cache statistics to the JSON file managed by
 * app/cacheStats.ts (which rebuilds from disk on first launch after an upgrade).
 */
export function readCacheUsage(): CacheUsage {
  const raw = Storage.get<Partial<CacheUsage>>(KEY_CACHE_USAGE)
  if (!raw || typeof raw !== "object") return { ...EMPTY_CACHE_USAGE }
  const num = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0
  return {
    playlist: num(raw.playlist),
    lyrics: num(raw.lyrics),
    cover: num(raw.cover),
    media: num(raw.media),
    analysis: num(raw.analysis),
    volumeBalance: num(raw.volumeBalance),
    mediaCount: num(raw.mediaCount),
  }
}

/** Store a cache-usage snapshot pushed by the page. */
export function writeCacheUsage(raw: any): CacheUsage {
  const usage: CacheUsage = {
    playlist: Number.isFinite(raw?.playlist) ? Number(raw.playlist) : 0,
    lyrics: Number.isFinite(raw?.lyrics) ? Number(raw.lyrics) : 0,
    cover: Number.isFinite(raw?.cover) ? Number(raw.cover) : 0,
    media: Number.isFinite(raw?.media) ? Number(raw.media) : 0,
    analysis: Number.isFinite(raw?.analysis) ? Number(raw.analysis) : 0,
    volumeBalance: Number.isFinite(raw?.volumeBalance) ? Number(raw.volumeBalance) : 0,
    mediaCount: Number.isFinite(raw?.mediaCount) ? Number(raw.mediaCount) : 0,
  }
  Storage.set(KEY_CACHE_USAGE, usage)
  return usage
}

/**
 * Persisted full Navidrome library (app-owned, so it survives restarts and works offline).
 * Keyed by a fingerprint of the server/account so switching servers cannot leak one library
 * into another. Kept private (not `{ shared: true }`) — only the app reads the full catalogue.
 */
const KEY_NAVIDROME_LIBRARY = "folia.navidromeLibrary"
// v4: force a fresh full scan so we can confirm which source actually feeds the library.
// v3 shipped the four-way union (getAlbumList2 + getArtists + getRandomSongs(1000) + getStarred2)
// and additive-only refresh, but a device that already cached a 100-song v3 snapshot would keep
// reusing it forever (cache-first load + additive refresh never re-runs the union). Bumping the
// version discards that snapshot so the next launch performs a clean full scan. The full-scan
// log now reports each source's contribution (albums / fromAlbums / +random / +starred) so the
// real catalogue size can be verified rather than guessed.
export const NAVIDROME_LIBRARY_VERSION = 4

/** Minimal serialised form of one library track. URLs are rebuilt on load, never persisted. */
export type CachedLibraryTrack = {
  id: string
  title: string
  artist: string
  album: string
  artwork: string
  duration: number
  coverArtId: string
  albumId: string
  artistId: string
  /** Lemon only: original file path, needed for cover art and the stream fallback URL. */
  filePath?: string
  /**
   * Lemon only: LRC text Lemon extracted at scan time (embedded tag / sidecar .lrc).
   * Persisted so the Subsonic mirror can serve getLyrics offline without guessing by title.
   */
  lyric?: string
  /**
   * Wall-clock time (ms) when this track's audio was cached into the app-owned media cache,
   * or absent/0 when it is not cached. Persisted in the library JSON so the queue sheet can
   * show the "本地" badge from the catalogue snapshot alone — no per-open media_cache scan.
   * Must survive every incremental/full library refresh, and be cleared when the underlying
   * audio entry is deleted/cleared/pruned (see app/audioCacheFlag.ts).
   */
  audioCachedAt?: number
}

export type NavidromeLibraryCache = {
  version: number
  /** serverUrl + username; a mismatch invalidates the cache. */
  fingerprint: string
  /** Album id -> song count at last sync, used to detect adds/removes without re-fetching. */
  albums: Record<string, number>
  tracks: CachedLibraryTrack[]
  syncedAt: number
  /** Lemon only: library index revision; a match means no rescan is needed. */
  revision?: number
}

/** Validate/normalise an untrusted persisted snapshot. Returns null on any structural problem. */
export function normalizeNavidromeLibrary(raw: any): NavidromeLibraryCache | null {
  if (!raw || typeof raw !== "object") return null
  if (raw.version !== NAVIDROME_LIBRARY_VERSION) return null
  if (typeof raw.fingerprint !== "string" || typeof raw.syncedAt !== "number") return null
  if (!raw.albums || typeof raw.albums !== "object" || !Array.isArray(raw.tracks)) return null
  const albums: Record<string, number> = {}
  for (const key of Object.keys(raw.albums)) {
    const value = raw.albums[key]
    if (Number.isFinite(value) && value >= 0) albums[key] = Math.trunc(value)
  }
  const str = (v: unknown): string => (typeof v === "string" ? v : "")
  const tracks: CachedLibraryTrack[] = []
  const seen = new Set<string>()
  for (const t of raw.tracks) {
    if (!t || typeof t !== "object" || typeof t.id !== "string" || !t.id || seen.has(t.id)) continue
    seen.add(t.id)
    tracks.push({
      id: t.id,
      title: str(t.title),
      artist: str(t.artist),
      album: str(t.album),
      artwork: str(t.artwork),
      duration: Number.isFinite(t.duration) && t.duration >= 0 ? Math.trunc(t.duration) : 0,
      coverArtId: str(t.coverArtId),
      albumId: str(t.albumId),
      artistId: str(t.artistId),
      ...(typeof t.filePath === "string" ? { filePath: t.filePath } : {}),
      ...(typeof t.lyric === "string" && t.lyric.trim() ? { lyric: t.lyric } : {}),
      ...(Number.isFinite(t.audioCachedAt) && Number(t.audioCachedAt) > 0
        ? { audioCachedAt: Math.trunc(Number(t.audioCachedAt)) }
        : {}),
    })
  }
  return {
    version: NAVIDROME_LIBRARY_VERSION,
    fingerprint: raw.fingerprint,
    albums,
    tracks,
    syncedAt: raw.syncedAt,
    ...(Number.isFinite(raw.revision) ? { revision: Math.trunc(raw.revision) } : {}),
  }
}

export function readNavidromeLibrary(): NavidromeLibraryCache | null {
  return normalizeNavidromeLibrary(Storage.get<any>(KEY_NAVIDROME_LIBRARY))
}

export function writeNavidromeLibrary(cache: NavidromeLibraryCache): void {
  Storage.set(KEY_NAVIDROME_LIBRARY, cache)
}

export function clearNavidromeLibrary(): void {
  Storage.remove(KEY_NAVIDROME_LIBRARY)
}

/**
 * Persisted full Lemon Music library. Separate key from Navidrome so switching the library
 * type (or the account) can never leak one catalogue into the other. Reuses the same compact
 * track shape — URLs are rebuilt from the current config + a fresh token on every load.
 */
const KEY_LEMON_LIBRARY = "folia.lemonLibrary"
// v2: id 语义从 tag/scan 的文件路径改为 library 索引的 trackId (UUID)，并新增 filePath /
// revision 字段。旧 v1 快照必须废弃，否则会用错误的 id 去点播。
// v3: 新增 lyric 字段（library 索引解析出的 LRC）。旧 v2 快照没有歌词，必须重新扫描一次
// 才能把柠檬自带的歌词灌进缓存；否则 mirror 的 getLyrics 查不到词，Web 端一直显示空白。
export const LEMON_LIBRARY_VERSION = 3

export function readLemonLibrary(): NavidromeLibraryCache | null {
  const raw = Storage.get<any>(KEY_LEMON_LIBRARY)
  if (!raw || typeof raw !== "object") return null
  if (raw.version !== LEMON_LIBRARY_VERSION) return null
  if (typeof raw.fingerprint !== "string" || typeof raw.syncedAt !== "number") return null
  if (!raw.albums || typeof raw.albums !== "object" || !Array.isArray(raw.tracks)) return null
  const tracks: CachedLibraryTrack[] = []
  const seen = new Set<string>()
  const str = (v: unknown): string => (typeof v === "string" ? v : "")
  for (const t of raw.tracks) {
    if (!t || typeof t !== "object" || typeof t.id !== "string" || !t.id || seen.has(t.id)) continue
    seen.add(t.id)
    tracks.push({
      id: t.id,
      title: str(t.title),
      artist: str(t.artist),
      album: str(t.album),
      artwork: str(t.artwork),
      duration: Number.isFinite(t.duration) && t.duration >= 0 ? Math.trunc(t.duration) : 0,
      coverArtId: str(t.coverArtId),
      albumId: str(t.albumId),
      artistId: str(t.artistId),
      ...(typeof t.filePath === "string" ? { filePath: t.filePath } : {}),
      ...(typeof t.lyric === "string" && t.lyric.trim() ? { lyric: t.lyric } : {}),
      ...(Number.isFinite(t.audioCachedAt) && Number(t.audioCachedAt) > 0
        ? { audioCachedAt: Math.trunc(Number(t.audioCachedAt)) }
        : {}),
    })
  }
  return {
    version: LEMON_LIBRARY_VERSION,
    fingerprint: raw.fingerprint,
    albums: {},
    tracks,
    syncedAt: raw.syncedAt,
    ...(Number.isFinite(raw.revision) ? { revision: Math.trunc(raw.revision) } : {}),
  }
}

export function writeLemonLibrary(cache: NavidromeLibraryCache): void {
  Storage.set(KEY_LEMON_LIBRARY, cache)
}

export function clearLemonLibrary(): void {
  Storage.remove(KEY_LEMON_LIBRARY)
}

const KEY_QUEUE = "folia.queue"

/** Read the queue snapshot mirrored from Folia (shared so UI reads don't need the page). */
export function readQueue(): QueueSnapshot | null {
  return Storage.get<QueueSnapshot>(KEY_QUEUE, { shared: true })
}

/** Store a normalized queue snapshot pushed by the page. */
export function writeQueue(raw: any): QueueSnapshot | null {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.tracks)) return null
  const tracks = raw.tracks
    .filter((t: any) => t && typeof t === "object" && typeof t.id === "string")
    .slice(0, 2000)
    .map((t: any) => ({
      id: String(t.id),
      title: typeof t.title === "string" ? t.title : "",
      artist: typeof t.artist === "string" ? t.artist : "",
      album: typeof t.album === "string" ? t.album : "",
      artwork: typeof t.artwork === "string" ? t.artwork : "",
      duration: Number.isFinite(t.duration) ? Number(t.duration) : 0,
      // Native Navidrome queue rows carry resolved playback fields; keep them when present.
      ...(typeof t.streamUrl === "string" ? { streamUrl: t.streamUrl } : {}),
      ...(typeof t.coverArtUrl === "string" ? { coverArtUrl: t.coverArtUrl } : {}),
      ...(typeof t.navidromeId === "string" ? { navidromeId: t.navidromeId } : {}),
      ...(Number.isFinite(t.audioCachedAt) && Number(t.audioCachedAt) > 0
        ? { audioCachedAt: Math.trunc(Number(t.audioCachedAt)) }
        : {}),
    }))
  const snapshot: QueueSnapshot = {
    tracks,
    currentId: typeof raw.currentId === "string" ? raw.currentId : "",
    at: Number.isFinite(raw.at) ? Number(raw.at) : Date.now(),
    ...(Number.isFinite(raw.navidromeTotal) && raw.navidromeTotal >= 0 ? { navidromeTotal: Math.trunc(raw.navidromeTotal) } : {}),
    ...(Number.isFinite(raw.lemonTotal) && raw.lemonTotal >= 0 ? { lemonTotal: Math.trunc(raw.lemonTotal) } : {}),
  }
  Storage.set(KEY_QUEUE, snapshot, { shared: true })
  return snapshot
}

/** Normalize an untrusted message coming from the page. Returns null when there is no track. */
export function normalizePlayback(raw: any): PlaybackState | null {
  if (!raw || typeof raw !== "object") return null
  const title = typeof raw.title === "string" ? raw.title.trim() : ""
  const artist = typeof raw.artist === "string" ? raw.artist.trim() : ""
  if (!title && !artist) return null
  const duration = Number.isFinite(raw.duration) && raw.duration > 0 ? Number(raw.duration) : 0
  const positionRaw = Number.isFinite(raw.position) ? Number(raw.position) : 0
  const position =
    duration > 0 ? Math.min(Math.max(positionRaw, 0), duration) : Math.max(positionRaw, 0)
  return {
    title,
    artist,
    album: typeof raw.album === "string" ? raw.album : "",
    artwork: typeof raw.artwork === "string" ? raw.artwork : "",
    playing: raw.playing === true,
    position,
    duration,
    canNext: raw.canNext === true,
    canPrev: raw.canPrev === true,
    // Preserve the song identity emitted by the native engine so boot-time resume can match the
    // last song against the app-owned queue. Legacy pages omit it; the field stays optional.
    ...(typeof raw.trackId === "string" && raw.trackId ? { trackId: raw.trackId } : {}),
    at: Number.isFinite(raw.at) ? Number(raw.at) : Date.now(),
  }
}

/** Progress window for ProgressView / TimerIntervalLabel. Null when the track length is unknown. */
export function progressRange(state: PlaybackState): { from: Date; to: Date } | null {
  if (!(state.duration > 0)) return null
  const from = new Date(state.at - state.position * 1000)
  return { from, to: new Date(from.getTime() + state.duration * 1000) }
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00"
  const total = Math.floor(seconds)
  const minutes = Math.floor(total / 60)
  const secs = total % 60
  return minutes + ":" + (secs < 10 ? "0" + secs : String(secs))
}

export function normalizeUrl(input: string): string | null {
  const text = (input || "").trim()
  if (!text) return null
  const candidate = /^[a-z]+:\/\//i.test(text) ? text : "https://" + text
  return /^https?:\/\/[^\s]+$/i.test(candidate) ? candidate : null
}

/**
 * Strip any scheme from a server address. The settings field stores only `host:port`; the
 * scheme is derived from the TLS toggle. Older values that still contain `http://` or `https://`
 * are normalised here so both forms keep working.
 */
export function hostOnly(input: string): string {
  return (input || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "")
}

/** Build a full `http(s)://host:port` URL from a scheme-less field plus the TLS toggle. */
export function withScheme(host: string, tls: boolean): string {
  const h = hostOnly(host)
  if (!h) return ""
  return (tls ? "https://" : "http://") + h
}
