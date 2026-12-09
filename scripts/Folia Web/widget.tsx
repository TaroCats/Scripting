/** Widget host: reads the shared snapshot and picks a family layout. */
import { AccessoryWidgetBackground, Image, Script, Widget, ZStack } from "scripting"
import {
  artworkBlurExists,
  artworkBlurPath,
  artworkExists,
  artworkPath,
  readArtwork,
  readPlayback,
} from "./shared/storage"
import { coverTheme } from "./theme"
import { AccessoryRectangular, CoverCard, EmptyView, GlassCard } from "./widget/layouts"

/** Tapping the widget opens the app; the player is selected when a URL is configured. */
const OPEN_URL = Script.createRunURLScheme("Folia Web")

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
