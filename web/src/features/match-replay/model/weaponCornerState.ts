// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponCornerState.ts — the weapon corner's run-time values as one state object, and what a painter
 * draws of the layout record for it (`cornerPrims`), split into a `static` layer (rules, icons, slot
 * glyphs: changes on a swap, a pickup, a slot change) and a `live` layer (digits, slot counts, name
 * tag: changes on a shot), each with a key that changes exactly when its picture does.
 *
 * Drawn from the record's `spec`, never from a list of known widgets: each widget draws what its spec
 * node says (a bitmap quad, a two-tone quad, a text, a line, a polygon) at its solved rectangle, its
 * running tint and opacity composed down the `parent` chain by the game's rules (Library
 * cui-colors-linear.md "The rules"). A property a binding drives takes the state's value by the
 * binding's name (`WeaponCornerState.bound`), else the record's normal-case value. Anything that
 * cannot be drawn for the state is listed in `skipped` with the reason; what the state leaves unseen
 * at rest (authored opacity 0 or hidden, collapsed rectangles) is listed in `hidden`. Pure functions
 * only (no DOM): `ui/weaponCornerPaint.ts` paints the primitives.
 */
import { ammoText } from './batteryGauge'
import type { EquipmentSlot } from './equipmentSlotHud'
import type { HudAmmo, HudGrenade } from './hud3d_logic'
import { hudOpacityAbove } from './hudOpacity'
import { defaultReal, expandTokens, formatNumber, linePrims, polygonPrims, quadAlpha, TYPEFACES, type Argb, type Mat, type ReticlePrim, type SpecBind, type SpecNode, type TextFace } from './reticleScreens'
import { type CornerLayout, type CornerRect, type CornerSlotKey, type CornerState, type CornerWidget, cornerDigits, cornerRects, cornerCase } from './weaponCornerLayout'

/** A bound value: a number, a string (a bitmap id, a count's text, a name), or null when the state has nothing there (an empty slot). */
export type CornerValue = number | string | null

/**
 * The data contexts of the corner's instances: the cradle's weapon slots (`f79ae875` x 3, Library
 * hud-layout.md 5.3: A and B under `@d359bf`, D under `@a6ddaa`; the weapon in hand draws in A, the
 * other in B), the two ability slots (`bd9fbb75` under `26dfe4da`, 5.6: left the grenade, right the
 * equipment), and the screen around them.
 */
export type CornerContext = 'held' | 'stowed' | 'objective' | 'grenade' | 'equipment' | 'screen'

/** One ability slot: filled or not, its glyph's sprite frame, and its count. */
export interface CornerSlotState { filled: boolean; sprite: number | null; count: number | null }

/** Everything the corner shows that the record does not hold. */
export interface WeaponCornerState {
  /** The weapon in hand: its UI sprite index (the icon atlas frame), null when not known. */
  held: { sprite: number | null } | null
  /** The stowed weapon: drawn in the other regular slot from the record's slot case. */
  stowed: { sprite: number | null } | null
  /** Which weapon slot case holds: `a` (A in hand, B empty), `a+b`, `b+a` (B in hand, A stowed), `d` (support or objective weapon in hand). */
  slot?: CornerSlotKey
  /** The counts as shown: magazine | reserve, or a single count (`reserve` null). */
  ammo: { magazine: string; reserve: string | null } | null
  /** The run-time padding count of the bound digits (AmmoDisplayDigitCount). */
  padding: number
  slots: { grenade: CornerSlotState; equipment: CornerSlotState }
  nameTag: { text: string; opacity: number } | null
  /** The HUD Opacity setting (0 to 200); the painter applies it (the root's `hudopacity` binding). */
  hudOpacity: number
  /** The bound values by context, by the Library's binding name (`CornerLayout.bindings[*].name`). */
  bound: Partial<Record<CornerContext, Readonly<Record<string, CornerValue>>>>
}

/** The fields of `readHud`'s answer the corner reads. */
export interface CornerHudReading {
  weaponId?: string
  ammo?: HudAmmo
  grenade: HudGrenade
  equipment: EquipmentSlot | null
  /** The stowed weapon; `weaponSlot` is its film emplacement (0 or 1, `weaponAway`). */
  away: { id: string; weaponSlot?: number } | null
  /** The film emplacement of the weapon in hand (0, 1, or 2 for an objective), when known. */
  heldSlot?: number
  nameTag: { text: string; opacity: number } | null
}

/**
 * cornerSlotOf: the weapon slot case for a reading. The cradle fills A then B with the regular
 * weapons in inventory order and never moves them; a swap only flips which is in hand (Library
 * hud-layout.md 5.3). INFERRED: the film's emplacement index (0, 1) is that inventory order, so the
 * weapon in emplacement 0 is slot A; emplacement 2 (an objective) is slot D. Without an emplacement
 * the documented default holds: the weapon in hand is in A.
 */
export function cornerSlotOf(r: Pick<CornerHudReading, 'away' | 'heldSlot'>): CornerSlotKey {
  if (r.heldSlot === 2) return 'd'
  if (!r.away) return 'a'
  return r.away.weaponSlot === 0 || r.heldSlot === 1 ? 'b+a' : 'a+b'
}

/** What the mapping needs besides the reading: the game data's lookups. */
export interface CornerStateInputs {
  /** A weapon id's UI sprite index (the built icon's `hudline-NN`, `iconIndexFromUrl`), null when not known. */
  spriteOf: (weaponId: string) => number | null
  /** The weapon in hand's magazine size (`WeaponReticle.magazine`), null when not known. */
  magazineSize: number | null
  hudOpacity: number
  /** An equipment rank's frame on the equipment atlas (`EQUIPMENT_SPRITE_BITMAP`, hud.go `hudSources`). */
  equipmentSprite?: (rank: number) => number | null
}

/** The weapon icon atlases (ItemInfo SpriteBitmap / AltSpriteBitmap, Library hud-layout.md 5.2). */
export const WEAPON_SPRITE_BITMAP = 'bc17adf1'
export const WEAPON_ALT_SPRITE_BITMAP = 'e39747c8'
/** The grenade atlases and frames (internal/weaponicons/hud.go: gggl grenades[i] UI display info). */
export const GRENADE_SPRITE_BITMAP = 'a2dcd69e'
export const GRENADE_ALT_SPRITE_BITMAP = 'baf9c258'
export const GRENADE_SPRITE_FRAMES: Readonly<Record<string, number>> = { Frag: 0, Plasma: 1, Spike: 2, Dynamo: 3 }
/**
 * Each grenade's damage type by its sprite frame: gggl 00000057 grenades[i]/UI display info[0]
 * "damage sprite index" (+0x54), CONFIRMED (`libtool tag 00000057 -grep sprite`): sprite 0 (Frag) 1
 * Kinetic, 1 (Plasma) 2 Plasma, 2 (Spike) 1 Kinetic, 3 (Dynamo) 4 Shock. The grenade slot's badge
 * `@db8416` (af8a25b4) takes it as its frame on the glyph atlas 0afb6816 (ItemDamageType, Library
 * hud-layout.md 5.6; the atlas's frames 0-6 are the damage types in this order, hud-pickup-prompt.md).
 */
export const GRENADE_DAMAGE_TYPES: Readonly<Record<number, number>> = { 0: 1, 1: 2, 2: 1, 3: 4 }
/** The equipment atlas: sprite and alt sprite are the same bitmap and frame (hud.go `hudAltSources`). */
export const EQUIPMENT_SPRITE_BITMAP = 'c6b7ad41'

/**
 * weaponCornerState: the state from `readHud`'s reading (the same derivation the DOM corner draws:
 * `ammoText` for the main count, the reserve beside a magazine count only, the grenade slot empty at
 * a count of 0, the equipment slot empty without equipment, the name tag as read), and the bound
 * values each context takes from it. Null without a reading (dead, no player).
 */
export function weaponCornerState(r: CornerHudReading | null, inp: CornerStateInputs): WeaponCornerState | null {
  if (!r) return null
  const main = ammoText(r.ammo)
  const percent = r.ammo?.pct != null
  const reserve = !percent && r.ammo?.mag != null && r.ammo?.res != null ? String(r.ammo.res) : null
  const padding = inp.magazineSize != null && inp.magazineSize > 0 ? String(Math.round(inp.magazineSize)).length : 0
  const heldSprite = r.weaponId ? inp.spriteOf(r.weaponId) : null
  const grenadeFilled = r.grenade.count > 0
  const grenadeSprite = grenadeFilled ? GRENADE_SPRITE_FRAMES[r.grenade.name] ?? null : null
  const equipmentSprite = r.equipment ? inp.equipmentSprite?.(r.equipment.rank) ?? null : null
  const state: WeaponCornerState = {
    held: r.weaponId ? { sprite: heldSprite } : null,
    stowed: r.away ? { sprite: inp.spriteOf(r.away.id) } : null,
    slot: cornerSlotOf(r),
    ammo: main != null ? { magazine: main, reserve } : null,
    padding,
    slots: {
      grenade: { filled: grenadeFilled, sprite: grenadeSprite, count: grenadeFilled ? r.grenade.count : null },
      equipment: { filled: !!r.equipment, sprite: equipmentSprite, count: r.equipment?.uses ?? null },
    },
    nameTag: r.nameTag,
    hudOpacity: inp.hudOpacity,
    bound: {},
  }
  state.bound = cornerBound(state)
  return state
}

/**
 * cornerBound: the bound values each context takes from the state (Library hud-layout.md 5.5, 5.6).
 * A value the state does not know is left out: the record's normal value then applies, or, for a
 * value that names the item itself (a sprite, a count's text), the widget is skipped as an open
 * binding.
 */
export function cornerBound(s: Omit<WeaponCornerState, 'bound'>): WeaponCornerState['bound'] {
  const weapon = (sprite: number | null, active: boolean): Record<string, CornerValue> => {
    const v: Record<string, CornerValue> = { IsWeaponSlotActive: active ? 1 : 0, IsWeaponSlotEmpty: 0, SpriteBitmap: WEAPON_SPRITE_BITMAP, AltSpriteBitmap: WEAPON_ALT_SPRITE_BITMAP }
    if (sprite !== null) { v.SpriteFrameIndex = sprite; v.AltSpriteFrameIndex = sprite }
    return v
  }
  const held: Record<string, CornerValue> = s.held ? weapon(s.held.sprite, true) : { IsWeaponSlotActive: 0, IsWeaponSlotEmpty: 1 }
  if (s.held && s.ammo) {
    held.CurrentAmmoInMagazineString = s.ammo.magazine
    held.ShowAmmoAsPercentage = s.ammo.reserve === null && s.ammo.magazine.endsWith('%') ? 1 : 0
    if (s.ammo.reserve !== null) { held.ReserveAmmoString = s.ammo.reserve; held.HasInfiniteAmmo = 0 }
    held.AmmoDisplayDigitCount = s.padding
    held.ShowAmmo = 1
  } else if (s.held) held.ShowAmmo = 0
  if (s.held && s.nameTag) held.Name = s.nameTag.text
  // An empty slot holds no item and no deployments: State 0 (INFERRED AbilityState Empty, the enum's
  // first name; Library hud-layout.md 5.6) enters the record's state `@9c9dbf` (the slot root dimmed
  // to a dark tint at 0.7), and NumberOfDeployments 0 enters `@48cda7` (label 0.25, icon group 0.65).
  const slot = (st: CornerSlotState, bitmap: string, alt: string, damage?: Readonly<Record<number, number>>): Record<string, CornerValue> => {
    if (!st.filled) return { SpriteBitmap: null, AltSpriteBitmap: null, SpriteFrameIndex: null, NumberOfDeployments: 0, State: 0, HasUnlimitedEnergy: 0, ...(damage ? { ItemDamageType: null } : {}) }
    const v: Record<string, CornerValue> = { SpriteBitmap: bitmap, AltSpriteBitmap: alt, HasUnlimitedEnergy: 0 }
    if (st.sprite !== null) v.SpriteFrameIndex = st.sprite
    if (st.count !== null) v.NumberOfDeployments = st.count
    // The item's damage type (the badge's frame), from its UI display info (`GRENADE_DAMAGE_TYPES`).
    if (damage && st.sprite !== null && damage[st.sprite] !== undefined) v.ItemDamageType = damage[st.sprite]
    return v
  }
  return {
    held,
    stowed: s.stowed ? weapon(s.stowed.sprite, false) : { IsWeaponSlotActive: 0, IsWeaponSlotEmpty: 1 },
    objective: { IsWeaponSlotActive: 0, IsWeaponSlotEmpty: 1 },
    grenade: slot(s.slots.grenade, GRENADE_SPRITE_BITMAP, GRENADE_ALT_SPRITE_BITMAP, GRENADE_DAMAGE_TYPES),
    equipment: slot(s.slots.equipment, EQUIPMENT_SPRITE_BITMAP, EQUIPMENT_SPRITE_BITMAP),
  }
}

// ---- what the record draws ---------------------------------------------------------------------

export type CornerLayer = 'static' | 'live'

/** A widget the painter did not draw, and why. */
export interface CornerSkip { id: string; name: string; type: string; layer: CornerLayer; reason: string }

export interface CornerPrims {
  /** Primitives in HUD canvas units (absolute), in record order, for `paintReticleScreen`. */
  prims: ReticlePrim[]
  /** The image key and canvas rectangle each image primitive draws (tests, art warm-up). */
  drawn: { id: string; image: string; rect: CornerRect }[]
  /** Widgets that should show for the state but are not drawn: the reason names the gap or the state that hides them. */
  skipped: CornerSkip[]
  /** Widgets the state leaves unseen at rest (authored opacity 0 or not visible above or at them, collapsed rectangles). */
  hidden: CornerSkip[]
}

const drawOrders = new WeakMap<CornerLayout, string[]>()

/**
 * cornerDrawOrder: the widget ids in the screen's draw order: depth first from the roots, each
 * widget's children by their spec node's `order` (the element's index under its parent), so a later
 * sibling draws over an earlier one. The record keys widgets by id hash, so its key order is no order:
 * the held icon's dark fill `@cb182e` (order 2) drew over its light fill `@3c4b57` (order 3) by it.
 * INFERRED: the CUI draws children in ascending `order` (Library hud-layout.md 5.5 lists the icon's
 * quads in that order, glow, dark fill, fill, line art).
 */
export function cornerDrawOrder(layout: CornerLayout): string[] {
  const done = drawOrders.get(layout)
  if (done) return done
  const kids = new Map<string, string[]>()
  const roots: string[] = []
  for (const [id, w] of Object.entries(layout.widgets)) {
    if (w.parent && layout.widgets[w.parent]) {
      const list = kids.get(w.parent)
      if (list) list.push(id)
      else kids.set(w.parent, [id])
    } else roots.push(id)
  }
  const orderOf = (id: string) => {
    const w = layout.widgets[id]
    const n = w.node ? layout.spec.nodes[w.node] ?? layout.spec.nodes[w.node.split('/')[0]] : undefined
    const o = (n as { order?: number } | undefined)?.order
    return typeof o === 'number' ? o : 0
  }
  const byOrder = (a: string, b: string) => orderOf(a) - orderOf(b) || (a < b ? -1 : a > b ? 1 : 0)
  const out: string[] = []
  const seen = new Set<string>()
  const walk = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    out.push(id)
    for (const c of (kids.get(id) ?? []).sort(byOrder)) walk(c)
  }
  for (const r of roots.sort(byOrder)) walk(r)
  // A cycle's members (never in a sound record) still draw, after the rest.
  for (const id of Object.keys(layout.widgets)) walk(id)
  drawOrders.set(layout, out)
  return out
}

/**
 * stateEntered: whether a visual state's trigger holds for the bound value `v`. Conversion 1: `v` is
 * 0; none or 0: `v` is not 0; 2: every comparison in `cmp` holds (operator 0 equal, CONFIRMED by the
 * State group's distinct values 0, 2, 3, 4, 5; 3 at most and 5 greater, INFERRED from the
 * NumberOfDeployments pair the Library reads as "== 0" and "> 0", hud-layout.md 5.6). Any other
 * conversion or operator, or conversion 2 without its comparisons (a record before format 18), is
 * not evaluated (false).
 */
export function stateEntered(trigger: Pick<SpecBind, 'conv' | 'cmp'>, v: number): boolean {
  const conv = trigger.conv ?? 0
  if (conv === 1) return v === 0
  if (conv === 0) return v !== 0
  if (conv !== 2 || !trigger.cmp || trigger.cmp.length === 0) return false
  return trigger.cmp.every(([op, x]) => (op === 0 ? v === x : op === 3 ? v <= x : op === 5 ? v > x : false))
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
    slot: s.slot ?? (s.stowed ? 'a+b' : 'a'),
  }
}

/** Containers place children and draw nothing (as `cornerRegion` leaves them out). */
const isContainer = (type: string) => type.endsWith('container_widget') || type === 'viewonlylistwidget' || type === 'viewonlylistitemwidget'

/** An image key as the served image lookup takes it (`reticleScreens`: frame 0 is the bare id). */
export const imageKey = (bitmap: string, frame: number) => (frame > 0 ? `${bitmap}#${frame}` : bitmap)

/** The rectangles the state selects: the base, the abilities and cradle cases, then the ammo case's. */
export function cornerStateRects(layout: CornerLayout, s: WeaponCornerState): { rects: Record<string, CornerRect>; icons: { active: CornerRect | null; away: CornerRect | null }; digits: ReturnType<typeof cornerDigits> } {
  const base = cornerRects(layout, cornerLayoutState(s))
  const digits = s.ammo ? cornerDigits(layout, s.ammo.magazine, s.ammo.reserve, s.padding) : null
  if (digits) for (const [id, r] of Object.entries(digits.rects)) base.rects[id] = r
  return { rects: base.rects, icons: base.icons, digits }
}

/** `prop_alpha_blend_mode` Additive (41) and Multiply (2), as `reticleScreens` reads them. */
const ALPHA_ADDITIVE = 41
const ALPHA_MULTIPLY = 2
/** The HUD default face for an unset typeface (`reticleScreens` DEFAULT_FACE, INFERRED there). */
const DEFAULT_FACE: TextFace = { family: 'Normative Pro', weight: 400 }
/** Bound values that name the item itself: the record's normal value is its example weapon's, never a stand-in. */
const ITEM_VALUES = new Set(['SpriteFrameIndex', 'AltSpriteFrameIndex', 'SpriteBitmap', 'AltSpriteBitmap', 'CurrentAmmoInMagazineString', 'ReserveAmmoString', 'Name'])
/** Bound properties that place or route (the solver applied them) rather than change the picture. */
const LAYOUT_PROPS = new Set(['prop_data_context', 'prop_if', 'prop_trigger', 'prop_padding_top', 'prop_item_source', 'prop_maximum_width', 'asciitext', 'paddingcount'])

/**
 * The ability slot's item list `@d2ecc0` (viewonlylistwidget, max 4, item source ItemTypesAvailableList
 * `#c29ca41e`): one item `@badfb6` per item type the slot carries (Library hud-layout.md 5.6, INFERRED
 * one per grenade type), its dash `@37bdf7` over the rim `@690803`. Each item's own context is
 * `#6dd6e2eb`, and its state group `#ff166980` sets the dash white at 1.5 on `#68fcfe62` and grey 0.63
 * at 0.5 on `#07443b0b` (names not found). A slot in a film carries one type, so its one item is the
 * selected one (INFERRED: the game's frames show both dashes bright with both slots filled, and none
 * under an empty slot, whose list is empty).
 */
const LIST_ITEM_CONTEXT = '#6dd6e2eb'
const LIST_ITEM_VALUES: Readonly<Record<string, number>> = { '#68fcfe62': 1, '#07443b0b': 0 }

/** The slot roots and cradle roots by their template-local ids in the solver's record names. */
const SLOT_ROOT = /@e383dc\b.*\[bd9fbb75\]/
const CRADLE_ROOT = /@f61b17\b.*\[f79ae875\]/
/** SwapSlotA's root (Library hud-layout.md 5.3 table; A against B OPEN there, both lay out the same). */
const SWAP_SLOT_A = /^#e2adf064\b/

/** What a widget's chain gives it: running opacity and tint, its context, and why it does not draw (if so). */
interface Chain { op: number; ink: Argb; ctx: CornerContext; hidden?: string; stateHides?: string }

type Resolved = { value: CornerValue | undefined; name: string; open: boolean }

/**
 * cornerPrims: what `layer` draws for the state. Per widget, from the root down its `parent` chain
 * (Library cui-colors-linear.md "The rules", CONFIRMED in the exe):
 * - running opacity = own opacity x the parent's, unclamped; a widget under (or at) an authored
 *   opacity 0 or `prop_visible` 0 is `hidden`, one under a bound `prop_visible` the state turns off is
 *   `skipped` with the binding's name and value;
 * - running tint: own tint white by default; mode 0 parent x own, mode 1 (and 2) lerp parent -> own
 *   by `prop_tint_blend_alpha` (default 0.5), any other mode own replaces parent.
 * Then by the node's type at the solved rectangle: textured quads (bitmap and frame, bound ones
 * from the state), two-tone quads (left and right colors, meter, edge), text (its formatter's number
 * or its string, typeface, size, justification), lines and polygons (`linePrims`, `polygonPrims`),
 * and numeric displays from the digit cells `cornerDigits` places (drawn and glow copies alike,
 * each in its own chain's ink; padding glyphs at the padding opacity). Numeric displays and texts
 * whose value is bound are `live`; everything else is `static`. The weapon slots' sprite quads take
 * the record's icon box for the sprite (`cases.icons`). The stowed weapon draws from the slot case
 * (`cases.slots`: rectangles and opacities after its states) with the tint its entered states set
 * (`spec.states`); without slot cases it is skipped.
 */
export function cornerPrims(layout: CornerLayout, s: WeaponCornerState, layer: CornerLayer): CornerPrims {
  const { rects, icons, digits } = cornerStateRects(layout, s)
  const prims: ReticlePrim[] = []
  const drawn: CornerPrims['drawn'] = []
  const skipped: CornerSkip[] = []
  const hidden: CornerSkip[] = []
  const nodes = layout.spec.nodes
  const binds = new Map<string, SpecBind>()
  for (const b of layout.spec.binds) {
    const key = `${b.target}|${b.prop}`
    // A prop bound from several screens: the corner's own binding (the record's name table) wins.
    if (!binds.has(key) || layout.bindings[b.source]) binds.set(key, b)
  }
  const nodeOf = (w: CornerWidget): SpecNode | undefined => (w.node ? nodes[w.node] : undefined)
  const bindOf = (w: CornerWidget, prop: string): SpecBind | undefined => (w.node ? binds.get(`${w.node.split('/')[0]}|${prop}`) : undefined)

  // The context of each instance root, then of every widget by its nearest root.
  const rootCtx = new Map<string, CornerContext>()
  const slotRoots = Object.entries(layout.widgets).filter(([, w]) => SLOT_ROOT.test(w.name)).sort((a, b) => a[1].rect[0] - b[1].rect[0])
  slotRoots.forEach(([id], i) => rootCtx.set(id, i === 0 ? 'grenade' : 'equipment'))
  // The weapon slots by the record's instances: the case names the slot in hand and the stowed one.
  const si = layout.slotInstances
  const slotKey = cornerLayoutState(s).slot ?? 'a'
  const slotCase = layout.cases.slots?.[slotKey]
  const slotCtx = (inst: string | undefined): CornerContext | undefined => {
    if (!si || !inst) return undefined
    const inHand = slotKey === 'd' ? si.d : slotKey === 'b+a' ? si.b : si.a
    if (inst === inHand) return 'held'
    if (inst === si.a || inst === si.b) return 'stowed'
    if (inst === si.d) return 'objective'
    return undefined
  }
  for (const [id, w] of Object.entries(layout.widgets)) {
    if (!CRADLE_ROOT.test(w.name)) continue
    const parent = w.parent ? layout.widgets[w.parent] : undefined
    rootCtx.set(id, slotCtx(w.instance) ?? (parent && /@a6ddaa\b/.test(parent.name) ? 'objective' : SWAP_SLOT_A.test(w.name) ? 'held' : 'stowed'))
  }

  const resolve = (w: CornerWidget, ctx: CornerContext, prop: string): Resolved | null => {
    const b = bindOf(w, prop)
    if (!b) return null
    const named = layout.bindings[b.source]
    if (!named) return { value: undefined, name: b.source, open: true }
    const own = s.bound[ctx]
    let value: CornerValue | undefined = own && named.name in own ? own[named.name] : undefined
    if (value === undefined && !ITEM_VALUES.has(named.name)) value = named.normal
    if (typeof value === 'number' && b.conv === 1) value = value === 0 ? 1 : 0
    return { value, name: named.name, open: value === undefined }
  }

  // The color-setting visual states (`spec.states`): a state is entered in a widget's context when its
  // trigger's named binding holds there (conversion 1: the value is 0; none or 0: the value is not 0;
  // any other conversion or a trigger from a non-context element is not evaluated), and sets its tracks' settled
  // (last key) colors on their elements. The stowed slot's grey `@d39bf8` tint is state `75380a` on
  // IsWeaponSlotActive with conversion 1 (Library hud-layout.md 5.7); the solver applied its reals.
  // Conversion 2 compares the value with each (operator, value) pair (`cmp`, HUD data format 18):
  // `stateEntered`. Its states also set reals: in the ability slots (whose record opacities are the
  // rest values, no state applied) a state's settled opacity and visibility are applied too
  // (`stateReal`); the weapon slots' come from the solver's slot cases.
  const stateTrack = (w: CornerWidget, ctx: CornerContext, prop: string, color: boolean): number[] | undefined => {
    const node = w.node?.split('/')[0]
    if (!node) return undefined
    let out: number[] | undefined
    for (const st of layout.spec.states) {
      const tr = st.anim.tracks?.find((t) => !!t.color === color && t.node === node && t.prop === prop && t.keys.length > 0)
      // A data-context trigger (`ctx`) names its context element in `sourceNode` and is read by name;
      // one from another element (an expression, an animator) is not evaluated here.
      if (!tr || (st.trigger.sourceNode && !st.trigger.ctx)) continue
      // An item of the ability slot's type list reads its own item's fields: the slot's one item is selected.
      if (st.trigger.sourceType === LIST_ITEM_CONTEXT) {
        const v = abilityCtx(ctx) && s.slots[ctx as 'grenade' | 'equipment'].filled ? LIST_ITEM_VALUES[st.trigger.source] : undefined
        if (v === undefined || !stateEntered(st.trigger, v)) continue
        out = tr.keys[tr.keys.length - 1]
        continue
      }
      const named = layout.bindings[st.trigger.source]
      if (!named) continue
      const own = s.bound[ctx]
      const v = own && named.name in own ? own[named.name] : named.normal
      if (typeof v !== 'number' || !stateEntered(st.trigger, v)) continue
      out = tr.keys[tr.keys.length - 1]
    }
    return out
  }
  const stateColor = (w: CornerWidget, ctx: CornerContext, prop: string): Argb | undefined => {
    const k = stateTrack(w, ctx, prop, true)
    return k && k.length >= 5 ? [k[1], k[2], k[3], k[4]] : undefined
  }
  const abilityCtx = (ctx: CornerContext) => ctx === 'grenade' || ctx === 'equipment'
  const stateReal = (w: CornerWidget, ctx: CornerContext, prop: string): number | undefined => {
    if (!abilityCtx(ctx)) return undefined
    const k = stateTrack(w, ctx, prop, false)
    return k && k.length >= 2 && Number.isFinite(k[1]) ? k[1] : undefined
  }
  // A two-tone quad's meter and edge filter after its instance's entered states, in every context: the
  // solver's slot cases carry rectangles and opacities only, so the stowed fill `@3c4b57` took its rest
  // meter 0.22 / edge 0.4 (mostly clear) where the inactive state `75380a` sets meter 1 / edge 0, the
  // solid silhouette (Library hud-layout.md 5.4).
  const stateMeter = (w: CornerWidget, ctx: CornerContext, prop: string): number | undefined => {
    const k = stateTrack(w, slotCtx(w.instance) ?? ctx, prop, false)
    return k && k.length >= 2 && Number.isFinite(k[1]) ? k[1] : undefined
  }

  const chains = new Map<string, Chain>()
  const chainOf = (id: string, depth = 0): Chain => {
    const done = chains.get(id)
    if (done) return done
    const w = layout.widgets[id]
    const up: Chain = w.parent && layout.widgets[w.parent] && depth < 64 ? chainOf(w.parent, depth + 1) : { op: 1, ink: [1, 1, 1, 1], ctx: 'screen' }
    const n = nodeOf(w)
    const ctx = rootCtx.get(id) ?? up.ctx
    const real = (prop: string) => n?.r?.[prop] ?? defaultReal(prop)
    // The slot case's own opacity after its states (the stowed slot's 0.75 root, its fill at 1); an
    // ability slot's entered state's (the empty slot's root at 0.7).
    const own = slotCase?.opacity[id] ?? stateReal(w, ctx, 'prop_opacity') ?? w.opacity ?? real('prop_opacity')
    // The HUD Opacity: the HUD canvas container `@89d7bc` (e84a6b22) binds `hudopacity` to its opacity
    // (the record's binds; hudOpacity.ts, CONFIRMED). The HUD group's alpha (the 3D slot's gain) takes
    // the factor's part up to 1, so the part above 1 (`hudOpacityAbove`) multiplies down here,
    // unclamped: at the menu's maximum (200) every quad draws at twice its running opacity, which the
    // quad program turns into brightness (`quadAlpha`; Library cui-colors-linear.md: the magazine
    // digits saturate to white at H 2).
    const hud = bindOf(w, 'prop_opacity')?.source === 'hudopacity' ? hudOpacityAbove(s.hudOpacity) : 1
    const op = up.op * Math.max(0, own) * hud
    // A state's trigger reads its own instance's data context (the slot root `@d39bf8` sits above the
    // cradle root that names the widget context).
    const t = stateColor(w, slotCtx(w.instance) ?? ctx, 'prop_tint_color') ?? n?.c?.prop_tint_color ?? [1, 1, 1, 1]
    const mode = real('prop_tint_blend_mode')
    const wt = n?.r?.prop_tint_blend_alpha ?? 0.5
    const p = up.ink
    const ink: Argb = mode === 0 ? [p[0] * t[0], p[1] * t[1], p[2] * t[2], p[3] * t[3]]
      : mode === 1 || mode === 2 ? [p[0] + (t[0] - p[0]) * wt, p[1] + (t[1] - p[1]) * wt, p[2] + (t[2] - p[2]) * wt, p[3] + (t[3] - p[3]) * wt]
      : [t[0], t[1], t[2], t[3]]
    const c: Chain = { op, ink, ctx, hidden: up.hidden, stateHides: up.stateHides }
    if (!c.hidden && !c.stateHides) {
      const vis = resolve(w, ctx, 'prop_visible')
      const stVis = stateReal(w, ctx, 'prop_visible')
      if (vis && !vis.open && vis.value !== null && typeof vis.value === 'number' && vis.value === 0) c.stateHides = `hidden: ${vis.name} = ${bindOf(w, 'prop_visible')?.conv === 1 ? 1 : 0}`
      else if (!vis && real('prop_visible') === 0 && stVis !== 1) c.hidden = 'not visible at rest'
      else if (!vis && stVis === 0 && op > 0) c.stateHides = 'hidden: a state of the slot'
      else if (op <= 0) c.hidden = slotCase?.hidden[id] ? `hidden in slot case ${slotKey}` : 'opacity 0 at rest'
      // An empty ability slot's type list has no item, so no dash.
      if (!c.hidden && !c.stateHides && w.type === 'viewonlylistitemwidget' && abilityCtx(ctx) && !s.slots[ctx as 'grenade' | 'equipment'].filled) c.stateHides = 'hidden: empty slot (no ItemTypesAvailableList entry)'
    }
    chains.set(id, c)
    return c
  }

  // The blend a widget draws with: its own `prop_alpha_blend_mode`, else the nearest ancestor's (INFERRED
  // inheritance, `shieldScreen.ts`). Only Additive (41) adds: the quad programs' Additiveness is 1 for
  // mode 41 alone (0x1415872f2, CONFIRMED in `shieldScreen.ts`), and `prop_additive_blend` is not read
  // for it, so the slot frame `@e1f4c9` (flag 1, no mode) alpha-blends, as the slot backdrop draws it.
  const blendOf = (id: string): number => {
    for (let at: string | undefined = id, depth = 0; at && layout.widgets[at] && depth < 64; at = layout.widgets[at].parent, depth++) {
      const b = nodeOf(layout.widgets[at])?.r?.prop_alpha_blend_mode
      if (b !== undefined) return b
    }
    return 0
  }

  const note = (list: CornerSkip[], id: string, w: CornerWidget, l: CornerLayer, reason: string) => { if (l === layer) list.push({ id, name: w.name, type: w.type, layer: l, reason }) }
  const at = (r: CornerRect): Mat => [1, 0, 0, 1, r[0], r[1]]
  const image = (id: string, bitmap: string, frame: number, rect: CornerRect, rgba: Argb, additive: boolean, extra: Partial<Extract<ReticlePrim, { kind: 'image' }>> = {}) => {
    prims.push({ kind: 'image', bitmap: imageKey(bitmap, frame), m: at(rect), w: rect[2], h: rect[3], rgba, additive, ...extra })
    drawn.push({ id, image: imageKey(bitmap, frame), rect })
  }
  const textOf = (w: CornerWidget, ctx: CornerContext, n: SpecNode): { text: string | null; open?: string; hides?: string } => {
    const real = (prop: string) => n.r?.[prop] ?? defaultReal(prop)
    let text: string | null
    if (real('prop_formatter') === 1) {
      const v = resolve(w, ctx, 'prop_number_value')
      const num = v ? v.value : real('prop_number_value')
      if (v?.open) return { text: null, open: v.name }
      if (v && v.value === null) return { text: null, hides: `hidden: empty slot (no ${v.name})` }
      // An empty ability slot's count: its states dim it, and the frames show no digit there (Library
      // hud-layout.md 5.6: outline and label only; INFERRED that the "0" is not drawn).
      if (v && abilityCtx(ctx) && !s.slots[ctx as 'grenade' | 'equipment'].filled) return { text: null, hides: `hidden: empty slot (no item)` }
      if (typeof num !== 'number') return { text: null }
      text = formatNumber(num, real('prop_decimal_count'), real('prop_digit_count'), real('prop_leading_zeroes') !== 0)
    } else {
      const v = resolve(w, ctx, 'prop_text_id')
      if (v?.open) return { text: null, open: v.name }
      if (v) text = typeof v.value === 'string' ? v.value : null
      else {
        const raw = n.t?.prop_text_id ? layout.strings[n.t.prop_text_id] : undefined
        text = raw === undefined ? null : expandTokens(raw, () => undefined)
      }
    }
    if (!text) return { text: null }
    return { text: real('prop_text_uppercasing') !== 0 ? text.toUpperCase() : text }
  }

  for (const id of cornerDrawOrder(layout)) {
    const w = layout.widgets[id]
    if (isContainer(w.type)) continue
    const n = nodeOf(w)
    // The LB / RB label: a text bound to ActivationButtonString, drawn as its button's glyph (static:
    // the binding does not change in a match).
    const textBind = w.type === 'fui_text_widget' ? bindOf(w, 'prop_text_id') : undefined
    const button = !!textBind && layout.bindings[textBind.source]?.name === 'ActivationButtonString'
    const liveText = !button && w.type === 'fui_text_widget' && !!(bindOf(w, 'prop_number_value') || textBind)
    const l: CornerLayer = w.type === 'fui_numeric_display' || liveText ? 'live' : 'static'
    if (l !== layer) continue
    const c = chainOf(id)
    if (c.hidden) { note(hidden, id, w, l, c.hidden); continue }
    if (c.stateHides) { note(skipped, id, w, l, c.stateHides); continue }
    if (c.ctx === 'stowed' && s.stowed && !slotCase) { note(skipped, id, w, l, 'stowed weapon: its inactive state\'s layout is not in the record'); continue }
    if (w.type === 'fui_numeric_display') continue // drawn from the digit cells below
    if (!n) { note(skipped, id, w, l, 'no spec node in the record'); continue }
    let rect = rects[id] ?? w.rect
    const line = w.type === 'vectorlinewidget'
    // Collapsed in this case (a line draws from its box's origin and a text box may be 0 wide, sized to its text).
    if (!line && w.type !== 'fui_text_widget' && !(rect[2] > 0 && rect[3] > 0)) { note(hidden, id, w, l, 'collapsed in this case'); continue }
    const real = (_id: string, prop: string, fallback = defaultReal(prop)) => n.r?.[prop] ?? fallback
    const color = (_id: string, prop: string) => n.c?.[prop]
    const blend = blendOf(id)
    const additive = blend === ALPHA_ADDITIVE
    const multiply = blend === ALPHA_MULTIPLY ? { multiply: true } : {}
    // A bound property that changes the picture and that the state cannot fill: an open binding.
    const openBind = layout.spec.binds.find((b) => w.node && b.target === w.node.split('/')[0] && !LAYOUT_PROPS.has(b.prop) && b.prop !== 'prop_visible' && b.prop !== 'prop_number_value' && b.prop !== 'prop_text_id' && resolve(w, c.ctx, b.prop)?.open)
    if (openBind) { note(skipped, id, w, l, `open binding: ${layout.bindings[openBind.source]?.name ?? openBind.source}`); continue }
    const first = prims.length
    if (w.type === 'fui_textured_quad_widget' || w.type === 'fui_two_tone_gradient_quad_widget' || w.type === 'fui_meter_two_tone_quad_widget') {
      const bm = resolve(w, c.ctx, 'prop_bitmap_reference')
      const fr = resolve(w, c.ctx, 'prop_sprite_frame')
      if ((bm && bm.value === null) || (fr && fr.value === null)) { note(skipped, id, w, l, `hidden: empty slot (no ${bm?.value === null ? bm.name : fr?.name})`); continue }
      const bitmap = bm ? String(bm.value) : n.t?.prop_bitmap_reference?.replace(/^bitm:/, '')
      if (!bitmap || bitmap.startsWith(':')) { note(skipped, id, w, l, 'no bitmap in the record'); continue }
      const frame = Math.round(fr ? Number(fr.value) : real(id, 'prop_sprite_frame', 0))
      // The weapon slots' sprite quads take the record's icon box for the sprite.
      if (fr && (c.ctx === 'held' || c.ctx === 'stowed')) {
        const box = c.ctx === 'held' ? icons.active : icons.away
        if (box) rect = box
      }
      const look = {
        ...(real(id, 'prop_bitmap_flipx', 0) !== 0 ? { flipX: true } : {}),
        ...(real(id, 'prop_bitmap_flipy', 0) !== 0 ? { flipY: true } : {}),
        ...(real(id, 'autotileu', 0) !== 0 ? { tileU: true } : {}),
        ...(real(id, 'autotilev', 0) !== 0 ? { tileV: true } : {}),
        ...multiply,
      }
      const rgba: Argb = [c.ink[1], c.ink[2], c.ink[3], quadAlpha(c.ink[0] * c.op)]
      // An unset color is opaque white and an unset current meter 1 (the two-tone constructor
      // 0x141577640; Library hud-wires.md "The color formula", CONFIRMED).
      const rgbaOf = (k: Argb | undefined): Argb => (k ? [k[1], k[2], k[3], k[0]] : [1, 1, 1, 1])
      if (w.type === 'fui_two_tone_gradient_quad_widget') {
        const meter = stateMeter(w, c.ctx, 'prop_current_meter_value') ?? real(id, 'prop_current_meter_value', 1)
        const edge = stateMeter(w, c.ctx, 'prop_edge_filter_amount') ?? real(id, 'prop_edge_filter_amount', 0)
        image(id, bitmap, frame, rect, rgba, additive, { ...look, twoTone: { left: rgbaOf(color(id, 'prop_color_left')), right: rgbaOf(color(id, 'prop_color_right')), meter, edge } })
      } else if (w.type === 'fui_meter_two_tone_quad_widget') {
        image(id, bitmap, frame, rect, rgba, additive, { ...look, meter: { left: rgbaOf(color(id, 'prop_color_left')), right: rgbaOf(color(id, 'prop_color_right')), value: real(id, 'prop_meter_value_current', 0) } })
      } else image(id, bitmap, frame, rect, rgba, additive, look)
    } else if (button) {
      // The button name's glyph on the gamepad glyph atlas (Go `cornerSlotButtons`: the dictionary's
      // frame CONFIRMED, the slot's button name INFERRED), at the frame's size times the widget's
      // scale (INFERRED: the inline glyph's size in a text run is not traced), placed in the text box
      // by the text's own alignment (centered, bottom).
      const glyph = layout.buttonGlyphs?.[layout.buttons?.[c.ctx] ?? '']
      if (!glyph) { note(skipped, id, w, l, 'no button glyph in the record'); continue }
      const gw = glyph.size[0] * real(id, 'prop_scale_x', 1), gh = glyph.size[1] * real(id, 'prop_scale_y', 1)
      const ax = [0, 0.5, 1][Math.round(real(id, 'prop_text_horizontal_alignment', 0))] ?? 0
      const ay = [0, 0.5, 1][Math.round(real(id, 'prop_text_vertical_alignment', 0))] ?? 0
      const box: CornerRect = [rect[0] + ax * (rect[2] - gw), rect[1] + ay * (rect[3] - gh), gw, gh]
      image(id, glyph.bitmap, glyph.frame, box, [c.ink[1], c.ink[2], c.ink[3], quadAlpha(c.ink[0] * c.op)], additive)
    } else if (w.type === 'fui_text_widget') {
      const t = textOf(w, c.ctx, n)
      if (t.open) { note(skipped, id, w, l, `open binding: ${t.open}`); continue }
      if (t.hides) { note(skipped, id, w, l, t.hides); continue }
      if (t.text === null) { note(skipped, id, w, l, 'no text: the string is not in the record'); continue }
      const tf = n.t?.typeface
      const face = tf ? TYPEFACES[tf] : DEFAULT_FACE
      if (!face) { note(skipped, id, w, l, `typeface ${tf} not known`); continue }
      const align = [0, 0.5, 1][Math.round(real(id, 'prop_text_horizontal_alignment', 0))] ?? 0
      const valign = [0, 0.5, 1][Math.round(real(id, 'prop_text_vertical_alignment', 0))] ?? 0
      prims.push({ kind: 'text', m: at(rect), w: rect[2], h: rect[3], rgba: [c.ink[1], c.ink[2], c.ink[3], c.ink[0] * c.op], additive, ...multiply, text: t.text, size: real(id, 'prop_text_font_size', 0), tracking: real(id, 'prop_text_tracking_horizontal', 0), face, align, valign })
    } else if (line) {
      linePrims(prims, real, color, id, at(rect), c.op, c.ink, 0, additive)
    } else if (w.type === 'vectorpolygonwidget') {
      polygonPrims(prims, real, color, id, at(rect), rect[2], rect[3], c.op, c.ink, 0, additive)
    } else { note(skipped, id, w, l, `type ${w.type} not drawn`); continue }
    if (blend === ALPHA_MULTIPLY) for (let i = first; i < prims.length; i++) prims[i].multiply = true
  }

  if (layer === 'live') {
    for (const g of digits?.glyphs ?? []) {
      const c = chainOf(g.widget)
      if (c.hidden || c.stateHides || (c.ctx === 'stowed' && s.stowed && !slotCase) || g.image < 0) continue
      const additive = blendOf(g.widget) === ALPHA_ADDITIVE
      image(g.widget, g.bitmap, g.image, g.cell, [c.ink[1], c.ink[2], c.ink[3], quadAlpha(c.ink[0] * c.op * g.opacity)], additive)
    }
    if (s.ammo && !digits) skipped.push({ id: 'digits', name: 'ammo digits', type: 'fui_numeric_display', layer: 'live', reason: `no ammo case for "${s.ammo.magazine}" | "${s.ammo.reserve ?? ''}"` })
  }
  return { prims, drawn, skipped, hidden }
}

/** cornerStaticKey: changes exactly when the static layer's picture can change. */
export function cornerStaticKey(layout: CornerLayout, s: WeaponCornerState): string {
  const ls = cornerLayoutState(s)
  const d = s.ammo ? cornerDigits(layout, s.ammo.magazine, s.ammo.reserve, s.padding) : null
  const { CurrentAmmoInMagazineString: _m, ReserveAmmoString: _r, Name: _n, ...heldStatic } = s.bound.held ?? {}
  const slotStatic = (b: Readonly<Record<string, CornerValue>> | undefined) => { const { NumberOfDeployments: _c, ...rest } = b ?? {}; return rest }
  return JSON.stringify([cornerCase(ls).abilities, d?.key ?? null, s.held?.sprite ?? null, s.held ? 1 : 0, s.stowed?.sprite ?? null, s.stowed ? 1 : 0, ls.slot ?? null, s.slots.grenade.sprite, s.slots.grenade.filled, s.slots.equipment.sprite, s.slots.equipment.filled, heldStatic, slotStatic(s.bound.grenade), slotStatic(s.bound.equipment), s.hudOpacity])
}

/** cornerLiveKey: changes exactly when the live layer's picture can change. */
export function cornerLiveKey(layout: CornerLayout, s: WeaponCornerState): string {
  const d = s.ammo ? cornerDigits(layout, s.ammo.magazine, s.ammo.reserve, s.padding) : null
  return JSON.stringify([d?.key ?? null, s.ammo?.magazine ?? null, s.ammo?.reserve ?? null, s.padding, s.slots.grenade.count, s.slots.equipment.count, s.nameTag?.text ?? null, s.nameTag?.opacity ?? null, s.stowed ? 1 : 0, s.held ? 1 : 0, cornerLayoutState(s).slot ?? null])
}

/**
 * cornerArtNeeded: every image key the state can draw, for a warm-up to decode at load: the static
 * layer's frames and every frame of every digit sheet (a shot can show any digit, so all of them).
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
