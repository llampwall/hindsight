// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * firstPersonKick3d.test.ts — the SPNKr's first-person gun kick follows its tag (71ab0a2c,
 * "procedural animation fp fire kickback impulse": hip 3, zoomed 0, spring 200, damping 0.7):
 * a push back along the barrel only, none while zoomed, the spring's impulse response in time.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'

import type { ShotFxEntry } from '../model/shotFx'
import {
  FIRST_PERSON_KICKS,
  firstPersonKickAt,
  firstPersonKickOfKey,
  firstPersonKickWindow,
  KICK_END_SHARE,
  springResponse,
  springShapeOf,
} from './firstPersonKick3d'
import { applyRigRecoil } from './firstPersonRecoil3d'
import { RECOIL_PROFILES, newRecoil, recoilKindOfKey } from './recoil3d'
import { ShooterRecoil } from './recoilShots3d'

const FPS = 60
const SPNKR = FIRST_PERSON_KICKS.hinf_m41_spnkr
const SHAPE = springShapeOf(200, 0.7)
const HIP = () => false
const ZOOMED = () => true

/** The kick at frame `frame` for shots at `frames`, zoomed or not at every shot. */
function kickAt(frames: number[], frame: number, zoomed: (f: number) => boolean = HIP) {
  return firstPersonKickAt({ frames, from: 0, to: frames.length }, frame, FPS, SPNKR, zoomed, newRecoil())
}

describe('the SPNKr row', () => {
  it('is the tag\'s spring, its zoomed push is zero, its hip distance the one it had before the table', () => {
    expect(firstPersonKickOfKey('hinf_m41_spnkr')).toBe(SPNKR)
    expect(SPNKR.stiffness).toBe(200)
    expect(SPNKR.damping).toBe(0.7)
    expect(SPNKR.zoomedBack).toBe(0)
    // HAND-MADE until the Library reads the impulse's unit: the SPNKr's family distance, unchanged.
    expect(recoilKindOfKey('hinf_m41_spnkr')).toBe('heavy')
    expect(SPNKR.hipBack).toBe(RECOIL_PROFILES.heavy.kick)
  })

  it('a weapon without a row has none', () => {
    expect(firstPersonKickOfKey('hinf_br75')).toBeNull()
    expect(firstPersonKickOfKey(undefined)).toBeNull()
    expect(firstPersonKickOfKey('toString')).toBeNull()
  })

  it('every row is an underdamped spring', () => {
    for (const row of Object.values(FIRST_PERSON_KICKS)) {
      expect(row.damping).toBeGreaterThan(0)
      expect(row.damping).toBeLessThan(1)
      expect(row.stiffness).toBeGreaterThan(0)
    }
  })
})

describe('the spring\'s impulse response', () => {
  it('peaks at 1 about 0.079 s after the shot', () => {
    expect(SHAPE.peakAge).toBeCloseTo(0.0788, 3)
    expect(springResponse(SHAPE.peakAge, SHAPE)).toBeCloseTo(1, 12)
    // The sampled maximum sits at the peak age: nothing higher anywhere in the window.
    let best = 0
    let bestAge = 0
    for (let age = 0; age < SHAPE.window; age += 0.0001) {
      const r = springResponse(age, SHAPE)
      if (r > best) { best = r; bestAge = age }
    }
    expect(best).toBeLessThanOrEqual(1 + 1e-12)
    expect(bestAge).toBeCloseTo(0.079, 3)
  })

  it('is zero at and before the shot', () => {
    expect(springResponse(0, SHAPE)).toBe(0)
    expect(springResponse(-0.01, SHAPE)).toBe(0)
  })

  it('stays under 1% of its peak from the window\'s end on, and the window ends there', () => {
    for (let age = SHAPE.window; age < SHAPE.window + 2; age += 0.001) {
      expect(Math.abs(springResponse(age, SHAPE))).toBeLessThan(KICK_END_SHARE)
    }
    // Before the end the envelope is still at or above 1%: the window is not longer than it needs.
    const envelope = (t: number) => Math.exp(-SHAPE.a * t) / SHAPE.peak
    expect(envelope(SHAPE.window)).toBeCloseTo(KICK_END_SHARE, 12)
    expect(envelope(SHAPE.window - 0.01)).toBeGreaterThan(KICK_END_SHARE)
    expect(firstPersonKickWindow(SPNKR)).toBe(SHAPE.window)
  })
})

describe('firstPersonKickAt', () => {
  const shot = 100
  const peakFrame = shot + SHAPE.peakAge * FPS

  it('pushes straight back from the hip, the row\'s distance at the peak, with no rotation', () => {
    const k = kickAt([shot], peakFrame)
    expect(k.back).toBeCloseTo(SPNKR.hipBack, 12)
    for (let f = shot; f < shot + SHAPE.window * FPS + 5; f += 0.5) {
      const r = kickAt([shot], f)
      expect(r.pitch).toBe(0)
      expect(r.yaw).toBe(0)
      expect(r.roll).toBe(0)
    }
  })

  it('does not push for a shot fired zoomed', () => {
    for (let f = shot; f < shot + SHAPE.window * FPS + 5; f += 0.5) {
      expect(kickAt([shot], f, ZOOMED)).toEqual({ back: 0, pitch: 0, yaw: 0, roll: 0 })
    }
    // Zoomed at one shot, from the hip at the next, the first still inside its window: only the hip shot pushes.
    const second = shot + 20
    expect(20 / FPS + SHAPE.peakAge).toBeLessThan(SHAPE.window)
    const mixed = kickAt([shot, second], second + SHAPE.peakAge * FPS, (f) => f === shot)
    expect(mixed.back).toBeCloseTo(SPNKR.hipBack, 12)
  })

  it('is at rest before the shot and once the window has passed', () => {
    expect(kickAt([shot], shot - 1).back).toBe(0)
    expect(kickAt([shot], shot + SHAPE.window * FPS + 0.01).back).toBe(0)
  })

  it('puts the rig back only along the barrel: the root never turns', () => {
    const root = new THREE.Object3D()
    applyRigRecoil(root, kickAt([shot], peakFrame), new THREE.Vector3(0.1, -0.05, 0.02))
    expect(root.quaternion.equals(new THREE.Quaternion())).toBe(true)
    expect(root.position.x).toBeLessThan(0)
    expect(root.position.y).toBeCloseTo(0, 12)
    expect(root.position.z).toBeCloseTo(0, 12)
  })
})

describe('ShooterRecoil.firstPersonAt', () => {
  const entry = (slot: number, frame: number): ShotFxEntry =>
    ({ frame, time: frame, slot, x: 0, y: 0, h: 0, fam: 'ballistic', tint: 'kinetic', seed: 7, vehicleShot: null }) as ShotFxEntry
  const shots = [entry(3, 100), entry(3, 160)]
  const doc = { weaponLabels: { rl: { key: 'hinf_m41_spnkr' }, br: { key: 'hinf_br75' } } }
  const recoil = new ShooterRecoil(doc as never, () => ({ shotFx: shots, framesPerSecond: FPS }))

  it('reads the SPNKr\'s row; a weapon without a row gets null (the family recoil, as before)', () => {
    const out = recoil.firstPersonAt(3, 100 + SHAPE.peakAge * FPS, 'rl', HIP, newRecoil())
    expect(out?.back).toBeCloseTo(SPNKR.hipBack, 12)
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
})
