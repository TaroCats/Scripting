/**
 * System Now Playing panel = the lock screen / Control Center / Dynamic Island presentation.
 * No custom Live Activity is used by this script.
 */
import { artworkExists, artworkPath } from "../shared/storage"
import type { PlaybackState } from "../shared/types"

/**
 * Decide which buttons iOS draws, once, at load.
 *
 * `MediaPlayer.commandHandler` is never assigned: on iOS it stores the callback but never
 * delivers a command (verified three times, including a one-shot assignment at load). The
 * targets therefore belong to WebKit — its media session is what actually receives the
 * lock-screen taps, and it calls the page's own nexttrack / previoustrack handlers.
 */
export function configureRemoteCommands(): void {
  try {
    MediaPlayer.setAvailableCommands([
      "play",
      "pause",
      "togglePausePlay",
      "nextTrack",
      "previousTrack",
      "changePlaybackPosition",
    ])
  } catch (error) {
    console.log("Folia: remote commands failed", String(error))
  }
}

export function clearRemoteCommands(): void {
  try {
    MediaPlayer.commandHandler = undefined
  } catch (error) {
    console.log("Folia: release remote commands failed", String(error))
  }
}

// Decoding the cover on every publish would be wasteful; it only changes per track.
let artworkImageCache: { url: string; image: UIImage | null } = { url: "", image: null }

/**
 * Two things make iOS draw the music layout rather than the video one (±10 s buttons):
 * `mediaType: audio`, and a command set without skipForward / skipBackward. Both are
 * re-asserted on every publish because WKWebView re-registers its own web/video session.
 */
export function publishNowPlaying(state: PlaybackState | null): void {
  try {
    if (state == null || (!state.title && !state.artist)) {
      MediaPlayer.nowPlayingInfo = null
      MediaPlayer.playbackState = MediaPlayerPlaybackState.stopped
      return
    }
    if (artworkImageCache.url !== state.artwork) {
      artworkImageCache = {
        url: state.artwork,
        image: artworkExists() ? UIImage.fromFile(artworkPath()) : null,
      }
    }
    const artwork = artworkImageCache.image
    MediaPlayer.nowPlayingInfo = {
      title: state.title || state.artist,
      artist: state.artist || undefined,
      albumTitle: state.album || undefined,
      artwork: artwork ?? undefined,
      // Music, not video: this is what selects the track-skip panel instead of ±10 s.
      mediaType: MediaType.audio,
      isLiveStream: false,
      playbackRate: state.playing ? 1 : 0,
      elapsedPlaybackTime: state.position,
      playbackDuration: state.duration > 0 ? state.duration : undefined,
    }
    // The setter lands asynchronously; reading it back immediately still shows the old
    // value. Nothing to wait for — the panel picks it up on the next run loop.
    MediaPlayer.playbackState = state.playing
      ? MediaPlayerPlaybackState.playing
      : MediaPlayerPlaybackState.paused
  } catch (error) {
    console.log("Folia: now playing failed", String(error))
  }
}
