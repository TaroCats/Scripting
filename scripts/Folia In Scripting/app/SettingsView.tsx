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
} from "scripting"
import { cacheEntries, type CacheEntryInfo } from "./cacheStore"
import { formatTime } from "../shared/storage"
import type { CacheCategory, CacheUsage, DeviceHingeContext, PlaybackState, Settings, TransportAction } from "../shared/types"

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
            每一条是 App 缓存目录中的一个独立条目。清空只作用于「{label}」，不影响其他分类。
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
}

export function SettingsView(props: SettingsViewProps) {
  const s = props.settings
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
          message: <Text font="footnote">正在播放的内容会停止，锁屏/灵动岛的播放信息也会消失。</Text>,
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
              播放器已从脚本内置的网页文件启动，不依赖在线站点。音乐搜索、歌单与 AI 配色仍需联网。
            </Text>
          }
        >
          <Button title="重新加载页面" action={props.onReload} />
        </Section>

        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">运行</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              后台保活会占用系统的后台音频资源，关掉后切到后台可能被系统挂起。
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
              播放器始终由 Scripting 原生引擎发声，后台播放与锁屏控制更稳定。网页内的 EQ、自动混音与分轨调音在原生模式下不可用。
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
              缓存占用与清理由网页端执行，这里直接操控同一份数据。清空不会删除歌曲评论与本地曲库文件。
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
                  entries={cacheEntries(category)}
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
          header={<Text font="footnote" foregroundStyle="secondaryLabel">Navidrome 音乐库</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              填入自建 Navidrome（Subsonic）服务后重新加载页面，Folia 会用这组地址与账号解析并加载音乐库。密码仅保存在本机并随请求下发，不上传第三方。
            </Text>
          }
        >
          <Toggle
            title="启用 Navidrome"
            value={s.navidromeEnabled}
            onChanged={(value) => props.onSettings({ ...s, navidromeEnabled: value })}
          />
          <TextField
            title="服务器地址"
            value={s.navidromeUrl}
            onChanged={(value) => props.onSettings({ ...s, navidromeUrl: value })}
            prompt="https://music.example.com"
            keyboardType="URL"
            autocorrectionDisabled
          />
          <TextField
            title="用户名"
            value={s.navidromeUsername}
            onChanged={(value) => props.onSettings({ ...s, navidromeUsername: value })}
            autocorrectionDisabled
          />
          <SecureField
            title="密码"
            value={s.navidromePassword}
            onChanged={(value) => props.onSettings({ ...s, navidromePassword: value })}
            prompt="Navidrome 密码"
          />
          <Button title="保存并重新加载页面" action={props.onReload} />
        </Section>
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">关于锁屏面板</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              「与其他应用混音」关闭时，Folia 独占音频焦点，锁屏/灵动岛才会显示播放面板。打开它可让 Folia 与其他声音同时播放，但系统会收回播放面板。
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
