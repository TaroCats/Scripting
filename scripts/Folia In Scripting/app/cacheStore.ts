/**
 * App-owned cache store — the single source of truth for Folia's cached bytes on the
 * Scripting/WKWebView route.
 *
 * Every cached entry lives in FileManager.documentsDirectory/folia-cache as one JSON file
 * per key. The web build reaches it through the local HTTP API registered in localServer.ts;
 * Electron and browser builds keep their original Dexie + OPFS paths untouched.
 *
 * Data, Crypto and Storage are Scripting globals (never imported from "scripting").
 */
import { Path } from "scripting"
import type { CacheCategory, CacheUsage } from "../shared/types"

export type CacheTable = "api_cache" | "user_cache" | "media_cache" | "metadata_cache"
const CACHE_TABLES: CacheTable[] = ["api_cache", "user_cache", "media_cache", "metadata_cache"]
const LIMIT_KEY = "folia.cacheLimitGb"

export type CacheGetResult =
  | { found: false }
  | { found: true; kind: "json"; data: unknown; timestamp: number }
  | { found: true; kind: "blob"; base64: string; mime: string; timestamp: number }

type StoredEntry = {
  key: string
  table: CacheTable
  kind: "json" | "blob"
  data: unknown
  mime?: string
  timestamp: number
  size: number
}

const USER_CACHE_KEYS = new Set([
  "user_profile",
  "user_playlists",
  "user_liked_songs",
  "user_cloud_playlist",
])

function isAnalysisKey(key: string): boolean {
  return (
    key.startsWith("automix_profile_") ||
    key.startsWith("beat_this_grid_") ||
    key.startsWith("beat_this_small_grid_") ||
    key.startsWith("drum_hits_v1_") ||
    key.startsWith("vocal_envelope_v1_")
  )
}

/** Same prefix rules as the web cacheUsage.ts; the app now owns categorisation. */
export function categoryOfKey(key: string): CacheCategory | null {
  if (
    USER_CACHE_KEYS.has(key) ||
    key.startsWith("playlist_") ||
    (key.startsWith("online_provider_") && key.includes("_playlist"))
  ) return "playlist"
  if (key.startsWith("lyric_")) return "lyrics"
  if (key.startsWith("cover_")) return "cover"
  if (isAnalysisKey(key)) return "analysis"
  if (key.startsWith("volume_balance_")) return "volumeBalance"
  if (key.startsWith("audio_") || key.startsWith("replayGain_") || key.startsWith("audioLevel_")) return "media"
  return null
}

function tableOf(key: string): CacheTable {
  if (USER_CACHE_KEYS.has(key) || (key.startsWith("online_provider_") && key.includes("_user_"))) return "user_cache"
  if (key === "last_song" || key === "last_queue" || key === "last_theme") return "api_cache"
  if (key.startsWith("audio_") || key.startsWith("cover_")) return "media_cache"
  if (
    key.startsWith("automix_profile_") ||
    key.startsWith("volume_balance_") ||
    isAnalysisKey(key) ||
    key.startsWith("lyric_") ||
    key.startsWith("theme_") ||
    key.startsWith("replayGain_") ||
    key.startsWith("audioLevel_") ||
    key.startsWith("playlist_tracks_") ||
    key.startsWith("playlist_detail_") ||
    (key.startsWith("online_provider_") && (key.includes("_playlist_tracks_") || key.includes("_playlist_detail_")))
  ) return "metadata_cache"
  return "api_cache"
}

function rootDir(): string {
  return Path.join(FileManager.documentsDirectory, "folia-cache")
}
function tableDir(table: CacheTable): string {
  return Path.join(rootDir(), table)
}
function entryPath(table: CacheTable, key: string): string {
  const raw = Data.fromRawString(table + ":" + key, "utf8")
  const hash = raw != null
    ? Crypto.md5(raw).toHexString()
    : key.replace(/[^a-zA-Z0-9]/g, "_").slice(0, 60)
  return Path.join(tableDir(table), hash + ".json")
}

let initialized = false
/** Create the cache directories once. Safe before any read/write. */
export function ensureCacheStore(): void {
  if (initialized) return
  for (const table of CACHE_TABLES) FileManager.createDirectorySync(tableDir(table), true)
  initialized = true
}

function readEntry(table: CacheTable, key: string): StoredEntry | null {
  const path = entryPath(table, key)
  if (!FileManager.existsSync(path)) return null
  try {
    return JSON.parse(FileManager.readAsStringSync(path, "utf8")) as StoredEntry
  } catch {
    return null
  }
}

function writeEntry(entry: StoredEntry): void {
  const data = Data.fromRawString(JSON.stringify(entry), "utf8")
  if (data != null) FileManager.writeAsDataSync(entryPath(entry.table, entry.key), data)
}

function listEntries(): StoredEntry[] {
  ensureCacheStore()
  const out: StoredEntry[] = []
  for (const table of CACHE_TABLES) {
    for (const name of FileManager.readDirectorySync(tableDir(table))) {
      if (!name.endsWith(".json")) continue
      try {
        out.push(JSON.parse(FileManager.readAsStringSync(Path.join(tableDir(table), name), "utf8")) as StoredEntry)
      } catch {
        // Skip a torn or foreign file; never let one bad file break the whole cache.
      }
    }
  }
  return out
}

export function cacheGet(key: string): CacheGetResult {
  const entry = readEntry(tableOf(key), key)
  if (entry == null) return { found: false }
  if (entry.kind === "blob") {
    return {
      found: true,
      kind: "blob",
      base64: String(entry.data ?? ""),
      mime: entry.mime || "application/octet-stream",
      timestamp: entry.timestamp,
    }
  }
  return { found: true, kind: "json", data: entry.data, timestamp: entry.timestamp }
}

export function cachePut(key: string, kind: "json" | "blob", data: unknown, mime?: string): void {
  ensureCacheStore()
  const size = typeof data === "string" ? data.length : (JSON.stringify(data)?.length ?? 0)
  writeEntry({ key, table: tableOf(key), kind, data, mime, timestamp: Date.now(), size })
  // Audio is the only bounded category; trim immediately after a write so the GB ceiling
  // takes effect on the WKWebView route just as it does via Electron's saveAudioCache.
  if (key.startsWith("audio_")) pruneCache()
}

export function cacheDelete(key: string): boolean {
  const path = entryPath(tableOf(key), key)
  if (!FileManager.existsSync(path)) return false
  try {
    FileManager.removeSync(path)
    return true
  } catch {
    return false
  }
}

export function cacheKeys(prefixes: string[]): string[] {
  const entries = listEntries()
  if (prefixes.length === 0) return entries.map((e) => e.key)
  return entries
    .filter((e) => prefixes.some((p) => e.key.startsWith(p)))
    .map((e) => e.key)
}

export function cacheUsage(): CacheUsage {
  const usage: CacheUsage = {
    playlist: 0, lyrics: 0, cover: 0, media: 0, analysis: 0, volumeBalance: 0, mediaCount: 0,
  }
  for (const entry of listEntries()) {
    const category = categoryOfKey(entry.key)
    if (category == null) continue
    usage[category] += entry.size
    if (category === "media" && entry.key.startsWith("audio_")) usage.mediaCount += 1
  }
  return usage
}

/** One row in a cache category's detail list (newest first). */
export type CacheEntryInfo = {
  key: string
  size: number
  timestamp: number
  kind: "json" | "blob"
  mime?: string
}

/**
 * Key-level detail for a single category, so the settings sheet can show exactly which
 * entries make up a bucket instead of only an aggregate byte count.
 */
export function cacheEntries(category: CacheCategory): CacheEntryInfo[] {
  return listEntries()
    .filter((entry) => categoryOfKey(entry.key) === category)
    .map((entry) => ({
      key: entry.key,
      size: entry.size,
      timestamp: entry.timestamp,
      kind: entry.kind,
      ...(entry.mime ? { mime: entry.mime } : {}),
    }))
    .sort((a, b) => b.timestamp - a.timestamp)
}

/**
 * All six categories in a single directory pass. Opening the settings sheet previously called
 * cacheEntries() once per category — six full scans of the cache directories — which stalled
 * typing whenever the sheet re-rendered. Callers should memoise the result per cache refresh.
 */
export function allCacheEntries(): Record<CacheCategory, CacheEntryInfo[]> {
  const buckets: CacheCategory[] = ["playlist", "lyrics", "cover", "media", "analysis", "volumeBalance"]
  const grouped = {} as Record<CacheCategory, CacheEntryInfo[]>
  for (const category of buckets) grouped[category] = []
  for (const entry of listEntries()) {
    const category = categoryOfKey(entry.key)
    if (category == null) continue
    grouped[category].push({
      key: entry.key,
      size: entry.size,
      timestamp: entry.timestamp,
      kind: entry.kind,
      ...(entry.mime ? { mime: entry.mime } : {}),
    })
  }
  for (const category of buckets) grouped[category].sort((a, b) => b.timestamp - a.timestamp)
  return grouped
}

export function cacheClear(category: CacheCategory): number {
  let removed = 0
  for (const entry of listEntries()) {
    if (categoryOfKey(entry.key) !== category) continue
    if (cacheDelete(entry.key)) removed += 1
  }
  return removed
}

export function cacheClearAll(): number {
  let removed = 0
  for (const entry of listEntries()) {
    if (cacheDelete(entry.key)) removed += 1
  }
  return removed
}

export function getCacheLimitGb(): number {
  const raw = Storage.get<number>(LIMIT_KEY)
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : 0
}

export function setCacheLimitGb(gb: number): void {
  Storage.set(LIMIT_KEY, Number.isFinite(gb) && gb >= 0 ? gb : 0)
  pruneCache()
}

/** Trim media-cache entries oldest-first until total media bytes fit the ceiling. 0 = unlimited. */
export function pruneCache(): number {
  const ceiling = getCacheLimitGb() * 1024 * 1024 * 1024
  if (ceiling <= 0) return 0
  let total = 0
  const media: StoredEntry[] = []
  for (const entry of listEntries()) {
    if (categoryOfKey(entry.key) !== "media") continue
    total += entry.size
    media.push(entry)
  }
  if (total <= ceiling) return 0
  media.sort((a, b) => a.timestamp - b.timestamp)
  let removed = 0
  for (const entry of media) {
    if (total <= ceiling) break
    if (cacheDelete(entry.key)) {
      total -= entry.size
      removed += 1
    }
  }
  return removed
}
