/**
 * App-owned online-source plugin queue.
 *
 * Songs selected from the plugin search tab live here as `QueueTrack` rows with a stable
 * `plugin:<pluginId>|<platform>|<songId>` id. The native player merges this queue after the
 * source library queue when pushing `appQueue` to Web, so both queues appear and play through
 * one unified Web list while AVPlayer resolves the plugin's real stream URL in the app layer.
 */
import type { QueueSnapshot, QueueTrack } from "../shared/types"
import { cacheHasAsync } from "./cacheStore"
import { cacheAudioTrack } from "./nativePlayer"
import { resolveOnlineSourceUrl } from "./onlineSourceStore"
import type { OnlineSong } from "./onlineSourceRuntime"
import { lemonPlayUrl, readLemonConfig } from "./lemonClient"
import { loadSettings } from "../shared/storage"

const KEY_PLUGIN_QUEUE = "folia.pluginQueue"

export type PluginQueueTrack = QueueTrack & {
  pluginId: string
  platform: string
  raw: Record<string, unknown>
  qualitys?: string[]
}

function loadTracks(): PluginQueueTrack[] {
  try {
    const raw = Storage.get<PluginQueueTrack[]>(KEY_PLUGIN_QUEUE)
    if (!Array.isArray(raw)) return []
    return raw.filter(item => item && typeof item.id === "string" && typeof item.pluginId === "string")
  } catch { return [] }
}

let tracks: PluginQueueTrack[] = loadTracks()
let playingIndex = -1

function persist(): void {
  try { Storage.set(KEY_PLUGIN_QUEUE, tracks) } catch (error) { console.log("Folia plugin queue: persist failed", String(error)) }
}

/** Web 统一队列推送入口（由 nativePlayer 在源队列变化时调用）。 */
export function getPluginQueueTracks(): QueueTrack[] {
  return tracks.map(track => ({
    ...track,
    navidromeId: track.id,
    artwork: track.artwork || "",
    coverArtUrl: track.artwork || "",
  }))
}

export function getPluginQueueSnapshot(): QueueSnapshot {
  const current = playingIndex >= 0 && playingIndex < tracks.length ? tracks[playingIndex] : null
  return { tracks: getPluginQueueTracks(), currentId: current?.id || "", at: Date.now() }
}

/** 当前通过插件队列播放的歌曲，供歌词匹配等面板读取标题/歌手/封面。 */
export function getCurrentPluginQueueTrack(): PluginQueueTrack | null {
  return playingIndex >= 0 && playingIndex < tracks.length ? tracks[playingIndex] : null
}

/** 插件队列行的原始封面地址，供镜像 getCoverArt 代理（避免明文 http 被 ATS 拦截）。 */
export function pluginCoverUrl(id: string): string {
  const decoded = id.startsWith("plugin:") ? id.slice("plugin:".length) : id
  const track = tracks.find(item => item.id === decoded || item.id === id)
  return track?.artwork || ""
}

export function pluginQueueCount(): number {
  return tracks.length
}

const listeners = new Set<() => void>()
export function subscribePluginQueue(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function notify(): void {
  for (const listener of listeners) {
    try { listener() } catch (error) { console.log("Folia plugin queue: listener failed", String(error)) }
  }
}

/** 把搜索结果导入插件队列（按 id 去重），同步给 Web。 */
export function addPluginQueueTracks(items: PluginQueueTrack[]): number {
  const existing = new Set(tracks.map(track => track.id))
  let added = 0
  for (const item of items) {
    if (!item.id || existing.has(item.id)) continue
    existing.add(item.id)
    tracks = [...tracks, item]
    added++
  }
  if (added > 0) {
    persist()
    notify()
    syncMergedQueue()
  }
  return added
}

export function removePluginQueueTrack(id: string): void {
  const next = tracks.filter(track => track.id !== id)
  if (next.length === tracks.length) return
  tracks = next
  if (playingIndex >= tracks.length) playingIndex = -1
  persist()
  notify()
  syncMergedQueue()
}

export function clearPluginQueue(): void {
  if (!tracks.length) return
  tracks = []
  playingIndex = -1
  persist()
  notify()
  syncMergedQueue()
}

/** 从插件搜索结果构造统一的插件队列行。 */
export function pluginTrackFromSong(song: OnlineSong): PluginQueueTrack {
  const pluginId = song.pluginId || ""
  const id = `plugin:${pluginId}|${song.sourceKey || song.source}|${song.id}`
  return {
    id,
    title: song.name || "未知曲目",
    artist: song.singer || "未知歌手",
    album: song.album || "",
    artwork: song.img || "",
    duration: Number(song.duration) || 0,
    streamUrl: "",
    coverArtUrl: song.img || "",
    navidromeId: id,
    pluginId,
    platform: song.sourceKey || song.source || "",
    raw: song.raw || {},
    qualitys: song.qualitys || [],
  }
}

function syncMergedQueue(): void {
  try {
    const nativePlayer = require("./nativePlayer") as { pushMergedAppQueue: (pluginIndex?: number) => void }
    nativePlayer.pushMergedAppQueue(playingIndex >= 0 && playingIndex < tracks.length ? playingIndex : -1)
  } catch (error) {
    console.log("Folia plugin queue: web sync failed", String(error))
  }
}

/** 缓存插件歌曲到本地 audio_<id>，供离线播放与 Web 队列「本地」徽标使用。 */
/** 取插件队列行的原始歌曲 id（去掉 `plugin:<pluginId>|<platform>|` 前缀）。 */
function pluginSongId(track: PluginQueueTrack): string {
    if (track.raw && typeof track.raw.id === "string" && track.raw.id) return track.raw.id
    const bar = track.id.lastIndexOf("|")
    return bar >= 0 ? track.id.slice(bar + 1) : track.id
}

async function resolveTrackStreamUrl(track: PluginQueueTrack): Promise<string> {
  if (track.pluginId === "lemon") {
    const cfg = readLemonConfig(loadSettings())
    return cfg ? lemonPlayUrl(cfg, pluginSongId(track)) : ""
  }
  return resolveOnlineSourceUrl(track.pluginId, {
    type: "128k",
    quality: "128k",
    musicInfo: { ...track.raw, id: pluginSongId(track), title: track.title, artist: track.artist, album: track.album, source: track.platform, quality: "128k" },
  }, track.platform)
}

export async function cachePluginTrack(id: string): Promise<boolean> {
  const track = tracks.find(item => item.id === id)
  if (!track) return false
  const src = await resolveTrackStreamUrl(track)
  if (!src) {
    console.log("Folia plugin queue: no stream url to cache " + id)
    return false
  }
  try {
    return await cacheAudioTrack(id, src)
  } catch (error) {
    console.log("Folia plugin queue: cache failed", String(error))
    return false
  }
}

/** 播放插件队列中的一行：先查本地缓存，未命中则实时经插件取链后交给 AVPlayer。 */
export async function playPluginQueueIndex(index: number, options?: { position?: number; autoplay?: boolean }): Promise<boolean> {
  const track = tracks[index]
  if (!track) return false
  const cached = await cacheHasAsync("audio_" + track.id)
  const src = cached
    ? ""
    : await resolveTrackStreamUrl(track).catch((error) => {
      console.log("Folia plugin queue: resolve url failed", String(error))
      return ""
    })
  if (!src && !cached) {
    console.log("Folia plugin queue: no playable url for " + track.id)
    return false
  }
  playingIndex = index
  const nativePlayer = require("./nativePlayer") as {
    handleNativeCommand: (command: Record<string, unknown>) => void
    pushMergedAppQueue: (pluginIndex?: number) => void
  }
  nativePlayer.handleNativeCommand({
    cmd: "load",
    id: track.id,
    src,
    title: track.title,
    artist: track.artist,
    album: track.album,
    artwork: track.artwork,
    position: options?.position ?? 0,
    autoplay: options?.autoplay !== false,
  })
  nativePlayer.pushMergedAppQueue(index)
  return true
}

export function playPluginQueueById(id: string, options?: { position?: number; autoplay?: boolean }): boolean {
  const index = tracks.findIndex(track => track.id === id)
  if (index < 0) return false
  void playPluginQueueIndex(index, options)
  return true
}

/** 为 Web 歌词镜像提供插件歌词（Subsonic getLyrics 格式）。 */
export async function pluginLyricForId(id: string): Promise<string | null> {
  const track = tracks.find(item => item.id === id)
  if (!track) return null
  try {
    const { requestOnlineSource } = require("./onlineSourceStore") as {
      requestOnlineSource: (action: string, sourceId: string, info: Record<string, unknown>, sourceKey?: string) => Promise<any>
    }
    const lyric = await requestOnlineSource("lyric", track.pluginId, {
      type: "128k",
      quality: "128k",
      musicInfo: { ...track.raw, id: pluginSongId(track), title: track.title, artist: track.artist, album: track.album, source: track.platform, quality: "128k" },
    }, track.platform)
    const text = typeof lyric === "string"
      ? lyric
      : lyric?.lyric ?? lyric?.lrc ?? lyric?.content ?? lyric?.text
    if (typeof text !== "string" || !text) return null
    return JSON.stringify({
      "subsonic-response": {
        status: "ok", version: "1.16.1", type: "FoliaPlugin",
        lyrics: { artist: track.artist, title: track.title, value: text },
      },
    })
  } catch (error) {
    console.log("Folia plugin queue: lyric lookup failed", String(error))
    return null
  }
}
