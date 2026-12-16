/**
 * Cache statistics store — JSON-persisted, background-threaded, incremental.
 *
 * Before this module, the settings sheet computed its statistics by calling
 * cacheUsage() / allCacheEntries() synchronously on the JS main thread. Those
 * functions walk every cache table directory and JSON.parse every entry file
 * (audio entries embed multi-MB base64 blobs), so opening the sheet — or typing
 * in it while a `cacheUsage` prop change triggered a re-render — stalled the UI.
 *
 * Design:
 *  - The ONLY persistent copy of the statistics lives in one JSON file:
 *      <Documents>/folia-cache/_stats.json
 *    It is intentionally placed at the cache root, not inside a table directory,
 *    so cacheStore.listEntries() never mistakes it for a cached entry.
 *  - All file I/O and aggregation happen inside Thread.runInBackground. The main
 *    thread only holds a plain in-memory snapshot and pushes it to React via
 *    Thread.runInMain; reading the snapshot never touches the disk.
 *  - Mutations arrive from cacheStore as small deltas (put / delete / clear…).
 *    A serialized queue batches them, applies them to the existing JSON
 *    snapshot incrementally (no directory walk), and writes the file back with
 *    a temp-file + rename so a crash cannot leave a half-written JSON.
 *  - A full directory rebuild is performed ONLY on cold start, when the JSON is
 *    missing/corrupt/version-mismatched, or when the user explicitly refreshes.
 *    Repeated refreshes while one is in flight are coalesced into a single job.
 *
 * The seven exported fields (six byte buckets + mediaCount) are unchanged —
 * they mirror the web build's cacheUsage.ts so the UI keeps the same口径.
 */
import { Path } from "scripting"
import type { CacheCategory, CacheUsage } from "../shared/types"
import {
  categoryOfKey,
  ensureCacheStoreAsync,
  listEntriesAsync,
  scheduleCacheScan,
  setCacheMutationListener,
  type CacheMutationEvent,
} from "./cacheStore"

/** Bump when the persisted shape changes; a mismatch forces one full rebuild. */
const STATS_VERSION = 1

const CATEGORIES: CacheCategory[] = [
  "playlist", "lyrics", "cover", "media", "analysis", "volumeBalance",
]

type StatEntry = {
  size: number
  timestamp: number
  category: CacheCategory
  kind: "json" | "blob"
  mime?: string
}

/** Persisted shape. `index` holds one row per cached key and is what makes deltas cheap. */
type StatsSnapshot = {
  version: number
  updatedAt: number
  usage: CacheUsage
  index: Record<string, StatEntry>
}

/** One row in a category's detail list (same fields as cacheStore.CacheEntryInfo). */
export type CacheEntryInfo = {
  key: string
  size: number
  timestamp: number
  kind: "json" | "blob"
  mime?: string
}

function emptyUsage(): CacheUsage {
  return {
    playlist: 0, lyrics: 0, cover: 0, media: 0, analysis: 0, volumeBalance: 0, mediaCount: 0,
  }
}

function emptyGroups(): Record<CacheCategory, CacheEntryInfo[]> {
  return {
    playlist: [], lyrics: [], cover: [], media: [], analysis: [], volumeBalance: [],
  }
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
}

function normalizeUsage(raw: any): CacheUsage | null {
  if (!raw || typeof raw !== "object") return null
  const out = emptyUsage()
  for (const key of CATEGORIES) {
    if (!isCount(raw[key])) return null
    out[key] = raw[key]
  }
  if (!isCount(raw.mediaCount)) return null
  out.mediaCount = raw.mediaCount
  return out
}

function normalizeEntry(raw: any): StatEntry | null {
  if (!raw || typeof raw !== "object") return null
  if (CATEGORIES.indexOf(raw.category) < 0) return null
  if (!isCount(raw.size) || !isCount(raw.timestamp)) return null
  if (raw.kind !== "json" && raw.kind !== "blob") return null
  return {
    size: raw.size,
    timestamp: raw.timestamp,
    category: raw.category as CacheCategory,
    kind: raw.kind,
    ...(typeof raw.mime === "string" ? { mime: raw.mime } : {}),
  }
}

/** Validate a parsed stats file. Any structural problem means "rebuild from disk". */
function normalizeSnapshot(raw: any): StatsSnapshot | null {
  if (!raw || typeof raw !== "object" || raw.version !== STATS_VERSION) return null
  if (!isCount(raw.updatedAt)) return null
  const usage = normalizeUsage(raw.usage)
  if (usage == null) return null
  if (!raw.index || typeof raw.index !== "object" || Array.isArray(raw.index)) return null
  const index: Record<string, StatEntry> = {}
  for (const key of Object.keys(raw.index)) {
    const entry = normalizeEntry(raw.index[key])
    if (entry == null) continue
    index[key] = entry
  }
  return { version: STATS_VERSION, updatedAt: raw.updatedAt, usage, index }
}

function cloneSnapshot(snap: StatsSnapshot): StatsSnapshot {
  return {
    version: snap.version,
    updatedAt: snap.updatedAt,
    usage: { ...snap.usage },
    index: { ...snap.index },
  }
}

function statsPath(): string {
  return Path.join(FileManager.documentsDirectory, "folia-cache", "_stats.json")
}

/** Called only from a background thread — every FileManager call uses the async variant. */
async function readSnapshot(): Promise<StatsSnapshot | null> {
  try {
    const path = statsPath()
    if (!(await FileManager.exists(path))) return null
    return normalizeSnapshot(JSON.parse(await FileManager.readAsString(path, "utf8")))
  } catch (error) {
    console.log("Folia cache stats: read failed " + String(error))
    return null
  }
}

/** Atomic-ish write: temp file -> remove old -> rename. A torn write is detected by normalize. */
async function writeSnapshot(snap: StatsSnapshot): Promise<void> {
  const finalPath = statsPath()
  const tempPath = finalPath + ".tmp"
  try {
    await FileManager.writeAsString(tempPath, JSON.stringify(snap), "utf8")
    if (await FileManager.exists(finalPath)) await FileManager.remove(finalPath)
    await FileManager.rename(tempPath, finalPath)
  } catch (error) {
    try {
      if (await FileManager.exists(tempPath)) await FileManager.remove(tempPath)
    } catch {
      // best effort cleanup
    }
    console.log("Folia cache stats: write failed " + String(error))
  }
}

/** The ONLY full directory scan. Background thread only; cold start / corruption / explicit refresh. */
async function rebuildSnapshot(): Promise<StatsSnapshot> {
  const snap: StatsSnapshot = {
    version: STATS_VERSION,
    updatedAt: Date.now(),
    usage: emptyUsage(),
    index: {},
  }
  try {
    for (const entry of await listEntriesAsync()) {
      const category = categoryOfKey(entry.key)
      if (category == null) continue
      snap.index[entry.key] = {
        size: entry.size,
        timestamp: entry.timestamp,
        category,
        kind: entry.kind,
        ...(entry.mime ? { mime: entry.mime } : {}),
      }
      snap.usage[category] += entry.size
      if (category === "media" && entry.key.startsWith("audio_")) snap.usage.mediaCount += 1
    }
  } catch (error) {
    console.log("Folia cache stats: rebuild scan failed " + String(error))
  }
  return snap
}

function removeKey(snap: StatsSnapshot, key: string): void {
  const existing = snap.index[key]
  if (existing == null) return
  snap.usage[existing.category] -= existing.size
  if (existing.category === "media" && key.startsWith("audio_")) {
    snap.usage.mediaCount -= 1
  }
  delete snap.index[key]
}

/** Apply one mutation to the persisted snapshot without rescanning the cache directories. */
function applyEvent(snap: StatsSnapshot, event: CacheMutationEvent): void {
  switch (event.kind) {
    case "put": {
      removeKey(snap, event.key)
      if (event.category == null) return
      snap.index[event.key] = {
        size: event.size,
        timestamp: event.timestamp,
        category: event.category,
        kind: event.entryKind,
        ...(event.mime ? { mime: event.mime } : {}),
      }
      snap.usage[event.category] += event.size
      if (event.category === "media" && event.key.startsWith("audio_")) {
        snap.usage.mediaCount += 1
      }
      return
    }
    case "delete":
      for (const key of event.keys) removeKey(snap, key)
      return
    case "clearCategory":
      for (const key of Object.keys(snap.index)) {
        if (snap.index[key].category === event.category) removeKey(snap, key)
      }
      snap.usage[event.category] = 0
      return
    case "clearAll":
      snap.index = {}
      snap.usage = emptyUsage()
      return
  }
}

// --- Threading helpers -----------------------------------------------------------------------
// Background work goes through cacheStore.scheduleCacheScan so the stats rebuild and the
// one-shot audio-flag backfill never walk the cache directories on two threads at once.
// Guarded so the module also works in contexts without Thread (e.g. tests / older runtimes).

function runOnMain(work: () => void): void {
  if (typeof Thread !== "undefined" && typeof (Thread as any).runInMain === "function") {
    ;(Thread as any).runInMain(work)
  } else {
    work()
  }
}

// --- Main-thread state (pure in-memory; no disk I/O on this side) --------------------------------
let memoryUsage: CacheUsage = emptyUsage()
let memoryEntries: Record<CacheCategory, CacheEntryInfo[]> = emptyGroups()
const listeners = new Set<(usage: CacheUsage) => void>()

/** Publish a refreshed snapshot to the main thread and notify UI subscribers. */
function publish(snap: StatsSnapshot): void {
  runOnMain(() => {
    memoryUsage = { ...snap.usage }
    const grouped = emptyGroups()
    for (const key of Object.keys(snap.index)) {
      const entry = snap.index[key]
      grouped[entry.category].push({
        key,
        size: entry.size,
        timestamp: entry.timestamp,
        kind: entry.kind,
        ...(entry.mime ? { mime: entry.mime } : {}),
      })
    }
    for (const category of CATEGORIES) {
      grouped[category].sort((a, b) => b.timestamp - a.timestamp)
    }
    memoryEntries = grouped
    for (const listener of Array.from(listeners)) {
      try {
        listener(memoryUsage)
      } catch (error) {
        console.log("Folia cache stats: listener failed " + String(error))
      }
    }
  })
}

// --- Serialized, coalescing job queue ---------------------------------------------------------
/**
 * All mutation events land in `pendingEvents`; one drain job consumes the whole batch.
 * `pendingEnsure` asks for a cheap JSON read (rebuild only if missing/corrupt).
 * `pendingRebuild` forces a full directory rebuild; repeated requests coalesce.
 */
let pendingEvents: CacheMutationEvent[] = []
let pendingEnsure = false
let pendingRebuild = false
let queue: Promise<void> = Promise.resolve()

async function drainBatch(): Promise<void> {
  if (!pendingEnsure && !pendingRebuild && pendingEvents.length === 0) return
  const rebuild = pendingRebuild
  const events = pendingEvents.splice(0)
  pendingEnsure = false
  pendingRebuild = false
  try {
    const next = await scheduleCacheScan(async () => {
      await ensureCacheStoreAsync()
      let snap: StatsSnapshot | null = rebuild ? null : await readSnapshot()
      if (snap == null) snap = await rebuildSnapshot()
      for (const event of events) applyEvent(snap, event)
      snap.updatedAt = Date.now()
      await writeSnapshot(snap)
      return cloneSnapshot(snap)
    })
    publish(next)
  } catch (error) {
    // A failed batch must not break the queue; the next event will retry from the
    // last valid JSON (or trigger a rebuild if the file is gone).
    console.log("Folia cache stats: batch failed " + String(error))
  }
}

function schedule(): Promise<void> {
  const job = queue.then(drainBatch, drainBatch)
  // Keep the chain alive even if a job throws; never propagate into a UI callback.
  queue = job.catch(() => {})
  return job
}

let initPromise: Promise<CacheUsage> | null = null

/**
 * Warm the statistics snapshot once at boot. This deliberately forces ONE full background
 * scan on every cold start: pre-upgrade / externally-written cache files may exist on disk
 * without ever having emitted a cacheStore mutation into _stats.json, so a cheap JSON read
 * would leave them invisible forever (until corruption or an explicit refresh). The scan runs
 * inside drainBatch on a background thread, so it never blocks the main thread or the UI.
 * Subsequent settings-sheet opens use the cheap ensureCacheStats() read path instead.
 */
export function initCacheStats(): Promise<CacheUsage> {
  if (initPromise != null) return initPromise
  pendingRebuild = true
  initPromise = schedule().then(() => ({ ...memoryUsage }))
  return initPromise
}

/**
 * Cheap refresh: re-read the persisted JSON in the background (rebuilding only if it is
 * missing/corrupt). Used when the settings sheet opens — no directory walk when the
 * snapshot is healthy, so repeated opens stay incremental.
 */
export function ensureCacheStats(): Promise<CacheUsage> {
  pendingEnsure = true
  return schedule().then(() => ({ ...memoryUsage }))
}

/** Force a full rebuild in the background. Concurrent requests share one job. */
export function refreshCacheStats(): Promise<CacheUsage> {
  pendingRebuild = true
  return schedule().then(() => ({ ...memoryUsage }))
}

/**
 * Handle a usage snapshot pushed by the web cache bridge.
 *
 * Every page cache operation in the app build goes through /api/cache/*, whose mutations
 * already emit deltas into this store. Adopting the page's aggregate numbers here would
 * risk overwriting a just-applied delta with a snapshot the page read before that delta
 * was published. So the snapshot is used only as a cheap "something changed" signal:
 * re-read the JSON on the background thread, never replace app-owned aggregates.
 */
export function recordPageCacheUsage(raw: any): CacheUsage {
  const usage = normalizeUsage(raw) ?? emptyUsage()
  void ensureCacheStats()
  return usage
}

/** Synchronous, disk-free reads for the main thread. Safe during render. */
export function currentCacheUsage(): CacheUsage {
  return { ...memoryUsage }
}

export function currentCacheEntries(): Record<CacheCategory, CacheEntryInfo[]> {
  const grouped = emptyGroups()
  for (const category of CATEGORIES) {
    grouped[category] = memoryEntries[category].map((entry) => ({ ...entry }))
  }
  return grouped
}

/** Subscribe to refreshed statistics. Callbacks always run on the main thread. */
export function subscribeCacheStats(listener: (usage: CacheUsage) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Register once at module load so no cacheStore mutation can slip past the stats store.
// cacheStore emits synchronously; enqueueing here keeps its own hot path non-blocking.
setCacheMutationListener((event) => {
  pendingEvents.push(event)
  void schedule()
})
