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
import {
  cacheClearAsync,
  cacheClearAllAsync,
  cacheDeleteAsync,
  cacheGetAsync,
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

function fileResponse(filePath: string): HttpResponse | null {
  if (!FileManager.existsSync(filePath)) return null
  const data = Data.fromFile(filePath)
  if (data == null) return null
  return HttpResponse.raw(200, "OK", {
    headers: {
      "Content-Type": contentTypeFor(filePath),
      "Access-Control-Allow-Origin": "*",
      // The local shell is same-origin; disable caching so a rebuilt bundle is picked up.
      "Cache-Control": "no-cache",
    },
    body: data,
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
 * Start the local server. Returns the base URL to hand to WebView.loadURL().
 * start() is synchronous; the listener lives as long as the script runs.
 */
export function startLocalServer(): LocalServer {
  const server = new HttpServer()
  const root = webRoot()
  const indexHtmlPath = Path.join(root, "index.html")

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
      for (const q of req.queryParams) {
        // Discard the page's placeholder auth; the app re-signs with its own credentials.
        if (!mirrorAuthKeys[q.key]) params[q.key] = q.value
      }
      try {
        const result = await handleMirrorEndpoint(endpoint, params)
        if (result.kind === "binary") {
          return HttpResponse.raw(200, "OK", {
            headers: {
              "Content-Type": result.contentType,
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "no-store",
            },
            body: result.body,
          })
        }
        if (result.kind === "error") return jsonResponse(result.status, result.body)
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
    const response = fileResponse(filePath)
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

  // App-owned cache API. The web build reads and writes every cache entry here, so the
  // app is the single source of truth for cached bytes, usage, clearing and the GB ceiling.
  const cacheCategories = ["playlist", "lyrics", "cover", "media", "analysis", "volumeBalance"]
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
    await offMain(() => cachePutAsync(key, kind, data, mime))
    return jsonResponse(200, JSON.stringify({ ok: true }))
  })
  server.registerAsyncHandler("/api/cache/delete", async (req: HttpRequest) => {
    const body = readCacheBody(req)
    const key = body.key ? String(body.key) : ""
    const removed = key ? await offMain(() => cacheDeleteAsync(key)) : false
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
    const removed = await offMain(() => cacheClearAsync(category as CacheCategory))
    // Flush the queued delta so the returned usage already reflects the clear.
    await ensureCacheStats()
    return jsonResponse(200, JSON.stringify({ ok: true, removed, usage: currentCacheUsage() }))
  })
  server.registerAsyncHandler("/api/cache/clearAll", async () => {
    const removed = await offMain(() => cacheClearAllAsync())
    await ensureCacheStats()
    return jsonResponse(200, JSON.stringify({ ok: true, removed, usage: currentCacheUsage() }))
  })
  server.registerAsyncHandler("/api/cache/limit", async (req: HttpRequest) => {
    const gb = Number(readCacheBody(req).gb)
    await offMain(() => setCacheLimitGbAsync(Number.isFinite(gb) && gb >= 0 ? gb : 0))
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
      },
      body: data ?? undefined,
    })
  })

  // Prepare the app-owned cache store before the page can issue any cache request.
  ensureCacheStore()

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
