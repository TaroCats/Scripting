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

/**
 * A mutation emitted by this store so cacheStats can refresh its JSON snapshot
 * incrementally (no directory rescan). cacheStore has NO dependency on cacheStats:
 * the stats module registers itself as the listener, keeping the call graph one-way.
 */
export type CacheMutationEvent =
  | { kind: "put"; key: string; size: number; timestamp: number; category: CacheCategory | null; entryKind: "json" | "blob"; mime?: string }
  | { kind: "delete"; keys: string[] }
  | { kind: "clearCategory"; category: CacheCategory }
  | { kind: "clearAll" }

type CacheMutationListener = (event: CacheMutationEvent) => void

/**
 * cacheStats owns the single "primary" listener (registered at module load). A second,
 * independent subscriber set lets other app modules — notably audioCacheFlag, which keeps the
 * persisted "本地" badge in sync with audio deletions/clears/prunes — observe the same mutations
 * without displacing the stats listener. Both channels are best-effort: a failing subscriber
 * never breaks the underlying cache write.
 */
let mutationListener: CacheMutationListener | null = null
const mutationListeners = new Set<CacheMutationListener>()

/** Registered by cacheStats at module load. Null clears the listener on teardown. */
export function setCacheMutationListener(listener: CacheMutationListener | null): void {
  mutationListener = listener
}

/** Subscribe to mutations with an unsubscribe handle; safe before any cache is written. */
export function addCacheMutationListener(listener: CacheMutationListener): () => void {
  mutationListeners.add(listener)
  return () => {
    mutationListeners.delete(listener)
  }
}

function notifyMutation(event: CacheMutationEvent): void {
  if (mutationListener != null) {
    try {
      mutationListener(event)
    } catch (error) {
      // Stats are auxiliary: a stats failure must never break the underlying cache write.
      console.log("Folia cache: mutation notify failed " + String(error))
    }
  }
  for (const listener of mutationListeners) {
    try {
      listener(event)
    } catch (error) {
      console.log("Folia cache: mutation subscriber failed " + String(error))
    }
  }
}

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
  // A torn/legacy JSON file can yield a non-string key. Guard before any String method —
  // this function runs during SettingsView render, so a TypeError here crashes the sheet.
  if (typeof key !== "string" || key.length === 0) return null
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

/**
 * Estimate the byte size of a payload the same way cachePut reports it. Older builds could
 * write entries before `size` existed; recovering it here keeps those files visible instead
 * of dropping them from the cache list and statistics.
 */
function estimateSize(data: unknown): number {
  if (typeof data === "string") return data.length
  try {
    return JSON.stringify(data)?.length ?? 0
  } catch {
    return 0
  }
}

/**
 * Validate a JSON file that was parsed from the cache directory. A file can be torn by an
 * interrupted write, written by an older build, or dropped in by the OS; `JSON.parse` succeeding
 * is not enough to trust the shape. SettingsView renders (sorts/reduces/formats) these rows, so
 * one malformed entry must be discarded here instead of crashing the settings sheet.
 *
 * Only `key` is non-recoverable (it is the entry's identity), so that stays strict. Every other
 * field is repaired with a safe default when an older/partial file is missing it:
 *  - `kind`    -> infer blob from a string payload + mime, otherwise json
 *  - `size`    -> re-estimate from the payload (multi-MB base64 audio included)
 *  - `timestamp` -> 0 (unknown age; sorts to the end of a detail list)
 * This is what lets pre-upgrade / externally-written cache files reappear in cacheGet, cacheKeys,
 * cacheUsage and the stats rebuild instead of silently vanishing while their bytes stay on disk.
 */
function parseEntry(raw: unknown): StoredEntry | null {
  if (!raw || typeof raw !== "object") return null
  const value = raw as Partial<StoredEntry>
  if (typeof value.key !== "string" || value.key.length === 0) return null
  const kind: "json" | "blob" =
    value.kind === "json" || value.kind === "blob"
      ? value.kind
      : typeof value.data === "string" && typeof value.mime === "string"
        ? "blob"
        : "json"
  const timestamp =
    typeof value.timestamp === "number" && Number.isFinite(value.timestamp) && value.timestamp >= 0
      ? value.timestamp
      : 0
  const size =
    typeof value.size === "number" && Number.isFinite(value.size) && value.size >= 0
      ? value.size
      : estimateSize(value.data)
  const table: CacheTable =
    CACHE_TABLES.indexOf(value.table as CacheTable) >= 0
      ? (value.table as CacheTable)
      : tableOf(value.key)
  return {
    key: value.key,
    table,
    kind,
    data: value.data,
    ...(typeof value.mime === "string" ? { mime: value.mime } : {}),
    timestamp,
    size,
  }
}

/** Fresh zeroed usage snapshot — never let a failed scan leave a category undefined. */
function emptyCacheUsage(): CacheUsage {
  return {
    playlist: 0, lyrics: 0, cover: 0, media: 0, analysis: 0, volumeBalance: 0, mediaCount: 0,
  }
}

function rootDir(): string {
  return Path.join(FileManager.documentsDirectory, "folia-cache")
}
function tableDir(table: CacheTable): string {
  return Path.join(rootDir(), table)
}
function entryPath(table: CacheTable, key: string): string {
  let hash: string
  try {
    const raw = Data.fromRawString(table + ":" + key, "utf8")
    hash = raw != null
      ? Crypto.md5(raw).toHexString()
      : key.replace(/[^a-zA-Z0-9]/g, "_").slice(0, 60)
  } catch {
    // Hashing is only a filename; fall back to a safe literal name rather than throw.
    hash = key.replace(/[^a-zA-Z0-9]/g, "_").slice(0, 60)
  }
  return Path.join(tableDir(table), hash + ".json")
}

let initialized = false
/**
 * Create the cache directories once. Every call is guarded: a permission change, a file that
 * occupies a directory name, or a locked container must never abort a render (the settings
 * sheet calls the scan synchronously while opening). Mark initialised first so a partial
 * failure is not retried on every render; the individual reads/writes guard themselves.
 */
export function ensureCacheStore(): void {
  if (initialized) return
  initialized = true
  for (const table of CACHE_TABLES) {
    try {
      FileManager.createDirectorySync(tableDir(table), true)
    } catch (error) {
      console.log("Folia cache: mkdir failed " + table + " " + String(error))
    }
  }
}

function readEntry(table: CacheTable, key: string): StoredEntry | null {
  try {
    const path = entryPath(table, key)
    if (!FileManager.existsSync(path)) return null
    return parseEntry(JSON.parse(FileManager.readAsStringSync(path, "utf8")))
  } catch {
    return null
  }
}

function writeEntry(entry: StoredEntry): boolean {
  try {
    const serialized = JSON.stringify(entry)
    const data = Data.fromRawString(serialized, "utf8")
    if (data == null) return false
    FileManager.writeAsDataSync(entryPath(entry.table, entry.key), data)
    return true
  } catch (error) {
    // A failed cache write must never break playback or the UI that triggered it.
    console.log("Folia cache: write failed " + String(error))
    return false
  }
}

/** Exported for the background stats rebuild only; callers must run it off the main thread. */
export function listEntries(): StoredEntry[] {
  ensureCacheStore()
  const out: StoredEntry[] = []
  for (const table of CACHE_TABLES) {
    // A single unreadable bucket (deleted dir, permission change, auto-update replacing the
    // tree) must not abort the whole scan — skip it and keep the other buckets.
    let names: string[]
    try {
      names = FileManager.readDirectorySync(tableDir(table))
    } catch (error) {
      console.log("Folia cache: readdir failed " + table + " " + String(error))
      continue
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue
      try {
        const parsed = parseEntry(JSON.parse(FileManager.readAsStringSync(Path.join(tableDir(table), name), "utf8")))
        if (parsed != null) out.push(parsed)
      } catch {
        // Skip a torn or foreign file; never let one bad file break the whole cache.
      }
    }
  }
  return out
}

export type AudioCacheStamp = { id: string; timestamp: number }

/**
 * One-shot scan of media_cache for historical audio entries, used ONLY to backfill the
 * `audioCachedAt` flag after an upgrade (older installs have the blobs but no flag in the
 * library JSON). Normal operation relies on the persisted flag and never scans. Call off-main.
 */
export function listAudioCacheStamps(): AudioCacheStamp[] {
  ensureCacheStore()
  const out: AudioCacheStamp[] = []
  let names: string[]
  try {
    names = FileManager.readDirectorySync(tableDir("media_cache"))
  } catch (error) {
    console.log("Folia cache: audio stamp readdir failed " + String(error))
    return out
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue
    try {
      const parsed = parseEntry(JSON.parse(FileManager.readAsStringSync(Path.join(tableDir("media_cache"), name), "utf8")))
      if (parsed != null && parsed.key.indexOf("audio_") === 0) {
        const bare = parsed.key.slice("audio_".length)
        if (bare) {
          out.push({
            id: bare.indexOf("navidrome:") === 0 ? bare.slice("navidrome:".length) : bare,
            timestamp: parsed.timestamp,
          })
        }
      }
    } catch {
      // Skip a torn or foreign file; never let one bad file break the migration scan.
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
  const safeKey = typeof key === "string" ? key : ""
  try {
    ensureCacheStore()
    let size = 0
    try {
      size = typeof data === "string" ? data.length : (JSON.stringify(data)?.length ?? 0)
    } catch {
      // Non-serializable payloads still get cached; only the reported size is approximate.
      size = 0
    }
    const timestamp = Date.now()
    const written = writeEntry({ key: safeKey, table: tableOf(safeKey), kind, data, mime, timestamp, size })
    if (written) {
      notifyMutation({
        kind: "put",
        key: safeKey,
        size,
        timestamp,
        category: categoryOfKey(safeKey),
        entryKind: kind,
        ...(mime ? { mime } : {}),
      })
    }
    // Audio is the only bounded category; trim immediately after a write so the GB ceiling
    // takes effect on the WKWebView route just as it does via Electron's saveAudioCache.
    if (safeKey.startsWith("audio_")) pruneCache()
  } catch (error) {
    console.log("Folia cache: put failed " + String(error))
  }
}

/** Delete one entry file without emitting a delta — used by bulk clear/prune which emit one event. */
function removeEntryFile(key: string): boolean {
  try {
    const path = entryPath(tableOf(key), key)
    if (!FileManager.existsSync(path)) return false
    FileManager.removeSync(path)
    return true
  } catch {
    return false
  }
}

export function cacheDelete(key: string): boolean {
  const removed = removeEntryFile(key)
  if (removed) notifyMutation({ kind: "delete", keys: [key] })
  return removed
}

export function cacheKeys(prefixes: string[]): string[] {
  try {
    const entries = listEntries()
    if (prefixes.length === 0) return entries.map((e) => e.key)
    return entries
      .filter((e) => prefixes.some((p) => e.key.startsWith(p)))
      .map((e) => e.key)
  } catch (error) {
    console.log("Folia cache: keys scan failed " + String(error))
    return []
  }
}

export function cacheUsage(): CacheUsage {
  const usage = emptyCacheUsage()
  try {
    for (const entry of listEntries()) {
      const category = categoryOfKey(entry.key)
      if (category == null) continue
      usage[category] += entry.size
      if (category === "media" && entry.key.startsWith("audio_")) usage.mediaCount += 1
    }
  } catch (error) {
    console.log("Folia cache: usage scan failed " + String(error))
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
  try {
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
  } catch (error) {
    console.log("Folia cache: entries scan failed " + String(error))
    return []
  }
}

/**
 * All six categories in a single directory pass. Opening the settings sheet previously called
 * cacheEntries() once per category — six full scans of the cache directories — which stalled
 * typing whenever the sheet re-rendered. Callers should memoise the result per cache refresh.
 *
 * CRITICAL: always return all six buckets, even on a scan failure. SettingsView indexes this
 * result directly (`cacheDetailEntries[category]`); a missing bucket makes CacheDetailView call
 * reduce() on undefined and crashes the app the moment the user taps a cache row.
 */
export function allCacheEntries(): Record<CacheCategory, CacheEntryInfo[]> {
  const buckets: CacheCategory[] = ["playlist", "lyrics", "cover", "media", "analysis", "volumeBalance"]
  const grouped = {} as Record<CacheCategory, CacheEntryInfo[]>
  for (const category of buckets) grouped[category] = []
  try {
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
  } catch (error) {
    console.log("Folia cache: all-entries scan failed " + String(error))
  }
  return grouped
}

export function cacheClear(category: CacheCategory): number {
  let removed = 0
  try {
    for (const entry of listEntries()) {
      if (categoryOfKey(entry.key) !== category) continue
      if (removeEntryFile(entry.key)) removed += 1
    }
  } catch (error) {
    console.log("Folia cache: clear failed " + String(error))
  }
  // One event for the whole category instead of N delete events.
  if (removed > 0) notifyMutation({ kind: "clearCategory", category })
  return removed
}

export function cacheClearAll(): number {
  let removed = 0
  try {
    for (const entry of listEntries()) {
      if (removeEntryFile(entry.key)) removed += 1
    }
  } catch (error) {
    console.log("Folia cache: clearAll failed " + String(error))
  }
  if (removed > 0) notifyMutation({ kind: "clearAll" })
  return removed
}

export function getCacheLimitGb(): number {
  try {
    const raw = Storage.get<number>(LIMIT_KEY)
    return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : 0
  } catch {
    return 0
  }
}

export function setCacheLimitGb(gb: number): void {
  try {
    Storage.set(LIMIT_KEY, Number.isFinite(gb) && gb >= 0 ? gb : 0)
  } catch (error) {
    console.log("Folia cache: set limit failed " + String(error))
  }
  pruneCache()
}

/** Trim media-cache entries oldest-first until total media bytes fit the ceiling. 0 = unlimited. */
export function pruneCache(): number {
  const ceiling = getCacheLimitGb() * 1024 * 1024 * 1024
  if (ceiling <= 0) return 0
  let total = 0
  const media: StoredEntry[] = []
  try {
    for (const entry of listEntries()) {
      if (categoryOfKey(entry.key) !== "media") continue
      total += entry.size
      media.push(entry)
    }
  } catch (error) {
    console.log("Folia cache: prune scan failed " + String(error))
    return 0
  }
  if (total <= ceiling) return 0
  media.sort((a, b) => a.timestamp - b.timestamp)
  let removed = 0
  const removedKeys: string[] = []
  for (const entry of media) {
    if (total <= ceiling) break
    if (removeEntryFile(entry.key)) {
      total -= entry.size
      removed += 1
      removedKeys.push(entry.key)
    }
  }
  if (removedKeys.length > 0) notifyMutation({ kind: "delete", keys: removedKeys })
  return removed
}
