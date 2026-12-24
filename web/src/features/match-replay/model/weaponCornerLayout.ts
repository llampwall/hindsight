// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponCornerLayout.ts — the first-person HUD's bottom-right weapon corner (CUI screen `ecab1ddc`)
 * placed by the game's own layout: the exported layout record, the corner state that picks its
 * cases, each widget's rectangle on the HUD canvas, and its box after the HUD warp.
 *
 * The record is written by the Library's layout solver (`libtool cui ecab1ddc -layout -warp
 * fe55f816`) into the HUD data file. Rectangles are on the 3840 x 2160 HUD canvas, y down, not
 * warped. A record that is missing or malformed parses to null and the corner is not drawn: there
 * is no fallback to typed numbers.
 *
 * Pure functions only (no DOM, no window): the 3D scene, HUD included, runs on a worker draw thread.
 */

import { type HudWarp, warpCanvasToView } from './hudWarp'
import type { SpecBind, SpecNode, SpecState } from './reticleScreens'

/** A canvas rectangle: x, y, width, height (HUD canvas units, y down). */
export type CornerRect = readonly [number, number, number, number]

export interface CornerTextStyle {
  size: number
  tracking: number
  scaleX: number
  /** prop_text_horizontal_alignment as authored (the solver's number). */
  justify: number
  /** The typeface string id (`TYPEFACES` key) and the authored string, when the record carries them. */
  typeface?: string
  string?: string
}

/** What a quad draws (the solver's `CuiLayoutBitmap`): its bitmap, sprite frame, and the binding that sets it at run time. */
export interface CornerBitmap {
  bitmap: string
  spriteIndex: number
  boundBy?: string
}

/** A CUI color as the tags store it: alpha, red, green, blue, 0..1 (linear). */
export type CornerArgb = readonly [number, number, number, number]

/**
 * A numeric display's drawing inputs (`fui_numeric_display`, Library hud-layout.md section 4): a
 * character draws image `characters.indexOf(ch)` of `bitmap` (none when -1 or not below `images`),
 * and `max(paddingCount - text length, 0)` leading `paddingCharacter` glyphs draw at
 * `paddingOpacity`. The cells come from the `ammo:` cases.
 */
export interface CornerNumeric {
  bitmap: string
  images: number
  characters: string
  paddingCharacter: string
  paddingOpacity: number
  /** The authored count; `paddingCountFrom` names the binding that drives it at run time. */
  paddingCount: number
  paddingCountFrom?: string
  tracking: number
  scale: readonly [number, number]
  glyphsTakeScale: boolean
}

export interface CornerWidget {
  name: string
  type: string
  rect: CornerRect
  anchor: readonly [number, number]
  opacity?: number
  /** The solver's settled opacity at rest (own x every ancestor's, 0 under a hidden element). */
  settled?: number
  /** Not drawn at rest (settled opacity 0). */
  hidden?: boolean
  /** The hosted instance the record belongs to (`slotInstances` names the weapon slots'). */
  instance?: string
  text?: CornerTextStyle
  numeric?: CornerNumeric
  /** A quad's bitmap (absent from records before the export writes it: the painter skips the quad). */
  bitmap?: CornerBitmap
  /** The running tint (absent: the painter skips what needs it). */
  tint?: CornerArgb
  /** The properties a binding drives at run time, as the solver names them. */
  bound?: readonly string[]
  /** The parent record (running opacity and tint multiply down it). */
  parent?: string
  /** The element in the record's `spec` this instance draws as (`<screen>:<local id>`, or `.../<record id>` for an instance with its own values). */
  node?: string
}

/** A run-time bound source named by the Library's property name, with the normal-case value it states. */
export interface CornerBinding { name: string; normal?: number | string; mark: string }

/** One case: only the widgets whose rectangles it changes. */
export type CornerCaseRects = Readonly<Record<string, CornerRect>>

export interface CornerIconBoxes {
  active: CornerRect
  /** The stowed fill silhouette's box in slot B (A in hand). */
  away: CornerRect
  /** The same in slot A (B in hand), when it differs from `away`. */
  awayA?: CornerRect
}

/** The weapon slot cases: `a` (A in hand, B empty), `a+b` (A in hand, B stowed), `b+a` (B in hand, A stowed), `d` (D in hand). */
export type CornerSlotKey = 'a' | 'a+b' | 'b+a' | 'd'

/** One weapon slot case, from one solve: per widget, what differs from the base. */
export interface CornerSlotCase {
  rects: CornerCaseRects
  /** Own opacity after the case's states. */
  opacity: Readonly<Record<string, number>>
  settled: Readonly<Record<string, number>>
  hidden: Readonly<Record<string, boolean>>
}

export interface CornerLayout {
  /** The CUI screen id, `ecab1ddc`. */
  screen: string
  /** The warp's name (`warpdataname`), `fe55f816`. */
  warp: string
  solver: string
  widgets: Readonly<Record<string, CornerWidget>>
  cases: {
    /** `g1e1` | `g1e0` | `g0e1` | `g0e0`: grenade slot filled, equipment slot filled. */
    abilities: Readonly<Record<string, CornerCaseRects>>
    /** `ammo:<magDigits>:<resDigits>` and `ammo:<digits>` (the single count). */
    cradle: Readonly<Record<string, CornerCaseRects>>
    /** Per weapon sprite index: the held (active) and the away icon's box. */
    icons: Readonly<Record<string, CornerIconBoxes>>
    /** Per `ammo:` cradle case: each numeric display's glyph cell per position, in drawing order. */
    digits: Readonly<Record<string, Readonly<Record<string, readonly CornerRect[]>>>>
    /** The weapon slot cases (absent in records before version 15). */
    slots?: Readonly<Partial<Record<CornerSlotKey, CornerSlotCase>>>
  }
  /** The weapon slots' instance ids (`CornerWidget.instance`): a, b, d. */
  slotInstances?: Readonly<Partial<Record<'a' | 'b' | 'd', string>>>
  /** The numeric display ids of each count (drawn digits and their glow copy, every instance). */
  digitGroups: { single: readonly string[]; magazine: readonly string[]; reserve: readonly string[] }
  /** The INFERRED inputs the record rests on, as the exporter states them. */
  notes: readonly string[]
  /** The element ids that take the held and the away icon box (none named: boxes are returned only). */
  iconWidgets?: { active: readonly string[]; away: readonly string[] }
  /** The weapon icon atlas the icon quads draw a frame of (the sprite index); absent: no icon is drawn. */
  iconBitmap?: string
  /**
   * What each element draws (`cuiSpecOf`: reals, linear colors, bitmap, typeface, text id), by node
   * id, every binding, and the visual states that set a color (the solver applies states' reals only:
   * the stowed slot's grey tint comes from here).
   */
  spec: { nodes: Readonly<Record<string, SpecNode>>; binds: readonly SpecBind[]; states: readonly SpecState[] }
  /** The elements' English texts by `prop_text_id`. */
  strings: Readonly<Record<string, string>>
  /** The named run-time bindings, by the bind source as `spec.binds` print it. */
  bindings: Readonly<Record<string, CornerBinding>>
  /**
   * The LB / RB labels (Go `cornerSlotButtons`, format 19): the button-name StringID each ability
   * slot's ActivationButtonString holds, by slot ("grenade", "equipment"), and each name's glyph on
   * the gamepad glyph atlas. Absent before format 19.
   */
  buttons?: Readonly<Record<string, string>>
  buttonGlyphs?: Readonly<Record<string, CornerButtonGlyph>>
}

/** A button's glyph on the gamepad glyph atlas: the atlas, its frame and the frame's size in texels. */
export interface CornerButtonGlyph { bitmap: string; frame: number; size: readonly [number, number] }

/** The corner's state, read from the film. */
export interface CornerState {
  away: boolean
  grenadeFilled: boolean
  equipmentFilled: boolean
  magDigits: number
  resDigits: number
  spriteIndex: number | null
  awaySpriteIndex: number | null
  /** The weapon slot case (absent: `a+b` with a stowed weapon, else `a`). */
  slot?: CornerSlotKey
}

/** The screen this module reads from the record's `layout` block. */
export const WEAPON_CORNER_SCREEN = 'ecab1ddc'

// ---- parsing ---------------------------------------------------------------------------------

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function numTuple(v: unknown, n: number): number[] | null {
  if (!Array.isArray(v) || v.length !== n || !v.every(isNum)) return null
  return v.slice()
}

function rectOf(v: unknown): CornerRect | null {
  const r = numTuple(v, 4)
  if (!r || r[2] < 0 || r[3] < 0) return null
  return [r[0], r[1], r[2], r[3]]
}

function caseRectsOf(v: unknown): Record<string, CornerRect> | null {
  if (!isObj(v)) return null
  const out: Record<string, CornerRect> = {}
  for (const [id, r] of Object.entries(v)) {
    const rect = rectOf(r)
    if (!rect) return null
    out[id] = rect
  }
  return out
}

function caseTableOf(v: unknown): Record<string, Record<string, CornerRect>> | null {
  if (!isObj(v)) return null
  const out: Record<string, Record<string, CornerRect>> = {}
  for (const [key, c] of Object.entries(v)) {
    const rects = caseRectsOf(c)
    if (!rects) return null
    out[key] = rects
  }
  return out
}

function widgetOf(v: unknown): CornerWidget | null {
  if (!isObj(v)) return null
  const rect = rectOf(v.rect)
  const anchor = numTuple(v.anchor, 2)
  if (!rect || !anchor || typeof v.name !== 'string' || typeof v.type !== 'string') return null
  const w: CornerWidget = { name: v.name, type: v.type, rect, anchor: [anchor[0], anchor[1]] }
  if (v.opacity !== undefined) {
    if (!isNum(v.opacity)) return null
    w.opacity = v.opacity
  }
  if (v.settled !== undefined) {
    if (!isNum(v.settled)) return null
    w.settled = v.settled
  }
  if (v.hidden !== undefined) {
    if (typeof v.hidden !== 'boolean') return null
    w.hidden = v.hidden
  }
  if (v.instance !== undefined) {
    if (typeof v.instance !== 'string') return null
    w.instance = v.instance
  }
  if (v.text !== undefined) {
    const t = v.text
    if (!isObj(t) || !isNum(t.size) || !isNum(t.tracking) || !isNum(t.scaleX) || !isNum(t.justify)) return null
    w.text = { size: t.size, tracking: t.tracking, scaleX: t.scaleX, justify: t.justify }
    if (t.typeface !== undefined) {
      if (typeof t.typeface !== 'string') return null
      w.text.typeface = t.typeface
    }
    if (t.string !== undefined) {
      if (typeof t.string !== 'string') return null
      w.text.string = t.string
    }
  }
  if (v.bitmap !== undefined) {
    const b = v.bitmap
    // A bitmap bound at run time may carry no authored bitmap (empty here), only the binding.
    if (!isObj(b) || !isNum(b.spriteIndex) || (b.boundBy !== undefined && typeof b.boundBy !== 'string')) return null
    if (typeof b.bitmap !== 'string' && !(b.bitmap === undefined && typeof b.boundBy === 'string')) return null
    w.bitmap = { bitmap: typeof b.bitmap === 'string' ? b.bitmap : '', spriteIndex: b.spriteIndex, ...(typeof b.boundBy === 'string' ? { boundBy: b.boundBy } : {}) }
  }
  if (v.tint !== undefined) {
    const c = numTuple(v.tint, 4)
    if (!c) return null
    w.tint = [c[0], c[1], c[2], c[3]]
  }
  if (v.bound !== undefined) {
    if (!Array.isArray(v.bound) || !v.bound.every(s => typeof s === 'string')) return null
    w.bound = v.bound.slice()
  }
  if (v.numeric !== undefined) {
    const n = numericOf(v.numeric)
    if (!n) return null
    w.numeric = n
  }
  for (const k of ['parent', 'node'] as const) {
    if (v[k] === undefined) continue
    if (typeof v[k] !== 'string') return null
    w[k] = v[k]
  }
  return w
}

const isStrMap = (v: unknown): v is Record<string, string> => isObj(v) && Object.values(v).every(s => typeof s === 'string')

/** The record's spec (absent in a version 13 record: no node draws). Nodes keep the reader's shape. */
function specOf(v: unknown): CornerLayout['spec'] | null {
  if (v === undefined) return { nodes: {}, binds: [], states: [] }
  if (!isObj(v) || !Array.isArray(v.nodes) || !(v.binds === null || v.binds === undefined || Array.isArray(v.binds))) return null
  const nodes: Record<string, SpecNode> = {}
  for (const n of v.nodes) {
    if (!isObj(n) || typeof n.id !== 'string' || typeof n.type !== 'string') return null
    nodes[n.id] = n as unknown as SpecNode
  }
  const binds: SpecBind[] = []
  for (const b of (v.binds as unknown[] | null | undefined) ?? []) {
    if (!isObj(b) || typeof b.target !== 'string' || typeof b.prop !== 'string' || typeof b.source !== 'string') return null
    binds.push(b as unknown as SpecBind)
  }
  // The color-setting visual states (version 16; absent or null before: none).
  if (!(v.states === null || v.states === undefined || Array.isArray(v.states))) return null
  const states: SpecState[] = []
  for (const s of (v.states as unknown[] | null | undefined) ?? []) {
    if (!isObj(s) || !isObj(s.trigger) || typeof s.trigger.source !== 'string' || !isObj(s.anim)) return null
    const tracks = s.anim.tracks
    if (!(tracks === null || tracks === undefined || (Array.isArray(tracks) && tracks.every((t) => isObj(t) && typeof t.node === 'string' && typeof t.prop === 'string' && Array.isArray(t.keys))))) return null
    states.push(s as unknown as SpecState)
  }
  return { nodes, binds, states }
}

function bindingsOf(v: unknown): Record<string, CornerBinding> | null {
  if (v === undefined) return {}
  if (!isObj(v)) return null
  const out: Record<string, CornerBinding> = {}
  for (const [k, b] of Object.entries(v)) {
    if (!isObj(b) || typeof b.name !== 'string' || typeof b.mark !== 'string') return null
    if (b.normal !== undefined && typeof b.normal !== 'number' && typeof b.normal !== 'string') return null
    out[k] = { name: b.name, mark: b.mark, ...(b.normal !== undefined ? { normal: b.normal as number | string } : {}) }
  }
  return out
}

function numericOf(v: unknown): CornerNumeric | null {
  if (!isObj(v)) return null
  const scale = numTuple(v.scale, 2)
  if (typeof v.bitmap !== 'string' || !isNum(v.images) || typeof v.characters !== 'string' || typeof v.paddingCharacter !== 'string' ||
    !isNum(v.paddingOpacity) || !isNum(v.paddingCount) || !isNum(v.tracking) || !scale || typeof v.glyphsTakeScale !== 'boolean') return null
  const n: CornerNumeric = {
    bitmap: v.bitmap, images: v.images, characters: v.characters, paddingCharacter: v.paddingCharacter, paddingOpacity: v.paddingOpacity,
    paddingCount: v.paddingCount, tracking: v.tracking, scale: [scale[0], scale[1]], glyphsTakeScale: v.glyphsTakeScale,
  }
  if (v.paddingCountFrom !== undefined) {
    if (typeof v.paddingCountFrom !== 'string') return null
    n.paddingCountFrom = v.paddingCountFrom
  }
  return n
}

function digitTableOf(v: unknown): Record<string, Record<string, CornerRect[]>> | null {
  if (v === undefined) return {}
  if (!isObj(v)) return null
  const out: Record<string, Record<string, CornerRect[]>> = {}
  for (const [key, c] of Object.entries(v)) {
    if (!isObj(c)) return null
    const cells: Record<string, CornerRect[]> = {}
    for (const [id, list] of Object.entries(c)) {
      if (!Array.isArray(list)) return null
      const rects = list.map(rectOf)
      if (rects.some(r => r === null)) return null
      cells[id] = rects as CornerRect[]
    }
    out[key] = cells
  }
  return out
}

function idListOf(v: unknown): string[] | null {
  return Array.isArray(v) && v.every(s => typeof s === 'string') ? v.slice() : null
}

const SLOT_KEYS = new Set<CornerSlotKey>(['a', 'a+b', 'b+a', 'd'])

function numMapOf(v: unknown): Record<string, number> | null {
  if (!isObj(v)) return null
  const out: Record<string, number> = {}
  for (const [k, n] of Object.entries(v)) {
    if (!isNum(n)) return null
    out[k] = n
  }
  return out
}

/**
 * parseCornerLayout: the weapon corner's record from the HUD data's `layout` block (`raw` is the
 * object holding `layout`), or null when anything is missing or malformed.
 */
export function parseCornerLayout(raw: unknown): CornerLayout | null {
  if (!isObj(raw) || !isObj(raw.layout)) return null
  const s = raw.layout[WEAPON_CORNER_SCREEN]
  if (!isObj(s) || typeof s.warp !== 'string' || typeof s.solver !== 'string') return null
  if (!isObj(s.widgets) || !isObj(s.cases)) return null

  const widgets: Record<string, CornerWidget> = {}
  for (const [id, w] of Object.entries(s.widgets)) {
    const widget = widgetOf(w)
    if (!widget) return null
    widgets[id] = widget
  }
  if (Object.keys(widgets).length === 0) return null

  const abilities = caseTableOf(s.cases.abilities)
  const cradle = caseTableOf(s.cases.cradle)
  if (!abilities || !cradle || !isObj(s.cases.icons)) return null
  const icons: Record<string, CornerIconBoxes> = {}
  for (const [k, b] of Object.entries(s.cases.icons)) {
    if (!isObj(b)) return null
    const active = rectOf(b.active), away = rectOf(b.away)
    if (!active || !away) return null
    icons[k] = { active, away }
    if (b.awayA !== undefined) {
      const awayA = rectOf(b.awayA)
      if (!awayA) return null
      icons[k].awayA = awayA
    }
  }
  let slots: Partial<Record<CornerSlotKey, CornerSlotCase>> | undefined
  if (s.cases.slots !== undefined) {
    if (!isObj(s.cases.slots)) return null
    slots = {}
    for (const [k, c] of Object.entries(s.cases.slots)) {
      if (!SLOT_KEYS.has(k as CornerSlotKey) || !isObj(c)) return null
      const rects = caseRectsOf(c.rects), opacity = numMapOf(c.opacity), settled = numMapOf(c.settled)
      if (!rects || !opacity || !settled || !isObj(c.hidden) || !Object.values(c.hidden).every((v) => typeof v === 'boolean')) return null
      slots[k as CornerSlotKey] = { rects, opacity, settled, hidden: { ...(c.hidden as Record<string, boolean>) } }
    }
  }
  let slotInstances: CornerLayout['slotInstances']
  if (s.slotInstances !== undefined) {
    if (!isStrMap(s.slotInstances)) return null
    slotInstances = { ...(s.slotInstances as Record<string, string>) }
  }

  const digits = digitTableOf(s.cases.digits)
  if (!digits) return null
  let digitGroups: CornerLayout['digitGroups'] = { single: [], magazine: [], reserve: [] }
  if (s.digitGroups !== undefined) {
    if (!isObj(s.digitGroups)) return null
    const single = idListOf(s.digitGroups.single), magazine = idListOf(s.digitGroups.magazine), reserve = idListOf(s.digitGroups.reserve)
    if (!single || !magazine || !reserve) return null
    digitGroups = { single, magazine, reserve }
  }
  let notes: string[] = []
  if (s.notes !== undefined) {
    const n = idListOf(s.notes)
    if (!n) return null
    notes = n
  }

  const spec = specOf(s.spec)
  const bindings = bindingsOf(s.bindings)
  if (!spec || !bindings || (s.strings !== undefined && !isStrMap(s.strings))) return null
  const strings = s.strings === undefined ? {} : { ...(s.strings as Record<string, string>) }
  const layout: CornerLayout = { screen: WEAPON_CORNER_SCREEN, warp: s.warp, solver: s.solver, widgets, cases: { abilities, cradle, icons, digits, ...(slots ? { slots } : {}) }, digitGroups, notes, spec, strings, bindings }
  if (slotInstances) layout.slotInstances = slotInstances
  if (s.iconWidgets !== undefined) {
    if (!isObj(s.iconWidgets)) return null
    const active = idListOf(s.iconWidgets.active), away = idListOf(s.iconWidgets.away)
    if (!active || !away) return null
    layout.iconWidgets = { active, away }
  }
  if (s.iconBitmap !== undefined) {
    if (typeof s.iconBitmap !== 'string') return null
    layout.iconBitmap = s.iconBitmap
  }
  // The LB / RB labels (format 19): each slot's button name and each name's glyph; absent before.
  if (s.buttons !== undefined) {
    if (!isStrMap(s.buttons)) return null
    layout.buttons = { ...(s.buttons as Record<string, string>) }
  }
  if (s.buttonGlyphs !== undefined) {
    if (!isObj(s.buttonGlyphs)) return null
    const glyphs: Record<string, CornerButtonGlyph> = {}
    for (const [k, g] of Object.entries(s.buttonGlyphs)) {
      if (!isObj(g) || typeof g.bitmap !== 'string' || typeof g.frame !== 'number' || !Array.isArray(g.size) || g.size.length !== 2 || !g.size.every((v) => typeof v === 'number')) return null
      glyphs[k] = { bitmap: g.bitmap, frame: g.frame, size: [g.size[0] as number, g.size[1] as number] }
    }
    layout.buttonGlyphs = glyphs
  }
  return layout
}

// ---- cases and rectangles --------------------------------------------------------------------

export interface CornerCaseKeys {
  abilities: string
  /** `ammo:<mag>:<res>` (the stowed weapon is the slot case's, `slot`). */
  cradle: readonly string[]
  /** The icon table keys for the held and the away weapon (null: no icon). */
  icons: { active: string | null; away: string | null }
  /** The weapon slot case. */
  slot: CornerSlotKey
}

/** cornerCase: the case keys a state selects. */
export function cornerCase(state: CornerState): CornerCaseKeys {
  return {
    abilities: `g${state.grenadeFilled ? 1 : 0}e${state.equipmentFilled ? 1 : 0}`,
    cradle: [`ammo:${state.magDigits}:${state.resDigits}`],
    icons: {
      active: state.spriteIndex === null ? null : String(state.spriteIndex),
      away: state.away && state.awaySpriteIndex !== null ? String(state.awaySpriteIndex) : null,
    },
    slot: state.slot ?? (state.away ? 'a+b' : 'a'),
  }
}

export interface CornerRects {
  /** Every widget's canvas rectangle for the state. */
  rects: Record<string, CornerRect>
  /** The held and the away icon's box, when the record has the sprite index. */
  icons: { active: CornerRect | null; away: CornerRect | null }
  /** Case keys the record lacks (`abilities:g1e0`, `cradle:ammo:3:3`, `icons:42`); the base stays. */
  missing: string[]
}

/**
 * cornerRects: the base rectangles, overridden in order by the selected abilities case, the
 * selected cradle case (`ammo:*`), the weapon slot case, and the icon boxes.
 */
export function cornerRects(layout: CornerLayout, state: CornerState): CornerRects {
  const keys = cornerCase(state)
  const rects: Record<string, CornerRect> = {}
  for (const [id, w] of Object.entries(layout.widgets)) rects[id] = w.rect
  const missing: string[] = []
  const apply = (table: Readonly<Record<string, CornerCaseRects>>, group: string, key: string) => {
    const c = table[key]
    if (!c) { missing.push(`${group}:${key}`); return }
    for (const [id, r] of Object.entries(c)) rects[id] = r
  }
  apply(layout.cases.abilities, 'abilities', keys.abilities)
  for (const k of keys.cradle) apply(layout.cases.cradle, 'cradle', k)
  const slotCase = layout.cases.slots?.[keys.slot]
  if (slotCase) for (const [id, r] of Object.entries(slotCase.rects)) rects[id] = r
  else if (layout.cases.slots) missing.push(`slots:${keys.slot}`)

  const iconBox = (key: string | null, which: 'active' | 'away'): CornerRect | null => {
    if (key === null) return null
    const b = layout.cases.icons[key]
    if (!b) { missing.push(`icons:${key}`); return null }
    // The stowed silhouette sits in slot A when B is in hand.
    if (which === 'away' && keys.slot === 'b+a' && b.awayA) return b.awayA
    return b[which]
  }
  const active = iconBox(keys.icons.active, 'active')
  const away = iconBox(keys.icons.away, 'away')
  if (layout.iconWidgets) {
    if (active) for (const id of layout.iconWidgets.active) rects[id] = active
    if (away) for (const id of layout.iconWidgets.away) rects[id] = away
  }
  return { rects, icons: { active, away }, missing }
}

// ---- ammo digits -----------------------------------------------------------------------------

/** One digit quad: its widget, canvas cell, image index in the widget's sheet, and opacity. */
export interface CornerGlyph {
  widget: string
  bitmap: string
  cell: CornerRect
  /** The image drawn (-1: none, a character not in the list or past the sheet). */
  image: number
  char: string
  padding: boolean
  opacity: number
}

export interface CornerDigits {
  /** The `ammo:` case key the counts select. */
  key: string
  /** The case's moved rectangles (rows, divider, groups); apply over the base like `cornerRects`. */
  rects: CornerCaseRects
  glyphs: CornerGlyph[]
}

/** The image a character draws: its first index in the list, -1 when absent or past the sheet. */
export function glyphImage(n: CornerNumeric, ch: string): number {
  const i = n.characters.indexOf(ch)
  return i >= 0 && (n.images <= 0 || i < n.images) ? i : -1
}

/**
 * cornerDigits: every digit quad for a magazine count and a reserve count (null reserve: the
 * single-count form, one number with no divider). `paddingCount` is the run-time padding count of
 * the digits whose `paddingcount` is bound (the single-count and magazine digits; INFERRED the
 * magazine size's digit count, 0 when not known); other digits take their authored count. A count
 * takes `max(length, padding count)` positions, the leading ones padding glyphs. Null when the
 * record has no case for the lengths.
 */
export function cornerDigits(layout: CornerLayout, magazine: string, reserve: string | null, paddingCount = 0): CornerDigits | null {
  const positions = (id: string, text: string) => {
    const n = layout.widgets[id]?.numeric
    if (!n) return null
    const pad = n.paddingCountFrom !== undefined ? paddingCount : n.paddingCount
    return { n, length: Math.max([...text].length, pad) }
  }
  const groups: [readonly string[], string][] = reserve === null
    ? [[layout.digitGroups.single, magazine]]
    : [[layout.digitGroups.magazine, magazine], [layout.digitGroups.reserve, reserve]]
  const lengths = groups.map(([ids, text]) => {
    const p = ids.length > 0 ? positions(ids[0], text) : null
    return p ? p.length : [...text].length
  })
  const key = reserve === null ? `ammo:${lengths[0]}` : `ammo:${lengths[0]}:${lengths[1]}`
  const cells = layout.cases.digits[key]
  const rects = layout.cases.cradle[key]
  if (!cells || !rects) return null
  const glyphs: CornerGlyph[] = []
  groups.forEach(([ids, text], g) => {
    const chars = [...text]
    for (const id of ids) {
      const n = layout.widgets[id]?.numeric
      const list = cells[id]
      if (!n || !list) continue
      const pad = Math.max(0, lengths[g] - chars.length)
      const shown = [...Array<string>(pad).fill(n.paddingCharacter), ...chars]
      shown.forEach((ch, i) => {
        if (i >= list.length) return
        glyphs.push({ widget: id, bitmap: n.bitmap, cell: list[i], image: glyphImage(n, ch), char: ch, padding: i < pad, opacity: i < pad ? n.paddingOpacity : 1 })
      })
    }
  })
  return { key, rects, glyphs }
}

/** Containers place children and draw nothing; the region leaves them out. */
const drawsNothing = (type: string) => type.endsWith('container_widget')

/**
 * cornerRegion: the bounding canvas rectangle of every drawn widget's rectangle in every case
 * (base, abilities, cradle, icon boxes): the flat region a painter rasterizes. Zero-area
 * rectangles (collapsed widgets) and containers are left out. Null when nothing has area.
 */
export function cornerRegion(layout: CornerLayout): CornerRect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  const add = (r: CornerRect) => {
    if (!(r[2] > 0 && r[3] > 0)) return
    x0 = Math.min(x0, r[0]); y0 = Math.min(y0, r[1])
    x1 = Math.max(x1, r[0] + r[2]); y1 = Math.max(y1, r[1] + r[3])
  }
  const drawn = (id: string) => {
    const w = layout.widgets[id]
    return !w || !drawsNothing(w.type)
  }
  for (const [id, w] of Object.entries(layout.widgets)) if (drawn(id)) add(w.rect)
  for (const table of [layout.cases.abilities, layout.cases.cradle]) {
    for (const c of Object.values(table)) for (const [id, r] of Object.entries(c)) if (drawn(id)) add(r)
  }
  for (const b of Object.values(layout.cases.icons)) { add(b.active); add(b.away) }
  return x0 <= x1 ? [x0, y0, x1 - x0, y1 - y0] : null
}

// ---- the warp --------------------------------------------------------------------------------

export interface WarpedBox {
  /** The warped corners: top left, top right, bottom right, bottom left (view pixels). */
  corners: [[number, number], [number, number], [number, number], [number, number]]
  /** The bounding box of the warped border: x, y, width, height (view pixels). */
  box: [number, number, number, number]
}

/** The points each edge is walked in (the Library's `warpQuad`: 0..16 inclusive). */
const EDGE_STEPS = 16

/**
 * warpedBox: a canvas rectangle through the HUD warp into a `viewW` x `viewH` view, by the
 * Library's rule (`warpQuad`): the four corners, and the bounding box of the border, each edge
 * sampled at 17 points (the edges bend between the corners).
 */
export function warpedBox(rect: CornerRect, warp: HudWarp, viewW: number, viewH: number): WarpedBox {
  const [x, y, w, h] = rect
  const at = (px: number, py: number) => warpCanvasToView(warp, px, py, viewW, viewH)
  const corners: WarpedBox['corners'] = [at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h)]
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let i = 0; i <= EDGE_STEPS; i++) {
    const f = i / EDGE_STEPS
    for (const [px, py] of [[x + f * w, y], [x + f * w, y + h], [x, y + f * h], [x + w, y + f * h]]) {
      const [qx, qy] = at(px, py)
      if (qx < x0) x0 = qx
      if (qx > x1) x1 = qx
      if (qy < y0) y0 = qy
      if (qy > y1) y1 = qy
    }
  }
  return { corners, box: [x0, y0, x1 - x0, y1 - y0] }
}
