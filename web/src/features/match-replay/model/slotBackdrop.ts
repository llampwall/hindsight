// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * slotBackdrop.ts — THE WEAPON CORNER'S GRENADE AND EQUIPMENT SLOT BACKDROP, FROM THE GAME'S SCREEN.
 *
 * The weapon corner (`cusc ecab1ddc`) holds the abilities screen (`26dfe4da`), whose grenade slot
 * (`af8a25b4`) and equipment slot (`0b461a5f`) instantiate the ability slot template `bd9fbb75`. The
 * slot is a 150 x 94 box (#d734e251) under a root (@e383dc, #79a28502) tinted hud_wires (`cure b1241e79`
 * #835c0245, linear (0.553, 0.784, 1)), and its backdrop is four two-tone quads, the same in both
 * slots (`libtool cui af8a25b4`, `cui 0b461a5f`), in draw order:
 * - #a4c50876, the fill: bitmap dd5dbc0a, AlphaBlend (25), opacity 0.3, tint 0.361 (mode 0, so the
 *   running tint is hud_wires x 0.361), Cur and colors unset: an even dark blue-grey over the box.
 * - #a41cfe10, the frame: bitmap 3b705542 (its alpha the box's outline: 3-unit uprights at 255, the
 *   top and bottom rules at 46, short corner hooks; its blue 0 at the top to 1 at the bottom), blend
 *   unset, opacity 0.75, no tint of its own (hud_wires), Cur 0, Edge 0.5, Left clear, Right white:
 *   hud_wires uprights at 0.75 at the bottom fading to about half that at the top.
 * - #ce885514, the dark center: bitmap 09904c52 (its blue a rounded ramp, 0.22 at the center to 0.95
 *   at the edges), blend unset, opacity 0.5, tint black, Cur 0.8, Edge 0.65, Left white, Right clear:
 *   black, about 0.5 over the middle falling to about 0.2 at the edges.
 * - #02fb24f6, the bottom light: bitmap dd5dbc0a (its blue a vertical ramp, 1 at the top to 0 at the
 *   bottom), Additive (41), opacity 0.25, tint white at tint blend 0.2 (mode 1: the running tint goes
 *   0.2 of the way from hud_wires to white), Cur 0.25, Edge 0.65, Left white, Right clear.
 * Not drawn, by the data: the frame's 0.05 additive copy #a151fda3 sits 20 units deeper (`prop_offset_z`
 * 20, the HUD's depth not modeled); the top line #c4563dc4 (vectorline, additive, 0.5) and the tiled
 * #b63a1db6 and meter #643ff363 are the recharge display: their state group (#8c0b328f) sets the line
 * and the meter to opacity 0 and the tile invisible while its flag (#f53df2d4) is false, the line's
 * place is bound to a level (#22154ed6) and the tile's height to another (#921e95c3). INFERRED: the
 * flag is the recharge in progress, false at rest.
 *
 * CONFIRMED (the data, and the program and tint rules `shieldScreen.ts` traced in the exe):
 * - The two-tone program (`shbc 631fd86e`): mask = smooth((Max + MaxEdge - B) / 2 MaxEdge) x (1 -
 *   smooth((Min + MinEdge - B) / 2 MinEdge)), c = smooth((Cur + Edge - B) / 2 Edge), color = Right +
 *   c (Left - Right), a = mask A color.a, rgb out = mask R color.rgb a, alpha out = a (1 - Additiveness);
 *   B, R, A the bitmap's channels. Additiveness is 1 for blend 41 only.
 * - The tint chain (widget update 0x1415249a0): a node's tint combines with its parent's running tint
 *   by `prop_tint_blend_mode`: 0 multiply, 1 lerp(parent, own, w), 3 own; w = `prop_tint_blend_alpha`
 *   (default 0.5, the widget constructor 0x14151fd80) x the own tint's alpha. The running opacity
 *   multiplies down the tree.
 * - The game lays the UI surface over the scene in linear light (composite to display, `shbc
 *   8188e4e1`/`ac165143`/`f41d7c88`: scene x (1 - ui.a) + ui.rgb, then sRGB-encoded), so the viewer
 *   hands the backdrop to the 3D view's HUD pass (`hudLight3d`, slot 'corner') as a covering layer and
 *   its light, never to a CSS blend.
 *
 * INFERRED (named, not traced):
 * - A quad with `prop_scale_to_bounds` 0 draws at its bitmap's own size (160 x 104), centered on the
 *   box; the bitmaps' opaque area is the box (x 6..153, y 5..98 of the 160 x 104). The dark center
 *   and the light sit in a stack (#10b628c5, across) with the icon and the count, and are taken to be
 *   centered on the box as the fill is.
 * - An unset two-tone color is opaque white; an unset Cur and Max are 1 (shieldScreen.ts).
 * - A node that sets no `prop_alpha_blend_mode` takes its parent's; none of the slot's ancestors sets
 *   one, so #a41cfe10 and #ce885514 alpha-blend (#a41cfe10's `prop_additive_blend` 1 is not read for
 *   the two-tone program, shieldScreen.ts).
 * - Of the slot's states, only state 0 is drawn (`SLOT_EMPTY_STATE`, for a slot holding nothing); the
 *   content's dim on a count of 0 is not played.
 */
import { quadAlpha, type Argb, type SpecNode, type SpecPart } from './reticleScreens'

/** The grenade slot screen, served whole in the HUD set (`ReticleScreens.hud`). */
export const SLOT_SCREEN = 'af8a25b4'
/** The slot's box, canvas units (#d734e251: 150 x 94). */
export const SLOT_BOX: readonly [number, number] = [150, 94]
/**
 * The backdrop's quads, in draw order, by element id (a game update renamed the slot's root and kept
 * its id, `SLOT_ROOT`): the fill #a4c50876, the frame #a41cfe10, the dark center #ce885514, the bottom
 * light #02fb24f6, all of the slot template bd9fbb75 (`libtool cui af8a25b4`).
 */
export const SLOT_BACKDROP_QUADS = ['bd9fbb75:42c27716dad2d1d3', 'bd9fbb75:4d7eee40f7e1f4c9', 'bd9fbb75:4c607618568744c2', 'bd9fbb75:4096b5a6824394e3'] as const

const ADDITIVE = 41

/** One quad of the backdrop with its program's inputs, colors RGBA linear. */
export interface SlotLayer {
  bitmap: string
  /** The running tint, linear RGB. */
  tint: [number, number, number]
  /** The running opacity, unclamped above 1 (the quad's col.a, `reticleScreens.quadAlpha`; the program saturates at its output). */
  opacity: number
  additive: boolean
  cur: number
  min: number
  max: number
  edge: number
  minEdge: number
  maxEdge: number
  left: [number, number, number, number]
  right: [number, number, number, number]
}

function defaultReal(prop: string): number {
  switch (prop) {
    case 'prop_opacity': case 'prop_visible': case 'prop_current_meter_value': case 'prop_max_meter_value': return 1
    case 'prop_tint_blend_alpha': return 0.5
    default: return 0
  }
}

const clamp01 = (v: number) => (v > 1 ? 1 : v < 0 ? 0 : v)
const rgba = (c: Argb | undefined): [number, number, number, number] => (c ? [c[1], c[2], c[3], c[0]] : [1, 1, 1, 1])

/**
 * The slot's root (bd9fbb75 @e383dc), whose tint and opacity the slot's states set, by its element id:
 * the installed template names it #79a28502 (`libtool cui af8a25b4`), an earlier one #f6def3be.
 */
export const SLOT_ROOT = 'bd9fbb75:4de42b6148e383dc'

/**
 * The slot's state 0 (bd9fbb75 state group #2eb73d1d, @9c9dbf on the slot's `state` == 0, 167 ms):
 * the root at opacity 0.7, tinted (0.255, 0.29, 0.333) instead of hud_wires, pushed 20 units back
 * (`prop_offset_z` 20, so the other slot draws over it), and the count at opacity 0.4. CONFIRMED
 * values; INFERRED: state 0 is the slot holding nothing (Jordan's frames 180 to 182 show the empty
 * equipment slot dark and under the grenade slot's edge).
 */
export const SLOT_EMPTY_STATE = { tint: [0.255, 0.29, 0.333] as [number, number, number], opacity: 0.7, countOpacity: 0.4 } as const

/**
 * slotBackdropLayers: the backdrop's quads read from the slot screen, in draw order; null when the
 * screen lacks one. With `root`, the slot's root takes that tint and opacity (a state's values).
 */
export function slotBackdropLayers(part: SpecPart, root?: { tint: readonly [number, number, number]; opacity: number }): SlotLayer[] | null {
  const byId = new Map<string, SpecNode>()
  for (const n of part.nodes) byId.set(n.id, n)
  const out: SlotLayer[] = []
  for (const id of SLOT_BACKDROP_QUADS) {
    const quad = byId.get(id)
    const bitmap = quad?.t?.prop_bitmap_reference?.replace(/^bitm:/, '')
    if (!quad || !bitmap) return null
    // The path from the screen's root down to the quad.
    const path: SpecNode[] = []
    for (let n: SpecNode | undefined = quad; n && path.length < 64; n = n.parent ? byId.get(n.parent) : undefined) path.unshift(n)
    let tint: [number, number, number] = [1, 1, 1]
    let opacity = 1
    let blend = 0
    for (const n of path) {
      const real = (prop: string) => n.r?.[prop] ?? defaultReal(prop)
      const state = root && n.id === SLOT_ROOT ? root : null
      opacity *= Math.max(0, state ? state.opacity : real('prop_opacity'))
      if (n.r && 'prop_alpha_blend_mode' in n.r) blend = n.r.prop_alpha_blend_mode
      const own: Argb | undefined = state ? [1, state.tint[0], state.tint[1], state.tint[2]] : n.c?.prop_tint_color
      if (!own) continue
      const ownRgb: [number, number, number] = [clamp01(own[1]), clamp01(own[2]), clamp01(own[3])]
      const mode = real('prop_tint_blend_mode')
      const w = clamp01(real('prop_tint_blend_alpha') * own[0])
      tint = mode === 3 ? ownRgb : mode === 1 ? [0, 1, 2].map((i) => tint[i] + (ownRgb[i] - tint[i]) * w) as [number, number, number] : [tint[0] * ownRgb[0], tint[1] * ownRgb[1], tint[2] * ownRgb[2]]
    }
    const real = (prop: string) => quad.r?.[prop] ?? defaultReal(prop)
    out.push({
      bitmap, tint, opacity: quadAlpha(opacity), additive: blend === ADDITIVE,
      cur: real('prop_current_meter_value'), min: real('prop_min_meter_value'), max: real('prop_max_meter_value'),
      edge: real('prop_edge_filter_amount'), minEdge: real('minedgefilteramount'), maxEdge: real('maxedgefilteramount'),
      left: rgba(quad.c?.prop_color_left), right: rgba(quad.c?.prop_color_right),
    })
  }
  return out
}

/** smoothRatio: the program's smooth(saturate(num / den)); a zero edge is a step (num > 0). */
function smoothRatio(num: number, den: number): number {
  if (den <= 0) return num > 0 ? 1 : 0
  const t = clamp01(num / den)
  return t * t * (3 - 2 * t)
}

/** A bitmap's decoded pixels (RGBA 8-bit, as served: B and A are data, not color). */
export interface BitmapPixels { w: number; h: number; data: ArrayLike<number> }

/** sampleBitmap: R, B, A (0..1) at texel position (x, y) (pixel centers at +0.5), bilinear, clamped. */
function sampleBitmap(p: BitmapPixels, x: number, y: number, out: number[]): void {
  const fx = Math.min(p.w - 1, Math.max(0, x - 0.5)), fy = Math.min(p.h - 1, Math.max(0, y - 0.5))
  const x0 = Math.floor(fx), y0 = Math.floor(fy)
  const x1 = Math.min(p.w - 1, x0 + 1), y1 = Math.min(p.h - 1, y0 + 1)
  const ax = fx - x0, ay = fy - y0
  for (let k = 0; k < 3; k++) {
    const ch = k === 0 ? 0 : k === 1 ? 2 : 3
    const v00 = p.data[(y0 * p.w + x0) * 4 + ch], v10 = p.data[(y0 * p.w + x1) * 4 + ch]
    const v01 = p.data[(y1 * p.w + x0) * 4 + ch], v11 = p.data[(y1 * p.w + x1) * 4 + ch]
    out[k] = ((v00 * (1 - ax) + v10 * ax) * (1 - ay) + (v01 * (1 - ax) + v11 * ax) * ay) / 255
  }
}

/**
 * The backdrop at one point of the box (`ux`, `uy` in canvas units, 0..150 x 0..94), as the UI surface
 * holds it: `cover` the premultiplied linear color and alpha of its alpha-blended quads, `light` the
 * linear light of its additive ones (drawn last here, so nothing covers it).
 */
export interface SlotSample { cover: [number, number, number, number]; light: [number, number, number] }

/** slotBackdropAt: the layers evaluated at one point of the box; a layer whose bitmap is missing is skipped. */
export function slotBackdropAt(layers: readonly SlotLayer[], pixels: (bitmap: string) => BitmapPixels | null, ux: number, uy: number, out: SlotSample, tmp: number[] = [0, 0, 0]): SlotSample {
  const c = out.cover, l = out.light
  c[0] = c[1] = c[2] = c[3] = 0
  l[0] = l[1] = l[2] = 0
  for (const L of layers) {
    const p = pixels(L.bitmap)
    if (!p) continue
    // At its own size, centered on the box.
    sampleBitmap(p, ux + (p.w - SLOT_BOX[0]) / 2, uy + (p.h - SLOT_BOX[1]) / 2, tmp)
    const [R, B, A] = tmp
    const mask = smoothRatio(L.max + L.maxEdge - B, 2 * L.maxEdge) * (1 - smoothRatio(L.min + L.minEdge - B, 2 * L.minEdge))
    const k = smoothRatio(L.cur + L.edge - B, 2 * L.edge)
    const ca = L.right[3] + k * (L.left[3] - L.right[3])
    // color x alpha, then saturated: the program's order (`quadAlpha`).
    const a = mask * A * ca * L.opacity
    if (a <= 0) continue
    const cover = a > 1 ? 1 : a
    const rgb = [0, 1, 2].map((i) => Math.min(1, mask * R * (L.right[i] + k * (L.left[i] - L.right[i])) * L.tint[i] * a))
    if (L.additive) {
      // Alpha out 0: its color adds to the surface and its alpha is left as it was.
      for (let i = 0; i < 3; i++) l[i] += rgb[i]
    } else {
      // A covering quad drawn after light takes that light away by its alpha, as the surface's blend does.
      for (let i = 0; i < 3; i++) { c[i] = rgb[i] + c[i] * (1 - cover); l[i] *= 1 - cover }
      c[3] = cover + c[3] * (1 - cover)
    }
  }
  return out
}
