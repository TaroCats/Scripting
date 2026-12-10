import { fetch } from "scripting"

/**
 * Online-only shell: the page is always loaded from the configured URL,
 * so "update" means "does the upstream repo have a newer tag than what the
 * deployed site reports". Nothing is mirrored locally any more.
 */

const KEY_UPDATES = "folia.updates"
const RELEASE_REPO = "chthollyphile/folia-major"

export type UpdateCheck = {
  checkedAt: number
  /** Version declared by the upstream repository's package.json on main. */
  upstreamVersion: string | null
  /** Latest GitHub release tag. */
  upstreamTag: string | null
  /** Whether the configured page answered. */
  siteReachable: boolean
  error: string | null
}

export function readLastCheck(): UpdateCheck | null {
  return Storage.get<UpdateCheck>(KEY_UPDATES)
}

function save(check: UpdateCheck): UpdateCheck {
  Storage.set(KEY_UPDATES, check)
  return check
}

async function fetchText(url: string): Promise<{ ok: boolean; text: string }> {
  try {
    const response = await fetch(url, { headers: { "Cache-Control": "no-cache" } })
    const text = response.ok ? await response.text() : ""
    return { ok: response.ok, text }
  } catch (error) {
    return { ok: false, text: "" }
  }
}

async function fetchUpstreamVersion(): Promise<string | null> {
  const result = await fetchText("https://cdn.jsdelivr.net/gh/" + RELEASE_REPO + "@main/package.json")
  if (!result.ok) return null
  try {
    const json = JSON.parse(result.text) as { version?: unknown }
    return typeof json.version === "string" ? json.version : null
  } catch (error) {
    return null
  }
}

/** The redirect target of /releases/latest carries the tag; no API rate limit involved. */
async function fetchLatestTag(): Promise<string | null> {
  try {
    const response = await fetch("https://github.com/" + RELEASE_REPO + "/releases/latest")
    if (!response.ok) return null
    const tag = (response.url.match(/tag\/([^/?#]+)/) || [])[1] ?? null
    await response.text().catch(() => "")
    return tag
  } catch (error) {
    return null
  }
}

/** Network failures degrade to null fields instead of throwing. */
export async function checkForUpdates(baseUrl: string): Promise<UpdateCheck> {
  const base = baseUrl.replace(/\/+$/, "")
  const [upstreamVersion, upstreamTag, indexResult] = await Promise.all([
    fetchUpstreamVersion(),
    fetchLatestTag(),
    fetchText(base + "/index.html"),
  ])

  const errors: string[] = []
  if (!indexResult.ok) errors.push("网页不可达")
  if (upstreamVersion == null && upstreamTag == null) errors.push("上游版本不可读")

  return save({
    checkedAt: Date.now(),
    upstreamVersion,
    upstreamTag,
    siteReachable: indexResult.ok,
    error: errors.length > 0 ? errors.join("；") : null,
  })
}

export function updateSummary(check: UpdateCheck | null): string {
  if (check == null) return "还没有检查过更新"
  const lines: string[] = []
  lines.push("检查时间 " + new Date(check.checkedAt).toLocaleString())
  lines.push("上游版本 " + (check.upstreamTag ?? check.upstreamVersion ?? "未知"))
  lines.push(check.siteReachable ? "网页可访问" : "网页不可访问")
  if (check.error != null) lines.push("注意：" + check.error)
  return lines.join("\n")
}
