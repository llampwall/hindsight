// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponCornerState.ts — the weapon corner's run-time values as one state object, and what a painter
 * draws of the layout record for it (`cornerPrims`), split into a `static` layer (rules, icons, slot
 * glyphs: changes on a swap, a pickup, a slot change) and a `live` layer (digits, slot counts, name
 * tag: changes on a shot), each with a key that changes exactly when its picture does.
 *
 * Drawn from the record, never from a list of known widgets: every widget is drawn by its TYPE at
 * its rectangle. Anything the record lacks for a widget (a bitmap, a tint, a typeface, points) is not
 * drawn and is listed in `skipped` with the reason, so the gap shows and is fixed in the export or
 * the Library. Pure functions only (no DOM): `ui/weaponCornerPaint.ts` paints the primitives.
 */
import { ammoText } from './batteryGauge'
import type { EquipmentSlot } from './equipmentSlotHud'
import type { HudAmmo, HudGrenade } from './hud3d_logic'
import { quadAlpha, TYPEFACES, type Argb, type Mat, type ReticlePrim } from './reticleScreens'
import { type CornerLayout, type CornerRect, type CornerState, type CornerWidget, cornerDigits, cornerRects, cornerCase } from './weaponCornerLayout'

/** The corner's inks (sRGB `#rrggbb`), as `ui/weaponCornerInk.weaponCornerInks` computes them. */
export interface CornerInks { icon: string; mag: string; reserve: string }

/** One ability slot: filled or not, the glyph art key the caller resolves, and its count. */
export interface CornerSlotState { filled: boolean; glyph: string | null; count: number | null }

/** Everything the corner shows that the record does not hold. */
export interface WeaponCornerState {
  /** The weapon in hand: its UI sprite index (the icon atlas frame), null when not known. */
  held: { sprite: number | null } | null
  /** The stowed weapon (not drawn yet: which cradle instance shows it is not in the record). */
  stowed: { sprite: number | null } | null
  /** The counts as shown: magazine | reserve, or a single count (`reserve` null). */
  ammo: { magazine: string; reserve: string | null } | null
  /** The run-time padding count of the bound digits (INFERRED: the magazine size's digit count). */
  padding: number
  slots: { grenade: CornerSlotState; equipment: CornerSlotState }
  nameTag: { text: string; opacity: number } | null
  /** The HUD Opacity setting (0 to 200). */
  hudOpacity: number
  inks: CornerInks
}

/** The fields of `readHud`'s answer the corner reads. */
export interface CornerHudReading {
  weaponId?: string
  ammo?: HudAmmo
  grenade: HudGrenade
  equipment: EquipmentSlot | null
  away: { id: string } | null
  nameTag: { text: string; opacity: number } | null
}

/** What the mapping needs besides the reading: the record's and the game data's lookups. */
export interface CornerStateInputs {
  /** A weapon id's UI sprite index (the icon atlas frame), null when not known. */
  spriteOf: (weaponId: string) => number | null
  /** The weapon in hand's magazine size (`WeaponReticle.magazine`), null when not known. */
  magazineSize: number | null
  hudOpacity: number
  inks: CornerInks
  /** Art keys of a grenade rank's and an equipment rank's slot glyph. */
  grenadeGlyph?: (rank: number) => string | null
  equipmentGlyph?: (rank: number) => string | null
}

/**
 * weaponCornerState: the state from `readHud`'s reading (the same derivation the DOM corner draws:
 * `ammoText` for the main count, the reserve beside a magazine count only, the grenade slot empty at
 * a count of 0, the equipment slot empty without equipment, the name tag as read). Null without a
 * reading (dead, no player).
 */
export function weaponCornerState(r: CornerHudReading | null, inp: CornerStateInputs): WeaponCornerState | null {
  if (!r) return null
  const main = ammoText(r.ammo)
  const reserve = r.ammo?.pct == null && r.ammo?.mag != null && r.ammo?.res != null ? String(r.ammo.res) : null
  const grenadeFilled = r.grenade.count > 0
  return {
    held: r.weaponId ? { sprite: inp.spriteOf(r.weaponId) } : null,
    stowed: r.away ? { sprite: inp.spriteOf(r.away.id) } : null,
    ammo: main != null ? { magazine: main, reserve } : null,
    padding: inp.magazineSize != null && inp.magazineSize > 0 ? String(Math.round(inp.magazineSize)).length : 0,
    slots: {
      grenade: { filled: grenadeFilled, glyph: grenadeFilled ? inp.grenadeGlyph?.(r.grenade.rank) ?? null : null, count: grenadeFilled ? r.grenade.count : null },
      equipment: { filled: !!r.equipment, glyph: r.equipment ? inp.equipmentGlyph?.(r.equipment.rank) ?? null : null, count: r.equipment?.uses ?? null },
    },
    nameTag: r.nameTag,
    hudOpacity: inp.hudOpacity,
    inks: inp.inks,
  }
}

// ---- what the record draws ---------------------------------------------------------------------

export type CornerLayer = 'static' | 'live'

/** A widget (or a case entry: `icon:active`, `icon:away`) the painter did not draw, and why. */
export interface CornerSkip { id: string; name: string; type: string; layer: CornerLayer; reason: string }

export interface CornerPrims {
  /** Primitives in HUD canvas units (absolute), in record order, for `paintReticleScreen`. */
  prims: ReticlePrim[]
  /** The image key and canvas rectangle each image primitive draws (tests, art warm-up). */
  drawn: { id: string; image: string; rect: CornerRect }[]
  skipped: CornerSkip[]
}

/** The layout state the case tables read. */
export function cornerLayoutState(s: WeaponCornerState): CornerState {
  return {
    away: s.stowed !== null,
    grenadeFilled: s.slots.grenade.filled,
    equipmentFilled: s.slots.equipment.filled,
    magDigits: s.ammo ? [...s.ammo.magazine].length : 0,
    resDigits: s.ammo?.reserve ? [...s.ammo.reserve].length : 0,
    spriteIndex: s.held?.sprite ?? null,
    awaySpriteIndex: s.stowed?.sprite ?? null,
  }
}

/** Containers place children and draw nothing (as `cornerRegion` leaves them out). */
const isContainer = (type: string) => type.endsWith('container_widget') || type === 'viewonlylistwidget' || type === 'viewonlylistitemwidget'
const QUAD_TYPES = new Set(['fui_textured_quad_widget', 'fui_two_tone_gradient_quad_widget', 'fui_meter_two_tone_quad_widget'])

/** An image key as the served image lookup takes it (`reticleScreens`: frame 0 is the bare id). */
export const imageKey = (bitmap: string, frame: number) => (frame > 0 ? `${bitmap}#${frame}` : bitmap)

/** An sRGB `#rrggbb` ink as a primitive's color: the vertex decode and the canvas encode give it back. */
function inkRgba(hex: string, alpha: number): Argb {
  const h = hex.replace(/^#/, '')
  const c = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255
  return [c(0), c(2), c(4), alpha]
}

const at = (r: CornerRect): Mat => [1, 0, 0, 1, r[0], r[1]]

/** The digits of each count group, and which group (ink) a numeric display belongs to. */
function digitGroupOf(layout: CornerLayout, id: string): 'mag' | 'reserve' | null {
  if (layout.digitGroups.reserve.includes(id)) return 'reserve'
  if (layout.digitGroups.magazine.includes(id) || layout.digitGroups.single.includes(id)) return 'mag'
  return null
}

/** The rectangles the state selects: the base, the abilities and cradle cases, then the ammo case's. */
export function cornerStateRects(layout: CornerLayout, s: WeaponCornerState): { rects: Record<string, CornerRect>; icons: { active: CornerRect | null; away: CornerRect | null }; digits: ReturnType<typeof cornerDigits> } {
  const base = cornerRects(layout, cornerLayoutState(s))
  const digits = s.ammo ? cornerDigits(layout, s.ammo.magazine, s.ammo.reserve, s.padding) : null
  if (digits) for (const [id, r] of Object.entries(digits.rects)) base.rects[id] = r
  return { rects: base.rects, icons: base.icons, digits }
}

/**
 * cornerPrims: what `layer` draws for the state, each widget by its type at its rectangle:
 * - quads: their bitmap frame, tinted by the record's tint at the widget's opacity (no bitmap, a
 *   bitmap bound at run time, or no tint: skipped);
 * - text: the record's string in its typeface, size and justification (no typeface or string: skipped);
 * - numeric displays: the glyphs `cornerDigits` places, each the sheet image of its character, the
 *   padding glyphs at the padding opacity, in the count's ink (`inks.mag` / `inks.reserve`); a copy of
 *   a glyph at the same cell (the glow copy) is skipped, its light is in the count's ink;
 * - vector lines and polygons: skipped (the record has no points, stroke or color);
 * - containers: nothing.
 * The held weapon's icon is the record's icon box for its sprite (`cases.icons`) on the icon atlas
 * (`iconBitmap`) in `inks.icon`; the stowed weapon is always skipped until the record names its
 * cradle instance. Quads, text and the icon are `static`; numeric displays are `live`.
 */
export function cornerPrims(layout: CornerLayout, s: WeaponCornerState, layer: CornerLayer): CornerPrims {
  const { rects, icons, digits } = cornerStateRects(layout, s)
  const prims: ReticlePrim[] = []
  const drawn: CornerPrims['drawn'] = []
  const skipped: CornerSkip[] = []
  const skip = (id: string, w: Pick<CornerWidget, 'name' | 'type'>, l: CornerLayer, reason: string) => { if (l === layer) skipped.push({ id, name: w.name, type: w.type, layer: l, reason }) }
  const image = (id: string, bitmap: string, frame: number, rect: CornerRect, rgba: Argb) => {
    prims.push({ kind: 'image', bitmap: imageKey(bitmap, frame), m: at(rect), w: rect[2], h: rect[3], rgba, additive: false })
    drawn.push({ id, image: imageKey(bitmap, frame), rect })
  }

  for (const [id, w] of Object.entries(layout.widgets)) {
    if (isContainer(w.type)) continue
    const rect = rects[id] ?? w.rect
    const l: CornerLayer = w.type === 'fui_numeric_display' ? 'live' : 'static'
    if (l !== layer) continue
    if (w.type === 'fui_numeric_display') continue // drawn from the digit cells below
    // Collapsed in this case (a line may be zero across one side: only both zero is collapsed for it).
    const line = w.type === 'vectorlinewidget'
    if (line ? !(rect[2] > 0 || rect[3] > 0) : !(rect[2] > 0 && rect[3] > 0)) continue
    const op = w.opacity ?? 1
    if (QUAD_TYPES.has(w.type)) {
      if (w.type !== 'fui_textured_quad_widget') { skip(id, w, l, 'two-tone and meter colors are not in the record'); continue }
      if (!w.bitmap) { skip(id, w, l, 'no bitmap in the record'); continue }
      if (w.bitmap.boundBy) { skip(id, w, l, `bitmap bound at run time (${w.bitmap.boundBy})`); continue }
      if (!w.tint) { skip(id, w, l, 'no tint in the record'); continue }
      image(id, w.bitmap.bitmap, w.bitmap.spriteIndex, rect, [w.tint[1], w.tint[2], w.tint[3], quadAlpha(w.tint[0] * op)])
    } else if (w.type === 'fui_text_widget') {
      const t = w.text
      if (!t) { skip(id, w, l, 'no text style in the record'); continue }
      if (!t.typeface || !TYPEFACES[t.typeface]) { skip(id, w, l, t.typeface ? `typeface ${t.typeface} not known` : 'no typeface in the record'); continue }
      if (t.string === undefined) { skip(id, w, l, 'string bound at run time or not in the record'); continue }
      if (!w.tint) { skip(id, w, l, 'no tint in the record'); continue }
      const align = [0, 0.5, 1][Math.round(t.justify)] ?? 0
      prims.push({ kind: 'text', m: at(rect), w: rect[2], h: rect[3], rgba: [w.tint[1], w.tint[2], w.tint[3], Math.min(1, w.tint[0] * op)], additive: false, text: t.string, size: t.size, tracking: t.tracking, face: TYPEFACES[t.typeface], align, valign: 0.5 })
    } else if (w.type === 'vectorlinewidget' || w.type === 'vectorpolygonwidget') {
      skip(id, w, l, 'no points, stroke or color in the record')
    } else {
      skip(id, w, l, `type ${w.type} not drawn`)
    }
  }

  if (layer === 'static') {
    const keys = cornerCase(cornerLayoutState(s)).icons
    if (s.held) {
      const w = { name: 'held weapon icon', type: 'icon' }
      if (s.held.sprite === null) skip('icon:active', w, 'static', 'no sprite index for the weapon in hand')
      else if (!icons.active) skip('icon:active', w, 'static', `no icon box for sprite ${keys.active}`)
      else if (!layout.iconBitmap) skip('icon:active', w, 'static', 'no icon atlas (iconBitmap) in the record')
      else image('icon:active', layout.iconBitmap, s.held.sprite, icons.active, inkRgba(s.inks.icon, 1))
    }
    if (s.stowed) skip('icon:away', { name: 'stowed weapon', type: 'icon' }, 'static', 'which cradle instance shows the stowed weapon, and its inactive state, are not in the record')
  } else {
    // The digits: one glyph per cell (a second copy at the same cell is the glow copy).
    const owner = new Map<string, string>()
    const glowSkipped = new Set<string>()
    for (const g of digits?.glyphs ?? []) {
      const group = digitGroupOf(layout, g.widget)
      const w = layout.widgets[g.widget]
      const cellKey = `${group}|${g.cell.map((v) => v.toFixed(2)).join(',')}`
      const first = owner.get(cellKey)
      if (first !== undefined && first !== g.widget) {
        if (!glowSkipped.has(g.widget)) { glowSkipped.add(g.widget); skip(g.widget, w, 'live', 'a second copy at the same cells (glow): no tint in the record, its light is in the count ink') }
        continue
      }
      owner.set(cellKey, g.widget)
      if (g.image < 0 || !group) continue
      image(g.widget, g.bitmap, g.image, g.cell, inkRgba(group === 'reserve' ? s.inks.reserve : s.inks.mag, g.opacity))
    }
    if (s.ammo && !digits) skipped.push({ id: 'digits', name: 'ammo digits', type: 'fui_numeric_display', layer: 'live', reason: `no ammo case for "${s.ammo.magazine}" | "${s.ammo.reserve ?? ''}"` })
    for (const [k, slot] of Object.entries(s.slots)) {
      if (slot.filled && slot.count != null) skipped.push({ id: `count:${k}`, name: `${k} count`, type: 'count', layer: 'live', reason: 'no record widget is bound to the slot count' })
    }
    if (s.nameTag) skipped.push({ id: 'nametag', name: 'name tag', type: 'fui_text_widget', layer: 'live', reason: 'the name tag text widget has no typeface or string binding in the record' })
  }
  if (layer === 'static') {
    for (const [k, slot] of Object.entries(s.slots)) {
      if (slot.filled && slot.glyph) skipped.push({ id: `glyph:${k}`, name: `${k} glyph`, type: 'icon', layer: 'static', reason: 'no record widget is bound to the slot glyph' })
    }
  }
  return { prims, drawn, skipped }
}

/** cornerStaticKey: changes exactly when the static layer's picture can change. */
export function cornerStaticKey(layout: CornerLayout, s: WeaponCornerState): string {
  const ls = cornerLayoutState(s)
  const d = s.ammo ? cornerDigits(layout, s.ammo.magazine, s.ammo.reserve, s.padding) : null
  return JSON.stringify([cornerCase(ls).abilities, d?.key ?? null, s.held?.sprite ?? null, s.held ? 1 : 0, s.stowed?.sprite ?? null, s.stowed ? 1 : 0, s.slots.grenade.glyph, s.slots.equipment.glyph, s.inks.icon, s.hudOpacity])
}

/** cornerLiveKey: changes exactly when the live layer's picture can change. */
export function cornerLiveKey(layout: CornerLayout, s: WeaponCornerState): string {
  const d = s.ammo ? cornerDigits(layout, s.ammo.magazine, s.ammo.reserve, s.padding) : null
  return JSON.stringify([d?.key ?? null, s.ammo?.magazine ?? null, s.ammo?.reserve ?? null, s.padding, s.slots.grenade.count, s.slots.equipment.count, s.nameTag?.text ?? null, s.nameTag?.opacity ?? null, s.inks.mag, s.inks.reserve])
}

/**
 * cornerArtNeeded: every image key the state can draw, for a warm-up to decode at load: the static
 * quads' frames, the held icon's frame, and every frame of every digit sheet (a shot can show any
 * digit, so all of them).
 */
export function cornerArtNeeded(layout: CornerLayout, s: WeaponCornerState): string[] {
  const out = new Set<string>()
  for (const d of cornerPrims(layout, s, 'static').drawn) out.add(d.image)
  for (const w of Object.values(layout.widgets)) {
    const n = w.numeric
    if (!n) continue
    const frames = n.images > 0 ? n.images : n.characters.length
    for (let i = 0; i < frames; i++) out.add(imageKey(n.bitmap, i))
  }
  return [...out].sort()
}
