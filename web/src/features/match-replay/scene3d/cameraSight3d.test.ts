// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** cameraSight3d.test.ts — the camera track's sight block and near cover, on fake casts. */
import { describe, expect, it } from 'vitest'
import {
  castBelow,
  LOS_TARGET_MARGIN,
  NEAR_COVER_COLS,
  NEAR_COVER_ROWS,
  nearCoverOf,
  sightBlocked,
  sightBlockOf,
  type DepthCast,
  type SightCast,
  type SightHit,
  type SightVec3,
} from './cameraSight3d'

/**
 * A fake map of walls perpendicular to the x axis at the given x positions, the camera on the
 * axis at x = 0 looking down +x: a cast meets the first wall within [near, far] along its ray.
 */
function walls(xs: readonly number[]): { cast: SightCast; calls: { near: number; far: number }[] } {
  const calls: { near: number; far: number }[] = []
  const cast: SightCast = (origin, dir, near, far) => {
    calls.push({ near, far })
    let best: number | null = null
    for (const x of xs) {
      if (Math.abs(dir[0]) < 1e-12) continue
      const d = (x - origin[0]) / dir[0]
      if (d >= near && d <= far && (best === null || d < best)) best = d
    }
    return best
  }
  return { cast, calls }
}

const CAM: SightVec3 = [0, 0, 0]
const FWD: SightVec3 = [1, 0, 0]
const TARGET: SightVec3 = [10, 0, 0]

describe('sightBlockOf', () => {
  it('is null on a clear line, the wall distance when one stands between', () => {
    expect(sightBlockOf(CAM, TARGET, 0.02, FWD, walls([]).cast)).toBeNull()
    expect(sightBlockOf(CAM, TARGET, 0.02, FWD, walls([4]).cast)).toBeCloseTo(4, 9)
    expect(sightBlockOf(CAM, TARGET, 0.02, FWD, walls([6, 4]).cast)).toBeCloseTo(4, 9)
  })

  it('skips the last margin before the target (the subject’s own floor)', () => {
    expect(sightBlockOf(CAM, TARGET, 0.02, FWD, walls([10 - LOS_TARGET_MARGIN / 2]).cast)).toBeNull()
  })

  it('ignores hits nearer than the near plane: a cutaway behind a wall is not flagged', () => {
    // The wall at 1.5 u is behind a 2 u near plane: clipped away, not drawn, not a block.
    expect(sightBlockOf(CAM, TARGET, 2, FWD, walls([1.5]).cast)).toBeNull()
    // A second wall past the near plane still blocks.
    expect(sightBlockOf(CAM, TARGET, 2, FWD, walls([1.5, 5]).cast)).toBeCloseTo(5, 9)
    // With the view's own near plane the same wall blocks at its distance.
    expect(sightBlockOf(CAM, TARGET, 0.02, FWD, walls([1.5]).cast)).toBeCloseTo(1.5, 9)
  })

  it('limits both casts at the near plane: the camera cast starts there, the target cast stops there', () => {
    const { cast, calls } = walls([])
    sightBlockOf(CAM, TARGET, 2, FWD, cast)
    const reach = 10 - LOS_TARGET_MARGIN
    expect(calls).toHaveLength(2)
    expect(calls[0].near).toBeCloseTo(2, 9)
    expect(calls[0].far).toBeCloseTo(reach, 9)
    expect(calls[1].near).toBe(0)
    expect(calls[1].far).toBeCloseTo(reach - 2, 9)
  })

  it('measures the near plane along the view axis: an off-axis sight line reaches it farther out', () => {
    const { cast, calls } = walls([])
    const forward: SightVec3 = [Math.cos(Math.PI / 3), Math.sin(Math.PI / 3), 0] // 60 degrees off the sight line
    sightBlockOf(CAM, TARGET, 1, forward, cast)
    expect(calls[0].near).toBeCloseTo(2, 9) // depth 1 at cos 0.5 is 2 u along the line
  })

  it('is null when the near plane clips the whole line, or the target is on the camera', () => {
    expect(sightBlockOf(CAM, [1, 0, 0], 2, FWD, walls([0.5]).cast)).toBeNull()
    expect(sightBlockOf(CAM, [LOS_TARGET_MARGIN / 2, 0, 0], 0.02, FWD, walls([0.01]).cast)).toBeNull()
  })
})

describe('sightBlocked', () => {
  /**
   * One-faced walls across the x axis (each seen only by a ray crossing it in its `facing` sign of
   * x), so some walls hit only the camera's cast and some only the target's: both of sightBlocked's
   * casts are needed. The same walls answer a `SightCast` and a `SightHit`, each counting its calls.
   */
  function sided(list: readonly { x: number; facing: 1 | -1 }[]) {
    const counts = { cast: 0, hit: 0 }
    const first = (origin: SightVec3, dir: SightVec3, near: number, far: number): number | null => {
      let best: number | null = null
      for (const w of list) {
        if (Math.abs(dir[0]) < 1e-12 || Math.sign(dir[0]) !== w.facing) continue
        const d = (w.x - origin[0]) / dir[0]
        if (d >= near && d <= far && (best === null || d < best)) best = d
      }
      return best
    }
    const cast: SightCast = (o, d, near, far) => { counts.cast++; return first(o, d, near, far) }
    const hit: SightHit = (o, d, near, far) => { counts.hit++; return first(o, d, near, far) !== null }
    return { cast, hit, counts }
  }

  it('answers exactly sightBlockOf(...) !== null on random scenes, with fewer casts', () => {
    let seed = 0x51647
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296)
    let blocked = 0
    let cast = 0
    let hit = 0
    const SCENES = 2000
    for (let n = 0; n < SCENES; n++) {
      const list = Array.from({ length: Math.floor(rand() * 4) }, () => ({ x: rand() * 30 - 5, facing: (rand() < 0.5 ? 1 : -1) as 1 | -1 }))
      const scene = sided(list)
      const cam: SightVec3 = [rand() * 4 - 2, rand() * 4 - 2, rand() * 4 - 2]
      const target: SightVec3 = [cam[0] + rand() * 25, cam[1] + rand() * 6 - 3, cam[2] + rand() * 6 - 3]
      const forward: SightVec3 = n % 3 === 0 ? FWD : [Math.cos(rand()), Math.sin(rand()) * 0.5, 0]
      const near = rand() < 0.2 ? rand() * 4 : 0.02
      const margin = n % 2 === 0 ? 1e-3 : LOS_TARGET_MARGIN
      const want = sightBlockOf(cam, target, near, forward, scene.cast, margin) !== null
      expect(sightBlocked(cam, target, near, forward, scene.hit, margin)).toBe(want)
      if (want) blocked++
      cast += scene.counts.cast
      hit += scene.counts.hit
    }
    // Both kinds of scene occur, and every blocked-from-the-camera scene saves its second cast.
    expect(blocked).toBeGreaterThan(SCENES / 5)
    expect(blocked).toBeLessThan(SCENES - SCENES / 5)
    expect(hit).toBeLessThan(cast)
    // The counts this scene set gives (reported with the change): 2 casts a test before, fewer now.
    expect({ blocked, cast, hit }).toEqual({ blocked: 839, cast: 3920, hit: 3422 })
  })

  it('twoFaced: one cast a test against two-faced walls, the same answer away from the segment ends', () => {
    let seed = 0x2f1a3
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296)
    let differ = 0
    let hits = 0
    let tests = 0
    const SCENES = 2000
    for (let n = 0; n < SCENES; n++) {
      // A two-faced wall is one wall of each facing at the same x (what a DoubleSide caster sees).
      const xs = Array.from({ length: Math.floor(rand() * 4) }, () => rand() * 30 - 5)
      const scene = sided(xs.flatMap((x) => [{ x, facing: 1 as const }, { x, facing: -1 as const }]))
      const cam: SightVec3 = [rand() * 4 - 2, rand() * 4 - 2, rand() * 4 - 2]
      const target: SightVec3 = [cam[0] + rand() * 25, cam[1] + rand() * 6 - 3, cam[2] + rand() * 6 - 3]
      const forward: SightVec3 = n % 3 === 0 ? FWD : [Math.cos(rand()), Math.sin(rand()) * 0.5, 0]
      const near = rand() < 0.2 ? rand() * 4 : 0.02
      const want = sightBlocked(cam, target, near, forward, scene.hit, 1e-3)
      const before = scene.counts.hit
      const got = sightBlocked(cam, target, near, forward, scene.hit, 1e-3, true)
      tests++
      hits += scene.counts.hit - before
      if (got !== want) differ++
    }
    // Random walls never sit within float rounding of a segment end, so every answer is the same.
    expect(differ).toBe(0)
    // At most one cast a test (none when the near cut swallows the segment).
    expect(hits).toBeLessThanOrEqual(tests)
  })
})

describe('nearCoverOf', () => {
  it('casts the 12 x 7 grid through the cells’ centers, inside the frame', () => {
    const seen: [number, number][] = []
    const cover = nearCoverOf(0.02, 10, (x, y) => { seen.push([x, y]); return null })
    expect(cover).toBe(0)
    expect(NEAR_COVER_COLS).toBe(12)
    expect(NEAR_COVER_ROWS).toBe(7)
    expect(seen).toHaveLength(84)
    for (const [x, y] of seen) {
      expect(Math.abs(x)).toBeLessThan(1)
      expect(Math.abs(y)).toBeLessThan(1)
    }
    expect(new Set(seen.map(([x]) => x)).size).toBe(12)
    expect(new Set(seen.map(([, y]) => y)).size).toBe(7)
  })

  it('counts the share of rays meeting geometry nearer than 35% of the look distance', () => {
    // A wall slab across the left third of the frame (x < -1/3) at depth 2, look distance 10 (limit 3.5).
    const slab: DepthCast = (x, _y, min, max) => (x < -1 / 3 && 2 >= min && 2 <= max ? 2 : null)
    expect(nearCoverOf(0.02, 10, slab)).toBeCloseTo(4 / 12, 9) // 4 of 12 columns
    // The same slab past the limit (look distance 5: limit 1.75) does not count.
    expect(nearCoverOf(0.02, 5, slab)).toBe(0)
  })

  it('ignores geometry nearer than the near plane (a cutaway wall)', () => {
    const asked: { min: number; max: number }[] = []
    const everywhere: DepthCast = (_x, _y, min, max) => { asked.push({ min, max }); return 1.5 >= min && 1.5 <= max ? 1.5 : null }
    expect(nearCoverOf(0.02, 10, everywhere)).toBe(1) // the whole frame is a wall at 1.5 u
    expect(nearCoverOf(2, 10, everywhere)).toBe(0) // behind a 2 u near plane: clipped away
    expect(asked.at(-1)).toEqual({ min: 2, max: 3.5 })
    // A cast that returns a hit outside the range anyway is not counted.
    expect(nearCoverOf(2, 10, () => 1)).toBe(0)
    expect(nearCoverOf(2, 10, () => 3.5)).toBe(0)
  })

  it('is 0 without a depth range to test', () => {
    let calls = 0
    expect(nearCoverOf(4, 10, () => { calls++; return 1 })).toBe(0) // near 4 beyond the 3.5 limit
    expect(nearCoverOf(0.02, 0, () => { calls++; return 0.01 })).toBe(0)
    expect(calls).toBe(0)
  })
})

describe('castBelow', () => {
  /** Level floors at these heights, both faces. */
  const floors = (...ys: number[]) => (o: readonly number[], v: readonly number[], near: number, far: number) => {
    const hits = ys.map((y) => (y - o[1]) / v[1]).filter((t) => t >= near && t <= far).sort((a, b) => a - b)
    return hits[0] ?? null
  }
  const down: [number, number, number] = [0, -1, 0]

  it('passes a roof over the cut and keeps the distance from the camera', () => {
    const cast = floors(5, 1)
    expect(cast([0, 10, 0], down, 0, 20)).toBe(5)
    expect(castBelow(cast, 3)([0, 10, 0], down, 0, 20)).toBe(9)
  })
  it('still stops at a floor under the cut, from either side', () => {
    const cut = castBelow(floors(5, 2), 3)
    expect(cut([0, 10, 0], down, 0, 20)).toBe(8)
    expect(cut([0, 0, 0], [0, 1, 0], 0, 20)).toBe(2)
  })
  it('sees nothing over the cut', () => {
    const cut = castBelow(floors(5), 3)
    expect(cut([0, 0, 0], [0, 1, 0], 0, 20)).toBeNull()
    expect(cut([0, 10, 0], [0, 1, 0], 0, 20)).toBeNull()
    expect(castBelow(() => 4, 3)([0, 10, 0], [1, 0, 0], 0, 20)).toBeNull()
    expect(castBelow(() => 4, 3)([0, 2, 0], [1, 0, 0], 0, 20)).toBe(4)
  })
  it('sightBlockOf through it: a roof over the subject no longer hides him, a slab at his height does', () => {
    const sight = (...ys: number[]) => sightBlockOf([0, 10, 0], [0, 0, 0], 0, down, castBelow(floors(...ys), 1))
    expect(sight(5)).toBeNull()
    expect(sight(5, 0.5)).toBeCloseTo(9.5)
  })
})
