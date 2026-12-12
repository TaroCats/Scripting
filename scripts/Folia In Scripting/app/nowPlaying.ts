/**
 * System Now Playing panel = the lock screen / Control Center / Dynamic Island presentation.
 * No custom Live Activity is used by this script.
 *
 * On iOS the button LAYOUT is owned by WKWebView's media session, not by this native
 * MediaPlayer API. A/B proved it: with every native write disabled the panel was still ±10 s.
 * The real fix is in shared/bridge.ts BRIDGE_SESSION — re-registering Folia's track handlers
 * after playback starts, which is the only moment iOS maps them to prev/next buttons.
 *
 * This module therefore only writes metadata (title / artwork / mediaType: audio) and
 * declares a music command set. It deliberately does NOT assign MediaPlayer.commandHandler:
 * remote commands are documented as a macOS host feature, registering one here never
 * received a command on iOS, and it competes with the WebKit target that actually drives the
 * page's handlers. Both writes are re-asserted on every publish because WKWebView re-registers
 * its own video-flavoured session on metadata updates.
 */
import { artworkExists, artworkPath } from "../shared/storage"
import type { PlaybackState } from "../shared/types"

// No skipForward / skipBackward: those are exactly what draw the ±10 s buttons.
const PANEL_COMMANDS: MediaPlayerRemoteCommand[] = [
  "play",
  "pause",
  "togglePausePlay",
  "nextTrack",
  "previousTrack",
  "changePlaybackPosition",
]

/** The command set is constant; publish runs every second — register once, not every tick. */
let panelCommandsReady = false

function applyPanelCommands(): void {
  if (panelCommandsReady) return
  try {
    MediaPlayer.setAvailableCommands(PANEL_COMMANDS)
    panelCommandsReady = true
  } catch (error) {
    console.log("Folia: remote commands failed", String(error))
  }
}

export function configureRemoteCommands(): void {
  panelCommandsReady = false
  applyPanelCommands()
}

export function clearRemoteCommands(): void {
  try {
    // Defensive: clear any handler a previous build left registered.
    MediaPlayer.commandHandler = undefined
  } catch (error) {
    console.log("Folia: release remote commands failed", String(error))
  }
}

// Decoding the cover on every publish would be wasteful; it only changes per track.
let artworkImageCache: { url: string; image: UIImage | null } = { url: "", image: null }

const STOPPED = 3 as MediaPlayerPlaybackState

export function publishNowPlaying(state: PlaybackState | null): void {
  try {
    // Numeric literals instead of enum globals: on iOS a missing MediaType /
    // MediaPlayerPlaybackState runtime object would throw while evaluating the object
    // literal, silently skipping the whole nowPlayingInfo assignment.
    const PLAYING = 1 as MediaPlayerPlaybackState
    const PAUSED = 2 as MediaPlayerPlaybackState
    const AUDIO = 0 as MediaType

    if (state == null || (!state.title && !state.artist)) {
      MediaPlayer.nowPlayingInfo = null
      MediaPlayer.playbackState = STOPPED
      panelCommandsReady = false
      artworkImageCache = { url: "", image: null }
      applyPanelCommands()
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
      mediaType: AUDIO,
      isLiveStream: false,
      playbackRate: state.playing ? 1 : 0,
      elapsedPlaybackTime: state.position,
      playbackDuration: state.duration > 0 ? state.duration : undefined,
    }
    // The setter lands asynchronously; reading it back immediately still shows the old
    // value. Nothing to wait for — the panel picks it up on the next run loop.
    MediaPlayer.playbackState = state.playing ? PLAYING : PAUSED
  } catch (error) {
    console.log("Folia: now playing failed", String(error))
  }
  applyPanelCommands()
}
