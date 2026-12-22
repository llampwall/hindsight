// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shotFlight3d.ts: how far a shot's projectile has flown at an age, and when it covers a distance.
 *
 * THE GAME'S RULE (infinite-library docs/research/film-projectile-speed.md section 8, HaloInfinite.exe
 * 0x14089b4f9, CONFIRMED on films): the speed goes from the initial to the final velocity linearly in the
 * DISTANCE flown, between the two bounds of the projectile's acceleration range; a final velocity of 0
 * keeps the initial one. The Hydra's missile 003ce73c: 13 wu/s for 3 units, up to 20 at 10.
 */

/** A projectile's flight, as the weapon library writes it (`WeaponShot`, `WeaponBarrel`). */
export interface ProjectileFlight {
  initialVelocity: number
  finalVelocity: number
  /** Distances flown (world units) between which the speed changes; absent before schema 146. */
  accelerationRange?: readonly [number, number]
  maxRange: number
}

/** The ramp of flight `f`: from `v0` at distance `lo` to `v1` at `hi`; one speed when they are equal. */
function rampOf(f: ProjectileFlight): { v0: number; v1: number; lo: number; hi: number } {
  const v0 = f.initialVelocity
  // Without the range (an older library), one speed the whole way.
  const v1 = f.finalVelocity > 0 && f.accelerationRange ? f.finalVelocity : v0
  const [lo, hi] = f.accelerationRange ?? [0, 0]
  return { v0, v1, lo, hi: Math.max(lo, hi) }
}

/** flightSeconds: the projectile's time to cover `length` units. */
export function flightSeconds(f: ProjectileFlight, length: number): number {
  const { v0, v1, lo, hi } = rampOf(f)
  if (v0 === v1 || length <= lo) return length / v0
  let t = lo / v0
  if (hi > lo) {
    // dv/ds = k, so v = v0 e^(k t).
    const k = (v1 - v0) / (hi - lo)
    t += Math.log((v0 + k * (Math.min(length, hi) - lo)) / v0) / k
  }
  return length > hi ? t + (length - hi) / v1 : t
}

/** flightDistance: the distance flown at `age` seconds (`flightSeconds`' inverse); 0 before the shot. */
export function flightDistance(f: ProjectileFlight, age: number): number {
  if (age <= 0) return 0
  const { v0, v1, lo, hi } = rampOf(f)
  if (v0 === v1 || age * v0 <= lo) return age * v0
  const end = flightSeconds(f, hi)
  if (age >= end) return hi + (age - end) * v1
  const k = (v1 - v0) / (hi - lo)
  return lo + (v0 / k) * (Math.exp(k * (age - lo / v0)) - 1)
}
