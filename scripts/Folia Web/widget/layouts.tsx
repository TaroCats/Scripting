/** Widget family layouts. Only metrics differ; the shared pieces live in ./parts. */
import { HStack, Image, ProgressView, Spacer, Text, VStack, ZStack } from "scripting"
import { progressRange } from "../shared/storage"
import type { PlaybackState } from "../shared/types"
import type { CoverTheme } from "../theme"
import {
  BAND_SCRIM,
  coverBackground,
  CoverTile,
  GlassBackdrop,
  TimeRow,
  TransportRow,
} from "./parts"

/**
 * One layout for every home-screen family: the cover fills the whole card, a scrim fades it
 * into near-black at the bottom, and title / artist / progress / transport sit in that band.
 * Only the metrics change with the size.
 */
export function CoverCard(props: {
  playback: PlaybackState
  coverPath: string | null
  theme: CoverTheme
  titleStyle: any
  artistStyle: any
  inset: number
  gap: number
  iconSize: number
}) {
  const s = props.playback
  const range = progressRange(s)
  return (
    <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} clipped>
      {/* Layer 1: the cover fills the card. Mounted as a background so it cannot paint over
          the text block below (an Image sibling in a ZStack does exactly that). */}
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        background={coverBackground({ path: props.coverPath, theme: props.theme })}
      />
      {/* Layer 2: the text band, pinned to the bottom, carrying its own fade. */}
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "bottomLeading" }}
      >
        <Spacer minLength={0} />
        <VStack
          alignment="leading"
          spacing={props.gap}
          padding={{ horizontal: props.inset, top: props.inset + 34, bottom: props.inset }}
          frame={{ maxWidth: "infinity", alignment: "leading" }}
          background={BAND_SCRIM}
        >
          <Text font={props.titleStyle} fontWeight="semibold" lineLimit={2} minScaleFactor={0.8}>
            {s.title}
          </Text>
          <Text font={props.artistStyle} foregroundStyle="secondaryLabel" lineLimit={1}>
            {s.artist}
          </Text>
          {range != null ? (
            <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity" }}>
              <ProgressView
                timerFrom={range.from}
                timerTo={range.to}
                countsDown={false}
                tint={props.theme.accent}
                labelsHidden
              />
              <TimeRow state={s} />
            </VStack>
          ) : (
            <TimeRow state={s} />
          )}
          <TransportRow state={s} accent={props.theme.accent} size={props.iconSize} />
        </VStack>
      </VStack>
    </ZStack>
  )
}

/**
 * Medium / large layout.
 *
 * A framed cover sized to the card, plus title, artist, progress and transport, all sitting
 * on the blurred, accent-tinted glass.
 */
export function GlassCard(props: {
  playback: PlaybackState
  coverPath: string | null
  blurPath: string | null
  theme: CoverTheme
  coverSize: number
  titleStyle: any
  artistStyle: any
  inset: number
  gap: number
  iconSize: number
  stackVertically: boolean
  cardWidth: number
  cardHeight: number
}) {
  const s = props.playback
  const range = progressRange(s)

  const textBlock = (
    <VStack alignment="leading" spacing={props.gap} frame={{ maxWidth: "infinity" }}>
      <Text font={props.titleStyle} fontWeight="semibold" lineLimit={2} minScaleFactor={0.8}>
        {s.title}
      </Text>
      <Text font={props.artistStyle} foregroundStyle="secondaryLabel" lineLimit={1}>
        {s.artist}
      </Text>
      <Spacer minLength={0} />
      {range != null ? (
        <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity" }}>
          <ProgressView
            timerFrom={range.from}
            timerTo={range.to}
            countsDown={false}
            tint={props.theme.accent}
            labelsHidden
          />
          <TimeRow state={s} />
        </VStack>
      ) : (
        <TimeRow state={s} />
      )}
      <TransportRow state={s} accent={props.theme.accent} size={props.iconSize} />
    </VStack>
  )

  return (
    <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} clipped>
      <GlassBackdrop
        path={props.coverPath}
        blurPath={props.blurPath}
        theme={props.theme}
        tintAlpha={0.34}
        cardWidth={props.cardWidth}
        cardHeight={props.cardHeight}
      />
      {props.stackVertically ? (
        <VStack
          alignment="leading"
          spacing={props.gap + 4}
          padding={props.inset}
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        >
          <HStack spacing={0} frame={{ maxWidth: "infinity" }}>
            <Spacer minLength={0} />
            <CoverTile path={props.coverPath} theme={props.theme} size={props.coverSize} />
            <Spacer minLength={0} />
          </HStack>
          {textBlock}
        </VStack>
      ) : (
        <HStack spacing={14} padding={props.inset} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
          <CoverTile path={props.coverPath} theme={props.theme} size={props.coverSize} />
          {textBlock}
        </HStack>
      )}
    </ZStack>
  )
}

export function EmptyView(props: { theme: CoverTheme }) {
  return (
    <VStack alignment="leading" spacing={6} padding={14} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <HStack spacing={5}>
        <Image systemName="music.note" foregroundStyle={props.theme.accent} frame={{ width: 12, height: 12 }} />
        <Text font="caption2" fontWeight="semibold" foregroundStyle="secondaryLabel">
          FOLIA
        </Text>
      </HStack>
      <Spacer minLength={2} />
      <Text font="headline" fontWeight="semibold" lineLimit={2}>
        还没有播放
      </Text>
      <Text font="caption2" foregroundStyle="secondaryLabel" lineLimit={2}>
        打开 Folia 开始播放，这里会显示正在播放的歌曲。
      </Text>
    </VStack>
  )
}

export function AccessoryRectangular(props: { state: PlaybackState }) {
  const s = props.state
  return (
    <VStack alignment="leading" spacing={1} padding={2} frame={{ maxWidth: "infinity" }}>
      <HStack spacing={4}>
        <Image systemName={s.playing ? "waveform" : "music.note"} />
        <Text font="caption2" lineLimit={1}>
          {s.title || "Folia"}
        </Text>
      </HStack>
      <Text font="caption2" foregroundStyle="secondaryLabel" lineLimit={1}>
        {s.artist || "未在播放"}
      </Text>
    </VStack>
  )
}
