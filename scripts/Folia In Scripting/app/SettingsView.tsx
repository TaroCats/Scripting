/** Settings sheet: URL, runtime toggles, upstream link and manual transport controls. */
import {
  Button,
  Form,
  HStack,
  Image,
  NavigationLink,
  NavigationStack,
  Picker,
  Section,
  SecureField,
  Spacer,
  Text,
  TextField,
  Toggle,
  VStack,
  useEffect,
  useMemo,
  useState,
} from "scripting"
import { allCacheEntries, type CacheEntryInfo } from "./cacheStore"
import { formatTime, hostOnly, withScheme } from "../shared/storage"
import type { CacheCategory, CacheUsage, DeviceHingeContext, PlaybackState, Settings, TransportAction, WebPreferences } from "../shared/types"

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

/** The six cache buckets Folia keeps, in the same order as the old web 缓存详情 sheet. */
const CACHE_ROWS: { category: CacheCategory; label: string }[] = [
  { category: "playlist", label: "歌单数据" },
  { category: "lyrics", label: "歌词" },
  { category: "cover", label: "封面" },
  { category: "media", label: "音频文件" },
  { category: "analysis", label: "分析数据" },
  { category: "volumeBalance", label: "智能平衡数据" },
]

const CACHE_LIMITS_GB = [0, 2, 5, 10, 20, 50]

export type SettingsViewProps = {
  settings: Settings
  now: PlaybackState | null
  confirmClose: boolean
  hingeStatus: DeviceHingeContext["status"]
  onSettings: (next: Settings) => void
  onConfirmClose: (value: boolean) => void
  onClose: () => void
  onDone: () => void
  onReload: () => void
  /** Persist a native-owned preference and inject it into the page immediately (then reload). */
  onWebPreference: (web: WebPreferences) => void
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
  onBackgroundAudio: (enabled: boolean) => void
  onWakeLock: (enabled: boolean) => void
  onMixWithOthers: (enabled: boolean) => void
  cacheUsage: CacheUsage
  onRefreshCache: () => void
  onClearCache: (category: CacheCategory) => void
  onClearAllCaches: () => void
  onMediaCache: (enabled: boolean) => void
  onCacheLimit: (gb: number) => void
  /** Server-reported Navidrome song count (getScanStatus.count), if known. */
  navidromeTotal: number | null
  /** Server-reported Lemon song count (/api/tag/scan), if known. */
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

/** Option tables for the native preference pickers. Values match the Web stores exactly. */
const VISUALIZER_BACKGROUND_OPTIONS: { value: string; label: string }[] = [
  { value: "common", label: "通用" },
  { value: "latent", label: "潜在空间" },
  { value: "monet", label: "Monet" },
  { value: "nomand", label: "Nomand" },
  { value: "sora", label: "Sora" },
  { value: "url", label: "自定义图片" },
]
const LYRIC_QUALITY_OPTIONS: { value: WebPreferences["lyricRenderQuality"]; label: string }[] = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高（推荐）" },
  { value: "ultra", label: "极高" },
]

export function SettingsView(props: SettingsViewProps) {
  const s = props.settings
  const web = s.web
  const setWeb = <K extends keyof WebPreferences>(key: K, value: WebPreferences[K]) => {
    props.onWebPreference({ ...web, [key]: value })
  }
  // Local, uncommitted connection edits. Initialised from persisted settings on mount; the sheet
  // is recreated whenever it is opened, so a discarded edit never leaks back in later.
  const [draft, setDraft] = useState<ConnectionDraft>(() => connectionDraft(s))
  const edited: Settings = { ...s, ...draft }
  function setField<K extends keyof ConnectionDraft>(key: K, value: ConnectionDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }))
  }
  // Cache detail rows used to call cacheEntries() during every render — six synchronous directory
  // scans + JSON reads per keystroke. Snapshot them once per cache refresh instead; typing only
  // changes `draft`, so this memo stays valid and the disk is never touched while typing.
  const cacheDetailEntries = useMemo(() => allCacheEntries(), [props.cacheUsage])

  // Result of the one-tap web-asset janitor. Kept local to the sheet so the confirmation is
  // visible right under the button; no global state needs to change for a file cleanup.
  const [cleanupResult, setCleanupResult] = useState<string | null>(null)
  const runCleanupWebAssets = () => {
    const result = props.onCleanupWebAssets()
    if (result.error != null) {
      setCleanupResult(result.error)
    } else if (result.removed === 0) {
      setCleanupResult(`无需清理，${result.referenced} 个文件都在使用中`)
    } else {
      setCleanupResult(`已清理 ${result.removed} 个旧文件，释放 ${formatBytes(result.freedBytes)}`)
    }
  }

  // Connection test result is bound to the exact config that was tested. Any edit to the
  // address/TLS/credentials invalidates it, so "保存" stays disabled until the new config passes.
  const [testState, setTestState] = useState<TestState | null>(null)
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
  // Ask the page for a fresh cache snapshot whenever the settings sheet opens. The answer
  // arrives over the bridge and updates engine.cacheUsage, which flows back through props.
  useEffect(() => {
    props.onRefreshCache()
  }, [])
  const setMediaCache = (enabled: boolean) => {
    props.onSettings({ ...s, mediaCacheEnabled: enabled })
    props.onMediaCache(enabled)
  }
  const setCacheLimit = (gb: number) => {
    props.onSettings({ ...s, mediaCacheLimitGb: gb })
    props.onCacheLimit(gb)
  }
  return (
    <NavigationStack background="#09090b">
      <Form
        navigationBarTitleDisplayMode="inline"
        toolbar={{
          topBarLeading: <Button title="关闭" action={() => props.onConfirmClose(true)} />,
          principal: (
            <Text font="headline" fontWeight="semibold">
              设置
            </Text>
          ),
          topBarTrailing: <Button title="完成" action={props.onDone} />,
        }}
        confirmationDialog={{
          title: "关闭 Folia？",
          message: <Text font="footnote">播放将停止，锁屏播放信息一并移除。</Text>,
          isPresented: props.confirmClose,
          onChanged: props.onConfirmClose,
          actions: (
            <VStack>
              <Button title="关闭应用" role="destructive" action={props.onClose} />
              <Button title="取消" role="cancel" action={() => props.onConfirmClose(false)} />
            </VStack>
          ),
        }}
      >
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

        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">运行</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              关闭后切到后台可能被系统挂起。
            </Text>
          }
        >
          <Toggle
            title="后台保活"
            value={s.backgroundAudio}
            onChanged={(value) => {
              props.onSettings({ ...s, backgroundAudio: value })
              props.onBackgroundAudio(value)
            }}
          />
          <Toggle
            title="播放时保持屏幕常亮"
            value={s.keepAwake}
            onChanged={(value) => {
              props.onSettings({ ...s, keepAwake: value })
              props.onWakeLock(value && (props.now?.playing ?? false))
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
                  entries={cacheDetailEntries[category]}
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
            <Button title="清空全部缓存" role="destructive" action={props.onClearAllCaches} />
          </HStack>
        </Section>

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
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">关于锁屏面板</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              关闭混音后 Folia 独占音频焦点，锁屏与灵动岛才显示播放面板；开启则允许与其他声音同时播放，但系统会收回面板。
            </Text>
          }
        />

        <Section title="界面">
          <Toggle
            title="全屏铺满（含刘海）"
            value={s.edgeToEdge}
            onChanged={(value) => props.onSettings({ ...s, edgeToEdge: value })}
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

        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">主题与外观</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              设置只保存在 App，改值后立即同步到网页并重新载入。
            </Text>
          }
        >
          <Toggle title="跟随系统主题" value={web.followSystemTheme} onChanged={(v) => setWeb("followSystemTheme", v)} />
          <Toggle title="使用浅色主题" value={web.lightTheme} onChanged={(v) => setWeb("lightTheme", v)} />
          <Toggle title="首页动态背景" value={web.homeDynamicBackground} onChanged={(v) => setWeb("homeDynamicBackground", v)} />
          <Toggle title="封面色作为背景" value={web.coverColorBackground} onChanged={(v) => setWeb("coverColorBackground", v)} />
          <Toggle title="静态模式" value={web.staticMode} onChanged={(v) => setWeb("staticMode", v)} />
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
          <Picker
            title="可视化背景"
            value={web.visualizerBackgroundMode}
            onChanged={(v: string) => setWeb("visualizerBackgroundMode", v)}
          >
            {VISUALIZER_BACKGROUND_OPTIONS.map((o) => (
              <Text key={o.value} tag={o.value}>{o.label}</Text>
            ))}
          </Picker>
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

        <Section header={<Text font="footnote" foregroundStyle="secondaryLabel">资料库与卡片</Text>}>
          <Picker
            title="资料库布局"
            value={web.latticeWallForm}
            onChanged={(v: string) => setWeb("latticeWallForm", v === "radio" ? "radio" : "poster")}
          >
            <Text tag="poster">海报墙</Text>
            <Text tag="radio">电台列表</Text>
          </Picker>
          <Toggle title="画面暗角" value={web.latticeVignette} onChanged={(v) => setWeb("latticeVignette", v)} />
          <Toggle title="电台隐藏待播" value={web.latticeRadioHideUpcoming} onChanged={(v) => setWeb("latticeRadioHideUpcoming", v)} />
          <Picker
            title="海报色调强度"
            value={web.latticePosterTintIntensity}
            onChanged={(v: number) => setWeb("latticePosterTintIntensity", v)}
          >
            {[0, 0.25, 0.5, 0.75, 1].map((v) => (
              <Text key={v} tag={v}>{Math.round(v * 100)}%</Text>
            ))}
          </Picker>
          <Toggle title="封面满铺卡片" value={web.gridFullBleedCover} onChanged={(v) => setWeb("gridFullBleedCover", v)} />
          <Toggle title="方形卡片" value={web.gridSquareCards} onChanged={(v) => setWeb("gridSquareCards", v)} />
          <Picker
            title="最小卡片缩放"
            value={web.gridMinCardScale}
            onChanged={(v: number) => setWeb("gridMinCardScale", v)}
          >
            {[0.5, 0.6, 0.72, 0.85, 1].map((v) => (
              <Text key={v} tag={v}>{Math.round(v * 100)}%</Text>
            ))}
          </Picker>
          <Picker
            title="最小卡片透明度"
            value={web.gridMinCardOpacity}
            onChanged={(v: number) => setWeb("gridMinCardOpacity", v)}
          >
            {[0.3, 0.45, 0.55, 0.7, 1].map((v) => (
              <Text key={v} tag={v}>{Math.round(v * 100)}%</Text>
            ))}
          </Picker>
        </Section>

        <Section header={<Text font="footnote" foregroundStyle="secondaryLabel">播放页与歌词</Text>}>
          <Picker
            title="底部控制栏偏移"
            value={web.playerBottomBarOffset}
            onChanged={(v: number) => setWeb("playerBottomBarOffset", v)}
          >
            {[0, 10, 20, 30, 40].map((v) => (
              <Text key={v} tag={v}>{v} pt</Text>
            ))}
          </Picker>
          <Toggle title="自动隐藏控制栏" value={web.autoHidePlayerChrome} onChanged={(v) => setWeb("autoHidePlayerChrome", v)} />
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
          <Toggle title="本地歌词优先" value={web.localLyricsPriority} onChanged={(v) => setWeb("localLyricsPriority", v)} />
          <Toggle title="显示字幕翻译" value={web.showSubtitleTranslation} onChanged={(v) => setWeb("showSubtitleTranslation", v)} />
        </Section>

        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">日志</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              记录播放与桥接事件，仅保留最近 1 日。
            </Text>
          }
        >
          <HStack spacing={8}>
            <Text font="body">日志（{props.logCount} 条）</Text>
            <Spacer />
            <Button title="复制" action={props.onCopyLogs} />
            <Button title="清空" role="destructive" action={props.onClearLogs} />
          </HStack>
        </Section>

        <Section header={<Text font="footnote" foregroundStyle="secondaryLabel">上游</Text>}>
          <Button
            title="打开 Folia 上游 Release"
            action={() => Safari.openURL("https://github.com/chthollyphile/folia-major/releases/latest")}
          />
        </Section>
      </Form>
    </NavigationStack>
  )
}
