/**
 * Settings schema defaults and normalisation shared by local Storage and iCloud sync.
 * Both sides must apply the same upgrade rules so a restored cloud document can never
 * downgrade or corrupt a settings field.
 */
import { type Settings } from "./types"
import { DEFAULT_WEB_PREFERENCES, normalizeWebPreferences } from "./webPreferences"

/** Local working copy of settings. Mirrored to iCloud shared data by ./cloudSettings. */
export const KEY_SETTINGS = "folia.settings"

export const DEFAULT_SETTINGS: Settings = {
  url: "",
  keepAwake: true,
  edgeToEdge: true,
  keepPortrait: false,
  nativePlayback: true,
  mixWithOthers: false,
  // Existing installs upgrade to the original Navidrome backend; lemon is strictly opt-in.
  musicLibraryType: "navidrome",
  navidromeEnabled: false,
  navidromeUrl: "",
  navidromeTls: false,
  navidromeUsername: "",
  navidromePassword: "",
  lemonEnabled: false,
  lemonUrl: "",
  lemonTls: false,
  lemonUsername: "",
  lemonPassword: "",
  mediaCacheEnabled: true,
  mediaCacheLimitGb: 0,
  web: { ...DEFAULT_WEB_PREFERENCES },
}

export function normalizeSettings(raw: Partial<Settings> | null | undefined): Settings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SETTINGS }
  return {
    url: typeof raw.url === "string" ? raw.url : DEFAULT_SETTINGS.url,
    keepAwake: typeof raw.keepAwake === "boolean" ? raw.keepAwake : DEFAULT_SETTINGS.keepAwake,
    edgeToEdge: typeof raw.edgeToEdge === "boolean" ? raw.edgeToEdge : DEFAULT_SETTINGS.edgeToEdge,
    keepPortrait:
      typeof raw.keepPortrait === "boolean" ? raw.keepPortrait : DEFAULT_SETTINGS.keepPortrait,
    // Native playback is now always on; the settings toggle was removed. Ignore any
    // stale stored `false` so existing installs are upgraded to the native route.
    nativePlayback: true,
    mixWithOthers:
      typeof raw.mixWithOthers === "boolean" ? raw.mixWithOthers : DEFAULT_SETTINGS.mixWithOthers,
    musicLibraryType:
      raw.musicLibraryType === "lemon" ? "lemon" : "navidrome",
    navidromeEnabled:
      typeof raw.navidromeEnabled === "boolean" ? raw.navidromeEnabled : DEFAULT_SETTINGS.navidromeEnabled,
    navidromeUrl: typeof raw.navidromeUrl === "string" ? raw.navidromeUrl : DEFAULT_SETTINGS.navidromeUrl,
    // Older configs embedded the scheme in navidromeUrl. Infer the toggle so those installs keep
    // working; new configs store a scheme-less host and rely on this flag.
    navidromeTls:
      typeof raw.navidromeTls === "boolean"
        ? raw.navidromeTls
        : /^https:\/\//i.test(typeof raw.navidromeUrl === "string" ? raw.navidromeUrl : ""),
    navidromeUsername:
      typeof raw.navidromeUsername === "string" ? raw.navidromeUsername : DEFAULT_SETTINGS.navidromeUsername,
    navidromePassword:
      typeof raw.navidromePassword === "string" ? raw.navidromePassword : DEFAULT_SETTINGS.navidromePassword,
    lemonEnabled:
      typeof raw.lemonEnabled === "boolean" ? raw.lemonEnabled : DEFAULT_SETTINGS.lemonEnabled,
    lemonUrl: typeof raw.lemonUrl === "string" ? raw.lemonUrl : DEFAULT_SETTINGS.lemonUrl,
    lemonTls:
      typeof raw.lemonTls === "boolean"
        ? raw.lemonTls
        : /^https:\/\//i.test(typeof raw.lemonUrl === "string" ? raw.lemonUrl : ""),
    lemonUsername:
      typeof raw.lemonUsername === "string" ? raw.lemonUsername : DEFAULT_SETTINGS.lemonUsername,
    lemonPassword:
      typeof raw.lemonPassword === "string" ? raw.lemonPassword : DEFAULT_SETTINGS.lemonPassword,
    mediaCacheEnabled:
      typeof raw.mediaCacheEnabled === "boolean" ? raw.mediaCacheEnabled : DEFAULT_SETTINGS.mediaCacheEnabled,
    mediaCacheLimitGb:
      typeof raw.mediaCacheLimitGb === "number" && Number.isFinite(raw.mediaCacheLimitGb) && raw.mediaCacheLimitGb >= 0
        ? raw.mediaCacheLimitGb
        : DEFAULT_SETTINGS.mediaCacheLimitGb,
    web: normalizeWebPreferences(raw.web),
  }
}
