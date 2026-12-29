/**
 * Native music control bar — the app-side replacement for Folia's Web capsule.
 *
 * Two shapes, one ownership rule (the app is the single source of truth):
 *
 *   - RESTING  : a 120px block on the screen's bottom-right. A spinning album
 *                disc wrapped by a ring progress bar (3px gutter, 3px stroke).
 *                Tap to expand — smallest possible footprint so it never eats
 *                the screen.
 *   - EXPANDED : the full transport row (prev / title / next, time + scrubber,
 *                cover meta, play mode, lyrics, play).
 *
 *   - READ  : the AVPlayer snapshot via `subscribeNativePlayback`. The cover is
 *             painted ONLY when the cached artwork's URL matches `state.artwork`
 *             — that match is exactly what stops the previous track's cover from
 *             lingering after a track change.
 *   - WRITE : only app-owned commands — transportNativeToggle / transportNativeQueue /
 *             seekNative / cyclePlayMode. The page is never asked to play or seek.
 *   - Lyrics: the one intentional Web command — `openLyricsPanel()`.
 */
import {
  Button,
  Circle,
  GeometryReader,
  HStack,
  Image,
  Spacer,
  Text,
  VStack,
  ZStack,
  useEffect,
  useRef,
  useState,
} from "scripting";
import { artworkExists, artworkPath, loadSettings, readArtwork } from "../shared/storage";
import { FALLBACK_ACCENT } from "../theme";
import type { PlaybackState } from "../shared/types";
import { presentLyricMatch } from "./LyricMatchView";
import { getCurrentLemonTrack } from "./lemonQueue";
import { onlineLyricPlugins } from "./onlineSourceLyric";
import {
  cyclePlayMode,
  getPlayMode,
  getNativePageView,
  openLyricsPanel,
  returnHomeFromLyricsPanel,
  seekNative,
  subscribeActivity,
  subscribeNativePlayback,
  subscribeNativePageView,
  transportNativeQueue,
  transportNativeToggle,
  type NativePageView,
  type PlayMode,
} from "./nativePlayer";

const EMPTY: PlaybackState = {
  title: "",
  artist: "",
  album: "",
  artwork: "",
  playing: false,
  position: 0,
  duration: 0,
  at: 0,
};

// --- resting / expanded geometry --------------------------------------------
// Two explicit shapes, no "whatever fits" sizing:
//   RESTING  : width 120, height 60
//   EXPANDED : width infinity, height 120
// maxWidth / maxHeight are treated as hard constraints equivalent to width /
// height, so each state gets exactly the value above.
const MAX_WIDTH = 650;
const RESTING_WIDTH = 120;
const RESTING_HEIGHT = 60;
const EXPANDED_HEIGHT = 120;
// Ring is sized to the 60px resting height (3px top/bottom inset). The 3px
// stroke sits 3px outside the disc: stroke path diameter 51, disc 45.
const RING_BOX = 40;
const ART_SIZE = 40;
const RING_LINE = 3;
// One full revolution of the disc, in seconds.
const DISC_SPIN_SECONDS = ART_SIZE / 2;

const formatTime = (time: number): string => {
  if (!Number.isFinite(time) || time < 0) return "00:00";
  const total = Math.floor(time);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
};

const playModeSymbol = (mode: PlayMode): string => {
  if (mode === "shuffle") return "shuffle";
  if (mode === "repeatOne") return "repeat.1";
  return "repeat";
};

const playModeLabel = (mode: PlayMode): string => {
  if (mode === "shuffle") return "随机播放";
  if (mode === "repeatOne") return "单曲循环";
  return "顺序播放";
};

/** Round glass icon button in the same Folia language as the queue header and floating chrome. */
function BarIconButton(props: {
  systemName: string;
  label: string;
  size?: number;
  active?: boolean;
  action: () => void;
}) {
  const size = props.size ?? 36;
  return (
    <Button
      action={props.action}
      buttonStyle="plain"
      accessibilityLabel={props.label}
    >
      <ZStack
        frame={{ width: size, height: size }}
        background={{
          style: props.active
            ? "rgba(255,255,255,0.20)"
            : "rgba(255,255,255,0.10)",
          shape: "circle",
        }}
      >
        <Image
          systemName={props.systemName}
          foregroundStyle={props.active ? "tintColor" : "white"}
          font="footnote"
        />
      </ZStack>
    </Button>
  );
}

/**
 * Self-drawn linear progress bar (expanded row). Tap anywhere to seek; drag to
 * scrub. `draft` is the in-progress seek value while the finger is down.
 */
function ProgressTrack(props: {
  value: number;
  duration: number;
  tint: string;
  compact: boolean;
  onDraft: (seconds: number | null) => void;
  onCommit: (seconds: number) => void;
}) {
  const duration = props.duration;
  const value = Math.max(0, Math.min(props.value, duration > 0 ? duration : 0));
  const fraction = duration > 0 ? value / duration : 0;
  const activeTouch = useRef<string | null>(null);
  // Commit the exact seconds shown on the last draft frame so what the user sees
  // and what AVPlayer seeks to stay identical.
  const draftRef = useRef<number | null>(null);

  const seekFromX = (x: number, width: number) => {
    if (width <= 0 || duration <= 0) return;
    const ratio = Math.max(0, Math.min(1, x / width));
    const seconds = ratio * duration;
    draftRef.current = seconds;
    props.onDraft(seconds);
  };

  return (
    <GeometryReader>
      {(proxy) => {
        const width = proxy.size.width;
        const trackH = props.compact ? 3 : 6;

        return (
          <ZStack
            frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
            onTouchGesture={{
              onEvent: (event) => {
                if (duration <= 0) return;
                if (event.phase === "began" || event.phase === "moved") {
                  if (
                    activeTouch.current == null ||
                    event.touchId === activeTouch.current
                  ) {
                    activeTouch.current = event.touchId;
                    seekFromX(event.location.x, width);
                  }
                } else if (event.phase === "ended") {
                  if (event.touchId === activeTouch.current) {
                    const fallback =
                      Math.max(0, Math.min(1, event.location.x / width)) *
                      duration;
                    const seconds = draftRef.current ?? fallback;
                    draftRef.current = null;
                    activeTouch.current = null;
                    props.onCommit(seconds);
                  }
                } else if (event.phase === "cancelled") {
                  if (event.touchId === activeTouch.current) {
                    draftRef.current = null;
                    activeTouch.current = null;
                    props.onDraft(null);
                  }
                }
              },
            }}
          >
            {/* fill — width scales with the fraction; capsule keeps the rounded edge */}
            <HStack
              frame={{
                height: trackH,
                maxWidth: "infinity",
                alignment: "leading",
              }}
              background={{ style: "rgba(255,255,255,0.1)", shape: "capsule" }}
            >
              <ZStack
                frame={{ width: Math.max(0, width * fraction), height: trackH }}
                background={{ style: props.tint, shape: "capsule" } as any}
              />
              <Spacer />
            </HStack>
            {/* thumb — translated to the fill edge; colour matches Web's primaryColor */}
          </ZStack>
        );
      }}
    </GeometryReader>
  );
}

/**
 * Ring progress wrapped around the album disc. Starts at 12 o'clock and runs
 * clockwise. Tap / drag anywhere on the ring to seek — the touch angle maps
 * straight to a fraction of the track.
 */
function RingProgress(props: {
  value: number;
  duration: number;
  tint: string;
  onDraft: (seconds: number | null) => void;
  onCommit: (seconds: number) => void;
}) {
  const duration = props.duration;
  const value = Math.max(0, Math.min(props.value, duration > 0 ? duration : 0));
  const fraction = duration > 0 ? value / duration : 0;
  const activeTouch = useRef<string | null>(null);
  const draftRef = useRef<number | null>(null);
  const half = RING_BOX / 2;

  const ratioFromPoint = (x: number, y: number): number => {
    const dx = x - half;
    const dy = y - half;
    // atan2 -> angle from the +x axis; shift so 12 o'clock reads as 0, then map
    // clockwise into [0, 1).
    const angle =
      (Math.atan2(dy, dx) + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2);
    return angle / (Math.PI * 2);
  };

  return (
    <ZStack
      frame={{ width: RING_BOX, height: RING_BOX }}
      onTouchGesture={{
        onEvent: (event) => {
          if (duration <= 0) return;
          if (event.phase === "began" || event.phase === "moved") {
            if (
              activeTouch.current == null ||
              event.touchId === activeTouch.current
            ) {
              activeTouch.current = event.touchId;
              const seconds =
                ratioFromPoint(event.location.x, event.location.y) * duration;
              draftRef.current = seconds;
              props.onDraft(seconds);
            }
          } else if (event.phase === "ended") {
            if (event.touchId === activeTouch.current) {
              const seconds =
                draftRef.current ??
                ratioFromPoint(event.location.x, event.location.y) * duration;
              draftRef.current = null;
              activeTouch.current = null;
              props.onCommit(seconds);
            }
          } else if (event.phase === "cancelled") {
            if (event.touchId === activeTouch.current) {
              draftRef.current = null;
              activeTouch.current = null;
              props.onDraft(null);
            }
          }
        },
      }}
    >
      {/* track ring: 3px, sits 3px outside the disc */}
      <Circle
        stroke={{
          shapeStyle: "rgba(255,255,255,0.14)",
          strokeStyle: { lineWidth: RING_LINE, lineCap: "round" },
        }}
      />
      {/* progress arc, drawn from 12 o'clock */}
      <Circle
        trim={{ from: 0, to: Math.max(0, Math.min(1, fraction)) }}
        rotationEffect={-90}
        stroke={
          {
            shapeStyle: props.tint,
            strokeStyle: { lineWidth: RING_LINE, lineCap: "round" },
          } as any
        }
      />
    </ZStack>
  );
}

/**
 * The control bar. Mounted as a floating overlay at the bottom of PlayerSurface.
 * Resting is a 120px block on the right; expanding cross-fades/scales into the
 * full transport row.
 */
export function NativeControls() {
  const [state, setState] = useState<PlaybackState>(EMPTY);
  const [mode, setMode] = useState<PlayMode>(() => getPlayMode());
  const [pageView, setPageView] = useState<NativePageView>(() =>
    getNativePageView(),
  );
  const [expanded, setExpanded] = useState(false);
  // Width and height animate in sequence — width→height on expand, height→width on
  // collapse — each in its own `withAnimation` transaction (see setBarExpanded).
  const [heightExpanded, setHeightExpanded] = useState(false);
  const [draft, setDraft] = useState<number | null>(null);
  // After a seek, hold the target until the app writes it back — otherwise the
  // fill snaps back to the stale interpolated position for ~500 ms.
  const [pendingSeek, setPendingSeek] = useState<{
    value: number;
    at: number;
  } | null>(null);
  const [accent, setAccent] = useState<string>(FALLBACK_ACCENT);
  const stateRef = useRef(state);
  stateRef.current = state;
  const tint = accent.length > 0 ? accent : FALLBACK_ACCENT;
  const onLyricsPage = pageView === "player";
  // The lyric-match sheet serves Lemon and installed online source plugins. The bar never reads
  // settings on its own, so the persisted library type is sampled once on mount.
  const [lemonLibrary, setLemonLibrary] = useState(false);

  useEffect(() => {
    try {
      const libraryType = loadSettings().musicLibraryType;
      console.log("Folia native controls: library type=" + libraryType);
      setLemonLibrary(libraryType === "lemon");
    } catch (error) {
      console.log("Folia native controls: settings read failed " + String(error));
    }
  }, []);

  // The queue is the runtime truth: a Lemon track playing means the Lemon backend is live even
  // when the settings read above failed, so the entry is shown from either signal.
  const showLyricMatch = lemonLibrary || getCurrentLemonTrack() != null || onlineLyricPlugins().length > 0;

  // Cover identity: only trust the cached artwork when it belongs to the current
  // track. `readArtwork().url` is the remote URL the cache was built from — if it
  // does not equal `state.artwork`, the cache still holds the PREVIOUS track.
  const coverInfo = readArtwork();
  const coverMatches =
    coverInfo != null &&
    state.artwork.length > 0 &&
    coverInfo.url === state.artwork &&
    artworkExists();
  const coverPath = artworkPath();
  const showCover = coverMatches;
  // Key the cover by the track's own artwork URL so a track change remounts the
  // Image even though the file path is unchanged.
  const coverKey = `cover-${state.artwork}`;

  // Subscribe to the app-owned playback snapshot (the single source of truth).
  // Clear a pending seek only once the app's snapshot has actually reached it.
  useEffect(
    () =>
      subscribeNativePlayback((next) => {
        setState(next);
        setPendingSeek((p) => {
          if (p == null) return null;
          // at must be later than the seek AND position must have arrived near the
          // target. Absolute difference matters: seekTo() emits immediately, but
          // AVPlayer.currentTime can still be the OLD value for a frame — and for a
          // backward scrub that old value is LARGER than the target, so a one-sided
          // "position >= target" test would wrongly release the pending value.
          if (next.at >= p.at && Math.abs(next.position - p.value) < 5)
            return null;
          return p;
        });
      }),
    [],
  );

  useEffect(() => subscribeNativePageView(setPageView), []);

  // Interpolate position between snapshots while playing so the fill keeps moving.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      const s = stateRef.current;
      if (s.playing && s.duration > 0) setTick((n) => n + 1);
    }, 250);
    return () => clearInterval(timer);
  }, []);

  // Accent follows the CURRENT track's cover, never the cached one from before.
  useEffect(() => {
    if (coverMatches) setAccent(coverInfo!.color);
    else setAccent(FALLBACK_ACCENT);
  }, [state.artwork, coverMatches]);

  const displayPosition = (() => {
    if (draft != null) return draft;
    if (pendingSeek != null) return pendingSeek.value;
    const s = state;
    if (!s.playing || s.duration <= 0 || s.at <= 0) return s.position;
    const elapsed = (Date.now() - s.at) / 1000;
    return Math.min(s.duration, Math.max(0, s.position + Math.max(0, elapsed)));
  })();

  // Every internal control sits under a container tap that toggles the capsule.
  // Scripting has no stopPropagation for Button / onTouchGesture, so record the
  // last internal interaction and ignore the container tap that follows it.
  const lastControlAtRef = useRef(0);
  // Expanded auto-collapse: after 5s with no interaction, fall back to the resting 120px
  // block. Every tap/scrub/press on the bar — and any activity inside the WebView (tap,
  // scroll, key) — restarts the timer.
  const autoCollapseRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  // Timer driving the "second" animation leg (height on expand, width on collapse).
  const heightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Monotonic generation: a delayed leg that was queued by a previous toggle must not run
  // after a fast switch. clearHeightTimer bumps it so any in-flight callback self-cancels.
  const phaseGenRef = useRef(0);

  // Explicit animation transactions. The implicit `animation={{ value }}` route
  // was unreliable here: the height used `.delay(0.35)` while `settled` flipped
  // 16ms after `expanded`, re-rendering the subtree and cancelling the delayed
  // transition — which is why expanding jumped while collapsing animated.
  // `withAnimation` wraps each state update in a real transaction so the frame
  // change interpolates in both directions. ORDER:
  //   expand   (next=true):  width first (setExpanded), height 350ms later.
  //   collapse (next=false): height first (setHeightExpanded), width 350ms later.
  // The body swaps immediately with `expanded` in both directions.
  const clearHeightTimer = () => {
    phaseGenRef.current += 1; // invalidate any already-queued delayed leg
    if (heightTimerRef.current) {
      clearTimeout(heightTimerRef.current);
      heightTimerRef.current = null;
    }
  };
  const setBarExpanded = (next: boolean) => {
    clearHeightTimer(); // drop any stale second leg from the previous toggle
    const gen = phaseGenRef.current;
    if (next) {
      // Expand: width leads, height follows one beat later.
      void withAnimation(Animation.easeIn(0.35), () => setExpanded(true));
      heightTimerRef.current = setTimeout(() => {
        heightTimerRef.current = null;
        if (gen !== phaseGenRef.current) return;
        void withAnimation(Animation.easeIn(0.35), () =>
          setHeightExpanded(true),
        );
      }, 350);
    } else {
      // Collapse: reverse the order — height leads, width follows one beat later.
      void withAnimation(Animation.easeOut(0.2), () =>
        setHeightExpanded(false),
      );
      heightTimerRef.current = setTimeout(() => {
        heightTimerRef.current = null;
        if (gen !== phaseGenRef.current) return;
        void withAnimation(Animation.easeOut(0.35), () => setExpanded(false));
      }, 350);
    }
  };
  useEffect(() => clearHeightTimer, []);

  const clearAutoCollapse = () => {
    if (autoCollapseRef.current) {
      clearTimeout(autoCollapseRef.current);
      autoCollapseRef.current = null;
    }
  };
  const armAutoCollapse = () => {
    clearAutoCollapse();
    if (!expandedRef.current) return;
    autoCollapseRef.current = setTimeout(() => setBarExpanded(false), 5000);
  };
  const markControl = () => {
    lastControlAtRef.current = Date.now();
    armAutoCollapse();
  };
  // Page activity (tap / scroll / key inside the WebView) counts as user interaction too.
  useEffect(
    () =>
      subscribeActivity(() => {
        lastControlAtRef.current = Date.now();
        armAutoCollapse();
      }),
    [],
  );
  // Arm on expand; disarm on collapse and on unmount.
  useEffect(() => {
    if (expanded) armAutoCollapse();
    else clearAutoCollapse();
    return clearAutoCollapse;
  }, [expanded]);

  const commitSeek = (seconds: number) => {
    markControl();
    setDraft(null);
    setPendingSeek({ value: seconds, at: Date.now() });
    seekNative(seconds);
  };

  const hasTrack = state.title.length > 0 || state.artist.length > 0;

  const toggleExpanded = () => {
    if (Date.now() - lastControlAtRef.current < 400) return;
    setBarExpanded(!expandedRef.current);
  };

  // The body swaps immediately with `expanded` in both directions (no waiting
  // for the height phase). During the first 350ms of an expand the tall body is
  // clipped by the still-short frame — accepted trade-off for an instant,
  // symmetric content swap. Width still leads and height follows one beat later.
  const showExpandedContent = expanded;

  // Fade/scale the incoming body in on each swap.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    const timer = setTimeout(() => setSettled(true), 16);
    return () => clearTimeout(timer);
  }, [expanded]);

  // ---- Resting: fixed 120x60 block on the right — spinning disc + ring progress ----
  const restingBody = (
    <HStack
      frame={{
        width: RESTING_WIDTH,
        height: RESTING_HEIGHT,
        alignment: "center",
      }}
    >
      <ZStack frame={{ width: RING_BOX, height: RING_BOX }}>
        <RingProgress
          value={displayPosition}
          duration={state.duration}
          tint={tint}
          onDraft={setDraft}
          onCommit={commitSeek}
        />
        {/* the disc: spins while playing. Keyed by the track's artwork URL so a
            track change remounts it and the new cover is never served from the
            previous track's cache. */}
        {showCover ? (
          <Image
            key={coverKey}
            filePath={coverPath}
            resizable
            scaleToFill
            frame={{ width: ART_SIZE, height: ART_SIZE }}
            clipShape="circle"
            clockHandRotationEffect={
              state.playing ? DISC_SPIN_SECONDS : undefined
            }
          />
        ) : (
          <ZStack
            frame={{ width: ART_SIZE, height: ART_SIZE }}
            background={{ style: "rgba(255,255,255,0.10)", shape: "circle" }}
            clockHandRotationEffect={
              state.playing ? DISC_SPIN_SECONDS : undefined
            }
          >
            <Image
              systemName="music.note"
              foregroundStyle="white"
              font="title3"
            />
          </ZStack>
        )}
      </ZStack>
      <Button
        action={() => {
          markControl();
          transportNativeToggle();
        }}
        buttonStyle="plain"
        accessibilityLabel={state.playing ? "暂停" : "播放"}
      >
        <ZStack
          frame={{ width: 40, height: 40 }}
          background={{ style: tint, shape: "circle" } as any}
          shadow={{ color: "rgba(0,0,0,0.3)", radius: 8, y: 2 }}
        >
          <Image
            systemName={state.playing ? "pause.fill" : "play.fill"}
            foregroundStyle="black"
            font="body"
          />
        </ZStack>
      </Button>
    </HStack>
  );

  // ---- Expanded: width infinity, height 120 — title row / time + bar / meta + slots + play ----
  // Spacing and insets are tuned so the row sums to exactly EXPANDED_HEIGHT:
  // 8+4 padding + 2*8 spacing + 24 title + 20 scrubber + 48 bottom = 120.
  const expandedBody = (
    <VStack
      spacing={8}
      padding={{ top: 8, bottom: 4, leading: 4, trailing: 4 }}
    >
      {heightExpanded && (
        <VStack spacing={8}>
          <HStack
            spacing={8}
            frame={{ maxWidth: "infinity" }}
            padding={{ leading: 8, trailing: 8 }}
          >
            <BarIconButton
              systemName="chevron.left"
              label="上一曲"
              size={24}
              action={() => {
                markControl();
                void transportNativeQueue("prev");
              }}
            />
            <Text
              font="subheadline"
              fontWeight="bold"
              foregroundStyle="white"
              lineLimit={1}
              frame={{ minWidth: 0, maxWidth: "infinity", alignment: "center" }}
            >
              {state.title || "No Track"}
            </Text>
            <BarIconButton
              systemName="chevron.right"
              label="下一曲"
              size={24}
              action={() => {
                markControl();
                void transportNativeQueue("next");
              }}
            />
          </HStack>

          <HStack
            spacing={12}
            frame={{ maxWidth: "infinity" }}
            padding={{ leading: 12, trailing: 12 }}
          >
            <Text
              font="caption2"
              monospacedDigit
              foregroundStyle="secondaryLabel"
              opacity={0.6}
              frame={{ width: 32, alignment: "leading" }}
            >
              {formatTime(displayPosition)}
            </Text>
            <ProgressTrack
              value={displayPosition}
              duration={state.duration}
              tint={tint}
              compact={false}
              onDraft={setDraft}
              onCommit={commitSeek}
            />
            <Text
              font="caption2"
              monospacedDigit
              foregroundStyle="secondaryLabel"
              opacity={0.6}
              frame={{ width: 32, alignment: "trailing" }}
            >
              {formatTime(state.duration)}
            </Text>
          </HStack>
        </VStack>
      )}

      <HStack
        spacing={8}
        frame={{ height: 48, maxWidth: "infinity", alignment: "leading" }}
        padding={{ leading: 4, trailing: 4 }}
      >
        {showCover ? (
          <Image
            key={coverKey}
            filePath={coverPath}
            resizable
            scaleToFill
            frame={{ width: 40, height: 40 }}
            clipShape="circle"
          />
        ) : (
          <ZStack
            frame={{ width: 40, height: 40 }}
            background={{ style: "rgba(255,255,255,0.08)", shape: "circle" }}
          >
            <Image
              systemName="music.note"
              foregroundStyle="white"
              font="body"
            />
          </ZStack>
        )}
        <VStack
          spacing={2}
          frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}
        >
          <Text
            font="footnote"
            fontWeight="medium"
            foregroundStyle="white"
            lineLimit={1}
            frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}
          >
            {state.artist || state.album || "—"}
          </Text>
          {state.artist && state.album ? (
            <Text
              font="caption2"
              foregroundStyle="secondaryLabel"
              opacity={0.6}
              lineLimit={1}
              frame={{
                minWidth: 0,
                maxWidth: "infinity",
                alignment: "leading",
              }}
            >
              {state.album}
            </Text>
          ) : null}
        </VStack>
        <BarIconButton
          systemName={playModeSymbol(mode)}
          label={playModeLabel(mode)}
          size={28}
          active={mode !== "sequential"}
          action={() => {
            markControl();
            setMode(cyclePlayMode());
          }}
        />
        <BarIconButton
          systemName={onLyricsPage ? "music.note.house" : "play.house"}
          label={onLyricsPage ? "返回主页" : "歌词"}
          size={28}
          action={() => {
            markControl();
            if (onLyricsPage) returnHomeFromLyricsPanel();
            else openLyricsPanel();
          }}
        />
        {showLyricMatch ? (
          <BarIconButton
            systemName="magnifyingglass"
            label="歌词匹配"
            size={28}
            action={() => {
              markControl();
              presentLyricMatch();
            }}
          />
        ) : null}
        <Button
          action={() => {
            markControl();
            transportNativeToggle();
          }}
          buttonStyle="plain"
          accessibilityLabel={state.playing ? "暂停" : "播放"}
        >
          <ZStack
            frame={{ width: 40, height: 40 }}
            background={{ style: tint, shape: "circle" } as any}
            shadow={{ color: "rgba(0,0,0,0.3)", radius: 8, y: 2 }}
          >
            <Image
              systemName={state.playing ? "pause.fill" : "play.fill"}
              foregroundStyle="black"
              font="body"
            />
          </ZStack>
        </Button>
      </HStack>
    </VStack>
  );

  if (!hasTrack) return null;

  // Web original: `backdrop-blur-xl` over a translucent tint. Native equivalence:
  // an ultraThinMaterial backdrop layer plus a tint layer on top (the same two-layer
  // pattern the app's floating chrome buttons use).
  const capsuleShape = { type: "rect" as const, cornerRadius: 30 };
  // Per-state size. maxWidth/maxHeight are hard constraints (equivalent to
  // width/height), not "grow to fit" — each state gets exactly one pair.
  // The expanded bar's maxWidth is device-width dependent: stretch to the full
  // width on narrow devices (<= 500pt) but cap at 650pt on wider ones.
  return (
    <GeometryReader>
      {(proxy) => {
        const deviceWidth = proxy.size.width;
        const deviceHeight = proxy.size.height;

        const isSmallDevice = deviceWidth <= 500;
        // The expanded width has to be a concrete number: `.infinity` is not an
        // interpolatable value and snaps straight to its target, which is why
        // the width animation looked instant. The trailing 10pt inset is already
        // applied by the outer ZStack's padding, so subtracting it here reproduces
        // the old `infinity`-fills-the-parent look while staying animatable.
        // Wider devices keep the half-width look but never exceed MAX_WIDTH.
        const expandedWidth = Math.min(
          isSmallDevice ? deviceWidth - 20 : deviceWidth / 2 - 20,
          MAX_WIDTH,
        );
        // Width and height are animated by explicit `withAnimation` transactions
        // (see setBarExpanded), not by the fragile `animation={{ value }}` prop.
        // Width follows `expanded` immediately; height follows `heightExpanded`,
        // which flips one beat later in its own transaction — keeping the
        // width-then-height order with matching easings.
        const widthFrame = expanded
          ? ({ width: expandedWidth, alignment: "bottomTrailing" } as const)
          : ({ width: RESTING_WIDTH, alignment: "bottomTrailing" } as const);
        const heightFrame = heightExpanded
          ? ({ height: EXPANDED_HEIGHT } as const)
          : ({ height: RESTING_HEIGHT } as const);
        return (
          <ZStack
            frame={{
              maxWidth: deviceWidth,
              maxHeight: deviceHeight,
              alignment: "bottomTrailing",
            }}
            padding={{ bottom: 0, trailing: 10 }}
          >
            <ZStack
              frame={widthFrame}
              shadow={{ color: "rgba(0,0,0,0.35)", radius: 20, y: 6 }}
              clipShape={capsuleShape}
              background={{ style: "ultraThinMaterial", shape: capsuleShape }}
              onTapGesture={toggleExpanded}
            >
              {/* Inner layer carries the HEIGHT. Its change is animated by the
                  delayed `withAnimation` transaction in setBarExpanded, so the
                  capsule grows wide before it grows tall — both smooth. */}
              <ZStack frame={heightFrame} clipShape={capsuleShape}>
                {/* frosted backdrop = backdrop-blur-xl, sized to whichever body is up */}
                {showExpandedContent ? (
                  <ZStack
                    scaleEffect={settled ? 1 : 0.92}
                    opacity={settled ? 1 : 0.6}
                    animation={{
                      animation: Animation.easeOut(0.32),
                      value: settled,
                    }}
                  >
                    {expandedBody}
                  </ZStack>
                ) : (
                  <ZStack
                    scaleEffect={settled ? 1 : 0.92}
                    opacity={settled ? 1 : 0.6}
                    animation={{
                      animation: Animation.easeOut(0.32),
                      value: settled,
                    }}
                  >
                    {restingBody}
                  </ZStack>
                )}
              </ZStack>
            </ZStack>
          </ZStack>
        );
      }}
    </GeometryReader>
  );
}
