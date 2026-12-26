// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * firstPersonKick3d.ts — THE FIRST-PERSON GUN'S KICK, THE GAME'S OWN STEP, per weapon.
 *
 * In FIRST PERSON ONLY, a weapon with a row here no longer takes its recoil family's hand-made
 * response (`recoil3d`): its gun model moves the way the game moves it. Every weapon without a
 * row keeps the family response, and third person keeps it for every weapon. Rows are added as
 * the Library reads each weapon's values.
 *
 * THE GAME'S STEP (the Library, from the game's exe, CONFIRMED). A push `x` along the gun's
 * forward axis, with its speed `v`, both 0 at rest. Each shot subtracts an impulse from `v` (a
 * quick second shot adds to what is left of the first). Each 60 Hz tick, dt = 1/60 s:
 *   v = v - c v dt - k x dt, then x = x + v dt, with c = 2 * ratio * sqrt(k),
 * the damping term clamped so it only brings `v` toward 0, never past it. `x` is added to the
 * forward part of the first-person gun's position: nothing sideways, nothing vertical, no
 * rotation. Values from the weapon tag's "procedural animation fp fire kickback impulse": the
 * impulse (world units a second; a random value between the tag's low and high, mixed hip to
 * zoomed by how far the zoom has gone at the shot), the spring `k` and the damping ratio.
 *
 * UNITS. The impulse is in the game's world units a second, so `x` is in world units. The scene's
 * unit is the game's world unit (`tracks3d.ts`: 1 u = 3.048 m, `toThree` only swaps axes), and
 * the rig root's offset along its +X (`firstPersonRecoil3d.applyRigRecoil`) lands on the camera's
 * depth axis, which the first-person holder never scales (`FirstPersonArms3d.place`: scale
 * (s, s, 1), +X turned onto -Z by `ROTATION_RIG_CAMERA`). So `x` goes on as is, factor 1, and the
 * hand-made first-person gain (`FP_RECOIL_GAIN`) is not applied to it (`Recoil.rig`).
 *
 * A PURE FUNCTION OF THE FRAME, like `recoilAt`: for a frame at film time t, the step runs from
 * the tick of the earliest shot still inside the window, at rest, up to t, each shot's impulse at
 * its own tick (the film's shot time on the 60 Hz grid). No clock: seeking and pausing give the
 * same pose at the same frame. Between two ticks the push is interpolated linearly (INFERRED: how
 * the game draws between its ticks is not read). A shot counts until the step's own envelope has
 * fallen under 1% of the push's deepest point (`window`): about 0.49 s for the SPNKr.
 */
import { clearRecoil, signedHash, type Recoil } from './recoil3d'

/** The game's kick step rate (ticks a second). */
export const KICK_TICKS_PER_SECOND = 60
const DT = 1 / KICK_TICKS_PER_SECOND

/** A weapon's first-person kick, from its tag (see the header). */
export interface FirstPersonKick {
  /** The impulse from the hip, low and high (world units a second, backward). */
  hip: readonly [number, number]
  /** The impulse fully zoomed, low and high (world units a second, backward). */
  zoomed: readonly [number, number]
  /** The kickback spring's `k` (1/s²). */
  stiffness: number
  /** The kickback spring's damping ratio. */
  damping: number
}

/**
 * The first-person kick of each weapon whose tag values are read, by the weapon label's key
 * (`weaponLabels[].key`). Read by the Library but not built yet, their rotation kick not read:
 * BR75 hip 2 to 3, zoomed 1 to 1.6, k 700, ratio 0.8; MA40 hip 0.4 to 1, zoomed 0.1 to 0.4,
 * k 600, ratio 0.8.
 */
export const FIRST_PERSON_KICKS: Readonly<Record<string, FirstPersonKick>> = {
  // M41 SPNKr, weapon tag 71ab0a2c, "procedural animation fp fire kickback impulse". Its rotation
  // kick is a real zero, hip and zoomed: the row has none.
  hinf_m41_spnkr: {
    // Tag 71ab0a2c, kickback impulse from the hip, low and high: 3 world units a second.
    hip: [3, 3],
    // Tag 71ab0a2c, kickback impulse zoomed: 0.
    zoomed: [0, 0],
    // Tag 71ab0a2c, kickback spring k: 200.
    stiffness: 200,
    // Tag 71ab0a2c, kickback damping ratio: 0.7.
    damping: 0.7,
  },
}

/** firstPersonKickOfKey: the first-person kick of a weapon by its label's key, null without a row. */
export function firstPersonKickOfKey(key: string | undefined): FirstPersonKick | null {
  return key !== undefined && Object.prototype.hasOwnProperty.call(FIRST_PERSON_KICKS, key) ? FIRST_PERSON_KICKS[key] : null
}

/** The share of the push's deepest point under which a shot stops counting. */
export const KICK_END_SHARE = 0.01

/** A row's step, ready to run: the damping and spring terms per tick, and the window. */
export interface KickStep {
  /** c dt, clamped to 1 (the damping term never reverses the speed). */
  cdt: number
  /** k dt. */
  kdt: number
  /** The push's deepest point for a unit impulse (world units), and its tick after the shot. */
  peak: number
  peakTick: number
  /** How many ticks after its shot a shot still counts. */
  windowTicks: number
}

/**
 * stepOnce advances (`x`, `v`) by one tick of the game's step, in place in `s`: the damping term
 * clamped so it only brings `v` toward 0, then the spring, then the position.
 */
export function stepOnce(s: { x: number; v: number }, k: KickStep): void {
  s.v -= k.cdt * s.v // cdt <= 1: v moves toward 0, never past it
  s.v -= k.kdt * s.x
  s.x += s.v * DT
}

/**
 * kickStepOf: the step for a spring `stiffness` and damping ratio `damping`, with its window. The
 * window is read from the step's own matrix: per tick (x, v) -> M (x, v), M = [[1 - k dt²,
 * dt (1 - c dt)], [-k dt, 1 - c dt]], det M = 1 - c dt, so with complex eigenvalues (the rows'
 * case) a unit impulse's push is x_n = A r^n sin(n θ), r = sqrt(1 - c dt), cos θ = tr M / (2 r),
 * A = x_1 / (r sin θ). |x_n| <= |A| r^n, which is under 1% of the deepest point from `windowTicks` on.
 */
export function kickStepOf(stiffness: number, damping: number): KickStep {
  const c = 2 * damping * Math.sqrt(stiffness)
  const cdt = Math.min(1, c * DT)
  const kdt = stiffness * DT
  // The deepest point of a unit impulse: run the step until the push turns back.
  const s = { x: 0, v: -1 }
  let peak = 0
  let peakTick = 0
  for (let n = 1; n <= 10 * KICK_TICKS_PER_SECOND; n++) {
    stepOnce(s, { cdt, kdt, peak: 0, peakTick: 0, windowTicks: 0 })
    if (Math.abs(s.x) <= peak) break
    peak = Math.abs(s.x)
    peakTick = n
  }
  const r = Math.sqrt(1 - cdt)
  const cos = (2 - stiffness * DT * DT - cdt) / (2 * r)
  let windowTicks = 10 * KICK_TICKS_PER_SECOND
  if (r > 0 && Math.abs(cos) < 1) {
    const sin = Math.sqrt(1 - cos * cos)
    const a = ((1 - cdt) * DT) / (r * sin) // |x_1| = (1 - c dt) dt for a unit impulse
    windowTicks = Math.max(peakTick + 1, Math.ceil(Math.log((KICK_END_SHARE * peak) / a) / Math.log(r)))
  }
  return { cdt, kdt, peak, peakTick, windowTicks }
}

const STEPS = new WeakMap<FirstPersonKick, KickStep>()

/** kickStepOfRow: a row's step, made once per row. */
export function kickStepOfRow(kick: FirstPersonKick): KickStep {
  let step = STEPS.get(kick)
  if (!step) STEPS.set(kick, (step = kickStepOf(kick.stiffness, kick.damping)))
  return step
}

/** firstPersonKickWindow: how long (s) a shot of the row still counts. */
export function firstPersonKickWindow(kick: FirstPersonKick): number {
  return kickStepOfRow(kick).windowTicks * DT
}

/** shotImpulse: a shot's impulse (world units a second): low to high by the shot's seed, hip to zoomed by the zoom's `amount` (0..1). */
export function shotImpulse(kick: FirstPersonKick, seed: number, amount: number): number {
  const u = (signedHash(seed, 3) + 1) / 2
  const hip = kick.hip[0] + (kick.hip[1] - kick.hip[0]) * u
  const zoomed = kick.zoomed[0] + (kick.zoomed[1] - kick.zoomed[0]) * u
  const z = Math.min(1, Math.max(0, amount))
  return hip + (zoomed - hip) * z
}

// The step's state, rewritten on every call.
const STATE = { x: 0, v: 0 }

/** tickOf: the 60 Hz tick a film frame falls on (a shot's time, ms-rounded, sits on the game's tick grid: INFERRED). */
export function tickOf(frame: number, fps: number): number {
  return Math.round((frame / fps) * KICK_TICKS_PER_SECOND)
}

/**
 * firstPersonKickAt writes into `out` the first-person gun's deviation at frame `frame` for the
 * shooter whose shots are at frames `frames[from..to)` (sorted), with seeds `seeds`, at `fps`
 * frames per second, for row `kick`: only `back` (the push backward, -x), no rotation, flagged
 * `rig` (already the rig's own offset). `zoomAt(shotFrame)` is how far the shooter's zoom had
 * gone at that shot (0 hip, 1 zoomed). Shots on ticks after the frame's are not read, so `to` may
 * run a tick past the frame.
 */
export function firstPersonKickAt(
  shots: { frames: ArrayLike<number>; seeds: ArrayLike<number>; from: number; to: number },
  frame: number,
  fps: number,
  kick: FirstPersonKick,
  zoomAt: (shotFrame: number) => number,
  out: Recoil,
): Recoil {
  clearRecoil(out)
  out.rig = true
  const step = kickStepOfRow(kick)
  const at = (frame / fps) * KICK_TICKS_PER_SECOND
  const n = Math.floor(at)
  const u = at - n
  let i = shots.from
  if (i >= shots.to || tickOf(shots.frames[i], fps) > n) return out
  STATE.x = 0
  STATE.v = 0
  let xn = 0
  for (let m = tickOf(shots.frames[i], fps); m <= n; m++) {
    while (i < shots.to && tickOf(shots.frames[i], fps) === m) {
      STATE.v -= shotImpulse(kick, shots.seeds[i], zoomAt(shots.frames[i]))
      i++
    }
    if (m === n) xn = STATE.x
    stepOnce(STATE, step)
  }
  // STATE.x is the push at tick n + 1: between the two ticks, linear.
  out.back = 0 - (xn + (STATE.x - xn) * u) // `0 -`, never -0: at rest the pose is exactly 0
  return out
}
