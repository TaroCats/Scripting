import {
  HStack,
  Image,
  LiveActivity,
  LiveActivityUI,
  LiveActivityUIExpandedCenter,
  ProgressView,
  Spacer,
  Text,
  TimerIntervalLabel,
  VStack,
  type LiveActivityUIBuilder,
} from "scripting"
import { formatTime, progressRange } from "./shared/storage"

/** JSON-serializable content state. Keep it flat: the extension cannot run app code. */
export type FoliaActivityState = {
  title: string
  artist: string
  playing: boolean
  position: number
  duration: number
  at: number
}

const ACCENT = "#4C8DFF"

function TrackLine(props: { state: FoliaActivityState; titleFont: any }) {
  const s = props.state
  return (
    <VStack alignment="leading" spacing={1} frame={{ maxWidth: "infinity" }}>
      <Text font={props.titleFont} fontWeight="semibold" lineLimit={1} minScaleFactor={0.8}>
        {s.title || "Folia"}
      </Text>
      <Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1}>
        {s.artist || "未在播放"}
      </Text>
    </VStack>
  )
}

function ProgressLine(props: { state: FoliaActivityState }) {
  const s = props.state
  const range = progressRange({ ...s, album: "", artwork: "" })
  if (range == null) {
    return <Text font="caption2" foregroundStyle="secondaryLabel">{formatTime(s.position)}</Text>
  }
  return (
    <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity" }}>
      <ProgressView
        timerFrom={range.from}
        timerTo={range.to}
        countsDown={false}
        tint={ACCENT}
        labelsHidden
      />
      <HStack spacing={0}>
        <TimerIntervalLabel
          from={range.from}
          to={range.to}
          pauseTime={s.playing ? undefined : new Date(s.at)}
          countsDown={false}
          font="caption2"
          foregroundStyle="secondaryLabel"
          monospacedDigit
        />
        <Spacer />
        <Text font="caption2" foregroundStyle="secondaryLabel" monospacedDigit>
          {formatTime(s.duration)}
        </Text>
      </HStack>
    </VStack>
  )
}

function LockScreenView(props: { state: FoliaActivityState }) {
  const s = props.state
  return (
    <HStack spacing={12} padding={{ vertical: 4 }} frame={{ maxWidth: "infinity" }}>
      <HStack
        spacing={0}
        frame={{ width: 44, height: 44 }}
        background={{ style: "rgba(76,141,255,0.18)", shape: "circle" }}
      >
        <Image
          systemName={s.playing ? "waveform" : "music.note"}
          foregroundStyle={ACCENT}
          font="body"
        />
      </HStack>
      <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity" }}>
        <TrackLine state={s} titleFont="subheadline" />
        {s.playing || s.duration > 0 ? <ProgressLine state={s} /> : null}
      </VStack>
    </HStack>
  )
}

function CompactTrailing(props: { state: FoliaActivityState }) {
  const s = props.state
  const range = progressRange({ ...s, album: "", artwork: "" })
  if (range == null) {
    return (
      <Image
        systemName={s.playing ? "waveform" : "pause.fill"}
        foregroundStyle={ACCENT}
        font="caption2"
      />
    )
  }
  return (
    <TimerIntervalLabel
      from={range.from}
      to={range.to}
      pauseTime={s.playing ? undefined : new Date(s.at)}
      countsDown={false}
      font="caption2"
      monospacedDigit
      lineLimit={1}
      // The compact trailing slot is narrow; a fixed width clips the leading digit.
      minScaleFactor={0.7}
    />
  )
}

const builder: LiveActivityUIBuilder<FoliaActivityState> = (state) => {
  const s: FoliaActivityState = {
    title: state.title || "",
    artist: state.artist || "",
    playing: state.playing === true,
    position: Number(state.position) || 0,
    duration: Number(state.duration) || 0,
    at: Number(state.at) || Date.now(),
  }
  return (
    <LiveActivityUI
      keylineTint={ACCENT}
      // The system already insets the island regions; extra margins here push the
      // content into the camera cutout and clip it. Keep them at zero and let the
      // expanded layout be driven by the region views below.
      dynamicIslandContentMargins={{
        compactLeading: { all: 0 },
        compactTrailing: { all: 0 },
        minimal: { all: 0 },
      }}
      content={
        <VStack padding={{ vertical: 12, horizontal: 16 }} activityBackgroundTint={{ light: "clear", dark: "clear" }}>
          <LockScreenView state={s} />
        </VStack>
      }
      compactLeading={
        <Image
          systemName={s.playing ? "music.note" : "pause.fill"}
          foregroundStyle={ACCENT}
          font="caption"
        />
      }
      compactTrailing={<CompactTrailing state={s} />}
      minimal={<Image systemName="music.note" foregroundStyle={ACCENT} font="caption2" />}
    >
      {/* Expanded: only the centre region. Padding here would fight the island's own
          safe area, so the content carries no horizontal padding of its own. */}
      <LiveActivityUIExpandedCenter>
        <VStack alignment="leading" spacing={5} frame={{ maxWidth: "infinity" }}>
          <TrackLine state={s} titleFont="headline" />
          {s.duration > 0 ? <ProgressLine state={s} /> : null}
        </VStack>
      </LiveActivityUIExpandedCenter>
    </LiveActivityUI>
  )
}

/** Registered once per runtime; import this from index.tsx to start/update/end it. */
export const FoliaNowPlaying = LiveActivity.register<FoliaActivityState>("FoliaNowPlaying", builder)
