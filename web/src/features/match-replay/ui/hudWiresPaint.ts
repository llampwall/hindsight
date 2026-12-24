// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudWiresPaint.ts — the visor wires (`model/hudWires.ts`) painted into a light canvas for the 3D
 * view's HUD pass (`hudLight3d`, slot 'wires'), at the HUD Opacity. The wires are rastered flat once
 * (they are static) over their region of the HUD canvas, then bent through the shield bar's HUD warp
 * (the served `HUD_WARP_SHIELD_NAME`, `paintWarped`) onto a view-sized canvas, as `ShieldBar3d` does for the bar:
 * the wires screen (subscreen #4a8fbfac) and the bar's (#8ba72744) are stretched siblings of the
 * shield holder 1a714eb8, both 3840 x 2160 (`libtool cui 1a714eb8`, CONFIRMED), so they share its space.
 * INFERRED: the holder's warp is the bar's (the warp is taken per screen; the wires screen names none
 * of its own here).
 */
import { HUD_WARP_SHIELD_NAME, servedHudWarp } from '../model/hudWarp'
import { HUD_WIRES_GROUPS, HUD_WIRES_REGION, HUD_WIRES_SCREEN, HUD_WIRES_URL, parseHudWires, rasterizeWires, type HudWireMesh } from '../model/hudWires'
import { hudScreenPart, servedBitmapSize } from '../model/reticleScreens'
import { screenLightQuads, type ShieldLightQuad } from '../model/shieldScreen'
import { CPU_2D, paintWarped } from './hudWarpPaint'
import { ensureReticleImages } from './reticleImages'
import { bitmapPixels } from './slotBackdropPaint'

/** Pixels per HUD canvas unit of the flat raster. */
const WIRES_K = 0.5

let meshes: Record<string, HudWireMesh> | null = null
let fetching: Promise<void> | null = null
let flat: { part: object; canvas: HTMLCanvasElement | null } | null = null

/** ensureHudWireMeshes: the served meshes, fetched once (a missing file leaves them null: nothing drawn). */
export function ensureHudWireMeshes(): Promise<void> {
  if (meshes || fetching) return fetching ?? Promise.resolve()
  fetching = (async () => {
    try {
      const res = await fetch(HUD_WIRES_URL)
      if (res.ok) meshes = parseHudWires(await res.json())
    } catch {
      // Not served (a HUD set before the wires): nothing drawn.
    } finally {
      fetching = null
    }
  })()
  return fetching
}

const srgb = (v: number) => { const c = v > 1 ? 1 : v < 0 ? 0 : v; return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055 }

/**
 * lightToRgba: linear light (RGB floats) as the straight RGBA a light canvas holds (srgb(L) premultiplied:
 * color srgb(L) / m at alpha m, m the largest channel).
 */
export function lightToRgba(light: Float32Array, n: number, out: Uint8ClampedArray): void {
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const r = srgb(light[3 * i]), g = srgb(light[3 * i + 1]), b = srgb(light[3 * i + 2])
    const m = Math.max(r, g, b)
    if (m <= 0) continue
    out[o] = (255 * r) / m; out[o + 1] = (255 * g) / m; out[o + 2] = (255 * b) / m; out[o + 3] = 255 * m
  }
}

/**
 * yieldSlice: resolves in the main thread's next idle time (bounded, so a busy load still moves on),
 * so each slice of the raster is its own short task. A timer where there is no idle callback.
 */
function yieldSlice(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS })
    else setTimeout(resolve, 0)
  })
}
const IDLE_TIMEOUT_MS = 100
/** The raster's slice: wire quads are drawn until this much time has passed, then it yields. */
const SLICE_MS = 8

/**
 * buildFlat: the wires rastered flat over HUD_WIRES_REGION for the served screen `part`, quad by
 * quad in slices of about SLICE_MS (`rasterizeWires` adds into the light, so the quads drawn one at
 * a time sum to the same raster).
 * It ran as one 2.1 s task at the first first-person frame (Live Fire, film 0:21): it now runs at
 * load (`prepareHudWires`) in short slices. Null when nothing draws.
 */
async function buildFlat(part: object, quads: readonly ShieldLightQuad[], wireMeshes: Record<string, HudWireMesh>): Promise<HTMLCanvasElement | null> {
  const R = HUD_WIRES_REGION
  const w = Math.ceil(R.w * WIRES_K), h = Math.ceil(R.h * WIRES_K)
  const light = new Float32Array(w * h * 3)
  let drawn = 0
  await yieldSlice()
  let slice = performance.now()
  for (const q of quads) {
    if (performance.now() - slice > SLICE_MS) { await yieldSlice(); slice = performance.now() }
    drawn += rasterizeWires([q], wireMeshes, bitmapPixels, light, w, h, WIRES_K, R.x, R.y)
  }
  await yieldSlice()
  let canvas: HTMLCanvasElement | null = null
  if (drawn > 0) {
    canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d', CPU_2D)
    if (ctx) {
      const img = ctx.createImageData(w, h)
      lightToRgba(light, w * h, img.data)
      ctx.putImageData(img, 0, 0)
    } else canvas = null
  }
  // A newer screen served while this ran: its own build replaces this one.
  if (hudScreenPart(HUD_WIRES_SCREEN) === part) { flat = { part, canvas }; warped.clear() }
  return canvas
}

let flatBuild: { part: object; done: Promise<HTMLCanvasElement | null> } | null = null

/** flatWires: the flat raster for the served screen, built once (in slices); null when not served or nothing draws. */
async function flatWires(): Promise<HTMLCanvasElement | null> {
  const part = hudScreenPart(HUD_WIRES_SCREEN)
  if (!part || !meshes || typeof document === 'undefined') return null
  if (flat?.part === part) return flat.canvas
  if (flatBuild?.part === part) return flatBuild.done
  const quads = HUD_WIRES_GROUPS.flatMap((g) => screenLightQuads(part, g, servedBitmapSize))
  if (!quads.length || quads.some((q) => !bitmapPixels(q.bitmap))) return null
  const build = { part, done: buildFlat(part, quads, meshes).finally(() => { if (flatBuild === build) flatBuild = null }) }
  flatBuild = build
  return build.done
}

/** How many view sizes keep their warped canvas (a resize and back takes the kept one). */
const WARPED_KEEP = 4
/** The warped canvases by `hudWiresKey`, oldest first. */
const warped = new Map<string, HTMLCanvasElement>()
const warping = new Map<string, Promise<HTMLCanvasElement | null>>()

/** hudWiresKey: the cache key of the wires' canvas for a view `vw` x `vh` CSS pixels at `dpr`. */
export function hudWiresKey(vw: number, vh: number, dpr: number): string {
  return `${vw}x${vh}@${dpr}`
}

/**
 * hudWiresCanvas: the wires' light canvas for a view `vw` x `vh` CSS pixels at `dpr` (warped, covering
 * the view) when it is built; null otherwise. It never rasters: `prepareHudWires` builds it.
 */
export function hudWiresCanvas(vw: number, vh: number, dpr: number): HTMLCanvasElement | null {
  return warped.get(hudWiresKey(vw, vh, dpr)) ?? null
}

/**
 * prepareHudWires: the wires' canvas for a view `vw` x `vh` at `dpr`, built off the frame: the
 * meshes and the HUD set's bitmaps loaded, the flat raster made in slices (once per served screen),
 * then warped in an idle slice of its own and kept by size (`hudWiresCanvas`). The 3D load runs it
 * for the view's box (`replayScene3d` warmUp, step `hud-wires`), so the first first-person frame
 * takes the kept canvas; the HUD runs it for a new size and keeps the old canvas until it resolves.
 * Null when the set serves no wires. Never rejects.
 */
export function prepareHudWires(vw: number, vh: number, dpr: number): Promise<HTMLCanvasElement | null> {
  if (vw <= 0 || vh <= 0 || typeof document === 'undefined') return Promise.resolve(null)
  const key = hudWiresKey(vw, vh, dpr)
  const hit = warped.get(key)
  if (hit) return Promise.resolve(hit)
  const running = warping.get(key)
  if (running) return running
  const job = (async () => {
    await Promise.all([ensureHudWireMeshes(), ensureReticleImages().catch(() => undefined)])
    const src = await flatWires()
    if (!src) return null
    // The shield holder's warp (served with the HUD set); none yet: no canvas, asked again later.
    const warp = servedHudWarp(HUD_WARP_SHIELD_NAME, vw, vh)
    if (!warp) return null
    await yieldSlice()
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(vw * dpr)
    canvas.height = Math.round(vh * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    paintWarped(ctx, src, HUD_WIRES_REGION, warp, vw, vh, dpr)
    warped.delete(key)
    warped.set(key, canvas)
    while (warped.size > WARPED_KEEP) warped.delete(warped.keys().next().value as string)
    return canvas
  })().catch(() => null).finally(() => warping.delete(key))
  warping.set(key, job)
  return job
}

/** resetHudWiresForTests: the module's meshes and canvases forgotten. */
export function resetHudWiresForTests(wireMeshes: Record<string, HudWireMesh> | null = null): void {
  meshes = wireMeshes
  fetching = null
  flat = null
  flatBuild = null
  warped.clear()
  warping.clear()
}
