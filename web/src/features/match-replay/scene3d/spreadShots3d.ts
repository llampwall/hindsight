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
 * ESTIMATES OF THE LOOK, not game data: the glowing trail (its length, its pieces) and the one ricochet.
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
  /** Whether the flight ends on the scenery (an impact spark) rather than dying out. */
  hit: boolean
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
    return { points: [from.clone(), end], at: [0, range], hit: false }
  }
  const d1 = from.distanceTo(first.point)
  // The reflection off the face: r = d - 2 (d . n) n.
  const bounce = dir.clone().addScaledVector(first.normal, -2 * dir.dot(first.normal)).normalize()
  // A hair off the face, so the ricochet's ray does not hit the face it leaves.
  const start = first.point.clone().addScaledVector(first.normal, 1e-3)
  const second = hitFace(start, bounce, bounceRange)
  const end = second ? second.point.clone() : first.point.clone().addScaledVector(bounce, bounceRange)
  return { points: [from.clone(), first.point.clone(), end], at: [0, d1, d1 + first.point.distanceTo(end)], hit: second !== null }
}

/** pointAt — the point at distance `s` along the bolt's polyline (clamped to its ends). */
function pointAt(p: BoltPath, s: number, out: THREE.Vector3): THREE.Vector3 {
  const last = p.points.length - 1
  if (s <= 0) return out.copy(p.points[0])
  for (let i = 1; i <= last; i++) {
    if (s <= p.at[i]) {
      const leg = p.at[i] - p.at[i - 1]
      return out.lerpVectors(p.points[i - 1], p.points[i], leg > 0 ? (s - p.at[i - 1]) / leg : 1)
    }
  }
  return out.copy(p.points[last])
}

/** The leg a distance falls on (its index of end point). */
function legOf(p: BoltPath, s: number): number {
  for (let i = 1; i < p.points.length; i++) if (s <= p.at[i]) return i
  return p.points.length - 1
}

/** Length of a bolt's glowing trail, u (~4.5 m). ESTIMATE: long enough for the fan to read on screen. */
export const SPREAD_TRAIL = 1.5
/** Pieces of the trail, each dimmer than the one ahead of it. */
export const SPREAD_TRAIL_PIECES = 5

/**
 * boltTrail — the bolt's glowing trail `age` seconds after the pull at `speed` (the barrel's one speed:
 * its projectile keeps its initial velocity): `SPREAD_TRAIL_PIECES` pieces
 * along the flight (bending at the ricochet), from the head backwards, each handed to `visit` with
 * its brightness (1 at the head, falling linearly toward the tail). Once the head reaches the end
 * of the flight, the trail drains into it. False before the pull and once the trail has drained.
 */
export function boltTrail(
  p: BoltPath,
  age: number,
  visit: (tail: THREE.Vector3, head: THREE.Vector3, brightness: number) => void,
  speed: number,
): boolean {
  const total = p.at[p.at.length - 1]
  const s = age * speed
  if (age < 0 || s - SPREAD_TRAIL >= total) return false
  const piece = SPREAD_TRAIL / SPREAD_TRAIL_PIECES
  for (let i = 0; i < SPREAD_TRAIL_PIECES; i++) {
    const front = Math.min(s - i * piece, total)
    const back = Math.max(0, Math.min(s - (i + 1) * piece, total))
    if (front <= back) continue
    // A piece across the ricochet is cut at it, so the trail bends with the flight.
    const k = 1 - i / SPREAD_TRAIL_PIECES
    let hi = front
    while (hi > back) {
      const lo = Math.max(back, p.at[legOf(p, hi) - 1])
      pointAt(p, hi, trailHead)
      pointAt(p, lo, trailTail)
      visit(trailTail, trailHead, k)
      if (lo <= 0) break
      hi = lo - 1e-9
      if (hi - back < 1e-6) break
    }
  }
  return true
}

const trailHead = new THREE.Vector3()
const trailTail = new THREE.Vector3()

/** boltEndAge — the age (s) at which the bolt reaches the end of its flight. */
export function boltEndAge(p: BoltPath, speed: number): number {
  return p.at[p.at.length - 1] / speed
}
