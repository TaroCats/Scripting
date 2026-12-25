/**
 * App-owned lyric cache.
 *
 * Lyrics used to be resolved on every `getLyrics` call (Lemon `/api/v1/play/lyric` → tag read),
 * so a song whose AUDIO was already cached still showed an empty lyric panel the moment the
 * network was gone. This module is the single owner of the `lyric_mirror_<trackId>` entries:
 *
 *   - the mirror writes the exact body it produced for a real lyric (cache-first on the next
 *     request, so offline playback keeps its lyrics), and
 *   - the lyric-match sheet writes the body of the candidate the user picked, which is what
 *     makes a manual match survive a restart without touching Lemon's own tag database.
 *
 * Keys start with `lyric_`, so cacheStore's existing `categoryOfKey` / `tableOf` rules file them
 * under the settings page's 歌词 category (metadata_cache table) with no rule changes. The web's
 * own `lyricSeg_*` keys are untouched; its `navidrome_match_<id>` override is only removed when a
 * match applied here would otherwise be shadowed by it on the next play.
 */
import { cacheDeleteAsync, cacheGetAsync, cachePutAsync, emitCacheMutation } from "./cacheStore"
import { lemonLyricsBody } from "./libraryMirror"

export const LYRIC_MIRROR_PREFIX = "lyric_mirror_"

/** Stable app-cache key for one library track's lyric. */
export function lyricMirrorCacheKey(trackId: string): string {
  return LYRIC_MIRROR_PREFIX + (trackId || "")
}

/** Pull `subsonic-response.lyrics.value` out of a mirror body. Empty string when absent. */
export function lyricValueFromMirrorBody(body: string): string {
  try {
    const parsed = JSON.parse(body)
    const value = parsed?.["subsonic-response"]?.lyrics?.value
    return typeof value === "string" ? value : ""
  } catch {
    return ""
  }
}

/** The stored mirror body for one track, or null when nothing is cached. */
export async function readLyricMirrorBody(trackId: string): Promise<string | null> {
  if (!trackId) return null
  try {
    const entry = await cacheGetAsync(lyricMirrorCacheKey(trackId))
    if (!entry.found || entry.kind !== "json") return null
    const data = entry.data
    if (typeof data === "string") return data
    if (data != null && typeof data === "object") return JSON.stringify(data)
    return null
  } catch (error) {
    console.log("Folia lyric cache: read failed " + String(error))
    return null
  }
}

/**
 * Store a mirror body verbatim. Bodies without a real lyric are refused: caching "no lyrics"
 * would freeze an empty panel and make a later match look broken.
 */
export async function writeLyricMirrorBody(trackId: string, body: string): Promise<boolean> {
  if (!trackId || !body) return false
  if (!lyricValueFromMirrorBody(body).trim()) return false
  try {
    const events = await cachePutAsync(lyricMirrorCacheKey(trackId), "json", JSON.parse(body), undefined, false)
    for (const event of events) emitCacheMutation(event)
    return true
  } catch (error) {
    console.log("Folia lyric cache: write failed " + String(error))
    return false
  }
}

/** Store one plain LRC text as a mirror-shaped body (used by the lyric-match sheet). */
export async function writeLyricMirrorLyric(
  trackId: string,
  artist: string,
  title: string,
  value: string,
): Promise<boolean> {
  const body = lemonLyricsBody(artist, title, value)
  if (!body) return false
  return writeLyricMirrorBody(trackId, body)
}

/** Drop one track's cached lyric (used when a match must be re-resolved from scratch). */
export async function deleteLyricMirror(trackId: string): Promise<void> {
  if (!trackId) return
  try {
    await cacheDeleteAsync(lyricMirrorCacheKey(trackId), true)
  } catch (error) {
    console.log("Folia lyric cache: delete failed " + String(error))
  }
}

/**
 * Drop the page's own match override for one track (`navidrome_match_<id>`).
 *
 * The page reads that entry before it hydrates anything and lets an online match win, so a lyric
 * applied from the sheet would be shadowed on the next play unless the stale override is removed.
 */
export async function deleteWebMatchOverride(trackId: string): Promise<void> {
  if (!trackId) return
  try {
    await cacheDeleteAsync("navidrome_match_" + trackId, true)
  } catch (error) {
    console.log("Folia lyric cache: match override delete failed " + String(error))
  }
}
