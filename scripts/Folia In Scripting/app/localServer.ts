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
  server.registerMiddleware(async (req: HttpRequest) => {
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
    try {
      const response = await fetch(target, { headers: { "User-Agent": "Mozilla/5.0" } })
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
    }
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
