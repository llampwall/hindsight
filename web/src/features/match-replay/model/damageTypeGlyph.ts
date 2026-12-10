// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * damageTypeGlyph.ts — the pickup prompt's damage-type glyph: which frame of the glyph atlas a
 * weapon uses, and the color the game tints it (Library docs/research/hud-pickup-prompt.md,
 * 2026-11-27 addendum, parts A.1/A.2 and B.1).
 *
 * THE ATLAS: `interactpromptdc` (d6f43a04)'s own glyph widget (`42a99cc1`) sources `bitm
 * 195169f5`, a 7-record 64x64 BC7 atlas already BOXED — each frame's alpha carries the glyph
 * shape (A=255) seated inside a ~14%-opacity square backing tile (A=35..37), so one tint paints
 * both the bright glyph and its dim box. `internal/weaponicons/hudicon.go` writes it as
 * `dmgtile-00.png` .. `dmgtile-06.png` (frame 0 None .. 6 Melee/Fist), next to the unboxed
 * `0afb6816` pair (`dmgglyph-NN.png`, used by the weapon-corner HUD screens instead — not drawn
 * here).
 *
 * THE COLOR TABLE, read off `d6f43a04`'s own CUI binding (`StateGroups[1]`, `HUDColorTable` cure
 * `0xb1241e79`): frames 0 (None) and 6 (Melee/Fist) have no color entry, and the game hides the
 * glyph box for both (`prop_visible = 0`) — drawn as no glyph at all here, matching that.
 *
 * THE PER-WEAPON FRAME comes from the built icon set's own `index.json` (`internal/weaponicons/
 * build.go`'s `damage_type` field, `damagetype.go`'s three-case read), keyed by the SAME atlas
 * index already baked into a weapon's `contour`/`silhouette`/`hudline`/`hudbody` icon URL
 * (`weaponFullIcon.ts`'s pattern) — not by weapon key, so no extra per-weapon table is needed on
 * this side.
 */
import { serverUrl } from '@/lib/api/client'

/** Damage type values, matching internal/weaponicons/damagetype.go's Go constants. */
export const DAMAGE_NONE = 0
export const DAMAGE_KINETIC = 1
export const DAMAGE_PLASMA = 2
export const DAMAGE_HARDLIGHT = 3
export const DAMAGE_SHOCK = 4
export const DAMAGE_POWER = 5
export const DAMAGE_MELEE = 6

/**
 * DAMAGE_TYPE_COLOR: the exact ARGB the game's `HUDColorTable` (`cure 0xb1241e79`) binds to each
 * damage type, hex (alpha dropped, all five are opaque). Frames 0 and 6 are deliberately absent:
 * the game draws no glyph for them (see the file header).
 */
export const DAMAGE_TYPE_COLOR: Readonly<Record<number, string>> = {
  [DAMAGE_KINETIC]: '#e4b318', // "ammo_kinetic", cure name hash 0x8a0b5d13
  [DAMAGE_PLASMA]: '#24a8ff', // "ammo_plasma", 0x55d2bd7d
  [DAMAGE_HARDLIGHT]: '#ff9cdd', // "ammo_hardlight", 0xb1d0f8ac
  [DAMAGE_SHOCK]: '#00fffb', // "ammo_shock", 0x32353fbc
  [DAMAGE_POWER]: '#fae5b6', // "ammo_power", 0xb3d34ca8
}

const jeuBase = (): string => serverUrl('/static/weapons-assets/halo_infinite/jeu/')
const DAMAGE_TILE_SEG = 'dmgtile-'
const ICON_INDEX_RE = /\/jeu\/(?:contour|silhouette|hudline|hudbody)-(\d+)\.png$/

/** damageGlyphUrl: the boxed glyph atlas's URL for one frame (0-6). */
export function damageGlyphUrl(frame: number): string {
  return `${jeuBase()}${DAMAGE_TILE_SEG}${String(frame).padStart(2, '0')}.png`
}

/**
 * damageGlyphCornerUrl: the unboxed glyph atlas's URL (`0afb6816`, `dmgglyph-NN.png`) for one frame
 * (0-6): the one the weapon screen (`cusc` f79ae875, widget 0x6a9a81aa) draws in the name tag's chip.
 */
export function damageGlyphCornerUrl(frame: number): string {
  return `${jeuBase()}dmgglyph-${String(frame).padStart(2, '0')}.png`
}

/** iconIndexFromUrl: the atlas index baked into a weapon icon URL ("…/jeu/contour-07.png" -> 7,
 *  any of the four built styles), or null when the URL does not carry one (a hand-drawn icon). */
export function iconIndexFromUrl(url: string | null | undefined): number | null {
  if (!url) return null
  const m = ICON_INDEX_RE.exec(url)
  return m ? Number(m[1]) : null
}

/** One entry of the built icon set's `index.json`, the fields this module reads. */
interface IconIndexEntry {
  index: number
  style: string
  damage_type?: number
}

let cached: Promise<Map<number, number>> | null = null

/**
 * fetchDamageTypeIndex fetches the built icon set's `index.json` once per session and caches
 * (icon atlas index) -> (damage type 0-6), from its `contour` entries only (the index is shared
 * with `silhouette`/`hudline`/`hudbody`, which carry no `damage_type` field of their own). A set
 * built before damage types existed, or a fetch failure, resolves to an empty map rather than
 * throwing: the prompt then draws no glyph, never a wrong one.
 */
export function fetchDamageTypeIndex(): Promise<Map<number, number>> {
  if (!cached) {
    cached = fetch(`${jeuBase()}index.json`)
      .then((res) => (res.ok ? (res.json() as Promise<IconIndexEntry[]>) : []))
      .then((entries) => {
        const m = new Map<number, number>()
        for (const e of entries) if (e.style === 'contour' && e.damage_type !== undefined) m.set(e.index, e.damage_type)
        return m
      })
      .catch(() => new Map<number, number>())
  }
  return cached
}

/** damageTypeForIconUrl: the damage type (0-6) a weapon icon URL's own atlas index maps to in
 *  `byIndex` (from `fetchDamageTypeIndex`), or null when the URL has no index or the index has no
 *  entry (a set built before damage types existed). */
export function damageTypeForIconUrl(url: string | null | undefined, byIndex: ReadonlyMap<number, number>): number | null {
  const idx = iconIndexFromUrl(url)
  return idx === null ? null : byIndex.get(idx) ?? null
}
