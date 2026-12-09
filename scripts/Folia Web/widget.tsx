import {
  AccessoryWidgetBackground,
  Button,
  HStack,
  Image,
  ProgressView,
  Script,
  Spacer,
  Text,
  VStack,
  Widget,
  ZStack,
  type LinearGradient,
} from "scripting"
import {
  artworkBlurExists,
  artworkBlurPath,
  artworkExists,
  artworkPath,
  formatTime,
  progressRange,
  readArtwork,
  readPlayback,
  type PlaybackState,
} from "./shared"
import { coverTheme, tint, type CoverTheme } from "./theme"
import { FoliaNextTrackIntent, FoliaPreviousTrackIntent, FoliaTogglePlaybackIntent } from "./app_intents"

/** Tapping the widget opens the app; the Folia tab is selected when a URL is configured. */
const OPEN_URL = Script.createRunURLScheme("Folia Web")

/**
 * Scrim behind the text band.
 *
 * Applied to the text block itself (not the whole card), with extra top padding so the fade
 * has room to reach full opacity before the title starts. A card-wide gradient left the
 * title washed out, and a solid plate drew a visible hard edge across the artwork.
 */
const BAND_SCRIM: LinearGradient = {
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

/* --------------------------------------------------------------- controls ---- */

function PlayPauseButton(props: { state: PlaybackState; accent: CoverTheme["accent"]; size: number }) {
  return (
    <Button
      intent={FoliaTogglePlaybackIntent(undefined)}
      buttonStyle="plain"
      accessibilityLabel={props.state.playing ? "暂停" : "播放"}
    >
      <Image
        systemName={props.state.playing ? "pause.fill" : "play.fill"}
        foregroundStyle={props.accent}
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
function TransportRow(props: { state: PlaybackState; accent: CoverTheme["accent"]; size: number }) {
  const s = props.state
  const play = <PlayPauseButton state={s} accent={props.accent} size={props.size + 4} />
  const prev = s.canPrev === true ? <SkipButton direction="prev" accent={props.accent} size={props.size} /> : null
  const next = s.canNext === true ? <SkipButton direction="next" accent={props.accent} size={props.size} /> : null

  if (prev != null && next != null) {
    return (
      <HStack spacing={0} frame={{ maxWidth: "infinity" }}>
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

/* ---------------------------------------------------------------- artwork ---- */

/**
 * Full-bleed cover.
 *
 * The cover is mounted through the `background` prop, not as a `ZStack` sibling: an `Image`
 * with a flexible frame paints over its siblings, which would hide the whole text block.
 */
function coverBackground(props: { path: string | null; theme: CoverTheme }): any {
  if (props.path != null) {
    return {
      content: <Image filePath={props.path} frame={{ maxWidth: 700, maxHeight: 700 }} scaleToFill clipped />,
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

function TimeRow(props: { state: PlaybackState }) {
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

/* ---------------------------------------------------------------- layouts ---- */

/**
 * Cover artwork at a concrete size.
 *
 * Unlike the small widget (where the cover *is* the background) the bigger families show a
 * framed copy of the artwork, scaled to the card, on top of a blurred-and-tinted backdrop.
 */
function CoverTile(props: { path: string | null; theme: CoverTheme; size: number }) {
  const radius = props.size * 0.09
  if (props.path != null) {
    return (
      <Image
        filePath={props.path}
        frame={{ width: props.size, height: props.size }}
        clipShape={{ type: "rect", cornerRadius: radius }}
        shadow={{ color: "rgba(0,0,0,0.35)", radius: 8, y: 3 }}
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
function GlassBackdrop(props: {
  path: string | null
  blurPath: string | null
  theme: CoverTheme
  tintAlpha: number
  cardWidth: number
  cardHeight: number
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
                    frame={{ width: props.cardWidth, height: props.cardHeight }}
                    scaleToFill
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

/**
 * One layout for every home-screen family: the cover fills the whole card, a scrim fades it
 * into near-black at the bottom, and title / artist / progress / transport sit in that band.
 * Only the metrics change with the size.
 */
function CoverCard(props: {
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
function GlassCard(props: {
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

function EmptyView(props: { theme: CoverTheme }) {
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

function AccessoryRectangular(props: { state: PlaybackState }) {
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

function Root() {
  const cached = readPlayback()
  const stale = cached != null && !cached.playing && Date.now() - cached.at > 60 * 60 * 1000
  const state = stale ? null : cached
  const family = Widget.family

  const artwork = readArtwork()
  const theme = coverTheme(artwork?.color)
  const path = artworkExists() ? artworkPath() : null
  const blurPath = artworkBlurExists() ? artworkBlurPath() : null

  if (family === "accessoryRectangular" || family === "accessoryCircular") {
    return (
      <ZStack widgetURL={OPEN_URL}>
        <AccessoryWidgetBackground />
        {state != null && family === "accessoryRectangular" ? (
          <AccessoryRectangular state={state} />
        ) : (
          <Image systemName="music.note" />
        )}
      </ZStack>
    )
  }

  return (
    <ZStack
      widgetURL={OPEN_URL}
      widgetBackground={{
        colors: [theme.background, "#0b0b10"],
        startPoint: "topLeading",
        endPoint: "bottomTrailing",
      }}
      preferredColorScheme="dark"
    >
      {state == null ? (
        <EmptyView theme={theme} />
      ) : family === "systemSmall" ? (
        // 155×155: tight inset, small type, controls still flush with the progress bar.
        <CoverCard
          playback={state}
          coverPath={path}
          theme={theme}
          titleStyle="headline"
          artistStyle="caption2"
          inset={13}
          gap={5}
          iconSize={15}
        />
      ) : family === "systemLarge" ? (
        // 329×345: cover on top (170pt), text block underneath.
        <GlassCard
          playback={state}
          coverPath={path}
          blurPath={blurPath}
          theme={theme}
          coverSize={170}
          titleStyle="title2"
          artistStyle="subheadline"
          inset={18}
          gap={6}
          iconSize={22}
          stackVertically
          cardWidth={329}
          cardHeight={345}
        />
      ) : (
        // 329×155: cover on the left (118pt), text column on the right.
        <GlassCard
          playback={state}
          coverPath={path}
          blurPath={blurPath}
          theme={theme}
          coverSize={118}
          titleStyle="title3"
          artistStyle="subheadline"
          inset={16}
          gap={6}
          iconSize={19}
          stackVertically={false}
          cardWidth={329}
          cardHeight={155}
        />
      )}
    </ZStack>
  )
}

Widget.present(<Root />, {
  reloadPolicy: { policy: "after", date: new Date(Date.now() + 10 * 60 * 1000) },
})
