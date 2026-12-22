/**
 * Plain data contracts shared by the app, widget and intents.
 * No platform APIs here: safe to import from any host extension.
 */
import type { WebPreferences } from "./webPreferences"
export type { WebPreferences } from "./webPreferences"


export type PlaybackState = {
  title: string;
  artist: string;
  album: string;
  artwork: string;
  playing: boolean;
  position: number;
  duration: number;
  /** The page registered a `nexttrack` media-session handler, so skipping works. */
  canNext?: boolean;
  /** The page registered a `previoustrack` media-session handler. */
  canPrev?: boolean;
  /**
   * Stable song key pushed by the native engine (`navidrome:<id>` / bare Lemon trackId).
   * Carried through the state pipeline so boot-time resume can identify the last song instead of
   * trying to guess it from the (non-unique) title. Optional for legacy/legacy-page states.
   */
  trackId?: string;
  /** Wall-clock time (ms) when this sample was taken. */
  at: number;
};

/**
 * Persisted playback resume record. Written by the app on state changes (and on shutdown),
 * read once at boot to restore the last song at its saved position. Kept separate from
 * `PlaybackState`: the widget only needs the display fields, while resume needs the song's
 * identity and the owning library source so the right app-owned queue can be restored.
 */
export type ResumeSnapshot = {
  /** Bare source id (no `navidrome:` prefix), resolved against the selected app-owned queue. */
  id: string;
  /** Which app-owned queue owns this song; a mismatch with current settings skips the restore. */
  source: "navidrome" | "lemon";
  title: string;
  artist: string;
  album: string;
  artwork: string;
  /** Seconds into the song, clamped to [0, duration] at write and at read time. */
  position: number;
  duration: number;
  /** Audio was sounding when saved: resume auto-plays, otherwise it loads paused. */
  playing: boolean;
  /** Wall-clock time (ms) of this write; stale records are rejected at boot. */
  savedAt: number;
  /** Play mode at save time, restored on boot so shuffle / repeat-one survive a restart. */
  playMode?: "sequential" | "shuffle" | "repeatOne";
};

export type DeviceHingeContext = {
  status: "closed" | "partiallyOpen" | "fullyOpen" | "unknown";
  angle: {
    degrees: number;
    radians: number;
  };
};

export type Settings = {
  url: string;
  /** Keep the screen on while playing. */
  keepAwake: boolean;
  /** Let the page paint under the notch and home indicator (true full screen). */
  edgeToEdge: boolean;
  /** Pin the app to portrait instead of following the device's rotation. */
  keepPortrait: boolean;
  /** Route real audio output through Scripting's native AVPlayer instead of the page's Web Audio. */
  nativePlayback: boolean;
  /**
   * Let the native audio session mix with other apps. OFF (default) is required for the
   * lock-screen / Dynamic Island Now Playing panel to appear; turn ON only if you need Folia
   * to play alongside other audio (the system panel will then not be handed to Folia).
   */
  mixWithOthers: boolean;
  /**
   * Which music-library backend feeds the native queue. The two backends are independent and
   * never blended: "navidrome" keeps the original Subsonic path, "lemon" uses the native Lemon
   * Music API. Only the selected backend is loaded; the other one is deactivated.
   */
  musicLibraryType: "navidrome" | "lemon";
  /** Navidrome (Subsonic) connection pushed into the Folia page at load time. */
  navidromeEnabled: boolean;
  navidromeUrl: string;
  /** true = https://, false = http://. The URL field stores host:port only, no scheme. */
  navidromeTls: boolean;
  navidromeUsername: string;
  navidromePassword: string;
  /** Lemon Music (native /api/*) connection, used only when musicLibraryType === "lemon". */
  lemonEnabled: boolean;
  lemonUrl: string;
  /** true = https://, false = http://. The URL field stores host:port only, no scheme. */
  lemonTls: boolean;
  lemonUsername: string;
  lemonPassword: string;
  /** Mirror of the web "cache songs" setting, driven by the native cache sheet. */
  mediaCacheEnabled: boolean;
  /** Mirror of the web cache ceiling in GB (0 = unlimited). */
  mediaCacheLimitGb: number;
  /** Interface preferences mirrored into the page. */
  web: WebPreferences;
};

/**
 * A transport command shared by widget intents, the settings sheet and the pending queue.
 * All three are executed by the app's native player (AVPlayer + app-owned queue); the page is
 * only a state mirror. Never drive these by evaluating JS in the WebView.
 */
export type TransportAction = "toggle" | "next" | "prev";

/**
 * The cover art of the current track, cached so the widget extension can draw it without a
 * network round trip (and without a remote fetch budget).
 * `color` is the accent extracted from the artwork itself.
 */
export type ArtworkInfo = {
  /** Original remote URL, used to detect when the cover changed. */
  url: string;
  /** JPEG in `FileManager.appGroupDocumentsDirectory`. */
  filePath: string;
  /** `#RRGGBB` accent picked from the artwork palette. */
  color: string;
  at: number;
};

export type PendingCommand = { action: TransportAction; at: number };

/** One row of the play queue mirrored from Folia into the native app. */
export type QueueTrack = {
  /** Stable key from Folia (online:provider:mediaId) used for highlighting and play-by-index. */
  id: string;
  title: string;
  artist: string;
  album: string;
  /** Cover URL; the native queue view can render a thumbnail when reachable. */
  artwork: string;
  /** Seconds. */
  duration: number;
  /** Native Navidrome mode: signed stream URL the app feeds directly to AVPlayer. */
  streamUrl?: string;
  /** Native Navidrome mode: cover-art URL (same as `artwork`). */
  coverArtUrl?: string;
  /** Native Navidrome mode: Subsonic media id, stable across reloads. */
  navidromeId?: string;
  /**
   * Wall-clock time (ms) when this track's audio was cached, read from the app-owned library
   * JSON. The native queue sheet uses it to render the "本地" badge without scanning media_cache
   * on every open. Absent/0 means not cached.
   */
  audioCachedAt?: number;
};

/** A snapshot of Folia's current play queue, shared so the native UI can list and drive it. */
export type QueueSnapshot = {
  tracks: QueueTrack[];
  /** id of the song Folia is currently on; highlighted in the native list. */
  currentId: string;
  at: number;
  /** Navidrome mode: authoritative song count from getScanStatus.count (server total). */
  navidromeTotal?: number;
  /** Lemon mode: song count reported by /api/tag/scan (server total). */
  lemonTotal?: number;
};

/**
 * The cache categories Folia keeps on disk. Mirrored from the web build so the native settings
 * sheet can show and clear the very same buckets the web cache manager used to expose.
 */
export type CacheCategory =
  | "playlist"
  | "lyrics"
  | "cover"
  | "media"
  | "analysis"
  | "volumeBalance";

/** Byte sizes per cache category, plus the number of cached audio files. */
export type CacheUsage = {
  playlist: number;
  lyrics: number;
  cover: number;
  media: number;
  analysis: number;
  volumeBalance: number;
  mediaCount: number;
};
