// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import {
  chooseLook, headingOf, LOOK_MIN_EXTENT, lookCandidates, lookDistance, lookObjectsOf, probeReasons, runLook, screenVerdict, subjectFrame,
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
})
