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
      // Fixed scale: pinch / double-tap must never enlarge the embedded app UI.
      meta.setAttribute(
        "content",
        "width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover"
      );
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

  // WebKit-only pinch gestures, double-tap zoom and multi-touch zoom must never resize the
  // embedded UI. Single-finger pan, taps, form fields and range sliders stay fully functional:
  // only gestures with 2+ touches are cancelled, and CSS manipulation keeps tap/pan/scroll.
  function blockZoom(event) {
    try { if (event.cancelable) event.preventDefault(); } catch (e) {}
  }

  function installZoomGuard() {
    var gestures = ["gesturestart", "gesturechange", "gestureend", "dblclick"];
    for (var i = 0; i < gestures.length; i++) {
      document.addEventListener(gestures[i], blockZoom, { passive: false });
    }
    document.addEventListener("touchstart", function (event) {
      if (event.touches && event.touches.length > 1) blockZoom(event);
    }, { passive: false });
    document.addEventListener("touchmove", function (event) {
      if (event.touches && event.touches.length > 1) blockZoom(event);
    }, { passive: false });
    var guard = document.getElementById("folia-zoom-guard");
    if (!guard) {
      guard = document.createElement("style");
      guard.id = "folia-zoom-guard";
      // manipulation keeps panning / taps / input but removes double-tap zoom.
      guard.textContent = "html,body{touch-action:manipulation;}";
      (document.head || document.documentElement).appendChild(guard);
    }
  }

  applyViewportFit();
  applyFullBleed();
  installZoomGuard();
  document.addEventListener("DOMContentLoaded", function () {
    applyViewportFit();
    applyFullBleed();
    installZoomGuard();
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

  function forcePlaybackAudioSession() {
    try {
      var nav = navigator;
      if (nav.audioSession && nav.audioSession.type !== 'playback') {
        nav.audioSession.type = 'playback';
      }
    } catch (e) {}
  }

  function sample() {
    // Native-audio route: AVPlayer is the only engine and Scripting's MediaPlayer owns
    // the lock-screen / Dynamic Island panel. A live WKWebView playback audio session
    // plus mediaSession.playbackState makes iOS hand that panel to WebKit instead, so
    // the native nowPlayingInfo write is silently ignored. Stay completely out of the way.
    if (window.__foliaNativeMode === true) return;
    // WebKit picks music vs video from the page's audio session type. Folia sets it
    // once during analyser setup; keep asserting it in case the page resets it.
    forcePlaybackAudioSession();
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
  // NOTE: navigator.mediaSession.setActionHandler is deliberately NOT wrapped.
  // WebKit only turns the page's own handlers into system lock-screen command targets
  // when they are registered directly; shadowing the method breaks that mapping.

  function clickControl(pattern) {
    // Icon-only controls often hide the label on a child <title>/<span>, and players do use
    // plain clickable divs. Match those too instead of only <button>/<a>.
    var nodes = document.querySelectorAll("button,[role='button'],a,[onclick],div[tabindex],span[tabindex]");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var label = (
        el.getAttribute("aria-label") ||
        el.getAttribute("title") ||
        el.getAttribute("alt") ||
        el.innerText ||
        el.textContent ||
        ""
      ).trim();
      if (!label && el.querySelector) {
        var child = el.querySelector("title,[aria-label],[title]");
        if (child != null) {
          label = (child.textContent || child.getAttribute("aria-label") || child.getAttribute("title") || "").trim();
        }
      }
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

  /** Called from native: click the page's labelled skip control. */
  window.__foliaSkip = function (direction) {
    var isNext = direction !== "prev";
    // Never synthesise a media key here — untrusted events reach WebKit's native
    // command path and can crash the app. DOM clicks stay inside the page.
    var nextPattern = /下一|下首|next|skip[\s_-]*forward|forward|快进/i;
    var prevPattern = /上一|上首|prev|previous|skip[\s_-]*back|backward|快退/i;
    return clickControl(isNext ? nextPattern : prevPattern) ? "click" : "none";
  };
`;

/**
 * iOS / WKWebView maps Media Session track handlers to lock-screen prev/next buttons ONLY
 * when the handlers are registered after playback actually begins. Folia registers its four
 * handlers at React mount (page load), which is too early — so iOS falls back to the
 * video-style ±10s seek buttons.
 *
 * Fix: on the first genuine `playing` event, register the handlers again with the real
 * (unwrapped) setActionHandler. This deliberately does NOT wrap or shadow the method —
 * shadowing it is what previously broke WebKit's command-target mapping (grey buttons).
 * Handler bodies reuse the DOM-click / play helpers, so skipping stays inside the page and
 * never reaches WebKit's native media-key path (which used to crash the app).
 */
export const BRIDGE_SESSION = String.raw`
  (function () {
    if (window.__foliaSessionScriptInstalled) return;
    window.__foliaSessionScriptInstalled = true;
    window.__foliaSessionArmed = 'pending';

    function armTrackCommands() {
      // On the native-audio route Scripting's MediaPlayer.commandHandler owns the
      // lock-screen buttons. Registering WebKit's media-session handlers here makes iOS
      // treat WKWebView as the now-playing owner and steals the panel from the native engine.
      if (window.__foliaNativeMode === true) {
        window.__foliaSessionArmed = 'skipped-native-route';
        return true;
      }
      if (window.__foliaSessionArmed === 'armed') return true;
      var ms = navigator.mediaSession;
      if (!ms || typeof ms.setActionHandler !== 'function') return false;
      try {
        ms.setActionHandler('play', function () {
          return window.__foliaSetPlaying ? window.__foliaSetPlaying(true) : undefined;
        });
        ms.setActionHandler('pause', function () {
          return window.__foliaSetPlaying ? window.__foliaSetPlaying(false) : undefined;
        });
        ms.setActionHandler('previoustrack', function () {
          return window.__foliaSkip ? window.__foliaSkip('prev') : undefined;
        });
        ms.setActionHandler('nexttrack', function () {
          return window.__foliaSkip ? window.__foliaSkip('next') : undefined;
        });
        window.__foliaSessionArmed = 'armed';
        return true;
      } catch (e) {
        window.__foliaSessionArmed = 'error:' + String(e && e.message ? e.message : e);
        return false;
      }
    }

    // First genuine playback is the moment iOS is listening for track handlers.
    document.addEventListener('playing', function () { armTrackCommands(); }, true);

    // The element may already be playing when the bridge installs (reload with restored
    // playback); catch that case without looping forever.
    var tries = 0;
    var poll = setInterval(function () {
      var el = window.__foliaMedia;
      if (el && !el.paused && !el.ended) armTrackCommands();
      if (++tries >= 30) clearInterval(poll);
    }, 1000);
  })();
`;

/**
 * Native playback route (opt-in). The page posts commands through `foliaNative`; native pushes
 * state back by calling `window.__foliaNativeState(payload)`. A listener list lets the Folia
 * bundle subscribe without relying on global function replacement.
 */
export const BRIDGE_NATIVE = String.raw`
  // The host bakes the native-route flag into the page URL (?__foliaNative=1). Reading it
  // here at documentStart - before the app bundle runs - removes the race where React's
  // audio bridge mounted while the flag was still false (loadFinish flips it later), which
  // left the native engine activated but never handed the current track: no Now Playing,
  // no progress clock, no visualizer. A same-document evaluateJavaScript assignment made
  // with applyNativeMode() is honoured too, so runtime toggles stay immediate.
  window.__foliaNativeMode =
    /(?:^|[?&])__foliaNative=1(?:&|$)/.test((location && location.search) || '') ||
    window.__foliaNativeMode === true;
  window.__foliaNativeStateListeners = [];
  window.__foliaNativeState = function (payload) {
    var list = window.__foliaNativeStateListeners || [];
    for (var i = 0; i < list.length; i++) {
      try { list[i](payload); } catch (e) {}
    }
  };
  window.__foliaNativeOnState = function (listener) {
    if (typeof listener !== 'function') return function () {};
    var list = window.__foliaNativeStateListeners || (window.__foliaNativeStateListeners = []);
    list.push(listener);
    return function () {
      var at = list.indexOf(listener);
      if (at >= 0) list.splice(at, 1);
    };
  };
  window.__foliaNativeCommand = function (command) {
    try {
      window.webkit.messageHandlers.foliaNative.postMessage(command);
      return true;
    } catch (e) {
      return false;
    }
  };
  // Zero-protocol mirror: the app owns the REAL Navidrome/Lemon config in its own settings. The
  // page receives only a virtual Subsonic endpoint served by the app itself (same origin) plus a
  // meaningless account. On the native route every Subsonic call lands on
  // <origin>/api/mirror/rest/*, which the app resolves against the currently selected backend —
  // Navidrome relay or Lemon translation. Clearing web storage therefore never loses the
  // connection, and the page never learns a real server address or credential. Outside the native
  // route we inject nothing, so a plain browser build keeps using its own localStorage config.
  window.__foliaNativeNavidrome = null;
  try {
    var isNativeRoute = /(?:^|[?&])__foliaNative=1(?:&|$)/.test((location && location.search) || '');
    if (isNativeRoute) {
      window.__foliaNativeNavidrome = {
        serverUrl: location.origin + '/api/mirror',
        username: '__folia_mirror__',
        passwordHash: '__folia_mirror__'
      };
    }
  } catch (e) {}
`;

/**
 * Page-view bridge. Folia's own navigation state lives in `history.state.view`
 * (`home` / `player` / `lattice`). NativeControls needs to know when the WebView is showing
 * the player/lyrics page so its play.house button can become a back-home button. The page
 * reports changes over the existing native channel; `__foliaGoHome` mirrors the page's
 * `navigateBackFromPlayer` behaviour (history.back when the player was pushed, otherwise a
 * synthetic home state for the popstate listener).
 */
export const BRIDGE_PAGE_VIEW = String.raw`
  (function () {
    if (window.__foliaPageViewInstalled) return;
    window.__foliaPageViewInstalled = true;
    var lastView = null;

    function readView() {
      var view = '';
      try {
        var state = window.history.state;
        if (state && typeof state.view === 'string') view = state.view;
      } catch (e) {}
      if (view !== 'player' && view !== 'lattice') {
        var hash = '';
        try { hash = window.location.hash || ''; } catch (e) {}
        view = hash === '#player' ? 'player' : hash === '#lattice' ? 'lattice' : 'home';
      }
      return view;
    }

    function reportPageView() {
      var view = readView();
      window.__foliaPageView = view;
      if (view === lastView) return;
      var sent = false;
      try {
        sent = window.__foliaNativeCommand &&
          window.__foliaNativeCommand({ cmd: 'pageView', view: view }) === true;
      } catch (e) {}
      if (sent) lastView = view;
    }

    function wrapHistory(name) {
      try {
        var original = window.history[name];
        if (typeof original !== 'function' || original.__foliaWrapped) return;
        var wrapped = function () {
          var result = original.apply(this, arguments);
          reportPageView();
          return result;
        };
        wrapped.__foliaWrapped = true;
        window.history[name] = wrapped;
      } catch (e) {}
    }

    window.__foliaGoHome = function () {
      try {
        var state = window.history.state;
        if (state && state.view === 'player' &&
            typeof state.appHistoryIndex === 'number' && state.appHistoryIndex > 0) {
          window.history.back();
          return true;
        }
        var next = {
          view: 'home',
          search: null,
          collection: null,
          appHistoryIndex: 0,
          appHistorySession: (state && state.appHistorySession) || ''
        };
        try {
          window.history.replaceState(
            next,
            '',
            window.location.pathname + window.location.search
          );
        } catch (e) {}
        var event = null;
        try {
          event = new PopStateEvent('popstate', { state: next });
        } catch (e) {
          try {
            event = document.createEvent('Event');
            event.initEvent('popstate', false, false);
            try { Object.defineProperty(event, 'state', { value: next }); } catch (e2) {}
          } catch (e2) {}
        }
        if (event) window.dispatchEvent(event);
        reportPageView();
        return true;
      } catch (e) {
        return false;
      }
    };

    wrapHistory('pushState');
    wrapHistory('replaceState');
    window.addEventListener('popstate', reportPageView);
    window.addEventListener('hashchange', reportPageView);
    reportPageView();
    setInterval(reportPageView, 300);
  })();
`;

/**
 * Cache-management bridge (native settings sheet -> page cache service).
 *
 * The web build owns the actual cache bytes (IndexedDB + cover assets), so the native cache UI
 * drives those same service functions instead of keeping a second copy. `evaluateJavaScript`
 * cannot return values in this Scripting build, so results travel back over the existing
 * `foliaNative` message channel: native evaluates `window.__foliaCacheBridge.request(op, payload)`,
 * the Folia bundle's registered `window.__foliaCacheHandler` performs the operation and answers
 * through `__foliaNativeCommand({ cmd: '__cacheResult', op, ...usage })`.
 */
export const BRIDGE_CACHE = String.raw`
  window.__foliaCacheBridge = {
    request: function (op, payload) {
      var handler = window.__foliaCacheHandler;
      if (typeof handler !== 'function') {
        try {
          window.__foliaNativeCommand({ cmd: '__cacheResult', op: op, ok: false, error: 'handler-not-ready' });
        } catch (e) {}
        return 'no-handler';
      }
      try {
        handler(op, payload || {});
        return 'ok';
      } catch (e) {
        try {
          window.__foliaNativeCommand({ cmd: '__cacheResult', op: op, ok: false, error: String(e) });
        } catch (e2) {}
        return 'error';
      }
    }
  };
`;

/** The complete documentStart script: full-screen prelude + transport + media sampler + session. */
/** Web UI façade for App-owned online source plugins (LX / CeruMusic / MusicFree / BakaMusic). */
const BRIDGE_ONLINE_SOURCES = `
  if (!window.__foliaOnlineSources) {
    window.__foliaOnlineSources = {
      async list() {
        const r = await fetch('/api/online-sources?action=list', { cache: 'no-store' });
        return r.ok ? r.json() : { sources: [], descriptors: [] };
      },
      async search(keyword, options) {
        const o = options || {};
        const q = new URLSearchParams({ action: 'search', keyword: String(keyword || ''), page: String(o.page || 1), limit: String(o.limit || 30) });
        if (o.sourceId) q.set('sourceId', String(o.sourceId));
        if (o.sourceKey) q.set('sourceKey', String(o.sourceKey));
        const r = await fetch('/api/online-sources?' + q.toString(), { cache: 'no-store' });
        return r.ok ? r.json() : { list: [], allPage: 1, total: 0 };
      },
      async request(action, sourceId, info, sourceKey) {
        const r = await fetch('/api/online-sources?action=request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, sourceId, info, sourceKey })
        });
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || 'online source request failed');
        return data;
      },
      async resolveUrl(sourceId, info, sourceKey) {
        const data = await this.request('musicUrl', sourceId, info, sourceKey);
        return data.url;
      }
    };
  }
`;

/** The complete documentStart script: full-screen prelude + transport + media sampler + session. */
export function bridgeScript(): string {
  return (
    "(function () {\n" +
    "  if (window.__foliaNativeBridge) return;\n" +
    "  window.__foliaNativeBridge = true;\n" +
    BRIDGE_FULLSCREEN +
    BRIDGE_TRANSPORT +
    BRIDGE_MEDIA +
    BRIDGE_SESSION +
    BRIDGE_NATIVE +
    BRIDGE_PAGE_VIEW +
    BRIDGE_CACHE +
    BRIDGE_ONLINE_SOURCES +
    "})();\n"
  )
}
