/**
 * Cover-art derived theming.
 *
 * Pure functions only: this file is imported by the widget and the Live Activity
 * extension, so it must not touch Storage, files or the network. The main app samples the
 * cover once and stores the resulting accent hex in shared storage.
 */

export type RGB = { r: number; g: number; b: number }

/** The Scripting `Color` type only accepts specific string shapes; hex is one of them. */
export type HexColor = `#${string}`

/** Near-black base the widget background is mixed into. */
const BASE = { r: 9, g: 9, b: 11 }

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value
}

export function parseHex(input: string): RGB | null {
  if (typeof input !== "string") return null
  const match = /^#?([0-9a-f]{6})/i.exec(input.trim())
  if (match == null) return null
  const value = parseInt(match[1], 16)
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 }
}

export function toHex(color: RGB): HexColor {
  const channel = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")
  return ("#" + channel(color.r) + channel(color.g) + channel(color.b)) as HexColor
}

/** `amount` 0 returns `a`, 1 returns `b`. */
export function mix(a: RGB, b: RGB, amount: number): RGB {
  const t = clamp(amount, 0, 1)
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  }
}

/** WCAG relative luminance, 0 (black) … 1 (white). */
export function luminance(color: RGB): number {
  const channel = (v: number) => {
    const c = clamp(v, 0, 255) / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}

function rgbToHsl(color: RGB): { h: number; s: number; l: number } {
  const r = color.r / 255
  const g = color.g / 255
  const b = color.b / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
  else if (max === g) h = ((b - r) / d + 2) / 6
  else h = ((r - g) / d + 4) / 6
  return { h, s, l }
}

function hslToRgb(h: number, s: number, l: number): RGB {
  if (s === 0) {
    const v = l * 255
    return { r: v, g: v, b: v }
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return {
    r: hue2rgb(p, q, h + 1 / 3) * 255,
    g: hue2rgb(p, q, h) * 255,
    b: hue2rgb(p, q, h - 1 / 3) * 255,
  }
}

/** Accent used when there is no cover, or the cover is a flat grey. */
export const FALLBACK_ACCENT: HexColor = "#4C8DFF"

/**
 * Turn a raw dominant cover color into something that reads on a near-black widget:
 * keep the hue, but guarantee a usable saturation and lift very dark colors.
 */
export function accentFrom(input: string): HexColor {
  const rgb = parseHex(input)
  if (rgb == null) return FALLBACK_ACCENT
  const { h, s, l } = rgbToHsl(rgb)
  // A grey cover has no usable hue: fall back to the brand blue instead of a grey accent.
  if (s < 0.12) return FALLBACK_ACCENT
  return toHex(hslToRgb(h, clamp(s, 0.42, 0.95), clamp(l, 0.52, 0.72)))
}

/** Widget background: the accent folded into near-black. */
export function backgroundColor(accent: string, strength = 0.22): HexColor {
  const rgb = parseHex(accent) ?? parseHex(FALLBACK_ACCENT)!
  return toHex(mix(BASE, rgb, strength))
}

/** `rgba()` string that satisfies the Scripting `Color` union. */
export type RGBAColorString = `rgba(${number},${number},${number},${number})`

/**
 * Translucent version of a color, as a CSS `rgba()` string.
 *
 * Used to tint a frosted-glass layer: the material supplies the blur, this supplies the
 * album's color on top of it.
 */
export function tint(accent: string, alpha: number): RGBAColorString {
  const rgb = parseHex(accent) ?? parseHex(FALLBACK_ACCENT)!
  const a = clamp(alpha, 0, 1)
  return `rgba(${Math.round(rgb.r)},${Math.round(rgb.g)},${Math.round(rgb.b)},${a})` as RGBAColorString
}

/** Slightly brighter variant for the artwork well / control chrome. */
export function surfaceColor(accent: string, strength = 0.34): HexColor {
  const rgb = parseHex(accent) ?? parseHex(FALLBACK_ACCENT)!
  return toHex(mix(BASE, rgb, strength))
}

export type ScoredColor = { hex: string; fraction: number }

/**
 * Pick the most usable accent from a cover's palette.
 *
 * A plain "most dominant" pick usually lands on a washed-out grey or black background,
 * which makes a bad accent. Score prefers saturated mid-tone patches instead, with the
 * covered area only as a tie-breaker.
 */
export function pickAccent(colors: ScoredColor[]): HexColor {
  let best: string | null = null
  let bestScore = 0
  for (const entry of colors) {
    const rgb = parseHex(entry.hex)
    if (rgb == null || entry.fraction <= 0) continue
    const { s, l } = rgbToHsl(rgb)
    if (s < 0.12) continue
    // Mid lightness: too dark loses contrast, too light cannot tint a dark background.
    const lightnessScore = 1 - Math.abs(l - 0.55) / 0.55
    const score = s * Math.sqrt(entry.fraction) * (0.35 + 0.65 * clamp(lightnessScore, 0, 1))
    if (score > bestScore) {
      bestScore = score
      best = entry.hex
    }
  }
  return best == null ? FALLBACK_ACCENT : accentFrom(best)
}

/** Colors shared by the widget and the Live Activity. */
export type CoverTheme = {
  accent: HexColor
  background: HexColor
  surface: HexColor
}

export function coverTheme(accent: string | undefined | null): CoverTheme {
  const resolved = accent == null || accent === "" ? FALLBACK_ACCENT : accentFrom(accent)
  return {
    accent: resolved,
    background: backgroundColor(resolved),
    surface: surfaceColor(resolved),
  }
}
