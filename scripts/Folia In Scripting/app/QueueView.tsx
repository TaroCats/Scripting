/**
 * Native play-queue sheet.
 *
 * All four header controls (search / shuffle / repeat / close) are round icon buttons in the
 * same Folia visual language as the Web panel: a pure SF-symbol glyph, no text label, a subtle
 * glass fill, and an accent-tinted active state. The header is a sibling of the List, not part
 * of it, so it stays put while only the rows scroll.
 *
 * Cache state is deliberately split: the row's THREE-STATE cache button (idle / downloading /
 * cached) owns its own progress state inside QueueRow, so a progress tick re-renders exactly one
 * row instead of the whole 1700-row list. The parent only recomputes the cached-id set when the
 * queue or a completed download changes it.
 */
import {
  Button,
  HStack,
  Image,
  List,
  NavigationStack,
  ProgressView,
  Spacer,
  Text,
  TextField,
  Toolbar,
  ToolbarItem,
  VStack,
  ZStack,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "scripting"
import type { QueueSnapshot, QueueTrack } from "../shared/types"
import {
  cacheAudioTrack,
  cancelCacheDownload,
  getPlayMode,
  setPlayMode,
  type PlayMode,
} from "./nativePlayer"
import { isLemonQueueActive, resolveLemonTrackStreamUrl } from "./lemonQueue"
import { useNetworkOffline } from "./networkStatus"

export type QueueViewProps = {
  queue: QueueSnapshot | null
  onPlayIndex: (index: number) => void
  onDone: () => void
}

/**
 * Rows rendered per page. The native List already recycles off-screen cells, but the JS bridge
 * still has to build a VirtualNode tree for every child we hand it. With ~1700 songs that is a
 * large up-front cost, so we only materialise one page at a time and append the next as the user
 * reaches a sentinel row. Keep this modest: it bounds the per-render JS tree size.
 */
const PAGE_SIZE = 60

/**
 * Folia-style round icon button: pure glyph, no caption, 36px glass circle. The active state
 * brightens the fill and tints the glyph with `tintColor` — the same visual contract the Web
 * queue uses for its accent-highlighted controls, and the app's floating chrome uses for its
 * 40px circles. Keeping it one component guarantees the four buttons stay pixel-identical.
 */
function QueueIconButton(props: {
  systemName: string
  label: string
  active?: boolean
  action: () => void
}) {
  const active = props.active === true
  return (
    <Button action={props.action} buttonStyle="plain" accessibilityLabel={props.label}>
      <ZStack
        frame={{ width: 36, height: 36 }}
        background={{
          style: active ? "rgba(255,255,255,0.20)" : "rgba(255,255,255,0.10)",
          shape: "circle",
        }}
      >
        <Image
          systemName={props.systemName}
          foregroundStyle={active ? "tintColor" : "white"}
          font="body"
        />
      </ZStack>
    </Button>
  )
}

type QueueRowProps = {
  item: QueueTrack
  index: number
  isCurrent: boolean
  isCached: boolean
  offline: boolean
  onPlay: (index: number) => void
  /** Download finished successfully — report the key so the parent can update the badge incrementally. */
  onCached: (key: string) => void
}

/**
 * One queue row with its own cache button. Progress lives HERE (not in the parent), so the
 * periodic progress ticks re-render only this row. The three states share one 36px button slot:
 *   idle        -> download glyph, tap starts the download
 *   downloading -> circular progress ring + cancel glyph, tap cancels in place (no % text —
 *                  it would cover the glyph in the middle of the ring)
 *   cached      -> a static "本地" rounded-rectangle badge
 */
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
      // A Lemon snapshot's streamUrl was hydrated from the in-memory auth token before the first
      // login (empty token), so a manual download must ask for a fresh ticket — exactly like
      // playAt() does. Navidrome rows hold the complete getStreamUrl() URL already.
      const fresh = isLemonQueueActive() ? await resolveLemonTrackStreamUrl(id) : ""
      const src = fresh || item.streamUrl || ""
      if (!src) {
        console.log("Folia queue: no stream url to cache " + id)
        setDownload(null)
        return
      }
      const ok = await cacheAudioTrack(id, src, (loaded, total) => {
        // Throttle to ~7 updates/sec. Combined with per-row state this keeps a long list smooth.
        const now = Date.now()
        if (now - lastProgressAt.current < 150) return
        lastProgressAt.current = now
        setDownload({ loaded, total })
      })
      setDownload(null)
      if (ok) props.onCached("audio_" + id)
    })().catch((error) => {
      console.log("Folia queue: cache download failed " + String(error))
      setDownload(null)
    })
  }

  const stopCache = () => {
    cancelCacheDownload(item.id)
    setDownload(null)
  }

  return (
    <HStack spacing={10} opacity={blocked ? 0.4 : 1}>
      {/* Play target and cache control are siblings, never nested Buttons — a nested Button would
          be swallowed by the row tap and reintroduce the old misfire. */}
      <Button
        action={() => props.onPlay(props.index)}
        buttonStyle="plain"
        accessibilityLabel="播放"
        disabled={blocked}
      >
        <HStack spacing={10}>
          <Image
            systemName={isCurrent ? "waveform" : "music.note"}
            foregroundStyle={isCurrent ? "tintColor" : "secondaryLabel"}
          />
          <VStack alignment="leading" spacing={2}>
            <Text
              font="body"
              fontWeight={isCurrent ? "semibold" : "regular"}
              foregroundStyle={isCurrent ? "tintColor" : "label"}
            >
              {item.title || "未命名"}
            </Text>
            <Text font="caption" foregroundStyle="secondaryLabel">
              {[item.artist, item.album].filter(Boolean).join(" — ") || "未知歌手"}
            </Text>
          </VStack>
        </HStack>
      </Button>
      <Spacer />
      {props.isCached ? (
        // Cached: a small rounded-rectangle "本地" badge, matching the Folia glass look.
        <ZStack
          frame={{ width: 40, height: 22 }}
          background={{
            style: "rgba(255,255,255,0.16)",
            shape: { type: "rect", cornerRadius: 6 },
          }}
        >
          <Text font="caption2" foregroundStyle="white">本地</Text>
        </ZStack>
      ) : download != null ? (
        // Downloading: circular ring outside, a cancel glyph in the middle. NO percent text.
        <Button action={stopCache} buttonStyle="plain" accessibilityLabel="取消缓存">
          <ZStack
            frame={{ width: 36, height: 36 }}
            background={{ style: "rgba(255,255,255,0.16)", shape: "circle" }}
          >
            <ProgressView
              value={download.total > 0 ? Math.min(download.loaded, download.total) : undefined}
              total={download.total > 0 ? download.total : undefined}
              progressViewStyle="circular"
            />
            <Image systemName="xmark" foregroundStyle="white" font="caption2" />
          </ZStack>
        </Button>
      ) : (
        // Not cached: round download button in the same 36px language as the header.
        <Button action={startCache} buttonStyle="plain" accessibilityLabel="缓存歌曲" disabled={blocked}>
          <ZStack
            frame={{ width: 36, height: 36 }}
            background={{ style: "rgba(255,255,255,0.10)", shape: "circle" }}
          >
            <Image systemName="arrow.down.to.line" foregroundStyle="white" font="body" />
          </ZStack>
        </Button>
      )}
    </HStack>
  )
}

export function QueueView(props: QueueViewProps) {
  const tracks = props.queue?.tracks ?? []
  const currentId = props.queue?.currentId ?? ""
  const [query, setQuery] = useState("")
  const [searchOpen, setSearchOpen] = useState(false)
  const [mode, setMode] = useState<PlayMode>(() => getPlayMode())
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [cachedOnly, setCachedOnly] = useState(false)
  const offline = useNetworkOffline()

  // Stable callbacks behind refs: the sheet is memoised in PlayerView, but its inline handlers
  // are rebuilt whenever engine.queue changes. Holding them in refs keeps each QueueRow's props
  // referentially stable so a current-index change only flips the highlighted rows.
  const playRef = useRef(props.onPlayIndex)
  playRef.current = props.onPlayIndex
  const onPlay = useMemo(() => (index: number) => playRef.current(index), [])

  // The "本地" badge now comes from the persisted flag carried on each queue row
  // (`audioCachedAt`, written into the source library JSON by nativePlayer). The sheet no longer
  // scans media_cache on open — the queue is generated straight from the catalogue cache. A tiny
  // local override set gives immediate feedback for a download that just completed; the queue
  // module refreshes the snapshot from the library JSON once the flag is persisted.
  const [downloadedKeys, setDownloadedKeys] = useState<Set<string>>(() => new Set())
  const cachedKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const item of tracks) {
      if (item.audioCachedAt && item.audioCachedAt > 0) keys.add("audio_" + item.id)
    }
    for (const key of downloadedKeys) keys.add(key)
    return keys
  }, [tracks, downloadedKeys])

  const handleCached = useMemo(
    () => (key: string) => setDownloadedKeys((prev) => (prev.has(key) ? prev : new Set(prev).add(key))),
    [],
  )

  // Keep the ORIGINAL queue index on every row. Tapping a filtered row must play that exact
  // song in the app-owned queue, not the song at the same position in the unfiltered list.
  // Memoised on [tracks, keyword]: both queue modules now reuse the tracks array on a current
  // index change, so typing a search or skipping a song no longer re-maps the whole 2000-row list.
  const keyword = query.trim().toLowerCase()
  const visible = useMemo(
    () => tracks
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => {
        if (cachedOnly && !cachedKeys.has("audio_" + item.id)) return false
        if (!keyword) return true
        return [item.title, item.artist, item.album]
          .some((field) => (field || "").toLowerCase().includes(keyword))
      }),
    [tracks, keyword, cachedOnly, cachedKeys],
  )

  // Reset the window whenever the filter or the underlying queue changes, so a fresh search or a
  // rebuilt queue always starts from page one instead of inheriting a deep scroll offset.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE)
  }, [keyword, cachedOnly, tracks.length])

  // Only materialise a bounded page of VirtualNodes. Native List recycles the off-screen cells;
  // this caps the JS-side tree so rebuilding on each progress tick / state change stays cheap.
  const pageItems = useMemo(() => visible.slice(0, visibleCount), [visible, visibleCount])
  const hasMore = visible.length > visibleCount
  const loadMore = () => setVisibleCount((n) => Math.min(n + PAGE_SIZE, visible.length))

  const shuffleOn = mode === "shuffle"
  const repeatOneOn = mode === "repeatOne"

  const changeMode = (next: PlayMode) => {
    setPlayMode(next)
    setMode(next)
  }

  // The search glyph toggles an inline field (collapsed by default so the header stays compact,
  // matching the Web panel's icon-only button row). Closing search clears the filter.
  const toggleSearch = () => {
    if (searchOpen) setQuery("")
    setSearchOpen(!searchOpen)
  }

  return (
    <NavigationStack
      toolbarVerticalBehavior="automatic"
      toolbarVerticalCompressionBehavior="prefersToolbarItems"
    >
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        preferredColorScheme="dark"
        navigationTitle="播放队列"
        navigationBarTitleDisplayMode="inline"
        toolbar={
          <Toolbar>
            <ToolbarItem placement="topBarTrailing" axisBehavior="verticalPreferred">
              <QueueIconButton
                systemName="magnifyingglass"
                label="搜索"
                active={searchOpen}
                action={toggleSearch}
              />
            </ToolbarItem>
            <ToolbarItem placement="topBarTrailing" axisBehavior="verticalPreferred">
              <QueueIconButton
                systemName="checkmark.circle"
                label="只看已缓存"
                active={cachedOnly}
                action={() => setCachedOnly((value) => !value)}
              />
            </ToolbarItem>
            <ToolbarItem placement="topBarTrailing" axisBehavior="verticalPreferred">
              <QueueIconButton
                systemName="xmark"
                label="关闭"
                action={props.onDone}
              />
            </ToolbarItem>
          </Toolbar>
        }
      >
        <VStack spacing={10} padding={{ horizontal: 16, vertical: 10 }}>
          <Text font="caption" foregroundStyle="secondaryLabel">
            {(keyword || cachedOnly) ? `${visible.length}/${tracks.length} 首` : `${tracks.length} 首`}
          </Text>
          {offline ? (
            <Text font="caption2" foregroundStyle="secondaryLabel">无网络：未缓存的歌曲已禁用</Text>
          ) : null}

          {searchOpen ? (
            <TextField
              label={<Image systemName="magnifyingglass" foregroundStyle="secondaryLabel" />}
              value={query}
              onChanged={setQuery}
              prompt="搜索标题 / 歌手 / 专辑"
              autocorrectionDisabled
            />
          ) : null}
        </VStack>

        <List>
          {visible.length === 0 ? (
            <HStack spacing={8} padding={{ horizontal: 12, vertical: 10 }}>
              <Image
                systemName={keyword ? "magnifyingglass" : cachedOnly ? "checkmark.circle" : "music.note.list"}
                foregroundStyle="secondaryLabel"
              />
              <Text font="footnote" foregroundStyle="secondaryLabel">
                {keyword
                  ? "没有匹配的歌曲"
                  : cachedOnly
                    ? "没有已缓存的歌曲"
                    : "队列尚未同步。请打开 Folia 并开始播放，队列会自动出现在这里。"}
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
                  isCached={cachedKeys.has("audio_" + item.id)}
                  offline={offline}
                  onPlay={onPlay}
                  onCached={handleCached}
                />
              )),
              hasMore ? (
                // Sentinel row: appearing on screen loads the next page. Native List keeps only
                // visible cells alive, so scrolling never builds more than a page ahead.
                <HStack
                  key={"__load-more__#" + visibleCount}
                  onAppear={loadMore}
                  spacing={8}
                  padding={{ horizontal: 12, vertical: 14 }}
                >
                  <ProgressView progressViewStyle="circular" />
                  <Text font="footnote" foregroundStyle="secondaryLabel">
                    加载更多 · 已显示 {visibleCount}/{visible.length} 首
                  </Text>
                </HStack>
              ) : (
                <HStack key="__end__" padding={{ horizontal: 12, vertical: 14 }}>
                  <Text font="footnote" foregroundStyle="secondaryLabel">
                    已显示全部 {visible.length} 首
                  </Text>
                </HStack>
              ),
            ]
          )}
        </List>
      </VStack>
    </NavigationStack>
  )
}
