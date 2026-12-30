/**
 * Native play-queue sheet.
 *
 * Tabs:
 *   0 音源队列 — the app-owned source library queue (Navidrome / Lemon)
 *   1 插件队列 — songs imported from the search tab (Lemon / online source plugins)
 *   2 搜索     — Lemon / plugin API search with play and download actions
 *   3 已缓存   — cached songs across both queues
 *
 * Both queues are merged and pushed to Web as one `appQueue`, so Web displays and plays them
 * through the same native bridge. The header title carries the combined queue count, not a
 * footer row.
 */
import {
  Button,
  HStack,
  Image,
  List,
  Menu,
  NavigationStack,
  ProgressView,
  Picker,
  Spacer,
  Tab,
  TabView,
  Text,
  TextField,
  Toolbar,
  ToolbarItem,
  VStack,
  ZStack,
  useEffect,
  useMemo,
  useObservable,
  useRef,
  useState,
} from "scripting"
import type { QueueSnapshot, QueueTrack } from "../shared/types"
import {
  cacheAudioTrack,
  bareAudioId,
  cancelCacheDownload,
  getPlayMode,
  setPlayMode,
  type PlayMode,
} from "./nativePlayer"
import { isLemonQueueActive, resolveLemonTrackStreamUrl } from "./lemonQueue"
import { loadLemonCached } from "./lemonLibrary"
import { useNetworkOffline } from "./networkStatus"
import {
  addPluginQueueTracks,
  cachePluginTrack,
  clearPluginQueue,
  getPluginQueueSnapshot,
  playPluginQueueById,
  pluginQueueCount,
  pluginTrackFromSong,
  removePluginQueueTrack,
  subscribePluginQueue,
  type PluginQueueTrack,
} from "./pluginQueue"
import { getOnlineSources, listOnlineSourceDescriptors, searchOnlineSources } from "./onlineSourceStore"
import { lemonAddCloudDownloadTask, lemonDeleteLibraryFiles, lemonPlayUrl, readLemonConfig } from "./lemonClient"
import { mirrorFetchJson } from "./navidromeClient"
import { loadSettings } from "../shared/storage"
import { cacheDeleteAsync } from "./cacheStore"
import { removeOnlineSource } from "./onlineSourceStore"

export type QueueViewProps = {
  queue: QueueSnapshot | null
  onPlayIndex: (index: number) => void
  onDone: () => void
}

const PAGE_SIZE = 60

type QueueRowProps = {
  item: QueueTrack
  index: number
  isCurrent: boolean
  isCached: boolean
  offline: boolean
  onPlay: (index: number) => void
  onCached: (key: string) => void
  onRemove?: (item: QueueTrack) => void
}

/** 列队/搜索行统一的「更多」下拉：播放、缓存，以及柠檬/插件音源可执行的危险移除。 */
/** SwiftUI 原生圆角搜索栏：系统 roundedBorder 样式。 */
function SearchBar(props: {
  value: string
  onChanged: (value: string) => void
  prompt: string
}) {
  return (
    <TextField
      label={<Image systemName="magnifyingglass" foregroundStyle="secondaryLabel" />}
      value={props.value}
      onChanged={props.onChanged}
      prompt={props.prompt}
      textFieldStyle="roundedBorder"
    />
  )
}

function RowMoreMenu(props: {
  isCached: boolean
  downloading: boolean
  playable: boolean
  onPlay: () => void
  onCache: () => void
  onCloudDownload?: () => void
  onRemove?: () => void
}) {
  return (
    <HStack spacing={8}>
      {props.isCached ? (
        <ZStack frame={{ width: 40, height: 22 }} background={{ style: "rgba(255,255,255,0.16)", shape: { type: "rect", cornerRadius: 6 } }}>
          <Text font="caption2" foregroundStyle="white">本地</Text>
        </ZStack>
      ) : null}
      <Menu
        label={
          <ZStack frame={{ width: 36, height: 36 }} background={{ style: "rgba(255,255,255,0.10)", shape: "circle" }}>
            {props.downloading ? (
              <ProgressView progressViewStyle="circular" />
            ) : (
              <Image systemName="ellipsis.circle" foregroundStyle="white" font="body" />
            )}
          </ZStack>
        }
      >
        <Button title="播放" action={props.onPlay} disabled={!props.playable} />
        <Button title="缓存" action={props.onCache} disabled={!props.playable} />
        {props.onCloudDownload ? (
          <Button title="云端下载" action={props.onCloudDownload} />
        ) : null}
        {props.onRemove ? (
          <Button title="移除" role="destructive" action={props.onRemove} />
        ) : null}
      </Menu>
    </HStack>
  )
}

function QueueRow(props: QueueRowProps) {
  const [download, setDownload] = useState<{ loaded: number; total: number } | null>(null)
  const lastProgressAt = useRef(0)
  const item = props.item
  const isCurrent = props.isCurrent
  const blocked = props.offline && !props.isCached

  const startCache = () => {
    const id = item.id
    setDownload({ loaded: 0, total: 0 })
    lastProgressAt.current = 0
    void (async () => {
      const fresh = isLemonQueueActive() ? await resolveLemonTrackStreamUrl(id) : ""
      const src = fresh || item.streamUrl || ""
      if (!src) {
        console.log("Folia queue: no stream url to cache " + id)
        setDownload(null)
        return
      }
      const ok = await cacheAudioTrack(id, src, (loaded, total) => {
        const now = Date.now()
        if (now - lastProgressAt.current < 150) return
        lastProgressAt.current = now
        setDownload({ loaded, total })
      })
      setDownload(null)
      if (ok) props.onCached("audio_" + bareAudioId(id))
    })().catch((error) => {
      console.log("Folia queue: cache download failed " + String(error))
      setDownload(null)
    })
  }

  return (
    <HStack spacing={10} opacity={blocked ? 0.4 : 1}>
      <Button action={() => props.onPlay(props.index)} disabled={blocked}>
        <HStack spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Image systemName={isCurrent ? "waveform" : "music.note"} foregroundStyle={isCurrent ? "tintColor" : "secondaryLabel"} />
          <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text font="body" fontWeight={isCurrent ? "semibold" : "regular"} foregroundStyle={isCurrent ? "tintColor" : "label"} lineLimit={1}>
              {item.title || "未命名"}
            </Text>
            <Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1}>
              {[item.artist, item.album].filter(Boolean).join(" — ") || "未知歌手"}
            </Text>
          </VStack>
        </HStack>
      </Button>
      <Spacer />
      <RowMoreMenu
        isCached={props.isCached}
        downloading={download != null}
        playable={!blocked}
        onPlay={() => props.onPlay(props.index)}
        onCache={startCache}
        onRemove={props.onRemove ? () => props.onRemove?.(item) : undefined}
      />
    </HStack>
  )
}

type SearchResult = {
  key: string
  title: string
  artist: string
  album: string
  artwork: string
  duration: number
  target: PluginQueueTrack
}

function SearchResultRow(props: {
  item: SearchResult
  isCached: boolean
  offline: boolean
  onPlay: () => void
  onCached: (key: string) => void
  onCloudDownload?: () => void
}) {
  const [download, setDownload] = useState<{ loaded: number; total: number } | null>(null)
  const blocked = props.offline && !props.isCached

  const startCache = () => {
    setDownload({ loaded: 0, total: 0 })
    void (async () => {
      const ok = await cachePluginTrack(props.item.target.id)
      setDownload(null)
      if (ok) props.onCached("audio_" + props.item.target.id)
    })().catch((error) => {
      console.log("Folia search: cache failed", String(error))
      setDownload(null)
    })
  }

  return (
    <HStack spacing={10} opacity={blocked ? 0.4 : 1}>
      <Button action={props.onPlay} disabled={blocked}>
        <HStack spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Image systemName="music.note" foregroundStyle="secondaryLabel" />
          <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text font="body" foregroundStyle="label" lineLimit={1}>{props.item.title || "未命名"}</Text>
            <Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1}>
              {[props.item.artist, props.item.album].filter(Boolean).join(" — ") || "未知歌手"}
            </Text>
          </VStack>
        </HStack>
      </Button>
      <Spacer />
      <RowMoreMenu
        isCached={props.isCached}
        downloading={download != null}
        playable={!blocked}
        onPlay={props.onPlay}
        onCache={startCache}
        onCloudDownload={props.onCloudDownload}
      />
    </HStack>
  )
}

type PluginRowProps = {
  item: PluginQueueTrack
  index: number
  isCurrent: boolean
  isCached: boolean
  offline: boolean
  onPlay: (index: number) => void
  onCached: (key: string) => void
  onRemove: (item: PluginQueueTrack) => void
}

function PluginRow(props: PluginRowProps) {
  const [download, setDownload] = useState<{ loaded: number; total: number } | null>(null)
  const blocked = props.offline && !props.isCached
  const startCache = () => {
    setDownload({ loaded: 0, total: 0 })
    void (async () => {
      const ok = await cachePluginTrack(props.item.id)
      setDownload(null)
      if (ok) props.onCached("audio_" + props.item.id)
    })().catch((error) => {
      console.log("Folia plugin queue: cache failed", String(error))
      setDownload(null)
    })
  }
  return (
    <HStack
      spacing={10}
      opacity={blocked ? 0.4 : 1}
    >
      <Button action={() => props.onPlay(props.index)} disabled={blocked}>
        <HStack spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Image systemName={props.isCurrent ? "waveform" : "music.note"} foregroundStyle={props.isCurrent ? "tintColor" : "secondaryLabel"} />
          <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text font="body" fontWeight={props.isCurrent ? "semibold" : "regular"} foregroundStyle={props.isCurrent ? "tintColor" : "label"} lineLimit={1}>
              {props.item.title || "未命名"}
            </Text>
            <Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1}>
              {[props.item.artist, props.item.album].filter(Boolean).join(" — ") || "未知歌手"}
            </Text>
          </VStack>
        </HStack>
      </Button>
      <Spacer />
      <RowMoreMenu
        isCached={props.isCached}
        downloading={download != null}
        playable={!blocked}
        onPlay={() => props.onPlay(props.index)}
        onCache={startCache}
        onRemove={props.item.pluginId ? () => props.onRemove(props.item) : undefined}
      />
    </HStack>
  )
}

export function QueueView(props: QueueViewProps) {
  const tracks = props.queue?.tracks ?? []
  const currentId = props.queue?.currentId ?? ""
  const [mode, setMode] = useState<PlayMode>(() => getPlayMode())
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const tabSelection = useObservable<number>(0)
  const activeTab = tabSelection.value
  const offline = useNetworkOffline()

  const [pluginRevision, setPluginRevision] = useState(0)
  useEffect(() => subscribePluginQueue(() => setPluginRevision((v) => v + 1)), [])
  const pluginTracks = useMemo(() => getPluginQueueSnapshot().tracks as PluginQueueTrack[], [pluginRevision])
  const pluginCurrentId = useMemo(() => getPluginQueueSnapshot().currentId, [pluginRevision])
  const totalCount = tracks.length + pluginTracks.length

  const playRef = useRef(props.onPlayIndex)
  playRef.current = props.onPlayIndex
  const onPlay = useMemo(() => (index: number) => playRef.current(index), [])

  const [downloadedKeys, setDownloadedKeys] = useState<Set<string>>(() => new Set())
  const [cacheRevision, setCacheRevision] = useState(0)
  const [sortOrder, setSortOrder] = useState<"default" | "title" | "artist" | "album">("default")
  const cachedKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const item of tracks) {
      if (item.audioCachedAt && item.audioCachedAt > 0) keys.add("audio_" + bareAudioId(item.id))
    }
    for (const key of downloadedKeys) keys.add(key)
    return keys
  }, [tracks, downloadedKeys, cacheRevision])
  const handleCached = useMemo(
    () => (key: string) => setDownloadedKeys((prev) => (prev.has(key) ? prev : new Set(prev).add(key))),
    [],
  )
  const handleCacheRemoved = useMemo(
    () => (key: string) => {
      setDownloadedKeys((prev) => {
        if (!prev.has(key)) return prev
        const next = new Set(prev)
        next.delete(key)
        return next
      })
      setCacheRevision((value) => value + 1)
    },
    [],
  )

  // Search tab state: Lemon / plugin API search with play & download.
  const pluginChoices = useMemo(
    () => getOnlineSources().items.filter(item => item.enabled && item.meta.format !== "unknown")
      .map(item => ({ id: "plugin:" + item.id, title: "插件 · " + (item.meta.name || item.id) })),
    [pluginRevision],
  )
  const searchTargets = useMemo(
    () => [{ id: "lemon", title: "柠檬音乐" }, ...pluginChoices],
    [pluginChoices],
  )
  const [searchTarget, setSearchTarget] = useState("lemon")
  const [searchPlatform, setSearchPlatform] = useState("")
  const [searchText, setSearchText] = useState("")
  const [listQuery, setListQuery] = useState("")
  const [pluginQuery, setPluginQuery] = useState("")
  const [cachedQuery, setCachedQuery] = useState("")
  const [searchResults, setSearchResults] = useState<SearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [searchMessage, setSearchMessage] = useState("")

  /** 插件搜索时按所选插件动态列出平台（酷狗/酷我/QQ/网易/咪咕等）。 */
  const pluginPlatforms = useMemo(() => {
    if (!searchTarget.startsWith("plugin:")) return [] as Array<{ id: string; title: string }>
    const pluginId = searchTarget.slice("plugin:".length)
    const descriptor = listOnlineSourceDescriptors().find(item => item.id === pluginId)
    if (!descriptor) return [] as Array<{ id: string; title: string }>
    return Object.entries(descriptor.sources).map(([key, source]) => ({
      id: key,
      title: source.name || key,
    }))
  }, [searchTarget, pluginRevision])

  useEffect(() => {
    setSearchPlatform(pluginPlatforms[0]?.id || "")
    setSearchResults([])
  }, [searchTarget, pluginPlatforms])

  const runSearch = async () => {
    const keyword = searchText.trim()
    if (!keyword) { setSearchResults([]); setSearchMessage("请输入关键词"); return }
    setSearching(true)
    setSearchMessage("")
    setSearchResults([])
    try {
      if (searchTarget === "lemon") {
        const config = readLemonConfig(loadSettings())
        if (!config) { setSearchMessage("柠檬音乐未配置或未启用"); return }
        const envelope = await mirrorFetchJson(config, "search3", {
          query: keyword, songCount: 30, songOffset: 0, albumCount: 0, albumOffset: 0,
        })
        const songs = Array.isArray(envelope?.searchResult3?.song) ? envelope.searchResult3.song : []
        const rows: SearchResult[] = songs.map((song: any) => {
          const id = String(song.id || "")
          return {
            key: "lemon:" + id,
            title: String(song.title || ""),
            artist: String(song.artist || ""),
            album: String(song.album || ""),
            artwork: song.coverArt ? `/api/mirror/rest/getCoverArt?id=${encodeURIComponent(String(song.coverArt))}&size=300` : "",
            duration: Number(song.duration) || 0,
            target: {
              id: "lemon:" + id,
              title: String(song.title || ""),
              artist: String(song.artist || ""),
              album: String(song.album || ""),
              artwork: "",
              duration: Number(song.duration) || 0,
              streamUrl: "",
              navidromeId: "lemon:" + id,
              pluginId: "lemon",
              platform: "lemon",
              raw: song,
            },
          }
        })
        setSearchResults(rows)
        setSearchMessage(rows.length ? "" : "没有找到歌曲")
      } else {
        const pluginId = searchTarget.slice("plugin:".length)
        const result = await searchOnlineSources(keyword, {
          sourceId: pluginId,
          sourceKey: searchPlatform || undefined,
          page: 1,
          limit: 30,
        })
        const rows: SearchResult[] = result.list.map(song => {
          const target = pluginTrackFromSong(song)
          return {
            key: target.id,
            title: target.title,
            artist: target.artist,
            album: target.album,
            artwork: target.artwork,
            duration: target.duration,
            target,
          }
        })
        setSearchResults(rows)
        setSearchMessage(rows.length ? "" : "没有找到歌曲")
      }
    } catch (error) {
      setSearchMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setSearching(false)
    }
  }

  const playSearchResult = (result: SearchResult) => {
    addPluginQueueTracks([result.target])
    const pluginQueue = getPluginQueueSnapshot()
    const index = pluginQueue.tracks.findIndex(item => item.id === result.target.id)
    if (index >= 0) void playPluginQueueById(result.target.id)
  }

  /** 危险移除：cacheOnly 仅清本地缓存；cloud 调柠檬 API 云端同步移除；plugin 移除本地插件列表。 */
  const removeTrack = async (target: QueueTrack | PluginQueueTrack, mode: "cacheOnly" | "cloud" | "plugin") => {
    const pluginId = (target as PluginQueueTrack).pluginId || ""
    const raw = (target as PluginQueueTrack).raw
    const isLemon = pluginId === "lemon" || (!pluginId && isLemonQueueActive())
    const pluginName = !isLemon && pluginId
      ? (getOnlineSources().items.find(item => item.id === pluginId)?.meta.name || pluginId)
      : ""
    const ok = await Dialog.confirm({
      title: "移除",
      message: mode === "cacheOnly"
        ? `确认清除「${target.title}」的本地缓存？此操作不可撤销。`
        : mode === "cloud"
        ? `确认从柠檬音乐移除「${target.title}」并清理本地缓存？此操作不可撤销。`
        : `确认从本地插件列表移除「${pluginName}」并清理「${target.title}」的本地缓存？此操作不可撤销。`,
      confirmLabel: "移除",
    })
    if (!ok) return
    try {
      const settings = loadSettings()
      if (mode === "cloud" && isLemon) {
        const cfg = readLemonConfig(settings)
        const bare = bareAudioId(target.id)
        const path = String(raw?.path || raw?.filePath || (cfg ? loadLemonCached(cfg)?.tracks.find(track => track.id === bare)?.filePath || "" : ""))
        if (cfg && path) await lemonDeleteLibraryFiles(cfg, [path])
      } else if (mode === "plugin" && pluginId) {
        removeOnlineSource(pluginId)
      }
      const key = "audio_" + bareAudioId(target.id)
      await cacheDeleteAsync(key)
      handleCacheRemoved(key)
      if (mode === "cloud" || mode === "plugin") {
        removePluginQueueTrack(target.id)
        setPluginRevision((value) => value + 1)
      }
    } catch (error) {
      console.log("Folia queue: remove failed", String(error))
      setSearchMessage(error instanceof Error ? error.message : String(error))
    }
  }

  /** 柠檬音乐 API 搜索结果触发服务端云端下载，由柠檬主体在线音源拉流入库。 */
  const cloudDownloadLemon = async (result: SearchResult) => {
    const cfg = readLemonConfig(loadSettings())
    if (!cfg) {
      setSearchMessage("柠檬音乐未配置或未启用")
      return
    }
    const song = result.target.raw || {}
    const rawTypes = Array.isArray(song.types) ? song.types : []
    const qualities = Array.from(new Set([
      ...rawTypes.map((item: any) => String(item?.type || "").trim()).filter(Boolean),
      ...(Array.isArray(song.qualitys) ? song.qualitys.map((item: any) => String(item || "").trim()).filter(Boolean) : []),
      ...(song.suffix ? [String(song.suffix) === "flac" ? "flac" : (Number(song.bitRate) >= 300 ? "320k" : "128k")] : []),
      "flac", "320k", "128k",
    ]))
    const qualityLabels: Record<string, string> = {
      flac: "无损 FLAC", flac24bit: "Hi-Res 24bit", "320k": "高品质 320K", "128k": "标准 128K",
    }
    const index = await Dialog.actionSheet({
      title: "选择下载清晰度",
      message: `${result.title} — ${result.artist}`,
      actions: qualities.map((q) => ({ label: qualityLabels[q] || q.toUpperCase() })),
    })
    if (index == null) return
    const quality = qualities[index]
    try {
      const response = await lemonAddCloudDownloadTask(cfg, {
        ...song,
        title: result.title || song.title,
        artist: result.artist || song.artist,
        album: result.album || song.album,
        duration: song.duration ?? result.duration,
        coverArt: song.coverArt || result.target.navidromeId,
      } as Record<string, unknown>, quality)
      setSearchMessage((response as any)?.skipped === "local"
        ? "该歌曲已在柠檬音乐库中，无需云端下载"
        : `已提交云端下载（${qualityLabels[quality] || quality}）：${result.title}`)
    } catch (error) {
      console.log("Folia search: cloud download failed", String(error))
      setSearchMessage(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    setVisibleCount(PAGE_SIZE)
  }, [tracks.length, pluginTracks.length, activeTab, searchMessage])

  const changeMode = (next: PlayMode) => {
    setPlayMode(next)
    setMode(next)
  }

  const queueContent = (onlyCached: boolean) => {
    const query = (onlyCached ? cachedQuery : listQuery).trim().toLowerCase()
    const matches = (item: { title: string; artist: string; album?: string }) =>
      !query || [item.title, item.artist, item.album].some((text) => (text || "").toLowerCase().includes(query))
    const indexed = tracks
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => (!onlyCached || cachedKeys.has("audio_" + bareAudioId(item.id))) && matches(item))
    const visible = onlyCached || sortOrder === "default"
      ? indexed
      : [...indexed].sort((a, b) => {
          const key = sortOrder === "artist" ? "artist" : sortOrder === "album" ? "album" : "title"
          const left = String(a.item[key] || "")
          const right = String(b.item[key] || "")
          return left.localeCompare(right, "zh-CN")
        })
    const visiblePlugin = pluginTracks
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => (!onlyCached || cachedKeys.has("audio_" + item.id)) && matches(item))
    const pageItems = visible.slice(0, visibleCount)
    const pluginPageItems = onlyCached ? visiblePlugin.slice(0, Math.max(0, visibleCount - pageItems.length)) : []
    const combined = visible.length + visiblePlugin.length
    const shown = pageItems.length + pluginPageItems.length
    const hasMore = combined > shown
    const loadMore = () => setVisibleCount((n) => Math.min(n + PAGE_SIZE, combined))

    return (
      <List preferredColorScheme="dark">
        <VStack padding={{ horizontal: 12, vertical: 0 }}>
          <SearchBar
            value={onlyCached ? cachedQuery : listQuery}
            onChanged={onlyCached ? setCachedQuery : setListQuery}
            prompt="搜索列表歌曲 / 歌手 / 专辑"
          />
        </VStack>
        {offline ? (
          <Text font="caption2" foregroundStyle="secondaryLabel" padding={{ horizontal: 16, vertical: 6 }}>
            无网络：未缓存的歌曲已禁用
          </Text>
        ) : null}
        {combined === 0 ? (
          <HStack spacing={8} padding={{ horizontal: 12, vertical: 10 }}>
            <Image systemName={onlyCached ? "checkmark.circle" : "music.note.list"} foregroundStyle="secondaryLabel" />
            <Text font="footnote" foregroundStyle="secondaryLabel">
              {onlyCached ? "没有已缓存的歌曲" : "队列尚未同步。请打开 Folia 并开始播放，队列会自动出现在这里。"}
            </Text>
          </HStack>
        ) : (
          [
            ...pageItems.map(({ item, index }) => (
              <QueueRow
                key={item.id + "#" + index}
                item={item}
                index={index}
                isCurrent={item.id === currentId}
                isCached={cachedKeys.has("audio_" + bareAudioId(item.id))}
                offline={offline}
                onPlay={onPlay}
                onCached={handleCached}
                onRemove={onlyCached
                  ? (item) => { void removeTrack(item, "cacheOnly") }
                  : isLemonQueueActive()
                    ? (item) => { void removeTrack(item, "cloud") }
                    : undefined}
              />
            )),
            ...pluginPageItems.map(({ item, index }) => (
              <PluginRow
                key={item.id + "#" + index}
                item={item}
                index={index}
                isCurrent={item.id === pluginCurrentId}
                isCached={cachedKeys.has("audio_" + item.id)}
                offline={offline}
                onPlay={(i) => void playPluginQueueById(pluginTracks[i].id)}
                onCached={handleCached}
                onRemove={(entry) => { void removeTrack(entry, "cacheOnly") }}
              />
            )),
            hasMore ? (
              <HStack key={"__load-more__#" + visibleCount} onAppear={loadMore} spacing={8} padding={{ horizontal: 12, vertical: 14 }}>
                <ProgressView progressViewStyle="circular" />
                <Text font="footnote" foregroundStyle="secondaryLabel">加载更多</Text>
              </HStack>
            ) : null,
          ]
        )}
      </List>
    )
  }

  const pluginContent = () => (
    <List preferredColorScheme="dark">
      <VStack spacing={8} padding={{ horizontal: 12, vertical: 0 }}>
        <SearchBar value={pluginQuery} onChanged={setPluginQuery} prompt="搜索插件队列歌曲 / 歌手" />
        <HStack spacing={12} padding={{ horizontal: 4 }}>
          <Text font="caption2" foregroundStyle="secondaryLabel">来自「搜索」导入的柠檬 / 插件歌曲，统一同步到 Web 播放</Text>
          <Spacer />
          {pluginTracks.length > 0 ? (
            <Button title="清空" action={clearPluginQueue} />
          ) : null}
        </HStack>
      </VStack>
      {pluginTracks.length === 0 ? (
        <HStack spacing={8} padding={{ horizontal: 12, vertical: 10 }}>
          <Image systemName="puzzlepiece.extension" foregroundStyle="secondaryLabel" />
          <Text font="footnote" foregroundStyle="secondaryLabel">插件队列为空，请在「搜索」标签检索并播放歌曲。</Text>
        </HStack>
      ) : pluginTracks.map((item, index) => ({ item, index })).filter(({ item }) => {
        const query = pluginQuery.trim().toLowerCase()
        return !query || [item.title, item.artist, item.album].some((text) => (text || "").toLowerCase().includes(query))
      }).map(({ item, index }) => (
        <PluginRow
          key={item.id + "#" + index}
          item={item}
          index={index}
          isCurrent={item.id === pluginCurrentId}
          isCached={cachedKeys.has("audio_" + item.id)}
          offline={offline}
          onPlay={(i) => void playPluginQueueById(pluginTracks[i].id)}
          onCached={handleCached}
          onRemove={(entry) => { void removeTrack(entry, "plugin") }}
        />
      ))}
    </List>
  )

  const searchContent = () => (
    <List preferredColorScheme="dark">
      <VStack spacing={10} padding={{ horizontal: 12, vertical: 0 }}>
        <SearchBar value={searchText} onChanged={setSearchText} prompt="搜索柠檬 / 插件歌曲" />
        <HStack spacing={10}>
          <Text font="caption2" foregroundStyle="secondaryLabel">音源</Text>
          <Spacer />
          <Picker title="音源" value={searchTarget} onChanged={(value: string) => setSearchTarget(value)}>
            {searchTargets.map((entry) => (
              <Text key={entry.id} tag={entry.id}>{entry.title}</Text>
            ))}
          </Picker>
        </HStack>
        {pluginPlatforms.length > 0 ? (
          <HStack spacing={10}>
            <Text font="caption2" foregroundStyle="secondaryLabel">平台</Text>
            <Spacer />
            <Picker title="平台" value={searchPlatform} onChanged={(value: string) => setSearchPlatform(value)}>
              {pluginPlatforms.map((entry) => (
                <Text key={entry.id} tag={entry.id}>{entry.title}</Text>
              ))}
            </Picker>
          </HStack>
        ) : null}
        <HStack spacing={10}>
          <Button title={searching ? "搜索中…" : "搜索"} action={() => { void runSearch() }} disabled={searching} />
          <Spacer />
          {searchMessage.length > 0 ? (
            <Text font="caption2" foregroundStyle="secondaryLabel" lineLimit={1}>{searchMessage}</Text>
          ) : null}
        </HStack>
      </VStack>
      {searchResults.map((result) => (
        <SearchResultRow
          key={result.key}
          item={result}
          isCached={cachedKeys.has("audio_" + result.target.id)}
          offline={offline}
          onPlay={() => playSearchResult(result)}
          onCached={handleCached}
          onCloudDownload={searchTarget === "lemon" ? () => { void cloudDownloadLemon(result) } : undefined}
        />
      ))}
    </List>
  )

  return (
    <NavigationStack
      background="#09090b"
      toolbarVerticalBehavior="automatic"
      toolbarVerticalCompressionBehavior="prefersToolbarItems"
    >
      <TabView
        selection={tabSelection}
        navigationTitle={`播放列队（${totalCount}）`}
        navigationBarTitleDisplayMode="inline"
        toolbar={
          <Toolbar>
            {activeTab === 0 ? (
              <ToolbarItem placement="topBarTrailing" axisBehavior="verticalPreferred">
                <Menu
                  label={
                    <ZStack frame={{ width: 36, height: 36 }} background={{ style: "rgba(255,255,255,0.10)", shape: "circle" }}>
                      <Image systemName="arrow.up.arrow.down" foregroundStyle="white" font="body" />
                    </ZStack>
                  }
                >
                  <Button title="默认顺序" action={() => setSortOrder("default")} />
                  <Button title="按歌名排序" action={() => setSortOrder("title")} />
                  <Button title="按歌手排序" action={() => setSortOrder("artist")} />
                  <Button title="按专辑排序" action={() => setSortOrder("album")} />
                </Menu>
              </ToolbarItem>
            ) : null}
            <ToolbarItem placement="topBarTrailing" axisBehavior="verticalPreferred">
              <Button action={props.onDone} accessibilityLabel="关闭">
                <Image systemName="xmark" foregroundStyle="white" />
              </Button>
            </ToolbarItem>
          </Toolbar>
        }
      >
        <Tab title="列表" systemImage="list.bullet" value={0}>
          {queueContent(false)}
        </Tab>
        <Tab title="插件" systemImage="puzzlepiece.extension" value={1}>
          {pluginContent()}
        </Tab>
        <Tab title="本地" systemImage="arrow.down.to.line" value={2}>
          {queueContent(true)}
        </Tab>
        <Tab title="搜索" systemImage="magnifyingglass" value={3}>
          {searchContent()}
        </Tab>
      </TabView>
    </NavigationStack>
  )
}
