// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { openSimplex2d } from './openSimplex2d'

describe('openSimplex2d', () => {
  // Expected values from the `opensimplex` 0.4.5.1 Python port of KdotJPG's 2014
  // OpenSimplexNoise.java (same constants, gradients and seeded permutation), OpenSimplex(seed).noise2(x, y).
  it('matches the reference at seed 0', () => {
    const n = openSimplex2d(0)
    const cases: [number, number, number][] = [
      [0, 0.5, -0.4070531701612984],
      [1, 0.5, -0.46181012692869466],
      [2, 0.5, 0.1209316394476594],
      [0, 1.25, -0.40505951080664965],
      [1, 3.7, -0.6407435872307015],
      [2, 10.1, -0.09901885592126838],
      [0.3, -0.7, 0.04789344426238525],
      [-12.34, 56.78, -0.04865873155662527],
      [5.5, 5.5, 0.20312517999891957],
    ]
    for (const [x, y, want] of cases) expect(n.noise2(x, y)).toBeCloseTo(want, 12)
  })

  it('matches the reference at another seed', () => {
    const n = openSimplex2d(12345)
    expect(n.noise2(0.3, -0.7)).toBeCloseTo(0.30741699490068314, 12)
    expect(n.noise2(2, 10.1)).toBeCloseTo(0.49633053502007485, 12)
  })

  it('is zero on a lattice point and stays within [-1, 1] over a sweep', () => {
    const n = openSimplex2d(0)
    expect(Math.abs(n.noise2(0, 0))).toBeLessThan(1e-12)
    let lo = 0
    let hi = 0
    for (let lane = 0; lane < 3; lane++) {
      for (let t = -50; t <= 200; t += 0.013) {
        const v = n.noise2(lane, t)
        lo = Math.min(lo, v)
        hi = Math.max(hi, v)
      }
    }
    expect(lo).toBeGreaterThanOrEqual(-1)
    expect(hi).toBeLessThanOrEqual(1)
    expect(hi - lo).toBeGreaterThan(0.5) // it does move
  })

  it('is deterministic and continuous in time', () => {
    const a = openSimplex2d(0)
    const b = openSimplex2d(0)
    expect(a.noise2(1, 7.123)).toBe(b.noise2(1, 7.123))
    for (let t = 0; t < 20; t += 0.1) expect(Math.abs(a.noise2(0, t + 1e-4) - a.noise2(0, t))).toBeLessThan(1e-2)
  })
})
