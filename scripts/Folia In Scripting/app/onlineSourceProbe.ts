/**
 * 在线音源平台探针（按 lemon-music server/utils/sourceProbeRunner.js + sourceProbeStore.js 1:1 适配）。
 * 对「激活音源 × 声明平台」做 search → musicUrl 检测，按 sourceId|platform 记录近期成败、耗时与
 * 连续失败次数；软失败（搜索空/无搜索能力）不累加连续失败，且探针永不删除导入的插件脚本。
 */
import { setTimeout as nodeSetTimeout, setInterval as nodeSetInterval } from "node:timers"
import { activeOnlineSourceRuntimes } from "./onlineSourceStore"
import { normalizeMediaUrl, type OnlineSong, type OnlineSourceRuntime } from "./onlineSourceRuntime"
import { Path } from "scripting"

// 与 lemon-music 一致：内置平台（kw/kg/tx/wy/mg）的候选歌曲由宿主签名搜索提供，
// 而音源插件本身通常只声明 musicUrl（取链），不提供 search 能力。
const lxBuiltinSearch = require("./lxBuiltinSearch.js") as {
    AVAILABLE_SOURCES: Record<string, unknown>
    searchMusic: (keyword: string, source: string, page?: number, limit?: number) => Promise<{ list: OnlineSong[] }>
}

const CORE_PLATFORM_ORDER = ["tx", "wy", "kw", "kg", "mg"]
const PLATFORM_LABELS: Record<string, string> = {
    kw: "酷我", kg: "酷狗", tx: "QQ音乐", wy: "网易云", mg: "咪咕",
    qs: "汽水", bili: "B站", ytb: "YouTube", xm: "喜马拉雅",
}
const KNOWN_MUSIC_PLATFORMS = new Set([...CORE_PLATFORM_ORDER, ...Object.keys(PLATFORM_LABELS)])
const PROBEABLE_PLATFORMS = new Set(KNOWN_MUSIC_PLATFORMS)
const PLATFORM_KEY_RE = /^[a-z][a-z0-9_-]{0,15}$/i

const PROBE_KEYWORDS = [
    "晴天", "告白气球", "海阔天空", "夜曲", "稻香", "演员", "Shape of You", "Someone Like You",
]
const PROBE_QUALITY_ORDER = ["128k", "320k", "flac", "flac24bit"]
const PROBE_TIMEOUT_MS = 25000
const MAX_KEYWORD_TRIES = 3
const MAX_TRACK_TRIES = 3
const MAX_QUALITY_TRIES = 2
const CONCURRENCY = 2
const WINDOW = 12
const FAIL_STREAK_DISABLE = 3

export type ProbeLevel = "unknown" | "ok" | "watch" | "fail" | "down"

export interface ProbeOutcome {
    ok: 0 | 1
    ms: number
    at: string
    error?: string
    soft?: 0 | 1
}

export interface ProbeCellRaw {
    outcomes: ProbeOutcome[]
    failStreak: number
    updatedAt: string
}

export interface ProbeSummary {
    sampleCount: number
    okCount: number
    failCount: number
    okRatio: number
    avgMs: number
    lastMs: number
    recentOk: boolean | null
    failStreak: number
    level: ProbeLevel
    lastError: string
    updatedAt: string
    history: Array<{ ok: boolean; ms: number; at: string }>
}

export interface ProbeConfig {
    enabled: boolean
    intervalMin: number
    autoDisable: boolean
}

export interface ProbeMeta {
    lastRunAt?: string
    lastFinishedAt?: string
    lastReason?: string
    lastOk?: number
    lastFail?: number
    lastTotal?: number
    lastError?: string
    updatedAt?: string
}

export interface ProbePublicPlatform extends ProbeSummary {
    id: string
    label: string
}

export interface ProbePublicBySource {
    config: ProbeConfig
    meta: ProbeMeta
    sources: Record<string, {
        platforms: ProbePublicPlatform[]
        okCount: number
        downCount: number
        total: number
        level: "ok" | "down" | "mixed" | "unknown"
    }>
}

export interface ProbeRoundResult {
    ok: boolean
    skipped?: boolean
    reason?: string
    error?: string
    total?: number
    okCount?: number
    failCount?: number
    results?: Array<{
        sourceId: string
        platform: string
        ok: boolean
        ms: number
        error?: string
        soft?: boolean
        summary: ProbeSummary | null
        failStreak: number
    }>
    sourceIds?: string[]
}

interface ProbeRaw {
    config: Partial<ProbeConfig>
    cells: Record<string, ProbeCellRaw>
    meta: ProbeMeta
}

let timer: ReturnType<typeof nodeSetInterval> | null = null
let bootTimer: ReturnType<typeof nodeSetTimeout> | null = null
let started = false
let running = false
let currentIntervalMin = 60

function probeFile(): string {
    return Path.join(FileManager.documentsDirectory, "folia-online-sources-probe.json")
}

function readRaw(): ProbeRaw {
    try {
        const path = probeFile()
        if (FileManager.existsSync(path)) {
            const parsed = JSON.parse(FileManager.readAsStringSync(path)) as Partial<ProbeRaw>
            if (parsed && typeof parsed === "object") {
                return {
                    config: parsed.config && typeof parsed.config === "object" ? parsed.config : {},
                    cells: parsed.cells && typeof parsed.cells === "object" ? parsed.cells : {},
                    meta: parsed.meta && typeof parsed.meta === "object" ? parsed.meta : {},
                }
            }
        }
    } catch (error) {
        console.warn("[OnlineProbe] read failed", error)
    }
    return { config: {}, cells: {}, meta: {} }
}

function writeRaw(data: ProbeRaw): void {
    const path = probeFile()
    const dir = Path.dirname(path)
    if (!FileManager.existsSync(dir)) FileManager.createDirectorySync(dir)
    FileManager.writeAsStringSync(path, JSON.stringify(data))
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => nodeSetTimeout(resolve, ms))
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    let timerId: ReturnType<typeof nodeSetTimeout> | undefined
    return Promise.race([
        promise.finally(() => { if (timerId) nodeClearTimeout(timerId) }),
        new Promise<T>((_, reject) => {
            timerId = nodeSetTimeout(() => reject(new Error(message)), ms)
        }),
    ])
}

function nodeClearTimeout(id: ReturnType<typeof nodeSetTimeout>): void {
    // node:timers 的 Timeout 提供 close()/unref()；clearTimeout 由全局提供
    clearTimeout(id as unknown as number)
}

function rotateKeywords(): string[] {
    const start = Math.floor(Date.now() / 60000) % PROBE_KEYWORDS.length
    return [...PROBE_KEYWORDS.slice(start), ...PROBE_KEYWORDS.slice(0, start)]
}

function isValidPlatformKey(key: string): boolean {
    const k = String(key || "").trim()
    if (!k || k === "local" || k === "podcast") return false
    return PLATFORM_KEY_RE.test(k)
}

function platformLabel(key: string, name?: string): string {
    const custom = String(name || "").trim()
    if (custom && custom !== key) return custom
    return PLATFORM_LABELS[key] || key
}

export function getProbeConfig(): ProbeConfig {
    const { config } = readRaw()
    const enabled = String(config.enabled) !== "false"
    const intervalMin = Math.max(15, Math.min(24 * 60, Number(config.intervalMin) || 60))
    // 默认不自动关闭；探针永不删除导入的插件脚本
    const autoDisable = String(config.autoDisable) === "true"
    return { enabled, intervalMin, autoDisable }
}

export function setProbeConfig(patch: Partial<ProbeConfig>): ProbeConfig {
    const data = readRaw()
    const next: Partial<ProbeConfig> = { ...data.config }
    if (patch.enabled != null) next.enabled = Boolean(patch.enabled)
    if (patch.intervalMin != null) {
        next.intervalMin = Math.max(15, Math.min(24 * 60, Number(patch.intervalMin) || 60))
    }
    if (patch.autoDisable != null) next.autoDisable = Boolean(patch.autoDisable)
    data.config = next
    writeRaw(data)
    return getProbeConfig()
}

export function probeCellKey(sourceId: string, platform: string): string {
    return `${String(sourceId || "").trim()}|${String(platform || "").trim().toLowerCase()}`
}

function emptyCell(): ProbeCellRaw {
    return { outcomes: [], failStreak: 0, updatedAt: "" }
}

function summarizeCell(cell: ProbeCellRaw): ProbeSummary {
    const outcomes = Array.isArray(cell?.outcomes) ? cell.outcomes : []
    const sampleCount = outcomes.length
    const okCount = outcomes.filter(x => x && x.ok).length
    const failCount = sampleCount - okCount
    const okRatio = sampleCount ? okCount / sampleCount : 0
    const last = outcomes.length ? outcomes[outcomes.length - 1] : null
    const recentOk = last != null ? Boolean(last.ok) : null
    const recentSoft = Boolean(last && !last.ok && last.soft)
    const latencies = outcomes.filter(x => x?.ok && Number(x.ms) > 0).map(x => Number(x.ms))
    const avgMs = latencies.length
        ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
        : 0
    const lastMs = last ? Number(last.ms) || 0 : 0
    const lastError = last && !last.ok ? String(last.error || "") : ""
    let level: ProbeLevel = "unknown"
    if (sampleCount >= 1) {
        if (recentOk === false && (cell?.failStreak || 0) >= FAIL_STREAK_DISABLE) level = "down"
        else if (recentOk === false && recentSoft) level = "watch"
        else if (recentOk === false) level = "fail"
        else if (okRatio >= 0.7) level = "ok"
        else if (okRatio >= 0.4) level = "watch"
        else level = "fail"
    }
    return {
        sampleCount,
        okCount,
        failCount,
        okRatio: Math.round(okRatio * 1000) / 1000,
        avgMs,
        lastMs,
        recentOk,
        failStreak: Number(cell?.failStreak) || 0,
        level,
        lastError: lastError.slice(0, 160),
        updatedAt: cell?.updatedAt || "",
        history: outcomes.slice(-WINDOW).map(x => ({ ok: Boolean(x.ok), ms: Number(x.ms) || 0, at: x.at || "" })),
    }
}

export function recordProbeOutcome(
    sourceId: string,
    platform: string,
    result: { ok: boolean; ms?: number; error?: string; soft?: boolean } = { ok: false },
): { shouldDisable: boolean; summary: ProbeSummary; failStreak: number } {
    const sid = String(sourceId || "").trim()
    const plat = String(platform || "").trim().toLowerCase()
    const data = readRaw()
    const key = probeCellKey(sid, plat)
    const prev = data.cells[key] || emptyCell()
    const outcomes = Array.isArray(prev.outcomes) ? [...prev.outcomes] : []
    const at = new Date().toISOString()
    outcomes.push({
        ok: result.ok ? 1 : 0,
        ms: Math.max(0, Math.round(Number(result.ms) || 0)),
        at,
        error: result.ok ? "" : String(result.error || "").slice(0, 200),
        soft: !result.ok && result.soft ? 1 : 0,
    })
    while (outcomes.length > WINDOW) outcomes.shift()

    const prevStreak = Number(prev.failStreak) || 0
    const failStreak = result.ok ? 0 : (result.soft ? prevStreak : prevStreak + 1)
    const cell: ProbeCellRaw = { outcomes, failStreak, updatedAt: at }
    data.cells[key] = cell
    writeRaw(data)

    const summary = summarizeCell(cell)
    const crossed = !result.ok && !result.soft && failStreak >= FAIL_STREAK_DISABLE && prevStreak < FAIL_STREAK_DISABLE
    return { shouldDisable: crossed, summary, failStreak }
}

export function getProbeCell(sourceId: string, platform: string): ProbeSummary | null {
    const data = readRaw()
    const cell = data.cells[probeCellKey(sourceId, platform)]
    return cell ? summarizeCell(cell) : null
}

function latencyScoreFromMs(ms: number): number {
    const n = Math.max(50, Number(ms) || 5000)
    return Math.round(Math.max(10, Math.min(90, 118 - Math.log10(n) * 32)))
}

export function getProbeScore(sourceId: string, platform: string): number {
    const summary = getProbeCell(sourceId, platform)
    if (!summary || summary.sampleCount < 1) return 0
    if (summary.level === "down") return -220
    if (summary.level === "fail") return -120
    if (summary.level === "watch") {
        const watchMs = Math.max(80, Number(summary.lastMs) || Number(summary.avgMs) || 8000)
        return Math.max(5, Math.min(25, latencyScoreFromMs(watchMs) - 40))
    }
    const ms = Math.max(50, (summary.recentOk && Number(summary.lastMs) > 0)
        ? Number(summary.lastMs)
        : (Number(summary.avgMs) || Number(summary.lastMs) || 5000))
    return latencyScoreFromMs(ms)
}

export function setProbeMeta(patch: ProbeMeta): ProbeMeta {
    const data = readRaw()
    data.meta = { ...(data.meta || {}), ...patch, updatedAt: new Date().toISOString() }
    writeRaw(data)
    return data.meta
}

export function getProbeMeta(): ProbeMeta {
    return readRaw().meta || {}
}

export function getProbePublicBySource(sourceIds: string[] | null = null): ProbePublicBySource {
    const data = readRaw()
    const allow = Array.isArray(sourceIds) && sourceIds.length ? new Set(sourceIds.map(String)) : null
    const bySource: ProbePublicBySource["sources"] = {}
    const runtimes = activeOnlineSourceRuntimes()
    const nameOf = (sid: string, plat: string) => {
        const descriptor = runtimes.find(r => r.id === sid)?.sources?.[plat]
        return descriptor?.name || ""
    }
    // 先按插件实际声明的平台列出全部支持项（未检测时为 unknown），再叠加检测结果。
    for (const runtime of runtimes) {
        const sid = runtime.id
        if (allow && !allow.has(sid)) continue
        for (const [plat, info] of Object.entries(runtime.sources || {})) {
            if (!isValidPlatformKey(plat)) continue
            const actions = Array.isArray(info?.actions) ? info.actions : []
            if (actions.length && !actions.includes("musicUrl")) continue
            if (String(info?.type || "music").toLowerCase() !== "music") continue
            if (!bySource[sid]) bySource[sid] = { platforms: [], okCount: 0, downCount: 0, total: 0, level: "unknown" }
            bySource[sid].platforms.push({
                id: plat,
                label: platformLabel(plat, nameOf(sid, plat)),
                ...summarizeCell({ outcomes: [], failStreak: 0, updatedAt: "" }),
            })
        }
    }
    for (const [key, cell] of Object.entries(data.cells || {})) {
        const [sid, plat] = String(key).split("|")
        if (!sid || !plat) continue
        if (allow && !allow.has(sid)) continue
        if (!KNOWN_MUSIC_PLATFORMS.has(plat)) continue
        const summary = summarizeCell(cell)
        if (!bySource[sid]) bySource[sid] = { platforms: [], okCount: 0, downCount: 0, total: 0, level: "unknown" }
        const existing = bySource[sid].platforms.find(p => p.id === plat)
        if (existing) Object.assign(existing, summary)
        else bySource[sid].platforms.push({ id: plat, label: platformLabel(plat, nameOf(sid, plat)), ...summary })
    }
    for (const entry of Object.values(bySource)) {
        entry.platforms.sort((a, b) => a.label.localeCompare(b.label, "zh"))
        const plats = entry.platforms
        const ok = plats.filter(p => p.level === "ok").length
        const down = plats.filter(p => p.level === "down" || p.level === "fail").length
        entry.okCount = ok
        entry.downCount = down
        entry.total = plats.length
        entry.level = down && ok ? "mixed" : (down ? "down" : (ok ? "ok" : "unknown"))
    }
    return { config: getProbeConfig(), meta: getProbeMeta(), sources: bySource }
}

function collectProbeTargets(runtimes: OnlineSourceRuntime[]): Array<{ sourceId: string; platform: string; runtime: OnlineSourceRuntime }> {
    const targets: Array<{ sourceId: string; platform: string; runtime: OnlineSourceRuntime }> = []
    for (const runtime of runtimes) {
        for (const platform of Object.keys(runtime.sources || {})) {
            if (!isValidPlatformKey(platform)) continue
            const info = runtime.sources[platform]
            const actions = Array.isArray(info?.actions) ? info.actions : []
            // 未声明 actions 视为支持 musicUrl
            if (actions.length && !actions.includes("musicUrl")) continue
            const type = String(info?.type || "music").toLowerCase()
            if (type && type !== "music") continue
            if (!PROBEABLE_PLATFORMS.has(platform) && !info?.name) continue
            if (!PROBEABLE_PLATFORMS.has(platform) && !/music|song|audio/i.test(String(info?.name || ""))) continue
            targets.push({ sourceId: runtime.id, platform, runtime })
        }
    }
    return targets
}

function pickQualities(runtime: OnlineSourceRuntime, platform: string): string[] {
    const declared = runtime.sources?.[platform]?.qualitys
    const list = Array.isArray(declared) && declared.length
        ? declared.map(String).filter(Boolean)
        : ["128k", "320k"]
    const ordered = [
        ...PROBE_QUALITY_ORDER.filter(q => list.includes(q)),
        ...list.filter(q => !PROBE_QUALITY_ORDER.includes(q)),
    ]
    const uniq = [...new Set(ordered)]
    return (uniq.length ? uniq : ["128k"]).slice(0, MAX_QUALITY_TRIES)
}

function collectTracks(search: { list?: OnlineSong[] }): OnlineSong[] {
    const list = Array.isArray(search?.list) ? search.list : []
    return list
        .filter(t => {
            const m = (t?.raw || t) as Record<string, unknown>
            return Boolean(m && (m.songId || m.songmid || m.hash || m.copyrightId || m.id || m.rid))
        })
        .slice(0, MAX_TRACK_TRIES)
}

function pickField(...values: unknown[]): string {
    for (const value of values) {
        if (value != null && value !== "") return String(value)
    }
    return ""
}

/** 与 lemon-music server/utils/musicInfo.js buildMusicInfo 一致。 */
function buildMusicInfo(input: Record<string, unknown> = {}): Record<string, unknown> {
    const body = input || {}
    const albumMid = pickField(body.albumMid, body.albummid, body.albumId)
    const cover = pickField(body.img, body.picUrl)
    const songId = pickField(body.songId, body.songmid, body.hash, body.copyrightId, body.id)
    const songmid = pickField(body.songmid, body.songId, body.hash, body.copyrightId, body.id)
    const musicId = pickField(body.musicId, body.songId, body.songmid, body.hash, body.copyrightId, body.id)
    return {
        ...body,
        source: pickField(body.source),
        name: body.name || "",
        singer: body.singer || "",
        album: body.album || body.albumName || "",
        albumName: body.albumName || body.album || "",
        songId,
        songmid,
        strMediaMid: pickField(body.strMediaMid),
        hash: pickField(body.hash, songId, songmid),
        copyrightId: pickField(body.copyrightId, songId),
        albumAudioId: body.albumAudioId || "",
        albumId: pickField(body.albumId, albumMid),
        albumMid,
        albummid: albumMid,
        duration: body.duration ?? body.interval ?? "",
        durationMs: Number(body.durationMs) > 0 ? Math.round(Number(body.durationMs)) : 0,
        interval: body.interval ?? body.duration ?? "",
        musicId,
        rid: body.rid || "",
        dcTargetId: body.dcTargetId || "",
        img: cover,
        picUrl: cover,
        types: Array.isArray(body.types) ? body.types : [],
        qualitys: Array.isArray(body.qualitys) ? body.qualitys : [],
    }
}

async function searchForProbe(runtime: OnlineSourceRuntime, platform: string, keyword: string): Promise<{ list: OnlineSong[] }> {
    if (lxBuiltinSearch.AVAILABLE_SOURCES[platform]) {
        return lxBuiltinSearch.searchMusic(keyword, platform, 1, 8)
    }
    if (runtime.sources?.[platform]?.searchable) {
        return runtime.search(platform, keyword, 1, 8)
    }
    if (CORE_PLATFORM_ORDER.includes(platform)) {
        return lxBuiltinSearch.searchMusic(keyword, platform, 1, 8)
    }
    const err = new Error("该平台无搜索能力（仅取链），无法用搜歌判定；不按失效处理")
    ;(err as Error & { code?: string }).code = "PROBE_NO_SEARCH"
    throw err
}

function isSoftProbeError(message = "", code = ""): boolean {
    if (code === "PROBE_NO_SEARCH") return true
    return /无搜索能力|仅取链|仅提供播放取链|不支持搜索|搜索无结果|没有可用的插件音源/i.test(String(message || ""))
}

async function tryMusicUrl(runtime: OnlineSourceRuntime, platform: string, track: OnlineSong, quality: string): Promise<void> {
    const musicInfo = { ...(track.raw || {}), source: platform, quality }
    await withTimeout(
        runtime.request("musicUrl", platform, { type: quality, quality, musicInfo }),
        PROBE_TIMEOUT_MS,
        "取链超时",
    )
}

async function probeOne(target: { sourceId: string; platform: string; runtime: OnlineSourceRuntime }) {
    const { sourceId, platform, runtime } = target
    const t0 = Date.now()
    let lastError = ""
    let soft = false
    const qualities = pickQualities(runtime, platform)
    const keywords = rotateKeywords().slice(0, MAX_KEYWORD_TRIES)

    for (let ki = 0; ki < keywords.length; ki++) {
        const keyword = keywords[ki]
        let search: { list?: OnlineSong[] }
        try {
            search = await withTimeout(searchForProbe(runtime, platform, keyword), PROBE_TIMEOUT_MS, "搜索超时")
        } catch (error) {
            const err = error as Error & { code?: string }
            lastError = err?.message || String(error) || "搜索失败"
            soft = isSoftProbeError(lastError, err?.code)
            if (err?.code === "PROBE_NO_SEARCH") break
            if (ki < keywords.length - 1) await sleep(150)
            continue
        }
        const tracks = collectTracks(search)
        if (!tracks.length) {
            lastError = `搜索无结果（${keyword}）`
            soft = true
            if (ki < keywords.length - 1) await sleep(150)
            continue
        }
        // 已搜到候选：后续取链失败算硬失败
        soft = false
        for (const track of tracks) {
            for (const quality of qualities) {
                try {
                    const info = buildMusicInfo({ ...((track.raw || track) as Record<string, unknown>), source: platform, quality })
                    const url = normalizeMediaUrl(await withTimeout(
                        runtime.request("musicUrl", platform, { type: quality, quality, musicInfo: info }),
                        PROBE_TIMEOUT_MS,
                        "取链超时",
                    ))
                    if (!url) throw new Error("播放链接为空")
                    const ms = Date.now() - t0
                    const { summary, failStreak } = recordProbeOutcome(sourceId, platform, { ok: true, ms })
                    return { sourceId, platform, ok: true, ms, summary, failStreak }
                } catch (error) {
                    lastError = error instanceof Error ? error.message : String(error)
                }
            }
        }
        if (ki < keywords.length - 1) await sleep(150)
    }
    const ms = Date.now() - t0
    const { summary, failStreak } = recordProbeOutcome(sourceId, platform, {
        ok: false, ms, error: lastError || "探针失败", soft,
    })
    return { sourceId, platform, ok: false, ms, error: lastError || "探针失败", soft, summary, failStreak }
}

async function mapPool<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = []
    let i = 0
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (i < items.length) {
            const idx = i++
            results[idx] = await worker(items[idx])
        }
    })
    await Promise.all(runners)
    return results
}

/** 与 lemon-music runSourceProbeRound 一致；sourceIds 为空则检测全部激活音源的全部平台。 */
export async function runSourceProbeRound(opts: { reason?: string; sourceIds?: string[] | null } = {}): Promise<ProbeRoundResult> {
    const reason = opts.reason || "schedule"
    if (running) return { ok: false, skipped: true, reason: "busy" }
    running = true
    const startedAt = new Date().toISOString()
    try {
        const filterIds = Array.isArray(opts.sourceIds)
            ? [...new Set(opts.sourceIds.map(id => String(id || "").trim()).filter(Boolean))]
            : []
        let targets = collectProbeTargets(activeOnlineSourceRuntimes())
        if (filterIds.length) {
            const allow = new Set(filterIds)
            targets = targets.filter(t => allow.has(String(t.sourceId)))
        }
        if (!targets.length) {
            setProbeMeta({
                lastRunAt: startedAt,
                lastReason: reason,
                lastOk: 0,
                lastFail: 0,
                lastTotal: 0,
                lastError: filterIds.length ? "指定音源无可测平台（需已激活且支持取链）" : "无激活音源可测",
            })
            return { ok: true, total: 0, okCount: 0, failCount: 0, results: [], sourceIds: filterIds }
        }
        const results = await mapPool(targets, CONCURRENCY, probeOne)
        const ok = results.filter(r => r?.ok).length
        const fail = results.length - ok
        setProbeMeta({
            lastRunAt: startedAt,
            lastFinishedAt: new Date().toISOString(),
            lastReason: reason,
            lastOk: ok,
            lastFail: fail,
            lastTotal: results.length,
            lastError: "",
        })
        console.log(`[OnlineProbe] ${reason}${filterIds.length ? ` [${filterIds.join(",")}]` : ""}: ${ok}/${results.length} 成功`)
        return { ok: true, total: results.length, okCount: ok, failCount: fail, results, sourceIds: filterIds }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        setProbeMeta({ lastRunAt: startedAt, lastReason: reason, lastError: message })
        console.warn("[OnlineProbe]", message)
        return { ok: false, error: message }
    } finally {
        running = false
    }
}

function clearTimer(): void {
    if (timer) { clearInterval(timer as unknown as number); timer = null }
}

export function rescheduleSourceProbe(): void {
    const cfg = getProbeConfig()
    currentIntervalMin = cfg.intervalMin
    clearTimer()
    if (!started || !cfg.enabled) return
    const ms = Math.max(15, cfg.intervalMin) * 60 * 1000
    timer = nodeSetInterval(() => {
        if (!getProbeConfig().enabled) return
        void runSourceProbeRound({ reason: "schedule" })
    }, ms)
    timer.unref?.()
}

export function startSourceProbeScheduler(): void {
    if (started) return
    started = true
    const cfg = getProbeConfig()
    currentIntervalMin = cfg.intervalMin
    bootTimer = nodeSetTimeout(() => {
        if (!getProbeConfig().enabled) return
        void runSourceProbeRound({ reason: "boot" })
    }, 3 * 60 * 1000)
    bootTimer.unref?.()
    rescheduleSourceProbe()
    console.log(`[OnlineProbe] 已安排音源监测（${cfg.enabled ? `每 ${cfg.intervalMin} 分钟` : "已关闭"}）`)
}

export function stopSourceProbeScheduler(): void {
    clearTimer()
    if (bootTimer) { clearTimeout(bootTimer as unknown as number); bootTimer = null }
    started = false
}

export function updateProbeScheduleConfig(patch: Partial<ProbeConfig>): ProbeConfig {
    const cfg = setProbeConfig(patch)
    if (started) rescheduleSourceProbe()
    return cfg
}

export function getSourceProbeStatus(): ProbePublicBySource & {
    running: boolean
    scheduled: boolean
    intervalMin: number
    failStreakDisable: number
} {
    return {
        ...getProbePublicBySource(),
        running,
        scheduled: started,
        intervalMin: currentIntervalMin,
        failStreakDisable: FAIL_STREAK_DISABLE,
    }
}

export function isSourceProbeRunning(): boolean {
    return running
}
