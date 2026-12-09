/**
 * JavaScript injected into the page at `documentStart`.
 *
 * Three independent pieces, kept as strings because the page runs in WKWebView:
 * - BRIDGE_FULLSCREEN: viewport-fit and safe-area CSS variables
 * - BRIDGE_TRANSPORT: native-callable play/pause/skip/seek helpers
 * - BRIDGE_MEDIA: media-element sampling posted back through `foliaState`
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
 * emulate the media key and let WebKit invoke the page's own media-session handler.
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

/** The complete documentStart script: full-screen prelude + transport + media sampler. */
export function bridgeScript(): string {
  return (
    "(function () {\n" +
    "  if (window.__foliaNativeBridge) return;\n" +
    "  window.__foliaNativeBridge = true;\n" +
    BRIDGE_FULLSCREEN +
    BRIDGE_TRANSPORT +
    BRIDGE_MEDIA +
    "})();\n"
  )
}
