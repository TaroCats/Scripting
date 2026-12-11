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
  type Settings,
  type TransportAction,
} from "./types"

/** Playback snapshot is shared so the widget extension can read it. */
export const KEY_PLAYBACK = "folia.playback"
/** Cached cover art (file + extracted accent), shared with the widget. */
export const KEY_ARTWORK = "folia.artwork"
/** ScriptSession id published by the main app for widget intents. */
export const KEY_SESSION = "folia.session"
/** A widget command queued while the player script was not running. */
export const KEY_PENDING_ACTION = "folia.pendingAction"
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
 * Queued widget commands, oldest first. Accepts the legacy single-action shape
 * (`{ action, at }`) so a pending command survives an upgrade.
 */
export function readPendingCommands(): PendingCommand[] {
  const raw = Storage.get<any>(KEY_PENDING_ACTION, { shared: true })
  if (raw == null || typeof raw !== "object") return []
  const list: any[] = Array.isArray(raw.actions) ? raw.actions : [raw]
  const commands: PendingCommand[] = []
  for (const item of list) {
    if (!isTransportAction(item?.action)) continue
    commands.push({
      action: item.action,
      at: Number.isFinite(item?.at) ? Number(item.at) : Date.now(),
    })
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
  backgroundAudio: true,
  edgeToEdge: true,
  nativePlayback: true,
  mixWithOthers: false,
  navidromeEnabled: false,
  navidromeUrl: "",
  navidromeUsername: "",
  navidromePassword: "",
  mediaCacheEnabled: true,
  mediaCacheLimitGb: 0,
}

export function loadSettings(): Settings {
  const raw = Storage.get<Partial<Settings>>(KEY_SETTINGS)
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SETTINGS }
  return {
    url: typeof raw.url === "string" ? raw.url : DEFAULT_SETTINGS.url,
    keepAwake: typeof raw.keepAwake === "boolean" ? raw.keepAwake : DEFAULT_SETTINGS.keepAwake,
    backgroundAudio:
      typeof raw.backgroundAudio === "boolean" ? raw.backgroundAudio : DEFAULT_SETTINGS.backgroundAudio,
    edgeToEdge: typeof raw.edgeToEdge === "boolean" ? raw.edgeToEdge : DEFAULT_SETTINGS.edgeToEdge,
    // Native playback is now always on; the settings toggle was removed. Ignore any
    // stale stored `false` so existing installs are upgraded to the native route.
    nativePlayback: true,
    mixWithOthers:
      typeof raw.mixWithOthers === "boolean" ? raw.mixWithOthers : DEFAULT_SETTINGS.mixWithOthers,
    navidromeEnabled:
      typeof raw.navidromeEnabled === "boolean" ? raw.navidromeEnabled : DEFAULT_SETTINGS.navidromeEnabled,
    navidromeUrl: typeof raw.navidromeUrl === "string" ? raw.navidromeUrl : DEFAULT_SETTINGS.navidromeUrl,
    navidromeUsername:
      typeof raw.navidromeUsername === "string" ? raw.navidromeUsername : DEFAULT_SETTINGS.navidromeUsername,
    navidromePassword:
      typeof raw.navidromePassword === "string" ? raw.navidromePassword : DEFAULT_SETTINGS.navidromePassword,
    mediaCacheEnabled:
      typeof raw.mediaCacheEnabled === "boolean" ? raw.mediaCacheEnabled : DEFAULT_SETTINGS.mediaCacheEnabled,
    mediaCacheLimitGb:
      typeof raw.mediaCacheLimitGb === "number" && Number.isFinite(raw.mediaCacheLimitGb) && raw.mediaCacheLimitGb >= 0
        ? raw.mediaCacheLimitGb
        : DEFAULT_SETTINGS.mediaCacheLimitGb,
  }
}

export function saveSettings(settings: Settings): void {
  Storage.set(KEY_SETTINGS, settings)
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

/** Last cache-usage snapshot pushed by the page, read by the native cache settings sheet. */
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
    }))
  const snapshot: QueueSnapshot = {
    tracks,
    currentId: typeof raw.currentId === "string" ? raw.currentId : "",
    at: Number.isFinite(raw.at) ? Number(raw.at) : Date.now(),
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
