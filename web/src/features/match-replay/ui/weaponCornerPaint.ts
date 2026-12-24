// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponCornerPaint.ts — the weapon corner (CUI screen `ecab1ddc`) painted from its layout record:
 * flat at canvas-unit density over `cornerRegion`, then bent through the game's HUD warp, as the
 * shield screen and the score bar are. One painter for the live HUD and the video export.
 *
 * What is drawn comes from `model/weaponCornerState.cornerPrims` (each widget by its type at its
 * record rectangle; the gaps in `skipped`), and is drawn by the reticle screens' own primitive
 * painter (`reticleScreens.paintReticleScreen`: its bitmap lookup, tint and quad alpha), so no new
 * quad, tint or text code lives here. No WebGL program is added: the warp's is warmed at load.
 * Every image a state draws is named by `cornerArtNeeded` for the caller's warm-up to decode.
 *
 * Raster density: `k = max(1, 2 x unit)` device pixels per canvas unit, unit the view's canvas unit
 * (`canvasUnitPx`, half a pixel at 1080p): at least one pixel a unit, twice the output's density, so
 * the warp's bilinear resample has two source pixels per output pixel and the digits' edges stay
 * sharp (a flat layer at the output's own density softens them through the resample). The shield
 * screen paints at the unit itself; its art is soft-edged and larger.
 */
import type { HudWarp } from '../model/hudWarp'
import { paintReticleScreen } from '../model/reticleScreens'
import type { SlotLayer } from '../model/slotBackdrop'
import { type CornerLayout, type CornerRect, cornerRegion } from '../model/weaponCornerLayout'
import { type CornerLayer, type CornerSkip, cornerPrims, cornerStateRects, type WeaponCornerState } from '../model/weaponCornerState'
import { CPU_2D, type CanvasRegion, canvasUnitPx, paintWarped, paintWarpedCpu, warpBox } from './hudWarpPaint'
import { paintSlotBackdrops, type SlotRect } from './slotBackdropPaint'

type Img = CanvasImageSource & { width: number; height: number }

/** The art a paint reads: the served image of an image key (`imageKey`: "<bitmap>" or "<bitmap>#<frame>"). */
export interface CornerArt {
  images: (key: string) => Img | null | undefined
}

/** A canvas maker (the page's `document.createElement('canvas')` by default; tests and export may pass their own). */
export type MakeCanvas = () => HTMLCanvasElement
const defaultCanvas: MakeCanvas = () => document.createElement('canvas')

/** cornerFlatRegion: the record's region on whole canvas units (the flat layer's box). */
export function cornerFlatRegion(layout: CornerLayout): CanvasRegion | null {
  const r = cornerRegion(layout)
  if (!r) return null
  const x = Math.floor(r[0]), y = Math.floor(r[1])
  return { x, y, w: Math.ceil(r[0] + r[2]) - x, h: Math.ceil(r[1] + r[3]) - y }
}

/** cornerRasterK: device pixels per canvas unit for the flat layers of a view `viewH` CSS pixels tall at `dpr`. */
export function cornerRasterK(viewH: number, dpr: number): number {
  return Math.max(1, 2 * canvasUnitPx(viewH, dpr))
}

/**
 * paintCornerFlat: paint `layer` of the state flat onto `ctx`, whose canvas covers the record's
 * region (`cornerFlatRegion`) at `k` device pixels per canvas unit (top-left = the region's). Returns
 * what was skipped (widgets the record cannot draw yet).
 */
export function paintCornerFlat(ctx: CanvasRenderingContext2D, layout: CornerLayout, state: WeaponCornerState, art: CornerArt, k: number, layer: CornerLayer, light?: CanvasRenderingContext2D | null): CornerSkip[] {
  const region = cornerFlatRegion(layout)
  if (!region) return []
  const { prims, skipped } = cornerPrims(layout, state, layer)
  // Additive widgets (blend 41: the rules, the held weapon's line art, the slot glass) are light: with
  // `light` (a canvas the size of `ctx`) they go there for the 3D view to add over the scene; without
  // it they are added into `ctx` in linear light, which only shows on a canvas that holds the frame
  // (the export): on a transparent canvas the added light keeps the canvas's alpha 0 and is lost.
  // In draw order (`inOrder`), as the game's UI surface composites: a covering widget drawn after an
  // additive one takes that light away by its alpha. Laid all on top instead, the slot sheen `@4394e3`
  // (blend 41) added its white over the damage badge drawn after it, washing the badge's yellow toward
  // white once the HUD Opacity raised both.
  if (prims.length > 0) paintReticleScreen(ctx, prims, -region.x * k, -region.y * k, k, art.images, light ?? undefined, true)
  return skipped
}

export interface WeaponCornerPaint {
  /** The warped box the paint covered (view device pixels), from the region's warped grid. */
  box: { x: number; y: number; w: number; h: number } | null
  skipped: CornerSkip[]
}

export interface PaintCornerOptions {
  /** The exact CPU warp (the video export) instead of the GPU twin. */
  exact?: boolean
  /** The layers to paint (both by default, static under live). */
  layers?: readonly CornerLayer[]
  /** Where `target`'s canvas sits in the view's device pixels (a canvas the size of the warped box). */
  origin?: { x: number; y: number }
  /** The layer's alpha on the target (the HUD Opacity's group part, `hudOpacityAlpha`). */
  alpha?: number
  canvas?: MakeCanvas
  /**
   * Where the additive light goes, warped the same way: a canvas placed as `target`'s (sRGB-encoded,
   * premultiplied light, `paintReticleScreen`'s `light`) for the 3D view to add (`hudLight`). It is
   * warped at alpha 1 (the 3D view's gain applies the HUD Opacity). Without it the light is added
   * into each flat layer (right only on a target that holds the frame: the export).
   */
  light?: CanvasRenderingContext2D | null
}

const flats = new Map<string, HTMLCanvasElement>()
const lightFlats = new Map<string, HTMLCanvasElement>()

/**
 * paintWeaponCorner: rasterize the state's layers flat (`paintCornerFlat`, `cornerRasterK`) and bend
 * each through `warp` onto `target`, whose canvas covers a view `viewW` x `viewH` CSS pixels at `dpr`
 * (or the part of it at `origin`). `paintWarped`, or `paintWarpedCpu` when `exact`.
 */
export function paintWeaponCorner(target: CanvasRenderingContext2D, layout: CornerLayout, state: WeaponCornerState, art: CornerArt, warp: HudWarp, viewW: number, viewH: number, dpr: number, opts: PaintCornerOptions = {}): WeaponCornerPaint {
  const region = cornerFlatRegion(layout)
  if (!region || viewW <= 0 || viewH <= 0) return { box: null, skipped: [] }
  const k = cornerRasterK(viewH, dpr)
  const make = opts.canvas ?? defaultCanvas
  const skipped: CornerSkip[] = []
  for (const layer of opts.layers ?? ['static', 'live']) {
    const flat = opts.canvas ? make() : flats.get(layer) ?? make()
    if (!opts.canvas) flats.set(layer, flat)
    const w = Math.max(1, Math.round(region.w * k)), h = Math.max(1, Math.round(region.h * k))
    if (flat.width !== w) flat.width = w
    if (flat.height !== h) flat.height = h
    const g = flat.getContext('2d', CPU_2D)
    if (!g) continue
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.clearRect(0, 0, w, h)
    let lg: CanvasRenderingContext2D | null = null
    let lflat: HTMLCanvasElement | null = null
    if (opts.light) {
      lflat = opts.canvas ? make() : lightFlats.get(layer) ?? make()
      if (!opts.canvas) lightFlats.set(layer, lflat)
      if (lflat.width !== w) lflat.width = w
      if (lflat.height !== h) lflat.height = h
      lg = lflat.getContext('2d', CPU_2D)
      if (lg) { lg.setTransform(1, 0, 0, 1, 0, 0); lg.clearRect(0, 0, w, h) }
    }
    skipped.push(...paintCornerFlat(g, layout, state, art, w / region.w, layer, lg))
    if (opts.exact) paintWarpedCpu(target, flat, region, warp, viewW, viewH, dpr, opts.alpha ?? 1, opts.origin)
    else paintWarped(target, flat, region, warp, viewW, viewH, dpr, opts.alpha ?? 1, opts.origin)
    if (opts.light && lflat && lg) {
      if (opts.exact) paintWarpedCpu(opts.light, lflat, region, warp, viewW, viewH, dpr, 1, opts.origin)
      else paintWarped(opts.light, lflat, region, warp, viewW, viewH, dpr, 1, opts.origin)
    }
  }
  return { box: warpedRegionBox(region, warp, viewW, viewH, dpr), skipped }
}

/** warpedRegionBox: the device-pixel box the warp paints a region into (the warp's own output box). */
export function warpedRegionBox(region: CanvasRegion, warp: HudWarp, viewW: number, viewH: number, dpr: number): { x: number; y: number; w: number; h: number } | null {
  const b = warpBox(region, warp, viewW, viewH, dpr)
  return b ? { x: b.x0, y: b.y0, w: Math.ceil(b.w / b.q), h: Math.ceil(b.h / b.q) } : null
}

// ---- the slot backdrop -------------------------------------------------------------------------

/** The ability slot instance root (`bd9fbb75` `@e383dc`, hud_layout.go `cornerSlotLocal`): its rectangle is the slot's box. */
const SLOT_ROOT = /@e383dc\b.*\[bd9fbb75\]/

/**
 * cornerSlotRects: the ability slots' canvas rectangles for the state, left to right, each marked
 * empty when its slot holds nothing. INFERRED: the list's first (left) item is the grenade slot, the
 * second the equipment (the DOM corner's order); the record keys widgets by id, not in tree order.
 */
export function cornerSlotRects(layout: CornerLayout, state: WeaponCornerState): { rect: CornerRect; empty: boolean }[] {
  const { rects } = cornerStateRects(layout, state)
  const roots = Object.entries(layout.widgets).filter(([, w]) => SLOT_ROOT.test(w.name)).map(([id]) => rects[id]).filter((r) => r && r[2] > 0 && r[3] > 0)
  roots.sort((a, b) => a[0] - b[0])
  const filled = [state.slots.grenade.filled, state.slots.equipment.filled]
  return roots.map((rect, i) => ({ rect, empty: !(filled[i] ?? false) }))
}

export interface CornerBackdrop {
  /** The covering layer and the light, warped, each the size of `box` (`hudLight3d`'s two canvases). */
  cover: HTMLCanvasElement
  light: HTMLCanvasElement
  /** Where they sit in the view (device pixels). */
  box: { x: number; y: number; w: number; h: number }
}

/**
 * paintCornerBackdrop: the slot backdrop (`slotBackdropPaint.paintSlotBackdrops`, the served slot
 * screen's layers) painted flat at the record's slot rectangles and warped like the corner, into
 * two canvases the size of the warped box. Null when no slot has a rectangle or nothing was drawn.
 */
export function paintCornerBackdrop(layout: CornerLayout, state: WeaponCornerState, layers: readonly SlotLayer[], warp: HudWarp, viewW: number, viewH: number, dpr: number, opts: { exact?: boolean; canvas?: MakeCanvas } = {}): CornerBackdrop | null {
  const region = cornerFlatRegion(layout)
  const slots = cornerSlotRects(layout, state)
  if (!region || slots.length === 0) return null
  const box = warpedRegionBox(region, warp, viewW, viewH, dpr)
  if (!box) return null
  const make = opts.canvas ?? defaultCanvas
  const k = cornerRasterK(viewH, dpr)
  const w = Math.max(1, Math.round(region.w * k)), h = Math.max(1, Math.round(region.h * k))
  const kk = w / region.w
  const flatSlots: SlotRect[] = slots.map(({ rect, empty }) => ({ x: (rect[0] - region.x) * kk, y: (rect[1] - region.y) * kk, w: rect[2] * kk, h: rect[3] * kk, empty }))
  const flatCover = make(), flatLight = make()
  if (!paintSlotBackdrops(flatCover, flatLight, w, h, flatSlots, layers)) return null
  const out = (src: HTMLCanvasElement): HTMLCanvasElement => {
    const c = make()
    c.width = box.w; c.height = box.h
    const g = c.getContext('2d', CPU_2D)
    if (g) {
      if (opts.exact) paintWarpedCpu(g, src, region, warp, viewW, viewH, dpr, 1, { x: box.x, y: box.y })
      else paintWarped(g, src, region, warp, viewW, viewH, dpr, 1, { x: box.x, y: box.y })
    }
    return c
  }
  return { cover: out(flatCover), light: out(flatLight), box }
}
