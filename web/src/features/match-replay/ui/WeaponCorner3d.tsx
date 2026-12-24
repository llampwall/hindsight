// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * WeaponCorner3d.tsx — the first-person HUD's weapon corner drawn from the game's own layout record
 * (CUI screen `ecab1ddc`, `model/weaponCornerLayout.ts`) through the game's HUD warp, in place of the
 * DOM corner when the `it3d.weaponCornerV2` switch is on (`weaponCornerV2On`, read once at mount).
 *
 * Two page canvases over the 3D view, each the size of the corner's warped box (`warpedRegionBox` of
 * `cornerFlatRegion`, view device pixels) and placed there in CSS pixels: the `static` layer (rules,
 * icons, slot glyphs) and the `live` layer (digits, counts, name tag). A layer repaints only when its
 * key changes (`cornerStaticKey`, `cornerLiveKey`: a shot repaints `live` only), never per frame; a
 * resize, a pixel ratio change, a new served warp or record, or a bitmap arriving repaints both.
 * The HUD Opacity is the painter's `alpha`. No new WebGL program: `paintWeaponCorner` warps with the
 * HUD warp program the load already warmed.
 *
 * The slot backdrop goes into the 3D scene in linear light as before (`hudLight('corner', ...)`):
 * its cover and light come from `paintCornerBackdrop` at the record's slot rectangles, laid over the
 * static canvas (the same warped box). Both are CPU canvases painted at warp time, so the draw
 * thread's copy (`drawClient.light`, `createImageBitmap`) reads pixels that are already theirs.
 *
 * For the theater tool, invisible boxes carry `data-hud-weapon`, `data-hud-ammo` and
 * `data-hud-corner` at the warped boxes of the held icon, the ammo digits and the whole corner.
 */
import { type RefObject, useEffect, useRef } from 'react'
import { servedHudWarp, servedHudWarps, onServedHudWarps, type HudWarp } from '../model/hudWarp'
import { servedCornerLayout } from '../model/reticleScreens'
import { cornerCase, type CornerLayout, type CornerRect, warpedBox } from '../model/weaponCornerLayout'
import { type CornerHudReading, type CornerStateInputs, cornerLayoutState, cornerLiveKey, cornerPrims, cornerStaticKey, weaponCornerState, type WeaponCornerState } from '../model/weaponCornerState'
import { reticleImage, reticleImagesGen } from './reticleImages'
import { servedSlotLayers } from './slotBackdropPaint'
import { CPU_2D } from './hudWarpPaint'
import { type CornerArt, type CornerBackdrop, cornerFlatRegion, paintCornerBackdrop, paintWeaponCorner, warpedRegionBox } from './weaponCornerPaint'

/** The switch: `'1'` draws this corner, anything else the DOM corner (the default). */
export const WEAPON_CORNER_V2_KEY = 'it3d.weaponCornerV2'

/** weaponCornerV2On: the switch as stored now (read once by the HUD at mount). */
export function weaponCornerV2On(): boolean {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem(WEAPON_CORNER_V2_KEY) === '1' } catch { return false }
}

/** The corner's art: the served reticle bitmaps by image key (`bitmap` or `bitmap#frame`). */
export const CORNER_ART: CornerArt = { images: reticleImage }

/** The part of the 3D view the corner talks to: the HUD light slot of its backdrop. */
export interface CornerScene {
  hudLight(source: 'corner', light: HTMLCanvasElement | null, over: Element | null, gain: number, cover?: HTMLCanvasElement | null): void
}

export interface WeaponCornerProps {
  /** `readHud`'s reading (null: dead or no player: nothing drawn). */
  reading: CornerHudReading | null
  inputs: CornerStateInputs
  /** The HUD Opacity's group alpha (`hudOpacityAlpha`): the painter's alpha and the backdrop's gain. */
  hudAlpha: number
  sceneRef?: RefObject<CornerScene | null>
  /** Test seams: the record and the warp (the served ones by default). */
  layout?: CornerLayout | null
  warp?: (name: string, viewW: number, viewH: number) => HudWarp | null
}

/** What the last paint of each layer drew from: null forces a repaint. */
interface Painted { view: string | null; static: string | null; live: string | null; backdrop: string | null }

/** The box (CSS px of the view) of a canvas rectangle through the warp. */
function cssBox(r: CornerRect, warp: HudWarp, vw: number, vh: number): { left: number; top: number; width: number; height: number } {
  const b = warpedBox(r, warp, vw, vh).box
  return { left: b[0], top: b[1], width: b[2], height: b[3] }
}

/** The union of canvas rectangles (null when none has area). */
function unionRect(rs: readonly CornerRect[]): CornerRect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const r of rs) {
    if (!(r[2] > 0 && r[3] > 0)) continue
    x0 = Math.min(x0, r[0]); y0 = Math.min(y0, r[1]); x1 = Math.max(x1, r[0] + r[2]); y1 = Math.max(y1, r[1] + r[3])
  }
  return x0 <= x1 ? [x0, y0, x1 - x0, y1 - y0] : null
}

/** The held weapon icon's and the ammo digits' canvas rectangles for the state (the theater boxes). */
export function cornerPartRects(layout: CornerLayout, state: WeaponCornerState): { weapon: CornerRect | null; ammo: CornerRect | null } {
  const stat = cornerPrims(layout, state, 'static').drawn
  const held = new Set(layout.slotInstances ? [state.slot === 'b+a' ? layout.slotInstances.b : state.slot === 'd' ? layout.slotInstances.d : layout.slotInstances.a] : [])
  const icon = stat.filter((d) => (d.image.startsWith('bc17adf1') || d.image.startsWith('e39747c8')) && held.has(layout.widgets[d.id]?.instance ?? '')).map((d) => d.rect)
  const digits = cornerPrims(layout, state, 'live').drawn.map((d) => d.rect)
  return { weapon: unionRect(icon), ammo: unionRect(digits) }
}

/**
 * WeaponCorner3d — the corner's two canvases and theater boxes over the whole view (the wrapper's
 * box is the view's). Repaints from the effect after each render only what changed.
 */
export function WeaponCorner3d({ reading, inputs, hudAlpha, sceneRef, layout: layoutProp, warp: warpOf = servedHudWarp }: WeaponCornerProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const staticRef = useRef<HTMLCanvasElement | null>(null)
  const liveRef = useRef<HTMLCanvasElement | null>(null)
  const weaponBoxRef = useRef<HTMLDivElement | null>(null)
  const ammoBoxRef = useRef<HTMLDivElement | null>(null)
  const cornerBoxRef = useRef<HTMLDivElement | null>(null)
  const painted = useRef<Painted>({ view: null, static: null, live: null, backdrop: null })
  const identity = useRef<{ warps: unknown; layout: unknown }>({ warps: undefined, layout: undefined })
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null)
  const paintRef = useRef<() => void>(() => {})
  /** Each layer's warped light, and the slot's composed light and cover (all the warped box's size). */
  const lightsRef = useRef<{ static: HTMLCanvasElement; live: HTMLCanvasElement; light: HTMLCanvasElement; cover: HTMLCanvasElement } | null>(null)
  const backdropRef = useRef<CornerBackdrop | null>(null)

  paintRef.current = () => {
    if (retry.current) { clearTimeout(retry.current); retry.current = null }
    const root = rootRef.current, sc = staticRef.current, lc = liveRef.current
    if (!root || !sc || !lc) return
    const layout = layoutProp === undefined ? servedCornerLayout() : layoutProp
    const state = layout ? weaponCornerState(reading, inputs) : null
    const vw = root.clientWidth, vh = root.clientHeight
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1
    const warp = layout && vw > 0 && vh > 0 ? warpOf(layout.warp, vw, vh) : null
    const region = layout ? cornerFlatRegion(layout) : null
    const box = layout && warp && region ? warpedRegionBox(region, warp, vw, vh, dpr) : null
    if (!layout || !state || !warp || !region || !box) {
      for (const c of [sc, lc]) { c.width = 0; c.height = 0 }
      if (painted.current.view !== null) sceneRef?.current?.hudLight('corner', null, null, 0)
      painted.current = { view: null, static: null, live: null, backdrop: null }
      backdropRef.current = null
      return
    }
    // The view: its size, pixel ratio, alpha, the served warps and record, and the bitmaps as loaded.
    const warps = servedHudWarps()
    const same = identity.current.warps === warps && identity.current.layout === layout
    identity.current = { warps, layout }
    const view = JSON.stringify([vw, vh, dpr, hudAlpha, reticleImagesGen()])
    if (!same || painted.current.view !== view) painted.current = { view, static: null, live: null, backdrop: null }
    const place = (c: HTMLCanvasElement) => {
      if (c.width !== box.w) c.width = box.w
      if (c.height !== box.h) c.height = box.h
      Object.assign(c.style, { left: `${box.x / dpr}px`, top: `${box.y / dpr}px`, width: `${box.w / dpr}px`, height: `${box.h / dpr}px` })
    }
    // With the 3D view, the corner composites there as the game's UI surface (as the shield screen
    // does): its covering layers (slot backdrop, static, live) laid on the scene, then its additive
    // light (the rules, the held weapon's line art, the slot glass) added over them in linear light,
    // so the page canvases are hidden and painted at alpha 1 (the slot's gain is the HUD Opacity).
    // Without it the canvases show at the HUD Opacity, each with its light added on top.
    const scene = sceneRef?.current ?? null
    const lights = lightsRef.current ?? (lightsRef.current = { static: document.createElement('canvas'), live: document.createElement('canvas'), light: document.createElement('canvas'), cover: document.createElement('canvas') })
    const paintLayer = (c: HTMLCanvasElement, light: HTMLCanvasElement, layer: 'static' | 'live') => {
      place(c)
      if (light.width !== box.w) light.width = box.w
      if (light.height !== box.h) light.height = box.h
      const g = c.getContext('2d', CPU_2D), lg = light.getContext('2d', CPU_2D)
      if (!g || !lg) return
      g.setTransform(1, 0, 0, 1, 0, 0)
      g.clearRect(0, 0, c.width, c.height)
      lg.setTransform(1, 0, 0, 1, 0, 0)
      lg.clearRect(0, 0, light.width, light.height)
      paintWeaponCorner(g, layout, state, CORNER_ART, warp, vw, vh, dpr, { layers: [layer], origin: { x: box.x, y: box.y }, alpha: scene ? 1 : hudAlpha, light: lg })
      if (!scene) {
        g.save()
        g.globalCompositeOperation = 'lighter'
        g.globalAlpha = hudAlpha
        g.drawImage(light, 0, 0)
        g.restore()
      }
    }
    const sk = cornerStaticKey(layout, state), lk = cornerLiveKey(layout, state)
    const staticNew = painted.current.static !== sk
    const liveNew = painted.current.live !== lk
    if (staticNew) { paintLayer(sc, lights.static, 'static'); painted.current.static = sk }
    if (liveNew) { paintLayer(lc, lights.live, 'live'); painted.current.live = lk }
    if (staticNew || liveNew) placeBoxes(layout, state, warp, vw, vh, region)
    for (const c of [sc, lc]) c.style.visibility = scene ? 'hidden' : 'visible'
    // The slot backdrop: its slots' rectangles and fill follow the abilities case.
    const ls = cornerLayoutState(state)
    const bk = JSON.stringify([cornerCase(ls).abilities, ls.grenadeFilled, ls.equipmentFilled])
    let backdropNew = false
    if (painted.current.backdrop !== bk) {
      const layers = servedSlotLayers()
      // Not served yet (the slot screen's bitmaps still loading): none laid; look again shortly.
      if (!layers) { backdropRef.current = null; retry.current = setTimeout(() => paintRef.current(), 1000) }
      else { backdropRef.current = paintCornerBackdrop(layout, state, layers, warp, vw, vh, dpr); painted.current.backdrop = bk }
      backdropNew = true
    }
    if (!scene || !(staticNew || liveNew || backdropNew)) return
    // One slot, one cover and one light, all the size of the warped box: the backdrop's, then the
    // static and live layers' (covers laid in that order; lights summed).
    const bd = backdropRef.current
    const compose = (out: HTMLCanvasElement, parts: (HTMLCanvasElement | null | undefined)[], op: GlobalCompositeOperation) => {
      if (out.width !== box.w) out.width = box.w
      if (out.height !== box.h) out.height = box.h
      const g = out.getContext('2d', CPU_2D)
      if (!g) return
      g.setTransform(1, 0, 0, 1, 0, 0)
      g.globalCompositeOperation = 'source-over'
      g.clearRect(0, 0, out.width, out.height)
      g.globalCompositeOperation = op
      for (const p of parts) if (p && p.width > 0 && p.height > 0) g.drawImage(p, 0, 0, box.w, box.h)
      g.globalCompositeOperation = 'source-over'
    }
    compose(lights.cover, [bd?.cover, sc, lc], 'source-over')
    compose(lights.light, [bd?.light, lights.static, lights.live], 'lighter')
    scene.hudLight('corner', lights.light, sc, hudAlpha, lights.cover)
  }

  const placeBoxes = (layout: CornerLayout, state: WeaponCornerState, warp: HudWarp, vw: number, vh: number, region: { x: number; y: number; w: number; h: number }) => {
    const parts = cornerPartRects(layout, state)
    const put = (el: HTMLDivElement | null, r: CornerRect | null) => {
      if (!el) return
      if (!r) { el.style.display = 'none'; return }
      const b = cssBox(r, warp, vw, vh)
      Object.assign(el.style, { display: 'block', left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px` })
    }
    put(weaponBoxRef.current, parts.weapon)
    put(ammoBoxRef.current, parts.ammo)
    put(cornerBoxRef.current, [region.x, region.y, region.w, region.h])
  }

  useEffect(() => paintRef.current())
  useEffect(() => onServedHudWarps(() => paintRef.current()), [])
  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => paintRef.current())
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // A pixel ratio change (a move to another screen, a zoom) repaints both layers.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    let mq: MediaQueryList | null = null
    const watch = () => {
      mq?.removeEventListener('change', onChange)
      mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      mq.addEventListener('change', onChange)
    }
    const onChange = () => { watch(); paintRef.current() }
    watch()
    return () => mq?.removeEventListener('change', onChange)
  }, [])
  useEffect(() => () => {
    if (retry.current) clearTimeout(retry.current)
    if (painted.current.view !== null) sceneRef?.current?.hudLight('corner', null, null, 0)
  }, [sceneRef])

  const canvasStyle = { position: 'absolute', pointerEvents: 'none' } as const
  // Empty boxes (nothing painted), shown so the tool's visibility check holds for them.
  const boxStyle = { position: 'absolute', pointerEvents: 'none', display: 'none' } as const
  return <div ref={rootRef} data-weapon-corner="game" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
    <canvas ref={staticRef} data-weapon-corner-layer="static" aria-hidden="true" style={canvasStyle} />
    <canvas ref={liveRef} data-weapon-corner-layer="live" aria-hidden="true" style={canvasStyle} />
    <div ref={cornerBoxRef} data-hud-corner aria-hidden="true" style={boxStyle} />
    <div ref={weaponBoxRef} data-hud-weapon aria-hidden="true" style={boxStyle} />
    <div ref={ammoBoxRef} data-hud-ammo aria-hidden="true" style={boxStyle} />
  </div>
}
