// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { warpCanvasToView, type HudWarp } from '../model/hudWarp'
import { HUD_WARP_MODE, HUD_WARP_SHIELD } from '../model/hudWarp.testdata'
import { HUD_WARP_VERTEX, readbackToImageData, warpMeshIndices, warpTexcoords, warpVertexTwin } from './hudWarpGpu'
import { canvasUnitPx, resampleWarped, warpBox, warpLookup, type CanvasRegion } from './hudWarpPaint'

const WARPS: [string, HudWarp][] = [['shield', HUD_WARP_SHIELD], ['mode', HUD_WARP_MODE]]
const VIEWS: [number, number, number][] = [[1920, 1080, 1], [2560, 1440, 1.5], [1280, 800, 1]]
const WHOLE: CanvasRegion = { x: 0, y: 0, w: 3840, h: 2160 }

describe('hudWarpGpu: the vertex program is the HUD warp', () => {
  // The twin evaluates HUD_WARP_VERTEX step by step in float32; held to model/hudWarp (float64)
  // over a 41 x 41 grid of the whole HUD canvas. Tolerance: 0.02 device px (float32 rounding).
  it.each(WARPS)('%s warp: the twin matches warpCanvasToView within 0.02 px', (_n, warp) => {
    for (const [vw, vh, dpr] of VIEWS) {
      let worst = 0
      for (let j = 0; j <= 40; j++) {
        for (let i = 0; i <= 40; i++) {
          const u = i / 40, v = j / 40
          const g = warpVertexTwin(warp, WHOLE, u, v, vw, vh, dpr, { x0: 0, y0: 0, q: 1 }, [1, 1, 0, 0])
          const [ex, ey] = warpCanvasToView(warp, u * 3840, v * 2160, vw, vh)
          worst = Math.max(worst, Math.abs(g.px - ex * dpr), Math.abs(g.py - ey * dpr))
        }
      }
      expect(worst).toBeLessThan(0.02)
    }
  })

  it('the program carries the twin\'s steps', () => {
    for (const line of ['normalize(vec3(p.x / u_scale.x, p.y / u_scale.y, 1.0 / u_scale.z))', 'dc * dc - dot(u_center, u_center) + 1.0', 'if (!(disc > 0.0)) return p;', '(t * d.xy - u_offset.xy) / pz', '2.0 * c.x / 3840.0 - 1.0', '1.0 - 2.0 * c.y / 2160.0'])
      expect(HUD_WARP_VERTEX).toContain(line)
  })

  it('texcoords land on the CPU lookup\'s texel places (+1 for the border)', () => {
    const at: CanvasRegion = { x: 1500, y: 1950, w: 840, h: 150 }
    for (const k of [1 / 3, 0.5, 2 / 3, 1.25]) {
      const sw = Math.ceil(at.w * k), sh = Math.ceil(at.h * k)
      const tc = warpTexcoords(at, sw, sh)
      for (let j = 0; j <= 10; j++) {
        for (let i = 0; i <= 10; i++) {
          const u = i / 10, v = j / 10
          const g = warpVertexTwin(HUD_WARP_MODE, at, u, v, 1920, 1080, 1, { x0: 0, y0: 0, q: 1 }, tc)
          const k2 = sw / at.w
          expect(Math.abs(g.s * (sw + 2) - 0.5 - (u * sw - 0.5 + 1))).toBeLessThan(2e-3)
          expect(Math.abs(g.t * (sh + 2) - 0.5 - (v * at.h * k2 - 0.5 + 1))).toBeLessThan(2e-3)
        }
      }
    }
  })
})

/**
 * The GPU pipeline emulated in JS: the twin's vertices, pixel-center rasterization of the grid's
 * triangles, the interpolated texcoord, and a GPU bilinear tap (8-bit fractions) on the
 * premultiplied texture with its transparent border. Answers premultiplied RGBA per output pixel.
 */
function gpuEmulate(src: Uint8ClampedArray, sw: number, sh: number, at: CanvasRegion, warp: HudWarp, vw: number, vh: number, dpr: number): { out: Float64Array; covered: Uint8Array; w: number; h: number } {
  const box = warpBox(at, warp, vw, vh, dpr)!
  const { cols, rows, w, h } = box
  const tc = warpTexcoords(at, sw, sh)
  const pw = sw + 2, ph = sh + 2
  const tex = new Float64Array(pw * ph * 4)
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const s = (y * sw + x) * 4, d = ((y + 1) * pw + x + 1) * 4, a = src[s + 3]
    tex[d] = Math.round((src[s] * a) / 255); tex[d + 1] = Math.round((src[s + 1] * a) / 255); tex[d + 2] = Math.round((src[s + 2] * a) / 255); tex[d + 3] = a
  }
  const vx = new Float64Array((cols + 1) * (rows + 1)), vy = new Float64Array(vx.length), vs = new Float64Array(vx.length), vt = new Float64Array(vx.length)
  for (let j = 0, n = 0; j <= rows; j++) for (let i = 0; i <= cols; i++, n++) {
    const g = warpVertexTwin(warp, at, i / cols, j / rows, vw, vh, dpr, box, tc)
    vx[n] = g.px; vy[n] = g.py; vs[n] = g.s; vt[n] = g.t
  }
  const out = new Float64Array(w * h * 4), covered = new Uint8Array(w * h)
  const idx = warpMeshIndices(cols, rows)
  for (let o = 0; o < idx.length; o += 3) {
    const a = idx[o], b = idx[o + 1], c = idx[o + 2]
    const det = (vx[b] - vx[a]) * (vy[c] - vy[a]) - (vx[c] - vx[a]) * (vy[b] - vy[a])
    if (Math.abs(det) < 1e-12) continue
    const lo = Math.max(0, Math.floor(Math.min(vx[a], vx[b], vx[c]))), hi = Math.min(w - 1, Math.ceil(Math.max(vx[a], vx[b], vx[c])))
    const top = Math.max(0, Math.floor(Math.min(vy[a], vy[b], vy[c]))), bot = Math.min(h - 1, Math.ceil(Math.max(vy[a], vy[b], vy[c])))
    for (let y = top; y <= bot; y++) for (let x = lo; x <= hi; x++) {
      const p = y * w + x
      if (covered[p]) continue
      const px = x + 0.5, py = y + 0.5
      const wb = ((px - vx[a]) * (vy[c] - vy[a]) - (vx[c] - vx[a]) * (py - vy[a])) / det
      const wc = ((vx[b] - vx[a]) * (py - vy[a]) - (px - vx[a]) * (vy[b] - vy[a])) / det
      const wa = 1 - wb - wc
      if (wa < -1e-9 || wb < -1e-9 || wc < -1e-9) continue
      covered[p] = 1
      const X = (wa * vs[a] + wb * vs[b] + wc * vs[c]) * pw - 0.5, Y = (wa * vt[a] + wb * vt[b] + wc * vt[c]) * ph - 0.5
      const ix = Math.floor(X), iy = Math.floor(Y), fx = Math.round((X - ix) * 256) / 256, fy = Math.round((Y - iy) * 256) / 256
      const at4 = (tx: number, ty: number, ch: number) => tex[(Math.min(ph - 1, Math.max(0, ty)) * pw + Math.min(pw - 1, Math.max(0, tx))) * 4 + ch]
      for (let ch = 0; ch < 4; ch++)
        out[p * 4 + ch] = at4(ix, iy, ch) * (1 - fx) * (1 - fy) + at4(ix + 1, iy, ch) * fx * (1 - fy) + at4(ix, iy + 1, ch) * (1 - fx) * fy + at4(ix + 1, iy + 1, ch) * fx * fy
    }
  }
  return { out, covered, w, h }
}

describe('hudWarpGpu: the GPU picture is the CPU picture', () => {
  const cases: [string, HudWarp, CanvasRegion, number, number, number][] = [
    ['score bar (mode warp)', HUD_WARP_MODE, { x: 1500, y: 1950, w: 840, h: 150 }, 1280, 720, 1],
    ['shield bar (shield warp)', HUD_WARP_SHIELD, { x: 1450, y: 60, w: 940, h: 120 }, 1600, 900, 1.25],
  ]
  it.each(cases)('%s: premultiplied RGBA within 2 levels, coverage within 0.5%% of pixels', (_n, warp, at, vw, vh, dpr) => {
    const k = canvasUnitPx(vh, dpr)
    const sw = Math.ceil(at.w * k), sh = Math.ceil(at.h * k)
    // A deterministic pattern: stripes, soft alpha ramps and hard transparent holes.
    const src = new Uint8ClampedArray(sw * sh * 4)
    let seed = 12345
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 255
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const o = (y * sw + x) * 4
      src[o] = (x * 7) & 255; src[o + 1] = (y * 13) & 255; src[o + 2] = rnd()
      src[o + 3] = (x >> 3) % 3 === 0 ? 0 : Math.min(255, (x * 3 + y * 5) & 255)
    }
    const lk = warpLookup(at, sw, sh, warp, vw, vh, dpr)!
    const cpu = resampleWarped(src, sw, sh, lk)
    const gpu = gpuEmulate(src, sw, sh, at, warp, vw, vh, dpr)
    expect([gpu.w, gpu.h]).toEqual([lk.w, lk.h])
    let coverMiss = 0, coveredBoth = 0, worst = 0, over2 = 0
    for (let p = 0; p < lk.w * lk.h; p++) {
      const c = lk.idx[p] >= 0 ? 1 : 0
      if (c !== gpu.covered[p]) { coverMiss++; continue }
      if (!c) continue
      coveredBoth++
      const a = cpu[p * 4 + 3]
      for (let ch = 0; ch < 4; ch++) {
        const cpuPre = ch === 3 ? a : (cpu[p * 4 + ch] * a) / 255
        const d = Math.abs(cpuPre - gpu.out[p * 4 + ch])
        worst = Math.max(worst, d)
        if (d > 2) over2++
      }
    }
    expect(coveredBoth).toBeGreaterThan(1000)
    expect(coverMiss / coveredBoth).toBeLessThan(0.005)
    expect(over2).toBe(0)
    expect(worst).toBeLessThanOrEqual(2)
  })
})

describe('hudWarpGpu: the read back pixels', () => {
  it('come out top row first and straight (readPixels gives rows bottom up, premultiplied)', () => {
    // 2 x 2: bottom row (first in memory) a premultiplied half-alpha blue and a clear pixel; top row a
    // faint wire texel (premultiplied 1, 2, 3 at alpha 3) and an opaque green.
    const px = new Uint8Array([0, 0, 128, 128, 0, 0, 0, 0, 1, 2, 3, 3, 0, 255, 0, 255])
    expect([...readbackToImageData(px, 2, 2)]).toEqual([85, 170, 255, 3, 0, 255, 0, 255, 0, 0, 255, 128, 0, 0, 0, 0])
  })
})