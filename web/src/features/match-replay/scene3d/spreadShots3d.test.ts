// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * The spread shot (the Heatwave): bolts at the barrel's own angles around the aim, each flying to the first
 * face and ricocheting once.
 */
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { familyOf } from '../layers/shotEffects'
import { flightForm } from './shots3d'
import {
  boltAt,
  boltPath,
  spreadDirections,
  type FaceHit,
} from './spreadShots3d'

/** The Heatwave's two barrels (libtool tag 2ac9c2ff, its `direction offsets`; proj c0ca4bb3). */
const flight = { initialVelocity: 40, finalVelocity: 0, accelerationRange: [0, 0] as const, maxRange: 25, bounceRange: 8 }
const LEVEL: [number, number][] = [[-0.007854, 0], [-0.023562, 0], [-0.03927, 0], [0.007854, 0], [0.023562, 0], [0.03927, 0]]
const UPRIGHT: [number, number][] = [[0, 0.023562], [0.0061087, 0.0174533], [-0.0061087, 0.0174533], [0, -0.023562], [-0.0061087, -0.0174533], [0.0061087, -0.0174533]]

/** A wall at x = 10 facing -X, and nothing else. */
const wall: FaceHit = (from, dir, far) => {
  if (dir.x <= 0) return null
  const t = (10 - from.x) / dir.x
  if (t < 0 || t > far) return null
  return { point: from.clone().addScaledVector(dir, t), normal: new THREE.Vector3(-1, 0, 0) }
}

describe('the family', () => {
  it('is drawn: the document\'s `spread` is neither plain nor a tracer', () => {
    expect(familyOf('spread')).toBe('spread')
    expect(flightForm('spread')).toBe('spread')
  })
})

describe('spreadDirections: the barrel\'s angles around the aim', () => {
  const spanOf = (dirs: THREE.Vector3[], axis: THREE.Vector3) => {
    const at = dirs.map((d) => Math.asin(d.dot(axis)))
    return Math.max(...at) - Math.min(...at)
  }

  it('the first barrel is a level line, the second an upright one', () => {
    const aim = new THREE.Vector3(1, 0, 0), up = new THREE.Vector3(0, 1, 0), right = new THREE.Vector3(0, 0, 1)
    const level = spreadDirections(aim, LEVEL), upright = spreadDirections(aim, UPRIGHT)
    expect(level).toHaveLength(6)
    expect(spanOf(level, up)).toBeCloseTo(0, 6)
    expect(spanOf(level, right)).toBeCloseTo(2 * 0.03927, 6)
    expect(spanOf(upright, up)).toBeCloseTo(2 * 0.023562, 6)
    expect(spanOf(upright, right)).toBeCloseTo(2 * 0.0061087, 5)
  })

  it('a pitch offset is up, a yaw offset to the left', () => {
    const [d] = spreadDirections(new THREE.Vector3(1, 0, 0), [[0.1, 0.2]])
    expect(d.y).toBeGreaterThan(0)
    expect(d.z).toBeLessThan(0)
  })

  it('stays level with the aim when the shooter looks down', () => {
    const aim = new THREE.Vector3(1, -1, 0).normalize(), up = new THREE.Vector3(1, 1, 0).normalize()
    for (const d of spreadDirections(aim, LEVEL)) {
      expect(d.angleTo(aim)).toBeLessThanOrEqual(0.03927 + 1e-6)
      expect(d.dot(up)).toBeCloseTo(0)
    }
  })
})

describe('boltPath — to the first face, one ricochet', () => {
  it('bounces off the wall it meets and flies on for the ricochet range', () => {
    const p = boltPath(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), wall, flight)
    expect(p.points).toHaveLength(3)
    expect(p.points[1].toArray()).toEqual([10, 1, 0])
    expect(p.points[2].x).toBeCloseTo(10 - flight.bounceRange)
    expect(p.at[2]).toBeCloseTo(10 + flight.bounceRange)
    expect(p.hit).toBeNull()
  })

  it('flies its range and dies out without a face', () => {
    const p = boltPath(new THREE.Vector3(0, 1, 0), new THREE.Vector3(-1, 0, 0), wall, flight)
    expect(p.points).toHaveLength(2)
    expect(p.at[1]).toBe(flight.maxRange)
  })
})

describe('boltAt: the bolt\'s frame along its flight', () => {
  const p = boltPath(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), wall, flight)
  const at = new THREE.Vector3(), dir = new THREE.Vector3()

  it('starts at the muzzle and heads where it flies', () => {
    boltAt(p, 0, at, dir)
    expect(at.toArray()).toEqual([0, 1, 0])
    expect(dir.x).toBeCloseTo(1)
  })

  it('turns at the ricochet, on the face', () => {
    boltAt(p, 10, at, dir)
    expect(at.x).toBeCloseTo(10)
    expect(dir.x).toBeCloseTo(1)
    boltAt(p, 10.5, at, dir)
    expect(at.x).toBeCloseTo(9.5)
    expect(dir.x).toBeCloseTo(-1)
  })

  it('is held at the end of its flight', () => {
    boltAt(p, Infinity, at, dir)
    expect(at.x).toBeCloseTo(2)
    expect(dir.x).toBeCloseTo(-1)
  })
})
