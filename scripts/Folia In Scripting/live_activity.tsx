/**
 * Self-rendered playback Live Activity (Dynamic Island + Lock Screen).
 *
 * When "与其他应用混音" (mixWithOthers) is ON, iOS withdraws the system Now Playing panel —
 * Folia then renders its own Live Activity instead so playback stays controllable and visible.
 * The visual language mirrors the medium widget's GlassCard: album-tinted frosted glass, a framed
 * cover, title / artist / a Date-based progress bar, time row and transport buttons.
 *
 * IMPORTANT (Live Activity constraints):
 * - The builder is a STATIC snapshot. No timers / setState / GeometryReader. Updates are pushed
 *   by `activity.update(state)` from the app; progress uses a Date window (timerFrom/timerTo) so
 *   the meter advances on its own between updates, exactly like the medium widget.
 * - Images must live in FileManager.appGroupDocumentsDirectory — artworkPath()/artworkBlurPath()
 *   already do, so we pass those paths through contentState (JSON-serialisable strings).
 * - Empty Dynamic Island slots use <EmptyView />, never null/undefined.
 * - contentState must be JSON-serialisable (strings/numbers/booleans only), hence FoliaLiveState.
 */
import {
  Button,
  EmptyView,
  HStack,
  Image,
  LiveActivity,
  LiveActivityUI,
  LiveActivityUIExpandedBottom,
  LiveActivityUIExpandedCenter,
  LiveActivityUIExpandedLeading,
  LiveActivityUIExpandedTrailing,
  ProgressView,
  Spacer,
  Text,
  VStack,
  ZStack,
  type LiveActivityUIBuilder,
} from "scripting"
import {
  FoliaNextTrackIntent,
  FoliaPreviousTrackIntent,
  FoliaTogglePlaybackIntent,
} from "./app_intents"
import { formatTime } from "./shared/storage"
import type { CoverTheme } from "./theme"

/** JSON-serialisable snapshot pushed from the app via `activity.update(state)`. */
export type FoliaLiveState = {
  title: string
  artist: string
  album: string
  playing: boolean
  /** Timestamp (ms) representing "now", used to anchor the progress timer window. */
  at: number
  position: number
  duration: number
  canPrev: boolean
  canNext: boolean
  /** Resolved hex colors so the extension never needs to read Storage/files for theming. */
  accent: string
  background: string
  surface: string
  /** Files in appGroupDocumentsDirectory; empty string means "no cover". */
  coverPath: string
  blurPath: string
}

function themeOf(s: FoliaLiveState): CoverTheme {
  return {
    accent: (s.accent || "#4C8DFF") as CoverTheme["accent"],
    background: (s.background || "#0b0b10") as CoverTheme["background"],
    surface: (s.surface || "#1c1c24") as CoverTheme["surface"],
  }
}

/**
 * Date window for the progress meter. Null when the track length is unknown.
 * While playing, `to` is in the future so the meter advances on its own between static
 * snapshots. While paused we pin `to` to `at` so the bar freezes instead of running to the end.
 */
function progressWindow(s: FoliaLiveState): { from: Date; to: Date } | null {
  if (!(s.duration > 0)) return null
  const from = new Date(s.at - s.position * 1000)
  const to = s.playing ? new Date(from.getTime() + s.duration * 1000) : new Date(s.at)
  return { from, to }
}

/** Framed cover tile — the same shape as the medium widget's CoverTile. */
function CoverTile(props: { path: string; theme: CoverTheme; size: number }) {
  const radius = props.size * 0.09
  if (props.path) {
    return (
      <Image
        filePath={props.path}
        frame={{ width: props.size, height: props.size }}
        clipShape={{ type: "rect", cornerRadius: radius }}
        shadow={{ color: "rgba(0,0,0,0.35)", radius: 8, y: 3 }}
        resizable
        scaleToFit
        clipped
      />
    )
  }
  return (
    <HStack
      spacing={0}
      frame={{ width: props.size, height: props.size }}
      background={{ style: props.theme.surface, shape: { type: "rect", cornerRadius: radius } }}
    >
      <Image systemName="music.note" foregroundStyle="white" font="title2" />
    </HStack>
  )
}

function PlayPauseButton(props: { state: FoliaLiveState; accent: CoverTheme["accent"]; size: number }) {
  return (
    <Button
      intent={FoliaTogglePlaybackIntent(undefined)}
      buttonStyle="plain"
      accessibilityLabel={props.state.playing ? "暂停" : "播放"}
    >
      <Image
        systemName={props.state.playing ? "pause.fill" : "play.fill"}
        foregroundStyle={props.accent}
        font={props.size}
        frame={{ width: props.size, height: props.size }}
      />
    </Button>
  )
}

function SkipButton(props: { direction: "next" | "prev"; accent: CoverTheme["accent"]; size: number }) {
  const isNext = props.direction === "next"
  return (
    <Button
      intent={isNext ? FoliaNextTrackIntent(undefined) : FoliaPreviousTrackIntent(undefined)}
      buttonStyle="plain"
      accessibilityLabel={isNext ? "下一曲" : "上一曲"}
    >
      <Image
        systemName={isNext ? "forward.fill" : "backward.fill"}
        foregroundStyle={props.accent}
        font={props.size}
        frame={{ width: props.size, height: props.size }}
      />
    </Button>
  )
}

/** Full transport row (prev / play-pause / next) with the app intents. */
function TransportRow(props: { state: FoliaLiveState; accent: CoverTheme["accent"]; size: number }) {
  return (
    <HStack spacing={0} frame={{ maxWidth: "infinity" }}>
      {props.state.canPrev ? <SkipButton direction="prev" accent={props.accent} size={props.size} /> : <Spacer minLength={props.size} />}
      <Spacer minLength={0} />
      <PlayPauseButton state={props.state} accent={props.accent} size={props.size + 6} />
      <Spacer minLength={0} />
      {props.state.canNext ? <SkipButton direction="next" accent={props.accent} size={props.size} /> : <Spacer minLength={props.size} />}
    </HStack>
  )
}

function TimeRow(props: { state: FoliaLiveState }) {
  const s = props.state
  return (
    <HStack spacing={0} frame={{ maxWidth: "infinity" }}>
      <Text font="caption2" foregroundStyle="secondaryLabel" monospacedDigit>
        {s.playing ? "播放中" : "已暂停"}
      </Text>
      <Spacer minLength={4} />
      <Text font="caption2" foregroundStyle="secondaryLabel" monospacedDigit>
        {formatTime(s.duration)}
      </Text>
    </HStack>
  )
}

/** Album-tinted frosted glass backdrop, identical in spirit to GlassBackdrop. */
function GlassBackdrop(props: { state: FoliaLiveState; theme: CoverTheme }) {
  const backdrop = props.state.blurPath || props.state.coverPath
  return (
    <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} clipped>
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        background={
          backdrop
            ? { content: <Image filePath={backdrop} scaleToFill resizable clipped />, alignment: "center" as const }
            : { style: props.theme.background, shape: "rect" as const }
        }
      />
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        background={{ colors: ["rgba(0,0,0,0.30)", "rgba(0,0,0,0.62)"], startPoint: "topLeading", endPoint: "bottomTrailing" }}
      />
    </ZStack>
  )
}

/**
 * Lock-screen / banner content: the medium GlassCard layout (cover left, text column right).
 * Uses a Date-window ProgressView so the bar keeps advancing without a JS timer.
 */
function CardContent(props: { state: FoliaLiveState }) {
  const s = props.state
  const theme = themeOf(s)
  const range = progressWindow(s)
  return (
    <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} clipped>
      <GlassBackdrop state={s} theme={theme} />
      <HStack spacing={14} padding={14} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
        <CoverTile path={s.coverPath} theme={theme} size={92} />
        <VStack alignment="leading" spacing={5} frame={{ maxWidth: "infinity" }}>
          <Text font="headline" fontWeight="semibold" lineLimit={2} minScaleFactor={0.8}>
            {s.title}
          </Text>
          <Text font="subheadline" foregroundStyle="secondaryLabel" lineLimit={1}>
            {s.artist}
          </Text>
          <Spacer minLength={0} />
          {range != null ? (
            <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity" }}>
              <ProgressView
                timerFrom={range.from}
                timerTo={range.to}
                countsDown={false}
                tint={theme.accent}
                labelsHidden
              />
              <TimeRow state={s} />
            </VStack>
          ) : (
            <TimeRow state={s} />
          )}
          <TransportRow state={s} accent={theme.accent} size={17} />
        </VStack>
      </HStack>
    </ZStack>
  )
}

/** Compact leading: a small cover so the collapsed island is recognisably Folia. */
function CompactLeading(props: { state: FoliaLiveState }) {
  if (props.state.coverPath) {
    return (
      <Image
        filePath={props.state.coverPath}
        frame={{ width: 28, height: 28 }}
        clipShape={{ type: "rect", cornerRadius: 6 }}
        resizable
        scaleToFit
        clipped
      />
    )
  }
  return <Image systemName="music.note" />
}

const builder: LiveActivityUIBuilder<FoliaLiveState> = (state) => {
  const theme = themeOf(state)
  const range = progressWindow(state)
  return (
    <LiveActivityUI
      content={<CardContent state={state} />}
      compactLeading={<CompactLeading state={state} />}
      compactTrailing={<EmptyView />}
      minimal={<Image systemName="music.note" foregroundStyle={theme.accent} font={15} />}
    >
      <LiveActivityUIExpandedLeading priority={1}>
        <CoverTile path={state.coverPath} theme={theme} size={72} />
      </LiveActivityUIExpandedLeading>
      <LiveActivityUIExpandedCenter priority={2}>
        <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity" }}>
          <Text font="headline" fontWeight="semibold" lineLimit={1}>
            {state.title}
          </Text>
          <Text font="subheadline" foregroundStyle="secondaryLabel" lineLimit={1}>
            {state.artist}
          </Text>
          {range != null ? (
            <ProgressView
              timerFrom={range.from}
              timerTo={range.to}
              countsDown={false}
              tint={theme.accent}
              labelsHidden
            />
          ) : (
            <EmptyView />
          )}
        </VStack>
      </LiveActivityUIExpandedCenter>
      <LiveActivityUIExpandedTrailing priority={1}>
        <PlayPauseButton state={state} accent={theme.accent} size={22} />
      </LiveActivityUIExpandedTrailing>
      <LiveActivityUIExpandedBottom priority={0}>
        <VStack spacing={4} frame={{ maxWidth: "infinity" }}>
          <TransportRow state={state} accent={theme.accent} size={18} />
          <TimeRow state={state} />
        </VStack>
      </LiveActivityUIExpandedBottom>
    </LiveActivityUI>
  )
}

/** Register once at file load; the factory is imported by the app and called to get an instance. */
export const FoliaPlaybackLiveActivity = LiveActivity.register("FoliaPlayback", builder)
