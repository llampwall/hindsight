// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudColors.ts — THE HUD'S INKS FROM THE GAME. The HUD set serves `hud-colors.json` (Go
 * `weaponicons.HudColors`), read from the game's CUI color tables (`cure` b1241e79, the HUD's,
 * and fa443766, the navpoints'). Once it answers, the HUD's CSS tokens take its values; until
 * then, or with a set that predates it, they keep the values in `index.css`.
 */
import { serverUrl } from '@/lib/api/client'

export interface HudColors {
  primary: string
  warning: string
  critical: string
  overshield: string
  power: string
  waypoint: string
}

const HEX = /^#[0-9a-f]{6}$/i

/** parseHudColors: the served colors, null when any is missing or malformed. */
export function parseHudColors(v: unknown): HudColors | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const keys: (keyof HudColors)[] = ['primary', 'warning', 'critical', 'overshield', 'power', 'waypoint']
  if (!keys.every((k) => typeof o[k] === 'string' && HEX.test(o[k] as string))) return null
  return o as unknown as HudColors
}

/**
 * cuiInk: a CUI color (`cure` record or a widget's `prop_tint_color`, A R G B floats in the tag) as
 * the CSS color the screen shows. CONFIRMED (Library cui-colors-linear.md, `libtool cuibatch`): every
 * CUI draw packs its color times its running tint to 8 bits with no curve and the vertex program
 * sRGB-decodes it (text included: text VS 76bdc6c4, fast HUD text 4ba60916, navpoint text 93a03ab8);
 * the UI surface then composites in linear light (pixel program f41d7c88), and the display encodes.
 * Pack, decode and encode cancel: the screen shows the 8-bit value itself, so the CSS color is the
 * floats' #rrggbb as it is (how hud-colors.json and the tag-read constants carry them). OPEN: the
 * weapon corner's ink measured on Jordan's capture is #c7ebfa against hud_wires #8dc8ff this way
 * (docs/TODO.md); the corner keeps its measured ink (`HUD_WEAPON_INK_MEASURED`) until the chain is traced.
 */
export function cuiInk(hex: string): string {
  return hex.toLowerCase()
}

/**
 * The in-hand weapon icon's inks. The line art (#5ecff193) takes the corner's chain ink
 * (`--replay-hud-weapon`, `weaponCornerInk.ts`: hud_wires from #5f3c7ef1, lerped 0.1 toward white,
 * at opacity 1.1 x 1.2), over a light grey body (#dd409a3e, tint 0.831 grey, opacity 0.5 =
 * `HUD_ICON_BODY_OPACITY`). Which of the screen's two bound bitmaps (#c98968a4, #3cfa08e7) is the
 * line art and which the silhouette is INFERRED from the ability slot template bd9fbb75, whose
 * glyph is #c98968a4 and whose 0.4-opacity body is #3cfa08e7.
 */
export const WEAPON_LINE_INK = 'var(--replay-hud-weapon)'
export const WEAPON_BODY_INK = cuiInk('#d4d4d4')
/** The in-hand icon's fill under the body (f79ae875 #f15a5ec0): its own tint, linear 0.29 grey, mode 0. */
export const WEAPON_FILL_INK = cuiInk('#4a4a4a')
/**
 * The ammo counts' drop shadow color, from the weapon slot screen (f79ae875: the magazine #edcb308a
 * and the reserve #e4818e4c, both `prop_drop_shadow_enabled` 1, offset (2, 2) and radius 2 canvas
 * units): linear 0.184 grey at alpha 1. Their `prop_drop_shadow_gamma` 0.4 and `prop_drop_shadow_mode`
 * 1 are not decoded and not applied.
 */
export const AMMO_SHADOW_INK = cuiInk('#2f2f2f')

/**
 * hudTokens: the CSS tokens the game's colors set, encoded for the screen (`cuiInk`). The weapon
 * corner's tokens (`--replay-hud-weapon`, `-mag`, `-reserve`) come from its CUI chain at the HUD
 * Opacity setting instead (`weaponCornerInk.applyWeaponCornerInks`, set by `useReplay3dHudOpacity`).
 */
export function hudTokens(c: HudColors): Record<string, string> {
  return {
    '--replay-hud-on-dark': cuiInk(c.primary),
    '--replay-hud-shield-alert': cuiInk(c.critical),
    '--replay-hud-warning': cuiInk(c.warning),
    '--replay-hud-overshield': cuiInk(c.overshield),
    '--replay-hud-power': cuiInk(c.power),
    '--replay-hud-waypoint': cuiInk(c.waypoint),
  }
}

let pending: Promise<void> | null = null

/** ensureHudColors fetches the game's HUD colors once and sets the tokens on the document. */
export function ensureHudColors(): Promise<void> {
  if (pending) return pending
  pending = (async () => {
    try {
      const res = await fetch(serverUrl('/static/weapons-assets/halo_infinite/hud/hud-colors.json'))
      if (!res.ok) return
      const colors = parseHudColors(await res.json())
      if (!colors) return
      const root = document.documentElement.style
      for (const [k, v] of Object.entries(hudTokens(colors))) root.setProperty(k, v)
    } catch {
      // A set without the colors keeps the stylesheet's values.
    }
  })()
  return pending
}
