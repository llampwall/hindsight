// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { projectPose, type LookProbe, type LookVec3 } from './cameraLook3d'
import { cutHeight, handVerdict, LOOK_CUT_CLEARANCE, unprovenWhy } from './lookPose3d'

const VIEW = { width: 1600, height: 900, vfov: 60, aspect: 16 / 9 }
const POINTS: LookVec3[] = [[0, 0, 0], [0, 0, 0.7]]
const probe = (blocked: (number | null)[]) => (): LookProbe => ({ blocked, floorDrop: 1, inside: false, nearCover: 0 })

describe('cutHeight', () => {
  it('is just over the highest point, null without points', () => {
    expect(cutHeight(POINTS)).toBeCloseTo(0.7 + LOOK_CUT_CLEARANCE)
    expect(cutHeight([])).toBeNull()
  })
})

describe('handVerdict', () => {
  const at = (position: LookVec3, blocked: (number | null)[]) => handVerdict({ position, target: [0, 0, 0.35] }, 12, { points: POINTS, heading: null }, probe(blocked),
    (p) => ({ ...VIEW, points: projectPose(position, [0, 0, 0.35], p, VIEW.vfov, VIEW.aspect, VIEW.width, VIEW.height) }))

  it('measures the asked pose, never another', () => {
    const v = at([2, 0, 0.5], [null, null])
    expect(v.camera.position).toEqual([2, 0, 0.5])
    expect(v.sight).toEqual({ clear: true, open: 2, of: 2 })
    expect(v.screen.inFrustum).toBe(true)
    expect(v.screen.fraction).toBeGreaterThan(0.15)
  })

  it('reports a blocked sight with its distance', () => {
    expect(at([0, 1, 26], [3.5, null]).sight).toEqual({ clear: false, blockedBy: 3.5, open: 1, of: 2 })
  })
})

describe('unprovenWhy', () => {
  const proof = { position: [1, 2, 3] as LookVec3, target: [0, 0, 0] as LookVec3, frame: 100 }
  it('holds for the same camera at the same frame', () => {
    expect(unprovenWhy(proof, { ...proof, position: [1.001, 2, 3] })).toBeNull()
  })
  it('ends when the camera or the film moves, and is absent before any look', () => {
    expect(unprovenWhy(proof, { ...proof, position: [1, 2, 26] })).toMatch(/camera has moved/)
    expect(unprovenWhy(proof, { ...proof, target: [1, 0, 0] })).toMatch(/camera has moved/)
    expect(unprovenWhy(proof, { ...proof, frame: 101 })).toMatch(/film has moved/)
    expect(unprovenWhy(null, proof)).toMatch(/no look/)
  })
})
