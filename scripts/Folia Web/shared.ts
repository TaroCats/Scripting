/**
 * Shared types, persistence and the injected bridge script.
 * Used by index.tsx (main app), widget.tsx and live_activity.tsx.
 */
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
  /** Wall-clock time (ms) when this sample was taken. */
  at: number;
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
  /** Hold the background audio resource so the page keeps running off-screen. */
  backgroundAudio: boolean;
  /** Let the page paint under the notch and home indicator (true full screen). */
  edgeToEdge: boolean;
};

/** Playback snapshot is shared so the widget extension can read it. */
export const KEY_PLAYBACK = "folia.playback";
/** Cached cover art (file + extracted accent), shared with the widget. */
export const KEY_ARTWORK = "folia.artwork";
/** ScriptSession id published by the main app for widget intents. */
export const KEY_SESSION = "folia.session";
/** A widget command queued while the player script was not running. */
export const KEY_PENDING_ACTION = "folia.pendingAction";
const KEY_SETTINGS = "folia.settings";

/**
 * A transport command. `toggle` flips play/pause, `next` / `prev` move through the
 * page's queue. All three are executed inside the page, never by the native side.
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

const ARTWORK_FILE_NAME = "folia-artwork.jpg";
/** Pre-blurred copy of the cover, used as the widget's frosted backdrop. */
const ARTWORK_BLUR_FILE_NAME = "folia-artwork-blur.jpg";

/** Same path in the app and in the extensions: the app group is the only shared place. */
export function artworkPath(): string {
  return FileManager.appGroupDocumentsDirectory + "/" + ARTWORK_FILE_NAME;
}

/**
 * Blurred backdrop path.
 *
 * The blur is baked here rather than applied with `blur()` inside the widget: a widget view
 * with a blur modifier renders unreliably (it either ignores the effect or paints over its
 * siblings), while a plain bitmap always draws.
 */
export function artworkBlurPath(): string {
  return FileManager.appGroupDocumentsDirectory + "/" + ARTWORK_BLUR_FILE_NAME;
}

export function readArtwork(): ArtworkInfo | null {
  const raw = Storage.get<ArtworkInfo>(KEY_ARTWORK, { shared: true });
  if (
    raw == null ||
    typeof raw !== "object" ||
    typeof raw.filePath !== "string"
  )
    return null;
  return raw;
}

export function writeArtwork(info: ArtworkInfo | null): void {
  if (info == null) {
    Storage.remove(KEY_ARTWORK, { shared: true });
    return;
  }
  Storage.set(KEY_ARTWORK, info, { shared: true });
}

/** True when the cached file still exists, so the widget does not render a blank frame. */
export function artworkExists(): boolean {
  try {
    return FileManager.existsSync(artworkPath());
  } catch (error) {
    return false;
  }
}

/** The blurred backdrop is only written together with the cover; guard it the same way. */
export function artworkBlurExists(): boolean {
  try {
    return FileManager.existsSync(artworkBlurPath());
  } catch (error) {
    return false;
  }
}

export type PendingCommand = { action: TransportAction; at: number };

function isTransportAction(value: unknown): value is TransportAction {
  return value === "toggle" || value === "next" || value === "prev";
}

/**
 * Queued widget commands, oldest first. Accepts the legacy single-action shape
 * (`{ action, at }`) so a pending command survives an upgrade.
 */
export function readPendingCommands(): PendingCommand[] {
  const raw = Storage.get<any>(KEY_PENDING_ACTION, { shared: true });
  if (raw == null || typeof raw !== "object") return [];
  const list: any[] = Array.isArray(raw.actions) ? raw.actions : [raw];
  const commands: PendingCommand[] = [];
  for (const item of list) {
    if (!isTransportAction(item?.action)) continue;
    commands.push({
      action: item.action,
      at: Number.isFinite(item?.at) ? Number(item.at) : Date.now(),
    });
  }
  return commands;
}

export function clearPendingCommands(): void {
  Storage.remove(KEY_PENDING_ACTION, { shared: true });
}

/**
 * Remember a command that arrived while the player was not running. Only the last few
 * are kept: they all land on the same page, so a long backlog is meaningless.
 */
export function enqueuePendingCommand(action: TransportAction): void {
  const commands = readPendingCommands();
  commands.push({ action, at: Date.now() });
  Storage.set(
    KEY_PENDING_ACTION,
    { actions: commands.slice(-4) },
    { shared: true },
  );
}

export const DEFAULT_SETTINGS: Settings = {
  url: "",
  keepAwake: true,
  backgroundAudio: true,
  edgeToEdge: true,
};

export function loadSettings(): Settings {
  const raw = Storage.get<Partial<Settings>>(KEY_SETTINGS);
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SETTINGS };
  return {
    url: typeof raw.url === "string" ? raw.url : DEFAULT_SETTINGS.url,
    keepAwake:
      typeof raw.keepAwake === "boolean"
        ? raw.keepAwake
        : DEFAULT_SETTINGS.keepAwake,
    backgroundAudio:
      typeof raw.backgroundAudio === "boolean"
        ? raw.backgroundAudio
        : DEFAULT_SETTINGS.backgroundAudio,
    edgeToEdge:
      typeof raw.edgeToEdge === "boolean"
        ? raw.edgeToEdge
        : DEFAULT_SETTINGS.edgeToEdge,
  };
}

export function saveSettings(settings: Settings): void {
  Storage.set(KEY_SETTINGS, settings);
}

export function readPlayback(): PlaybackState | null {
  return Storage.get<PlaybackState>(KEY_PLAYBACK, { shared: true });
}

export function writePlayback(state: PlaybackState | null): void {
  if (state == null) {
    Storage.remove(KEY_PLAYBACK, { shared: true });
    return;
  }
  Storage.set(KEY_PLAYBACK, state, { shared: true });
}

/** Normalize an untrusted message coming from the page. Returns null when there is no track. */
export function normalizePlayback(raw: any): PlaybackState | null {
  if (!raw || typeof raw !== "object") return null;
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const artist = typeof raw.artist === "string" ? raw.artist.trim() : "";
  if (!title && !artist) return null;
  const duration =
    Number.isFinite(raw.duration) && raw.duration > 0
      ? Number(raw.duration)
      : 0;
  const positionRaw = Number.isFinite(raw.position) ? Number(raw.position) : 0;
  const position =
    duration > 0
      ? Math.min(Math.max(positionRaw, 0), duration)
      : Math.max(positionRaw, 0);
  return {
    title,
    artist,
    album: typeof raw.album === "string" ? raw.album : "",
    artwork: typeof raw.artwork === "string" ? raw.artwork : "",
    playing: raw.playing === true,
    position,
    duration,
    canNext: raw.canNext === true,
    canPrev: raw.canPrev === true,
    at: Number.isFinite(raw.at) ? Number(raw.at) : Date.now(),
  };
}

/** Progress window for ProgressView / TimerIntervalLabel. Null when the track length is unknown. */
export function progressRange(
  state: PlaybackState,
): { from: Date; to: Date } | null {
  if (!(state.duration > 0)) return null;
  const from = new Date(state.at - state.position * 1000);
  return { from, to: new Date(from.getTime() + state.duration * 1000) };
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  return minutes + ":" + (secs < 10 ? "0" + secs : String(secs));
}

export function normalizeUrl(input: string): string | null {
  const text = (input || "").trim();
  if (!text) return null;
  const candidate = /^[a-z]+:\/\//i.test(text) ? text : "https://" + text;
  return /^https?:\/\/[^\s]+$/i.test(candidate) ? candidate : null;
}

/**
 * Injected at documentStart. Collects the media element state plus whatever
 * Media Session metadata the page publishes and posts it to the native side.
 * Split into a full-screen prelude and the media sampler; the prelude is always
 * injected because it only adds viewport-fit and safe-area variables, which are
 * harmless when the native view already sits inside the safe area.
 */
export const BRIDGE_FULLSCREEN = String.raw`
  // 全屏：让页面铺满整块屏幕，包括刘海与底部 Home 指示条所在的区域。
  // WKWebView 只有在 viewport 带 viewport-fit=cover 时才不会把布局视口缩到安全区内。
  function applyViewportFit() {
    try {
      var meta = document.querySelector('meta[name="viewport"]');
      if (!meta) {
        meta = document.createElement("meta");
        meta.setAttribute("name", "viewport");
        (document.head || document.documentElement).appendChild(meta);
      }
      var content = meta.getAttribute("content") || "width=device-width, initial-scale=1.0";
      if (content.indexOf("viewport-fit") === -1) {
        meta.setAttribute("content", content + ", viewport-fit=cover");
      }
    } catch (e) {}
  }

  function applyFullBleed() {
    try {
      var style = document.getElementById("folia-full-bleed");
      if (!style) {
        style = document.createElement("style");
        style.id = "folia-full-bleed";
        style.textContent =
          ":root{--folia-safe-top:env(safe-area-inset-top,0px);" +
          "--folia-safe-bottom:env(safe-area-inset-bottom,0px);" +
          "--folia-safe-left:env(safe-area-inset-left,0px);" +
          "--folia-safe-right:env(safe-area-inset-right,0px);}";
        (document.head || document.documentElement).appendChild(style);
      }
    } catch (e) {}
  }

  applyViewportFit();
  applyFullBleed();
  document.addEventListener("DOMContentLoaded", function () {
    applyViewportFit();
    applyFullBleed();
  });
`;

export const BRIDGE_MEDIA = String.raw`
  var lastKey = "";
  var lastPost = 0;

  try {
    var originalPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      window.__foliaMedia = this;
      return originalPlay.apply(this, arguments);
    };
  } catch (e) {}

  document.addEventListener("play", function (event) {
    var el = event && event.target;
    if (el && el.tagName && (el.tagName === "AUDIO" || el.tagName === "VIDEO")) {
      window.__foliaMedia = el;
    }
  }, true);

  function hasSource(el) {
    if (!el) return false;
    return !!(el.currentSrc || el.src || el.querySelector("source"));
  }

  function pickMedia() {
    var tracked = window.__foliaMedia;
    if (tracked && hasSource(tracked)) return tracked;
    var list = document.querySelectorAll("audio,video");
    var best = null;
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (!hasSource(el)) continue;
      if (!best) best = el;
      if (!el.paused && !el.ended) return el;
    }
    return best;
  }

  function readMetadata() {
    var meta = null;
    try {
      meta = navigator.mediaSession && navigator.mediaSession.metadata;
    } catch (e) {}
    var title = meta && meta.title ? String(meta.title) : "";
    var artist = meta && meta.artist ? String(meta.artist) : "";
    var album = meta && meta.album ? String(meta.album) : "";
    var artwork = "";
    try {
      var list = meta && meta.artwork;
      if (list && list.length) artwork = list[list.length - 1].src || "";
    } catch (e) {}
    if (!title && typeof document.title === "string") {
      title = document.title.replace(/^[\u25b6\u23f8]\s*/, "");
    }
    return { title: title, artist: artist, album: album, artwork: artwork };
  }

  function sample() {
    var el = pickMedia();
    if (!el) return;
    var meta = readMetadata();
    if (!meta.title && !meta.artist) return;

    var playing = !el.paused && !el.ended;
    // WebKit decides which system buttons exist from the media session's own state. Without
    // this the page's nexttrack / previoustrack handlers are registered but never surfaced.
    try {
      if (navigator.mediaSession) {
        navigator.mediaSession.playbackState = playing ? "playing" : "paused";
      }
    } catch (e) {}
    var payload = {
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      artwork: meta.artwork,
      playing: playing,
      position: Number(el.currentTime) || 0,
      duration: isFinite(el.duration) ? Number(el.duration) : 0,
      // The page registers nexttrack / previoustrack itself; we no longer intercept
      // setActionHandler, so just report that the widget may offer the skip buttons.
      canNext: true,
      canPrev: true,
      at: Date.now()
    };

    // Include the queue capability in the key: when the page (un)registers its handlers
    // the widget has to add or drop the skip buttons even if the track did not change.
    var key =
      payload.title + "|" + payload.artist + "|" + (playing ? "1" : "0") +
      (payload.canNext ? "|n" : "") + (payload.canPrev ? "|p" : "");
    var now = Date.now();
    if (key === lastKey && now - lastPost < 5000) return;
    lastKey = key;
    lastPost = now;

    try {
      window.webkit.messageHandlers.foliaState.postMessage(payload);
    } catch (e) {}
  }

  setInterval(sample, 1000);

  var events = ["play", "pause", "ended", "loadedmetadata", "durationchange", "seeked", "playing"];
  for (var i = 0; i < events.length; i++) {
    document.addEventListener(events[i], sample, true);
  }

  setTimeout(sample, 400);
`;

/**
 * Skip previous / next. The page owns the queue, so the only honest way to move it is to
 * invoke the handler the page itself registered on `navigator.mediaSession`.
 * `setActionHandler` is wrapped before any page script runs, so every handler the app
 * installs later is recorded here and can be replayed from the widget or the island.
 */
export const BRIDGE_TRANSPORT = String.raw`
  // NOTE: navigator.mediaSession.setActionHandler is deliberately NOT wrapped here.
  // Shadowing it with a JS function may stop WebKit from turning the page's
  // nexttrack / previoustrack handlers into system remote-command targets, which is the
  // only thing that makes those buttons tappable on the lock screen.

  function clickControl(pattern) {
    var nodes = document.querySelectorAll("button,[role='button'],a");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var label = (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").trim();
      if (!label) continue;
      if (pattern.test(label)) {
        try {
          el.click();
          return true;
        } catch (e) {}
      }
    }
    return false;
  }

  /** Called from native: play or pause the active media element. */
  window.__foliaSetPlaying = function (playing) {
    var el = pickMedia();
    if (!el) return "none";
    try {
      if (playing) {
        var started = el.play();
        // Never await: playback may need to leave the page before it settles.
        if (started && typeof started.catch === "function") started.catch(function () {});
        return "playing";
      }
      el.pause();
      return "paused";
    } catch (e) {
      return "error";
    }
  };

  window.__foliaToggle = function () {
    var el = pickMedia();
    if (!el) return "none";
    return window.__foliaSetPlaying(el.paused);
  };

  /** Called from native: seek to an absolute position (lock-screen scrubber). */
  window.__foliaSeek = function (seconds) {
    var el = pickMedia();
    if (!el) return "none";
    var duration = isFinite(el.duration) ? Number(el.duration) : 0;
    var target = Number(seconds);
    if (!isFinite(target)) return "invalid";
    if (target < 0) target = 0;
    if (duration > 0 && target > duration) target = duration;
    try {
      el.currentTime = target;
      return "seeked";
    } catch (e) {
      return "error";
    }
  };

  /** Called from native: returns how the request was served, for logging. */
  window.__foliaSkip = function (direction) {
    var isNext = direction !== "prev";

    // No captured handler any more: emulate a media key, which WebKit maps onto the
    // session's own nexttrack / previoustrack handler.
    try {
      var key = isNext ? "MediaTrackNext" : "MediaTrackPrevious";
      var target = document.activeElement || document.body || document.documentElement;
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: key,
          code: key,
          keyCode: isNext ? 176 : 177,
          which: isNext ? 176 : 177,
          bubbles: true,
          cancelable: true,
        }),
      );
    } catch (e) {}

    if (clickControl(isNext ? /下一|next|skip.*forward/i : /上一|prev|skip.*back/i)) return "click";
    return "none";
  };
`;

/**
 * The complete documentStart script: full-screen prelude + media sampler.
 * The sampler is always installed because the widget and Live Activity depend on it.
 */
export function bridgeScript(): string {
  return (
    "(function () {\n" +
    "  if (window.__foliaNativeBridge) return;\n" +
    "  window.__foliaNativeBridge = true;\n" +
    BRIDGE_FULLSCREEN +
    BRIDGE_TRANSPORT +
    BRIDGE_MEDIA +
    "})();\n"
  );
}
