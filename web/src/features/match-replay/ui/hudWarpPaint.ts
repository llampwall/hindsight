// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudWarpPaint.ts — draw a flat HUD layer through the game's HUD warp (`model/hudWarp`).
 *
 * The game cuts each widget quad into a grid, warps the grid's vertices, and the GPU filters the
 * texture across each warped piece (bilinear). This does the same per pixel on the CPU: every
 * device pixel of the warped region looks up its place in the flat layer and blends the four
 * pixels around it (bilinear, on premultiplied values so a transparent neighbor adds no dark
 * fringe). The edges come out as smooth as the flat layer's own (the old SVG displacement map
 * sampled the nearest pixel, which made the bar stair-step).
 *
 * The lookup (where each output pixel comes from) is fixed for a warp, a view size and a region,
 * so it is built once and cached: the region's grid is warped (cells of WARP_CELL units, the
 * game's own grid is about 27 on the shield quad), and each warped triangle is filled with the
 * inverse of its affine map. A frame is then one getImageData, one loop and one putImageData; the
 * result goes onto the view with a plain drawImage. No clip, blend mode or filter is used: on the
 * GPU canvas each of those can need a new program at its first draw, which stalls the 3D view.
 *
 * `paintWarped` draws through the GPU twin of this path (`hudWarpGpu`: the same grid, triangles,
 * border, bilinear filter and output box, its program made in the HUD warm-up) when WebGL is
 * there; the CPU path here stays as the fallback and as the reference its tests hold it to.
 */
import { HUD_CANVAS_H, type HudWarp, warpCanvasToView } from '../model/hudWarp'
import { paintWarpedGpu } from './hudWarpGpu'

/**
 * The context options of every offscreen HUD canvas: `willReadFrequently` keeps it in memory,
 * drawn by the CPU, so its blend modes (`lighter`, `destination-in`) never ask the GPU for a new
 * program; only the finished layer reaches the GPU, by a plain drawImage.
 */
export const CPU_2D: CanvasRenderingContext2DSettings = { willReadFrequently: true }

/** A region of the HUD canvas, in canvas units. */
export interface CanvasRegion { x: number; y: number; w: number; h: number }

/** The grid's cell size in canvas units (the game's 35 x 35 grid on the 940-wide shield quad is about 27). */
export const WARP_CELL = 16

/** The most output pixels a frame resamples; a larger warped region (the break burst at 4K) is resampled at a lower density and scaled up. */
export const WARP_MAX_PIXELS = 1_200_000

/** The cached lookup: the output box (device px), its density `q`, and per output pixel the source index and fractions. */
interface WarpLookup {
  key: string
  x0: number; y0: number; w: number; h: number; q: number
  /** Index of the top-left source pixel, -1 outside. */
  idx: Int32Array
  /** Bilinear fractions x 256. */
  fx: Uint16Array; fy: Uint16Array
}

const lookups = new Map<string, WarpLookup>()

/**
 * The warped grid of a region: `cols` x `rows` cells of about WARP_CELL units, each grid vertex's
 * device position (`gx`, `gy`), and the output box around them (device px `x0`, `y0`; `w` x `h`
 * output pixels at density `q`). Shared by the CPU lookup and the GPU path (`hudWarpGpu`).
 */
export interface WarpBox {
  cols: number; rows: number
  gx: Float64Array; gy: Float64Array
  x0: number; y0: number; w: number; h: number; q: number
}

/** warpBox: the warped grid and output box of `at` through `warp` on a view `viewW` x `viewH` at `dpr`. */
export function warpBox(at: CanvasRegion, warp: HudWarp, viewW: number, viewH: number, dpr: number): WarpBox | null {
  const cols = Math.max(1, Math.ceil(at.w / WARP_CELL)), rows = Math.max(1, Math.ceil(at.h / WARP_CELL))
  const gx = new Float64Array((cols + 1) * (rows + 1)), gy = new Float64Array(gx.length)
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (let j = 0, n = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++, n++) {
      const ux = at.x + (at.w * i) / cols, uy = at.y + (at.h * j) / rows
      const [px, py] = warpCanvasToView(warp, ux, uy, viewW, viewH)
      gx[n] = px * dpr; gy[n] = py * dpr
      if (gx[n] < minX) minX = gx[n]; if (gx[n] > maxX) maxX = gx[n]
      if (gy[n] < minY) minY = gy[n]; if (gy[n] > maxY) maxY = gy[n]
    }
  }
  const x0 = Math.floor(minX), y0 = Math.floor(minY)
  const fullW = Math.ceil(maxX) - x0 + 1, fullH = Math.ceil(maxY) - y0 + 1
  if (!(fullW > 0 && fullH > 0)) return null
  const q = Math.min(1, Math.sqrt(WARP_MAX_PIXELS / (fullW * fullH)))
  const w = Math.max(1, Math.ceil(fullW * q)), h = Math.max(1, Math.ceil(fullH * q))
  return { cols, rows, gx, gy, x0, y0, w, h, q }
}

/** warpLookup: build (or reuse) the lookup for a flat layer `sw` x `sh` px covering `at`. */
export function warpLookup(at: CanvasRegion, sw: number, sh: number, warp: HudWarp, viewW: number, viewH: number, dpr: number): WarpLookup | null {
  const key = `${warp.name}|${at.x},${at.y},${at.w},${at.h}|${sw}x${sh}|${viewW}x${viewH}@${dpr}`
  const hit = lookups.get(key)
  if (hit) return hit
  const k = sw / at.w
  const box = warpBox(at, warp, viewW, viewH, dpr)
  if (!box) return null
  const { cols, rows, gx, gy, x0, y0, w, h, q } = box
  const sx = new Float64Array(gx.length), sy = new Float64Array(gx.length)
  for (let j = 0, n = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++, n++) {
      const ux = at.x + (at.w * i) / cols, uy = at.y + (at.h * j) / rows
      sx[n] = (ux - at.x) * k; sy[n] = (uy - at.y) * k
    }
  }
  const idx = new Int32Array(w * h).fill(-1), fx = new Uint16Array(w * h), fy = new Uint16Array(w * h)
  // Fill one warped triangle: for each output pixel center inside it, its source place by the
  // inverse affine map (barycentric weights carried to the source corners).
  const tri = (a: number, b: number, c: number) => {
    const ax = (gx[a] - x0) * q, ay = (gy[a] - y0) * q, bx = (gx[b] - x0) * q, by = (gy[b] - y0) * q, cx = (gx[c] - x0) * q, cy = (gy[c] - y0) * q
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
    if (Math.abs(det) < 1e-12) return
    const lo = Math.max(0, Math.floor(Math.min(ax, bx, cx))), hi = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)))
    const top = Math.max(0, Math.floor(Math.min(ay, by, cy))), bot = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)))
    const eps = -1e-9
    for (let y = top; y <= bot; y++) {
      const py = y + 0.5
      for (let x = lo; x <= hi; x++) {
        const o = y * w + x
        if (idx[o] !== -1) continue
        const px = x + 0.5
        const wb = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) / det
        const wc = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / det
        const wa = 1 - wb - wc
        if (wa < eps || wb < eps || wc < eps) continue
        // The source place, pixel centers at +0.5.
        const u = wa * sx[a] + wb * sx[b] + wc * sx[c] - 0.5, v = wa * sy[a] + wb * sy[b] + wc * sy[c] - 0.5
        const iu = Math.floor(u), iv = Math.floor(v)
        if (iu < -1 || iv < -1 || iu >= sw || iv >= sh) continue
        idx[o] = (iv + 1) * (sw + 2) + (iu + 1)
        fx[o] = Math.round((u - iu) * 256); fy[o] = Math.round((v - iv) * 256)
      }
    }
  }
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const p = j * (cols + 1) + i
      tri(p, p + 1, p + cols + 2)
      tri(p, p + cols + 2, p + cols + 1)
    }
  }
  const out: WarpLookup = { key, x0, y0, w, h, q, idx, fx, fy }
  if (lookups.size > 16) lookups.clear()
  lookups.set(key, out)
  return out
}

let outCanvas: HTMLCanvasElement | null = null
let padded: Uint32Array | null = null

/**
 * resampleWarped: the warped pixels of `src` (straight RGBA, as getImageData gives) through the
 * lookup, as straight RGBA `lk.w` x `lk.h`. The source is read with a one-pixel transparent
 * border (the lookup's indices count it).
 */
export function resampleWarped(src: Uint8ClampedArray, sw: number, sh: number, lk: WarpLookup): Uint8ClampedArray {
  // Premultiply into a bordered buffer, packed RGBA in a Uint32 (little-endian bytes r, g, b, a).
  const pw = sw + 2, ph = sh + 2
  if (!padded || padded.length < pw * ph) padded = new Uint32Array(pw * ph)
  padded.fill(0, 0, pw * ph)
  for (let y = 0; y < sh; y++) {
    let s = y * sw * 4, d = (y + 1) * pw + 1
    for (let x = 0; x < sw; x++, s += 4, d++) {
      const a = src[s + 3]
      if (a === 0) continue
      const r = (src[s] * a + 127) / 255 | 0, g = (src[s + 1] * a + 127) / 255 | 0, b = (src[s + 2] * a + 127) / 255 | 0
      padded[d] = (r | (g << 8) | (b << 16) | (a << 24)) >>> 0
    }
  }
  const out = new Uint8ClampedArray(lk.w * lk.h * 4)
  const P = padded
  for (let o = 0, n = lk.idx.length; o < n; o++) {
    const i = lk.idx[o]
    if (i < 0) continue
    const fx = lk.fx[o], fy = lk.fy[o], gx = 256 - fx, gy = 256 - fy
    const p00 = P[i], p10 = P[i + 1], p01 = P[i + pw], p11 = P[i + pw + 1]
    if ((p00 | p10 | p01 | p11) === 0) continue
    const w00 = gx * gy, w10 = fx * gy, w01 = gx * fy, w11 = fx * fy
    const ch = (sh8: number) => (((p00 >>> sh8) & 255) * w00 + ((p10 >>> sh8) & 255) * w10 + ((p01 >>> sh8) & 255) * w01 + ((p11 >>> sh8) & 255) * w11) / 65536
    const a = ch(24)
    if (a <= 0) continue
    const t = o * 4
    out[t] = (ch(0) * 255) / a; out[t + 1] = (ch(8) * 255) / a; out[t + 2] = (ch(16) * 255) / a; out[t + 3] = a
  }
  return out
}

/**
 * paintWarped: draw `src` (the region `at` of the HUD canvas drawn flat at `src.width / at.w`
 * pixels a unit) through `warp` onto `ctx`, whose canvas covers a view `viewW` x `viewH` CSS
 * pixels at `dpr` device pixels each. `alpha` scales the whole layer. On the GPU
 * (`hudWarpGpu.paintWarpedGpu`, the same grid, filter and output box) when WebGL is there, else
 * on the CPU (`paintWarpedCpu`, the reference). `origin`: where `ctx`'s canvas sits in the view's
 * device pixels, for a canvas smaller than the view (the warped box only); absent, the view's own
 * top-left (0, 0), as before.
 */
export function paintWarped(ctx: CanvasRenderingContext2D, src: HTMLCanvasElement, at: CanvasRegion, warp: HudWarp, viewW: number, viewH: number, dpr: number, alpha = 1, origin?: { x: number; y: number }): void {
  if (paintWarpedGpu(ctx, src, at, warp, viewW, viewH, dpr, alpha, origin)) return
  paintWarpedCpu(ctx, src, at, warp, viewW, viewH, dpr, alpha, origin)
}

/** paintWarpedCpu: `paintWarped` per pixel on the CPU (`warpLookup`, `resampleWarped`). */
export function paintWarpedCpu(ctx: CanvasRenderingContext2D, src: HTMLCanvasElement, at: CanvasRegion, warp: HudWarp, viewW: number, viewH: number, dpr: number, alpha = 1, origin?: { x: number; y: number }): void {
  if (!src.width || !src.height || viewW <= 0 || viewH <= 0) return
  const lk = warpLookup(at, src.width, src.height, warp, viewW, viewH, dpr)
  const g = src.getContext('2d', CPU_2D)
  if (!lk || !g || typeof g.getImageData !== 'function') return
  const pixels = resampleWarped(g.getImageData(0, 0, src.width, src.height).data, src.width, src.height, lk)
  if (!outCanvas) outCanvas = document.createElement('canvas')
  if (outCanvas.width !== lk.w) outCanvas.width = lk.w
  if (outCanvas.height !== lk.h) outCanvas.height = lk.h
  const o = outCanvas.getContext('2d', CPU_2D)
  if (!o) return
  o.putImageData(new ImageData(pixels as unknown as Uint8ClampedArray<ArrayBuffer>, lk.w, lk.h), 0, 0)
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = alpha
  ctx.imageSmoothingEnabled = true
  ctx.drawImage(outCanvas, lk.x0 - (origin?.x ?? 0), lk.y0 - (origin?.y ?? 0), lk.w / lk.q, lk.h / lk.q)
  ctx.restore()
}

type Sized = CanvasImageSource & { width: number; height: number }
const mips = new WeakMap<object, HTMLCanvasElement[]>()
const sizeOf = (src: Sized): [number, number] => ('naturalWidth' in src ? [(src as HTMLImageElement).naturalWidth, (src as HTMLImageElement).naturalHeight] : [src.width, src.height])

/**
 * mipFor: `src` reduced for drawing at `dw` x `dh` device pixels, as a GPU samples a mipmapped
 * texture: halved by 2 x 2 box averages (a drawImage to exactly half the size, whose bilinear tap
 * falls between four texels) while both halves stay at least the target size, so the final
 * drawImage shrinks by 2x at most. A plain drawImage shrinking 2 to 3x reads one 2 x 2 tap per pixel
 * and skips the texels between: the HUD bitmaps' soft, slightly sloped 1 to 2 texel edges then step
 * in whole pixels along the bar (Jordan's nit30 frame, ours-nit30-shieldbar-aliased.png). The levels
 * are kept per source (pass only sources whose pixels do not change). The source itself when it is
 * not drawn smaller than half.
 */
export function mipFor(src: Sized, dw: number, dh: number): CanvasImageSource {
  const [sw, sh] = sizeOf(src)
  const tw = Math.abs(dw), th = Math.abs(dh)
  if (!(sw > 0 && sh > 0) || typeof document === 'undefined' || sw / 2 < tw || sh / 2 < th) return src
  const chain = mips.get(src) ?? []
  let level: CanvasImageSource = src, lw = sw, lh = sh
  for (let i = 0; lw / 2 >= tw && lh / 2 >= th && lw >= 2 && lh >= 2; i++) {
    let next = chain[i]
    if (!next) {
      next = document.createElement('canvas')
      next.width = Math.max(1, Math.round(lw / 2)); next.height = Math.max(1, Math.round(lh / 2))
      const g = next.getContext('2d', CPU_2D)
      if (!g) break
      g.imageSmoothingEnabled = true
      g.drawImage(level, 0, 0, next.width, next.height)
      chain[i] = next
    }
    level = next; lw = next.width; lh = next.height
  }
  mips.set(src, chain)
  return level
}

/** drawImageFiltered: `ctx.drawImage(src, x, y, w, h)` from the mip level for that size (`mipFor`). */
export function drawImageFiltered(ctx: CanvasRenderingContext2D, src: Sized, x: number, y: number, w: number, h: number): void {
  const t = ctx.getTransform()
  // The device size the transform gives the box.
  const dw = w * Math.hypot(t.a, t.b), dh = h * Math.hypot(t.c, t.d)
  ctx.imageSmoothingEnabled = true
  ctx.drawImage(mipFor(src, dw, dh), x, y, w, h)
}

/** canvasUnitPx: device pixels per HUD canvas unit for a view `viewH` CSS pixels tall at `dpr`. */
export function canvasUnitPx(viewH: number, dpr: number): number {
  return (viewH / HUD_CANVAS_H) * dpr
}
