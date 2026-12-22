/**
 * App-owned interface preferences -> Folia Web localStorage keys.
 *
 * Pure data + string generation only (no platform APIs), so it can live in shared/ and be
 * imported by both the app settings sheet and any host extension. The app is the single source
 * of truth: values are edited natively, persisted in `Settings.web`, and pushed into the
 * WKWebView by `applyWebPreferences()` before a reload. The 可视化 / 播放页设置 subset
 * (LIVE_WEB_PREFERENCE_FIELDS) instead goes through the page's live bridge
 * (window.__foliaApplyWebPreference) and needs no reload. The other keys are read on mount.
 * Keep every localStorage key byte-for-byte identical to the Web store that reads it, otherwise a
 * value lands in a key nobody reads.
 */

export type WebPreferences = {
  followSystemTheme: boolean;
  lightTheme: boolean;
  /** Positive UI label; the Web key is `disable_home_dynamic_background` (inverted). */
  homeDynamicBackground: boolean;
  coverColorBackground: boolean;
  staticMode: boolean;
  visualizerOpacity: number;
  visualizerFrameRate: number;
  visualizerBackgroundMode: string;
  /** Lyric style for the player page (the Web's `visualizer_mode`). Default Monet. */
  visualizerMode: string;
  /** UI preset; encoded to the Web's `lyric_render_quality` JSON object. */
  lyricRenderQuality: "low" | "medium" | "high" | "ultra";
  latticeWallForm: "poster" | "radio";
  latticeVignette: boolean;
  latticeRadioHideUpcoming: boolean;
  latticePosterTintIntensity: number;
  gridFullBleedCover: boolean;
  gridSquareCards: boolean;
  gridMinCardScale: number;
  gridMinCardOpacity: number;
  playerBottomBarOffset: number;
  autoHidePlayerChrome: boolean;
  playerCapsuleIsland: boolean;
  /** Player-page transparent background (the Web's `transparent_player_background`). Default on. */
  transparentPlayerBackground: boolean;
  lyricsFontScale: number;
  subtitleFontScale: number;
  lyricTimelineOffsetMs: number;
  localLyricsPriority: boolean;
  showSubtitleTranslation: boolean;
};

export const DEFAULT_WEB_PREFERENCES: WebPreferences = {
  followSystemTheme: true,
  lightTheme: false,
  homeDynamicBackground: true,
  coverColorBackground: false,
  staticMode: false,
  visualizerOpacity: 1,
  visualizerFrameRate: 60,
  visualizerBackgroundMode: "latent",
  visualizerMode: "monet",
  lyricRenderQuality: "high",
  latticeWallForm: "poster",
  latticeVignette: true,
  latticeRadioHideUpcoming: false,
  latticePosterTintIntensity: 0.5,
  gridFullBleedCover: true,
  gridSquareCards: false,
  gridMinCardScale: 0.72,
  gridMinCardOpacity: 0.55,
  playerBottomBarOffset: 0,
  autoHidePlayerChrome: false,
  playerCapsuleIsland: false,
  transparentPlayerBackground: true,
  lyricsFontScale: 1,
  subtitleFontScale: 1,
  lyricTimelineOffsetMs: 0,
  localLyricsPriority: true,
  showSubtitleTranslation: true,
};

type WebPreferenceDef = {
  field: keyof WebPreferences;
  key: string;
  /** Encode to the exact string form the Web store expects. */
  encode: (value: any) => string;
};

const bool = (field: keyof WebPreferences, key: string, invert = false): WebPreferenceDef => ({
  field,
  key,
  encode: (value: any) => ((invert ? !value : value) === true ? "true" : "false"),
});
const text = (field: keyof WebPreferences, key: string): WebPreferenceDef => ({
  field,
  key,
  encode: (value: any) => String(value ?? ""),
});
const num = (field: keyof WebPreferences, key: string): WebPreferenceDef => ({
  field,
  key,
  encode: (value: any) => String(Number.isFinite(Number(value)) ? Number(value) : 0),
});

/** The Web stores lyric render quality as a JSON object {scale, antialias}, not a string. */
const lyricQualityDef: WebPreferenceDef = {
  field: "lyricRenderQuality",
  key: "lyric_render_quality",
  encode: (value: any) => {
    const presets: Record<string, { scale: number; antialias: string }> = {
      low: { scale: 0.75, antialias: "off" },
      medium: { scale: 1, antialias: "off" },
      high: { scale: 1, antialias: "auto" },
      ultra: { scale: 1.5, antialias: "on" },
    }
    return JSON.stringify(presets[String(value)] ?? presets.high)
  },
};

const VISUALIZER_BACKGROUND_MODES = ["common", "latent", "monet", "nomand", "sora", "url"];
const VISUALIZER_MODES = ["monet", "classic", "cadenza", "partita", "fume", "still", "cappella", "tilt", "claddagh", "diorama", "pendolo", "sonnet", "tempera", "lumiere", "nebbia", "metaphor", "hanabi", "machi"];
const LYRIC_QUALITY_PRESETS = ["low", "medium", "high", "ultra"];

/** Single mapping table; every entry is written on a preference change. */
export const WEB_PREFERENCE_DEFS: WebPreferenceDef[] = [
  bool("followSystemTheme", "follow_system_theme"),
  bool("lightTheme", "default_theme_daylight"),
  bool("homeDynamicBackground", "disable_home_dynamic_background", true),
  bool("coverColorBackground", "use_cover_color_bg"),
  bool("staticMode", "static_mode"),
  num("visualizerOpacity", "visualizer_opacity"),
  num("visualizerFrameRate", "visualizer_frame_rate"),
  text("visualizerBackgroundMode", "visualizer_background_mode"),
  text("visualizerMode", "visualizer_mode"),
  lyricQualityDef,
  text("latticeWallForm", "lattice_wall_form"),
  bool("latticeVignette", "lattice_vignette"),
  bool("latticeRadioHideUpcoming", "lattice_radio_hide_upcoming"),
  num("latticePosterTintIntensity", "lattice_poster_tint_intensity"),
  bool("gridFullBleedCover", "gridview_full_bleed_cover"),
  bool("gridSquareCards", "gridview_square_cards"),
  num("gridMinCardScale", "gridview_min_card_scale"),
  num("gridMinCardOpacity", "gridview_min_card_opacity"),
  num("playerBottomBarOffset", "player_bottom_bar_offset"),
  bool("autoHidePlayerChrome", "auto_hide_player_chrome"),
  bool("playerCapsuleIsland", "player_capsule_island"),
  bool("transparentPlayerBackground", "transparent_player_background"),
  num("lyricsFontScale", "lyrics_font_scale"),
  num("subtitleFontScale", "subtitle_font_scale"),
  num("lyricTimelineOffsetMs", "global_lyric_timeline_offset_ms"),
  bool("localLyricsPriority", "local_lyrics_priority"),
  bool("showSubtitleTranslation", "show_subtitle_translation"),
];

/** Normalise an untrusted persisted block, filling every missing field with a default. */
export function normalizeWebPreferences(raw: any): WebPreferences {
  const out: any = { ...DEFAULT_WEB_PREFERENCES };
  if (raw == null || typeof raw !== "object") return out;
  for (const def of WEB_PREFERENCE_DEFS) {
    const value = raw[def.field];
    if (value === undefined || value === null) continue;
    const fallback = (DEFAULT_WEB_PREFERENCES as any)[def.field];
    if (typeof fallback === "boolean") {
      if (typeof value === "boolean") out[def.field] = value;
    } else if (typeof fallback === "number") {
      if (typeof value === "number" && Number.isFinite(value)) out[def.field] = value;
    } else if (typeof value === "string") {
      out[def.field] = value;
    }
  }
  if (out.latticeWallForm !== "poster" && out.latticeWallForm !== "radio") {
    out.latticeWallForm = DEFAULT_WEB_PREFERENCES.latticeWallForm;
  }
  if (VISUALIZER_BACKGROUND_MODES.indexOf(out.visualizerBackgroundMode) < 0) {
    out.visualizerBackgroundMode = DEFAULT_WEB_PREFERENCES.visualizerBackgroundMode;
  }
  if (VISUALIZER_MODES.indexOf(out.visualizerMode) < 0) {
    out.visualizerMode = DEFAULT_WEB_PREFERENCES.visualizerMode;
  }
  if (LYRIC_QUALITY_PRESETS.indexOf(out.lyricRenderQuality) < 0) {
    out.lyricRenderQuality = DEFAULT_WEB_PREFERENCES.lyricRenderQuality;
  }
  return out as WebPreferences;
}

/**
 * The 可视化 / 播放页设置 fields the Web page applies through window.__foliaApplyWebPreference.
 * They must take effect immediately, without writing localStorage and reloading the WebView.
 */
export const LIVE_WEB_PREFERENCE_FIELDS: readonly (keyof WebPreferences)[] = [
  "visualizerOpacity",
  "visualizerFrameRate",
  "lyricRenderQuality",
  "visualizerMode",
  "visualizerBackgroundMode",
  "transparentPlayerBackground",
  "lyricsFontScale",
  "subtitleFontScale",
  "lyricTimelineOffsetMs",
  "showSubtitleTranslation",
]

const LIVE_WEB_PREFERENCE_FIELD_SET = new Set<keyof WebPreferences>(LIVE_WEB_PREFERENCE_FIELDS)

export function isLiveWebPreference(field: keyof WebPreferences): boolean {
  return LIVE_WEB_PREFERENCE_FIELD_SET.has(field)
}

/**
 * evaluateJavaScript body that asks the running page's live bridge to apply one preference.
 * Returns true when the page's store accepted it; false when the bridge is unavailable.
 */
export function buildWebPreferenceLiveScript(field: keyof WebPreferences, value: unknown): string {
  return (
    "return (function(){var apply=window.__foliaApplyWebPreference;" +
    "if(typeof apply!=='function')return false;" +
    "try{return apply(" + JSON.stringify(String(field)) + "," + JSON.stringify(value) + ")===true}" +
    "catch(e){return false}})()"
  )
}

/**
 * evaluateJavaScript body that writes every preference into the page's localStorage. Returned as
 * a `return (function(){...})()` expression so the caller can observe completion. Storage errors
 * are swallowed (private mode / disabled storage) — a preference write must never break the page.
 */
export function buildWebPreferencesScript(preferences: WebPreferences): string {
  const writes: string[] = [];
  for (const def of WEB_PREFERENCE_DEFS) {
    writes.push(
      "try{localStorage.setItem(" +
        JSON.stringify(def.key) +
        "," +
        JSON.stringify(def.encode((preferences as any)[def.field])) +
        ")}catch(e){}"
    );
  }
  return "return (function(){" + writes.join("") + "return " + writes.length + "})()";
}
