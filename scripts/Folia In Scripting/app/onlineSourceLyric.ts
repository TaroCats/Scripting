/**
 * 在线音源插件歌词搜索：当已安装的插件可用时，NativeControls 的「歌词匹配」按钮可走插件的
 * 搜歌 + lyric 接口，把命中的歌词写回应用歌词镜像缓存供 Web 歌词页刷新。
 */
import { activeOnlineSourceRuntimes, getOnlineSources } from "./onlineSourceStore"
import type { OnlineSourceRuntime, OnlineSong } from "./onlineSourceRuntime"

const lxBuiltinSearch = require("./lxBuiltinSearch.js") as {
    AVAILABLE_SOURCES: Record<string, unknown>
    searchMusic: (keyword: string, source: string, page: number, limit: number) => Promise<{ list?: OnlineSong[] }>
}

export interface OnlineLyricCandidate {
    key: string
    name: string
    singer: string
    album: string
    source: string
    pluginId: string
    platform: string
    lyric: string
}

/** 已启用且格式可识别的音源插件列表。 */
export function onlineLyricPlugins(): Array<{ id: string; name: string }> {
    return getOnlineSources()
        .items.filter(item => item.enabled && item.meta.format !== "unknown")
        .map(item => ({ id: item.id, name: item.meta.name || item.id }))
}

function lyricText(result: any): string {
    if (typeof result === "string") return result
    if (result && typeof result === "object") {
        const value = result.lyric ?? result.lrc ?? result.content ?? result.text
        if (typeof value === "string") return value
    }
    return ""
}

function musicInfoOf(song: OnlineSong, quality = "128k"): Record<string, unknown> {
    const raw = song.raw && typeof song.raw === "object" ? song.raw : {}
    return {
        ...raw,
        id: String(raw.id || song.id || ""),
        title: String(raw.title || raw.name || song.name || ""),
        artist: String(raw.artist || raw.singer || song.singer || ""),
        album: String(raw.album || raw.albumName || song.album || ""),
        source: song.source,
        quality,
    }
}

/** 用指定插件搜索歌词候选：先搜歌，再用插件的 lyric 操作逐首取词。 */
export async function searchOnlineSourceLyrics(
    pluginId: string,
    title: string,
    artist: string,
    album = "",
): Promise<OnlineLyricCandidate[]> {
    const runtime: OnlineSourceRuntime | undefined = activeOnlineSourceRuntimes().find(r => r.id === pluginId)
    if (!runtime) return []
    const keyword = [title.trim(), artist.trim()].filter(Boolean).join(" ")
    if (!keyword && !album.trim()) return []
    const platforms = Object.keys(runtime.sources || {}).filter(key => {
        const desc = runtime.sources[key]
        return (desc.actions || []).includes("lyric")
    })
    if (!platforms.length) return []
    const out: OnlineLyricCandidate[] = []
    const seen = new Set<string>()
    for (const platform of platforms.slice(0, 4)) {
        let songs: OnlineSong[] = []
        try {
            const desc = runtime.sources[platform]
            if (desc?.searchable) {
                const res = await runtime.search(platform, keyword || album.trim(), 1, 8)
                songs = res?.list || []
            } else if (lxBuiltinSearch.AVAILABLE_SOURCES[platform]) {
                const res = await lxBuiltinSearch.searchMusic(keyword || album.trim(), platform, 1, 8)
                songs = res?.list || []
            }
        } catch (error) {
            console.warn(`[OnlineSource] lyric search failed ${pluginId}/${platform}`, error)
            continue
        }
        for (const song of songs.slice(0, 6)) {
            const key = `${pluginId}|${platform}|${song.id || song.name}`
            if (seen.has(key)) continue
            seen.add(key)
            try {
                const result = await runtime.request("lyric", platform, { type: "128k", quality: "128k", musicInfo: musicInfoOf(song) })
                const lyric = lyricText(result)
                if (!lyric) continue
                out.push({
                    key,
                    name: song.name || title,
                    singer: song.singer || artist,
                    album: song.album || album,
                    source: platform,
                    pluginId,
                    platform,
                    lyric,
                })
            } catch (error) {
                console.warn(`[OnlineSource] lyric fetch failed ${pluginId}/${platform}`, error)
            }
        }
    }
    return out
}
