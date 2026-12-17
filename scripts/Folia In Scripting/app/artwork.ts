/**
 * Cover cache: download once per track, bake a blurred backdrop and extract the accent.
 * Files live in the app group so the widget extension can draw them without a fetch.
 */
import { Widget } from "scripting"
import { artworkBlurPath, artworkExists, artworkPath, readArtwork, writeArtwork } from "../shared/storage"
import type { ArtworkInfo, PlaybackState } from "../shared/types"
import { pickAccent } from "../theme"
import { publishNowPlaying } from "./nowPlaying"

let artworkInFlight: string | null = null
// resume / rapid track changes can start two downloads with different identities. Without a
// generation check the slower, STALE one writes its ArtworkInfo last and NativeControls'
// `coverInfo.url === state.artwork` check fails until something else forces a refresh.
let artworkGeneration = 0

export async function refreshArtwork(
  url: string,
  current: PlaybackState | null,
  publish: boolean = true,
  downloadUrl?: string,
): Promise<void> {
  if (!url) return
  const cached = readArtwork()
  if (cached != null && cached.url === url && artworkExists()) return
  if (artworkInFlight === url) return
  const generation = ++artworkGeneration
  artworkInFlight = url
  try {
    // `url` is the identity stored in ArtworkInfo (and matched by NativeControls). The actual
    // bytes are fetched from `downloadUrl` when supplied: the raw source artwork link carries a
    // short-lived token (Lemon) / needs auth headers (Navidrome), which UIImage.fromURL cannot
    // refresh, so a rotated token used to leave the native lock-screen / control-bar cover empty.
    // The app's local Subsonic mirror re-reads live credentials on every request, so it stays
    // valid. Fall back to the raw URL once if the mirror is momentarily unavailable.
    const source = downloadUrl || url
    let image = await UIImage.fromURL(source)
    if (image == null && source !== url) {
      image = await UIImage.fromURL(url)
    }
    if (image == null) {
      console.log("Folia: artwork download failed (mirror + direct)")
      return
    }
    // A newer identity was requested while this download was in flight — discard the stale
    // bytes BEFORE touching the shared artwork file (two tracks write the same path), otherwise
    // the loser's image would stay on disk under the winner's ArtworkInfo identity.
    if (generation !== artworkGeneration) return
    const thumb = image.preparingThumbnail({ width: 600, height: 600 }) ?? image
    const data = thumb.toJPEGData(0.85)
    if (data == null) return
    await FileManager.writeAsData(artworkPath(), data)

    // Pre-blurred backdrop for the medium / large widgets. It has to be generated at a
    // decent size: `Image` ignores `scaleToFill` when upscaling a tiny bitmap, so a 120px
    // blur renders as a small square in the middle of the card instead of filling it.
    // Reuse the 600×600 thumbnail computed above — re-decoding the same size is pure waste.
    const small = thumb
    const blurred = small.blurred(48) ?? small
    const blurData = blurred.toJPEGData(0.7)
    if (blurData != null) await FileManager.writeAsData(artworkBlurPath(), blurData)
    const color = pickAccent(
      image.dominantColors(6).map((entry) => ({ hex: entry.color.hex, fraction: entry.fraction })),
    )
    // A newer identity was requested while this download was in flight — discard the stale
    // bytes instead of writing an ArtworkInfo the control bar will reject.
    if (generation !== artworkGeneration) return
    if (generation !== artworkGeneration) return
    const info: ArtworkInfo = { url, filePath: artworkPath(), color, at: Date.now() }
    writeArtwork(info)
    console.log("Folia: artwork cached via " + (source === url ? "direct" : "mirror"))
    // New cover → new colors: repaint the widget and refresh the system panel's artwork.
    Widget.reloadAll()
    // On the native route the AVPlayer engine owns the Now Playing panel; publishing here
    // would overwrite it with a page-shaped entry. The native side re-reads artworkPath()
    // on its next state emit (~500ms), so the new cover still reaches the panel.
    if (publish && current != null) publishNowPlaying(current)
  } catch (error) {
    console.log("Folia: artwork cache failed", String(error))
  } finally {
    if (artworkInFlight === url) artworkInFlight = null
  }
}
