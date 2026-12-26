// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * firstPersonKick3d.test.ts — the SPNKr's first-person gun kick is the game's step (the Library,
 * from the game's exe) with its tag's values (71ab0a2c, "procedural animation fp fire kickback
 * impulse": hip 3 world units a second, zoomed 0, k 200, ratio 0.7): a push back along the barrel
 * only, none zoomed, the Library's own numbers tick by tick.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'

import type { ShotFxEntry } from '../model/shotFx'
import {
  FIRST_PERSON_KICKS,
  KICK_END_SHARE,
  KICK_TICKS_PER_SECOND,
  firstPersonKickAt,
  firstPersonKickOfKey,
  firstPersonKickWindow,
  kickStepOfRow,
  shotImpulse,
  stepOnce,
} from './firstPersonKick3d'
import { FP_RECOIL_GAIN, applyRigRecoil } from './firstPersonRecoil3d'
import { newRecoil } from './recoil3d'
import { ShooterRecoil } from './recoilShots3d'

const FPS = 60 // a document at the game's tick rate: one frame per tick
const SPNKR = FIRST_PERSON_KICKS.hinf_m41_spnkr
const HIP = () => 0
const ZOOMED = () => 1
const SHOT = 100

/** The Library's x for one hip shot, ticks 1 to 12 after it (world units, three decimals). */
const LIBRARY_X = [-0.034, -0.054, -0.065, -0.068, -0.067, -0.062, -0.056, -0.048, -0.041, -0.033, -0.026, -0.02]

/** The kick at frame `frame` for shots at `frames` (seed 7 each), the zoom's amount at every shot from `zoom`. */
function kickAt(frames: number[], frame: number, zoom: (f: number) => number = HIP) {
  return firstPersonKickAt({ frames, seeds: frames.map(() => 7), from: 0, to: frames.length }, frame, FPS, SPNKR, zoom, newRecoil())
}

describe('the SPNKr row', () => {
  it('carries the tag\'s values', () => {
    expect(firstPersonKickOfKey('hinf_m41_spnkr')).toBe(SPNKR)
    expect(SPNKR.hip).toEqual([3, 3])
    expect(SPNKR.zoomed).toEqual([0, 0])
    expect(SPNKR.stiffness).toBe(200)
    expect(SPNKR.damping).toBe(0.7)
  })

  it('a weapon without a row has none', () => {
    expect(firstPersonKickOfKey('hinf_br75')).toBeNull()
    expect(firstPersonKickOfKey(undefined)).toBeNull()
    expect(firstPersonKickOfKey('toString')).toBeNull()
  })

  it('a shot\'s impulse: 3 from the hip whatever the seed, 0 zoomed, mixed by the zoom\'s amount', () => {
    for (const seed of [1, 7, 12345]) {
      expect(shotImpulse(SPNKR, seed, 0)).toBe(3)
      expect(shotImpulse(SPNKR, seed, 1)).toBe(0)
      expect(shotImpulse(SPNKR, seed, 0.25)).toBeCloseTo(2.25, 12)
    }
  })
})

describe('the game\'s step', () => {
  it('gives the Library\'s x for one hip shot, ticks 1 to 12', () => {
    for (let m = 1; m <= 12; m++) {
      // back = -x; the Library's values are rounded to three decimals.
      expect(Math.abs(-kickAt([SHOT], SHOT + m).back - LIBRARY_X[m - 1])).toBeLessThanOrEqual(0.0005 + 1e-9)
    }
  })

  it('is deepest at tick 4 (0.067 s), 0.0685 world units back', () => {
    const step = kickStepOfRow(SPNKR)
    expect(step.peakTick).toBe(4)
    expect(3 * step.peak).toBeCloseTo(0.0685, 4)
    expect(kickAt([SHOT], SHOT + 4).back).toBeCloseTo(0.0685, 4)
    for (let m = 0; m <= 60; m++) expect(kickAt([SHOT], SHOT + m).back).toBeLessThanOrEqual(kickAt([SHOT], SHOT + 4).back)
  })

  it('is within 5% of rest by 0.28 s', () => {
    const deepest = kickAt([SHOT], SHOT + 4).back
    for (let m = Math.ceil(0.28 * KICK_TICKS_PER_SECOND); m <= 120; m++) {
      expect(Math.abs(kickAt([SHOT], SHOT + m).back)).toBeLessThan(0.05 * deepest)
    }
  })

  it('stays under 1% of the deepest point from the window on, and the window is about 0.5 s', () => {
    const step = kickStepOfRow(SPNKR)
    const window = firstPersonKickWindow(SPNKR)
    expect(window).toBeGreaterThan(0.4)
    expect(window).toBeLessThan(0.6)
    // The step run on, never cut: from the window on, under 1% for good.
    const s = { x: 0, v: -1 }
    for (let m = 1; m <= 600; m++) {
      stepOnce(s, step)
      if (m >= step.windowTicks) expect(Math.abs(s.x)).toBeLessThan(KICK_END_SHARE * step.peak)
    }
  })

  it('is at rest at and before the shot\'s tick', () => {
    expect(kickAt([SHOT], SHOT - 1).back).toBe(0)
    expect(kickAt([SHOT], SHOT).back).toBe(0)
  })

  it('a quick second shot adds to what is left of the first', () => {
    const second = SHOT + 3
    const both = kickAt([SHOT, second], second + 2).back
    expect(both).toBeGreaterThan(kickAt([SHOT], second + 2).back)
    expect(both).toBeGreaterThan(kickAt([second], second + 2).back)
  })

  it('is linear between two ticks', () => {
    const a = kickAt([SHOT], SHOT + 2).back
    const b = kickAt([SHOT], SHOT + 3).back
    expect(kickAt([SHOT], SHOT + 2.25).back).toBeCloseTo(a + (b - a) * 0.25, 12)
  })
})

describe('firstPersonKickAt', () => {
  it('pushes only back along the barrel: no rotation, flagged as the rig\'s own offset', () => {
    for (let f = SHOT; f < SHOT + 40; f += 0.5) {
      const r = kickAt([SHOT], f)
      expect(r.pitch).toBe(0)
      expect(r.yaw).toBe(0)
      expect(r.roll).toBe(0)
      expect(r.rig).toBe(true)
    }
  })

  it('does not push for a shot fired zoomed', () => {
    for (let f = SHOT; f < SHOT + 40; f += 0.5) expect(kickAt([SHOT], f, ZOOMED).back).toBe(0)
    // Zoomed at the first shot, from the hip at the second: only the hip shot pushes.
    const second = SHOT + 10
    expect(kickAt([SHOT, second], second + 4, (f) => (f === SHOT ? 1 : 0)).back).toBeCloseTo(kickAt([second], second + 4).back, 12)
  })

  it('puts the rig back along the barrel by x itself, in world units, without the first-person gain', () => {
    const k = kickAt([SHOT], SHOT + 4)
    const root = new THREE.Object3D()
    applyRigRecoil(root, k, new THREE.Vector3(0.1, -0.05, 0.02))
    expect(root.quaternion.equals(new THREE.Quaternion())).toBe(true)
    expect(root.position.x).toBeCloseTo(-k.back, 12)
    expect(root.position.y).toBeCloseTo(0, 12)
    expect(root.position.z).toBeCloseTo(0, 12)
    // A family recoil still takes the gain.
    applyRigRecoil(root, { ...newRecoil(), back: 0.01 }, new THREE.Vector3())
    expect(root.position.x).toBeCloseTo(-0.01 * FP_RECOIL_GAIN, 12)
  })
})

describe('ShooterRecoil.firstPersonAt', () => {
  const entry = (slot: number, frame: number): ShotFxEntry =>
    ({ frame, time: frame, slot, x: 0, y: 0, h: 0, fam: 'ballistic', tint: 'kinetic', seed: 7, vehicleShot: null }) as ShotFxEntry
  const shots = [entry(3, 100), entry(3, 160)]
  const doc = { weaponLabels: { rl: { key: 'hinf_m41_spnkr' }, br: { key: 'hinf_br75' } } }
  const recoil = new ShooterRecoil(doc as never, () => ({ shotFx: shots, framesPerSecond: FPS }))

  it('reads the SPNKr\'s row; a weapon without a row gets null (the family recoil, as before)', () => {
    expect(recoil.firstPersonAt(3, 104, 'rl', HIP, newRecoil())?.back).toBeCloseTo(0.0685, 4)
    expect(recoil.firstPersonAt(3, 104, 'br', HIP, newRecoil())).toBeNull()
  })

  it('gives the same pose at the same frame after a seek', () => {
    const at = (f: number) => ({ ...recoil.firstPersonAt(3, f, 'rl', HIP, newRecoil()) })
    const first = at(104.5)
    at(165) // forward past the second shot
    at(20) // back before both
    expect(at(104.5)).toEqual(first)
    expect(first.back).toBeGreaterThan(0)
  })

  it('a shot past the window no longer counts', () => {
    const late = 100 + Math.ceil(firstPersonKickWindow(SPNKR) * FPS) + 1
    expect(recoil.firstPersonAt(3, late, 'rl', HIP, newRecoil())?.back).toBe(0)
  })
})
