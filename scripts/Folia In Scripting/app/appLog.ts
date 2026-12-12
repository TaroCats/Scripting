/**
 * In-app diagnostic log captured from console.log/warn/error.
 *
 * The Scripting console pop-up is transient, so a quick way to debug a real device is impossible
 * unless we keep our own tail. This module installs once at startup, mirrors every console line
 * into a bounded ring buffer and persists it through the app Storage API. Entries older than one
 * day are dropped on read/write, matching the "日志保存1日" requirement. The settings sheet shows
 * the current count and can copy everything to the pasteboard.
 *
 * Storage is app-private (not shared): logs can contain server URLs/usernames, so they stay inside
 * the app group's private container rather than the widget-facing shared store.
 */
const KEY_APP_LOG = "folia.appLog"
/** Keep at most this many lines; a day of active playback is well under this. */
const MAX_LINES = 600
/** One day, in ms. */
const LOG_TTL_MS = 24 * 60 * 60 * 1000

export type LogLevel = "log" | "warn" | "error"
export type LogLine = { at: number; level: LogLevel; text: string }

let installed = false
let buffer: LogLine[] | null = null

/** Flush throttling: storage writes are not free, and playback emits bursts on state changes. */
let dirty = false
let flushScheduled = false

function formatArgs(args: unknown[]): string {
  const parts: string[] = []
  for (const arg of args) {
    if (typeof arg === "string") parts.push(arg)
    else if (arg instanceof Error) parts.push(arg.stack || arg.message)
    else {
      try { parts.push(JSON.stringify(arg)) }
      catch (_error) { parts.push(String(arg)) }
    }
  }
  return parts.join(" ")
}

function prune(lines: LogLine[]): LogLine[] {
  const cutoff = Date.now() - LOG_TTL_MS
  const fresh = lines.filter((line) => line.at >= cutoff)
  return fresh.length > MAX_LINES ? fresh.slice(fresh.length - MAX_LINES) : fresh
}

function load(): LogLine[] {
  if (buffer != null) return buffer
  try {
    const raw = Storage.get<any>(KEY_APP_LOG)
    const lines: LogLine[] = Array.isArray(raw?.lines) ? raw.lines : []
    buffer = prune(
      lines
        .filter((line) => line && typeof line.at === "number" && typeof line.text === "string")
        .map((line) => ({
          at: line.at,
          level: line.level === "warn" || line.level === "error" ? line.level : "log",
          text: String(line.text).slice(0, 2000),
        })),
    )
  } catch (_error) {
    buffer = []
  }
  return buffer
}

function flush(): void {
  if (!dirty) return
  dirty = false
  try {
    Storage.set(KEY_APP_LOG, { lines: prune(load()) })
  } catch (_error) {
    // Never let logging break the app (e.g. storage full).
  }
}

function scheduleFlush(): void {
  dirty = true
  if (flushScheduled) return
  flushScheduled = true
  setTimeout(() => {
    flushScheduled = false
    flush()
  }, 1500)
}

function append(level: LogLevel, args: unknown[]): void {
  const lines = load()
  lines.push({ at: Date.now(), level, text: formatArgs(args) })
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES)
  scheduleFlush()
}

/**
 * Capture console output. Safe to call repeatedly; only the first call installs the hooks.
 *
 * IMPORTANT: Scripting's console.log/warn/error are Objective-C instance methods on the global
 * `console` object. They MUST be invoked with `console` as `this`. Calling a detached reference
 * (`originalLog(...args)`) loses the receiver and throws `self type check failed for Objective-C
 * instance method` — which, because nearly every caller wraps work in try/catch, silently breaks
 * unrelated logic (e.g. a `return null` after a log never runs). Hence `.apply(console, args)`,
 * plus a defensive catch so a logging failure can never take down app behaviour.
 */
export function installAppLog(): void {
  if (installed) return
  installed = true
  const originalLog = console.log
  const originalWarn = console.warn
  const originalError = console.error
  const forward = (fn: (...args: any[]) => void, level: LogLevel, args: any[]) => {
    append(level, args)
    try {
      fn.apply(console, args)
    } catch (_error) {
      // Never let the mirror break the original console pipeline or the caller's control flow.
    }
  }
  console.log = (...args: any[]) => forward(originalLog, "log", args)
  console.warn = (...args: any[]) => forward(originalWarn, "warn", args)
  console.error = (...args: any[]) => forward(originalError, "error", args)
}

/** Current log line count within the 1-day window. */
export function appLogCount(): number {
  return load().length
}

/** Render the whole (1-day) log as copyable text, oldest first. */
export function appLogText(): string {
  const lines = prune(load())
  const pad = (n: number) => (n < 10 ? "0" + n : String(n))
  const rows = lines.map((line) => {
    const d = new Date(line.at)
    const ts = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    return `[${ts}] ${line.level.toUpperCase()} ${line.text}`
  })
  return rows.length > 0 ? rows.join("\n") : "（暂无日志）"
}

/** Force a synchronous flush (used on shutdown so the tail survives a close). */
export function flushAppLog(): void {
  dirty = true
  flush()
}

/**
 * Clear every captured log line immediately (in-memory buffer + persisted store).
 * Used by the settings "清空日志" button. `dirty` is reset so any already-scheduled
 * flush timer becomes a no-op and cannot write the old buffer back. New lines logged
 * after this point schedule a fresh flush as usual.
 */
export function clearAppLog(): void {
  buffer = []
  dirty = false
  try {
    Storage.remove(KEY_APP_LOG)
  } catch (_error) {
    // Storage failures must never break the settings UI.
  }
}
