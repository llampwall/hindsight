// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { coverPixels, splitCoverLight } from './shieldScreenPaint'
import { srgb8 } from './srgb8'

/** The paths `coverPixels` replaced (FRAME-RATE.md Round 2): `splitCoverLight`, then the bar's and the health strip's loops. */
function reference(rgb: Float32Array, alpha: Float32Array) {
  const { color, light } = splitCoverLight(rgb, alpha)
  const out = new Uint8ClampedArray(alpha.length * 4)
  let anyRgb = false, anyCover = false, lit = false
  for (let i = 0; i < alpha.length; i++) {
    const o = i * 4
    for (let ch = 0; ch < 3; ch++) {
      out[o + ch] = srgb8(color[i * 3 + ch])
      if (rgb[i * 3 + ch] > 0) anyRgb = true
      if (light[i * 3 + ch] > 0) lit = true
    }
    if (alpha[i] > 0 || rgb[i * 3] > 0) anyCover = true
    out[o + 3] = Math.round(255 * Math.min(1, alpha[i]))
  }
  return { out, light, anyRgb, anyCover, lit }
}

describe('coverPixels', () => {
  it('writes the same bytes, light and flags as splitCoverLight and the srgb8 loops', () => {
    let seed = 7
    const rand = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296 }
    const n = 50000
    const rgb = new Float32Array(n * 3), alpha = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const kind = i % 7
      // Clear pixels, light without cover, cover over light, coverage past 1, dark values, -0 and the odd negative.
      alpha[i] = kind === 0 ? 0 : kind === 1 ? -0 : kind === 2 ? 0 : kind === 3 ? 1 + rand() : rand() ** (kind === 4 ? 5 : 1)
      for (let ch = 0; ch < 3; ch++) {
        rgb[i * 3 + ch] = kind === 0 || kind === 1 ? 0 : kind === 6 && ch === 1 ? -rand() * 1e-3 : rand() ** (kind === 5 ? 6 : 1) * 1.5
      }
    }
    const want = reference(rgb, alpha)
    const out = new Uint8ClampedArray(n * 4)
    const got = coverPixels(rgb, alpha, out)
    expect(Array.from(out)).toEqual(Array.from(want.out))
    for (let k = 0; k < want.light.length; k++) if (got.light[k] !== want.light[k]) expect([k, got.light[k]]).toEqual([k, want.light[k]])
    expect([got.anyRgb, got.anyCover, got.lit]).toEqual([want.anyRgb, want.anyCover, want.lit])
  })

  it('answers the flags of an all-clear raster', () => {
    const got = coverPixels(new Float32Array(30), new Float32Array(10), new Uint8ClampedArray(40))
    expect([got.anyRgb, got.anyCover, got.lit]).toEqual([false, false, false])
  })
})
