// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * spreadShots3d.ts — THE SPREAD SHOT IN 3D (family `spread`, the Heatwave): one trigger pull is a
 * fan of energy bolts that fly at a projectile's speed and ricochet once off the scenery.
 *
 * WHAT IS THE GAME'S. The barrel's own numbers, from the weapon tag (`weapons.WeaponShot`, libtool tag
 * 2ac9c2ff and the ranked 5ac6cfb2, the same): six projectiles a shot, each leaving at its own fixed
 * angle off the aim (`directionOffsets`), flying at 40 u/s for 25 u, and 8 u on after a bounce (proj
 * c0ca4bb3). The Heatwave has two barrels, one a spread: the first in a level line (0.45, 1.35 and 2.25
 * degrees to each side), the second in an upright cluster.
 *
 * WHICH BARREL. The film's fire record says it for every shot (`ReplayShot.secondBarrel`), so the fan turns
 * with the mode the player fired in. INFERRED for the Heatwave (the film records no bolt paths; the same
 * bit is measured on the Hydra's two projectiles, and agrees with the Heatwave's recorded mode).
 *
 * INFERRED: an offset's first angle is the yaw and its second the pitch (the first barrel is the level
 * one at rest, as the reticle shows). Both patterns are symmetric, so their signs do not show.
 *
 * THE LOOK is the projectile's own effects, drawn on each bolt (`GameShotEffects.drawSpread`). ESTIMATE,
 * not game data: a bolt ricochets once.
 *
 * A function of the age alone: seeking gives the same picture.
 */
import * as THREE from 'three'

import type { ProjectileFlight } from './shotFlight3d'

/** A barrel that fires a spread: its projectile's flight, bounce and fixed angles. */
export interface SpreadBarrel extends ProjectileFlight {
  bounceRange?: number
  directionOffsets?: readonly (readonly [number, number])[]
}

/** What a bolt's flight needs of the scenery: the first face hit along a ray. */
export type FaceHit = (from: THREE.Vector3, dir: THREE.Vector3, far: number) => { point: THREE.Vector3; normal: THREE.Vector3 } | null

/** One bolt's flight: the polyline from the muzzle, through its ricochet, to its end. */
export interface BoltPath {
  points: THREE.Vector3[]
  /** Distance from the muzzle to each point. */
  at: number[]
  /** The face the flight ends on (its impact); null when it dies out in the air. */
  hit: { point: THREE.Vector3; normal: THREE.Vector3 } | null
}

const UP = new THREE.Vector3(0, 1, 0)

/**
 * spreadDirections: the bolts' directions, `dir` (unit) turned by each offset: its pitch around the aim's
 * right, its yaw around the aim's own up, so the spread stays level with the aim when the shooter looks up
 * or down. Looking straight up or down, the right is the world's X axis.
 */
export function spreadDirections(dir: THREE.Vector3, offsets: readonly (readonly [number, number])[]): THREE.Vector3[] {
  const right = new THREE.Vector3().crossVectors(dir, UP)
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0)
  const up = new THREE.Vector3().crossVectors(right.normalize(), dir).normalize()
  return offsets.map(([yaw, pitch]) => dir.clone().applyAxisAngle(right, pitch).applyAxisAngle(up, yaw))
}

/** boltPath — a bolt's flight from `from` along `dir`: to the first face, one ricochet, then on. */
export function boltPath(from: THREE.Vector3, dir: THREE.Vector3, hitFace: FaceHit, barrel: SpreadBarrel): BoltPath {
  const range = barrel.maxRange, bounceRange = barrel.bounceRange ?? 0
  const first = hitFace(from, dir, range)
  if (!first) {
    const end = from.clone().addScaledVector(dir, range)
    return { points: [from.clone(), end], at: [0, range], hit: null }
  }
  const d1 = from.distanceTo(first.point)
  // The reflection off the face: r = d - 2 (d . n) n.
  const bounce = dir.clone().addScaledVector(first.normal, -2 * dir.dot(first.normal)).normalize()
  // A hair off the face, so the ricochet's ray does not hit the face it leaves.
  const start = first.point.clone().addScaledVector(first.normal, 1e-3)
  const second = hitFace(start, bounce, bounceRange)
  const end = second ? second.point.clone() : first.point.clone().addScaledVector(bounce, bounceRange)
  return { points: [from.clone(), first.point.clone(), end], at: [0, d1, d1 + first.point.distanceTo(end)], hit: second && { point: end, normal: second.normal.clone() } }
}

/**
 * boltAt: the bolt's frame `s` units along its flight (held at its end): its place in `at`, its
 * heading there in `dir` (unit), which turns at the ricochet.
 */
export function boltAt(p: BoltPath, s: number, at: THREE.Vector3, dir: THREE.Vector3): void {
  let i = 1
  while (i < p.points.length - 1 && s > p.at[i]) i++
  const a = p.points[i - 1], b = p.points[i], leg = p.at[i] - p.at[i - 1]
  dir.subVectors(b, a).normalize()
  at.lerpVectors(a, b, leg > 0 ? Math.min(1, Math.max(0, (s - p.at[i - 1]) / leg)) : 1)
}
