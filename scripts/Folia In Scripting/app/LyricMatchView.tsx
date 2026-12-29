/**
 * Manual lyric matching sheet (Lemon only).
 *
 * Lemon's own web UI fixes a wrong / missing lyric through `POST /tag/match` (candidates) and
 * `POST /tag/match-apply` (the chosen candidate's lyric). This sheet is the app-side equivalent
 * of that flow, reached from the expanded native control bar:
 *
 *   1. search one online source (网易云 / QQ音乐) for candidates of the PLAYING track,
 *   2. tap a candidate -> fetch its lyric,
 *   3. write it into the app-owned `lyric_mirror_<trackId>` cache entry, and
 *   4. ask the page to drop its in-memory lyric payload and re-read it from the mirror.
 *
 * The app cache is what makes the pick durable: the mirror serves that entry before it ever
 * asks Lemon again, so the matched lyric also survives an offline start.
 */
import {
  Button,
  HStack,
  Image,
  List,
  Navigation,
  NavigationStack,
  ProgressView,
  Spacer,
  Text,
  TextField,
  Toolbar,
  ToolbarItem,
  VStack,
  useEffect,
  useState,
} from "scripting"
import { loadSettings } from "../shared/storage"
import {
  lemonLyricMatch,
  lemonLyricMatchApply,
  readLemonConfig,
  type LemonConfig,
  type LemonLyricCandidate,
  type LemonTrack,
} from "./lemonClient"
import { getCurrentLemonTrack } from "./lemonQueue"
import { getCurrentPluginQueueTrack } from "./pluginQueue"
import { onlineLyricPlugins, searchOnlineSourceLyrics, type OnlineLyricCandidate } from "./onlineSourceLyric"
import { deleteWebMatchOverride, writeLyricMirrorLyric } from "./lyricCache"
import { nowPlayingTrackId, refreshLyricsPanel } from "./nativePlayer"
import { readQueue } from "../shared/storage"

/** The two sources Lemon's own lyric picker offers. */
const SOURCES: { id: string; label: string }[] = [
  { id: "wy", label: "网易云" },
  { id: "tx", label: "QQ音乐" },
]

function sourceLabel(id: string): string {
  return SOURCES.find((entry) => entry.id === id)?.label ?? id
}

export function LyricMatchView() {
  const dismiss = Navigation.useDismiss()
  const [config] = useState<LemonConfig | null>(() => {
    try {
      return readLemonConfig(loadSettings())
    } catch (error) {
      console.log("Folia lyric match: settings read failed " + String(error))
      return null
    }
  })
    const [track] = useState<{ id: string; title: string; artist: string; album?: string } | null>(() => {
      try {
        // 音源队列的 currentIndex 在切到插件队列后仍停留在上一首，必须以 AVPlayer 实际加载的 id 为准。
        const loadedId = nowPlayingTrackId()
        if (loadedId.startsWith("plugin:")) return getCurrentPluginQueueTrack()
        return getCurrentLemonTrack() ?? (loadedId ? getCurrentPluginQueueTrack() : null)
      } catch (error) {
        console.log("Folia lyric match: current track read failed " + String(error))
        return null
      }
    })
    const [plugins] = useState(() => onlineLyricPlugins())
    const allSources = [
      ...SOURCES,
      ...plugins.map(entry => ({ id: `plugin:${entry.id}`, label: `插件 · ${entry.name}` })),
    ]
    const [source, setSource] = useState<string>(() => allSources[0]?.id ?? SOURCES[0].id)
  // The search fields start from the playing track but stay editable: a wrong tag is exactly the
  // case this sheet exists for, so the user can retype the title / artist before searching.
  const [title, setTitle] = useState<string>(() => track?.title ?? "")
  const [artist, setArtist] = useState<string>(() => track?.artist ?? "")
    const [candidates, setCandidates] = useState<LemonLyricCandidate[]>([])
    const [pluginCandidates, setPluginCandidates] = useState<OnlineLyricCandidate[]>([])
  const [loading, setLoading] = useState(false)
  const [applyingKey, setApplyingKey] = useState("")
  const [appliedKey, setAppliedKey] = useState("")
  const [message, setMessage] = useState("")

    const search = async (nextSource: string) => {
      if (nextSource.startsWith("plugin:")) {
        setCandidates([])
        setPluginCandidates([])
        const pluginId = nextSource.slice("plugin:".length)
        setLoading(true)
        setMessage("")
        setAppliedKey("")
        try {
          const found = await searchOnlineSourceLyrics(pluginId, title.trim(), artist.trim(), track?.album || "")
          setPluginCandidates(found)
          setMessage(found.length === 0 ? "该插件没有找到可用歌词" : "")
        } catch (error) {
          setPluginCandidates([])
          setMessage(error instanceof Error ? error.message : String(error))
        } finally {
          setLoading(false)
        }
        return
      }
      if (config == null || track == null) return
      setPluginCandidates([])
    const nextTitle = title.trim()
    const nextArtist = artist.trim()
    if (nextTitle.length === 0 && nextArtist.length === 0) {
      setCandidates([])
      setMessage("请输入歌曲名或歌手")
      return
    }
    setLoading(true)
    setMessage("")
    setAppliedKey("")
    const result = await lemonLyricMatch(
      config,
      { title: nextTitle, artist: nextArtist, album: track.album },
      nextSource,
    )
    setLoading(false)
    if (result == null) {
      setCandidates([])
      setMessage("搜索失败，请检查柠檬音乐连接")
      return
    }
    setCandidates(result.candidates)
    setMessage(result.candidates.length === 0 ? "该音源没有可用候选" : "")
  }

  const apply = async (candidate: LemonLyricCandidate) => {
    if (config == null || track == null || nowPlayingTrackId().startsWith("plugin:") || getCurrentLemonTrack() == null || applyingKey.length > 0) {
      setMessage("当前播放的不是柠檬音乐歌曲，无法写入柠檬歌词，请选择插件歌词源")
      return
    }
    setApplyingKey(candidate.key)
    setMessage("")
    const applied = await lemonLyricMatchApply(config, candidate.raw, candidate.source || source, false)
    if (applied == null) {
      setApplyingKey("")
      setMessage("这个候选没有歌词，换一个试试")
      return
    }
    const written = await writeLyricMirrorLyric(track.id, track.artist, track.title, applied.lyric)
    setApplyingKey("")
    if (!written) {
      setMessage("写入应用缓存失败")
      return
    }
    // The page lets its own `navidrome_match_<id>` override win over the mirror on the next play.
    await deleteWebMatchOverride(track.id)
    setAppliedKey(candidate.key)
    setMessage("已应用，歌词已刷新")
    refreshLyricsPanel()
  }

  const applyPlugin = async (candidate: OnlineLyricCandidate) => {
    if (applyingKey.length > 0) return
    setApplyingKey(candidate.key)
    setMessage("")
    try {
      const currentId = track?.id || readQueue()?.currentId || ""
      if (!currentId) {
        setMessage("当前没有正在播放的歌曲，无法应用匹配结果")
        return
      }
      const written = await writeLyricMirrorLyric(
        currentId,
        artist.trim() || candidate.singer,
        title.trim() || candidate.name,
        candidate.lyric,
      )
      if (!written) {
        setMessage("写入应用缓存失败")
        return
      }
      await deleteWebMatchOverride(currentId)
      setAppliedKey(candidate.key)
      setMessage("已应用，歌词已刷新")
      refreshLyricsPanel()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setApplyingKey("")
    }
  }

  // Re-run the search whenever the source changes (and once on mount).
  useEffect(() => {
    void search(source)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source])

  return (
    <NavigationStack>
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        preferredColorScheme="dark"
        navigationTitle="歌词匹配"
        navigationBarTitleDisplayMode="inline"
        toolbar={
          <Toolbar>
            <ToolbarItem placement="topBarTrailing">
              <Button action={() => { void search(source) }} accessibilityLabel="搜索">
                <Image systemName="arrow.clockwise" foregroundStyle="white" />
              </Button>
            </ToolbarItem>
            <ToolbarItem placement="topBarTrailing">
              <Button action={() => { dismiss() }} accessibilityLabel="关闭">
                <Image systemName="xmark" foregroundStyle="white" />
              </Button>
            </ToolbarItem>
          </Toolbar>
        }
      >
        <VStack spacing={10} padding={{ horizontal: 16, vertical: 10 }}>
          <VStack spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <TextField
              label={<Image systemName="music.note" foregroundStyle="secondaryLabel" />}
              value={title}
              onChanged={setTitle}
              prompt="歌曲名"
              autocorrectionDisabled
              submitLabel="search"
              onSubmit={() => { void search(source) }}
            />
            <TextField
              label={<Image systemName="person" foregroundStyle="secondaryLabel" />}
              value={artist}
              onChanged={setArtist}
              prompt="歌手"
              autocorrectionDisabled
              submitLabel="search"
              onSubmit={() => { void search(source) }}
            />
            {track == null ? (
              <Text font="caption2" foregroundStyle="secondaryLabel" lineLimit={2}>
                当前没有正在播放的歌曲，无法应用匹配结果。
              </Text>
            ) : null}
          </VStack>

          <HStack spacing={8}>
            {allSources.map((entry) => (
              <Button
                key={entry.id}
                action={() => { setSource(entry.id) }}
                buttonStyle="plain"
                accessibilityLabel={entry.label}
              >
                <HStack
                  spacing={6}
                  padding={{ horizontal: 12, vertical: 8 }}
                  background={{
                    style: source === entry.id ? "rgba(255,255,255,0.20)" : "rgba(255,255,255,0.08)",
                    shape: "capsule",
                  }}
                >
                  <Text
                    font="footnote"
                    foregroundStyle={source === entry.id ? "tintColor" : "white"}
                  >
                    {entry.label}
                  </Text>
                </HStack>
              </Button>
            ))}
            <Spacer />
            {loading ? <ProgressView progressViewStyle="circular" /> : null}
          </HStack>

          {message.length > 0 ? (
            <Text font="caption2" foregroundStyle="secondaryLabel" lineLimit={2}>
              {message}
            </Text>
          ) : null}

            {!source.startsWith("plugin:") && config == null ? (
              <Text font="footnote" foregroundStyle="secondaryLabel">
                柠檬音乐未配置或未启用，无法匹配歌词。
              </Text>
            ) : null}
        </VStack>

        <List>
          {pluginCandidates.map((candidate) => (
            <Button
              key={candidate.key}
              action={() => { void applyPlugin(candidate) }}
              buttonStyle="plain"
              accessibilityLabel={"使用 " + candidate.name + " 的歌词"}
            >
              <HStack spacing={10} padding={{ horizontal: 12, vertical: 10 }}>
                <VStack
                  spacing={2}
                  alignment="leading"
                  frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}
                >
                  <Text font="footnote" fontWeight="medium" foregroundStyle="white" lineLimit={1}>
                    {candidate.name.length > 0 ? candidate.name : "（无标题）"}
                  </Text>
                  <Text font="caption2" foregroundStyle="secondaryLabel" lineLimit={1}>
                    {[candidate.singer, candidate.album].filter((part) => part.length > 0).join(" · ")}
                  </Text>
                  <Text font="caption2" foregroundStyle="secondaryLabel" opacity={0.6} lineLimit={1}>
                    {sourceLabel(candidate.source)} · 插件歌词
                  </Text>
                </VStack>
                {applyingKey === candidate.key ? <ProgressView progressViewStyle="circular" /> : null}
                {appliedKey === candidate.key ? (
                  <Image systemName="checkmark.circle.fill" foregroundStyle="tintColor" font="body" />
                ) : null}
              </HStack>
            </Button>
          ))}
          {candidates.map((candidate) => (
            <Button
              key={candidate.key}
              action={() => { void apply(candidate) }}
              buttonStyle="plain"
              accessibilityLabel={"使用 " + candidate.name + " 的歌词"}
            >
              <HStack spacing={10} padding={{ horizontal: 12, vertical: 10 }}>
                <VStack
                  spacing={2}
                  alignment="leading"
                  frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}
                >
                  <Text font="footnote" fontWeight="medium" foregroundStyle="white" lineLimit={1}>
                    {candidate.name.length > 0 ? candidate.name : "（无标题）"}
                  </Text>
                  <Text font="caption2" foregroundStyle="secondaryLabel" lineLimit={1}>
                    {[candidate.singer, candidate.album].filter((part) => part.length > 0).join(" · ")}
                  </Text>
                  <Text font="caption2" foregroundStyle="secondaryLabel" opacity={0.6} lineLimit={1}>
                    {sourceLabel(candidate.source)}
                    {candidate.score > 0 ? ` · 匹配度 ${Math.round(candidate.score)}` : ""}
                  </Text>
                </VStack>
                {applyingKey === candidate.key ? <ProgressView progressViewStyle="circular" /> : null}
                {appliedKey === candidate.key ? (
                  <Image systemName="checkmark.circle.fill" foregroundStyle="tintColor" font="body" />
                ) : null}
              </HStack>
            </Button>
          ))}
        </List>
      </VStack>
    </NavigationStack>
  )
}

/**
 * Open the lyric-match sheet. Called from the native control bar, which has no sheet host of
 * its own, so the sheet is presented as its own modal page.
 */
export function presentLyricMatch(): void {
  void Navigation.present({
    element: <LyricMatchView />,
    modalPresentationStyle: "pageSheet",
  }).catch((error: any) => console.log("Folia lyric match: present failed " + String(error)))
}
