/**
 * Local HTTP server that serves the bundled Folia web build to the WebView.
 *
 * The whole frontend lives in `web/` (Vite output). On boot we start an
 * HttpServer bound to 127.0.0.1 and hand its URL to WebView.loadURL(), so the
 * page shell never depends on an online deployment. Music sources (Navidrome)
 * and optional AI still need the network - that is inherent to the app.
 *
 * Static files are served by a middleware that reads each path from disk with
 * an EXPLICIT Content-Type. This is deliberate: ES modules are rejected by
 * WKWebView when served with a non-JavaScript MIME type (which then leaves the
 * page stuck on the splash logo), and the registerFilesFromDirectory(":path")
 * route variable is only documented for a fixed prefix (e.g. /static/:path),
 * not for a cross-segment root mount like /:path. Reading req.path ourselves
 * removes both failure modes.
 */
import { Path, Script } from "scripting"
import type { CacheCategory } from "../shared/types"
import { currentCacheUsage, ensureCacheStats } from "./cacheStats"
import { handleMirrorEndpoint } from "./libraryMirror"
import { readLyricMirrorBody, writeLyricMirrorBody } from "./lyricCache"
import {
  getOnlineSources,
  importOnlineSourceFromUrl,
  importOnlineSourceScript,
  listOnlineSourceDescriptors,
  removeOnlineSource,
  requestOnlineSource,
  searchOnlineSources,
  setOnlineSourceEnabled,
} from "./onlineSourceStore"
import {
  getSourceProbeStatus,
  runSourceProbeRound,
  updateProbeScheduleConfig,
} from "./onlineSourceProbe"
import {
  cacheClearAsync,
  cacheClearAllAsync,
  cacheDeleteAsync,
  emitCacheMutation,
  cacheGetAsync,
  cacheHasAsync,
  cacheKeysAsync,
  cachePutAsync,
  ensureCacheStore,
  setCacheLimitGbAsync,
} from "./cacheStore"

/**
 * Cache endpoints mutate the store on a background thread. The async cache APIs use
 * FileManager's Promise-based I/O (which itself hops off the main thread), and runInBackground
 * keeps the surrounding CPU work off-main too. An async HTTP handler alone does NOT move work
 * off the main thread, so the offMain hop is still required.
 */
function offMain<T>(work: () => T | Promise<T>): Promise<T> {
  if (typeof Thread !== "undefined" && typeof (Thread as any).runInBackground === "function") {
    return (Thread as any).runInBackground(work) as Promise<T>
  }
  return Promise.resolve().then(work)
}

const isLoopbackHost = (host: string): boolean =>
  host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"

const normalizedCoverSize = (value: string | null | undefined): string => {
  const raw = value ?? ""
  if (!raw) return "orig"
  const numeric = Number(raw)
  return Number.isFinite(numeric) && numeric > 0 ? String(Math.round(numeric)) : raw
}

/**
 * Canonical identity for a getCoverArt URL. Page auth params change on every load (and the
 * web's signed URLs vary by size), so they must never be part of the app cache key. The
 * picture is identified by its source scope, cover id and requested size bucket.
 */
const canonicalCoverCacheBasis = (target: string): string | null => {
  try {
    const url = new URL(target)
    if (!url.pathname.includes("getCoverArt")) return null
    const id = url.searchParams.get("id") ?? ""
    const size = normalizedCoverSize(url.searchParams.get("size"))
    const scope = isLoopbackHost(url.hostname) && url.pathname.startsWith("/api/mirror/")
      ? `mirror:${url.pathname}`
      : `${url.origin}${url.pathname}`
    return `${scope}?id=${encodeURIComponent(id)}&size=${encodeURIComponent(size)}`
  } catch {
    return null
  }
}

const COVER_CACHE_KEY_PREFIX = "cover_app_v3_"

const coverCacheKeyForBasis = async (basis: string): Promise<string> => offMain(() => {
  try {
    const raw = Data.fromRawString(`${COVER_CACHE_KEY_PREFIX}${basis}`, "utf8")
    if (raw != null) return COVER_CACHE_KEY_PREFIX + Crypto.md5(raw).toHexString()
  } catch {
    // fall through to a deterministic literal fallback
  }
  return COVER_CACHE_KEY_PREFIX + basis.replace(/[^a-zA-Z0-9]/g, "_").slice(0, 60)
})

const decodedQueryValue = (value: string | undefined): string => {
  const raw = value ?? ""
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/**
 * Re-read the query from the raw request target and decode it exactly once.
 * The Scripting runtime's `queryParams[].value` can still be percent-encoded:
 * forwarding a Lemon album id like `al-%E5...|%E5...` as-is and URL-encoding
 * again would turn it into `al-%25E5...|%25E5...` and break getCoverArt.
 */
function targetQueryParams(target: string): Array<{ key: string; value: string }> {
  const qIndex = target.indexOf("?")
  if (qIndex < 0) return []
  const decode = (part: string): string => {
    try {
      return decodeURIComponent(part.replace(/\+/g, " "))
    } catch {
      return part
    }
  }
  const out: Array<{ key: string; value: string }> = []
  for (const pair of target.slice(qIndex + 1).split("&")) {
    if (!pair) continue
    const eq = pair.indexOf("=")
    const key = decode(eq >= 0 ? pair.slice(0, eq) : pair)
    const value = decode(eq >= 0 ? pair.slice(eq + 1) : "")
    out.push({ key, value })
  }
  return out
}

/** Request headers are lowercase keys in Scripting's HttpRequest. */
function requestHeader(req: HttpRequest, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()] ?? req.headers[name]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

/**
 * Earlier builds keyed cover cache entries by the page's signed cover URL, whose auth salt
 * changed on every page load. Those entries can never be matched again; drop every older
 * cover_app_* generation once so the cover bucket does not keep the accumulated duplicates.
 */
async function cleanupLegacyCoverCache(): Promise<void> {
  try {
    const keys = await offMain(() => cacheKeysAsync(["cover_app_"]))
    const legacy = keys.filter((key) => key.startsWith("cover_app_") && !key.startsWith(COVER_CACHE_KEY_PREFIX))
    if (legacy.length === 0) return
    const deleted: string[] = []
    for (const key of legacy) {
      const removed = await offMain(() => cacheDeleteAsync(key, false))
      if (removed) deleted.push(key)
    }
    if (deleted.length > 0) emitCacheMutation({ kind: "delete", keys: deleted })
  } catch (error) {
    console.log("Folia cache: legacy cover cleanup failed " + String(error))
  }
}

export type LocalServer = {
  url: string
  port: number
  stop: () => void
}

/** Fixed port for the embedded player; falls back to an OS-assigned port on conflict. */
const PREFERRED_PORT = 8899

function webRoot(): string {
  return Path.join(Script.directory, "web")
}

/** MIME types the Vite build emits. JS must be a JavaScript type or ESM will not execute. */
function contentTypeFor(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html; charset=utf-8"
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript; charset=utf-8"
  if (lower.endsWith(".css")) return "text/css; charset=utf-8"
  if (lower.endsWith(".json") || lower.endsWith(".webmanifest")) return "application/json; charset=utf-8"
  if (lower.endsWith(".svg")) return "image/svg+xml"
  if (lower.endsWith(".png")) return "image/png"
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg"
  if (lower.endsWith(".gif")) return "image/gif"
  if (lower.endsWith(".webp")) return "image/webp"
  if (lower.endsWith(".ico")) return "image/x-icon"
  if (lower.endsWith(".woff")) return "font/woff"
  if (lower.endsWith(".woff2")) return "font/woff2"
  if (lower.endsWith(".ttf")) return "font/ttf"
  if (lower.endsWith(".wasm")) return "application/wasm"
  if (lower.endsWith(".mp3")) return "audio/mpeg"
  if (lower.endsWith(".txt")) return "text/plain; charset=utf-8"
  return "application/octet-stream"
}

function fileResponse(filePath: string, req: HttpRequest, assetVersion: string): HttpResponse | null {
  if (!FileManager.existsSync(filePath)) return null
  const entity = FileEntity.openForReading(filePath)
  // Only versioned `/assets/*` URLs are immutable: prepare-scripting-web.mjs keeps stable file
  // names (remoteResource sync never deletes files) and appends `?v=<build stamp>`. A rebuilt
  // bundle therefore gets a new URL while an unchanged one is reused from WKWebView's disk cache.
  const versionedAsset = assetVersion !== "" && filePath.indexOf("/assets/") >= 0
    && targetQueryParams(req.target).some((q) => q.key === "v" && q.value === assetVersion)
  return HttpResponse.raw(200, "OK", {
    headers: {
      "Content-Type": contentTypeFor(filePath),
      "Access-Control-Allow-Origin": "*",
      // Documents, runtime-config.js and unversioned assets stay `no-store` so a rebuilt
      // bundle is always picked up; hashed-asset URLs with a matching build stamp are immutable.
      "Cache-Control": versionedAsset ? "public, max-age=31536000, immutable" : "no-store",
    },
    body: entity,
  })
}

/** Serve a JSON/text response with permissive CORS. */
function jsonResponse(status: number, body: string): HttpResponse {
  return HttpResponse.raw(status, status === 200 ? "OK" : "Error", {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    },
    body: Data.fromRawString(body, "utf8") ?? undefined,
  })
}

/**
 * JSON response that must never be reused from the HTTP cache.
 *
 * Lyrics change underneath the page (a manual match rewrites the app cache entry and then asks
 * the page to re-read it), so a heuristically cached getLyrics response would keep showing the
 * old text. The app cache is the durable layer; HTTP caching is explicitly disabled here.
 */
function jsonNoStoreResponse(status: number, body: string): HttpResponse {
  return HttpResponse.raw(status, status === 200 ? "OK" : "Error", {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
    body: Data.fromRawString(body, "utf8") ?? undefined,
  })
}

/**
 * Start the local server. Returns the base URL to hand to WebView.loadURL().
 * start() is synchronous; the listener lives as long as the script runs.
 */
export function startLocalServer(): LocalServer {
  const server = new HttpServer()
  const root = webRoot()
  const indexHtmlPath = Path.join(root, "index.html")
  let assetVersion = ""
  try {
    const stampPath = Path.join(root, "assets", "build-stamp.txt")
    if (FileManager.existsSync(stampPath)) assetVersion = FileManager.readAsStringSync(stampPath).trim()
  } catch (error) {
    console.log("Folia: asset build stamp read failed " + String(error))
  }

  // Static files via middleware: resolve req.path inside web/ and return the
  // file with an explicit MIME type. `/api/*` is left alone for the handlers
  // below; a missing file returns null so the SPA fallback serves index.html.
  // Subsonic-compatible mirror: the web page is served a virtual config pointing here. Every
  // Subsonic call resolves against the app's selected backend, so the page never holds a real
  // Navidrome/Lemon address or account and clearing web storage cannot lose the connection.
  const MIRROR_PREFIX = "/api/mirror/rest/"
  const mirrorAuthKeys: Record<string, boolean> = { u: true, t: true, s: true, v: true, c: true, f: true, p: true }
  server.registerMiddleware(async (req: HttpRequest) => {
    if (req.path.startsWith(MIRROR_PREFIX)) {
      const endpoint = decodeURIComponent(req.path.slice(MIRROR_PREFIX.length))
      const params: Record<string, string> = {}
      for (const q of targetQueryParams(req.target)) {
        // Discard the page's placeholder auth; the app re-signs with its own credentials.
        if (!mirrorAuthKeys[q.key]) params[q.key] = q.value
      }
      const cacheableCover = endpoint === "getCoverArt" && !!params.id
      let coverCacheKey = ""
      if (cacheableCover) {
        const basis = `mirror:${req.path}?id=${encodeURIComponent(params.id)}&size=${encodeURIComponent(normalizedCoverSize(params.size))}`
        coverCacheKey = await coverCacheKeyForBasis(basis)
        const cached = await offMain(() => cacheGetAsync(coverCacheKey))
        if (cached.found && cached.kind === "blob") {
          const body = Data.fromBase64String(cached.base64)
          if (body != null) {
            return HttpResponse.raw(200, "OK", {
              headers: {
                "Content-Type": cached.mime || "image/jpeg",
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "private, max-age=86400",
              },
              body,
            })
          }
        }
      }
      // Lyrics: the app cache is authoritative once an entry exists, so an offline app still
      // shows the lyric of a song whose audio is already cached. Only a stable track id is
      // cacheable — a title+artist lookup has no single owner and would poison the cache.
      const lyricTrackId = endpoint === "getLyrics" ? decodedQueryValue(params.id) : ""
      if (lyricTrackId) {
        const cachedLyricBody = await offMain(() => readLyricMirrorBody(lyricTrackId))
        if (cachedLyricBody) return jsonNoStoreResponse(200, cachedLyricBody)
      }
      if (lyricTrackId.startsWith("plugin:")) {
        try {
          const { pluginLyricForId } = require("./pluginQueue") as { pluginLyricForId: (id: string) => Promise<string | null> }
          const pluginLyric = await pluginLyricForId(lyricTrackId)
          if (pluginLyric) return jsonNoStoreResponse(200, pluginLyric)
        } catch (error) {
          console.log("Folia mirror plugin lyric failed", String(error))
        }
      }
      try {
        const result = await handleMirrorEndpoint(
          endpoint,
          params,
          endpoint === "stream" ? requestHeader(req, "range") : undefined,
        )
        if (result.kind === "binary") {
          if (cacheableCover && result.body != null) {
            try {
              const events = await offMain(() => cachePutAsync(
                coverCacheKey,
                "blob",
                result.body!.toBase64String(),
                result.contentType || "image/jpeg",
                false,
              ))
              for (const event of events) emitCacheMutation(event)
            } catch (error) {
              console.log("Folia cache: mirror cover event failed " + String(error))
            }
          }
          const partial = result.status === 206 && Boolean(result.contentRange)
          let body: Data | FileEntity | undefined = result.body
          if (result.filePath) {
            try {
              const entity = FileEntity.openForReading(result.filePath)
              if (result.byteOffset && result.byteOffset > 0) entity.seek(result.byteOffset)
              body = entity
            } catch (error) {
              return jsonResponse(502, JSON.stringify({ error: "stream file unavailable", detail: String(error) }))
            }
          }
          const headers: Record<string, string> = {
            "Content-Type": result.contentType,
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": cacheableCover ? "private, max-age=86400" : "no-store",
          }
          if (!cacheableCover) headers["Accept-Ranges"] = "bytes"
          if (typeof result.contentLength === "number") headers["Content-Length"] = String(result.contentLength)
          if (partial) headers["Content-Range"] = result.contentRange!
          return HttpResponse.raw(partial ? 206 : 200, partial ? "Partial Content" : "OK", {
            headers,
            body,
          })
        }
        if (result.kind === "error") return jsonResponse(result.status, result.body)
        if (lyricTrackId) {
          try {
            await offMain(() => writeLyricMirrorBody(lyricTrackId, result.body))
          } catch (error) {
            console.log("Folia cache: mirror lyric write failed " + String(error))
          }
          return jsonNoStoreResponse(200, result.body)
        }
        return jsonResponse(200, result.body)
      } catch (error) {
        return jsonResponse(500, JSON.stringify({ error: "mirror failed", detail: String(error) }))
      }
    }
    if (req.method !== "GET" && req.method !== "HEAD") return null
    if (req.path.startsWith("/api/")) return null
    let rel = decodeURIComponent(req.path)
    if (rel === "/" || rel === "") rel = "/index.html"
    // Strip any leading slashes, then map under web/.
    const clean = rel.replace(/^\/+/, "")
    if (clean === "") return null
    const filePath = Path.join(root, clean)
    const response = fileResponse(filePath, req, assetVersion)
    if (response != null) return response
    // A missing asset must not fall through to the SPA index.html: that would be
    // served as text/html and WKWebView would silently refuse to execute the ES
    // module, leaving the splash up with no error. Return a real 404 for paths
    // that look like files; keep the HTML fallback only for extensionless routes.
    if (/\.[a-z0-9]+$/i.test(clean)) {
      return jsonResponse(404, JSON.stringify({ error: "asset not found", path: clean }))
    }
    return null
  })

  // Lyric / cover relay: fetch the target server-side to dodge CORS, matching
  // the deployed serverless function's behaviour.
  server.registerAsyncHandler("/api/lyric-proxy", async (req: HttpRequest) => {
    const target = req.queryParams.find((q) => q.key === "url")?.value ?? ""
    if (!target) return jsonResponse(400, JSON.stringify({ error: "missing url" }))
    // Bound the relay so a slow / hung upstream cannot stall the request forever.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
      const response = await fetch(target, { headers: { "User-Agent": "Mozilla/5.0" }, signal: controller.signal })
      const buffer = await response.arrayBuffer()
      const headers: Record<string, string> = { "Access-Control-Allow-Origin": "*" }
      const contentType = response.headers.get("content-type")
      if (contentType) headers["Content-Type"] = contentType
      const data = Data.fromArrayBuffer(buffer)
      return HttpResponse.raw(response.status, response.statusText || "OK", {
        headers,
        body: data ?? undefined,
      })
    } catch (error) {
      return jsonResponse(502, JSON.stringify({ error: String(error) }))
    } finally {
      clearTimeout(timer)
    }
  })

  // Custom online sources (.js plugins): LX Music / CeruMusic / MusicFree / BakaMusic.
  // The Web UI only calls this API; all script loading and network access happen in the App.
  server.registerAsyncHandler("/api/online-sources", async (req: HttpRequest) => {
    const action = req.queryParams.find((q) => q.key === "action")?.value || "list"
    const decodeBody = (): Record<string, any> => {
      try {
        const raw = req.body ? req.body.toDecodedString("utf8") : ""
        return raw ? JSON.parse(raw) : {}
      } catch { return {} }
    }
    try {
      if (req.method === "GET") {
        if (action === "list") {
          return jsonResponse(200, JSON.stringify({
            sources: getOnlineSources().items,
            descriptors: listOnlineSourceDescriptors(),
            probe: getSourceProbeStatus(),
          }))
        }
        if (action === "probe-status") {
          return jsonResponse(200, JSON.stringify(getSourceProbeStatus()))
        }
        if (action === "search") {
          const keyword = req.queryParams.find((q) => q.key === "keyword")?.value || ""
          const sourceId = req.queryParams.find((q) => q.key === "sourceId")?.value || undefined
          const sourceKey = req.queryParams.find((q) => q.key === "sourceKey")?.value || undefined
          const page = Number(req.queryParams.find((q) => q.key === "page")?.value || 1)
          const limit = Number(req.queryParams.find((q) => q.key === "limit")?.value || 30)
          return jsonResponse(200, JSON.stringify(await searchOnlineSources(keyword, { sourceId, sourceKey, page, limit })))
        }
        return jsonResponse(400, JSON.stringify({ error: "unknown action" }))
      }
      if (req.method !== "POST") return jsonResponse(405, JSON.stringify({ error: "method not allowed" }))
      const body = decodeBody()
      if (action === "import") {
        const item = importOnlineSourceScript(String(body.script || ""), {
          name: body.name ? String(body.name) : undefined,
          enabled: body.enabled !== false,
        })
        return jsonResponse(200, JSON.stringify({ item }))
      }
      if (action === "import-url") {
        const items = await importOnlineSourceFromUrl(String(body.url || ""))
        return jsonResponse(200, JSON.stringify({ items }))
      }
      if (action === "enable") {
        setOnlineSourceEnabled(String(body.id || ""), body.enabled !== false)
        return jsonResponse(200, JSON.stringify({ ok: true }))
      }
      if (action === "delete") {
        removeOnlineSource(String(body.id || ""))
        return jsonResponse(200, JSON.stringify({ ok: true }))
      }
      if (action === "probe") {
        const id = String(body.id || "").trim()
        return jsonResponse(200, JSON.stringify(await runSourceProbeRound({ reason: "manual", sourceIds: id ? [id] : [] })))
      }
      if (action === "probe-all") {
        return jsonResponse(200, JSON.stringify(await runSourceProbeRound({ reason: "manual" })))
      }
      if (action === "probe-status") {
        return jsonResponse(200, JSON.stringify(getSourceProbeStatus()))
      }
      if (action === "probe-config") {
        return jsonResponse(200, JSON.stringify(updateProbeScheduleConfig(body)))
      }
      if (action === "request") {
        const result = await requestOnlineSource(
          body.action === "lyric" || body.action === "pic" ? body.action : "musicUrl",
          String(body.sourceId || ""),
          body.info && typeof body.info === "object" ? body.info : {},
          body.sourceKey ? String(body.sourceKey) : undefined,
        )
        const url = typeof result === "string" ? result : result?.url || result?.lyric || ""
        return jsonResponse(200, JSON.stringify({ result, url }))
      }
      return jsonResponse(400, JSON.stringify({ error: "unknown action" }))
    } catch (error) {
      console.warn("[OnlineSource] API 失败", action, error)
      return jsonResponse(400, JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
    }
  })

  // Cover relay + app cache: the page routes every remote cover through here on the app
  // route. The handler only fills the app-owned cover_ cache entry and then redirects to
  // the original URL. The browser loads the picture exactly as it did before this route
  // existed; the bytes we fetched only have to be recorded, never re-encoded back to it.
  server.registerAsyncHandler("/api/cover", async (req: HttpRequest) => {
    const rawTarget = req.queryParams.find((q) => q.key === "url")?.value ?? ""
    const target = decodedQueryValue(rawTarget)
    if (!/^https?:\/\//i.test(target)) {
      return jsonResponse(400, JSON.stringify({ error: "invalid url" }))
    }
    const size = req.queryParams.find((q) => q.key === "size")?.value ?? ""
    const isWarm = req.queryParams.find((q) => q.key === "warm")?.value === "1"
    const redirect = () => (isWarm ? HttpResponse.accepted() : HttpResponse.movedTemporarily(target))
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
      const providedKey = decodedQueryValue(req.queryParams.find((q) => q.key === "key")?.value)
      const canonical = canonicalCoverCacheBasis(target)
      const basis = canonical ?? (providedKey || `${size}_${target}`)
      const key = await coverCacheKeyForBasis(basis)
      const cached = await offMain(() => cacheHasAsync(key))
      if (cached) return redirect()

      // Navidrome/Lemon mirror covers come from this same local server. Calling fetch(target)
      // would ask the server to handle a request while this handler is still awaiting it (a
      // self-deadlock in the single-loop server), so resolve them in-process instead.
      let isOwnMirror = false
      try {
        const u = new URL(target)
        isOwnMirror = (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]" || u.hostname === "::1")
          && u.pathname.startsWith("/api/mirror/rest/")
      } catch {
        isOwnMirror = false
      }
      if (isOwnMirror) {
        const u = new URL(target)
        const endpoint = decodeURIComponent(u.pathname.slice("/api/mirror/rest/".length))
        const params: Record<string, string> = {}
        for (const [key, value] of u.searchParams) {
          if (!mirrorAuthKeys[key]) params[key] = value
        }
        const result = await handleMirrorEndpoint(endpoint, params)
        if (result.kind === "binary" && result.body != null) {
          const contentType = result.contentType || "image/jpeg"
          try {
            const events = await offMain(() => cachePutAsync(key, "blob", result.body!.toBase64String(), contentType, false))
            for (const event of events) emitCacheMutation(event)
          } catch (error) {
            console.log("Folia cache: cover event failed " + String(error))
          }
        }
        return redirect()
      }
      const origin = (/^https?:\/\/[^/]+/i.exec(target) ?? [""])[0]
      const response = await fetch(target, {
        headers: {
          "User-Agent": "Mozilla/5.0",
          ...(origin ? { "Referer": origin + "/" } : {}),
        },
        signal: controller.signal,
      })
      if (response.ok) {
        const buffer = await response.arrayBuffer()
        if (buffer.byteLength > 0 && buffer.byteLength <= 16 * 1024 * 1024) {
          const contentType = response.headers.get("content-type") || "image/jpeg"
          const data = Data.fromArrayBuffer(buffer)
          if (data != null) {
            try {
              const events = await offMain(() => cachePutAsync(key, "blob", data.toBase64String(), contentType, false))
              for (const event of events) emitCacheMutation(event)
            } catch (error) {
              console.log("Folia cache: cover event failed " + String(error))
            }
          }
        }
      }
      return redirect()
    } catch (error) {
      console.log("Folia cache: cover fallback " + String(error))
      return redirect()
    } finally {
      clearTimeout(timer)
    }
  })

  // App-owned cache API. The web build reads and writes every cache entry here, so the
  // app is the single source of truth for cached bytes, usage, clearing and the GB ceiling.
  const cacheCategories = ["source", "lyrics", "cover", "media"]
  const readCacheBody = (req: HttpRequest): Record<string, any> => {
    const body = (req as any).body
    const text = typeof body === "string" ? body : body?.toRawString?.()
    if (!text) return {}
    try {
      const parsed = JSON.parse(text)
      return parsed && typeof parsed === "object" ? parsed : {}
    } catch {
      return {}
    }
  }
  server.registerAsyncHandler("/api/cache/get", async (req: HttpRequest) => {
    const key = req.queryParams.find((q) => q.key === "key")?.value ?? ""
    if (!key) return jsonResponse(400, JSON.stringify({ error: "missing key" }))
    const result = await offMain(() => cacheGetAsync(key))
    return jsonResponse(200, JSON.stringify(result))
  })
  server.registerAsyncHandler("/api/cache/usage", async () =>
    jsonResponse(200, JSON.stringify(currentCacheUsage())))
  server.registerAsyncHandler("/api/cache/put", async (req: HttpRequest) => {
    const body = readCacheBody(req)
    if (!body.key) return jsonResponse(400, JSON.stringify({ error: "missing key" }))
    const kind = body.kind === "blob" ? "blob" : "json"
    const key = String(body.key)
    const data = body.data
    const mime = body.mime ? String(body.mime) : undefined
    const events = await offMain(() => cachePutAsync(key, kind, data, mime, false))
    for (const event of events) emitCacheMutation(event)
    return jsonResponse(200, JSON.stringify({ ok: true }))
  })
  server.registerAsyncHandler("/api/cache/delete", async (req: HttpRequest) => {
    const body = readCacheBody(req)
    const key = body.key ? String(body.key) : ""
    const removed = key ? await offMain(() => cacheDeleteAsync(key, false)) : false
    if (removed) emitCacheMutation({ kind: "delete", keys: [key] })
    return jsonResponse(200, JSON.stringify({ ok: true, removed }))
  })
  server.registerAsyncHandler("/api/cache/keys", async (req: HttpRequest) => {
    const body = readCacheBody(req)
    const prefixes = Array.isArray(body.prefixes) ? body.prefixes.map(String) : []
    const keys = await offMain(() => cacheKeysAsync(prefixes))
    return jsonResponse(200, JSON.stringify({ keys }))
  })
  server.registerAsyncHandler("/api/cache/clear", async (req: HttpRequest) => {
    const category = String(readCacheBody(req).category ?? "")
    if (!cacheCategories.includes(category)) {
      return jsonResponse(400, JSON.stringify({ error: "unknown category" }))
    }
    const removed = await offMain(() => cacheClearAsync(category as CacheCategory, false))
    if (removed > 0) emitCacheMutation({ kind: "clearCategory", category: category as CacheCategory })
    // Flush the queued delta so the returned usage already reflects the clear.
    await ensureCacheStats()
    return jsonResponse(200, JSON.stringify({ ok: true, removed, usage: currentCacheUsage() }))
  })
  server.registerAsyncHandler("/api/cache/clearAll", async () => {
    const removed = await offMain(() => cacheClearAllAsync(false))
    if (removed > 0) emitCacheMutation({ kind: "clearAll" })
    await ensureCacheStats()
    return jsonResponse(200, JSON.stringify({ ok: true, removed, usage: currentCacheUsage() }))
  })
  server.registerAsyncHandler("/api/cache/limit", async (req: HttpRequest) => {
    const gb = Number(readCacheBody(req).gb)
    const pruneEvent = await offMain(() => setCacheLimitGbAsync(Number.isFinite(gb) && gb >= 0 ? gb : 0, false))
    if (pruneEvent) emitCacheMutation(pruneEvent)
    await ensureCacheStats()
    return jsonResponse(200, JSON.stringify({ ok: true, usage: currentCacheUsage() }))
  })

  // AI theme / segmentation need a serverless runtime + provider key. They were
  // never local; return 501 so the frontend falls back to its default theme.
  server.registerAsyncHandler("/api/generate-theme", async () =>
    jsonResponse(501, JSON.stringify({ error: "AI theme is unavailable in the local build" })))
  server.registerAsyncHandler("/api/generate-theme_openai", async () =>
    jsonResponse(501, JSON.stringify({ error: "AI theme is unavailable in the local build" })))
  server.registerAsyncHandler("/api/segment-lyrics", async () =>
    jsonResponse(501, JSON.stringify({ error: "lyric segmentation is unavailable in the local build" })))

  // SPA fallback: any unknown non-file route serves index.html.
  server.setNotFoundHandler(async () => {
    const data = Data.fromFile(indexHtmlPath)
    return HttpResponse.raw(200, "OK", {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        // Same reason as fileResponse: an extensionless route must never be served from a
        // cache, otherwise a deep link keeps booting the previous bundle's index.html.
        "Cache-Control": "no-store",
      },
      body: data ?? undefined,
    })
  })

  // Prepare the app-owned cache store before the page can issue any cache request.
  ensureCacheStore()
  void cleanupLegacyCoverCache()

  // Prefer the fixed port; fall back to an OS-assigned one on conflict.
  let err = server.start({ port: PREFERRED_PORT, forceIPv4: true })
  if (err != null) err = server.start({ port: 0, forceIPv4: true })
  if (err != null) throw new Error("local server failed to start: " + err)

  const port = server.port ?? PREFERRED_PORT
  return {
    url: "http://127.0.0.1:" + port + "/",
    port,
    stop: () => {
      try { server.stop() } catch (e) { console.log("Folia: server stop failed", String(e)) }
    },
  }
}
