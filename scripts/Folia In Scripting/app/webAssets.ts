/**
 * Web bundle janitor — removes stale asset files that Scripting's `remoteResource` auto-update
 * leaves behind on the device.
 *
 * Root cause: `script.json.remoteResource.autoUpdateInterval` makes Scripting re-sync the whole
 * script directory from GitHub every hour. Vite content-hashes bundle filenames (`main-XXXXX.js`,
 * `avatar3-XXXXX.png`, ...), so every rebuild introduces NEW filenames while the OLD ones stay on
 * disk (remoteResource only adds/overwrites, never deletes). Over time `web/assets` grows without
 * bound. The repository copy is always clean (prepare-scripting-web.mjs rebuilds it fresh), but the
 * device accumulates garbage.
 *
 * This module builds a reference-closure over the served bundle and deletes anything not reached:
 *   1. Seeds: the always-served root files (index.html, runtime-config.js, folia-cover-sw.js, icon.svg).
 *   2. From each reached text file, extract every hashed asset name it mentions (via the shared
 *      `/assets/...` direct form and the bare `name-HASH.ext` token form Vite/Rolldown emits).
 *   3. Follow those into further files until the set stops growing (JS -> worker/chunk, HTML -> JS/CSS,
 *      CSS -> images/fonts).
 *   4. Delete every file under `web/assets` that is not in the closure.
 *
 * Safety: only files with a content-hash suffix are ever deleted. Root files and any file without
 * a hash pattern are never touched, so an unexpected/hand-added asset cannot be wiped.
 */
import { Path, Script } from "scripting"
// FileManager and Data are Scripting globals (never imported from "scripting"); see cacheStore.ts.

/** Root files the local HttpServer always serves directly; they seed the closure and are never removed. */
const ROOT_SEEDS = ["index.html", "runtime-config.js", "folia-cover-sw.js", "icon.svg"]

/**
 * Match a Vite/Rolldown content-hashed asset name. Hash segment is 8-10 chars of [A-Za-z0-9_-]
 * between a `-` and the extension. Examples: main-02IQf-yW.js, avatar3-B6cnFWjw.png,
 * lyricsParser.worker-w3EBIZ-z.js, main-BlnU_T99.css.
 */
const HASHED_ASSET_RE = /[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,10}\.(?:js|css|png|jpe?g|webp|svg|gif|ico|woff2?|ttf|wasm|json)/g
/** Stateless predicate for "does this basename carry a content hash" (no /g, so no lastIndex). */
const HAS_HASH_RE = /-[A-Za-z0-9_-]{8,10}\.(?:js|css|png|jpe?g|webp|svg|gif|ico|woff2?|ttf|wasm|json)$/
/** Direct `/assets/xxx` or `assets/xxx` references from HTML/CSS/JS. */
const ASSET_PATH_RE = /assets\/[A-Za-z0-9_.-]+/g

export type WebAssetsReport = {
  scanned: number
  referenced: number
  removed: number
  freedBytes: number
  /** Names that were deleted (for the settings UI / log). */
  removedNames: string[]
  error: string | null
}

function webRoot(): string {
  return Path.join(Script.directory, "web")
}

/** All files under `web/`, as paths relative to the web root (POSIX-style, no leading slash). */
function listWebFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, prefix: string) => {
    for (const name of FileManager.readDirectorySync(dir)) {
      const rel = prefix ? prefix + "/" + name : name
      const full = Path.join(dir, name)
      // Bundled assets always carry an extension; directories never do. Descend only into
      // extensionless entries and skip them quietly if the OS refuses to list a non-directory.
      const looksLikeDir = !/\.[A-Za-z0-9]+$/.test(name)
      if (looksLikeDir) {
        try {
          walk(full, rel)
        } catch (_e) {
          // Not a real directory (rare); ignore rather than abort the whole scan.
        }
      } else {
        out.push(rel)
      }
    }
  }
  walk(root, "")
  return out
}

/** Extract referenced asset basenames from one text file. */
function extractRefs(text: string, assetBasenames: Set<string>): string[] {
  const found: string[] = []
  const hashes = text.match(HASHED_ASSET_RE) ?? []
  for (const token of hashes) {
    const base = token.slice(token.lastIndexOf("/") + 1)
    if (assetBasenames.has(base)) found.push(base)
  }
  const direct = text.match(ASSET_PATH_RE) ?? []
  for (const token of direct) {
    const base = token.slice(token.lastIndexOf("/") + 1)
    if (assetBasenames.has(base)) found.push(base)
  }
  return found
}

/**
 * Scan the served bundle and delete every hashed asset file not reachable from the root seeds.
 * Returns a report suitable for showing a "cleaned N files, freed X MB" confirmation.
 */
export function cleanupUnusedWebAssets(): WebAssetsReport {
  const root = webRoot()
  const report: WebAssetsReport = {
    scanned: 0, referenced: 0, removed: 0, freedBytes: 0, removedNames: [], error: null,
  }
  if (!FileManager.existsSync(root)) {
    report.error = "找不到内置网页目录"
    return report
  }

  const files = listWebFiles(root)
  const assetFiles = files.filter((rel) => rel.startsWith("assets/") || rel.startsWith("assets\\"))
  const assetBasenames = new Set(assetFiles.map((rel) => rel.replace(/\\/g, "/").split("/").pop() ?? ""))
  report.scanned = assetFiles.length

  // Build the reference closure, seeded by the root files that are always served directly.
  const referenced = new Set<string>()
  const queue: string[] = [...ROOT_SEEDS]
  const visited = new Set<string>()
  while (queue.length > 0) {
    const rel = queue.shift() ?? ""
    if (visited.has(rel)) continue
    visited.add(rel)
    const full = Path.join(root, rel)
    if (!FileManager.existsSync(full)) continue
    let text: string
    try {
      text = FileManager.readAsStringSync(full, "utf8")
    } catch (_e) {
      continue
    }
    for (const base of extractRefs(text, assetBasenames)) {
      const assetRel = "assets/" + base
      if (referenced.has(assetRel)) continue
      referenced.add(assetRel)
      queue.push(assetRel)
    }
  }
  report.referenced = referenced.size

  // Fail-safe: if the closure is empty (index.html unreadable / unexpected layout), delete nothing.
  if (referenced.size === 0) {
    report.error = "无法建立引用清单，已跳过清理以确保安全"
    return report
  }

  // Delete only hashed assets outside the closure. Non-hashed files are preserved deliberately.
  for (const rel of assetFiles) {
    const normalized = rel.replace(/\\/g, "/")
    const base = normalized.split("/").pop() ?? ""
    if (referenced.has("assets/" + base)) continue
    if (!HAS_HASH_RE.test(base)) continue
    const full = Path.join(root, rel)
    try {
      const size = Data.fromFile(full)?.length ?? 0
      FileManager.removeSync(full)
      report.removed += 1
      report.freedBytes += size
      report.removedNames.push(base)
    } catch (error) {
      console.log("Folia webAssets: remove failed " + base + " " + String(error))
    }
  }
  console.log(
    "Folia webAssets: scanned=" + report.scanned + " referenced=" + report.referenced
    + " removed=" + report.removed + " freed=" + report.freedBytes + " bytes",
  )
  return report
}
