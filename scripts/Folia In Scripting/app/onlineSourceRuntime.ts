/**
 * 在线音源插件运行时（App 业务层）。
 *
 * 支持四类 .js 自定义音源，与 lemon-music 的加载约定对齐：
 *  - 落雪 LX Music：lx.send('inited', { sources }) / lx.on('request', handler) / lx.request
 *  - 澜音 CeruMusic：cerumusic.* + default export { sources, musicUrl, getLyric, getPic }
 *  - MusicFree / BakaMusic：module.exports 或 default export { platform, getMediaSource, search, ... }
 *  - lemon-music 社区功能包（本模块只消费其音源脚本，不依赖 Node 主进程）
 *
 * 运行时基于 Scripting 的 node:vm（同 VM 隔离全局作用域，非安全沙箱），
 * 仅注入音源脚本所需的浏览器/插件兼容面；所有网络请求走宿主 fetch，
 * Web 页只通过本地 HTTP API 消费规范化结果，不直接执行插件脚本。
 */
import { createContext as createVmContext, runInContext } from "node:vm"
import crypto from "node:crypto"
import zlib from "node:zlib"
import querystring from "node:querystring"
import url from "node:url"

const lxBuiltinSearch = require("./lxBuiltinSearch.js") as {
    AVAILABLE_SOURCES: Record<string, unknown>
    searchMusic: (keyword: string, platform: string, page: number, limit: number) => Promise<{ list?: any[] }>
}

const META_TAGS = ["name", "description", "version", "author", "homepage", "updateurl", "sourceurl", "url"]
const SUPPORTED_ACTIONS = ["musicUrl", "lyric", "pic"]
const SUPPORTED_QUALITYS = ["128k", "320k", "flac", "flac24bit", "hires", "atmos", "atmos_plus", "master"]
const QUALITY_ALIASES: Record<string, string> = {
    "96k": "128k", "192k": "320k", dolby: "atmos", vinyl: "master",
}
const QUALITY_FALLBACKS: Record<string, string[]> = {
    "128k": ["128k", "standard", "super", "high"],
    "320k": ["320k", "high", "super", "exhigh", "128k"],
    flac: ["flac", "lossless", "hires", "320k"],
    flac24bit: ["flac24bit", "flac", "hires", "lossless"],
    hires: ["hires", "flac24bit", "flac", "lossless"],
    atmos: ["atmos", "dolby", "spatial", "flac", "128k"],
    atmos_plus: ["atmos_plus", "atmos", "dolby", "flac", "128k"],
    master: ["master", "vinyl", "hires", "flac", "320k"],
}

export type OnlineSourceFormat = "lx" | "ceru" | "musicfree" | "unknown"
export type OnlineSourceAction = "musicUrl" | "lyric" | "pic"

export interface OnlineSourceDescriptor {
    key: string
    name: string
    type: string
    actions: OnlineSourceAction[]
    qualitys: string[]
    searchable: boolean
}

export interface OnlineScriptMeta {
    name: string
    description: string
    version: string
    author: string
    homepage: string
    updateUrl: string
    format: OnlineSourceFormat
}

export interface OnlineSong {
    id: string
    source: string
    sourceKey: string
    /** 所属插件 id，由 store 层补写，便于把搜索结果直接加入插件队列。 */
    pluginId?: string
    name: string
    singer: string
    album: string
    img: string
    duration: number
    interval: string
    qualitys: string[]
    /** 原始插件条目，取链/歌词时原样回传给插件 */
    raw: Record<string, unknown>
}

export interface OnlineSearchResult {
    list: OnlineSong[]
    allPage: number
    total: number
}

export interface OnlineSourceRuntime {
    id: string
    script: string
    meta: OnlineScriptMeta
    format: OnlineSourceFormat
    sources: Record<string, OnlineSourceDescriptor>
    request: (action: OnlineSourceAction, source: string, info: Record<string, unknown>) => Promise<any>
    search: (source: string, keyword: string, page: number, limit: number) => Promise<OnlineSearchResult>
    dispose: () => void
}

export interface OnlinePluginManifestEntry {
    url: string
    name: string
    version: string
    author: string
}

/** 解析落雪脚本头部 JSDoc 元数据。 */
export function parseScriptMeta(script: string): OnlineScriptMeta {
    const meta: Record<string, string> = {}
    const text = String(script || "").trimStart()
    const match = text.match(/^\/\*!?([\s\S]*?)\*\//)
    if (match) {
        for (const line of match[1].split("\n")) {
            const cleaned = line.replace(/^\s*\*?\s*/, "").trim()
            const tag = cleaned.match(/^@(\w+)\s+(.*)$/)
            if (!tag) continue
            const key = tag[1].toLowerCase()
            if (!META_TAGS.includes(key)) continue
            let value = tag[2].replace(/\s*\*+\s*$/, "").trim()
            if (key === "version") value = value.replace(/^v/i, "")
            if (value) meta[key] = value
        }
    }
    // MusicFree / BakaMusic 插件常用常量声明而非 JSDoc
    const peek = peekPluginMeta(text)
    const name = meta.name || peek.name || ""
    const homepage = meta.homepage || peek.homepage || ""
    return {
        name,
        description: meta.description || peek.description || "",
        version: meta.version || peek.version || "",
        author: meta.author || peek.author || "",
        homepage,
        updateUrl: meta.updateurl || meta.sourceurl || meta.url || homepage || peek.homepage || "",
        format: detectSourceFormat(text),
    }
}

function quotedAssign(text: string, key: string): string {
    const re = new RegExp(
        `(?:(?:const|let|var)\\s+)?${key}\\s*[:=]\\s*['"\`]([^'"\`]{1,160})['"\`]`,
        "i",
    )
    return String(text || "").match(re)?.[1]?.trim() || ""
}

export function peekPluginMeta(script: string): {
    name: string; version: string; author: string; homepage: string; description: string
} {
    const text = String(script || "")
    const platformNameConst = quotedAssign(text, "PLATFORM_NAME")
    const platformQuoted = quotedAssign(text, "platform")
    let name = platformQuoted || platformNameConst
    if (!name && /platform\s*:\s*PLATFORM_NAME\b/.test(text)) name = platformNameConst
    if (!name) {
        const rawName = quotedAssign(text, "name")
        if (rawName && rawName !== "API Key" && !/^key$/i.test(rawName)) name = rawName
    }
    return {
        name,
        version: quotedAssign(text, "version"),
        author: quotedAssign(text, "author"),
        homepage: quotedAssign(text, "srcUrl") || quotedAssign(text, "homepage"),
        description: quotedAssign(text, "description"),
    }
}

/** 解析 MusicFree 插件清单 JSON（单 URL 字符串数组或 { url, name, version } 数组）。 */
export function tryParsePluginManifest(text: string, baseUrl = ""): OnlinePluginManifestEntry[] | null {
    const raw = String(text || "").trim()
    if (!raw.startsWith("{") && !raw.startsWith("[")) return null
    let data: any
    try { data = JSON.parse(raw) } catch { return null }
    const list = Array.isArray(data) ? data : data?.plugins
    if (!Array.isArray(list) || !list.length) return null
    const entries: OnlinePluginManifestEntry[] = []
    for (const item of list) {
        const u = typeof item === "string" ? item : (item?.url || item?.href || item?.src || "")
        if (!u) continue
        let href = ""
        try { href = new URL(String(u), baseUrl || undefined).href } catch { continue }
        if (!/^https?:\/\//i.test(href)) continue
        entries.push({
            url: href,
            name: typeof item === "object" ? String(item.name || item.platform || "").trim() : "",
            version: typeof item === "object" ? String(item.version || item.currentVersion || "").trim() : "",
            author: typeof item === "object" ? String(item.author || "").trim() : "",
        })
    }
    return entries.length ? entries : null
}

/** 识别 .js 音源脚本格式。 */
export function detectSourceFormat(script: string): OnlineSourceFormat {
    const s = String(script || "")
    if (!s.trim()) return "unknown"
    if (/\bcerumusic\b/.test(s) || /\bcreatePlugin\s*\(/.test(s)) return "ceru"
    if (/\bgetMediaSource\b/.test(s) || /\bplatform\s*:\s*['"`]/.test(s) || /\bmodule\.exports\s*=/.test(s)) {
        if (!/lx\s*\.\s*send|lx\s*\.\s*on/.test(s)) return "musicfree"
    }
    if (/globalThis\s*\.\s*lx|EVENT_NAMES|lx\s*\.\s*send|lx\s*\.\s*on/.test(s) || /@name\s+/i.test(s)) return "lx"
    if (/\bgetMediaSource\b|\bplatform\s*:\s*['"`]/.test(s) && /\b(module\.exports|export\s+default|exports\.default)\b/.test(s)) {
        return "musicfree"
    }
    return "unknown"
}

function toBuffer(data: unknown, encoding?: string): Buffer {
    if (Buffer.isBuffer(data)) return data
    if (data instanceof Uint8Array) return Buffer.from(data)
    if (data instanceof ArrayBuffer) return Buffer.from(data)
    if (typeof data === "string") {
        if (encoding === "base64") return Buffer.from(data, "base64")
        if (encoding === "hex") return Buffer.from(data, "hex")
        return Buffer.from(data, (encoding as BufferEncoding) || "utf8")
    }
    return Buffer.from(String(data ?? ""), "utf8")
}

function bufToString(buf: Buffer, encoding = "utf8"): string {
    if (encoding === "base64") return buf.toString("base64")
    if (encoding === "hex") return buf.toString("hex")
    if (encoding === "buffer") return buf.toString("binary")
    return buf.toString((encoding as BufferEncoding) || "utf8")
}

/** 纯 JS RSA PKCS#1 v1.5 公钥加密（Scripting 的 node:crypto 未提供 publicEncrypt）。 */
function rsaPkcs1Encrypt(data: Buffer, pem: string, noPadding = false): Buffer {
    const cleaned = String(pem || "")
        .replace(/-----BEGIN [^-]+-----/g, "")
        .replace(/-----END [^-]+-----/g, "")
        .replace(/\s+/g, "")
    const der = Buffer.from(cleaned, "base64")
    // 解析 SubjectPublicKeyInfo / RSAPublicKey 的 DER TLV
    const readTlv = (buf: Buffer, start: number, tag: number): { value: Buffer; next: number } => {
        let pos = start
        if (buf[pos++] !== tag) throw new Error("无效的 RSA 公钥格式")
        const first = buf[pos++]
        if (first == null) throw new Error("无效的 RSA 公钥格式")
        let len: number
        if (first < 0x80) len = first
        else {
            const count = first & 0x7f
            len = 0
            for (let i = 0; i < count; i++) len = len * 256 + buf[pos++]
        }
        return { value: buf.subarray(pos, pos + len), next: pos + len }
    }
    let rsapub: Buffer
    if (der[0] === 0x30) {
        const outer = readTlv(der, 0, 0x30).value
        if (outer[0] === 0x30) {
            const alg = readTlv(outer, 0, 0x30)
            const bitString = readTlv(outer, alg.next, 0x03).value
            const inner = bitString[0] === 0x00 ? bitString.subarray(1) : bitString
            rsapub = readTlv(inner, 0, 0x30).value
        } else if (outer[0] === 0x02) {
            rsapub = outer
        } else {
            throw new Error("无效的 RSA 公钥格式")
        }
    } else {
        throw new Error("无效的 RSA 公钥格式")
    }
    const modTlv = readTlv(rsapub, 0, 0x02)
    const expTlv = readTlv(rsapub, modTlv.next, 0x02)
    const stripLeadingZero = (b: Buffer): Buffer => b[0] === 0x00 ? b.subarray(1) : b
    const n = BigInt("0x" + stripLeadingZero(modTlv.value).toString("hex"))
    const e = BigInt("0x" + stripLeadingZero(expTlv.value).toString("hex"))
    const k = Math.ceil(n.toString(2).length / 8)
    let m: bigint
    if (noPadding) {
        m = BigInt("0x" + data.toString("hex"))
    } else {
        const maxLen = k - 11
        if (data.length > maxLen) throw new Error("RSA 明文过长")
        const ps = Buffer.alloc(k - 3 - data.length, 0xff)
        m = BigInt("0x00" + "02" + ps.toString("hex") + "00" + data.toString("hex"))
    }
    let result = 1n
    let base = m % n
    let exp = e
    while (exp > 0n) {
        if (exp & 1n) result = (result * base) % n
        base = (base * base) % n
        exp >>= 1n
    }
    return Buffer.from(result.toString(16).padStart(k * 2, "0"), "hex")
}

function createCryptoUtils() {
    return {
        createHash: (alg: string) => crypto.createHash(alg),
        createHmac: (alg: string, key: any) => crypto.createHmac(alg, key),
        createCipheriv: (alg: string, key: any, iv: any) => crypto.createCipheriv(alg, key, iv),
        createDecipheriv: (alg: string, key: any, iv: any) => crypto.createDecipheriv(alg, key, iv),
        randomBytes: (size: number) => crypto.randomBytes(size),
        constants: { RSA_PKCS1_PADDING: 1, RSA_NO_PADDING: 3 },
        publicEncrypt: (options: { key: string; padding?: number }, data: Buffer | string) =>
            rsaPkcs1Encrypt(toBuffer(data), options.key, options.padding === 3),
    }
}

function createPakoStub() {
    return {
        inflate: (data: any) => zlib.inflateSync(toBuffer(data) as any),
        deflate: (data: any) => zlib.deflateSync(toBuffer(data) as any),
        ungzip: (data: any) => zlib.gunzipSync(toBuffer(data) as any),
        gzip: (data: any) => zlib.gzipSync(toBuffer(data) as any),
    }
}

function decodeEntities(str: string): string {
    return String(str ?? "")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
}

function createDayjsStub() {
    const wrap = (input?: any) => {
        const d = input == null || input === "" ? new Date() : new Date(input)
        return {
            unix: () => Math.floor(d.getTime() / 1000),
            valueOf: () => d.getTime(),
            toDate: () => d,
            format: () => d.toISOString(),
        }
    }
    wrap.unix = (n: number) => wrap(Number(n) * 1000)
    return wrap
}

/** 统一 fetch 包装：支持 callback 形态、JSON 自动解析、超时与重定向。 */
function createPluginFetch(): (url: string, options?: any, callback?: any) => Promise<any> {
    return async (input: string, options: any = {}, callback?: any) => {
        const run = async () => {
            const opts = typeof options === "string" ? { method: options } : { ...(options || {}) }
            const method = String(opts.method || "get").toUpperCase()
            const headers: Record<string, string> = {}
            for (const [k, v] of Object.entries(opts.headers || {})) {
                if (v != null) headers[k] = String(v)
            }
            let body = opts.body
            if (body != null && typeof body === "object" && !(body instanceof Uint8Array) && !Buffer.isBuffer(body)) {
                body = JSON.stringify(body)
                if (!Object.keys(headers).some(k => k.toLowerCase() === "content-type")) {
                    headers["Content-Type"] = "application/json"
                }
            }
            const timeout = Math.min(Math.max(Number(opts.timeout) || 20000, 1000), 60000)
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), timeout)
            try {
                const response = await fetch(String(input), {
                    method,
                    headers,
                    body: method === "GET" || method === "HEAD" ? undefined : body,
                    allowInsecureRequest: true,
                    timeout: Math.ceil(timeout / 1000),
                    signal: controller.signal,
                } as any)
                const array = new Uint8Array(await response.arrayBuffer())
                const buf = Buffer.from(array)
                const contentType = String(response.headers.get("content-type") || "")
                const asJson = opts.json !== false && /json/i.test(contentType)
                let parsed: any = buf
                if (asJson) {
                    try { parsed = JSON.parse(buf.toString("utf8")) } catch { parsed = buf }
                } else {
                    // LX/Ceru 插件通常用 `typeof body === 'string'` 后再 JSON.parse；
                    // text/html / text/plain 的 JSON 接口若返回 Buffer 会导致解析失败。
                    parsed = buf.toString("utf8")
                }
                return {
                    statusCode: response.status,
                    statusMessage: response.statusText,
                    headers: Object.fromEntries(response.headers),
                    body: parsed,
                    rawBody: buf,
                }
            } finally {
                clearTimeout(timer)
            }
        }
        if (typeof callback === "function") {
            return run().then(r => callback(null, r, r.body), e => callback(e))
        }
        return run()
    }
}

function createCerumusicApi() {
    const request = createPluginFetch()
    return {
        request,
        utils: {
            crypto: {
                aesEncrypt(data: any, mode: string, key: string, iv: string, encoding = "base64") {
                    const cipher = crypto.createCipheriv(
                        `aes-${String(key).length * 8}-${String(mode || "cbc").toLowerCase()}`,
                        toBuffer(key) as any, toBuffer(iv || "") as any,
                    )
                    return bufToString(Buffer.concat([cipher.update(toBuffer(data) as any), cipher.final()] as any) as any, encoding)
                },
                aesDecrypt(data: any, mode: string, key: string, iv: string, encoding = "utf8") {
                    const decipher = crypto.createDecipheriv(
                        `aes-${String(key).length * 8}-${String(mode || "cbc").toLowerCase()}`,
                        toBuffer(key) as any, toBuffer(iv || "") as any,
                    )
                    return bufToString(Buffer.concat([decipher.update(toBuffer(data, "base64") as any), decipher.final()] as any) as any, encoding)
                },
                md5: (str: any) => crypto.createHash("md5").update(String(str ?? ""), "utf8").digest("hex"),
                randomBytes: (size: number) => crypto.randomBytes(size),
                RSA: (data: any, key: string, options: any = {}) =>
                    bufToString(rsaPkcs1Encrypt(toBuffer(data), key, options.padding === "RSA_NO_PADDING"), options.encoding || "base64"),
                rsaEncrypt(data: any, key: string, options: any = {}) {
                    return this.RSA(data, key, options)
                },
                PKCS1Encrypt(str: any, key: string) {
                    let pem = String(key || "")
                    if (!pem.includes("BEGIN")) pem = `-----BEGIN PUBLIC KEY-----\n${pem}\n-----END PUBLIC KEY-----`
                    return rsaPkcs1Encrypt(toBuffer(str), pem).toString("base64")
                },
            },
            buffer: {
                from: (...args: any[]) => Buffer.from(...(args as [any])),
                bufToString,
                gzip: (data: any) => zlib.gzipSync(toBuffer(data) as any),
                gunzip: (data: any) => zlib.gunzipSync(toBuffer(data) as any),
            },
        },
        NoticeCenter: {
            send: (title: string, content: string) => console.log(`[OnlineSource] ${title || ""}: ${content || ""}`),
        },
    }
}

function createLxUtils() {
    const cc = createCryptoUtils()
    return {
        crypto: {
            aesEncrypt: (buffer: any, mode: string, key: any, iv: any) => {
                const cipher = cc.createCipheriv(mode, key, iv)
                return Buffer.concat([cipher.update(toBuffer(buffer) as any), cipher.final()] as any) as any
            },
            rsaEncrypt: (buffer: any, key: string) => {
                const data = toBuffer(buffer)
                const pad = Buffer.alloc(128 - data.length)
                return rsaPkcs1Encrypt(Buffer.concat([pad, data] as any), key, true)
            },
            randomBytes: (size: number) => cc.randomBytes(size),
            md5: (str: any) => cc.createHash("md5").update(str as any).digest("hex"),
        },
        buffer: {
            from: (...args: any[]) => Buffer.from(...(args as [any])),
            concat: (...args: any[]) => Buffer.concat(args.map((item: any) => toBuffer(item)) as any),
            bufToString: (buf: any, format?: string) => Buffer.from(buf, "binary").toString((format as BufferEncoding) || "utf8"),
        },
        zlib: {
            inflate: (buf: any) => Promise.resolve(zlib.inflateSync(toBuffer(buf) as any)),
            deflate: (data: any) => Promise.resolve(zlib.deflateSync(toBuffer(data) as any)),
        },
    }
}

function createLxDocumentShim(rawScript: string) {
    const scriptEl = {
        innerText: rawScript,
        textContent: rawScript,
        src: "",
        type: "text/javascript",
        tagName: "SCRIPT",
        nodeName: "SCRIPT",
        getAttribute: () => null,
    }
    const list = Object.freeze([scriptEl])
    const doc: any = {
        getElementsByTagName: (tag: string) => String(tag || "").toLowerCase() === "script" ? list : [],
        querySelector: (sel: string) => /^script/i.test(String(sel || "").trim()) ? scriptEl : null,
        querySelectorAll: (sel: string) => /^script/i.test(String(sel || "").trim()) ? list : [],
        createElement: () => ({ setAttribute: () => {}, appendChild: () => {}, style: {}, innerText: "", textContent: "" }),
        createTextNode: (t: any) => ({ textContent: String(t ?? ""), nodeValue: String(t ?? "") }),
        body: { appendChild: () => {}, removeChild: () => {} },
        head: { appendChild: () => {}, removeChild: () => {} },
        documentElement: { appendChild: () => {}, removeChild: () => {} },
        location: {
            href: "https://lxmusic.local/", protocol: "https:", host: "lxmusic.local", hostname: "lxmusic.local",
            pathname: "/", search: "", hash: "", origin: "https://lxmusic.local",
        },
        readyState: "complete",
        currentScript: scriptEl,
    }
    return doc
}

function createLxNavigatorShim() {
    return {
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 lx-music-desktop/2.12.0",
        appCodeName: "Mozilla", appName: "Netscape", language: "zh-CN", languages: ["zh-CN", "zh", "en"],
        platform: "Win32", product: "Gecko", hardwareConcurrency: 8, deviceMemory: 8,
        maxTouchPoints: 0, cookieEnabled: true, webdriver: false, onLine: true,
    }
}

function createBrowserShims() {
    const store = new Map<string, string>()
    const storage = {
        get length() { return store.size },
        key: (i: number) => [...store.keys()][i] ?? null,
        getItem: (k: string) => store.has(String(k)) ? store.get(String(k))! : null,
        setItem: (k: string, v: any) => { store.set(String(k), String(v)) },
        removeItem: (k: string) => { store.delete(String(k)) },
        clear: () => { store.clear() },
    }
    return {
        chrome: { runtime: {} },
        performance: { now: () => Date.now(), timeOrigin: Date.now() },
        screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, colorDepth: 24, pixelDepth: 24 },
        localStorage: storage,
        sessionStorage: { ...storage, clear: () => {} },
        matchMedia: () => ({
            matches: false, media: "", addListener: () => {}, removeListener: () => {},
            addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
        }),
        requestAnimationFrame: (cb: any) => setTimeout(() => cb(Date.now()), 16),
        cancelAnimationFrame: (id: any) => clearTimeout(id),
    }
}

function createPluginEnv() {
    const userVariables: Record<string, string> = {}
    return {
        os: "win32", appVersion: "1.2.17", lang: "zh-CN", userVariables,
        getUserVariables: () => ({ ...userVariables }),
        setUserVariables: (next: any = {}) => {
            if (!next || typeof next !== "object") return
            for (const [k, v] of Object.entries(next)) {
                if (v == null) delete userVariables[k]
                else userVariables[k] = String(v)
            }
        },
    }
}

function createSandboxRequire(pluginId: string, env: ReturnType<typeof createPluginEnv>, pluginFetch: any) {
    const store = new Map<string, any>()
    const modules: Record<string, any> = Object.create(null)
    modules.crypto = createCryptoUtils()
    modules.zlib = zlib
    modules.buffer = { Buffer }
    modules.querystring = querystring
    modules.url = url
    modules.http = { request: pluginFetch, get: (u: string, o?: any, cb?: any) => pluginFetch(u, { ...(o || {}), method: "get" }, cb) }
    modules.axios = {
        get: (u: string, cfg?: any) => pluginFetch(u, { ...(cfg || {}), method: "get" }).then((r: any) => ({ data: r.body, status: r.statusCode, headers: r.headers })),
        post: (u: string, body?: any, cfg?: any) => pluginFetch(u, { ...(cfg || {}), method: "post", body }).then((r: any) => ({ data: r.body, status: r.statusCode, headers: r.headers })),
        request: (cfg: any) => pluginFetch(cfg?.url || "", { ...(cfg || {}) }).then((r: any) => ({ data: r.body, status: r.statusCode, headers: r.headers })),
    }
    modules.cheerio = { load: () => () => ({ text: () => "", attr: () => undefined, find: () => ({ length: 0 }) }) }
    modules["crypto-js"] = {
        MD5: (s: any) => ({ toString: () => crypto.createHash("md5").update(String(s)).digest("hex") }),
        AES: { encrypt: (s: any, k: any) => ({ toString: () => String(s) }), decrypt: (s: any, k: any) => ({ toString: () => String(s) }) },
        enc: { Base64: {}, Hex: {}, Utf8: {} },
        mode: { CBC: "CBC", ECB: "ECB" },
        pad: { Pkcs7: "Pkcs7", ZeroPadding: "ZeroPadding" },
    }
    modules.cryptojs = modules["crypto-js"]
    modules.qs = querystring
    modules.he = { decode: decodeEntities, encode: (s: any) => String(s ?? "") }
    modules.dayjs = createDayjsStub()
    modules.pako = createPakoStub()
    modules["big-integer"] = (n: any) => BigInt(n)
    modules["musicfree/storage"] = {
        getItem: async (k: string) => store.has(k) ? store.get(k) : null,
        setItem: async (k: string, v: any) => { store.set(String(k), v) },
        removeItem: async (k: string) => { store.delete(String(k)) },
    }
    modules["@react-native-cookies/cookies"] = { get: async () => ({}), set: async () => {}, clearAll: async () => {} }
    void pluginId
    void env
    return function require(name: string) {
        const key = String(name || "").replace(/^node:/, "")
        if (Object.prototype.hasOwnProperty.call(modules, key)) return modules[key]
        throw new Error(`Cannot find module '${name}'`)
    }
}

function validateSources(raw: any): Record<string, OnlineSourceDescriptor> {
    const out: Record<string, OnlineSourceDescriptor> = {}
    for (const [key, info] of Object.entries(raw || {})) {
        if (!key || !info || typeof info !== "object") continue
        const conf = info as any
        out[key] = {
            key,
            name: String(conf.name || key),
            type: String(conf.type || "music"),
            actions: (Array.isArray(conf.actions) ? conf.actions : SUPPORTED_ACTIONS).filter((a: any) => SUPPORTED_ACTIONS.includes(a)),
            qualitys: (Array.isArray(conf.qualitys) ? conf.qualitys : ["128k"]).filter((q: any) => SUPPORTED_QUALITYS.includes(q)),
            searchable: conf.searchable === true,
        }
    }
    return out
}

function normalizeCeruSources(exported: any): Record<string, OnlineSourceDescriptor> {
    const raw = exported?.sources || {}
    const hasLyric = typeof exported.getLyric === "function"
    const hasPic = typeof exported.getPic === "function"
    const out: Record<string, OnlineSourceDescriptor> = {}
    for (const [id, conf] of Object.entries(raw)) {
        if (!conf || typeof conf !== "object") continue
        const c = conf as any
        const qualitys = Array.isArray(c.qualitys) ? c.qualitys.filter((q: any) => SUPPORTED_QUALITYS.includes(q)) : ["128k"]
        let actions: OnlineSourceAction[] = Array.isArray(c.actions) ? c.actions.filter((a: any) => SUPPORTED_ACTIONS.includes(a)) : []
        if (!actions.length) {
            actions = ["musicUrl"]
            if (hasLyric) actions.push("lyric")
            if (hasPic) actions.push("pic")
        }
        out[id] = { key: id, name: String(c.name || id), type: String(c.type || "music"), actions, qualitys, searchable: false }
    }
    return out
}

function isCeruNativePlugin(exported: any): boolean {
    return Boolean(
        exported && typeof exported === "object" &&
        typeof exported.musicUrl === "function" &&
        exported.sources && typeof exported.sources === "object" &&
        Object.keys(exported.sources).length > 0,
    )
}

function unwrapMusicFreePlugin(exported: any): any {
    if (!exported || typeof exported !== "object") return null
    if (isMusicFreePlugin(exported)) return exported
    if (exported.default && isMusicFreePlugin(exported.default)) return exported.default
    return null
}

function isMusicFreePlugin(exported: any): boolean {
    if (!exported || typeof exported !== "object") return false
    if (!String(exported.platform || "").trim()) return false
    return typeof exported.getMediaSource === "function" || typeof exported.search === "function"
}

function musicFreePlatformKey(platform: string): string {
    const name = String(platform || "plugin").trim() || "plugin"
    return `mf${crypto.createHash("md5").update(name).digest("hex").slice(0, 8)}`
}

function toLemonQuality(key: string): string {
    const k = String(key || "").trim()
    return SUPPORTED_QUALITYS.includes(k) ? k : (QUALITY_ALIASES[k] || "")
}

function qualitiesToTry(quality: string): string[] {
    const q = String(quality || "128k")
    return [...new Set([q, ...(QUALITY_FALLBACKS[q] || []), "super", "high", "standard", "320k", "128k"])]
}

function normalizeMusicFreeSources(plugin: any): Record<string, OnlineSourceDescriptor> {
    const name = String(plugin?.platform || "插件").trim() || "插件"
    const key = musicFreePlatformKey(name)
    const declared = Array.isArray(plugin.supportedQualities)
        ? plugin.supportedQualities.map(toLemonQuality).filter((q: string) => SUPPORTED_QUALITYS.includes(q))
        : []
    const qualitys: string[] = declared.length ? [...new Set(declared)] as string[] : ["128k", "320k", "flac"]
    const actions: OnlineSourceAction[] = ["musicUrl"]
    if (typeof plugin.getLyric === "function") actions.push("lyric")
    actions.push("pic")
    return {
        [key]: {
            key, name, type: "music", actions, qualitys,
            searchable: typeof plugin.search === "function",
        },
    }
}

function durationToSeconds(value: any): number {
    const n = Number(value)
    if (!Number.isFinite(n) || n <= 0) return 0
    return n > 10000 ? n / 1000 : n
}

function formatInterval(secOrMs: any): string {
    const s = Math.round(durationToSeconds(secOrMs))
    if (s <= 0) return ""
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

function mapMusicFreeSearchItem(item: any, sourceKey: string, platformName: string): OnlineSong | null {
    if (!item || typeof item !== "object") return null
    const id = String(item.id || item.mid || item.songmid || "")
    if (!id) return null
    const q = item.qualities && typeof item.qualities === "object" ? item.qualities : null
    const keys = q ? Object.keys(q) : ["128k", "320k"]
    const qualitys = [...new Set(keys.map(k => toLemonQuality(k) || (SUPPORTED_QUALITYS.includes(k) ? k : "")).filter(Boolean))]
    const mfItem = { ...item, platform: item.platform || platformName }
    return {
        id,
        source: platformName,
        sourceKey,
        name: String(item.title || item.name || ""),
        singer: String(item.artist || item.singer || ""),
        album: String(item.album || item.title || ""),
        img: String(item.artwork || item.picUrl || ""),
        duration: durationToSeconds(item.duration),
        interval: formatInterval(item.duration),
        qualitys: qualitys.length ? qualitys : ["128k", "320k"],
        raw: mfItem,
    }
}

function mapMusicFreeSearchResult(result: any, sourceKey: string, platformName: string, limit = 30, page = 1): OnlineSearchResult {
    const list = Array.isArray(result?.data) ? result.data : []
    const mapped = list.map((item: any) => mapMusicFreeSearchItem(item, sourceKey, platformName)).filter(Boolean) as OnlineSong[]
    const isEnd = result?.isEnd !== false
    const pageSize = Math.max(1, Number(limit) || 30)
    const pageNum = Math.max(1, Number(page) || 1)
    const shortOrEmpty = mapped.length < pageSize
    return {
        list: mapped,
        allPage: (isEnd || shortOrEmpty) ? Math.max(1, mapped.length ? pageNum : pageNum - 1) : pageNum + 1,
        total: (isEnd || shortOrEmpty) ? Math.max(0, (pageNum - 1) * pageSize + mapped.length) : pageNum * pageSize + 1,
    }
}

/** 与 lemon-music server/utils/musicInfo.js buildMusicInfo 一致，保证取链 info 与检测完全一致。 */
function buildLxMusicInfo(input: Record<string, unknown> = {}, platform: string): Record<string, unknown> {
    const body = input || {}
    const pick = (...values: unknown[]): string => {
        for (const value of values) {
            if (value != null && value !== "") return String(value)
        }
        return ""
    }
    const albumMid = pick(body.albumMid, body.albummid, body.albumId)
    const cover = pick(body.img, body.picUrl)
    const songId = pick(body.songId, body.songmid, body.hash, body.copyrightId, body.id)
    const songmid = pick(body.songmid, body.songId, body.hash, body.copyrightId, body.id)
    return {
        ...body,
        source: pick(body.source) || platform,
        name: body.name || "",
        singer: body.singer || "",
        album: body.album || body.albumName || "",
        albumName: body.albumName || body.album || "",
        songId,
        songmid,
        strMediaMid: pick(body.strMediaMid),
        hash: pick(body.hash, songId, songmid),
        copyrightId: pick(body.copyrightId, songId),
        albumAudioId: body.albumAudioId || "",
        albumId: pick(body.albumId, albumMid),
        albumMid,
        albummid: albumMid,
        duration: body.duration ?? body.interval ?? "",
        durationMs: Number(body.durationMs) > 0 ? Math.round(Number(body.durationMs)) : 0,
        interval: body.interval ?? body.duration ?? "",
        musicId: pick(body.musicId, songId, songmid),
        rid: body.rid || "",
        dcTargetId: body.dcTargetId || "",
        img: cover,
        picUrl: cover,
        types: Array.isArray(body.types) ? body.types : [],
        qualitys: Array.isArray(body.qualitys) ? body.qualitys : [],
    }
}

function mapLxSearchResult(result: any, sourceKey: string, platformName: string, limit = 30, page = 1): OnlineSearchResult {
    const list = Array.isArray(result?.list) ? result.list : []
    const mapped: OnlineSong[] = []
    for (const item of list) {
        if (!item || typeof item !== "object") continue
        const body = buildLxMusicInfo(item, sourceKey)
        const id = String(body.songId || body.songmid || body.hash || body.copyrightId || body.id || "")
        if (!id) continue
        const qualitys = Array.isArray(body.types) && body.types.length
            ? body.types.map(String).filter(Boolean)
            : ["128k", "320k"]
        mapped.push({
            id,
            source: platformName || sourceKey,
            sourceKey,
            name: String(body.name || ""),
            singer: String(body.singer || ""),
            album: String(body.album || ""),
            img: String(body.img || ""),
            duration: durationToSeconds(body.duration ?? body.interval),
            interval: String(body.interval || ""),
            qualitys,
            raw: body,
        })
    }
    const pageSize = Math.max(1, Number(limit) || 30)
    const pageNum = Math.max(1, Number(page) || 1)
    const shortOrEmpty = mapped.length < pageSize
    return {
        list: mapped,
        allPage: shortOrEmpty ? Math.max(1, pageNum) : pageNum + 1,
        total: shortOrEmpty ? Math.max(0, (pageNum - 1) * pageSize + mapped.length) : pageNum * pageSize + 1,
    }
}

function toMusicItem(info: Record<string, unknown>, platformName: string): Record<string, unknown> {
    const music = (info.musicInfo && typeof info.musicInfo === "object" ? info.musicInfo : info) as any
    const base = music.mfItem && typeof music.mfItem === "object" ? music.mfItem : music
    const id = String(base.id || base.songId || base.songmid || base.hash || base.copyrightId || "")
    return {
        id,
        platform: platformName || base.platform || "",
        title: base.title || base.name || "",
        artist: base.artist || base.singer || "",
        album: base.album || base.albumName || "",
        artwork: base.artwork || base.img || base.picUrl || "",
        duration: base.duration || 0,
        ...base,
    }
}

function createCeruHandler(exported: any) {
    return async ({ source, action, info = {} }: { source: string; action: OnlineSourceAction; info?: Record<string, unknown> }) => {
        const musicInfo = { ...(info.musicInfo && typeof info.musicInfo === "object" ? info.musicInfo : info) } as any
        if (!musicInfo.id) musicInfo.id = musicInfo.songmid || musicInfo.hash || musicInfo.songId || musicInfo.copyrightId || musicInfo.strMediaMid || ""
        if (!musicInfo.songmid && musicInfo.id) musicInfo.songmid = musicInfo.id
        const quality = String(info.type || info.quality || "128k")
        if (action === "musicUrl") {
            if (typeof exported.musicUrl !== "function") throw new Error("该音源不支持获取播放链接")
            return exported.musicUrl(source, musicInfo, quality)
        }
        if (action === "lyric") {
            if (typeof exported.getLyric !== "function") throw new Error("该音源不支持获取歌词")
            const lyric = await exported.getLyric(source, musicInfo)
            if (lyric == null) return null
            return typeof lyric === "string" ? { lyric } : lyric
        }
        if (action === "pic") {
            if (typeof exported.getPic !== "function") throw new Error("该音源不支持获取封面")
            return exported.getPic(source, musicInfo)
        }
        throw new Error(`不支持的操作: ${action}`)
    }
}

function createMusicFreeHandler(plugin: any) {
    const platformName = String(plugin.platform || "").trim()
    return async ({ action, info = {} }: { action: OnlineSourceAction; info?: Record<string, unknown> }) => {
        const musicItem = toMusicItem(info, platformName)
        const quality = String(info.type || info.quality || "128k")
        if (action === "musicUrl") {
            if (typeof plugin.getMediaSource !== "function") throw new Error("该插件不支持获取播放链接")
            let lastErr: any = null
            for (const q of qualitiesToTry(quality)) {
                try {
                    const result = await plugin.getMediaSource(musicItem, q)
                    const url = result?.url || (typeof result === "string" ? result : "")
                    if (url) return result && typeof result === "object" ? result : url
                } catch (e) { lastErr = e }
            }
            throw lastErr || new Error("未获取到URL")
        }
        if (action === "lyric") {
            if (typeof plugin.getLyric !== "function") throw new Error("该插件未返回歌词")
            const lyric = await plugin.getLyric(musicItem)
            if (!lyric?.lyric) throw new Error("该插件未返回歌词")
            return lyric
        }
        if (action === "pic") {
            const art = musicItem.artwork || musicItem.img || musicItem.picUrl
            if (art) return art
            if (typeof plugin.getMusicInfo === "function") {
                const extra = await plugin.getMusicInfo(musicItem)
                if (extra?.artwork) return extra.artwork
            }
            throw new Error("该插件不支持获取封面")
        }
        throw new Error(`不支持的操作: ${action}`)
    }
}

/** 规范化插件返回的 URL，拒绝空值与非 http(s) 伪协议。 */
export function normalizeMediaUrl(result: any): string {
    const raw = typeof result === "string" ? result : result?.url || result?.mediaSource || ""
    const url = String(raw || "").trim()
    if (!/^https?:\/\//i.test(url)) throw new Error("音源未返回有效的播放地址")
    return url
}

/**
 * 加载并初始化一个 .js 音源脚本，返回统一的搜索/取链/歌词/封面接口。
 * 同 id 重载会先 dispose 旧实例，释放沙箱内定时器。
 */
export function loadOnlineSource(id: string, script: string): OnlineSourceRuntime {
    const sourceText = String(script || "")
    if (!sourceText.trim()) throw new Error("音源脚本为空")
    const format = detectSourceFormat(sourceText)
    if (format === "unknown") throw new Error("无法识别音源格式：需为落雪 LX、澜音 CeruMusic 或 MusicFree/BakaMusic 插件")

    const meta = parseScriptMeta(sourceText)
    const lxDocument = createLxDocumentShim(sourceText)
    const lxNavigator = createLxNavigatorShim()
    const browser = createBrowserShims()
    const pluginFetch = createPluginFetch()
    const env = createPluginEnv()
    const pluginModules = createSandboxRequire(id, env, pluginFetch)
    const moduleExports: any = {}
    const timers = new Set<number>()
    const intervals = new Set<number>()
    const trackedSetTimeout = (fn: any, ms?: number, ...args: any[]) => {
        const handle = setTimeout((...a: any[]) => {
            timers.delete(handle)
            try { fn(...a) } catch {}
        }, ms, ...args) as unknown as number
        timers.add(handle)
        return handle
    }
    const trackedClearTimeout = (handle: number) => {
        timers.delete(handle)
        clearTimeout(handle)
    }
    const trackedSetInterval = (fn: any, ms?: number, ...args: any[]) => {
        const handle = setInterval(fn, ms, ...args) as unknown as number
        intervals.add(handle)
        return handle
    }
    const trackedClearInterval = (handle: number) => {
        intervals.delete(handle)
        clearInterval(handle)
    }

    let sources: Record<string, OnlineSourceDescriptor> = {}
    let requestHandler: ((payload: any) => Promise<any>) | null = null
    let plugin: any = null
    let settled = false
    let resolveInit: (() => void) | null = null
    let rejectInit: ((error: Error) => void) | null = null
    const initPromise = new Promise<void>((resolve, reject) => {
        resolveInit = resolve
        rejectInit = reject
    })
    const finish = (error?: Error) => {
        if (settled) return
        settled = true
        if (error) rejectInit?.(error)
        else resolveInit?.()
    }

    const lxApi = {
        version: "2.0.0",
        env: "desktop",
        EVENT_NAMES: { request: "request", inited: "inited", updateAlert: "updateAlert" },
        currentScriptInfo: { ...meta, rawScript: sourceText },
        send: (event: string, data?: any) =>
            new Promise<void>((resolve, reject) => {
                try {
                    if (event === "inited") {
                        sources = validateSources(data?.sources)
                        finish(Object.keys(sources).length ? undefined : new Error("落雪音源未声明任何有效平台"))
                        resolve()
                        return
                    }
                    if (event === "updateAlert") { resolve(); return }
                    reject(new Error("The event is not supported: " + event))
                } catch (e) { reject(e) }
            }),
        on: (event: string, handler: any) => {
            if (event === "request") {
                requestHandler = handler
                return Promise.resolve()
            }
            return Promise.reject(new Error("The event is not supported: " + event))
        },
        request: pluginFetch,
        utils: createLxUtils(),
    }

    const sandbox: Record<string, any> = {
        lx: lxApi,
        ...browser,
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
        setTimeout: trackedSetTimeout,
        clearTimeout: trackedClearTimeout,
        setInterval: trackedSetInterval,
        clearInterval: trackedClearInterval,
        queueMicrotask,
        URL, URLSearchParams, fetch: (input: any, init?: any) => fetch(input, { allowInsecureRequest: true, ...(init || {}) } as any),
        Headers, AbortController,
        Request: typeof Request !== "undefined" ? Request : undefined,
        Response: typeof Response !== "undefined" ? Response : undefined,
        TextEncoder, TextDecoder,
        atob: (s: string) => Buffer.from(String(s), "base64").toString("binary"),
        btoa: (s: string) => Buffer.from(String(s), "binary").toString("base64"),
        crypto: (globalThis as any).crypto,
        Buffer,
        document: lxDocument,
        navigator: lxNavigator,
        location: lxDocument.location,
        cerumusic: createCerumusicApi(),
        getToneId: () => env.getUserVariables().toneId || "",
        require: pluginModules,
        env,
        module: { exports: moduleExports },
        exports: moduleExports,
        process: Object.freeze({ env: Object.freeze({}), version: "v22.0.0", platform: "win32", nextTick: (fn: any, ...args: any[]) => setTimeout(fn, 0, ...args) }),
    }
    const context = createVmContext(sandbox)
    sandbox.global = sandbox
    sandbox.globalThis = sandbox
    sandbox.window = sandbox
    sandbox.self = sandbox
    sandbox.window.document = lxDocument
    sandbox.window.navigator = lxNavigator
    sandbox.window.location = lxDocument.location

    try {
        runInContext(sourceText, context, {
            filename: format === "lx" ? "file:///lx-music-desktop/user-api.js" : `folia-online-source:${id}.js`,
            timeout: format === "lx" ? 30000 : 15000,
        })
    } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
        for (const t of timers) clearTimeout(t)
        for (const t of intervals) clearInterval(t)
        throw error
    }

    // 澜音 / MusicFree 不通过 lx.send('inited') 注册；同步读取脚本执行后的 module.exports
    if (!settled) {
        const exported = (sandbox.module && sandbox.module.exports) || moduleExports
        if (isCeruNativePlugin(exported)) {
            sources = normalizeCeruSources(exported)
            if (!Object.keys(sources).length) {
                finish(new Error("澜音音源未声明任何有效平台"))
            } else {
                requestHandler = createCeruHandler(exported)
                finish()
            }
        } else {
            plugin = unwrapMusicFreePlugin(exported)
            if (plugin) {
                sources = normalizeMusicFreeSources(plugin)
                if (!Object.keys(sources).length) finish(new Error("插件未声明有效平台"))
                else finish()
            }
        }
    }

    const runtime: OnlineSourceRuntime = {
        id,
        script: sourceText,
        meta,
        format,
        sources,
        request: async (action, source, info = {}) => {
            await initPromise
            if (requestHandler) return requestHandler({ source, action, info })
            if (plugin) return createMusicFreeHandler(plugin)({ action, info })
            throw new Error("音源未初始化请求处理器")
        },
        search: async (source, keyword, page, limit) => {
            await initPromise
            if (plugin && typeof plugin.search === "function") {
                const result = await plugin.search(keyword, page, limit)
                const descriptor = sources[source]
                return mapMusicFreeSearchResult(result, source, descriptor?.name || plugin.platform || "")
            }
            const platformName = sources[source]?.name || source
            // 落雪 LX 插件多数只实现 musicUrl；搜索走与检测一致的内置 LX 搜索。
            if (lxBuiltinSearch.AVAILABLE_SOURCES[source]) {
                const result = await lxBuiltinSearch.searchMusic(keyword, source, page, limit)
                return mapLxSearchResult(result, source, platformName, limit, page)
            }
            if (requestHandler) {
                const result = await requestHandler({ source, action: "search", info: { keyword, page, limit } })
                if (result && Array.isArray(result.list)) return mapLxSearchResult(result, source, platformName, limit, page)
                if (result && Array.isArray(result.data)) return mapMusicFreeSearchResult(result, source, platformName, limit, page)
            }
            if (typeof (lxApi as any).search === "function") {
                const result = await (lxApi as any).search(source, keyword, page, limit)
                return mapMusicFreeSearchResult(result, source, sources[source]?.name || source)
            }
            throw new Error("该音源不支持搜索")
        },
        dispose: () => {
            for (const t of timers) clearTimeout(t)
            for (const t of intervals) clearInterval(t)
            timers.clear()
            intervals.clear()
        },
    }
    void initPromise.catch(() => {})
    return runtime
}
