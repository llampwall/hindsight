// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { pngBytes, pngUrl } from './pngUrl'

describe('pngBytes', () => {
  it('stores every row, across more than one block', () => {
    const w = 200
    const rgba = Uint8ClampedArray.from({ length: w * w * 4 }, (_, i) => (i * 7) & 255)
    const file = pngBytes(rgba, w, w)
    const view = new DataView(file.buffer)
    expect([...file.subarray(1, 4)].map((c) => String.fromCharCode(c)).join('')).toBe('PNG')
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([w, w])
    const size = view.getUint32(33)
    // zlib checks the stream's own sum.
    const raw = inflateSync(file.subarray(41, 41 + size))
    expect(raw.length).toBe((w * 4 + 1) * w)
    expect([...raw.subarray(w * 4 + 2, w * 4 + 6)]).toEqual([...rgba.subarray(w * 4, w * 4 + 4)])
  })
  it('is a data URL a CSS mask takes', () => {
    expect(pngUrl([255, 255, 255, 128], 1, 1)).toMatch(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/)
  })
})
