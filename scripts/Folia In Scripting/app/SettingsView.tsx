/** Settings sheet: URL, runtime toggles, upstream link and manual transport controls. */
import {
  Button,
  DefaultToolbarItem,
  DisclosureGroup,
  Form,
  HStack,
  Image,
  NavigationLink,
  NavigationStack,
  Picker,
  Section,
  SecureField,
  Spacer,
  Tab,
  TabView,
  Text,
  TextField,
  Toggle,
  Toolbar,
  ToolbarItem,
  ToolbarSpacer,
  VStack,
  useEffect,
  useMemo,
  useObservable,
  useState,
} from "scripting"
import { currentCacheEntries, type CacheEntryInfo } from "./cacheStats"
import {
  connectCloudSettingsStore,
  cloudSettingsStatus,
  pullSettingsFromCloud,
  setCloudStoreId,
  type CloudSettingsStatus,
  uploadSettingsToCloud,
} from "../shared/cloudSettings"
import { hostOnly } from "../shared/storage"
import { normalizeWebPreferences } from "../shared/webPreferences"
import type { CacheCategory, CacheUsage, DeviceHingeContext, Settings, TransportAction, WebPreferences } from "../shared/types"
import {
  getOnlineSources,
  importOnlineSourceFromUrl,
  importOnlineSourceScript,
  onlineSourceFormatLabel,
  removeOnlineSource,
  setOnlineSourceEnabled,
  subscribeOnlineSources,
} from "./onlineSourceStore"
import {
  getSourceProbeStatus,
  runSourceProbeRound,
  type ProbePublicBySource,
} from "./onlineSourceProbe"
import type { OnlineSourceFormat } from "./onlineSourceRuntime"

/** 自定义在线音源（.js 插件）导入与管理。 */
function OnlineSourcesSection() {
  const [, forceUpdate] = useState(0)
  const [probe, setProbe] = useState<ProbePublicBySource>(() => getSourceProbeStatus())
  const [url, setUrl] = useState("")
  const [format, setFormat] = useState<OnlineSourceFormat>("unknown")
  const [importBusy, setImportBusy] = useState(false)
  const [probeBusy, setProbeBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [expandedProbeId, setExpandedProbeId] = useState<string | null>(null)

  useEffect(() => subscribeOnlineSources(() => forceUpdate(v => v + 1)), [])
  const items = getOnlineSources().items

  const refreshProbe = () => setProbe(getSourceProbeStatus())

  const confirmDeleteOnlineSource = async (item: { id: string; meta: { name?: string } }) => {
    const ok = await Dialog.confirm({
      title: "删除插件",
      message: `确认删除「${item.meta.name || item.id}」？此操作会移除对应的 .js 文件。`,
      confirmLabel: "删除",
    })
    if (ok) removeOnlineSource(item.id)
  }

  const expectedFormat = () => (format === "unknown" ? undefined : format)

  const pickScript = async () => {
    setImportBusy(true)
    setMessage("")
    try {
      const files = await DocumentPicker.pickFiles({ types: ["com.netscape.javascript-source"] })
      const file = files?.[0]
      if (!file) return
      const script = FileManager.readAsStringSync(file)
      const item = importOnlineSourceScript(script, { expectedFormat: expectedFormat() })
      setMessage(`已导入：${item.meta.name || item.id}（${onlineSourceFormatLabel(item.meta.format)}）`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setImportBusy(false)
    }
  }

  const importUrl = async () => {
    const target = url.trim()
    if (!target) return
    setImportBusy(true)
    setMessage("")
    try {
      const items = await importOnlineSourceFromUrl(target, { expectedFormat: expectedFormat() })
      setUrl("")
      setMessage(`已导入 ${items.length} 个音源插件：${items.map(i => i.meta.name || i.id).join("、")}`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setImportBusy(false)
    }
  }

  const runProbe = async (id: string) => {
    setProbeBusy(true)
    setMessage("")
    try {
      const result = await runSourceProbeRound({ reason: "manual", sourceIds: [id] })
      refreshProbe()
      if (result.skipped) setMessage("检测正在进行中，请稍候")
      else setMessage(result.ok ? `检测完成：${result.okCount || 0}/${result.total || 0} 个平台可用` : (result.error || "检测失败"))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setProbeBusy(false)
    }
  }

  const runProbeAll = async () => {
    setProbeBusy(true)
    setMessage("")
    try {
      const result = await runSourceProbeRound({ reason: "manual" })
      refreshProbe()
      if (result.skipped) setMessage("检测正在进行中，请稍候")
      else setMessage(result.ok ? `检测完成：${result.okCount || 0}/${result.total || 0} 个平台可用` : (result.error || "检测失败"))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setProbeBusy(false)
    }
  }

  const probeLevelLabel = (level: string) => {
    switch (level) {
      case "ok": return "有效"
      case "down": return "连续失败"
      case "fail": return "失败"
      case "watch": return "观察"
      default: return "未检测"
    }
  }

  return (
    <>
    <Section
      header={<Text font="footnote" foregroundStyle="secondaryLabel">插件类型</Text>}
      footer={
        <Text font="footnote" foregroundStyle="secondaryLabel">
          支持落雪 LX、澜音 CeruMusic、MusicFree / BakaMusic 的 .js 音源插件；「自动识别」按脚本内容匹配，也可指定格式校验。
        </Text>
      }
    >
      <Picker
        title="导入格式"
        value={format}
        onChanged={(value: string) => setFormat(value as OnlineSourceFormat)}
      >
        <Text tag="unknown">自动识别</Text>
        <Text tag="lx">落雪 LX</Text>
        <Text tag="ceru">澜音 CeruMusic</Text>
        <Text tag="musicfree">MusicFree / BakaMusic</Text>
      </Picker>
    </Section>

    <Section
      header={<Text font="footnote" foregroundStyle="secondaryLabel">本地导入</Text>}
      footer={
        <Text font="footnote" foregroundStyle="secondaryLabel">
          从文件选择 .js 音源脚本，导入后由 APP 业务层加载并保存在本地。
        </Text>
      }
    >
      <HStack spacing={12}>
        <Button title={importBusy ? "导入中…" : "从本地导入 .js 插件"} action={() => { void pickScript() }} disabled={importBusy} />
      </HStack>
    </Section>

    <Section
      header={<Text font="footnote" foregroundStyle="secondaryLabel">在线导入</Text>}
      footer={
        <Text font="footnote" foregroundStyle="secondaryLabel">
          可填写单个 .js 插件地址，或 MusicFree 插件清单 JSON 地址批量导入。
        </Text>
      }
    >
      <TextField
        title="插件地址"
        value={url}
        onChanged={setUrl}
        prompt="https://example.com/plugin.js 或插件清单 JSON"
        keyboardType="URL"
        autocorrectionDisabled
      />
      <Button title={importBusy ? "导入中…" : "从在线地址导入"} action={() => { void importUrl() }} disabled={importBusy || !url.trim()} />
    </Section>

    <Section
      header={<Text font="footnote" foregroundStyle="secondaryLabel">
         已安装插件（{items.length}）{probe.meta.lastRunAt ? ` · 最近检测 ${probe.meta.lastRunAt.slice(11, 19)}：${probe.meta.lastOk ?? 0}/${probe.meta.lastTotal ?? 0} 平台有效` : ""}
      </Text>}
    >
      <HStack spacing={12}>
        <Button
          title={probeBusy ? "检测中…" : "检测全部"}
          action={() => { void runProbeAll() }}
          disabled={probeBusy || items.length === 0}
        />
      </HStack>
      {message ? <Text font="footnote" foregroundStyle="secondaryLabel">{message}</Text> : null}
      {items.map(item => (
        <VStack
          key={item.id}
          alignment="leading"
          spacing={4}
          trailingSwipeActions={{
            allowsFullSwipe: false,
            actions: [
              <Button
                title="检测"
                action={() => { if (!probeBusy && item.enabled) void runProbe(item.id) }}
              />,
              <Button
                title="删除插件"
                action={() => void confirmDeleteOnlineSource(item)}
              />,
            ],
          }}
        >
          <HStack spacing={12}>
            <VStack alignment="leading" spacing={2}>
              <Text font="body">{item.meta.name || item.id}</Text>
              <Text font="caption" foregroundStyle="secondaryLabel">
                {onlineSourceFormatLabel(item.meta.format)}{item.meta.version ? ` · v${item.meta.version}` : ""}
              </Text>
            </VStack>
            <Spacer />
            <Toggle
              value={item.enabled}
              onChanged={(value) => setOnlineSourceEnabled(item.id, value)}
            />
          </HStack>
          <DisclosureGroup
            title="检测面板"
            isExpanded={expandedProbeId === item.id}
            onChanged={(value) => setExpandedProbeId(value ? item.id : null)}
          >
            <VStack alignment="leading" spacing={4}>
              {(() => {
                const entry = probe.sources[item.id]
                if (!entry || !entry.platforms.length) {
                  return <Text font="caption" foregroundStyle="secondaryLabel">尚未检测</Text>
                }
                return (
                  <VStack alignment="leading" spacing={2}>
                    <Text font="caption" foregroundStyle="secondaryLabel">
                      {entry.okCount}/{entry.total} 个平台有效
                    </Text>
                    {entry.platforms.map(cell => (
                      <Text key={cell.id} font="caption" foregroundStyle={cell.level === "ok" ? "green" : (cell.level === "down" || cell.level === "fail" ? "red" : "orange")}>
                        {cell.label} · {probeLevelLabel(cell.level)}{cell.sampleCount > 0 ? ` · ${cell.avgMs || cell.lastMs} ms · ${cell.okCount}/${cell.sampleCount} 成功` : ""}{cell.lastError ? ` · ${cell.lastError}` : ""}
                      </Text>
                    ))}
                  </VStack>
                )
              })()}
            </VStack>
          </DisclosureGroup>
          {(() => {
            const entry = probe.sources[item.id]
            if (!entry || !entry.platforms.length) return null
            return entry.platforms.some(cell => cell.level === "down") ? (
              <Text font="caption" foregroundStyle="secondaryLabel">检测：{entry.okCount}/{entry.total} 平台有效（详情见检测面板）</Text>
            ) : null
          })()}
          {item.error ? <Text font="caption" foregroundStyle="red">{item.error}</Text> : null}
        </VStack>
        ))}
    </Section>
    <Section footer={
      <Text font="footnote" foregroundStyle="secondaryLabel">
        插件文件保存在 App 文档目录 folia-online-sources/，可在「文件」App 中直接查看或增删 .js 文件，列表自动遍历该文件夹。
      </Text>
    }>
      <Text font="caption" foregroundStyle="secondaryLabel">文件夹：folia-online-sources/</Text>
    </Section>
    </>
  )
}

/** Human-readable byte size for the cache rows. */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  const units = ["B", "KB", "MB", "GB"]
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / Math.pow(1024, i)
  return (i === 0 ? value : Number(value.toFixed(2))) + " " + units[i]
}

/** Human-readable local timestamp for a cache entry row. */
function formatCachedAt(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "—"
  const d = new Date(timestamp)
  if (Number.isNaN(d.getTime())) return "—"
  const pad = (n: number) => (n < 10 ? "0" + n : String(n))
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** iCloud shared-data connection and sync controls for settings. */
function CloudSettingsSection() {
  const [status, setStatus] = useState<CloudSettingsStatus>({
    icloudEnabled: false,
    connected: false,
    authorized: false,
    authorizationHint: null,
    storeId: null,
    storeName: null,
    permission: null,
    isOwner: false,
    lastSyncedAt: 0,
    lastError: null,
  })
  const [working, setWorking] = useState(false)
  const [storeIdInput, setStoreIdInput] = useState("")
  const [errorText, setErrorText] = useState("")

  useEffect(() => {
    void cloudSettingsStatus().then(setStatus)
  }, [])

  const refresh = async () => setStatus(await cloudSettingsStatus())
  const connectStore = async () => {
    setWorking(true)
    setErrorText("")
    try {
      await connectCloudSettingsStore(storeIdInput)
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error))
      console.error("Folia settings: iCloud connect failed", error)
    } finally {
      setWorking(false)
      await refresh()
    }
  }
  const disconnectStore = () => {
    setCloudStoreId(null)
    setStoreIdInput("")
    setErrorText("")
    void refresh()
  }
  const syncNow = async () => {
    setWorking(true)
    try {
      await pullSettingsFromCloud(true)
    } catch (error) {
      console.error("Folia settings: iCloud sync failed", error)
    } finally {
      setWorking(false)
      await refresh()
    }
  }
  const uploadNow = async () => {
    setWorking(true)
    try {
      await uploadSettingsToCloud()
    } catch (error) {
      console.error("Folia settings: iCloud upload failed", error)
    } finally {
      setWorking(false)
      await refresh()
    }
  }
  const canSync = status.icloudEnabled && status.connected && status.authorized && !working
  const summary = !status.icloudEnabled
    ? "iCloud 未启用，请在系统设置中登录 iCloud。"
    : !status.connected
      ? status.authorizationHint ?? "尚未创建 iCloud 数据源。"
    : !status.authorized
      ? status.authorizationHint ?? "尚未授权 iCloud 共享数据访问。"
      : `${status.storeName ?? "已连接数据源"}${status.permission ? " · " + status.permission : ""} · 最近同步 ${formatCachedAt(status.lastSyncedAt)}`

  return (
    <Section
      header={<Text font="footnote" foregroundStyle="secondaryLabel">iCloud 配置同步</Text>}
      footer={
        <Text font="footnote" foregroundStyle="secondaryLabel">
          在 Scripting → 设置 → iCloud Shared Data 中创建或获取数据源 UUID 后填入下方，连接后设置自动写入并跨设备同步。
          {status.authorizationHint ? ` ${status.authorizationHint}` : ""}
          {status.lastError ? ` 最近错误：${status.lastError}` : ""}
        </Text>
      }
    >
      <VStack spacing={4} alignment="leading">
        <Text font="footnote" foregroundStyle="secondaryLabel">{summary}</Text>
      </VStack>
      <TextField
        title="数据源 UUID"
        onChanged={setStoreIdInput}
        value={storeIdInput}
        prompt="粘贴 iCloud 共享数据源 UUID"
        autocorrectionDisabled
      />
      <HStack spacing={8}>
        {status.connected ? (
          <Button title="断开" action={disconnectStore} disabled={working} />
        ) : null}
        <Button title="连接数据源" action={() => void connectStore()} disabled={working || !status.icloudEnabled || !storeIdInput.trim()} />
        <Button title="同步" action={() => void syncNow()} disabled={!canSync} />
        <Button title="上传" action={() => void uploadNow()} disabled={!canSync} />
      </HStack>
      {errorText ? (
        <Text font="footnote" foregroundStyle="red">{errorText}</Text>
      ) : null}
      {working ? (
        <Text font="footnote" foregroundStyle="secondaryLabel">同步中…</Text>
      ) : null}
    </Section>
  )
}

/** A shortened cache key for display: keep a readable prefix and a distinguishable tail. */
function displayCacheKey(key: string): string {
  const max = 44
  return key.length <= max ? key : `${key.slice(0, 28)}…${key.slice(-12)}`
}

type CacheDetailProps = {
  label: string
  entries: CacheEntryInfo[]
  onClear: () => void
}

/**
 * Detail list for one cache category. Reached by tapping that category's row, so the row itself
 * never carries a destructive action (no more mis-taps on the whole list item).
 */
function CacheDetailView({ label, entries, onClear }: CacheDetailProps) {
  const total = entries.reduce((sum, entry) => sum + entry.size, 0)
  return (
    <Form navigationBarTitleDisplayMode="inline">
      <Section
        header={
          <Text font="footnote" foregroundStyle="secondaryLabel">
            {label} · {entries.length} 项 · {formatBytes(total)}
          </Text>
        }
        footer={
          <Text font="footnote" foregroundStyle="secondaryLabel">
            清空只作用于「{label}」，不影响其他分类。
          </Text>
        }
      >
        {entries.length === 0 ? (
          <Text font="body" foregroundStyle="secondaryLabel">暂无缓存数据</Text>
        ) : (
          entries.map((entry) => (
            <VStack key={entry.key} spacing={3} alignment="leading">
              <Text font="body">{displayCacheKey(entry.key)}</Text>
              <Text font="footnote" foregroundStyle="secondaryLabel">
                {formatBytes(entry.size)} · {entry.kind === "blob" ? "文件" : "数据"} · {formatCachedAt(entry.timestamp)}
              </Text>
            </VStack>
          ))
        )}
      </Section>
      <Section>
        <Button title={`清空${label}`} role="destructive" action={onClear} />
      </Section>
    </Form>
  )
}

/** The four cache buckets shown in the native settings sheet. */
const CACHE_ROWS: { category: CacheCategory; label: string }[] = [
  { category: "source", label: "音源缓存" },
  { category: "lyrics", label: "歌词" },
  { category: "cover", label: "封面" },
  { category: "media", label: "音频文件" },
]

const CACHE_LIMITS_GB = [0, 2, 5, 10, 20, 50]

/** Complete set of empty buckets. Never hand `undefined` to CacheDetailView (reduce/length). */
const EMPTY_CACHE_ENTRIES: Record<CacheCategory, CacheEntryInfo[]> = {
  source: [], lyrics: [], cover: [], media: [],
}

export type SettingsViewProps = {
  settings: Settings
  /** Host-owned session that keeps tab/draft/test state across sheet-content rebuilds. */
  session?: SettingsSheetSession
  /** Only the play/pause flag is needed (wake-lock decision). A primitive keeps the sheet
   * element stable across the engine's 500 ms playback-state ticks. */
  isPlaying: boolean
  hingeStatus: DeviceHingeContext["status"]
  onSettings: (next: Settings) => void
  onClose: () => void
  onDone: () => void
  onReload: () => void
  /**
   * Persist a native-owned preference and apply it. 可视化 / 播放页设置 pass the changed field
   * so the page can apply it through its exposed function without reloading; the rest use the
   * localStorage injection + reload path.
   */
  onWebPreference: (web: WebPreferences, changedField?: keyof WebPreferences) => void
  /** Test the currently edited library connection; resolves with a result message. */
  onTestConnection: (settings: Settings) => Promise<{ ok: boolean; message: string }>
  /** Clear everything the Folia page persists in the WebView (localStorage / Cache / IndexedDB). */
  onClearWebViewCache: () => void
  /** Delete stale hashed bundle files left behind by Scripting's auto-update. */
  onCleanupWebAssets: () => { scanned: number; referenced: number; removed: number; freedBytes: number; removedNames: string[]; error: string | null }
  /** Copy the whole 1-day diagnostic log to the pasteboard. */
  onCopyLogs: () => void
  /** Clear all captured diagnostic log lines. */
  onClearLogs: () => void
  /** Number of log lines currently retained. */
  logCount: number
  onTransport: (action: TransportAction) => void
  onClearDisplay: () => void
  onWakeLock: (enabled: boolean) => void
  onMixWithOthers: (enabled: boolean) => void
  cacheUsage: CacheUsage
  onRefreshCache: () => void
  /** Force a full background rescan of the cache directories (reconciles legacy files). */
  onRescanCache: () => void
  onClearCache: (category: CacheCategory) => void
  onClearAllCaches: () => void
  onMediaCache: (enabled: boolean) => void
  onCacheLimit: (gb: number) => void
  /** Server-reported Navidrome song count (getScanStatus.count), if known. */
  navidromeTotal: number | null
  /** Server-reported Lemon song count (OpenSubsonic getScanStatus.count), if known. */
  lemonTotal: number | null
  /** Number of songs synced into the app-owned queue (either backend). */
  navidromeSynced: number
}

/** Shared "server total / synced" row text for both library backends. */
function libraryTotalText(total: number | null, synced: number): string {
  if (total == null || total <= 0) return `已缓存 ${synced} 首 · 服务器未提供总数`
  if (total === synced) return `服务器 ${total} 首 · 已全部缓存`
  return `服务器 ${total} 首 · 已缓存 ${synced} 首`
}

/** Identity of the currently edited connection. A test result is only valid for this exact config. */
function connectionSignature(s: Settings): string {
  return s.musicLibraryType === "lemon"
    ? `lemon|${s.lemonUrl}|${s.lemonTls}|${s.lemonUsername}|${s.lemonPassword}`
    : `navidrome|${s.navidromeUrl}|${s.navidromeTls}|${s.navidromeUsername}|${s.navidromePassword}`
}

type TestState = { signature: string; ok: boolean; message: string }

/**
 * Fields edited locally in the sheet. Every keystroke goes into this local draft instead of
 * `props.onSettings`: the latter re-renders the whole player tree and synchronously writes
 * Storage on each character, which is what made typing feel laggy. The draft is committed to
 * Storage only when the user runs a connection test (for validation) or taps "保存".
 */
type ConnectionDraft = Pick<
  Settings,
  | "musicLibraryType"
  | "navidromeUrl" | "navidromeTls" | "navidromeUsername" | "navidromePassword"
  | "lemonUrl" | "lemonTls" | "lemonUsername" | "lemonPassword"
>

function connectionDraft(s: Settings): ConnectionDraft {
  return {
    musicLibraryType: s.musicLibraryType,
    navidromeUrl: s.navidromeUrl,
    navidromeTls: s.navidromeTls,
    navidromeUsername: s.navidromeUsername,
    navidromePassword: s.navidromePassword,
    lemonUrl: s.lemonUrl,
    lemonTls: s.lemonTls,
    lemonUsername: s.lemonUsername,
    lemonPassword: s.lemonPassword,
  }
}

/**
 * Sheet-local state that must survive the host rebuilding `sheet.content` on parent renders.
 * The player owns one session object for the lifetime of the screen and passes it down;
 * SettingsView reads/writes through it, so even a full remount restores the exact tab/state.
 */
export type SettingsSheetSession = {
  tabIndex: number
  /** Controlled TabView selection, owned by Scripting's JS runtime (not SwiftUI @State). */
  tabSelection: Observable<number> | null
  draft: ConnectionDraft | null
  testState: TestState | null
  cleanupResult: string | null
  cacheRefreshed: boolean
}

export function createSettingsSheetSession(): SettingsSheetSession {
  return {
    tabIndex: 0, tabSelection: null, draft: null, testState: null, cleanupResult: null,
    cacheRefreshed: false,
  }
}

export function resetSettingsSheetSession(session: SettingsSheetSession) {
  session.tabSelection?.setValue(0)
  session.tabIndex = 0
  session.draft = null
  session.testState = null
  session.cleanupResult = null
  session.cacheRefreshed = false
}

/** useState-shaped accessor backed by the host-owned session object. */
function useSessionState<T>(
  session: SettingsSheetSession,
  key: "tabIndex" | "draft" | "testState" | "cleanupResult",
  initial: T,
): [T, (next: T | ((prev: T) => T)) => void] {
  const store = session as unknown as Record<string, unknown>
  const [value, setValue] = useState<T>(() => (store[key] as T | undefined) ?? initial)
  const update = (next: T | ((prev: T) => T)) => {
    const base = (store[key] as T | undefined) ?? initial
    const resolved = typeof next === "function" ? (next as (prev: T) => T)(base) : next
    store[key] = resolved
    setValue(resolved)
  }
  return [value, update]
}

/** Option tables for the native preference pickers. Values match the Web stores exactly. */
const VISUALIZER_BACKGROUND_OPTIONS: { value: string; label: string }[] = [
  { value: "common", label: "通用" },
  { value: "latent", label: "潜在空间" },
  { value: "monet", label: "Monet" },
  { value: "nomand", label: "Nomand" },
  { value: "sora", label: "Sora" },
  { value: "url", label: "自定义图片" },
]
// 歌词样式（播放页歌词的视觉样式）；默认莫奈。值对齐 Web 的 `visualizer_mode`（BUILTIN_VISUALIZER_MODES 全量）。
const LYRIC_STYLE_OPTIONS: { value: string; label: string }[] = [
  { value: "monet", label: "莫奈" },
  { value: "classic", label: "流光" },
  { value: "cadenza", label: "心象" },
  { value: "partita", label: "云阶" },
  { value: "fume", label: "浮名" },
  { value: "still", label: "静止" },
  { value: "cappella", label: "群唱" },
  { value: "tilt", label: "倾诉" },
  { value: "claddagh", label: "回环" },
  { value: "diorama", label: "镜台" },
  { value: "pendolo", label: "时计" },
  { value: "sonnet", label: "商籁" },
  { value: "tempera", label: "凝彩" },
  { value: "lumiere", label: "绘光" },
  { value: "nebbia", label: "雾笺" },
  { value: "metaphor", label: "隐喻" },
  { value: "hanabi", label: "花火" },
  { value: "machi", label: "町景" },
]
const LYRIC_QUALITY_OPTIONS: { value: WebPreferences["lyricRenderQuality"]; label: string }[] = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高（推荐）" },
  { value: "ultra", label: "极高" },
]

/**
 * Stable sheet entry point. The host passes a source whose identity never changes, so the
 * `sheet.content` view is not reconstructed when settings / cache / playback state updates.
 * Rebuilding that content used to remount SettingsView and reset `tabIndex` back to tab 0
 * every time a button changed a setting. Updates flow through the subscription instead and
 * re-render SettingsView in place, preserving its tab, connection draft and test result.
 */
export type SettingsSheetSource = {
  get: () => SettingsViewProps
  subscribe: (listener: (value: SettingsViewProps) => void) => () => void
}

export function SettingsSheet(props: { source: SettingsSheetSource; session: SettingsSheetSession }) {
  const [live, setLive] = useState<SettingsViewProps>(() => props.source.get())
  useEffect(() => props.source.subscribe(setLive), [props.source])
  return <SettingsView {...live} session={props.session} />
}

const FALLBACK_SESSION = createSettingsSheetSession()

export function SettingsView(props: SettingsViewProps) {
  const s = props.settings
  const session = props.session ?? FALLBACK_SESSION
  // loadSettings() already normalises this, but the sheet may also receive freshly committed
  // settings that bypassed it. Normalising again here guarantees every Picker has a valid value
  // and no dirty type can reach the WebView injection script.
  const web = normalizeWebPreferences(s.web)
  const setWeb = <K extends keyof WebPreferences>(key: K, value: WebPreferences[K]) => {
    props.onWebPreference(normalizeWebPreferences({ ...web, [key]: value }), key)
  }
  // Local, uncommitted connection edits. Initialised from persisted settings on mount; the sheet
  // is recreated whenever it is opened, so a discarded edit never leaks back in later.
  const [draft, setDraft] = useSessionState<ConnectionDraft>(session, "draft", connectionDraft(s))
  const edited: Settings = { ...s, ...draft }
  function setField<K extends keyof ConnectionDraft>(key: K, value: ConnectionDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }))
  }
  // Cache detail rows come from the background stats store's in-memory snapshot — no directory
  // scan or JSON.parse happens during render (typing only changes `draft`, so this memo stays
  // valid). Final safety net: a complete empty bucket set keeps the sheet renderable even if a
  // future snapshot is unavailable (a missing bucket crashes CacheDetailView on reduce/length).
  const cacheDetailEntries = useMemo(() => {
    try {
      return currentCacheEntries()
    } catch (error) {
      console.log("Folia settings: cache snapshot failed " + String(error))
      return EMPTY_CACHE_ENTRIES
    }
  }, [props.cacheUsage])

  // Result of the one-tap web-asset janitor. Kept local to the sheet so the confirmation is
  // visible right under the button; no global state needs to change for a file cleanup.
  const [cleanupResult, setCleanupResult] = useSessionState<string | null>(session, "cleanupResult", null)
  const runCleanupWebAssets = () => {
    try {
      const result = props.onCleanupWebAssets()
      if (result.error != null) {
        setCleanupResult(result.error)
      } else if (result.removed === 0) {
        setCleanupResult(`无需清理，${result.referenced} 个文件都在使用中`)
      } else {
        setCleanupResult(`已清理 ${result.removed} 个旧文件，释放 ${formatBytes(result.freedBytes)}`)
      }
    } catch (error) {
      // The janitor walks the whole bundled web tree; a permission error must show a message
      // instead of escaping the button action and terminating the script.
      setCleanupResult("清理失败：" + String(error))
    }
  }

  // Connection test result is bound to the exact config that was tested. Any edit to the
  // address/TLS/credentials invalidates it, so "保存" stays disabled until the new config passes.
  const [testState, setTestState] = useSessionState<TestState | null>(session, "testState", null)
  const [testing, setTesting] = useState(false)
  const signature = connectionSignature(edited)
  const tested = testState != null && testState.ok && testState.signature === signature
  const failed = testState != null && !testState.ok && testState.signature === signature

  const runTest = async () => {
    if (testing) return
    setTesting(true)
    const candidate: Settings = { ...s, ...draft }
    const sig = connectionSignature(candidate)
    try {
      const result = await props.onTestConnection(candidate)
      setTestState({ signature: sig, ok: result.ok, message: result.message })
    } catch (error) {
      setTestState({ signature: sig, ok: false, message: "测试异常：" + String(error) })
    } finally {
      setTesting(false)
    }
  }
  const saveAndReload = () => {
    if (!tested) return
    // Commit the whole draft in one pass: saveSettings() writes synchronously, then reload()
    // reads that fresh value back from Storage (no dependence on render timing).
    props.onSettings({ ...s, ...draft })
    props.onReload()
  }
  // Ask the background stats store for a fresh (JSON-backed) snapshot whenever the sheet
  // opens. The result is published to engine.cacheUsage and flows back through props.
  useEffect(() => {
    if (session.cacheRefreshed) return
    session.cacheRefreshed = true
    try {
      props.onRefreshCache()
    } catch (error) {
      console.log("Folia settings: initial cache refresh failed " + String(error))
    }
  }, [])
  const setMediaCache = (enabled: boolean) => {
    props.onSettings({ ...s, mediaCacheEnabled: enabled })
    props.onMediaCache(enabled)
  }
  const setCacheLimit = (gb: number) => {
    props.onSettings({ ...s, mediaCacheLimitGb: gb })
    props.onCacheLimit(gb)
  }
  // `tabIndex` + `onTabIndexChanged` is an uncontrolled SwiftUI @State in Scripting's TabView
  // bridge: every host view rebuild resets that @State to the initial tab. Bind the controlled
  // `selection={Observable}` API instead — the Observable lives in the JS runtime and keeps the
  // user's tab across any sheet/content rebuild. Mirror it into the session so a remount restores
  // the same tab.
  const tabSelection = useObservable<number>(session.tabIndex)
  session.tabSelection = tabSelection
  const tabIndex = tabSelection.value
  useEffect(() => {
    session.tabIndex = tabSelection.value
  }, [tabSelection.value])
  const confirmClose = async () => {
    const confirmed = await Dialog.confirm({
      title: "关闭 Folia？",
      message: "播放将停止，锁屏播放信息一并移除。",
      cancelLabel: "取消",
      confirmLabel: "关闭应用",
    })
    if (confirmed) props.onClose()
  }
  return (
    <NavigationStack background="#09090b" toolbarVerticalBehavior="automatic" toolbarVerticalCompressionBehavior="prefersToolbarItems">
      <TabView
        selection={tabSelection}
        navigationTitle="设置"
        navigationBarTitleDisplayMode="inline"
        toolbar={
          <Toolbar>
            <ToolbarItem placement="topBarLeading" axisBehavior="verticalPreferred">
              <Button action={() => { void confirmClose() }} accessibilityLabel="关闭">
                <Image systemName="xmark" foregroundStyle="red" />
              </Button>
            </ToolbarItem>
            <ToolbarItem placement="topBarTrailing" axisBehavior="verticalPreferred">
              <Button action={props.onDone} accessibilityLabel="完成">
                <Image systemName="chevron.backward" foregroundStyle="white" />
              </Button>
            </ToolbarItem>
          </Toolbar>
        }
      >

        <Tab title="通用" systemImage="gearshape" value={0}>
          <Form>
        <CloudSettingsSection />
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">运行</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              原生播放器在后台持续发声，无需额外保活。
            </Text>
          }
        >
          <Toggle
            title="播放时保持屏幕常亮"
            value={s.keepAwake}
            onChanged={(value) => {
              props.onSettings({ ...s, keepAwake: value })
              props.onWakeLock(value && props.isPlaying)
            }}
          />
        </Section>
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">音频</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              由原生引擎发声，后台与锁屏控制更稳定；网页内的 EQ、自动混音等调音不可用。
            </Text>
          }
        >
          <Toggle
            title="与其他应用混音"
            value={s.mixWithOthers}
            onChanged={(value) => {
              props.onSettings({ ...s, mixWithOthers: value })
              props.onMixWithOthers(value)
            }}
          />
        </Section>
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">缓存管理</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              清空仅删除缓存，不会删除评论与本地曲库文件。
            </Text>
          }
        >
          <Toggle
            title="缓存歌曲"
            value={s.mediaCacheEnabled}
            onChanged={(value) => setMediaCache(value)}
          />
          <Picker
            title="缓存上限"
            value={s.mediaCacheLimitGb}
            onChanged={(value: number) => setCacheLimit(value)}
          >
            {CACHE_LIMITS_GB.map((gb) => (
              <Text key={gb} tag={gb}>
                {gb === 0 ? "不限" : `${gb} GB`}
              </Text>
            ))}
          </Picker>
          {CACHE_ROWS.map(({ category, label }) => (
            <NavigationLink
              key={category}
              destination={
                <CacheDetailView
                  label={label}
                  entries={cacheDetailEntries[category] ?? []}
                  onClear={() => props.onClearCache(category)}
                />
              }
            >
              <HStack spacing={8}>
                <Text font="body">{label}</Text>
                <Spacer />
                <Text font="footnote" foregroundStyle="secondaryLabel">
                  {formatBytes(props.cacheUsage[category])}
                </Text>
              </HStack>
            </NavigationLink>
          ))}
          <HStack spacing={8}>
            <Text font="footnote" foregroundStyle="secondaryLabel">
              已缓存歌曲 {props.cacheUsage.mediaCount}
            </Text>
            <Spacer />
            <Button title="重新扫描" action={props.onRescanCache} />
          </HStack>
          <HStack spacing={8}>
            <Button title="清空全部缓存" role="destructive" action={props.onClearAllCaches} />
          </HStack>
        </Section>
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">关于锁屏面板</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              关闭混音后 Folia 独占音频焦点，锁屏与灵动岛才显示播放面板；开启则允许与其他声音同时播放，但系统会收回面板。
            </Text>
          }
        />
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">界面</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              关闭“保持竖屏”后，画面会随设备方向旋转。
            </Text>
          }
        >
          <Toggle
            title="全屏铺满（含刘海）"
            value={s.edgeToEdge}
            onChanged={(value) => props.onSettings({ ...s, edgeToEdge: value })}
          />
          <Toggle
            title="保持竖屏"
            value={s.keepPortrait}
            onChanged={(value) => props.onSettings({ ...s, keepPortrait: value })}
          />
          {props.hingeStatus === "partiallyOpen" ? (
            <HStack spacing={6}>
              <Image systemName="ipad.landscape" foregroundStyle="secondaryLabel" font="caption" />
              <Text font="footnote" foregroundStyle="secondaryLabel">
                铰链半开：左右分屏布局
              </Text>
            </HStack>
          ) : null}
        </Section>
          </Form>
        </Tab>

        <Tab title="音源" systemImage="music.note.list" value={1}>
          <Form>
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">音乐库</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              地址只填 host:port，HTTPS 由开关控制；连接测试通过后方可保存。
            </Text>
          }
        >
          <Picker
            title="音乐库类型"
            value={draft.musicLibraryType}
            onChanged={(value: string) =>
              setField("musicLibraryType", value === "lemon" ? "lemon" : "navidrome")
            }
          >
            <Text tag="navidrome">Navidrome / Subsonic</Text>
            <Text tag="lemon">柠檬音乐</Text>
          </Picker>
        </Section>
        {draft.musicLibraryType === "navidrome" ? (
          <Section
            header={<Text font="footnote" foregroundStyle="secondaryLabel">Navidrome 音乐库</Text>}
            footer={
              <Text font="footnote" foregroundStyle="secondaryLabel">
                连接到自建 Navidrome（Subsonic）服务；密码仅存本机。
              </Text>
            }
          >
            <Toggle
              title="启用 Navidrome"
              value={s.navidromeEnabled}
              onChanged={(value) => props.onSettings({ ...s, navidromeEnabled: value })}
            />
            {s.navidromeEnabled ? (
              <HStack spacing={8}>
                <Text font="body">曲库总量</Text>
                <Spacer />
                <Text font="footnote" foregroundStyle="secondaryLabel">
                  {libraryTotalText(props.navidromeTotal, props.navidromeSynced)}
                </Text>
              </HStack>
            ) : null}
            <TextField
              title="服务器地址"
              value={hostOnly(draft.navidromeUrl)}
              onChanged={(value) => setField("navidromeUrl", value)}
              prompt="music.example.com 或 192.168.1.10:4533"
              keyboardType="URL"
              autocorrectionDisabled
            />
            <Toggle
              title="使用 HTTPS (TLS)"
              value={draft.navidromeTls}
              onChanged={(value) => setField("navidromeTls", value)}
            />
            <TextField
              title="用户名"
              value={draft.navidromeUsername}
              onChanged={(value) => setField("navidromeUsername", value)}
              autocorrectionDisabled
            />
            <SecureField
              title="密码"
              value={draft.navidromePassword}
              onChanged={(value) => setField("navidromePassword", value)}
              prompt="Navidrome 密码"
            />
            {testState != null && testState.signature === signature ? (
              <Text font="footnote" foregroundStyle={tested ? "green" : "red"}>
                {testState.message}
              </Text>
            ) : null}
            <HStack spacing={12}>
              <Button title={testing ? "测试中…" : "连接测试"} action={() => { void runTest() }} />
              <Button
                title="保存"
                action={saveAndReload}
                disabled={!tested}
              />
            </HStack>
          </Section>
        ) : (
          <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">柠檬音乐</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              连接柠檬音乐原生 API（默认端口 7983），曲库读取内置索引；密码仅存本机。
            </Text>
          }
        >
            <Toggle
              title="启用柠檬音乐"
              value={s.lemonEnabled}
              onChanged={(value) => props.onSettings({ ...s, lemonEnabled: value })}
            />
            {s.lemonEnabled ? (
              <HStack spacing={8}>
                <Text font="body">曲库总量</Text>
                <Spacer />
                <Text font="footnote" foregroundStyle="secondaryLabel">
                  {libraryTotalText(props.lemonTotal, props.navidromeSynced)}
                </Text>
              </HStack>
            ) : null}
            <TextField
              title="服务器地址"
              value={hostOnly(draft.lemonUrl)}
              onChanged={(value) => setField("lemonUrl", value)}
              prompt="192.168.1.10:7983"
              keyboardType="URL"
              autocorrectionDisabled
            />
            <Toggle
              title="使用 HTTPS (TLS)"
              value={draft.lemonTls}
              onChanged={(value) => setField("lemonTls", value)}
            />
            <TextField
              title="用户名"
              value={draft.lemonUsername}
              onChanged={(value) => setField("lemonUsername", value)}
              autocorrectionDisabled
            />
            <SecureField
              title="密码"
              value={draft.lemonPassword}
              onChanged={(value) => setField("lemonPassword", value)}
              prompt="柠檬音乐密码"
            />
            {testState != null && testState.signature === signature ? (
              <Text font="footnote" foregroundStyle={tested ? "green" : "red"}>
                {testState.message}
              </Text>
            ) : null}
            <HStack spacing={12}>
              <Button title={testing ? "测试中…" : "连接测试"} action={() => { void runTest() }} />
              <Button
                title="保存"
                action={saveAndReload}
                disabled={!tested}
              />
            </HStack>
          </Section>
        )}
          </Form>
        </Tab>

        <Tab title="网页" systemImage="globe" value={2}>
          <Form>
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">网页</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              播放器由内置网页文件启动，不依赖在线站点。自动更新可能残留旧文件，可在下方清理。
            </Text>
          }
        >
          <Button title="重新加载页面" action={props.onReload} />
          <Button title="清空网页缓存" role="destructive" action={props.onClearWebViewCache} />
          <Button title="清除未使用文件" action={runCleanupWebAssets} />
          {cleanupResult != null ? (
            <Text font="footnote" foregroundStyle="secondaryLabel">{cleanupResult}</Text>
          ) : null}
        </Section>
        <Section header={<Text font="footnote" foregroundStyle="secondaryLabel">可视化</Text>}>
          <Picker
            title="可视化透明度"
            value={web.visualizerOpacity}
            onChanged={(v: number) => setWeb("visualizerOpacity", v)}
          >
            {[0.3, 0.5, 0.7, 0.85, 1].map((v) => (
              <Text key={v} tag={v}>{Math.round(v * 100)}%</Text>
            ))}
          </Picker>
          <Picker
            title="帧率上限"
            value={web.visualizerFrameRate}
            onChanged={(v: number) => setWeb("visualizerFrameRate", v)}
          >
            {[30, 45, 60].map((v) => (
              <Text key={v} tag={v}>{v} FPS</Text>
            ))}
          </Picker>
          {/* 「可视化背景」已移入「播放页设置」作为「背景样式」。 */}
          <Picker
            title="歌词渲染质量"
            value={web.lyricRenderQuality}
            onChanged={(v: string) => setWeb("lyricRenderQuality", v as WebPreferences["lyricRenderQuality"])}
          >
            {LYRIC_QUALITY_OPTIONS.map((o) => (
              <Text key={o.value} tag={o.value}>{o.label}</Text>
            ))}
          </Picker>
        </Section>
        <Section header={<Text font="footnote" foregroundStyle="secondaryLabel">播放页设置</Text>}>
          <Picker
            title="歌词样式"
            value={web.visualizerMode}
            onChanged={(v: string) => setWeb("visualizerMode", v)}
          >
            {LYRIC_STYLE_OPTIONS.map((o) => (
              <Text key={o.value} tag={o.value}>{o.label}</Text>
            ))}
          </Picker>
          <Picker
            title="背景样式"
            value={web.visualizerBackgroundMode}
            onChanged={(v: string) => setWeb("visualizerBackgroundMode", v)}
          >
            {VISUALIZER_BACKGROUND_OPTIONS.map((o) => (
              <Text key={o.value} tag={o.value}>{o.label}</Text>
            ))}
          </Picker>
          <Toggle title="播放页透明背景" value={web.transparentPlayerBackground} onChanged={(v) => setWeb("transparentPlayerBackground", v)} />
          <Picker
            title="歌词字号"
            value={web.lyricsFontScale}
            onChanged={(v: number) => setWeb("lyricsFontScale", v)}
          >
            {[0.8, 0.9, 1, 1.1, 1.25, 1.5].map((v) => (
              <Text key={v} tag={v}>{Math.round(v * 100)}%</Text>
            ))}
          </Picker>
          <Picker
            title="字幕字号"
            value={web.subtitleFontScale}
            onChanged={(v: number) => setWeb("subtitleFontScale", v)}
          >
            {[0.8, 0.9, 1, 1.1, 1.25, 1.5].map((v) => (
              <Text key={v} tag={v}>{Math.round(v * 100)}%</Text>
            ))}
          </Picker>
          <Picker
            title="歌词时间偏移"
            value={web.lyricTimelineOffsetMs}
            onChanged={(v: number) => setWeb("lyricTimelineOffsetMs", v)}
          >
            {[-2000, -1000, -500, 0, 500, 1000, 2000].map((v) => (
              <Text key={v} tag={v}>{v === 0 ? "不调整" : `${v > 0 ? "+" : ""}${v} ms`}</Text>
            ))}
          </Picker>
          <Toggle title="显示字幕翻译" value={web.showSubtitleTranslation} onChanged={(v) => setWeb("showSubtitleTranslation", v)} />
        </Section>
          </Form>
        </Tab>

        <Tab title="支持" systemImage="questionmark.circle" value={3}>
          <Form>
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">日志（{props.logCount} 条）</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              记录播放与桥接事件，仅保留最近 1 日。
            </Text>
          }
        >
          <Button title="复制" action={props.onCopyLogs} />
          <Button title="清空" role="destructive" action={props.onClearLogs} />
        </Section>
        <Section header={<Text font="footnote" foregroundStyle="secondaryLabel">上游</Text>}>
          <Button
            title="打开 Folia 上游 Release"
            action={() => Safari.openURL("https://github.com/chthollyphile/folia-major/releases/latest")}
          />
        </Section>
          </Form>
        </Tab>

        <Tab title="插件" systemImage="puzzlepiece.extension" value={4}>
          <Form>
            <OnlineSourcesSection />
          </Form>
        </Tab>

      </TabView>
    </NavigationStack>
  )
}
