/**
 * iCloud shared-data backing for Folia settings.
 *
 * Settings live in a CloudKit-backed `CloudSharedData` store so a reinstall or a new device
 * restores the exact configuration instead of losing it with the script's local container.
 * The local `Storage` copy remains the synchronous working set (the mirror server, engine and
 * widget cannot await a CloudKit round trip); this module reconciles the two on launch and
 * after every remote change, newer-wins on `updatedAt`.
 */
import { Device } from "scripting"
import { DEFAULT_SETTINGS, KEY_SETTINGS, normalizeSettings } from "./settingsNormalize"
import { type Settings } from "./types"

/** Local pointer to the CloudSharedData store UUID chosen in Settings. */
const KEY_STORE_ID = "folia.cloudSettingsStoreId"
/** Local timestamp of the newest local or cloud-synced settings state. */
const KEY_STAMP = "folia.cloudSettingsStamp"
/** Local timestamp of the last failed store round trip, for offline backoff. */
const KEY_FAILED_AT = "folia.cloudSettingsFailedAt"

/** Single entry keeps the settings snapshot atomic on every push/pull. */
const DOCUMENT_KEY = "foliaSettings"
const DOCUMENT_VERSION = 1

/** Caps a store call so a stalled network never blocks startup or UI. */
const STORE_TIMEOUT = 15000
const RETRY_AFTER_FAILURE = 60 * 1000
const RETRY_AFTER_OFFLINE = 5 * 60 * 1000
const PUSH_DEBOUNCE_MS = 800
/** A native put that has been hanging longer than this is presumed dead. */
const ACTIVE_WRITE_STALE = 60 * 1000

type CloudSettingsDocument = {
  version: number
  updatedAt: number
  settings: Settings
}

export type CloudSettingsStatus = {
  icloudEnabled: boolean
  storeId: string | null
  storeName: string | null
  permission: "readOnly" | "readWrite" | null
  isOwner: boolean
  lastSyncedAt: number
  lastError: string | null
}

export type SyncOutcome = "pulled" | "pushed" | "none" | "failed"

let cachedStore: CloudSharedData | null = null
let cachedStoreId: string | null = null
let unsubscribeChange: (() => void) | null = null
let networkOnline: boolean | null = null
let networkStarted = false
let pushTimer: ReturnType<typeof setTimeout> | null = null
let pushTask: Promise<SyncOutcome> | null = null
let syncTask: Promise<SyncOutcome> | null = null
let activeWrite: Promise<void> | null = null
let activeWriteAt = 0
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let lastSyncedAt = 0
let lastError: string | null = null
const remoteListeners = new Set<(settings: Settings) => void>()

function readStamp(): number {
  try {
    const value = Storage.get<number>(KEY_STAMP)
    return typeof value === "number" && Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
}

function writeStamp(updatedAt: number): void {
  try {
    Storage.set(KEY_STAMP, updatedAt)
    lastSyncedAt = updatedAt
  } catch (error) {
    console.log("Folia cloud settings: stamp write failed " + String(error))
  }
}

function readFailureAt(): number {
  try {
    const value = Storage.get<number>(KEY_FAILED_AT)
    return typeof value === "number" && Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
}

function recordFailure(error: unknown): void {
  const message = String(error)
  lastError = message
  const isOffline = /网络不可用|network|offline|not connected|no connection|internet connection/i.test(message)
  try {
    Storage.set(KEY_FAILED_AT, { at: Date.now(), offline: isOffline })
  } catch {
    // Local Storage is unavailable; the in-memory `lastError` still prevents a retry storm.
  }
  if (isOffline) {
    console.warn("Folia cloud settings: network unavailable, will retry later")
  } else {
    console.error("Folia cloud settings: store call failed", error)
  }
}

function clearFailure(): void {
  lastError = null
  try {
    Storage.remove(KEY_FAILED_AT)
  } catch {
    // Ignore: clearing a diagnostic key is not essential.
  }
}

function recentFailure(): boolean {
  try {
    const stored = Storage.get<number | { at: number; offline?: boolean }>(KEY_FAILED_AT)
    const at = typeof stored === "number" ? stored : stored?.at
    if (typeof at !== "number") return false
    const offline = typeof stored === "object" && stored !== null && stored.offline === true
    return Date.now() - at < (offline ? RETRY_AFTER_OFFLINE : RETRY_AFTER_FAILURE)
  } catch {
    return false
  }
}

export function getCloudStoreId(): string | null {
  try {
    const id = Storage.get<string>(KEY_STORE_ID)
    return typeof id === "string" && id.trim() !== "" ? id.trim() : null
  } catch {
    return null
  }
}

export function setCloudStoreId(id: string | null): void {
  const next = id == null ? null : id.trim()
  if (next === getCloudStoreId()) return
  try {
    if (next == null) Storage.remove(KEY_STORE_ID)
    else Storage.set(KEY_STORE_ID, next)
  } catch (error) {
    console.error("Folia cloud settings: cannot save store id", error)
  }
  if (unsubscribeChange) {
    unsubscribeChange()
    unsubscribeChange = null
  }
  cachedStore = null
  cachedStoreId = null
  clearFailure()
  if (next != null) {
    void startObserving()
    void syncSettingsWithCloud()
  }
}

/** The CloudSharedData store, or null when iCloud or a store id is unavailable. */
export function cloudSettingsStore(): CloudSharedData | null {
  try {
    if (!FileManager.isiCloudEnabled) return null
    const id = getCloudStoreId()
    if (id == null) return null
    if (!cachedStore || cachedStoreId !== id) {
      cachedStore = new CloudSharedData(id)
      cachedStoreId = id
    }
    return cachedStore
  } catch (error) {
    console.error("Folia cloud settings: store unavailable", error)
    return null
  }
}

/** Register a callback fired when a newer cloud document replaces local settings. */
export function onRemoteSettings(listener: (settings: Settings) => void): () => void {
  remoteListeners.add(listener)
  return () => {
    remoteListeners.delete(listener)
  }
}

function readLocalSettings(): Settings {
  try {
    return normalizeSettings(Storage.get<Partial<Settings>>(KEY_SETTINGS))
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function writeLocalSettings(settings: Settings, updatedAt: number): void {
  Storage.set(KEY_SETTINGS, settings)
  writeStamp(updatedAt)
  for (const listener of remoteListeners) {
    try {
      listener(settings)
    } catch (error) {
      console.error("Folia cloud settings: remote listener failed", error)
    }
  }
}

/** Coalesce a burst of settings toggles into one CloudKit upload. */
export function scheduleSettingsCloudPush(): void {
  writeStamp(Date.now())
  if (getCloudStoreId() == null) return
  if (pushTimer) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => {
    pushTimer = null
    void pushSettingsToCloud()
  }, PUSH_DEBOUNCE_MS)
}

type Attempt<T> = { ok: true; value: T } | { ok: false }

function attempt<T>(promise: Promise<T>, label: string): Promise<Attempt<T>> {
  return new Promise<Attempt<T>>(resolve => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      console.warn(`Folia cloud settings: ${label} timed out`)
      recordFailure(new Error(`${label} timed out`))
      resolve({ ok: false })
    }, STORE_TIMEOUT)
    promise.then(
      value => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve({ ok: true, value })
      },
      error => {
        if (done) return
        done = true
        clearTimeout(timer)
        recordFailure(error)
        resolve({ ok: false })
      }
    )
  })
}

/** Push the local working copy to iCloud, coalescing overlapping pushes. */
export function pushSettingsToCloud(force = false): Promise<SyncOutcome> {
  if (pushTask) return pushTask
  pushTask = writeCloudDocument(force).finally(() => {
    pushTask = null
  })
  return pushTask
}

async function writeCloudDocument(force: boolean): Promise<SyncOutcome> {
  if (!force && (networkOnline === false || recentFailure())) return "failed"
  const store = cloudSettingsStore()
  if (!store) return "failed"
  // A timed-out put is still running inside CloudKit; wait for it instead of stacking another.
  if (activeWrite && Date.now() - activeWriteAt < ACTIVE_WRITE_STALE) {
    recordFailure(new Error("previous store write still in flight"))
    return "failed"
  }
  const doc: CloudSettingsDocument = {
    version: DOCUMENT_VERSION,
    updatedAt: Date.now(),
    settings: readLocalSettings(),
  }
  const native = store.put(DOCUMENT_KEY, doc)
  activeWrite = native
  activeWriteAt = Date.now()
  native
    .finally(() => {
      if (activeWrite === native) activeWrite = null
    })
    .catch(() => {}) // attempt() already reports the rejection.

  const result = await attempt(native.then(() => true), "store.put(settings)")
  if (!result.ok) return "failed"
  writeStamp(doc.updatedAt)
  clearFailure()
  return "pushed"
}

/**
 * Pull the cloud document when it is newer than local, or push local when it is newer.
 * Returns "pulled" when local settings were replaced (caller should reload the UI).
 */
export async function pullSettingsFromCloud(force = false): Promise<SyncOutcome> {
  if (!force && (networkOnline === false || recentFailure())) return "failed"
  const store = cloudSettingsStore()
  if (!store) return "failed"
  const entry = await attempt(store.get(DOCUMENT_KEY), "store.get(settings)")
  if (!entry.ok) return "failed"
  clearFailure()
  const remote = entry.value?.value as Partial<CloudSettingsDocument> | undefined
  if (!remote || typeof remote !== "object" || !remote.settings || typeof remote.settings !== "object") {
    return "none"
  }
  const remoteUpdatedAt =
    typeof remote.updatedAt === "number" && Number.isFinite(remote.updatedAt)
      ? remote.updatedAt
      : 0
  const localUpdatedAt = readStamp()
  if (remoteUpdatedAt > localUpdatedAt) {
    writeLocalSettings(normalizeSettings(remote.settings), remoteUpdatedAt)
    return "pulled"
  }
  if (remoteUpdatedAt < localUpdatedAt) {
    return await pushSettingsToCloud(true)
  }
  return "none"
}

function startNetworkMonitoring(): void {
  if (networkStarted) return
  networkStarted = true
  try {
    Device.addNetworkChangeListener(state => {
      const online = state.status === "satisfied"
      const wasOffline = networkOnline === false
      networkOnline = online
      if (online) {
        clearFailure()
        if (wasOffline) {
          if (reconnectTimer) clearTimeout(reconnectTimer)
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null
            void pullSettingsFromCloud()
          }, 1200)
        }
      }
    })
  } catch (error) {
    console.warn("Folia cloud settings: network listener unavailable", error)
  }
}

/** Subscribe to remote CloudKit changes once a store is connected. */
export async function startObserving(): Promise<void> {
  startNetworkMonitoring()
  const store = cloudSettingsStore()
  if (!store) return
  if (unsubscribeChange) return
  try {
    unsubscribeChange = store.onChange(() => {
      void pullSettingsFromCloud()
    })
  } catch (error) {
    console.warn("Folia cloud settings: onChange unavailable", error)
  }
}

/** Reconcile local settings with iCloud on launch; safe to call repeatedly. */
export function syncSettingsWithCloud(): Promise<SyncOutcome> {
  if (syncTask) return syncTask
  syncTask = runSync().finally(() => {
    syncTask = null
  })
  return syncTask
}

async function runSync(): Promise<SyncOutcome> {
  startNetworkMonitoring()
  const store = cloudSettingsStore()
  if (!store) return "none"
  await startObserving()
  if (recentFailure()) return "none"
  // First check the remote so a newly installed device restores its settings before
  // anything else writes; otherwise push the local copy into an empty store.
  const entry = await attempt(store.get(DOCUMENT_KEY), "store.get(settings)")
  if (!entry.ok) return "failed"
  clearFailure()
  const remote = entry.value?.value as Partial<CloudSettingsDocument> | undefined
  if (remote?.settings && typeof remote.settings === "object") {
    const remoteUpdatedAt =
      typeof remote.updatedAt === "number" && Number.isFinite(remote.updatedAt)
        ? remote.updatedAt
        : 0
    const localUpdatedAt = readStamp()
    if (remoteUpdatedAt > localUpdatedAt) {
      writeLocalSettings(normalizeSettings(remote.settings), remoteUpdatedAt)
      return "pulled"
    }
    if (remoteUpdatedAt === localUpdatedAt) return "none"
  }
  const outcome = await pushSettingsToCloud(true)
  return outcome
}

/** Read status for the Settings UI without blocking on CloudKit. */
export async function cloudSettingsStatus(): Promise<CloudSettingsStatus> {
  const storeId = getCloudStoreId()
  const base: CloudSettingsStatus = {
    icloudEnabled: false,
    storeId,
    storeName: null,
    permission: null,
    isOwner: false,
    lastSyncedAt: lastSyncedAt || readStamp(),
    lastError,
  }
  try {
    base.icloudEnabled = FileManager.isiCloudEnabled
  } catch {
    return base
  }
  if (!storeId) return base
  try {
    const info = await CloudSharedData.storeInfo(storeId)
    if (info) {
      base.storeName = info.name
      base.permission = info.permission
      base.isOwner = info.isOwner
    }
  } catch (error) {
    base.lastError = String(error)
  }
  return base
}

/**
 * Present the system store picker to connect or create a settings store.
 * Returns the connected store summary, or null when cancelled.
 */
export async function connectCloudSettingsStore(): Promise<CloudSharedData.StoreSummary | null> {
  const selected = await CloudSharedData.presentStorePicker({
    prompt: "选择用于同步 Folia 配置项的 iCloud 共享数据源",
    defaultName: "Folia 设置",
    currentStoreId: getCloudStoreId() ?? undefined,
  })
  if (selected == null) return null
  setCloudStoreId(selected.id)
  return selected
}
