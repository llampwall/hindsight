// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * pingFeedLine — the ping line of the kill feed, as the game's own data draws it.
 *
 * THE GLYPH (CONFIRMED, `libtool text`): every ping line's string puts an inline icon between the
 * pinger's name and the rest: `5752b16e` "%zy%ps &killfeed_callout %s", `fa73402f`
 * "%zy%ps &killfeed_callout %ceEnemy% at %s", `8c756e20` "... %ceEnemy%", `52c8978a`
 * "... %ce%i Enemies%". `&killfeed_callout` names the kill feed atlas entry `callout` (the `bitd`
 * 8646f61a table into `bitm` 0302cad3, internal/weaponicons/killfeed.go): the built icon set's
 * `index.json` lists it as a `killfeed` entry with `nom_jeu: callout` (a 44x44 white mask). It is
 * inline in the line's one text widget (`cusc` 49050c80 `text` @28b5fb), so it takes the text's
 * height and its run's color (INFERRED from the reference frame `hud.killfeed`: as tall as the
 * text, in the name's color).
 *
 * THE OWN LINE (CONFIRMED, `libtool cui 49050c80`): an item's plate `#3defe80c` is shown by its
 * `backgroundvisible` and filled by the item enum `d39bd68c`: 1 -> cure #55624c75 argb(1, 0.447,
 * 0.612, 0.745) (blue), 0 and 2 -> the gray #b5660e21. The same enum shows the textured quad
 * `#6dac0aed` (bitm ddcfa2a6, a 1x1 white pixel: a flat white fill) at 1 and 2 and hides it at 0:
 * 6 units wide, `prop_margin_left` -12, the item's full height, in units where the line's text is
 * 36 (`GAME_TEXT.killFeed`). INFERRED from the reference frame `hud.killfeed`: the watched
 * player's own ping lines are enum 1 (the blue bar with the white edge mark, the name in white).
 * Which enum the followed player's own kill line takes is OPEN: the kill line keeps its gray plate.
 */
import { cuiInk } from '../ui/hudColors'
import { fetchIconIndex, type IconIndexEntry } from './damageTypeGlyph'
import { FEED_PLATE_GRAY_LINEAR } from './feedBackground'

/** The kill feed atlas entry the ping lines' `&killfeed_callout` names. */
export const PING_FEED_GLYPH_NAME = 'callout'

/** The built icon set's folder (`internal/weaponicons` OutDir, served under /static). */
const JEU_BASE = '/static/weapons-assets/halo_infinite/jeu/'

/** The blue plate fill (cure #55624c75), linear, as the 8-bit hex of its floats (`cuiInk` encodes it). */
export const FEED_PLATE_BLUE_LINEAR = '#729cbe'

/** The edge mark's box, in em of the line's text (36 units): 6 wide, 12 left of the item's box. */
export const FEED_EDGE_MARK = { width: 6 / 36, left: -12 / 36 } as const

/** pingGlyphUrlOf: the `callout` kill feed icon's URL in the built set's index entries, or null. */
export function pingGlyphUrlOf(entries: readonly IconIndexEntry[]): string | null {
  const e = entries.find((x) => x.style === 'killfeed' && x.nom_jeu === PING_FEED_GLYPH_NAME && !!x.file)
  return e?.file ? `${JEU_BASE}${e.file}` : null
}

let glyphUrl: string | null = null
let glyphPending: Promise<string | null> | null = null

/**
 * ensurePingGlyph: the ping glyph's URL from the built set's `index.json`, read once per session.
 * Null when the set does not name it: the line then draws no glyph (never a stand-in).
 */
export function ensurePingGlyph(): Promise<string | null> {
  if (!glyphPending) glyphPending = fetchIconIndex().then((entries) => (glyphUrl = pingGlyphUrlOf(entries)), () => null)
  return glyphPending
}

/** pingGlyphUrl: the glyph's URL once `ensurePingGlyph` resolved, else null. */
export function pingGlyphUrl(): string | null {
  return glyphUrl
}

/** How one ping line looks: whether it is the followed player's own, its name color, plate and edge mark. */
export interface PingLineLook {
  own: boolean
  /** The name's (and the glyph's) color: white on the own line, else the ally color given. */
  nameColor: string
  /** The plate's fill (linear hex for `cuiInk`) when the background mode shows it. */
  plateLinear: string
  /** Whether the white edge mark is drawn (the enum, not the background mode, shows it). */
  edge: boolean
}

/** pingLineLook: the line of a ping by `pingerXuid` while `followedXuid` is watched. */
export function pingLineLook(pingerXuid: string | null | undefined, followedXuid: string | null | undefined, allyColor: string): PingLineLook {
  const own = !!pingerXuid && !!followedXuid && pingerXuid === followedXuid
  return { own, nameColor: own ? '#ffffff' : allyColor, plateLinear: own ? FEED_PLATE_BLUE_LINEAR : FEED_PLATE_GRAY_LINEAR, edge: own }
}

/** The plate's CSS color for a look. */
export function pingPlateInk(look: PingLineLook): string {
  return cuiInk(look.plateLinear)
}
