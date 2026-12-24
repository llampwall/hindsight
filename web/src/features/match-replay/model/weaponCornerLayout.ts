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

/** A canvas rectangle: x, y, width, height (HUD canvas units, y down). */
export type CornerRect = readonly [number, number, number, number]

export interface CornerTextStyle {
  size: number
  tracking: number
  scaleX: number
  /** prop_text_horizontal_alignment as authored (the solver's number). */
  justify: number
}

export interface CornerWidget {
  name: string
  type: string
  rect: CornerRect
  anchor: readonly [number, number]
  opacity?: number
  text?: CornerTextStyle
  /** The properties a binding drives at run time, as the solver names them. */
  bound?: readonly string[]
}

/** One case: only the widgets whose rectangles it changes. */
export type CornerCaseRects = Readonly<Record<string, CornerRect>>

export interface CornerIconBoxes {
  active: CornerRect
  away: CornerRect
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
    /** `away1` | `away0`, and `ammo:<magDigits>:<resDigits>`. */
    cradle: Readonly<Record<string, CornerCaseRects>>
    /** Per weapon sprite index: the held (active) and the away icon's box. */
    icons: Readonly<Record<string, CornerIconBoxes>>
  }
  /** The element ids that take the held and the away icon box (none named: boxes are returned only). */
  iconWidgets?: { active: readonly string[]; away: readonly string[] }
}

/** The corner's state, read from the film. */
export interface CornerState {
  away: boolean
  grenadeFilled: boolean
  equipmentFilled: boolean
  magDigits: number
  resDigits: number
  spriteIndex: number | null
  awaySpriteIndex: number | null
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
  if (v.text !== undefined) {
    const t = v.text
    if (!isObj(t) || !isNum(t.size) || !isNum(t.tracking) || !isNum(t.scaleX) || !isNum(t.justify)) return null
    w.text = { size: t.size, tracking: t.tracking, scaleX: t.scaleX, justify: t.justify }
  }
  if (v.bound !== undefined) {
    if (!Array.isArray(v.bound) || !v.bound.every(s => typeof s === 'string')) return null
    w.bound = v.bound.slice()
  }
  return w
}

function idListOf(v: unknown): string[] | null {
  return Array.isArray(v) && v.every(s => typeof s === 'string') ? v.slice() : null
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
  }

  const layout: CornerLayout = { screen: WEAPON_CORNER_SCREEN, warp: s.warp, solver: s.solver, widgets, cases: { abilities, cradle, icons } }
  if (s.iconWidgets !== undefined) {
    if (!isObj(s.iconWidgets)) return null
    const active = idListOf(s.iconWidgets.active), away = idListOf(s.iconWidgets.away)
    if (!active || !away) return null
    layout.iconWidgets = { active, away }
  }
  return layout
}

// ---- cases and rectangles --------------------------------------------------------------------

export interface CornerCaseKeys {
  abilities: string
  /** `away1`/`away0`, then `ammo:<mag>:<res>`. */
  cradle: readonly string[]
  /** The icon table keys for the held and the away weapon (null: no icon). */
  icons: { active: string | null; away: string | null }
}

/** cornerCase: the case keys a state selects. */
export function cornerCase(state: CornerState): CornerCaseKeys {
  return {
    abilities: `g${state.grenadeFilled ? 1 : 0}e${state.equipmentFilled ? 1 : 0}`,
    cradle: [`away${state.away ? 1 : 0}`, `ammo:${state.magDigits}:${state.resDigits}`],
    icons: {
      active: state.spriteIndex === null ? null : String(state.spriteIndex),
      away: state.away && state.awaySpriteIndex !== null ? String(state.awaySpriteIndex) : null,
    },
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
 * selected cradle cases (`away*` then `ammo:*`), and the icon boxes.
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

  const iconBox = (key: string | null, which: 'active' | 'away'): CornerRect | null => {
    if (key === null) return null
    const b = layout.cases.icons[key]
    if (!b) { missing.push(`icons:${key}`); return null }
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
