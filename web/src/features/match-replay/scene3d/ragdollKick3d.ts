// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * ragdollKick3d.ts — WHAT PUSHES THE BODY AT DEATH: the starting velocity of each ragdoll
 * particle, drawn from the kill's source (`fall3d.fallKindOf`) and what the film says around it.
 *
 * - bullet: a modest push along the shot (from the killer toward the chest), carried by the torso;
 * - headshot: the same, stronger, carried by the head;
 * - melee: a strong horizontal shove from the killer, slightly lifted;
 * - explosion: the game's own radius push (death program `bdpd 6ae4a160`, see `addBlast`), each
 *   particle its own share, the nearest full and the farthest none: the body spins;
 * - splatter: the vehicle's velocity, lifted, stronger at the legs;
 * - with no killer (a fall, a suicide): nothing but the inherited velocity.
 * The victim also keeps their running velocity (capped). A small twist drawn from a stable seed
 * (the death) breaks the symmetry: same death, same twist.
 *
 * The explosion follows the game's decoded rule; the other intensities are still tuned by eye
 * toward Halo's own feel. Velocities in u/s (1 u = 3.048 m, the game's world unit, the same unit
 * the death program's speeds and radius are stored in).
 */
import type { FallKind } from './fall3d'
import { P, PARTICLES } from './ragdollBody3d'

export type KickKind = FallKind | 'none'
export type Vec3 = readonly [number, number, number]

export const SHOT_PUSH = 0.9
export const HEADSHOT_PUSH = 1.6
export const MELEE_PUSH = 2.6
export const MELEE_LIFT = 0.7
/**
 * Explosion: the record a Frag (`jpt! da3b5ba4`) or Spike (`jpt! ee2d686d`) detonation kill draws,
 * `bdpd 6ae4a160` group 2 (selector 4, explosion), its unnamed fallback entry, phase 0. Hindsight
 * loads no death program, so the record's values are named here (Library `death-ragdoll.md` 5.1,
 * 5.5, 5.7). Kind 0, the radius push (`0x140bc8d18`).
 */
/** record+0x0c, scale: the push's speed (u/s) before the curve and the falloff. */
export const BLAST_SCALE = 5
/** record+0x10, adjust z: added to the hit direction's up component, then renormalized. */
export const BLAST_ADJUST_UP = 0.75
/** record+0x4c, explosion radius (u): a body this far or farther from the hit point gets no push. */
export const BLAST_RADIUS = 3
/** record+0x50, the explosion-default push curve: 1 up to x = BREAK, then A - B x. */
export const BLAST_CURVE_BREAK = 0.7239
export const BLAST_CURVE_A = 1.9589
export const BLAST_CURVE_B = 1.3248
/** The ragdoll velocity writers clamp every speed to this (u/s), `0x1408e3e94`. */
export const RAGDOLL_SPEED_MAX = 100
/** Splatter: share of the vehicle's velocity, lift (u/s), fallback speed with no vehicle read. */
export const SPLATTER_SHARE = 1
export const SPLATTER_LIFT = 1.2
export const SPLATTER_FALLBACK = 3.5
/** The victim's inherited velocity, at most (u/s). */
export const INHERIT_MAX = 3
/**
 * The inherited velocity's upward share, at most (u/s): a player climbing a ledge or a step is
 * carried by their animation, not thrown; without this cap the body flies off.
 */
export const INHERIT_UP_MAX = 1.2
/** The starting twist (u/s): opposite between a shoulder and the hip across from it. */
export const SPIN = 0.25

export interface KickInput {
  kind: KickKind
  /** The victim's velocity at death (three.js axes, u/s). */
  velocity: Vec3
  /** The killer's eye (three.js axes), null when it is not read. */
  from: Vec3 | null
  /** The impulse's horizontal unit direction (from killer to victim, otherwise toward their back). */
  dir: Vec3
  /** The detonation point (three.js axes), null with no explosion read near the death. */
  blast: Vec3 | null
  /** The splatter's vehicle velocity (three.js axes, u/s), null with no vehicle read. */
  vehicle: Vec3 | null
  /** The twist's seed. */
  seed: number
}

/** A push's shares per particle, by name (everything else: `rest`). */
type Shares = Partial<Record<string, number>> & { rest: number }
const SHOT_SHARES: Shares = { chest: 1, sternum: 1, neck: 0.7, pelvis: 0.4, belly: 0.4, rest: 0.2 }
const HEAD_SHARES: Shares = { head: 1, face: 1, neck: 0.6, chest: 0.25, sternum: 0.25, rest: 0.1 }
const MELEE_SHARES: Shares = { pelvis: 1, chest: 1, belly: 1, sternum: 1, neck: 0.9, head: 0.9, face: 0.9, rest: 0.75 }
const SPLATTER_SHARES: Shares = { lKnee: 1.15, rKnee: 1.15, lAnkle: 1.15, rAnkle: 1.15, lToe: 1.15, rToe: 1.15, head: 0.85, face: 0.85, rest: 1 }
const SHARE = (s: Shares) => Float64Array.from(PARTICLES, (p) => s[p.name] ?? s.rest)

/**
 * kickVelocities: the starting velocity (u/s, 3 per particle) of the particles at positions `x`
 * (three.js axes, the death pose's own).
 */
export function kickVelocities(k: KickInput, x: Float64Array): Float64Array {
  const n = PARTICLES.length
  const v = new Float64Array(3 * n)
  const inherit = clampLength([k.velocity[0], Math.min(k.velocity[1], INHERIT_UP_MAX), k.velocity[2]], INHERIT_MAX)
  for (let i = 0; i < n; i++) v.set(inherit, 3 * i)
  switch (k.kind) {
    case 'shot':
      addAlong(v, SHARE(SHOT_SHARES), aimed(k, x, P('chest')), SHOT_PUSH)
      break
    case 'headshot':
      addAlong(v, SHARE(HEAD_SHARES), aimed(k, x, P('head')), HEADSHOT_PUSH)
      break
    case 'melee': {
      const d = horizontal(k.from ? sub(at(x, P('chest')), k.from) : k.dir, k.dir)
      addAlong(v, SHARE(MELEE_SHARES), unit([d[0] * MELEE_PUSH, MELEE_LIFT, d[2] * MELEE_PUSH]), Math.hypot(MELEE_PUSH, MELEE_LIFT))
      break
    }
    case 'blast':
      // The game's kind-0 push has no twist term: its spin comes from each body's own share.
      addBlast(v, x, k.blast ?? blastFallback(k, x), k.dir)
      return clampSpeeds(v, RAGDOLL_SPEED_MAX)
    case 'splatter': {
      const car = k.vehicle && Math.hypot(...k.vehicle) > 0.3 ? k.vehicle : scale(k.dir, SPLATTER_FALLBACK)
      const push: Vec3 = [car[0] * SPLATTER_SHARE, car[1] * SPLATTER_SHARE + SPLATTER_LIFT, car[2] * SPLATTER_SHARE]
      addAlong(v, SHARE(SPLATTER_SHARES), unit(push), Math.hypot(...push))
      break
    }
    case 'none':
      return v
  }
  addSpin(v, k)
  return v
}

/** aimed: the shot's direction, from the killer's eye to the targeted particle, otherwise the horizontal impulse. */
function aimed(k: KickInput, x: Float64Array, target: number): Vec3 {
  if (!k.from) return k.dir
  const d = sub(at(x, target), k.from)
  return Math.hypot(...d) > 1e-6 ? unit(d) : k.dir
}

function addAlong(v: Float64Array, shares: Float64Array, dir: Vec3, speed: number): void {
  for (let i = 0; i < shares.length; i++) {
    for (let d = 0; d < 3; d++) v[3 * i + d] += dir[d] * speed * shares[i]
  }
}

/** blastFallback: with no detonation read, the blast starts a bit behind and below the victim. */
function blastFallback(k: KickInput, x: Float64Array): Vec3 {
  const p = at(x, P('pelvis'))
  return [p[0] - k.dir[0] * 0.8, p[1] - 0.3, p[2] - k.dir[2] * 0.8]
}

/** blastCurve: the explosion-default push curve at `x` = distance / radius. */
export function blastCurve(x: number): number {
  return x <= BLAST_CURVE_BREAK ? 1 : BLAST_CURVE_A - BLAST_CURVE_B * x
}

/**
 * blastDirection: the hit direction `d` with the record's adjust z (`BLAST_ADJUST_UP`) added to its
 * up component and renormalized, its length kept (launch wrapper `0x1409ab28c`, `0x140533d60`).
 */
export function blastDirection(d: Vec3): Vec3 {
  const len = Math.hypot(...d)
  if (len <= 1e-4) return [0, BLAST_ADJUST_UP, 0]
  return scale(unit([d[0] / len, d[1] / len + BLAST_ADJUST_UP, d[2] / len]), len)
}

/**
 * addBlast: the game's kind-0 radius push (`0x140bc8d18`). For every particle within
 * `BLAST_RADIUS` of the hit point `origin`:
 *
 *   dv = normalize(normalize(center - origin) + d) x scale x curve(dist / radius)
 *        x (1 - (dist - minDist) / (maxDist - minDist))
 *
 * minDist and maxDist over all particles (divisor 1 when equal), `d` the hit direction with its
 * upward bias. No mass term. The game runs it over its ragdoll's rigid bodies (centers); here the
 * particles stand in for them.
 */
function addBlast(v: Float64Array, x: Float64Array, origin: Vec3, hitDir: Vec3): void {
  const n = PARTICLES.length
  const d = blastDirection(hitDir)
  const dist = new Float64Array(n)
  let minD = Infinity
  let maxD = -Infinity
  for (let i = 0; i < n; i++) {
    dist[i] = Math.hypot(...sub(at(x, i), origin))
    minD = Math.min(minD, dist[i])
    maxD = Math.max(maxD, dist[i])
  }
  const span = maxD - minD > 0 ? maxD - minD : 1
  for (let i = 0; i < n; i++) {
    if (dist[i] >= BLAST_RADIUS) continue
    const r = sub(at(x, i), origin)
    const out = dist[i] > 1e-6 ? scale(r, 1 / dist[i]) : ([0, 0, 0] as Vec3)
    const dir = unit([out[0] + d[0], out[1] + d[1], out[2] + d[2]])
    const sp = BLAST_SCALE * blastCurve(dist[i] / BLAST_RADIUS) * (1 - (dist[i] - minD) / span)
    for (let c = 0; c < 3; c++) v[3 * i + c] += dir[c] * sp
  }
}

/** clampSpeeds: every particle's speed at most `max` (the ragdoll writers' own clamp). */
function clampSpeeds(v: Float64Array, max: number): Float64Array {
  for (let i = 0; i < v.length; i += 3) {
    const l = Math.hypot(v[i], v[i + 1], v[i + 2])
    if (l > max) for (let c = 0; c < 3; c++) v[i + c] *= max / l
  }
  return v
}

/** addSpin: a shoulder and the hip across from it pushed in opposite directions, sign and strength drawn from the seed. */
function addSpin(v: Float64Array, k: KickInput): void {
  const r = mulberry32(k.seed)
  const sign = r() < 0.5 ? -1 : 1
  const amount = SPIN * (0.5 + r())
  const side: Vec3 = [-k.dir[2], 0, k.dir[0]]
  const [a, b] = r() < 0.5 ? [P('lShoulder'), P('rHip')] : [P('rShoulder'), P('lHip')]
  for (let c = 0; c < 3; c++) {
    v[3 * a + c] += side[c] * amount * sign
    v[3 * b + c] -= side[c] * amount * sign
  }
}

/** mulberry32: a reproducible pseudo-random draw seeded by `seed` (in [0, 1)). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function at(x: Float64Array, i: number): Vec3 {
  return [x[3 * i], x[3 * i + 1], x[3 * i + 2]]
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s]
}

function unit(a: Vec3): Vec3 {
  const l = Math.hypot(...a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}

function clampLength(a: Vec3, max: number): Vec3 {
  const l = Math.hypot(...a)
  return l > max ? scale(a, max / l) : a
}

/** horizontal: `a` flattened, unit length; `fallback` if it is vertical. */
function horizontal(a: Vec3, fallback: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[2])
  return l > 1e-6 ? [a[0] / l, 0, a[2] / l] : fallback
}
