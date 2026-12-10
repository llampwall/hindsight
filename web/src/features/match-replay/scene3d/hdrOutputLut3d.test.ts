// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { hdrOutputLutRoute, hdrOutputLutTexture, loadHdrOutputLut } from './hdrOutputLut3d'

describe('hdrOutputLutTexture', () => {
  it('builds a trilinear, clamped half-float cube from RGBA float32 texels', () => {
    const texels = new Float32Array(2 * 2 * 2 * 4).map((_, i) => (i % 4 === 3 ? 1 : 0.5))
    const tex = hdrOutputLutTexture(texels, 2)!
    expect(tex).toBeInstanceOf(THREE.Data3DTexture)
    expect([tex.image.width, tex.image.height, tex.image.depth]).toEqual([2, 2, 2])
    expect(tex.type).toBe(THREE.HalfFloatType)
    expect(tex.minFilter).toBe(THREE.LinearFilter)
    expect(tex.wrapR).toBe(THREE.ClampToEdgeWrapping)
    expect(THREE.DataUtils.fromHalfFloat((tex.image.data as unknown as Uint16Array)[0])).toBe(0.5)
    tex.dispose()
  })

  it('refuses data that is not a whole n^3 RGBA cube', () => {
    expect(hdrOutputLutTexture(new Float32Array(10), 2)).toBeNull()
    expect(hdrOutputLutTexture(new Float32Array(32), Number.NaN)).toBeNull()
  })
})

describe('loadHdrOutputLut', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('resolves null when the server has no cube, and tries again on the next call', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await loadHdrOutputLut()).toBeNull()
    expect(await loadHdrOutputLut()).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0]).toEqual([hdrOutputLutRoute()])
  })
})
