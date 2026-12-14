/**
 * Native music control bar — the app-side replacement for Folia's Web capsule.
 *
 * Visual reference: folia-major's `FloatingPlayerControls` + `ProgressBar` +
 * `CompactCapsuleViews`. Everything here is a native Scripting view: no WebView,
 * no embedded page. Per the project rule the app is the single source of truth:
 *
 *   - READ  : the AVPlayer snapshot via `subscribeNativePlayback` (title / artist /
 *             position / duration / playing), plus the cached cover file.
 *   - WRITE : only app-owned commands — transportNativeToggle / transportNativeQueue /
 *             seekNative / cyclePlayMode. The page is never asked to play or seek.
 *   - Lyrics: the one intentional Web command — `openLyricsPanel()` tells the page
 *             to reveal its lyrics sheet (Web is still just a UI layer).
 *
 * The progress bar is self-drawn (GeometryReader + onTouchGesture) to match the
 * Web bar's thin track / rounded fill / thumb and to support both tap-to-seek and
 * drag-to-scrub. A local interpolation tick keeps the fill moving smoothly between
 * the ~500 ms app snapshots, exactly like the Web's extrapolated clock.
 */
import {
  Button,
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
} from "scripting"
import { artworkExists, artworkPath, readArtwork } from "../shared/storage"
import { FALLBACK_ACCENT } from "../theme"
import type { PlaybackState } from "../shared/types"
import {
  cyclePlayMode,
  getPlayMode,
  openLyricsPanel,
  seekNative,
  subscribeNativePlayback,
  transportNativeQueue,
  transportNativeToggle,
  type PlayMode,
} from "./nativePlayer"

const EMPTY: PlaybackState = {
  title: "",
  artist: "",
  album: "",
  artwork: "",
  playing: false,
  position: 0,
  duration: 0,
  at: 0,
}

const formatTime = (time: number): string => {
  if (!Number.isFinite(time) || time < 0) return "00:00"
  const total = Math.floor(time)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
}

const playModeSymbol = (mode: PlayMode): string => {
  if (mode === "shuffle") return "shuffle"
  if (mode === "repeatOne") return "repeat.1"
  return "repeat"
}

const playModeLabel = (mode: PlayMode): string => {
  if (mode === "shuffle") return "随机播放"
  if (mode === "repeatOne") return "单曲循环"
  return "顺序播放"
}

/** Round glass icon button in the same Folia language as the queue header and floating chrome. */
function BarIconButton(props: {
  systemName: string
  label: string
  size?: number
  active?: boolean
  action: () => void
}) {
  const size = props.size ?? 36
  return (
    <Button action={props.action} buttonStyle="plain" accessibilityLabel={props.label}>
      <ZStack
        frame={{ width: size, height: size }}
        background={{
          style: props.active ? "rgba(255,255,255,0.20)" : "rgba(255,255,255,0.10)",
          shape: "circle",
        }}
      >
        <Image
          systemName={props.systemName}
          foregroundStyle={props.active ? "tintColor" : "white"}
          font="body"
        />
      </ZStack>
    </Button>
  )
}

/**
 * Self-drawn progress bar. Tap anywhere to seek; drag the thumb to scrub.
 * `draft` is the in-progress seek value (seconds) while the finger is down — the
 * fill follows the finger and only commits to AVPlayer on release.
 */
function ProgressTrack(props: {
  value: number
  duration: number
  tint: string
  compact: boolean
  onDraft: (seconds: number) => void
  onCommit: (seconds: number) => void
}) {
  const duration = props.duration
  const value = Math.max(0, Math.min(props.value, duration > 0 ? duration : 0))
  const fraction = duration > 0 ? value / duration : 0
  const activeTouch = useRef<string | null>(null)

  const seekFromX = (x: number, width: number) => {
    if (width <= 0 || duration <= 0) return
    const ratio = Math.max(0, Math.min(1, x / width))
    props.onDraft(ratio * duration)
  }

  return (
    <GeometryReader>
      {(proxy) => {
        const width = proxy.size.width
        const trackH = props.compact ? 3 : 6
        const thumbSize = props.compact ? 0 : 12
        return (
          <ZStack
            frame={{ maxWidth: "infinity", height: 28 }}
            onTouchGesture={{
              onEvent: (event) => {
                if (duration <= 0) return
                if (event.phase === "began" || event.phase === "moved") {
                  if (activeTouch.current == null || event.touchId === activeTouch.current) {
                    activeTouch.current = event.touchId
                    seekFromX(event.location.x, width)
                  }
                } else if (event.phase === "ended") {
                  if (event.touchId === activeTouch.current) {
                    const ratio = Math.max(0, Math.min(1, event.location.x / width))
                    activeTouch.current = null
                    props.onCommit(ratio * duration)
                  }
                } else if (event.phase === "cancelled") {
                  if (event.touchId === activeTouch.current) activeTouch.current = null
                }
              },
            }}
          >
            {/* track */}
            <ZStack
              frame={{ maxWidth: "infinity", height: trackH }}
              background={{ style: "rgba(255,255,255,0.10)", shape: "capsule" }}
            />
            {/* fill — width scales with the fraction; capsule keeps the rounded edge */}
            <HStack frame={{ maxWidth: "infinity", height: trackH, alignment: "leading" }}>
              <ZStack
                frame={{ width: Math.max(0, width * fraction), height: trackH }}
                background={{ style: props.tint, shape: "capsule" } as any}
              />
              <Spacer />
            </HStack>
            {/* thumb */}
            {!props.compact && (
              <HStack frame={{ maxWidth: "infinity", height: 28, alignment: "leading" }}>
                <ZStack frame={{ width: thumbSize, height: 28 }}>
                  <ZStack
                    frame={{ width: thumbSize, height: thumbSize }}
                    background={{ style: "white", shape: "circle" }}
                  />
                </ZStack>
                <Spacer />
              </HStack>
            )}
          </ZStack>
        )
      }}
    </GeometryReader>
  )
}

/**
 * The control bar. Mounted as a floating overlay at the bottom of PlayerSurface,
 * mirroring the Web capsule's resting (collapsed) and expanded states.
 */
export function NativeControls() {
  const [state, setState] = useState<PlaybackState>(EMPTY)
  const [mode, setMode] = useState<PlayMode>(() => getPlayMode())
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState<number | null>(null)
  const [accent, setAccent] = useState<string>(() => readArtwork()?.color || FALLBACK_ACCENT)
  const stateRef = useRef(state)
  stateRef.current = state
  const tint = accent.length > 0 ? accent : FALLBACK_ACCENT

  // Subscribe to the app-owned playback snapshot (the single source of truth).
  useEffect(() => subscribeNativePlayback((next) => setState(next)), [])

  // Interpolate position between snapshots while playing so the fill moves smoothly,
  // the same way the Web's extrapolated clock keeps its bar advancing between pushes.
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => {
      const s = stateRef.current
      if (s.playing && s.duration > 0) setTick((n) => n + 1)
      // A newly cached cover changes the accent; re-read it with the tick so the bar recolours.
      setAccent((prev) => {
        const next = readArtwork()?.color || FALLBACK_ACCENT
        return next === prev ? prev : next
      })
    }, 250)
    return () => clearInterval(timer)
  }, [])

  const displayPosition = (() => {
    if (draft != null) return draft
    const s = state
    if (!s.playing || s.duration <= 0 || s.at <= 0) return s.position
    const elapsed = (Date.now() - s.at) / 1000
    return Math.min(s.duration, Math.max(0, s.position + Math.max(0, elapsed)))
  })()

  const commitSeek = (seconds: number) => {
    setDraft(null)
    seekNative(seconds)
  }

  const hasTrack = state.title.length > 0 || state.artist.length > 0
  const coverPath = artworkPath()
  const showCover = hasTrack && artworkExists()

  const toggleExpanded = () => setExpanded((v) => !v)

  // ---- Resting (collapsed) capsule: [cover | title · artist / thin bar] [play] ----
  const restingBody = (
    <HStack spacing={8} frame={{ height: 56, maxWidth: "infinity", alignment: "leading" }} padding={{ leading: 8, trailing: 6 }}>
      {showCover ? (
        <Image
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
          <Image systemName="music.note" foregroundStyle="white" font="body" />
        </ZStack>
      )}
      <VStack spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <HStack spacing={6}>
          <Text
            font="subheadline"
            fontWeight="semibold"
            foregroundStyle="white"
            lineLimit={1}
            frame={{ maxWidth: "infinity", alignment: "leading" }}
          >
            {state.title || "No Track"}
          </Text>
          {state.artist ? (
            <Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1} opacity={0.6}>
              {state.artist}
            </Text>
          ) : null}
        </HStack>
        <ProgressTrack
          value={displayPosition}
          duration={state.duration}
          tint={tint}
          compact={true}
          onDraft={setDraft}
          onCommit={commitSeek}
        />
      </VStack>
      <Button action={transportNativeToggle} buttonStyle="plain" accessibilityLabel={state.playing ? "暂停" : "播放"}>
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
  )

  // ---- Expanded capsule: title row / time + bar / meta + slots + play ----
  const expandedBody = (
    <VStack spacing={12} padding={{ top: 12, bottom: 8, leading: 10, trailing: 10 }}>
      {/* title row with prev / next */}
      <HStack spacing={8} frame={{ maxWidth: "infinity" }}>
        <BarIconButton systemName="backward.fill" label="上一曲" action={() => { void transportNativeQueue("prev") }} />
        <Text
          font="headline"
          fontWeight="bold"
          foregroundStyle="white"
          lineLimit={1}
          frame={{ maxWidth: "infinity", alignment: "center" }}
        >
          {state.title || "No Track"}
        </Text>
        <BarIconButton systemName="forward.fill" label="下一曲" action={() => { void transportNativeQueue("next") }} />
      </HStack>

      {/* time + progress + duration */}
      <HStack spacing={8} frame={{ maxWidth: "infinity" }}>
        <Text font="caption2" monospacedDigit foregroundStyle="secondaryLabel" opacity={0.6} frame={{ width: 40, alignment: "leading" }}>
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
        <Text font="caption2" monospacedDigit foregroundStyle="secondaryLabel" opacity={0.6} frame={{ width: 40, alignment: "trailing" }}>
          {formatTime(state.duration)}
        </Text>
      </HStack>

      {/* meta + slots + play */}
      <HStack spacing={8} frame={{ height: 44, maxWidth: "infinity", alignment: "leading" }}>
        {showCover ? (
          <Image
            filePath={coverPath}
            resizable
            scaleToFill
            frame={{ width: 40, height: 40 }}
            clipShape="circle"
          />
        ) : (
          <ZStack frame={{ width: 40, height: 40 }} background={{ style: "rgba(255,255,255,0.08)", shape: "circle" }}>
            <Image systemName="music.note" foregroundStyle="white" font="body" />
          </ZStack>
        )}
        <VStack spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font="subheadline" fontWeight="medium" foregroundStyle="white" lineLimit={1} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            {state.artist || state.album || "—"}
          </Text>
          {state.artist && state.album ? (
            <Text font="caption2" foregroundStyle="secondaryLabel" opacity={0.6} lineLimit={1} frame={{ maxWidth: "infinity", alignment: "leading" }}>
              {state.album}
            </Text>
          ) : null}
        </VStack>
        <BarIconButton
          systemName={playModeSymbol(mode)}
          label={playModeLabel(mode)}
          active={mode !== "sequential"}
          action={() => setMode(cyclePlayMode())}
        />
        <BarIconButton systemName="music.note.list" label="歌词" action={openLyricsPanel} />
        <Button action={transportNativeToggle} buttonStyle="plain" accessibilityLabel={state.playing ? "暂停" : "播放"}>
          <ZStack
            frame={{ width: 44, height: 44 }}
            background={{ style: tint, shape: "circle" } as any}
            shadow={{ color: "rgba(0,0,0,0.3)", radius: 8, y: 2 }}
          >
            <Image systemName={state.playing ? "pause.fill" : "play.fill"} foregroundStyle="black" font="title3" />
          </ZStack>
        </Button>
      </HStack>
    </VStack>
  )

  if (!hasTrack) return null

  return (
    <VStack
      frame={{ maxWidth: "infinity", alignment: "center" }}
      padding={{ leading: 12, trailing: 12 }}
      onTapGesture={toggleExpanded}
    >
      <ZStack
        frame={{ maxWidth: 520 }}
        background={{ style: "rgba(0,0,0,0.40)", shape: { type: "rect", cornerRadius: expanded ? 22 : 999 } }}
        clipShape={{ type: "rect", cornerRadius: expanded ? 22 : 999 }}
        shadow={{ color: "rgba(0,0,0,0.35)", radius: 20, y: 6 }}
      >
        {expanded ? expandedBody : restingBody}
      </ZStack>
    </VStack>
  )
}
