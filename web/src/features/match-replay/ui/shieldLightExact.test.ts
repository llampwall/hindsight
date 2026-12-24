// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const gpu = vi.hoisted(() => ({ ready: true, asked: 0 }))
vi.mock('./shieldLightGpu', async (original) => ({
  ...(await original<typeof import('./shieldLightGpu')>()),
  shieldLightGpuReady: () => gpu.ready,
  rasterizeQuadsGpu: () => { gpu.asked++; return { r: { w: 1, h: 1, rgb: new Float32Array(3), alpha: new Float32Array(1) }, behind: true } },
}))

import { paintExact, rasterizeQuadsBest, takeShieldRasterBehind } from './shieldLightPaint'

describe('paintExact', () => {
  beforeEach(() => { gpu.asked = 0; takeShieldRasterBehind() })
  const raster = () => rasterizeQuadsBest([], () => null, { x: 0, y: 0, w: 4, h: 4 }, 1)

  it('paints a video frame from its own state, never an older GPU raster', () => {
    paintExact(() => { expect(raster()).toMatchObject({ w: 4, h: 4 }) })
    expect(gpu.asked).toBe(0)
    expect(takeShieldRasterBehind()).toBe(false)
  })

  it('leaves the screen on the GPU afterwards, also when a paint throws', () => {
    expect(() => paintExact(() => { throw new Error('paint') })).toThrow('paint')
    expect(raster().behind).toBe(true)
    expect(gpu.asked).toBe(1)
  })
})