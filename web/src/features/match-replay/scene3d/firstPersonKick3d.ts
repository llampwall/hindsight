// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * firstPersonKick3d.ts — THE FIRST-PERSON GUN'S KICK READ FROM THE WEAPON TAG, per weapon.
 *
 * In FIRST PERSON ONLY, a weapon with a row here no longer takes its recoil family's hand-made
 * response (`recoil3d`): its gun model moves the way its tag's procedural animation says. Every
 * weapon without a row keeps the family response, and third person keeps it for every weapon.
 * Rows are added as the Library reads each weapon's values.
 *
 * What a row carries, from the tag field "procedural animation fp fire kickback impulse": a push
 * straight back along the barrel (the rig's -X, `firstPersonRecoil3d`), with the time shape of
 * the impulse response of a damped spring of stiffness `stiffness` on unit mass and damping ratio
 * `damping`: e^(-z w0 t) sin(wd t), w0 = sqrt(stiffness), z = damping, wd = w0 sqrt(1 - z²),
 * normalised so its peak is 1 (`springShapeOf`). The push's direction straight back is INFERRED
 * from the field's name (the Library has not settled it). The push is `hipBack` for a shot fired
 * from the hip and `zoomedBack` for one fired zoomed (the viewer's level rule at the shot,
 * `ActionScene3d.firstPersonRecoil`). A row has no rotation: the SPNKr's tag has no rotation kick,
 * hip or zoomed (a real zero); a weapon whose tag has one gets the field when it is read.
 *
 * Like `recoilAt`, the pose is a pure function of the frame: a sum over the shooter's recent
 * shots by their age, no clock, so seeking and pausing give the same pose at the same frame. Each
 * shot counts until the response's envelope has fallen under 1% of its peak (`window`); after
 * that the response stays under 1% for good.
 */
import { RECOIL_PROFILES, clearRecoil, type Recoil } from './recoil3d'

/** A weapon's first-person kick, from its tag (see the header). */
export interface FirstPersonKick {
  /** The push back along the barrel at the response's peak for a shot fired from the hip (u; 1 u ~ 3 m). */
  hipBack: number
  /** The same for a shot fired zoomed (u). */
  zoomedBack: number
  /** The kickback spring's stiffness, on unit mass (1/s²). */
  stiffness: number
  /** The kickback spring's damping ratio (under 1: the response swings once past rest and settles). */
  damping: number
}

/** The first-person kick of each weapon whose tag values are read, by the weapon label's key (`weaponLabels[].key`). */
export const FIRST_PERSON_KICKS: Readonly<Record<string, FirstPersonKick>> = {
  // M41 SPNKr, weapon tag 71ab0a2c.
  hinf_m41_spnkr: {
    // HAND-MADE, the one number here that is not the tag's: the tag's "procedural animation fp fire
    // kickback impulse" is 3 from the hip, but the impulse's unit is OPEN in the Library, so no
    // distance follows from it. This is the distance the SPNKr had before this table (its recoil
    // family's, `RECOIL_PROFILES.heavy.kick`), kept until the Library reads the unit (docs/TODO.md).
    hipBack: RECOIL_PROFILES.heavy.kick,
    // Tag 71ab0a2c, "procedural animation fp fire kickback impulse", zoomed: 0. No push, whatever the unit.
    zoomedBack: 0,
    // Tag 71ab0a2c, "procedural animation fp fire kickback impulse", spring: 200.
    stiffness: 200,
    // Tag 71ab0a2c, "procedural animation fp fire kickback impulse", damping ratio: 0.7.
    damping: 0.7,
  },
}

/** firstPersonKickOfKey: the first-person kick of a weapon by its label's key, null without a row. */
export function firstPersonKickOfKey(key: string | undefined): FirstPersonKick | null {
  return key !== undefined && Object.prototype.hasOwnProperty.call(FIRST_PERSON_KICKS, key) ? FIRST_PERSON_KICKS[key] : null
}

/** A spring's impulse response, ready to read: decay `a` (1/s), damped frequency `wd` (rad/s), peak age and value, window (s). */
export interface SpringShape {
  a: number
  wd: number
  /** The age (s) of the response's peak: atan2(wd, a) / wd. */
  peakAge: number
  /** The raw response's value at its peak, which normalises it to 1. */
  peak: number
  /** The age (s) from which the response's envelope e^(-a t) stays under 1% of the peak. */
  window: number
}

/** The share of the peak under which a shot stops counting. */
export const KICK_END_SHARE = 0.01

/** springShapeOf: the impulse response of a damped spring (`stiffness` on unit mass, damping ratio `damping` under 1). */
export function springShapeOf(stiffness: number, damping: number): SpringShape {
  const w0 = Math.sqrt(stiffness)
  const a = damping * w0
  const wd = w0 * Math.sqrt(1 - damping * damping)
  // The derivative of e^(-a t) sin(wd t) is zero where tan(wd t) = wd / a.
  const peakAge = Math.atan2(wd, a) / wd
  const peak = Math.exp(-a * peakAge) * Math.sin(wd * peakAge)
  // |e^(-a t) sin(wd t)| <= e^(-a t): under KICK_END_SHARE * peak for every t past this one.
  const window = Math.log(1 / (KICK_END_SHARE * peak)) / a
  return { a, wd, peakAge, peak, window }
}

/** springResponse: the normalised response `age` seconds after the impulse (1 at the peak), 0 before it and from the window on. */
export function springResponse(age: number, shape: SpringShape): number {
  if (age <= 0 || age >= shape.window) return 0
  return (Math.exp(-shape.a * age) * Math.sin(shape.wd * age)) / shape.peak
}

const SHAPES = new WeakMap<FirstPersonKick, SpringShape>()

/** kickShapeOf: a row's spring shape, made once per row. */
export function kickShapeOf(kick: FirstPersonKick): SpringShape {
  let shape = SHAPES.get(kick)
  if (!shape) SHAPES.set(kick, (shape = springShapeOf(kick.stiffness, kick.damping)))
  return shape
}

/** firstPersonKickWindow: how long (s) a shot of the row still counts. */
export function firstPersonKickWindow(kick: FirstPersonKick): number {
  return kickShapeOf(kick).window
}

/**
 * firstPersonKickAt writes into `out` the first-person gun's deviation at frame `frame` for the
 * shooter whose shots are at frames `frames[from..to)`, at `fps` frames per second, for row
 * `kick`: only `back`, no rotation. `zoomedAt(shotFrame)` says whether the shooter was zoomed at
 * that shot.
 */
export function firstPersonKickAt(
  shots: { frames: ArrayLike<number>; from: number; to: number },
  frame: number,
  fps: number,
  kick: FirstPersonKick,
  zoomedAt: (shotFrame: number) => boolean,
  out: Recoil,
): Recoil {
  const shape = kickShapeOf(kick)
  let back = 0
  for (let i = shots.from; i < shots.to; i++) {
    const s = springResponse((frame - shots.frames[i]) / fps, shape)
    if (s === 0) continue
    const push = zoomedAt(shots.frames[i]) ? kick.zoomedBack : kick.hipBack
    back += s * push
  }
  clearRecoil(out)
  out.back = back
  return out
}
