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
import { hudOpacityContext } from '../model/hudOpacity'
import { HUD_WARP_SHIELD_NAME, servedHudWarp } from '../model/hudWarp'
import { HUD_WIRES_GROUPS, HUD_WIRES_REGION, HUD_WIRES_SCREEN, HUD_WIRES_URL, parseHudWires, rasterizeWires, type HudWireMesh } from '../model/hudWires'
import { hudScreenPart, servedBitmapSize } from '../model/reticleScreens'
import { screenLightQuads, type ShieldLightQuad, type TwoToneProgram } from '../model/shieldScreen'
import { hudWarpGpuInfo, paintWarpedGpu } from './hudWarpGpu'
import { CPU_2D, paintWarpedCpu } from './hudWarpPaint'
import { ensureReticleImages, reticleImage } from './reticleImages'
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
  buildRecord = { atMs: Math.round(performance.now()), w, h, drawn, quads: quads.map((q) => quadRecord(q, wireMeshes)), light: lightStats(light, w * h) }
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
    // The kept canvas is a CPU one, and the GPU warp's pixels are read back into it now: it was a
    // GPU canvas taking the warp context's shared drawing buffer by drawImage, and on a second PC it
    // later held 96% (0, 255, 0, 60) (red in another run) while the same flat warped again by either
    // path was right (`window.__it3dHudWires`, 2026-12-24): what the copy took was the buffer after
    // the context had moved on, not this warp. Read back here, the canvas holds this warp only.
    const ctx = canvas.getContext('2d', CPU_2D)
    if (!ctx) return null
    if (!paintWarpedGpu(ctx, src, HUD_WIRES_REGION, warp, vw, vh, dpr, 1, undefined, true)) paintWarpedCpu(ctx, src, HUD_WIRES_REGION, warp, vw, vh, dpr)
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
  buildRecord = null
  warped.clear()
  warping.clear()
}

// ---- The read hook (`window.__it3dHudWires()`): what the wires were built from and what they hold. ----
// Nothing here runs per frame: the build keeps one small record, the rest is read when asked.

/** One quad as the flat build took it. */
export interface HudWiresQuadRecord {
  bitmap: string
  geo: string | null
  /** Its box: matrix (box-local to canvas units) and size. */
  m: number[]
  w: number
  h: number
  flipX: boolean
  opacity: number
  tint: number[]
  twoTone: TwoToneProgram | null
  meshTriangles: number | null
  /** The bitmap's pixels when the flat was built (size), null when they were not there. */
  pixels: { w: number; h: number } | null
}

/** The flat build's record: its size, triangles drawn, quads, and its light's range. */
export interface HudWiresBuildRecord {
  atMs: number
  w: number
  h: number
  drawn: number
  quads: HudWiresQuadRecord[]
  light: { lit: number; nan: number; max: [number, number, number] }
}

let buildRecord: HudWiresBuildRecord | null = null

function quadRecord(q: ShieldLightQuad, wireMeshes: Record<string, HudWireMesh>): HudWiresQuadRecord {
  const px = bitmapPixels(q.bitmap)
  const mesh = q.geo ? wireMeshes[q.geo] : undefined
  return {
    bitmap: q.bitmap, geo: q.geo ?? null, m: q.m ? [...q.m] : [], w: q.w, h: q.h, flipX: !!q.flipX, opacity: q.opacity, tint: q.tint ? [...q.tint] : [],
    twoTone: q.twoTone ?? null, meshTriangles: mesh ? Math.floor(mesh.indices.length / 3) : null, pixels: px ? { w: px.w, h: px.h } : null,
  }
}

function lightStats(light: Float32Array, n: number): HudWiresBuildRecord['light'] {
  let lit = 0, nan = 0
  const max: [number, number, number] = [0, 0, 0]
  for (let i = 0; i < n; i++) {
    let any = false
    for (let c = 0; c < 3; c++) {
      const v = light[3 * i + c]
      if (Number.isNaN(v)) { nan++; continue }
      if (v > 0) any = true
      if (v > max[c]) max[c] = v
    }
    if (any) lit++
  }
  return { lit: lit / Math.max(1, n), nan, max }
}

/** A canvas's coarse census: size, the share of pixels not transparent, the most common RGBA values. */
export interface PixelCensus { w: number; h: number; lit: number; top: { rgba: [number, number, number, number]; share: number }[] }

/** pixelCensus: `pixelCensus` of straight RGBA pixels `w` x `h` (the three most common values, transparent included). */
export function pixelCensus(data: ArrayLike<number>, w: number, h: number): PixelCensus {
  const n = w * h
  const counts = new Map<number, number>()
  let lit = 0
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    if (data[o + 3] > 0) lit++
    const key = ((data[o] << 24) | (data[o + 1] << 16) | (data[o + 2] << 8) | data[o + 3]) >>> 0
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([k, c]) => ({ rgba: [k >>> 24, (k >>> 16) & 255, (k >>> 8) & 255, k & 255] as [number, number, number, number], share: c / Math.max(1, n) }))
  return { w, h, lit: lit / Math.max(1, n), top }
}

function canvasCensus(c: HTMLCanvasElement | null): PixelCensus | null {
  if (!c || !c.width || !c.height) return null
  const g = c.getContext('2d')
  if (!g) return null
  return pixelCensus(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height)
}

/** The hook's answer. */
export interface HudWiresReport {
  served: boolean
  meshes: string[] | null
  hudOpacityContext: number
  build: HudWiresBuildRecord | null
  flat: PixelCensus | null
  warped: { key: string; census: PixelCensus | null }[]
  /** The kept flat warped again now into fresh canvases at the newest kept size, by each path. */
  rewarp: { key: string; gpu: PixelCensus | null; cpu: PixelCensus | null } | null
  gpu: ReturnType<typeof hudWarpGpuInfo>
  bitmaps: Record<string, { image: { w: number; h: number } | null; pixels: PixelCensus | null }>
}

/** hudWiresReport: the read hook's answer (reads the canvases once; draws nothing on the view). */
export function hudWiresReport(): HudWiresReport {
  const part = hudScreenPart(HUD_WIRES_SCREEN)
  const src = flat?.canvas ?? null
  const keys = [...warped.keys()]
  let rewarp: HudWiresReport['rewarp'] = null
  const last = keys[keys.length - 1]
  if (src && last) {
    const [size, dprText] = last.split('@')
    const [vw, vh] = size.split('x').map(Number)
    const dpr = Number(dprText)
    const fresh = () => { const c = document.createElement('canvas'); c.width = Math.round(vw * dpr); c.height = Math.round(vh * dpr); return c }
    const g = fresh(), c = fresh()
    const gctx = g.getContext('2d'), cctx = c.getContext('2d')
    const warp = servedHudWarp(HUD_WARP_SHIELD_NAME, vw, vh)
    const gpuDrew = !!gctx && !!warp && paintWarpedGpu(gctx, src, HUD_WIRES_REGION, warp, vw, vh, dpr)
    if (cctx && warp) paintWarpedCpu(cctx, src, HUD_WIRES_REGION, warp, vw, vh, dpr)
    rewarp = { key: last, gpu: gpuDrew ? canvasCensus(g) : null, cpu: cctx ? canvasCensus(c) : null }
  }
  const bitmaps: HudWiresReport['bitmaps'] = {}
  for (const q of buildRecord?.quads ?? []) {
    if (bitmaps[q.bitmap]) continue
    const img = reticleImage(q.bitmap)
    const px = bitmapPixels(q.bitmap)
    bitmaps[q.bitmap] = { image: img ? { w: img.naturalWidth, h: img.naturalHeight } : null, pixels: px ? pixelCensus(px.data, px.w, px.h) : null }
  }
  return {
    served: !!part, meshes: meshes ? Object.keys(meshes) : null, hudOpacityContext: hudOpacityContext(), build: buildRecord,
    flat: canvasCensus(src), warped: keys.map((key) => ({ key, census: canvasCensus(warped.get(key) ?? null) })), rewarp, gpu: hudWarpGpuInfo(), bitmaps,
  }
}

declare global {
  interface Window {
    /** The visor wires' read hook (`hudWiresReport`). */
    __it3dHudWires?: () => HudWiresReport
  }
}

if (typeof window !== 'undefined') window.__it3dHudWires = hudWiresReport
