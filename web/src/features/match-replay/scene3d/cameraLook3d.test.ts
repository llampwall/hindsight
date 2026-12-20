// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import {
  chooseLook, flightSamples, headingOf, LOOK_DIST_STEPS, LOOK_FLIGHT_RULE, LOOK_MIN_DIST, LOOK_MIN_EXTENT, lookCandidates, lookDistance, lookObjectsOf,
  probeReasons, runLook, screenVerdict, sightPasses, subjectFrame, surfaceClear,
  type LookProbe, type LookVec3,
} from './cameraLook3d'

const clear: LookProbe = { blocked: [null], floorDrop: 1, inside: false, nearCover: 0 }

describe('cameraLook3d', () => {
  it('frames a lone point at the minimum extent and a set by its farthest point', () => {
    expect(subjectFrame([[1, 2, 3]])).toEqual({ center: [1, 2, 3], extent: LOOK_MIN_EXTENT })
    const f = subjectFrame([[0, 0, 0], [10, 0, 0]])
    expect(f.center).toEqual([5, 0, 0])
    expect(f.extent).toBeCloseTo(5)
  })

  it('puts the camera where the extent fills half the smaller side', () => {
    // vfov 90: tan 45 = 1, so extent 1 fills half at distance 2.
    expect(lookDistance(1, 90, 16 / 9)).toBeCloseTo(2)
    // Portrait: the width is the smaller side.
    expect(lookDistance(1, 90, 0.5)).toBeCloseTo(4)
  })

  it('tries an explicit from point first, then the side of the heading', () => {
    const c = lookCandidates([0, 0, 0], 2, [5, 5, 5], 0, null)
    expect(c[0]).toEqual([5, 5, 5])
    const side = lookCandidates([0, 0, 0], 2, 'side', 0, null)[0]
    // Heading 0 (+x): the first side is +90 (+y), elevated 25 degrees, at the full distance.
    expect(side[0]).toBeCloseTo(0)
    expect(side[1]).toBeGreaterThan(0)
    expect(Math.hypot(...side)).toBeCloseTo(2)
    const behind = lookCandidates([0, 0, 0], 2, 'behind', 0, null)[0]
    expect(behind[0]).toBeLessThan(0)
    const above = lookCandidates([0, 0, 0], 2, 'above', 0, null)[0]
    expect(above[2]).toBeGreaterThan(1.9)
  })

  it('keeps the side the camera is on when the subject has no heading', () => {
    const first = lookCandidates([0, 0, 0], 2, undefined, null, [0, -10, 3])[0]
    expect(first[1]).toBeLessThan(0)
    expect(Math.abs(first[0])).toBeLessThan(1e-9)
  })

  it('rejects blocked, floorless, inside and covered poses, and keeps the first clear one', () => {
    expect(probeReasons(clear)).toEqual([])
    expect(probeReasons({ blocked: [3, null], floorDrop: null, inside: true, nearCover: 0.5 })).toHaveLength(4)
    const cams: LookVec3[] = [[0, 0, 0], [1, 0, 0], [2, 0, 0]]
    const asked: number[] = []
    const r = chooseLook(cams, (c) => { asked.push(c[0]); return c[0] === 1 ? clear : { ...clear, blocked: [2] } })
    expect(r?.camera).toEqual([1, 0, 0])
    expect(r?.reasons).toEqual([])
    expect(asked).toEqual([0, 1])
    const none = chooseLook(cams, () => ({ ...clear, inside: true }))
    expect(none?.reasons.length).toBe(1)
    expect(none?.tried).toBe(3)
  })

  it('judges the screen: off screen and the size against the smaller side', () => {
    const v = screenVerdict([{ x: 100, y: 100, inFrustum: true }, { x: 400, y: 300, inFrustum: true }], 1000, 500)
    expect(v.fraction).toBeCloseTo(0.6)
    expect(v.reasons).toEqual([])
    expect(screenVerdict([{ x: 0, y: 0, inFrustum: false }], 1000, 500).reasons[0]).toMatch(/off screen/)
  })

  it('reads a heading in game degrees', () => {
    expect(headingOf([0, 0, 0], [0, 1, 0])).toBeCloseTo(90)
    expect(headingOf([0, 0, 0], [0, 0, 5])).toBeNull()
  })

  it('lists weapon pads with a z', () => {
    expect(lookObjectsOf({ weaponPads: [{ x: 1, y: 2, z: 3 }, { x: 0, y: 0 }] }).weaponPad).toHaveLength(1)
  })

  it('runs a look: seek paused, the first clear pose, a verdict on what is drawn', async () => {
    const seeks: number[] = []
    let posed: LookVec3 | null = null
    const v = await runLook({
      probe: (cam) => (cam[2] > 0.5 ? clear : { ...clear, floorDrop: null }),
      project: (points) => ({ points: points.map((_p, i) => ({ x: 400 + i * 300, y: 300, inFrustum: true })), width: 1000, height: 600, vfov: 60, aspect: 1000 / 600 }),
      currentCamera: () => null,
      seekPaused: (s) => seeks.push(s),
      pose: (p) => { posed = p },
      resolve: () => ({ points: [[0, 0, 0], [0, 0, 0.69]], heading: 0 }),
      settle: async () => {},
    }, 12.5, {})
    expect(seeks).toEqual([12.5])
    expect('error' in v).toBe(false)
    if ('error' in v) return
    expect(v.ok).toBe(true)
    expect(posed).toEqual(v.camera.position)
    expect(v.camera.target).toEqual([0, 0, 0.345])
  })

  it('takes a hit at the point\'s own surface as clear', () => {
    const cam: LookVec3 = [0, 0, 0]
    // 10 u away: the slack is max(0.15, 0.2) = 0.2. A hit at 9.85 is the wall the point is on; 9.5 is a wall before it.
    expect(surfaceClear(cam, [[10, 0, 0], [10, 0, 0], [10, 0, 0]], [9.85, 9.5, null])).toEqual([null, 9.5, null])
    // 2 u away: the slack is the 0.15 floor.
    expect(surfaceClear(cam, [[2, 0, 0], [2, 0, 0]], [1.9, 1.8])).toEqual([null, 1.8])
  })

  it('sights a flight at five samples and passes on the muzzle and 60% of them', () => {
    const s = flightSamples([0, 0, 0], [10, 0, 0])
    expect(s).toHaveLength(5)
    expect(s[0][0]).toBeCloseTo(0.5)
    expect(s[4][0]).toBeCloseTo(9.5)
    expect(sightPasses([null, null, null, 3, 4], LOOK_FLIGHT_RULE)).toBe(true)
    expect(sightPasses([null, null, 2, 3, 4], LOOK_FLIGHT_RULE)).toBe(false)
    expect(sightPasses([1, null, null, null, null], LOOK_FLIGHT_RULE)).toBe(false)
    expect(probeReasons({ ...clear, blocked: [1, null, null, null, null] }, LOOK_FLIGHT_RULE)[0]).toMatch(/muzzle/)
    expect(sightPasses([null, 1])).toBe(false)
  })

  it('walks the distance ladder down to the minimum distance', () => {
    const per = lookCandidates([0, 0, 0], 4, undefined, 0, null).length / LOOK_DIST_STEPS.length
    const dists = lookCandidates([0, 0, 0], 4, undefined, 0, null).filter((_c, i) => i % per === 0).map((c) => Math.hypot(...c))
    expect(dists.map((d) => +d.toFixed(3))).toEqual([4, 3, 2, 1.4])
    // A short framing clamps at LOOK_MIN_DIST and drops the rungs that would repeat it.
    const near = lookCandidates([0, 0, 0], 1, undefined, 0, null).map((c) => +Math.hypot(...c).toFixed(3))
    expect([...new Set(near)]).toEqual([1, 0.75, LOOK_MIN_DIST])
  })

  it('frames a shot\'s muzzle half when no pose sees its whole flight', async () => {
    const from: LookVec3 = [0, 0, 0]
    const to: LookVec3 = [10, 0, 0]
    // Every sample past 4 u is behind a wall at 5 u along x; the cameras stand off to the side, so
    // block by the sample's x: the whole flight never reaches 60%, the muzzle half always does.
    const v = await runLook({
      probe: (_cam, _t, points) => ({ ...clear, blocked: points.map((p) => (p[0] > 4 ? 0.5 : null)) }),
      project: (points) => ({ points: points.map((_p, i) => ({ x: 300 + i * 300, y: 300, inFrustum: true })), width: 1000, height: 600, vfov: 60, aspect: 1000 / 600 }),
      currentCamera: () => null,
      seekPaused: () => {},
      pose: () => {},
      resolve: () => ({ points: [from, to], heading: 0, flight: { from, to } }),
      settle: async () => {},
    }, 1, {})
    if ('error' in v) throw new Error(v.error)
    expect(v.part).toBe('muzzle half')
    expect(v.ok).toBe(true)
    expect(v.subject.points[1]).toEqual([5, 0, 0])
    expect(v.tried).toBeGreaterThan(lookCandidates([5, 0, 0], 1, undefined, 0, null).length)
  })
})
