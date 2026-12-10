/** Shared widget pieces: transport buttons, artwork layers and the progress/time row. */
import { Button, HStack, Image, Spacer, Text, VStack, ZStack, type LinearGradient } from "scripting"
import {
  FoliaNextTrackIntent,
  FoliaPreviousTrackIntent,
  FoliaTogglePlaybackIntent,
} from "../app_intents"
import { formatTime } from "../shared/storage"
import type { PlaybackState } from "../shared/types"
import { tint, type CoverTheme } from "../theme"

/**
 * Scrim behind the text band.
 *
 * Applied to the text block itself (not the whole card), with extra top padding so the fade
 * has room to reach full opacity before the title starts. A card-wide gradient left the
 * title washed out, and a solid plate drew a visible hard edge across the artwork.
 */
export const BAND_SCRIM: LinearGradient = {
  colors: [
    "rgba(0,0,0,0)",
    "rgba(0,0,0,0.35)",
    "rgba(0,0,0,0.80)",
    "rgba(0,0,0,0.94)",
    "rgba(0,0,0,0.96)",
  ],
  startPoint: "top",
  endPoint: "bottom",
}

export function PlayPauseButton(props: { state: PlaybackState; accent: CoverTheme["accent"]; size: number }) {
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

export function SkipButton(props: { direction: "next" | "prev"; accent: CoverTheme["accent"]; size: number }) {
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

/**
 * Transport row that spans the full width of its container: the outer buttons sit flush with
 * the container edges, the same width the progress bar occupies, so the block reads as one
 * column instead of a cluster of icons floating in the middle.
 */
export function TransportRow(props: { state: PlaybackState; accent: CoverTheme["accent"]; size: number }) {
  const s = props.state
  const play = <PlayPauseButton state={s} accent={props.accent} size={props.size + 16 } />
  const prev = s.canPrev === true ? <SkipButton direction="prev" accent={props.accent} size={props.size} /> : null
  const next = s.canNext === true ? <SkipButton direction="next" accent={props.accent} size={props.size} /> : null

  if (prev != null && next != null) {
    return (
      <HStack spacing={0} padding={4} frame={{ maxWidth: "infinity" }}>
        {prev}
        <Spacer minLength={0} />
        {play}
        <Spacer minLength={0} />
        {next}
      </HStack>
    )
  }
  return (
    <HStack spacing={0} frame={{ maxWidth: "infinity" }}>
      {prev ?? <Spacer minLength={0} />}
      {prev != null ? <Spacer minLength={0} /> : null}
      {play}
      {next != null ? <Spacer minLength={0} /> : null}
      {next ?? <Spacer minLength={0} />}
    </HStack>
  )
}

export function TimeRow(props: { state: PlaybackState }) {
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

/**
 * Full-bleed cover.
 *
 * The cover is mounted through the `background` prop, not as a `ZStack` sibling: an `Image`
 * with a flexible frame paints over its siblings, which would hide the whole text block.
 */
export function coverBackground(props: { path: string | null; theme: CoverTheme }): any {
  if (props.path != null) {
    return {
      content: <Image filePath={props.path} frame={{ maxWidth: 700, maxHeight: 700 }} scaleToFill resizable clipped />,
      alignment: "center" as const,
    }
  }
  return {
    content: (
      <HStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        background={{
          colors: [props.theme.surface, "#0b0b10"],
          startPoint: "topLeading",
          endPoint: "bottomTrailing",
        }}
      >
        <Image systemName="music.note" foregroundStyle={props.theme.accent} font="largeTitle" />
      </HStack>
    ),
    alignment: "center" as const,
  }
}

/** Cover artwork at a concrete size, framed on top of the glass backdrop. */
export function CoverTile(props: { path: string | null; theme: CoverTheme; size: number }) {
  const radius = props.size * 0.09
  if (props.path != null) {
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
      <Image systemName="music.note" foregroundStyle="white" font="largeTitle" />
    </HStack>
  )
}

/**
 * Blurred cover + accent-tinted frosted glass, filling the card.
 *
 * Layer order matters: the blurred artwork sits at the bottom, the material supplies the
 * blur/vibrancy, and a translucent copy of the album's accent color goes on top so the
 * whole surface reads as "this album's glass" instead of neutral grey.
 */
export function GlassBackdrop(props: {
  path: string | null
  blurPath: string | null
  theme: CoverTheme
  tintAlpha: number
}) {
  // Prefer the blurred bitmap the app baked; fall back to the sharp cover, then to the
  // accent gradient. `blur()` is not used here — inside a widget it renders unreliably.
  const backdrop = props.blurPath ?? props.path
  return (
    <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} clipped>
      {/* The artwork is mounted through `background`, never as a ZStack sibling: an `Image`
          sibling paints over everything added after it. The frame is the card's own size —
          a flexible frame makes it lay out at intrinsic size and leave seams. */}
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        background={
          backdrop != null
            ? {
                content: (
                  <Image
                    filePath={backdrop}
                    scaleToFill
                    resizable
                    clipped
                  />
                ),
                alignment: "center" as const,
              }
            : {
                style: props.theme.background,
                shape: "rect" as const,
              }
        }
      />
      {/* The accent tint — what turns the blur into "this album's glass". */}
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        background={{ style: tint(props.theme.accent, props.tintAlpha), shape: "rect" }}
      />
      {/* Darkening pass so white text always has a floor. */}
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        background={{
          colors: ["rgba(0,0,0,0.12)", "rgba(0,0,0,0.46)"],
          startPoint: "topLeading",
          endPoint: "bottomTrailing",
        }}
      />
    </ZStack>
  )
}
