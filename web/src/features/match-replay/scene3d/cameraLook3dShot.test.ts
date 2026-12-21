// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * cameraLook3dShot.test.ts — the look verdict's shot side: several subjects judged at one pose
 * (`poseVerdict`), a pose held over a moving shot (`shotVerdict`), a player's look points, and the
 * caller's azimuth order (`lookCandidates`' optional preferred side).
 */
import { describe, expect, it } from 'vitest'

import {
  LOOK_BODY_HEIGHT, LOOK_CHEST_SHARE, LOOK_MAX_COVER, lookBodyAim, lookBodyPoints, lookCandidates, poseVerdict, shotVerdict,
  type LookProbe, type LookProbeFn, type LookVec3, type LookView,
} from './cameraLook3d'

const VIEW: LookView = { width: 1920, height: 1080, vfov: 40, aspect: 16 / 9 }
const clearProbe: LookProbeFn = (_c, _t, points) => ({ blocked: points.map(() => null), floorDrop: 1, inside: false, nearCover: 0 })
const body = (x: number, y = 0): LookVec3[] => lookBodyPoints([x, y, 0])

describe('cameraLook3d shot verdict', () => {
  it('a player is his feet and head, aimed at the chest', () => {
    expect(lookBodyPoints([1, 2, 3])).toEqual([[1, 2, 3], [1, 2, 3 + LOOK_BODY_HEIGHT]])
    expect(lookBodyAim([1, 2, 3])).toEqual([1, 2, 3 + LOOK_BODY_HEIGHT * LOOK_CHEST_SHARE])
  })

  it('passes a pose with both subjects in frame and clear; names the subject off screen', () => {
    const cam: LookVec3 = [-1.5, -1, 0.5]
    const aim: LookVec3 = [1.5, 0, 0.4]
    expect(poseVerdict(cam, aim, [body(0), body(3)], VIEW, clearProbe)).toEqual([])
    const r = poseVerdict(cam, aim, [body(0), body(3, 30)], VIEW, clearProbe)
    expect(r.some((x) => x.startsWith('subject 2:') && x.includes('off screen'))).toBe(true)
  })

  it('a blocked sight, a camera inside geometry or near cover fails the pose', () => {
    const cam: LookVec3 = [-3, 0, 0.5]
    const aim: LookVec3 = [0, 0, 0.4]
    const wall: LookProbeFn = (_c, _t, points) => ({ blocked: points.map(() => 1), floorDrop: 1, inside: false, nearCover: 0 })
    expect(poseVerdict(cam, aim, [body(0)], VIEW, wall).some((x) => x.includes('blocked'))).toBe(true)
    const inside: LookProbeFn = (c, t, p) => ({ ...clearProbe(c, t, p), inside: true })
    expect(poseVerdict(cam, aim, [body(0)], VIEW, inside)).toContain('camera inside or against geometry')
    const covered: LookProbeFn = (c, t, p): LookProbe => ({ ...clearProbe(c, t, p), nearCover: LOOK_MAX_COVER + 0.1 })
    expect(poseVerdict(cam, aim, [body(0)], VIEW, covered).length).toBe(1)
    // The ride's form: the probe only.
    expect(poseVerdict(cam, aim, [[[0, 0, 0.4]]], VIEW, clearProbe, { fit: false })).toEqual([])
  })

  it('a shot holds only when every sample passes; the probe sees the lens', () => {
    const lenses: number[] = []
    const probe: LookProbeFn = (c, t, p, vfov) => { if (vfov !== undefined) lenses.push(vfov); return clearProbe(c, t, p) }
    const at = (x: number) => ({ cam: [x - 3, 0, 0.5] as LookVec3, aim: [x, 0, 0.4] as LookVec3, subjects: [body(x)] })
    expect(shotVerdict([at(0), at(0.5), at(1)], VIEW, probe)).toEqual({ at: null, reasons: [] })
    expect(lenses.every((v) => v === VIEW.vfov)).toBe(true)
    const runaway = [at(0), { ...at(1), subjects: [body(1, 20)] }]
    expect(shotVerdict(runaway, VIEW, probe).at).toBe(1)
  })

  it('lookCandidates takes a caller azimuth order, and without one is unchanged', () => {
    const plain = lookCandidates([0, 0, 0], 2, 'side', 0, null)
    expect(lookCandidates([0, 0, 0], 2, 'side', 0, null, undefined, undefined)).toEqual(plain)
    const left = lookCandidates([0, 0, 0], 2, 'side', 0, null, undefined, [-90])
    expect(left[0][1]).toBeLessThan(0)
  })
})
