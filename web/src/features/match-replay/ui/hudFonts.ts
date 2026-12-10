// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudFonts.ts — the game's own HUD typefaces, from the player's install.
 *
 * The HUD build writes them next to the HUD icons (`internal/weaponicons/hudfonts.go`): the
 * game's `font` tags hold whole TrueType files. The in-game HUD's texts are Industry (the
 * kill feed, place name, medal feed, score bar and clock name their face through a `typeface`
 * string id, see GAME_TEXT); Normative Pro stays the default for the texts no screen has been
 * read for. Each family falls back to the app's display face, so a set built before the fonts
 * were added still draws text.
 */

import { serverUrl } from '@/lib/api/client'

/** The HUD's default text: kill feed, medals, weapon corner, place name. */
export const HUD_FONT_FAMILY = "'Normative Pro', Bahnschrift, 'Segoe UI', system-ui, sans-serif"
/** The score and clock of the bottom-center scoreboard. */
export const HUD_SCORE_FONT_FAMILY = "Industry, Bahnschrift, 'Segoe UI', system-ui, sans-serif"

/** The faces the build writes, as (family, file, weight, style). */
export const HUD_FONT_FACES: readonly { family: string; file: string; weight: string; style: 'normal' | 'italic' }[] = [
  { family: 'Normative Pro', file: 'NormativePro-Regular.ttf', weight: '400', style: 'normal' },
  { family: 'Normative Pro', file: 'NormativePro-Italic.ttf', weight: '400', style: 'italic' },
  { family: 'Normative Pro', file: 'NormativePro-Medium.ttf', weight: '500', style: 'normal' },
  { family: 'Normative Pro', file: 'NormativePro-MediumItalic.ttf', weight: '500', style: 'italic' },
  // 600 and 700 both map to Bold: the build carries no SemiBold face.
  { family: 'Normative Pro', file: 'NormativePro-Bold.ttf', weight: '600 700', style: 'normal' },
  { family: 'Normative Pro', file: 'NormativePro-BoldItalic.ttf', weight: '600 700', style: 'italic' },
  { family: 'Industry', file: 'Industry-Book.ttf', weight: '400', style: 'normal' },
  { family: 'Industry', file: 'Industry-Medium.ttf', weight: '500', style: 'normal' },
  { family: 'Industry', file: 'Industry-Demi.ttf', weight: '600', style: 'normal' },
  { family: 'Industry', file: 'Industry-Bold.ttf', weight: '700', style: 'normal' },
  // The small-arms scope's three-digit counters (consolas_bold, cusc 148ef8dc).
  { family: 'Consolas', file: 'Consolas-Regular.ttf', weight: '400', style: 'normal' },
  { family: 'Consolas', file: 'Consolas-Bold.ttf', weight: '700', style: 'normal' },
]

/**
 * A text style of the game's HUD, read from the CUI screen that draws it (`cusc` text widgets:
 * `typeface`, `prop_text_font_size`, `prop_text_tracking_horizontal`, `prop_text_uppercasing`,
 * the drop shadow's offsets). Sizes and shadow offsets are in units of the 3840 x 2160 HUD canvas
 * (template e84a6b22). The typeface is a string id naming a face, `<family>_<weight>`: every one
 * the in-game screens use resolves by its murmur3 hash (industry_demi f7e5726e, industry_medium
 * 72e40d6d, industry_book ae5b9d31, industry_bold 31a571dd, normative_pro_regular 50848cd6, ...;
 * Library docs/research/hud-fonts.md).
 */
export interface GameTextStyle {
  family: 'Industry' | 'Normative Pro'
  weight: 400 | 500 | 600 | 700
  /** prop_text_font_size: the em size on the 2160-row canvas. */
  size: number
  /** prop_text_tracking_horizontal, in thousandths of the em (INFERRED unit: 80 on the place
   *  name reads as its wide spacing in Jordan's captures, 20 on the kill feed as nearly none). */
  tracking: number
  uppercase: boolean
  /** The drop shadow's offset on the canvas (x, y); null without one. Black, no blur, as set. */
  shadow: readonly [number, number] | null
}

/**
 * The in-game HUD texts, each from its screen (Library docs/research/hud-fonts.md):
 * - killFeed: the event feed row's text (`eventfeeddc`, cusc 49050c80): Industry Demi 36,
 *   tracking 20, no upper-casing, shadow (0, 3).
 * - place: the location name under the motion tracker (cusc b1c58b9e, `prop_location_text`):
 *   Industry Demi 36, upper-cased, tracking 80, shadow (2, 4).
 * - medalRow: a medal or "Killed" row of the personal feed (cusc 89e6074b, `combofeeditem.text`):
 *   Industry Medium 36, tracking 50, shadow (3, 3).
 * - comboScore: the personal feed's running score (cusc c3e4d873, bound to `totalscore`):
 *   Industry Medium 64, tracking 40 (its shadow is a 3-unit blur, drawn as an offset-free glow).
 * - teamScore: a team's number in the score bar (cusc 21a7dab4, `scorebaritem`): Industry Bold
 *   48, tracking 46, shadow (2, 2).
 * - clock: the round timer (cusc fb8c6614, bound to `roundsecondsremaining`): Industry Book 48,
 *   shadow (0, 0) (enabled, no offset set).
 */
export const GAME_TEXT = {
  killFeed: { family: 'Industry', weight: 600, size: 36, tracking: 20, uppercase: false, shadow: [0, 3] },
  place: { family: 'Industry', weight: 600, size: 36, tracking: 80, uppercase: true, shadow: [2, 4] },
  medalRow: { family: 'Industry', weight: 500, size: 36, tracking: 50, uppercase: false, shadow: [3, 3] },
  comboScore: { family: 'Industry', weight: 500, size: 64, tracking: 40, uppercase: false, shadow: null },
  teamScore: { family: 'Industry', weight: 700, size: 48, tracking: 46, uppercase: false, shadow: [2, 2] },
  clock: { family: 'Industry', weight: 400, size: 48, tracking: 0, uppercase: false, shadow: null },
} as const satisfies Record<string, GameTextStyle>

/** The HUD canvas's height: the CUI screens are authored on 3840 x 2160. */
export const HUD_CANVAS_ROWS = 2160

/** canvasCqh: a length on the 2160-row HUD canvas as a share of the view's height (CSS cqh). */
export function canvasCqh(units: number): string {
  return `${+((units / HUD_CANVAS_ROWS) * 100).toFixed(4)}cqh`
}

/**
 * gameTextCss: the CSS for one of the game's text styles, sized on the view's height (cqh, the
 * HUD layer is a size container). The family falls back to the app's display face.
 */
export function gameTextCss(s: GameTextStyle): {
  fontFamily: string; fontWeight: number; fontSize: string; letterSpacing: string; textTransform?: 'uppercase'; textShadow?: string
} {
  return {
    fontFamily: s.family === 'Industry' ? HUD_SCORE_FONT_FAMILY : HUD_FONT_FAMILY,
    fontWeight: s.weight,
    fontSize: canvasCqh(s.size),
    letterSpacing: `${s.tracking / 1000}em`,
    ...(s.uppercase ? { textTransform: 'uppercase' as const } : {}),
    ...(s.shadow ? { textShadow: `${canvasCqh(s.shadow[0])} ${canvasCqh(s.shadow[1])} 0 #000` } : {}),
  }
}

/**
 * gameTextCanvas: the same style for a canvas `unit` pixels per HUD canvas row (an export frame's
 * `height / HUD_CANVAS_ROWS`, as cqh is the view's height / 100): the font, its size in pixels, the
 * tracking as `letterSpacing` and the drop shadow's offset in pixels, each as `gameTextCss` sets it.
 */
export function gameTextCanvas(s: GameTextStyle, unit: number): { font: string; px: number; letterSpacing: string; shadow: readonly [number, number] | null } {
  const px = s.size * unit
  return {
    font: `${s.weight} ${px}px ${s.family === 'Industry' ? HUD_SCORE_FONT_FAMILY : HUD_FONT_FAMILY}`,
    px,
    letterSpacing: `${(s.tracking / 1000) * px}px`,
    shadow: s.shadow ? [s.shadow[0] * unit, s.shadow[1] * unit] : null,
  }
}

let loading: Promise<void> | null = null

/**
 * ensureHudFonts registers the faces with the document once and resolves when every one has
 * loaded or failed (a missing file leaves its fallback in place, never an error). Where the
 * FontFace API is absent (tests), it resolves at once.
 */
export function ensureHudFonts(): Promise<void> {
  if (loading) return loading
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined
  if (typeof FontFace === 'undefined' || !fonts) {
    loading = Promise.resolve()
    return loading
  }
  loading = Promise.all(HUD_FONT_FACES.map(async (face) => {
    const font = new FontFace(face.family, `url(${serverUrl(`/static/weapons-assets/halo_infinite/hud/${face.file}`)}) format('truetype')`, { weight: face.weight, style: face.style })
    fonts.add(font)
    try {
      await font.load()
    } catch {
      // The set may predate the fonts: the family's fallback draws instead.
    }
  })).then(() => undefined)
  return loading
}
