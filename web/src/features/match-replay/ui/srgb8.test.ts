// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { srgb8, srgb8Steps } from './srgb8'

describe('srgb8Steps', () => {
  it('answers srgb8 on random float32 inputs, the ends, out of range and NaN', () => {
    const f = new Float32Array(1)
    let seed = 12345
    const rand = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296 }
    for (let n = 0; n < 200000; n++) {
      // Half uniform, half spread over the darks where the steps are finest.
      f[0] = n % 2 ? rand() : rand() ** 6
      const v = f[0]
      if (srgb8Steps(v) !== srgb8(v)) expect([v, srgb8Steps(v)]).toEqual([v, srgb8(v)])
    }
    // Compared as the pixel array stores them: srgb8(-0) is -0 and srgb8Steps(-0) is 0, both byte 0.
    const byte = (x: number) => Uint8ClampedArray.of(x)[0]
    for (const v of [0, 1, -0, -1, 2, 1e-30, 0.0031308, Infinity, -Infinity]) expect(byte(srgb8Steps(v))).toBe(byte(srgb8(v)))
    expect(Number.isNaN(srgb8Steps(NaN))).toBe(true)
  })

  it('answers srgb8 on the float32 values at and around every bucket edge, and on doubles between float32s', () => {
    const f = new Float32Array(1), u = new Uint32Array(f.buffer)
    for (let b = 0; b <= 0x3f800000 >>> 14; b++) {
      for (const d of [-2, -1, 0, 1, 2]) {
        const bits = (b << 14) + d
        if (bits < 0 || bits > 0x3f800000) continue
        u[0] = bits
        const v = f[0]
        if (srgb8Steps(v) !== srgb8(v)) expect([b, d, v, srgb8Steps(v)]).toEqual([b, d, v, srgb8(v)])
        // A double just above the float32 (it buckets with its float32 neighbor).
        const w = v + v * 2 ** -30
        if (w <= 1 && srgb8Steps(w) !== srgb8(w)) expect([b, d, w, srgb8Steps(w)]).toEqual([b, d, w, srgb8(w)])
      }
    }
  })

  it('answers srgb8 on the float32 values around every step', () => {
    const f = new Float32Array(1), u = new Uint32Array(f.buffer)
    for (let k = 1; k < 256; k++) {
      // The step's linear value: bisect srgb8 the same way, then walk float32 neighbors both sides.
      let lo = 0, hi = 1
      for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (srgb8(mid) >= k) hi = mid; else lo = mid }
      f[0] = hi
      const base = u[0]
      for (let d = -64; d <= 64; d++) {
        u[0] = base + d
        const v = f[0]
        if (srgb8Steps(v) !== srgb8(v)) expect([k, v, srgb8Steps(v)]).toEqual([k, v, srgb8(v)])
      }
    }
  })
})
