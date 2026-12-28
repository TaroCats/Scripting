/**
 * Bundle change watcher — reloads the page when the served web bundle is replaced on disk.
 *
 * Root cause: the page keeps running the bundle it loaded. `script.json.remoteResource`
 * re-syncs the script directory on the device (hourly, or immediately when the CLI pushes a
 * build) without reloading the WebView, so a rebuilt `web/` only becomes visible after a
 * manual reload — which is how a fixed UI keeps looking unchanged on the device.
 *
 * Safety: a sync writes files one by one, so a fingerprint that just changed may describe a
 * half-written bundle. The watcher therefore reports a change only after the SAME new
 * fingerprint has been observed twice in a row, and never reports a bundle whose entry files
 * are missing or empty.
 */
import { Path, Script } from "scripting"
// FileManager is a Scripting global (never imported from "scripting"); see webAssets.ts.

/** Entry files whose size + mtime identify one published bundle. */
const WATCHED_FILES = ["index.html", "assets/main.js", "assets/main.css"]

export type WebBundleWatcher = {
  /** Stop polling. Safe to call more than once. */
  stop: () => void
}

function webRoot(): string {
  return Path.join(Script.directory, "web")
}

/**
 * Cheap identity of the served bundle: size + modificationDate of the entry files.
 * Returns null while the bundle is unusable (a file missing or empty), which is what a sync
 * in progress looks like from the outside.
 */
export function webBundleFingerprint(): string | null {
  const root = webRoot()
  let out = ""
  for (const rel of WATCHED_FILES) {
    try {
      const stat = FileManager.statSync(Path.join(root, rel))
      if (stat == null || stat.type === "notFound" || !(stat.size > 0)) return null
      out += rel + ":" + String(stat.size) + ":" + String(stat.modificationDate) + ";"
    } catch (error) {
      console.log("Folia webBundleWatch: stat failed " + rel + " " + String(error))
      return null
    }
  }
  return out
}

/**
 * Poll the bundle fingerprint and call `onChange` once a new bundle has settled.
 * The baseline is taken synchronously, so a change that lands right after the page loaded is
 * still detected. Ticks run on the script queue; a busy or suspended script simply polls later.
 */
export function startWebBundleWatcher(onChange: (next: string) => void, intervalMs = 5000): WebBundleWatcher {
  let baseline = webBundleFingerprint()
  let candidate: string | null = null
  let stopped = false
  const timer = setInterval(() => {
    if (stopped) return
    const next = webBundleFingerprint()
    // A half-written bundle keeps the last good baseline, so the completed sync is still seen.
    if (next == null) return
    if (next === baseline) {
      candidate = null
      return
    }
    // First sighting only arms the candidate; a second identical reading means the write settled.
    if (candidate !== next) {
      candidate = next
      return
    }
    baseline = next
    candidate = null
    console.log("Folia webBundleWatch: bundle changed -> " + next)
    try {
      onChange(next)
    } catch (error) {
      console.log("Folia webBundleWatch: onChange failed " + String(error))
    }
  }, intervalMs)
  return {
    stop: () => {
      if (stopped) return
      stopped = true
      clearInterval(timer)
    },
  }
}
