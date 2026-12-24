// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shieldLightPaint.ts — the shield screen's additive quads (`model/shieldScreen.shieldLightQuads`: the
 * empty-shield glow and the break burst) rasterized as the game's quad programs compute them, per
 * pixel, into linear light, then sRGB-encoded for the HUD's light pass (`hudLight3d`: a pixel stores
 * srgb(L), premultiplied) and bent through the screen's HUD warp onto a canvas over the view.
 *
 * Each pixel samples its bitmap's channels as the GPU does (bilinear in the mip level whose texels are
 * no more than twice the pixel's size, the levels 2 x 2 box averages of the raw channels; the bitmaps
 * are linear, `curve` 3) and runs the program on the sample: the two-tone program for a two-tone quad
 * (`model/shieldScreen` has it), the bitmap's rgb x alpha for a textured one, times the tint and the
 * running opacity, summed over the quads in linear light.
 */
import { HUD_WARP_SHIELD_NAME, servedHudWarp, type HudWarp } from '../model/hudWarp'
import type { ShieldLightQuad } from '../model/shieldScreen'
import { quadAlpha } from '../model/reticleScreens'
import { hudWarpGpuReady } from './hudWarpGpu'
import { CPU_2D, paintWarped, type CanvasRegion } from './hudWarpPaint'
import { extraRgbGpu, GPU_MAX_CLIPS, rasterizeLightGpu, rasterizeQuadsGpu, shieldLightGpuReady, type GpuLightQuad } from './shieldLightGpu'

/** One mip level of a bitmap's raw channels (RGBA 0..1, row-major). */
export interface Level { w: number; h: number; px: Float32Array }
const channelCache = new WeakMap<object, Level[]>()

/** levelsOf: a loaded bitmap's raw channels and their mip chain (cached per image); null where a canvas cannot read it. */
export function levelsOf(img: CanvasImageSource & { width: number; height: number }): Level[] | null {
  const hit = channelCache.get(img)
  if (hit) return hit
  if (typeof document === 'undefined' || !img.width || !img.height) return null
  const c = document.createElement('canvas')
  c.width = img.width; c.height = img.height
  const g = c.getContext('2d', CPU_2D)
  if (!g || typeof g.getImageData !== 'function') return null
  g.drawImage(img, 0, 0)
  return levelsFromPixels(img, c.width, c.height, g.getImageData(0, 0, c.width, c.height).data)
}

/** levelsFromPixels: the mip chain of raw RGBA bytes (row-major), cached for `img` (the key `levelsOf` reads). */
export function levelsFromPixels(img: object, w: number, h: number, d: ArrayLike<number>): Level[] {
  const base = new Float32Array(w * h * 4)
  for (let i = 0; i < base.length; i++) base[i] = d[i] / 255
  const levels: Level[] = [{ w, h, px: base }]
  for (let l = levels[0]; l.w > 1 || l.h > 1;) {
    const w = Math.max(1, l.w >> 1), h = Math.max(1, l.h >> 1)
    const px = new Float32Array(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const x0 = Math.min(l.w - 1, 2 * x), x1 = Math.min(l.w - 1, 2 * x + 1), y0 = Math.min(l.h - 1, 2 * y), y1 = Math.min(l.h - 1, 2 * y + 1)
        for (let k = 0; k < 4; k++) px[(y * w + x) * 4 + k] = (l.px[(y0 * l.w + x0) * 4 + k] + l.px[(y0 * l.w + x1) * 4 + k] + l.px[(y1 * l.w + x0) * 4 + k] + l.px[(y1 * l.w + x1) * 4 + k]) / 4
      }
    }
    l = { w, h, px }
    levels.push(l)
  }
  channelCache.set(img, levels)
  return levels
}

const smooth = (t: number) => { const x = t > 1 ? 1 : t < 0 ? 0 : t; return x * x * (3 - 2 * x) }
/** The program's edge: smooth(num / 2 edge); at edge 0 a hard step where num > 0 (the shader's x / 0 saturates to 1, 0 / 0 to 0). */
const edgeOf = (num: number, edge: number) => (edge > 0 ? smooth(num / (2 * edge)) : num > 0 ? 1 : 0)

/** The light region's flat scale: device pixels a canvas unit, at most this (the glow's bitmap carries 1 texel a unit down and 0.47 across). */
export const SHIELD_LIGHT_MAX_K = 0.5

/** The canvas units the quads reach, within the canvas plus the warp's pull at the edges; null without any. */
export function lightRegionOf(quads: readonly ShieldLightQuad[]): CanvasRegion | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const q of quads) {
    for (const [u, v] of [[0, 0], [q.w, 0], [0, q.h], [q.w, q.h]]) {
      const x = q.m[0] * u + q.m[2] * v + q.m[4], y = q.m[1] * u + q.m[3] * v + q.m[5]
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
    }
  }
  x0 = Math.max(x0, -200); x1 = Math.min(x1, 3840 + 200); y0 = Math.max(y0, -400); y1 = Math.min(y1, 2160)
  if (!(x1 > x0 && y1 > y0)) return null
  return { x: Math.floor(x0), y: Math.floor(y0), w: Math.ceil(x1 - x0), h: Math.ceil(y1 - y0) }
}

export type Images = (bitmap: string) => (CanvasImageSource & { width: number; height: number }) | null | undefined

/** A quad ready to sample: its inverse placement and mip level. */
export interface Prepared { q: ShieldLightQuad; L: Level; ia: number; ib: number; ic: number; id: number; op: number }

/** quadBounds: the pixels of the W x H raster over `at` at `k` that the quad's box reaches (end-exclusive); null for none. */
export function quadBounds(q: ShieldLightQuad, at: CanvasRegion, k: number, W: number, H: number): { xs: number; xe: number; ys: number; ye: number } | null {
  const [a, b, c, d, e, f] = q.m
  let px0 = Infinity, py0 = Infinity, px1 = -Infinity, py1 = -Infinity
  for (const [u, v] of [[0, 0], [q.w, 0], [0, q.h], [q.w, q.h]]) {
    const x = (a * u + c * v + e - at.x) * k, y = (b * u + d * v + f - at.y) * k
    px0 = Math.min(px0, x); px1 = Math.max(px1, x); py0 = Math.min(py0, y); py1 = Math.max(py1, y)
  }
  const xs = Math.max(0, Math.floor(px0)), xe = Math.min(W, Math.ceil(px1)), ys = Math.max(0, Math.floor(py0)), ye = Math.min(H, Math.ceil(py1))
  return xe <= xs || ye <= ys ? null : { xs, xe, ys, ye }
}

/** The raster's size over `at` at `k` pixels a unit. */
export const rasterSize = (at: CanvasRegion, k: number) => ({ W: Math.max(1, Math.ceil(at.w * k)), H: Math.max(1, Math.ceil(at.h * k)) })

export function prepare(q: ShieldLightQuad, images: Images, k: number): Prepared | null {
  const img = images(q.bitmap)
  const levels = img ? levelsOf(img) : null
  if (!levels || q.w <= 0 || q.h <= 0 || q.opacity <= 0) return null
  const [a, b, c, d] = q.m
  const det = a * d - b * c
  if (Math.abs(det) < 1e-9) return null
  const ia = d / det, ib = -b / det, ic = -c / det, id = a / det
  // The mip level: texels per pixel at most 2 along both axes.
  const base = levels[0]
  const tu = q.tile?.[0] ?? 1, tv = q.tile?.[1] ?? 1
  const texPerPx = Math.max((base.w * tu / q.w) * Math.hypot(ia, ib) / k, (base.h * tv / q.h) * Math.hypot(ic, id) / k)
  const li = Math.min(levels.length - 1, Math.max(0, Math.floor(Math.log2(Math.max(1, texPerPx)))))
  return { q, L: levels[li], ia, ib, ic, id, op: quadOpacity(q) }
}

const sat = (v: number) => (v > 1 ? 1 : v < 0 ? 0 : v)

/**
 * quadOpacity: the opacity as the program's col.a: the running opacity (each node's own opacity and
 * the HUD Opacity factor, `q.hud`, already multiplied in) unclamped (`quadAlpha`), as the CONFIRMED
 * chain carries it: the tree multiplies each node's own opacity in unclamped (0x14152430a), the
 * fetch multiplies alpha by it unclamped (0x141576607), the batch passes alpha as a float
 * (`AlphaLeft`/`AlphaRight`), and the program saturates color x alpha only at its output
 * (f421c46b_472ace07 L177-L189; `sampleAt` and shieldLightGpu). The glow and recharge layers (own
 * opacity 2) thus draw 2x bright at setting 100 and 4x at 200, saturated per channel.
 */
export function quadOpacity(q: Pick<ShieldLightQuad, 'opacity'>): number {
  return quadAlpha(q.opacity)
}

/**
 * sampleAt: the quad's program output at canvas point (X, Y) into `out` (premultiplied rgb before
 * the tint, and the program's alpha a), false outside it or where it is clear.
 */
function sampleAt(p: Prepared, X: number, Y: number, sample: Float32Array, out: Float32Array): boolean {
  const { q, L, ia, ib, ic, id, op } = p
  const lx = ia * (X - q.m[4]) + ic * (Y - q.m[5]), ly = ib * (X - q.m[4]) + id * (Y - q.m[5])
  if (lx < 0 || ly < 0 || lx >= q.w || ly >= q.h) return false
  let u = lx / q.w, v = ly / q.h
  if (q.flipX) u = 1 - u
  if (q.flipY) v = 1 - v
  const lw = L.w, lh = L.h, P = L.px
  let x0: number, y0: number, x1: number, y1: number, gx: number, gy: number
  if (q.tile) {
    // Wrapping (sampler mode 4, Bilinear Wrap).
    const fx = u * q.tile[0] * lw - 0.5, fy = v * q.tile[1] * lh - 0.5
    const flx = Math.floor(fx), fly = Math.floor(fy)
    gx = fx - flx; gy = fy - fly
    x0 = ((flx % lw) + lw) % lw; y0 = ((fly % lh) + lh) % lh; x1 = (x0 + 1) % lw; y1 = (y0 + 1) % lh
  } else {
    // Bilinear, clamped to the edge.
    const fx = Math.min(lw - 1, Math.max(0, u * lw - 0.5)), fy = Math.min(lh - 1, Math.max(0, v * lh - 0.5))
    x0 = fx | 0; y0 = fy | 0; x1 = Math.min(lw - 1, x0 + 1); y1 = Math.min(lh - 1, y0 + 1)
    gx = fx - x0; gy = fy - y0
  }
  const i00 = (y0 * lw + x0) * 4, i10 = (y0 * lw + x1) * 4, i01 = (y1 * lw + x0) * 4, i11 = (y1 * lw + x1) * 4
  for (let ch = 0; ch < 4; ch++) sample[ch] = (P[i00 + ch] * (1 - gx) + P[i10 + ch] * gx) * (1 - gy) + (P[i01 + ch] * (1 - gx) + P[i11 + ch] * gx) * gy
  const tt = q.twoTone
  if (tt) {
    const B = sample[2]
    const mask = edgeOf(tt.max + tt.maxEdge - B, tt.maxEdge) * (1 - edgeOf(tt.min + tt.minEdge - B, tt.minEdge))
    if (mask <= 0) return false
    const cc = edgeOf(tt.cur + tt.edge - B, tt.edge)
    const colA = tt.right[3] + cc * (tt.left[3] - tt.right[3])
    const alpha = mask * sample[3] * colA * op
    if (alpha <= 0) return false
    const k2 = mask * sample[0] * alpha
    // The quad program saturates each output channel (ca7b3cad_54c8b114 %348..%352, hud-reticle.md),
    // so an alpha over 1 (the HUD Opacity factor above 1) covers fully.
    out[0] = sat(k2 * (tt.right[0] + cc * (tt.left[0] - tt.right[0])))
    out[1] = sat(k2 * (tt.right[1] + cc * (tt.left[1] - tt.right[1])))
    out[2] = sat(k2 * (tt.right[2] + cc * (tt.left[2] - tt.right[2])))
    out[3] = sat(alpha)
    return true
  }
  const alpha = sample[3] * op
  if (alpha <= 0) return false
  out[0] = sat(sample[0] * alpha); out[1] = sat(sample[1] * alpha); out[2] = sat(sample[2] * alpha); out[3] = sat(alpha)
  return true
}

/** Buffers a caller lends `rasterizeQuads` across calls (grown as needed). */
export interface RasterScratch { rgb: Float32Array; cover: Float32Array }

/**
 * rasterizeQuads: the quads composited in order over `at` at `k` pixels a unit, in linear light:
 * `rgb` premultiplied, `alpha` the coverage. Each quad's program output (rgb times its tint, a) goes
 * on as a premultiplied blend: rgb = src + dst (1 - a out), alpha = a out + alpha (1 - a out), with
 * a out = a (1 - Additiveness): an additive quad (blend 41, `additive` unset or true) adds its light
 * and covers nothing. A quad with a cmask (`clip`) has its output times the cmask quads' alpha there
 * (summed, clamped to 1; INFERRED, the cmask blend mode 0 and threshold 0 not traced).
 */
export function rasterizeQuads(quads: readonly ShieldLightQuad[], images: Images, at: CanvasRegion, k: number, scratch?: RasterScratch): { w: number; h: number; rgb: Float32Array; alpha: Float32Array } {
  const { W, H } = rasterSize(at, k)
  // A caller that consumes the result before its next call may lend buffers (zeroed here, as new
  // ones would be); the result is then views of them, overwritten by that caller's next call.
  let rgb: Float32Array, cover: Float32Array
  if (scratch) {
    if (scratch.rgb.length < W * H * 3) scratch.rgb = new Float32Array(W * H * 3)
    if (scratch.cover.length < W * H) scratch.cover = new Float32Array(W * H)
    rgb = scratch.rgb.subarray(0, W * H * 3).fill(0)
    cover = scratch.cover.subarray(0, W * H).fill(0)
  } else {
    rgb = new Float32Array(W * H * 3)
    cover = new Float32Array(W * H)
  }
  const sample = new Float32Array(4), px4 = new Float32Array(4), clip4 = new Float32Array(4)
  const clipsOf = new Map<readonly ShieldLightQuad[], Prepared[]>()
  for (const q of quads) {
    const p = prepare(q, images, k)
    if (!p) continue
    const additive = q.additive !== false
    let clips: Prepared[] | null = null
    if (q.clip) {
      clips = clipsOf.get(q.clip) ?? q.clip.map((c) => prepare(c, images, k)).filter((c): c is Prepared => !!c)
      clipsOf.set(q.clip, clips)
      if (clips.length === 0) continue
    }
    const bounds = quadBounds(q, at, k, W, H)
    if (!bounds) continue
    const { xs, xe, ys, ye } = bounds
    const t = q.tint
    for (let py = ys; py < ye; py++) {
      const Y = at.y + (py + 0.5) / k
      for (let px = xs; px < xe; px++) {
        const X = at.x + (px + 0.5) / k
        if (!sampleAt(p, X, Y, sample, px4)) continue
        let m = 1
        if (clips) {
          m = 0
          for (const cp of clips) if (sampleAt(cp, X, Y, sample, clip4)) m += clip4[3]
          if (m <= 0) continue
          m = Math.min(1, m)
        }
        const aOut = additive ? 0 : px4[3] * m
        const o = py * W + px, o3 = o * 3
        rgb[o3] = px4[0] * m * t[0] + rgb[o3] * (1 - aOut)
        rgb[o3 + 1] = px4[1] * m * t[1] + rgb[o3 + 1] * (1 - aOut)
        rgb[o3 + 2] = px4[2] * m * t[2] + rgb[o3 + 2] * (1 - aOut)
        cover[o] = aOut + cover[o] * (1 - aOut)
      }
    }
  }
  return { w: W, h: H, rgb, alpha: cover }
}

/**
 * rasterizeLight: the quads' linear light over `at` at `k` pixels a unit (RGB, row-major,
 * `ceil(at.w k)` x `ceil(at.h k)`), every quad added.
 */
export function rasterizeLight(quads: readonly ShieldLightQuad[], images: Images, at: CanvasRegion, k: number, scratch?: RasterScratch): { w: number; h: number; light: Float32Array } {
  const r = rasterizeQuads(quads.map((q) => (q.additive === false ? { ...q, additive: true } : q)), images, at, k, scratch)
  return { w: r.w, h: r.h, light: r.rgb }
}

const srgb = (v: number) => { const c = v > 1 ? 1 : v < 0 ? 0 : v; return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055 }

/** encodeLightRgb: linear light (RGB) as the light pass's pixels: srgb(L) premultiplied, the alpha the brightest channel. */
export function encodeLightRgb(light: Float32Array, out: Uint8ClampedArray): boolean {
  let any = false
  for (let i = 0, o = 0; o < out.length; i += 3, o += 4) {
    // No light (most of the region): srgb of 0 or less is 0, so the pixel is clear; skip the pows.
    if (light[i] <= 0 && light[i + 1] <= 0 && light[i + 2] <= 0) { out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0; continue }
    const r = srgb(light[i]), g = srgb(light[i + 1]), b = srgb(light[i + 2])
    const m = Math.max(r, g, b)
    if (m <= 0) { out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0; continue }
    any = true
    out[o] = (255 * r) / m; out[o + 1] = (255 * g) / m; out[o + 2] = (255 * b) / m; out[o + 3] = 255 * m
  }
  return any
}

let flat: HTMLCanvasElement | null = null
// paintShieldLight's own raster and pixels, reused across paints (each paint consumes them before the next).
const lightScratch: RasterScratch = { rgb: new Float32Array(0), cover: new Float32Array(0) }
let lightPixels: ImageData | null = null

/**
 * Linear light (RGB, row-major, `w` x `h` pixels) laid over `at` of the HUD canvas: the bar's light
 * past its coverage, or its bloom. With `tex`, the light is that float texture on the shield GPU
 * context (`shieldLightGpu.bloomLightGpu`) and `rgb` may be empty (read back for a CPU raster).
 */
export interface ShieldExtraLight { at: CanvasRegion; w: number; h: number; rgb: Float32Array; tex?: WebGLTexture }

/** The extras as the CPU raster takes them: a GPU-only one read back (`extraRgbGpu`), else dropped. */
function cpuExtras(extra: readonly ShieldExtraLight[]): ShieldExtraLight[] {
  const out: ShieldExtraLight[] = []
  for (const e of extra) {
    if (!e.tex || e.rgb.length >= e.w * e.h * 3) { out.push(e); continue }
    const rgb = extraRgbGpu(e)
    if (rgb) out.push({ at: e.at, w: e.w, h: e.h, rgb })
  }
  return out
}

const unionRegion = (a: CanvasRegion, b: CanvasRegion): CanvasRegion => {
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y), x1 = Math.max(a.x + a.w, b.x + b.w), y1 = Math.max(a.y + a.h, b.y + b.h)
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** addExtraLight: `extra` resampled (bilinear) and added into `light` (W x H RGB over `at` at `k` pixels a unit). */
export function addExtraLight(light: Float32Array, W: number, H: number, at: CanvasRegion, k: number, extra: ShieldExtraLight): void {
  const sx = extra.w / extra.at.w, sy = extra.h / extra.at.h
  for (let py = 0; py < H; py++) {
    const fy = (at.y + (py + 0.5) / k - extra.at.y) * sy - 0.5
    if (fy < -0.5 || fy > extra.h - 0.5) continue
    const y0 = Math.max(0, Math.min(extra.h - 1, Math.floor(fy))), y1 = Math.min(extra.h - 1, y0 + 1), gy = Math.max(0, Math.min(1, fy - y0))
    for (let px = 0; px < W; px++) {
      const fx = (at.x + (px + 0.5) / k - extra.at.x) * sx - 0.5
      if (fx < -0.5 || fx > extra.w - 0.5) continue
      const x0 = Math.max(0, Math.min(extra.w - 1, Math.floor(fx))), x1 = Math.min(extra.w - 1, x0 + 1), gx = Math.max(0, Math.min(1, fx - x0))
      const o = (py * W + px) * 3
      for (let ch = 0; ch < 3; ch++) {
        const v = (extra.rgb[(y0 * extra.w + x0) * 3 + ch] * (1 - gx) + extra.rgb[(y0 * extra.w + x1) * 3 + ch] * gx) * (1 - gy) + (extra.rgb[(y1 * extra.w + x0) * 3 + ch] * (1 - gx) + extra.rgb[(y1 * extra.w + x1) * 3 + ch] * gx) * gy
        light[o + ch] += v
      }
    }
  }
}

/**
 * paintShieldLight: the quads' light, plus `extra` (the bar's light past its coverage and its bloom), warped, onto
 * `light` (a canvas over the view `viewW` x `viewH` CSS pixels at `dpr`, cleared here), summed in
 * linear light. Returns whether any light was painted.
 */
export function paintShieldLight(light: HTMLCanvasElement, quads: readonly ShieldLightQuad[], images: (bitmap: string) => (CanvasImageSource & { width: number; height: number }) | null | undefined, viewW: number, viewH: number, dpr: number, unitPx: number, extra?: readonly ShieldExtraLight[] | null): boolean {
  const W = Math.round(viewW * dpr), H = Math.round(viewH * dpr)
  if (light.width !== W) light.width = W
  if (light.height !== H) light.height = H
  const ctx = light.getContext('2d')
  if (!ctx) return false
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, W, H)
  // The shield screen's served warp; none yet (the HUD set's file has not arrived): no light drawn.
  const warp = servedHudWarp(HUD_WARP_SHIELD_NAME, viewW, viewH)
  if (!warp) return false
  const own = quads.length ? lightRegionOf(quads) : null
  const at = (extra ?? []).reduce<CanvasRegion | null>((u, e) => (u ? unionRegion(u, e.at) : e.at), own)
  if (!at) return false
  const k = Math.min(SHIELD_LIGHT_MAX_K, Math.max(0.05, unitPx))
  // The GPU twin of the raster (shieldLightGpu); the warp then takes its canvas as it takes the flat one.
  const onGpu = gpuLight(quads, images, at, k, extra ?? [])
  if (onGpu) {
    paintWarped(ctx, onGpu, at, warp, viewW, viewH, dpr)
    if (gateOn()) gateCompare(light, ctx, quads, images, viewW, viewH, dpr, at, k, cpuExtras(extra ?? []), warp)
    return true
  }
  return paintLightCpu(ctx, quads, images, at, k, cpuExtras(extra ?? []), viewW, viewH, dpr, warp)
}

/** The CPU path: raster, extras, encode into the flat canvas, warp onto `ctx`. Whether any light was painted. */
function paintLightCpu(ctx: CanvasRenderingContext2D, quads: readonly ShieldLightQuad[], images: Images, at: CanvasRegion, k: number, extra: readonly ShieldExtraLight[], viewW: number, viewH: number, dpr: number, warp: HudWarp): boolean {
  const r = rasterizeLight(quads, images, at, k, lightScratch)
  for (const e of extra) addExtraLight(r.light, r.w, r.h, at, k, e)
  if (!flat) flat = document.createElement('canvas')
  if (flat.width !== r.w) flat.width = r.w
  if (flat.height !== r.h) flat.height = r.h
  const g = flat.getContext('2d', CPU_2D)
  if (!g) return false
  // encodeLightRgb writes every pixel, so a kept ImageData of the same size paints as a new one.
  const img = lightPixels && lightPixels.width === r.w && lightPixels.height === r.h ? lightPixels : (lightPixels = g.createImageData(r.w, r.h))
  if (!encodeLightRgb(r.light, img.data)) return false
  g.putImageData(img, 0, 0)
  paintWarped(ctx, flat, at, warp, viewW, viewH, dpr)
  return true
}

/** The light on the GPU, ready for the warp; null where the CPU path paints it (no GPU path, too many cmask quads). */
function gpuLight(quads: readonly ShieldLightQuad[], images: Images, at: CanvasRegion, k: number, extra: readonly ShieldExtraLight[]): HTMLCanvasElement | null {
  // The warp must take a WebGL canvas, which only its GPU path does.
  if (!shieldLightGpuReady() || !hudWarpGpuReady()) return null
  const { W, H } = rasterSize(at, k)
  const items = gpuItems(quads, images, at, k, W, H)
  return items ? rasterizeLightGpu(at, k, W, H, items, extra) : null
}

/** gpuItems: the quads as `rasterizeQuads` walks them (prepared, cmasks, pixel bounds, covering or not); null with a quad past GPU_MAX_CLIPS. */
export function gpuItems(quads: readonly ShieldLightQuad[], images: Images, at: CanvasRegion, k: number, W: number, H: number): GpuLightQuad[] | null {
  const items: GpuLightQuad[] = []
  const clipsOf = new Map<readonly ShieldLightQuad[], Prepared[]>()
  for (const q of quads) {
    const p = prepare(q, images, k)
    if (!p) continue
    let clips: Prepared[] | null = null
    if (q.clip) {
      clips = clipsOf.get(q.clip) ?? q.clip.map((c) => prepare(c, images, k)).filter((c): c is Prepared => !!c)
      clipsOf.set(q.clip, clips)
      if (clips.length === 0) continue
      if (clips.length > GPU_MAX_CLIPS) return null
    }
    const b = quadBounds(q, at, k, W, H)
    if (b) items.push({ p, clips, ...b, cover: q.additive === false })
  }
  return items
}

/**
 * rasterizeQuadsBest: `rasterizeQuads` on the GPU (`rasterizeQuadsGpu`, the same program per pixel,
 * read back as float32 asynchronously, per `slot`) where it can run, else on the CPU. The GPU answer
 * can be a repaint or two old (`behind`: not cached, and `takeShieldRasterBehind` tells the painter
 * to repaint); before the slot's first raster lands, the CPU raster answers. The bar and the health strip repaint at
 * every frame of a recharge or a break (their key holds the state's age), so the CPU raster there
 * cost 41.8% of the main thread (fable-fps, Batch G, Live Fire). The result is fresh arrays either
 * way (no scratch). With `__it3dShieldLightGate` on, the CPU raster runs too and the difference is
 * recorded in `__it3dShieldRasterDiffs`.
 */
export function rasterizeQuadsBest(quads: readonly ShieldLightQuad[], images: Images, at: CanvasRegion, k: number, slot = 'quads'): { w: number; h: number; rgb: Float32Array; alpha: Float32Array; behind?: boolean } {
  if (!exact && shieldLightGpuReady()) {
    const { W, H } = rasterSize(at, k)
    const items = gpuItems(quads, images, at, k, W, H)
    // The inputs' identity: the region, the scale, the quads and which of them could draw (loaded).
    const key = items ? JSON.stringify([at, k, W, H, items.map((x) => [quads.indexOf(x.p.q), x.clips?.length ?? -1]), quads]) : ''
    const got = items ? rasterizeQuadsGpu(slot, key, at, k, W, H, items) : null
    if (got) {
      if (got.behind) { rasterBehind = true; return { ...got.r, behind: true } }
      if (gateOn()) gateRaster(got.r, rasterizeQuads(quads, images, at, k))
      return got.r
    }
  }
  return rasterizeQuads(quads, images, at, k)
}

let exact = false

/** paintExact: `paint` with every raster on the CPU, its own state's: a video frame cannot repaint later (`rasterizeQuadsBest`, `behind`). */
export function paintExact(paint: () => void): void {
  const was = exact
  exact = true
  try { paint() } finally { exact = was }
}

// Set when a GPU composite answered an older raster than the one asked for (`rasterizeQuadsGpu`).
let rasterBehind = false

/** takeShieldRasterBehind: whether a composite since the last call was behind its inputs (the caller repaints); clears it. */
export function takeShieldRasterBehind(): boolean {
  const b = rasterBehind
  rasterBehind = false
  return b
}

/** One raster gate record: the GPU composite against the CPU one (largest difference in rgb and alpha). */
export interface ShieldRasterGateRecord { at: number; w: number; h: number; maxRgb: number; maxAlpha: number }

function gateRaster(gpu: { w: number; h: number; rgb: Float32Array; alpha: Float32Array }, cpu: { rgb: Float32Array; alpha: Float32Array }): void {
  let maxRgb = 0, maxAlpha = 0
  for (let i = 0; i < gpu.rgb.length; i++) maxRgb = Math.max(maxRgb, Math.abs(gpu.rgb[i] - cpu.rgb[i]))
  for (let i = 0; i < gpu.alpha.length; i++) maxAlpha = Math.max(maxAlpha, Math.abs(gpu.alpha[i] - cpu.alpha[i]))
  const list = (window.__it3dShieldRasterDiffs ??= [])
  if (list.length >= 400) list.shift()
  list.push({ at: Date.now(), w: gpu.w, h: gpu.h, maxRgb, maxAlpha })
}

/** One gate record: the GPU paint against the CPU paint of the same light, on the light canvas. */
export interface ShieldLightGateRecord { at: number; w: number; h: number; lit: number; differ: number; maxDiff: number; samples: { x: number; y: number; gpu: number[]; cpu: number[] }[] }

declare global {
  interface Window {
    /** On: every GPU light paint is checked against the CPU path (slow; for the per-pixel gate). */
    __it3dShieldLightGate?: boolean
    __it3dShieldLightDiffs?: ShieldLightGateRecord[]
    /** With the gate on: every GPU bar or health-strip composite against its CPU raster. */
    __it3dShieldRasterDiffs?: ShieldRasterGateRecord[]
  }
}

const gateOn = () => typeof window !== 'undefined' && window.__it3dShieldLightGate === true

let gateCanvas: HTMLCanvasElement | null = null

/** gateCompare: paints the same light on the CPU into a scratch canvas and records how the GPU paint differs. */
function gateCompare(light: HTMLCanvasElement, ctx: CanvasRenderingContext2D, quads: readonly ShieldLightQuad[], images: Images, viewW: number, viewH: number, dpr: number, at: CanvasRegion, k: number, extra: readonly ShieldExtraLight[], warp: HudWarp): void {
  const W = light.width, H = light.height
  if (!gateCanvas) gateCanvas = document.createElement('canvas')
  gateCanvas.width = W; gateCanvas.height = H
  // The same kind of 2D canvas as `light` (no read-frequently hint), so only the raster differs.
  const c = gateCanvas.getContext('2d')
  if (!c) return
  paintLightCpu(c, quads, images, at, k, extra, viewW, viewH, dpr, warp)
  const a = ctx.getImageData(0, 0, W, H).data, b = c.getImageData(0, 0, W, H).data
  let differ = 0, maxDiff = 0, lit = 0
  const samples: ShieldLightGateRecord['samples'] = []
  for (let i = 0; i < a.length; i += 4) {
    if (a[i + 3] || b[i + 3]) lit++
    let d = 0
    for (let ch = 0; ch < 4; ch++) d = Math.max(d, Math.abs(a[i + ch] - b[i + ch]))
    if (!d) continue
    differ++
    maxDiff = Math.max(maxDiff, d)
    if (samples.length < 40) samples.push({ x: (i / 4) % W, y: Math.floor(i / 4 / W), gpu: Array.from(a.subarray(i, i + 4)), cpu: Array.from(b.subarray(i, i + 4)) })
  }
  const list = (window.__it3dShieldLightDiffs ??= [])
  if (list.length >= 400) list.shift()
  list.push({ at: Date.now(), w: W, h: H, lit, differ, maxDiff, samples })
}
