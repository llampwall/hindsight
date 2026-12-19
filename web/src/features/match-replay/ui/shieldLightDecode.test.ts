// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { decodeLightPixels } from './shieldScreenPaint'

describe('decodeLightPixels', () => {
  it('decodes every channel and alpha byte pair to the same float32 with the table as without it', () => {
    // Every (channel, alpha) pair once in the red channel, shifted pairs in green and blue.
    const n = 256 * 256
    const d = new Uint8ClampedArray(n * 4)
    for (let c = 0; c < 256; c++) for (let a = 0; a < 256; a++) {
      const i = (c * 256 + a) * 4
      d[i] = c; d[i + 1] = (c + 85) & 255; d[i + 2] = (c + 170) & 255; d[i + 3] = a
    }
    const want = new Float32Array(n * 3), got = new Float32Array(n * 3)
    decodeLightPixels(d, want, false)
    decodeLightPixels(d, got, true)
    for (let k = 0; k < want.length; k++) if (!Object.is(got[k], want[k])) expect([k, got[k]]).toEqual([k, want[k]])
  })
})
