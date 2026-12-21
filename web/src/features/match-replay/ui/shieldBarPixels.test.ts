// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { parseReticleScreens, type ReticleScreens } from '../model/reticleScreens'
import { SHIELD_SCREEN, shieldBarQuads, type ShieldLightQuad } from '../model/shieldScreen'
import { levelsFromPixels, rasterizeQuads } from './shieldLightPaint'
import { barQuadsOnQuad, splitCoverLight } from './shieldScreenPaint'

// The served HUD set (RETICLE_SCREENS_JSON, as in model/shieldScreen.test.ts) and its bitmaps beside
// it; without it these tests are skipped. Nothing of the game is in the repository.
const servedPath = process.env.RETICLE_SCREENS_JSON
const served: ReticleScreens | null = servedPath ? parseReticleScreens(JSON.parse(readFileSync(servedPath, 'utf8'))) : null

/** decodePng: an 8-bit, non-interlaced PNG (gray, RGB, gray-alpha or RGBA) as RGBA bytes. */
function decodePng(buf: Buffer): { w: number; h: number; data: Uint8Array } {
  let pos = 8, w = 0, h = 0, type = 0
  const idat: Buffer[] = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), tag = buf.toString('latin1', pos + 4, pos + 8), body = buf.subarray(pos + 8, pos + 8 + len)
    if (tag === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); type = body[9]; if (body[8] !== 8 || body[12] !== 0) throw new Error('unsupported png') }
    else if (tag === 'IDAT') idat.push(body)
    pos += 12 + len
  }
  const ch = type === 6 ? 4 : type === 2 ? 3 : type === 4 ? 2 : 1
  const raw = inflateSync(Buffer.concat(idat)), stride = w * ch, out = new Uint8Array(w * h * ch)
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? out[y * stride + x - ch] : 0, b = y > 0 ? out[(y - 1) * stride + x] : 0, c = x >= ch && y > 0 ? out[(y - 1) * stride + x - ch] : 0
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
      const pred = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0
      out[y * stride + x] = (src[x] + pred) & 255
    }
  }
  const rgba = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    const s = out.subarray(i * ch, i * ch + ch)
    rgba[i * 4] = s[0]; rgba[i * 4 + 1] = ch >= 3 ? s[1] : s[0]; rgba[i * 4 + 2] = ch >= 3 ? s[2] : s[0]; rgba[i * 4 + 3] = ch === 4 ? s[3] : ch === 2 ? s[1] : 255
  }
  return { w, h, data: rgba }
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const smooth = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x) }
const edgeOf = (num: number, edge: number) => (edge > 0 ? smooth(num / (2 * edge)) : num > 0 ? 1 : 0)

describe.skipIf(!served?.hud?.[SHIELD_SCREEN])('the full-shield bar, pixel for pixel (served screen and bitmaps)', () => {
  const part = served?.hud?.[SHIELD_SCREEN] ?? (null as never)
  const size = (b: string) => served?.bitmapSizes?.[b] ?? null
  const pixels = new Map<string, { w: number; h: number; data: Uint8Array }>()
  const keys = new Map<string, { width: number; height: number }>()
  const images = (b: string) => {
    let key = keys.get(b)
    if (key) return key as unknown as CanvasImageSource & { width: number; height: number }
    const file = served?.bitmaps?.[b]
    if (!file || !servedPath) return null
    const png = decodePng(readFileSync(join(dirname(servedPath), file)))
    pixels.set(b, png)
    key = { width: png.w, height: png.h }
    levelsFromPixels(key, png.w, png.h, png.data)
    keys.set(b, key)
    return key as unknown as CanvasImageSource & { width: number; height: number }
  }
  // A skipped suite's body still runs when the tests are collected: with no served set, build nothing.
  const quads = part ? barQuadsOnQuad(shieldBarQuads(part, { shield: 1, brokenAgeMs: null, chase: 1 }, size)!) : []
  // One pixel a unit over the 940 x 80 quad.
  const r = part ? rasterizeQuads(quads, images, { x: 0, y: 0, w: 940, h: 80 }, 1) : (null as never)

  /** A native-size quad's program output at the quad's pixel (px, py), texel-exact: premultiplied rgb and a. */
  const programAt = (q: ShieldLightQuad, px: number, py: number): [number, number, number, number] => {
    const p = pixels.get(q.bitmap)!
    const lx = px + 0.5 - q.m[4], ly = py + 0.5 - q.m[5]
    if (lx < 0 || ly < 0 || lx >= q.w || ly >= q.h) return [0, 0, 0, 0]
    let tx = Math.floor(lx), ty = Math.floor(ly)
    if (q.flipX) tx = p.w - 1 - tx
    if (q.flipY) ty = p.h - 1 - ty
    const i = (ty * p.w + tx) * 4, R = p.data[i] / 255, G = p.data[i + 1] / 255, B = p.data[i + 2] / 255, A = p.data[i + 3] / 255
    // The running opacity (the HUD Opacity factor included) reaches col.a unclamped, and the program
    // saturates each output channel only at its end (`quadAlpha`, shieldLightPaint `quadOpacity`).
    const op = Math.max(0, q.opacity)
    const sat = (v: number) => Math.min(1, Math.max(0, v))
    const t = q.twoTone
    if (!t) { const a = A * op; return [sat(R * a), sat(G * a), sat(B * a), sat(a)] }
    // shbc 631fd86e (model/shieldScreen's header): mask, c, color, a = mask A color.a, rgb = mask R color.rgb a.
    const mask = edgeOf(t.max + t.maxEdge - B, t.maxEdge) * (1 - edgeOf(t.min + t.minEdge - B, t.minEdge))
    const c = edgeOf(t.cur + t.edge - B, t.edge)
    const col = [0, 1, 2, 3].map((k) => t.right[k] + c * (t.left[k] - t.right[k]))
    const a = mask * A * col[3] * op
    return [sat(mask * R * col[0] * a), sat(mask * R * col[1] * a), sat(mask * R * col[2] * a), sat(a)]
  }

  it('composites the layers of the middle column as their programs and blends give, in linear light', () => {
    // The quad's middle: every native-size layer samples a texel center there; the cmasked fill
    // (tiled and scaled quads) is taken from its own rasterization, added (it is all blend 41).
    for (const [px, py] of [[470, 40], [470, 30], [200, 40], [900, 44]]) {
      let rgb = [0, 0, 0], A = 0
      const fill = quads.filter((q) => q.clip)
      for (const q of quads) {
        if (q.clip) continue
        const [pr, pg, pb, pa] = programAt(q, px, py)
        const t = q.tint, aOut = q.additive ? 0 : pa
        rgb = [pr * t[0] + rgb[0] * (1 - aOut), pg * t[1] + rgb[1] * (1 - aOut), pb * t[2] + rgb[2] * (1 - aOut)]
        A = aOut + A * (1 - aOut)
      }
      const f = rasterizeQuads(fill, images, { x: px, y: py, w: 1, h: 1 }, 1)
      const o = (py * r.w + px)
      expect(r.alpha[o]).toBeCloseTo(A, 4)
      for (let ch = 0; ch < 3; ch++) expect(r.rgb[o * 3 + ch]).toBeCloseTo(rgb[ch] + f.rgb[ch], 4)
    }
  })

  it('splits into a covering layer and light that give back scene (1 - A) + P exactly (the game composite)', () => {
    const { color, light } = splitCoverLight(r.rgb, r.alpha)
    for (const scene of [0, 0.05, 0.2, 0.6]) {
      for (const o of [40 * 940 + 470, 30 * 940 + 470, 40 * 940 + 200]) {
        const A = Math.min(1, r.alpha[o])
        for (let ch = 0; ch < 3; ch++) {
          // hudLight3d: coverOf (scene (1 - a) + color a), then lightOf (+ light).
          const got = scene * (1 - A) + color[o * 3 + ch] * A + light[o * 3 + ch]
          expect(got).toBeCloseTo(scene * (1 - A) + r.rgb[o * 3 + ch], 6)
        }
      }
    }
  })

  it('comes out cyan-white over a dark scene at the middle: blue >= green >= red (sRGB 198, 228, 252 over 0.2 grey)', () => {
    const o = 40 * 940 + 470
    const scene = toLinear(0.2)
    const out = [0, 1, 2].map((ch) => scene * (1 - Math.min(1, r.alpha[o])) + r.rgb[o * 3 + ch])
    expect(out[2]).toBeGreaterThanOrEqual(out[1])
    expect(out[1]).toBeGreaterThanOrEqual(out[0])
  })
})
