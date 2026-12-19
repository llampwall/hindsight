// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { columnAt, columnHits, haloOf, lowestSample, sampleTrack, threeOf } from './corpseDebug3d'
import { toThree } from './tracks3d'

describe('corpseDebug3d', () => {
  it('converts axes as the inverse of toThree', () => {
    const [x, y, z] = toThree(13.64, 38.31, -0.76)
    expect(haloOf(x, y, z)).toEqual([13.64, 38.31, -0.76])
    expect(threeOf(13.64, 38.31, -0.76)).toEqual([x, y, z])
  })

  it('samples a 30 Hz track at about 10 Hz in Halo axes, ending on the last sample', () => {
    // 8 samples, three y (Halo z) falling 0.1 per sample.
    const world = new Float32Array(24)
    for (let i = 0; i < 8; i++) world.set([1, 2 - 0.1 * i, -3], 3 * i)
    const rows = sampleTrack(world, 30)
    expect(rows.map((r) => r[0])).toEqual([0, 0.1, 0.2, 0.233])
    expect(rows[0]).toEqual([0, 1, 3, 2])
    expect(rows[3][3]).toBeCloseTo(1.3, 3)
    expect(lowestSample(world)).toBe(7)
    expect(lowestSample(new Float32Array(0))).toBe(-1)
  })

  it('finds the triangles under and over a point, with their family and mesh', () => {
    // three axes: a floor at y 0 (structure), a grass sheet at y 0.5 (decor), a wall (edge-on, skipped),
    // and a floor at y 0 that does not cover (5, 5).
    const tris = new Float32Array([
      -1, 0, -1, 1, 0, -1, -1, 0, 1,
      -1, 0.5, -1, 1, 0.5, -1, 0, 0.5, 1,
      0, -1, 0, 0, 1, 0, 0, 1, 1,
      4, 0, 4, 6, 0, 4, 4, 0, 6,
    ])
    const tags = [
      { family: 'structure', mesh: 'floor' },
      { family: 'decor', mesh: 'grass' },
      { family: 'structure', mesh: 'wall' },
      { family: 'structure', mesh: 'far' },
    ]
    const hits = columnHits(tris, tags, -0.2, -0.2)
    expect(hits.map((h) => h.mesh)).toEqual(['grass', 'floor'])
    expect(hits[0].height).toBeCloseTo(0.5)
    const sunk = columnAt(hits, 0.2)
    expect(sunk.below).toMatchObject({ mesh: 'floor', family: 'structure', height: 0 })
    expect(sunk.above).toMatchObject({ mesh: 'grass', family: 'decor', height: 0.5 })
    expect(sunk.top?.mesh).toBe('grass')
    expect(sunk.count).toBe(2)
    const resting = columnAt(hits, 0.6)
    expect(resting.below?.mesh).toBe('grass')
    expect(resting.above).toBeNull()
    expect(columnAt(columnHits(tris, tags, 10, 10), 0)).toEqual({ below: null, above: null, top: null, count: 0 })
  })
})
