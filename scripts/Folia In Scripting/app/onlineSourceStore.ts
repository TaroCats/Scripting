/**
 * 在线音源插件仓库（App 业务层）。
 *
 * 与 lemon-music 的 sourceManager 思路一致：把用户导入的 .js 脚本直接放在
 * App 文档目录的 `folia-online-sources/` 文件夹内，每次读取时遍历该目录的 .js 文件、
 * 解析元数据并按需加载到 VM 运行时；没有额外索引文件，用户可在「文件」App 中
 * 直接查看或删除插件文件。支持单文件导入、远程 URL / 插件清单批量导入、
 * 启用/停用、删除与统一搜索/取链。
 */
import { Path } from "scripting"
import {
    detectSourceFormat,
    loadOnlineSource,
    normalizeMediaUrl,
    parseScriptMeta,
    tryParsePluginManifest,
    type OnlineScriptMeta,
    type OnlineSearchResult,
    type OnlineSourceAction,
    type OnlineSourceFormat,
    type OnlineSourceRuntime,
    type OnlineSong,
} from "./onlineSourceRuntime"

const SOURCE_DIR = () => Path.join(FileManager.documentsDirectory, "folia-online-sources")
const ENABLED_KEY = "folia.onlineSources.enabled"

export interface StoredOnlineSource {
    id: string
    file: string
    enabled: boolean
    meta: OnlineScriptMeta
    addedAt: number
    updatedAt: number
    error?: string
}

export interface OnlineSourceState {
    items: StoredOnlineSource[]
    loading: boolean
}

type Listener = (state: OnlineSourceState) => void

const runtimes = new Map<string, OnlineSourceRuntime>()
const loadErrors = new Map<string, string>()
const listeners = new Set<Listener>()
let loading = false
let lastKnownItems: StoredOnlineSource[] = []

function safeId(raw: string): string {
    const id = String(raw || "").replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80)
    return id || `src_${Date.now().toString(36)}`
}

function readEnabledMap(): Record<string, boolean> {
    try {
        const raw = Storage.get<Record<string, boolean>>(ENABLED_KEY)
        return raw && typeof raw === "object" ? raw : {}
    } catch (error) {
        console.warn("[OnlineSource] 读取启用状态失败", error)
        return {}
    }
}

function writeEnabledMap(map: Record<string, boolean>) {
    try { Storage.set(ENABLED_KEY, map) }
    catch (error) { console.warn("[OnlineSource] 写入启用状态失败", error) }
}

function fileNameOf(file: string): string {
    const index = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"))
    return index >= 0 ? file.slice(index + 1) : file
}

/** 遍历 APP 文件夹中的 .js 文件生成插件列表，不依赖任何额外索引文件。 */
function readIndex(): StoredOnlineSource[] {
    const dir = SOURCE_DIR()
    let entries: string[]
    try {
        if (!FileManager.existsSync(dir)) return lastKnownItems
        entries = FileManager.readDirectorySync(dir, false)
    } catch (error) {
        console.warn("[OnlineSource] 遍历插件目录失败", error)
        return lastKnownItems
    }
    const enabledMap = readEnabledMap()
    const items: StoredOnlineSource[] = []
    for (const entry of entries) {
        const file = entry.indexOf("/") >= 0 || entry.indexOf("\\") >= 0 ? entry : Path.join(dir, entry)
        if (!file.toLowerCase().endsWith(".js")) continue
        const id = fileNameOf(file).replace(/\.js$/i, "")
        let addedAt = 0
        let updatedAt = 0
        try {
            const stat = FileManager.statSync(file)
            addedAt = Number(stat.creationDate) || 0
            updatedAt = Number(stat.modificationDate) || 0
        } catch { /* 文件可能刚被外部删除 */ }
        let meta: OnlineScriptMeta
        let error: string | undefined = loadErrors.get(id)
        try {
            const text = FileManager.readAsStringSync(file)
            const format = detectSourceFormat(text)
            const parsed = parseScriptMeta(text)
            meta = { ...parsed, name: parsed.name || id, format }
            if (format === "unknown") error = error || "未识别的插件格式"
        } catch (readError) {
            meta = { name: id, format: "unknown", description: "", version: "", author: "", homepage: "", updateUrl: "" }
            error = readError instanceof Error ? readError.message : String(readError)
        }
        items.push({
            id,
            file,
            enabled: enabledMap[id] !== false,
            meta,
            addedAt,
            updatedAt,
            error,
        })
    }
    lastKnownItems = items.sort((a, b) => a.id.localeCompare(b.id))
    return lastKnownItems
}

function snapshot(): OnlineSourceState {
    return { items: readIndex(), loading }
}

function emit() {
    const state = snapshot()
    for (const listener of listeners) {
        try { listener(state) } catch (error) { console.warn("[OnlineSource] 通知失败", error) }
    }
}

export function subscribeOnlineSources(listener: Listener): () => void {
    listeners.add(listener)
    listener(snapshot())
    return () => { listeners.delete(listener) }
}

export function getOnlineSources(): OnlineSourceState {
    return snapshot()
}

export function disposeOnlineSourceRuntimes() {
    for (const runtime of runtimes.values()) runtime.dispose()
    runtimes.clear()
}

function runtimeFor(item: StoredOnlineSource): OnlineSourceRuntime {
    const existing = runtimes.get(item.id)
    if (existing) return existing
    if (!FileManager.existsSync(item.file)) {
        throw new Error("音源脚本文件已丢失")
    }
    const script = FileManager.readAsStringSync(item.file)
    const runtime = loadOnlineSource(item.id, script)
    runtimes.set(item.id, runtime)
    return runtime
}

/**
 * 导入一个 .js 音源脚本内容；同 id / 同名脚本会覆盖更新。
 * 返回更新后的条目；格式不合法时抛出明确错误且不写入磁盘。
 */
export function importOnlineSourceScript(
    script: string,
    options: { id?: string; name?: string; enabled?: boolean; expectedFormat?: OnlineSourceFormat } = {},
): StoredOnlineSource {
    const text = String(script || "").trim()
    if (!text) throw new Error("音源脚本为空")
    const format = detectSourceFormat(text)
    if (format === "unknown") {
        throw new Error("无法识别音源格式：仅支持落雪 LX、澜音 CeruMusic 与 MusicFree/BakaMusic 插件")
    }
    if (options.expectedFormat && options.expectedFormat !== "unknown" && format !== options.expectedFormat) {
        throw new Error(`插件格式不匹配：检测到 ${onlineSourceFormatLabel(format)}，请选择「自动识别」或对应格式`)
    }
    const meta = parseScriptMeta(text)
    const id = safeId(options.id || meta.name || options.name || `plugin_${Date.now().toString(36)}`)
    // 先加载校验，失败不会落盘
    const runtime = loadOnlineSource(id, text)
    runtime.dispose()
    const dir = SOURCE_DIR()
    FileManager.createDirectorySync(dir, true)
    const filePath = Path.join(dir, `${id}.js`)
    FileManager.writeAsStringSync(filePath, text)
    const now = Date.now()
    const item: StoredOnlineSource = {
        id,
        file: filePath,
        enabled: options.enabled !== false,
        meta: { ...meta, name: options.name || meta.name || id },
        addedAt: now,
        updatedAt: now,
    }
    loadErrors.delete(id)
    const enabledMap = readEnabledMap()
    enabledMap[id] = item.enabled
    writeEnabledMap(enabledMap)
    emit()
    return item
}

async function fetchRemoteText(url: string, timeout = 30): Promise<string> {
    const response = await fetch(url, { allowInsecureRequest: true, timeout })
    if (!response.ok) throw new Error(`下载失败: HTTP ${response.status}`)
    return response.text()
}

/** 从 URL 导入；若 URL 返回插件清单 JSON 则批量导入其中每个 .js 插件。 */
export async function importOnlineSourceFromUrl(
    url: string,
    options: { name?: string; expectedFormat?: OnlineSourceFormat } = {},
): Promise<StoredOnlineSource[]> {
    const target = String(url || "").trim()
    if (!/^https?:\/\//i.test(target)) throw new Error("请填写 http(s) 音源地址")
    const text = await fetchRemoteText(target)
    const manifest = tryParsePluginManifest(text, target)
    if (manifest) {
        const results: StoredOnlineSource[] = []
        for (const entry of manifest) {
            try {
                const script = await fetchRemoteText(entry.url)
                results.push(importOnlineSourceScript(script, { name: entry.name || undefined, expectedFormat: options.expectedFormat }))
            } catch (error) {
                console.warn("[OnlineSource] 清单插件导入失败", entry.url, error)
            }
        }
        if (!results.length) throw new Error("清单中没有可导入的音源插件")
        return results
    }
    return [importOnlineSourceScript(text, {
        name: options.name,
        expectedFormat: options.expectedFormat,
    })]
}

export function removeOnlineSource(id: string) {
    const index = readIndex()
    const item = index.find(entry => entry.id === id)
    if (!item) return
    console.log(`[OnlineSource] remove id=${id} name=${item.meta.name || ""} total=${index.length}`)
    try {
        if (FileManager.existsSync(item.file)) FileManager.removeSync(item.file)
    } catch (error) {
        console.warn("[OnlineSource] 删除文件失败", error)
    }
    runtimes.get(id)?.dispose()
    runtimes.delete(id)
    loadErrors.delete(id)
    const enabledMap = readEnabledMap()
    delete enabledMap[id]
    writeEnabledMap(enabledMap)
    emit()
}

export function setOnlineSourceEnabled(id: string, enabled: boolean) {
    if (!readIndex().some(item => item.id === id)) return
    if (!enabled) {
        runtimes.get(id)?.dispose()
        runtimes.delete(id)
    }
    const enabledMap = readEnabledMap()
    enabledMap[id] = enabled
    writeEnabledMap(enabledMap)
    emit()
}

export function activeOnlineSourceRuntimes(): OnlineSourceRuntime[] {
    const out: OnlineSourceRuntime[] = []
    for (const item of readIndex()) {
        if (!item.enabled) continue
        try { out.push(runtimeFor(item)) } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            console.warn(`[OnlineSource] 加载失败 ${item.id}:`, error)
            loadErrors.set(item.id, message)
        }
    }
    return out
}

export function listOnlineSourceDescriptors() {
    return activeOnlineSourceRuntimes().map(runtime => ({
        id: runtime.id,
        name: runtime.meta.name || runtime.id,
        format: runtime.format,
        version: runtime.meta.version,
        sources: runtime.sources,
    }))
}

function sourceKeyOf(runtime: OnlineSourceRuntime, preferred?: string): string {
    if (preferred && runtime.sources[preferred]) return preferred
    const keys = Object.keys(runtime.sources)
    return keys[0] || ""
}

/** 在所有已启用音源中搜索；单个音源失败不影响其余结果。 */
export async function searchOnlineSources(
    keyword: string,
    options: { sourceId?: string; sourceKey?: string; page?: number; limit?: number } = {},
): Promise<OnlineSearchResult> {
    const page = Math.max(1, Number(options.page) || 1)
    const limit = Math.max(1, Math.min(Number(options.limit) || 30, 100))
    const runtimes = activeOnlineSourceRuntimes().filter(runtime =>
        !options.sourceId || runtime.id === options.sourceId,
    )
    const list: OnlineSong[] = []
    for (const runtime of runtimes) {
        const key = sourceKeyOf(runtime, options.sourceKey)
        if (!key) continue
        try {
            const result = await runtime.search(key, keyword, page, limit)
            for (const song of result.list) list.push({ ...song, pluginId: runtime.id })
        } catch (error) {
            console.warn(`[OnlineSource] 搜索失败 ${runtime.id}/${key}:`, error)
        }
    }
    return { list, allPage: page, total: list.length }
}

export async function requestOnlineSource(
    action: OnlineSourceAction,
    sourceId: string,
    info: Record<string, unknown>,
    sourceKey?: string,
): Promise<any> {
    const item = readIndex().find(entry => entry.id === sourceId)
    if (!item) throw new Error("音源不存在")
    if (!item.enabled) throw new Error("音源已停用")
    const runtime = runtimeFor(item)
    const key = sourceKeyOf(runtime, sourceKey)
    if (!key) throw new Error("音源未声明有效平台")
    return runtime.request(action, key, info)
}

export async function resolveOnlineSourceUrl(
    sourceId: string,
    info: Record<string, unknown>,
    sourceKey?: string,
): Promise<string> {
    const result = await requestOnlineSource("musicUrl", sourceId, info, sourceKey)
    return normalizeMediaUrl(result)
}

export function onlineSourceFormatLabel(format: OnlineSourceFormat): string {
    switch (format) {
        case "lx": return "落雪 LX"
        case "ceru": return "澜音 CeruMusic"
        case "musicfree": return "MusicFree / BakaMusic"
        default: return "未知"
    }
}
