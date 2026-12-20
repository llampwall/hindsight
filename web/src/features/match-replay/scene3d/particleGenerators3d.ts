// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * particleGenerators3d.ts — THE GPU PARTICLE GENERATORS OF A SHOT EFFECT, run on the CPU.
 *
 * An effect generator (`efge`) whose shader is the engine's GPU particle template (the weapon
 * library's `generators`, `internal/weapons/lib_generators.go`): the impacts', detonations' and
 * some firing effects' generator parts. The game runs it as compute programs over a particle
 * buffer; this runs the same steps on the CPU and draws each particle as the template's forward
 * vertex and pixel programs draw it. PORTED from infinite-library 795d7b6
 * (`internal/viewer/web/effects.js`, "the GPU particle generators", and `shield.js`'s function
 * records), where the steps are cited to the DXC listings of shdv 2bdcc198's programs: e5af2dbb
 * (the initial burst), 410cd8eb (the continuous emission), b0475d60 (the update), aea262c1 (the
 * vertex program), ae28c478 and da5eb560 (the pixel programs). docs/SOLVED.md there, "Effect
 * generators drawn".
 *
 * SUBSTITUTIONS (engine inputs the view does not have; the Library's, each a neutral value):
 *   emitter: at the effect's anchor (the part's own location is not read), its rotation the
 *     anchor's, its velocity 0, emitterScale and effectSizeScale 1, the seed the play's own;
 *   gravity: GEN_GRAVITY (Earth's in game units, inferred);
 *   wind 0, no collision; camera distance input (6) 0, unless the play gives the camera's
 *     distance (genCameraInput, an INFERRED normalization);
 *   renderer: override colors white except the team slot (3) and the owner's Color Override 1
 *     and 2 (slots 1 and 2) a play is given (GenPlayOptions),
 *     lodScale 1, depth fade 1, scene lighting 1 (lit variants);
 *   system age (input 0): seconds, unless the play asks for the age over its emission window
 *     (the shield break's sparks, infinite-library shield-break.md bug #3);
 *   emission window: the part's event duration (its upper bound), else the generator's max
 *     lifetime, else the burst only;
 *   the random chain's seed (the play's, for emitterSeed and its GameTime term) and its dispatch
 *     cadence (GEN_DISPATCH for a game frame): the scheme itself is the game's (GEN_SHAPE_DRAWS).
 *
 * WHAT DIFFERS FROM THE LIBRARY'S PAGE (the replay scrubs, the page runs on a wall clock): a play
 * is a pure function of its age. Its state is stepped at most GEN_STEP_MAX a step from where it
 * was; a step backward, or forward by more than RESIM_GAP, re-simulates it from 0 (at most
 * GEN_PLAY_MAX / GEN_STEP_MAX steps), so a scrubbed frame shows what playing through would. The
 * anchor during that re-simulation is the current one. The pixel program's output is left in
 * linear light, as the view's other particle programs leave it (no tone-mapping include).
 * The anchors here are the view's (their contents in GLB axes); the simulation runs in game axes
 * (z up), turned by H (game to GLB) on the way in and out.
 */
import { linkThenShow, warmDrawn } from './compileReady3d'
import { drawOnce } from './singlePass3d'
import { costEnd, costRow, costStart, type CostRow } from './effectCost3d'
import { GEN_GPU_MAX_CAP, GenGpuPool } from './genGpuPool3d'
import { GEN_EMIT_MAX_SECONDS, genGpuCap, genGpuLoopReasons, genGpuOff, genGpuReasons, genGpuStats } from './genGpuStep3d'
import { setGeometryInstanceCount } from './instanceCount3d'
import * as THREE from 'three'

import type { EffectFiles, ParticleLight } from './particleDraw3d'
import { BLEND_ADD_SRC_ALPHA, litEnv, litSun, particleBlendOf } from './particleDraw3d'
import type { IdleTexture, ObjectColorOverrides } from './weaponIdleEffects3dModel'

/** One GPU property (library.GeneratorProperty): a constant, or functions of an input. */
export interface GeneratorProperty {
  constant?: number
  input?: number
  function?: number
  blend?: number
  blendInput?: number
  combine?: number
  combineInput?: number
}

/** The color property: a constant entry of the color table, or the table from `from` to `to`. */
export interface GeneratorColorProperty extends GeneratorProperty {
  from: number
  to: number
}

/** One function record (library.ShieldFunction). */
export interface GeneratorFunction {
  type: number
  domainMax: number
  rangeMin: number
  rangeMax: number
  flags: number
  exclusionMin: number
  exclusionMax: number
  coefs: number[]
}

/** A particle generator's template material (`weapons.GeneratorParticles`). */
export interface GeneratorParticles {
  ints: Record<string, number>
  floats: Record<string, number[]>
  properties: Record<string, GeneratorProperty>
  color?: GeneratorColorProperty
  functions: GeneratorFunction[]
  colors: [number, number, number][]
  textures: Record<string, IdleTexture>
}

/** One particle generator of an effect (`weapons.GeneratorEntry`). */
export interface GeneratorEntry {
  kind: string
  location?: string
  camera?: number
  event: number
  delay: [number, number]
  duration: [number, number]
  name: string
  shader: string
  blend: number
  maxLifetime: number
  particles: GeneratorParticles
  /** A light volume generator's volume (kind 'volume', `lightVolume3d` parseLightVolume); placed Forge object effects only. */
  volume?: unknown
  /**
   * The generator part's relative offset (GLB axes) and orientation (yaw, pitch, roll, radians,
   * Halo's object convention), absent when zero (`weapons.GeneratorEntry.PartOffset`,
   * `PartOrientation`): the generator's frame is its location's moved by the offset, then turned by
   * the orientation (`partFrame`, weaponIdleEffects3d).
   */
  partOffset?: [number, number, number]
  partOrientation?: [number, number, number]
}

export const GEN_CAPACITY = 512

/**
 * Generators kept out of the bloom, by generator name (the efge generator's own StringID,
 * `GeneratorEntry.name`): the Frag's detonation sparks on shdv 40495cc7 (effe 5251a763: abc28390,
 * intensity 500, and both 4a31718a, 1500 and 1000), whose bloom halos read as fat yellow orbs
 * around the thin white streaks (seen 2026-12-05: thin with bloom off). STAND-IN, NOT FROM GAME
 * DATA (Jordan's call 2026-11-27 for 4a31718a, extended 2026-12-05): the sparks write their raw,
 * unexposed intensity (exposureAmount 0 to 0.5), and the game's HDR target format and any clamp
 * ahead of its bloom are not decoded, so the bloom on them is held out until they are
 * (docs/TODO.md, "Frag sparks fat near the camera"). The shield break's sparks (efge 309c8665)
 * have no generator name (0x00000000, shared by every unnamed generator), so their layer holds
 * them out instead (`GeneratorPools` noBloom, shieldSparks3d). Only additive generators qualify:
 * their share of a pixel is exactly what they add, so the bloom can subtract it (postFx3d
 * `NoBloomPass`).
 */
export const NO_BLOOM_GENERATORS: ReadonlySet<string> = new Set(['4a31718a', 'abc28390'])

/** genNoBloom: generator `gen` is kept out of the bloom (`NO_BLOOM_GENERATORS`, or its layer's `layer` flag). */
export function genNoBloom(gen: Pick<GeneratorEntry, 'name' | 'blend'>, layer = false): boolean {
  return (layer || NO_BLOOM_GENERATORS.has(gen.name)) && gen.blend === BLEND_ADD_SRC_ALPHA
}

/** The live pools of `NO_BLOOM_GENERATORS`, drawn a second time into the no-bloom buffer. */
export const noBloomMeshes = new Set<THREE.Mesh>()
export const GEN_STEP_MAX = 1 / 30
/** Seconds: a play stops at this age whatever it holds (a bound, not a rule; the Library's). */
export const GEN_PLAY_MAX = 15
/**
 * A looping play's forward jump past this restarts it, warmed up over its particles' life
 * (seconds). A one-shot play steps on instead: from 0 would cost more for the same result, and
 * a slow frame (colliding sparks) would make the next one slower still.
 */
const RESIM_GAP = 0.5
/** m/s² 9.81 over 3.048 m a game unit: inferred, the engine's value is not read. */
const GEN_GRAVITY = 3.217
// e5af2dbb 3858-3859: x' = (x * 279470273 mod 2^32) urem 4294967291
const GEN_LCG = 279470273
const GEN_LCG_MOD = 4294967291
const genNext = (x: number) => (Math.imul(x, GEN_LCG) >>> 0) % GEN_LCG_MOD
const genUnit = (x: number) => x * 2.3283064e-10 // x / 2^32
const genSigned = (x: number) => x * 4.656613e-10 - 1 // x / 2^31 - 1
const genAngle = (x: number) => x * 1.4629181e-9 // x . 2pi / 2^32

/**
 * The game's random scheme for this template (e5af2dbb and 410cd8eb, one thread each): ONE chain a
 * generator, seeded once (emitterSeed, plus next(uint(GameTime)) unless fixedRandomSeed:
 * e5af2dbb 588-611) and carried across dispatches in the state buffer (410cd8eb 296-298 read,
 * 6446 write). Each dispatch that is not a kill draws once, input 1 (the system random), even when
 * it emits nothing (410cd8eb 353, 1449-1450, 6299); then each particle draws, in this order, its
 * lifetime, its random (input 2), the shape's GEN_SHAPE_DRAWS, velocity variance x3, and size and
 * rotation rate (e5af2dbb 636-645, 3866-4046, 4119-4134, 5280). The update draws none.
 * SUBSTITUTIONS: the play's seed stands in for emitterSeed (the GameTime term is not reproduced),
 * and the game's per-frame dispatch is a tick of a fixed grid of the play's age, GEN_DISPATCH (the
 * burst is dispatch 0, then one a tick inside the emission window, whatever the step sizes), so
 * the draws depend only on (seed, age grid, particle index).
 */
/**
 * Seconds between emission dispatches: OUR STAND-IN for the game's dispatch once per rendered frame
 * (the cadence is not in the data), 1/60 s for the viewer's 60 fps minimum target. A fixed grid on
 * the play's age, independent of the real frame rate and of the step size.
 */
export const GEN_DISPATCH = 1 / 60
/** Draws the emitter shape takes per particle, by emitterShape 0..5 (any other: a point, none). */
const GEN_SHAPE_DRAWS = [3, 2, 2, 3, 2, 3]

/** genDrawsPerParticle is D, the draws one particle of generator pg takes. */
export function genDrawsPerParticle(pg: GeneratorParticles): number {
  return 2 + (GEN_SHAPE_DRAWS[ints(pg, 'emitterShape') | 0] ?? 0) + 3 + 1
}

/**
 * chainPosition is how many chain steps from the seed give draw j (0-based, in the order above) of
 * the play's particle `particleIndex` (its emission index over the whole play), born in dispatch
 * `dispatchOfBirth` (0 the burst): every dispatch up to and including its own drew once, every
 * earlier particle drew D.
 */
export function chainPosition(dispatchOfBirth: number, particleIndex: number, j: number, D: number): number {
  return dispatchOfBirth + 1 + particleIndex * D + j + 1
}

/** drawAt is the chain's value `position` steps from `seed` (the play's seed, as newPlay keeps it). */
export function drawAt(seed: number, position: number): number {
  let x = seed >>> 0 || 1
  for (let k = 0; k < position; k++) x = genNext(x)
  return x
}
const sat = (v: number) => Math.min(1, Math.max(0, v))
const fract = (v: number) => v - Math.floor(v)

/** Game axes to GLB axes ((x, y, z) to (x, z, -y)), as a rotation. */
export const GEN_H = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
  new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)))
const GEN_HINV = GEN_H.clone().invert()

/**
 * periodicWave is a periodic segment's wave at phase f (the compute program's switch, b0475d60
 * listing lines 4256-4404: 8 is frac(exp2(f) x 10000), 9 and 10 sums of cosines and sines).
 */
export function periodicWave(kind: number, f: number): number {
  const c = Math.cos
  const s = Math.sin
  switch (kind) {
    case 0: return 1
    case 1: return 0
    case 2: case 3: return (c(f * 6.2831855) + 1) * 0.5
    case 4: case 5: return f < 0.5 ? f * 2 : 2 - f * 2
    case 6: case 7: return f
    case 8: return fract(Math.pow(2, f) * 1e4)
    case 9: return (c(f * 25.132742) * c(f * 0.8975979) + s(f * 3.1415927) * c(f * 1.5707964) + c(f * 43.98229) * s(f * 1.5707964)) * 0.5 + 1
    case 10: return ((c(f * 43.98229) * s(f * 1.5707964) + c(f * 25.132742) * c(f * 0.8975979)) * 0.5 + s(f * 3.1415927) * c(f * 6.2831855)) * 0.5 + 1
    default: return f
  }
}

function transitionShape(kind: number, x: number): number {
  switch (kind) {
    case 0: return x
    case 1: return Math.sqrt(x)
    case 2: return Math.sqrt(Math.sqrt(x))
    case 3: return x * x
    case 4: return x * x * x * x
    case 5: return Math.cos((x + 1) * 2 * Math.PI)
    case 6: return 1
    default: return 0
  }
}

/**
 * functionUnit is function record `first` of `fns` at `input` before its range: the input
 * saturated; the segment the first of records first..first+3 whose domain end is >= x; its shape;
 * the first record's exclusion band and saturation.
 */
export function functionUnit(fns: readonly GeneratorFunction[], first: number, input: number): number {
  const head = fns[first]
  if (!head) return 0
  const x = sat(input)
  let seg = 0
  for (let k = 0; k < 4; k++) {
    const r = fns[first + k]
    if (r && x <= r.domainMax) {
      seg = k
      break
    }
  }
  const r = fns[first + seg] ?? head
  const c = r.coefs
  let v: number
  switch (r.type) {
    case 0: v = x; break
    case 1: v = c[0]; break
    case 2: v = c[4] + (c[5] - c[4]) * transitionShape(c[0] | 0, x); break
    case 3: v = c[6] + (c[7] - c[6]) * periodicWave(c[0] | 0, fract(c[4] * x + c[5])); break
    case 4: v = c[0] * x + c[1]; break
    case 9: v = c[0] + (c[1] - c[0]) * Math.pow(x, c[2]); break
    default: v = ((c[0] * x + c[1]) * x + c[2]) * x + c[3] // 7, the cubic, and the fallback
  }
  if (fract(head.flags / 16) >= 0.5 && v > head.exclusionMin) v = v + head.exclusionMax - head.exclusionMin
  if (fract(head.flags / 8) >= 0.5) v = sat(v)
  return v
}

/**
 * genProperty is GPU property p at `inputs`: a constant, or the first function of input p.input,
 * blended with the second (p.blend) by input p.blendInput, within the first function's range, then
 * added to or multiplied by input p.combineInput (b0475d60, nofold trace lines 4186-5227).
 */
export function genProperty(pg: GeneratorParticles, p: GeneratorProperty | undefined, inputs: ArrayLike<number>): number {
  if (!p) return 0
  if (p.constant !== undefined) return p.constant
  const fns = pg.functions ?? []
  const fn = p.function ?? 0
  const head = fns[fn]
  if (!head) return 0
  const x = inputs[p.input ?? 0] || 0
  let u = functionUnit(fns, fn, x)
  if (p.blend) u += (functionUnit(fns, p.blend, x) - u) * (inputs[p.blendInput ?? 0] || 0)
  let v = head.rangeMin + (head.rangeMax - head.rangeMin) * u
  if (p.combine === 1) v += inputs[p.combineInput ?? 0] || 0
  else if (p.combine === 2) v *= inputs[p.combineInput ?? 0] || 0
  return v
}

/** The scratch a genColor write goes into (only genLook calls it; nothing keeps the result past the call). */
const COLOR_SCRATCH: [number, number, number] = [1, 1, 1]
const WHITE: readonly [number, number, number] = [1, 1, 1]
/**
 * genColor is the color property: a constant table entry, or the table between its entries at the
 * property's scalar `s` (genProperty of pg.color at the particle's inputs; unread for no color or a
 * constant one).
 */
function genColor(pg: GeneratorParticles, s: number): [number, number, number] {
  const p = pg.color
  if (!p) { COLOR_SCRATCH[0] = 1; COLOR_SCRATCH[1] = 1; COLOR_SCRATCH[2] = 1; return COLOR_SCRATCH }
  const colors = pg.colors ?? []
  if (p.constant !== undefined) { const a = colors[p.from] ?? WHITE; COLOR_SCRATCH[0] = a[0]; COLOR_SCRATCH[1] = a[1]; COLOR_SCRATCH[2] = a[2]; return COLOR_SCRATCH }
  const n = (p.to - p.from) * 0.99999
  const i = Math.floor(n * sat(s))
  const f = n * s - i
  const a = colors[p.from + i] ?? WHITE
  const b = colors[p.from + i + 1] ?? WHITE
  COLOR_SCRATCH[0] = a[0] + (b[0] - a[0]) * f
  COLOR_SCRATCH[1] = a[1] + (b[1] - a[1]) * f
  COLOR_SCRATCH[2] = a[2] + (b[2] - a[2]) * f
  return COLOR_SCRATCH
}

/**
 * genUniform: whether property p reads only update inputs that are the same for every particle of
 * a step (0 system age, 1 seed, 4 and 5 the scales, 6 the camera; not 2 the particle's age, 3 its
 * random or 7 its speed), so its value is computed once a step with the same inputs and the same
 * float operations: the result is identical. A constant, or no property, is uniform too.
 */
function genUniform(p: GeneratorProperty | undefined): boolean {
  if (!p || p.constant !== undefined) return true
  const perParticle = (k: number) => k === 2 || k === 3 || k === 7
  if (perParticle(p.input ?? 0)) return false
  if (p.blend && perParticle(p.blendInput ?? 0)) return false
  if ((p.combine === 1 || p.combine === 2) && perParticle(p.combineInput ?? 0)) return false
  return true
}

const ints = (pg: GeneratorParticles, k: string) => pg.ints?.[k] ?? 0
const flt = (pg: GeneratorParticles, k: string, i = 0) => pg.floats?.[k]?.[i] ?? 0

/**
 * genExposure: the factor a generator with useExposureOverride multiplies its color by, the
 * pixel program's lerp(1, pvExposure, exposureAmount) (GEN_FRAGMENT) divided by the view's
 * exposure `view`, which onyx's output applies to every material after. At exposureAmount 0 (the
 * Frag's sparks) the color reaches the screen raw in any light, as in the game.
 */
export function genExposure(exposureAmount: number, view: number): number {
  const a = Number.isFinite(exposureAmount) ? Math.min(1, Math.max(0, exposureAmount)) : 1
  const v = view > 0 ? view : 1
  return (1 + (v - 1) * a) / v
}

type Rng = { x: number }
type V3 = [number, number, number]

/** An emitter shape's fields (genEmit reads them once a call, not once a particle). */
interface ShapeFields {
  shape: number
  inside: boolean
  sx: number
  sy: number
  sz: number
  spread: number
}

/** genShape's outputs (scratch: genEmit copies them before the next particle). */
const SHAPE_OFF: V3 = [0, 0, 0]
const SHAPE_DIR: V3 = [0, 0, 0]

const setV3 = (v: V3, x: number, y: number, z: number) => { v[0] = x; v[1] = y; v[2] = z }

/**
 * genShape is the emitter shape's offset and direction for one particle (e5af2dbb 3848-4170); r the
 * scaled radius. Written into SHAPE_OFF and SHAPE_DIR; the random draws in the program's order.
 */
function genShape(f: ShapeFields, r: number, rng: Rng): void {
  const { inside, sx, sy, sz } = f
  switch (f.shape) {
    // The radial draw is made whether or not emitInsideShape uses it (the program draws, then
    // selects: e5af2dbb 3882-3889, 3914-3921, 3941-3950, 3980-3987, 4013-4018, 4046-4051), so a
    // shape takes a fixed count of draws (GEN_SHAPE_DRAWS).
    case 0: { // a cone about +z of half-angle emitterAngularSpread (3858-3890)
      const a = genAngle(rng.x = genNext(rng.x))
      const c = Math.cos(genSigned(rng.x = genNext(rng.x)) * f.spread)
      const s = Math.sqrt(1 - c * c)
      const m = (inside ? Math.cbrt(genUnit(rng.x = genNext(rng.x))) : (rng.x = genNext(rng.x), 1)) * r
      const ca = Math.cos(a), sa = Math.sin(a)
      setV3(SHAPE_OFF, s * ca * sx * m, s * sa * sy * m, c * sz * m)
      setV3(SHAPE_DIR, s * ca, s * sa, c)
      return
    }
    case 1: { // a ring in the xy plane (3891-3916)
      const a = genAngle(rng.x = genNext(rng.x))
      const m = (inside ? Math.cbrt(genUnit(rng.x = genNext(rng.x))) : (rng.x = genNext(rng.x), 1)) * r
      const ca = Math.cos(a), sa = Math.sin(a)
      setV3(SHAPE_OFF, ca * sx * m, sa * sy * m, 0)
      setV3(SHAPE_DIR, ca, sa, 0)
      return
    }
    case 2: { // a line along x (3917-3942)
      const u = genSigned(rng.x = genNext(rng.x))
      const v = inside ? Math.cbrt(genUnit(rng.x = genNext(rng.x))) * 2 - 1 : (rng.x = genNext(rng.x), 1)
      setV3(SHAPE_OFF, sx * r * u, sy * r * v, 0)
      setV3(SHAPE_DIR, u, 1, 0)
      return
    }
    case 3: { // a sphere (3943-3982)
      const a = genAngle(rng.x = genNext(rng.x))
      const c = Math.cos(genAngle(rng.x = genNext(rng.x)) - 3.1415927)
      const s = Math.sqrt(1 - c * c)
      const m = (inside ? Math.cbrt(genUnit(rng.x = genNext(rng.x))) : (rng.x = genNext(rng.x), 1)) * r
      const ca = Math.cos(a), sa = Math.sin(a)
      setV3(SHAPE_OFF, s * ca * sx * m, s * sa * sy * m, c * sz * m)
      setV3(SHAPE_DIR, s * ca, s * sa, c)
      return
    }
    case 4: { // a ring raised to z = 1 (3983-4008)
      const a = genAngle(rng.x = genNext(rng.x))
      const m = (inside ? Math.sqrt(genUnit(rng.x = genNext(rng.x))) : (rng.x = genNext(rng.x), 1)) * r
      const ca = Math.cos(a), sa = Math.sin(a)
      setV3(SHAPE_OFF, ca * sx * m, sa * sy * m, m * sz)
      setV3(SHAPE_DIR, ca, sa, 1)
      return
    }
    case 5: { // a cylinder's side, z from -1 to 1 (4009-4040)
      const a = genAngle(rng.x = genNext(rng.x))
      const u = genSigned(rng.x = genNext(rng.x))
      const m = (inside ? Math.sqrt(genUnit(rng.x = genNext(rng.x))) : (rng.x = genNext(rng.x), 1)) * r
      const ca = Math.cos(a), sa = Math.sin(a)
      setV3(SHAPE_OFF, ca * sx * m, sa * sy * m, u * sz * m)
      setV3(SHAPE_DIR, ca, sa, u)
      return
    }
    default: // a point
      setV3(SHAPE_OFF, 0, 0, 0)
      setV3(SHAPE_DIR, 0, 0, 0)
  }
}

/** One simulated particle, in the play's frame (game axes, game units, at the play's first anchor). */
export interface GenParticle {
  age: number
  inv: number
  rate: number
  rot: number
  sx: number
  sy: number
  pos: THREE.Vector3
  local: THREE.Vector3
  /** Where it was emitted (the play's frame): the noise field reads the displacement from it. */
  spawn: THREE.Vector3
  vel: THREE.Vector3
  size: number
  rand: number
  /** Its emission index over the play and the dispatch (step) that emitted it: chainPosition's. */
  index: number
  dispatch: number
  color: [number, number, number, number]
  frame: number
  intensity: number
  alphaFrame: number
  /** The collision attempts so far (d4423cf1 %231, a 16-bit count in the particle's state word). */
  hits: number
  /** Stuck to a surface (state 1): no more noise, gravity, air, wind or collision (genCollide). */
  stuck: boolean
  /**
   * World units of the cast corridor still known clear (genCollide's distance budget); a real cast
   * tops it up, every check subtracts this step's travel (floored at 0), and a collision zeroes it
   * so the next check casts along the new direction. 0 at emission.
   */
  castLeft: number
  /** The emission slot (st.emitted % 4096) this particle took: staggers a burst's first real casts. */
  castSlot: number // -1 once its first real cast has used it
  /** The surface a real cast last found (world space): plane point and unit normal; null until it hits. */
  planeP: THREE.Vector3 | null
  planeN: THREE.Vector3 | null
  /** The hit triangle's world vertices (the cast's triangle argument writes them); null until a hit. */
  planeT: THREE.Triangle | null
  /** Whether the last hit's triangle was written by the collider (false: a cast that reports none). */
  planeTri: boolean
  /** Whether the cached plane is live (the last real cast hit); its storage is kept across misses. */
  planeOk: boolean
}

/**
 * How far, in world units, a colliding particle goes between real casts: 1 means every step casts
 * (the exact behavior); 4 (the default) tops the distance budget up every 4 steps of travel and
 * tests the found surface's triangle-grown plane in between. A live A/B switch
 * (window.__it3dParticleCastEvery, read in genUpdate) shadows it.
 */
let genCastEvery = 4

/** setGenCastEvery sets the real-cast cadence (an integer >= 1); 1 is the exact, old behavior. */
export function setGenCastEvery(n: number): void {
  genCastEvery = Math.max(1, Math.floor(n))
}

/** How genCollide found its hits so far: real casts and plane tests (the lead's live A/B check). */
export const genCastStats = { real: 0, plane: 0, frame: 0, maxFrame: 0, late: 0 }

/**
 * A first-hit cast in the scene (world space, y up): the first surface along the unit `dir` from
 * `from` within `length`, its point and its unit normal; null when there is none. When `triangle`
 * is given, a hit writes the hit triangle's three world vertices into it (left untouched on a
 * miss). The colliding generators pass their cached surface's hit triangle here; a cast that does
 * not report one leaves it be. The scene's own particleCast also takes a `sight` flag (the lens
 * flares' occlusion test asks it as a sight ray): such a cast is a GenCollider, the generators
 * never pass the flag.
 */
export type GenCollider = (from: THREE.Vector3, dir: THREE.Vector3, length: number, sight?: boolean, triangle?: THREE.Triangle | null) => { point: THREE.Vector3; normal: THREE.Vector3 } | null

/** A play's state: a generator started at an anchor, simulated to `age`. */
export interface GenPlay {
  /** The world point the play's frame is at (its first anchor's), and that anchor's scale. */
  world: THREE.Vector3
  k: number
  /** The emitter in the play's frame: its offset and rotation (game axes). */
  origin: THREE.Vector3
  q: THREE.Quaternion
  age: number
  seed: number
  rng: Rng
  /** Dispatches so far (the burst is the first) and the last one's draw as a unit: input 1. */
  dispatches: number
  sysRand: number
  /** The next emission dispatch on the GEN_DISPATCH grid (tick k at age k . GEN_DISPATCH). */
  tick: number
  accum: number
  lastEmit: number
  burst: boolean
  particles: GenParticle[]
  /** The particles emitted so far: a burst's emission slot, staging its first real casts. */
  emitted: number
  /** The system age input (0) per second of the play's age: 1, or 1 / its emission window. */
  ageScale: number
  /** The team slot's color (colorOverrides[3]); null: white. */
  team: THREE.Color | null
  /** The owner object's Color Override 1 and 2 (colorOverrides[1], colorOverrides[2]); null: white. */
  colorOverrides: ObjectColorOverrides | null
  /** Input 6, cameraDistanceNormalized (genCameraInput); 0 when the play is given no distance. */
  cam: number
}

/**
 * A play's engine inputs the scene knows: the team color, the owner object's own Color Override 1
 * and 2 (a placed Forge object's FX colors; a Spartan or weapon owner has none, so this stays
 * unset and slots 1 and 2 read white, as the game's own rule gives for an owner with no FX
 * component), whether the system age is normalized, and the camera's distance to the anchor
 * (world units) for input 6.
 */
export interface GenPlayOptions {
  team?: THREE.Color | null
  colorOverrides?: ObjectColorOverrides | null
  normalizedAge?: boolean
  cameraDistance?: number
}

/**
 * genCameraInput is input 6 (cameraDistanceNormalized) at `distance` game units from the camera.
 * INFERRED: the engine supplies it per dispatch from native code (d4423cf1:912-913, no derivation
 * in the shaders or tags; infinite-library shield-break.md addendum, 0391187). Approximated as the
 * distance over the generator's own far fade end (farFadeFalloffRange[1]), saturated, so a
 * generator grows toward its far-distance scale where it fades out; 0 without a far range.
 * Jordan approved the approximation on 2026-11-26.
 */
export function genCameraInput(pg: GeneratorParticles, distance: number): number {
  const far = flt(pg, 'farFadeFalloffRange', 1)
  return far > 0 && distance > 0 ? sat(distance / far) : 0
}

const GEN_V = new THREE.Vector3()

/**
 * The per-particle update inputs (b0475d60 inputs 0..7), reused for every particle of a step.
 * Written before genCollide and genLook read it; nothing keeps a reference past the particle.
 */
const UIN = new Float64Array(8)
/** The per-step emission and update inputs, reused for every step. Nothing keeps them past the call. */
const INS_SCRATCH: number[] = [0, 0, 0, 0, 0, 0]
const EIN_SCRATCH: number[] = [0, 0, 0, 0, 0, 0]
const UPD_SCRATCH: number[] = [0, 0, 0, 0, 0, 0]

// 3D simplex noise and its analytical gradient, the Ashima/Gustavson webgl-noise snoise the
// generator's update evaluates (d4423cf1:12905-13184, infinite-library shield-break.md 2.3):
// mod289, permute((34x + 1)x), the 1/7 octahedral gradients, the (0.6 - |d|^2)^4 kernel. Written
// in NOISE_GRAD (unscaled: the caller multiplies by 42).
const NOISE_GRAD = new THREE.Vector3()
const mod289 = (x: number) => x - Math.floor(x * (1 / 289)) * 289
const permute = (x: number) => mod289((x * 34 + 1) * x)
const NX = [0, 0, 0, 0], NY = [0, 0, 0, 0], NZ = [0, 0, 0, 0]
const GX = [0, 0, 0, 0], GY = [0, 0, 0, 0], GZ = [0, 0, 0, 0]
// The simplex corners' offsets ([0, i1, i2, 1] an axis): entries 1 and 2 written each call.
const OX = [0, 0, 0, 1], OY = [0, 0, 0, 1], OZ = [0, 0, 0, 1]

export function simplexGradient(vx: number, vy: number, vz: number): THREE.Vector3 {
  const F = 1 / 3, G = 1 / 6
  const s = (vx + vy + vz) * F
  let ix = Math.floor(vx + s), iy = Math.floor(vy + s), iz = Math.floor(vz + s)
  const t = (ix + iy + iz) * G
  const x0 = vx - ix + t, y0 = vy - iy + t, z0 = vz - iz + t
  // g = step(x0.yzx, x0.xyz); l = 1 - g; i1 = min(g, l.zxy); i2 = max(g, l.zxy).
  const gx = x0 >= y0 ? 1 : 0, gy = y0 >= z0 ? 1 : 0, gz = z0 >= x0 ? 1 : 0
  const lx = 1 - gx, ly = 1 - gy, lz = 1 - gz
  const i1x = Math.min(gx, lz), i1y = Math.min(gy, lx), i1z = Math.min(gz, ly)
  const i2x = Math.max(gx, lz), i2y = Math.max(gy, lx), i2z = Math.max(gz, ly)
  NX[0] = x0; NY[0] = y0; NZ[0] = z0
  NX[1] = x0 - i1x + G; NY[1] = y0 - i1y + G; NZ[1] = z0 - i1z + G
  NX[2] = x0 - i2x + F; NY[2] = y0 - i2y + F; NZ[2] = z0 - i2z + F
  NX[3] = x0 - 0.5; NY[3] = y0 - 0.5; NZ[3] = z0 - 0.5
  ix = mod289(ix); iy = mod289(iy); iz = mod289(iz)
  const ox = OX, oy = OY, oz = OZ
  ox[1] = i1x; ox[2] = i2x; oy[1] = i1y; oy[2] = i2y; oz[1] = i1z; oz[2] = i2z
  const n_ = 1 / 7
  // ns = n_ * D.wyz - D.xzx = (2/7, 0.5/7 - 1, 1/7)
  const nsx = n_ * 2, nsy = n_ * 0.5 - 1, nsz = n_
  for (let k = 0; k < 4; k++) {
    const p = permute(permute(permute(iz + oz[k]) + iy + oy[k]) + ix + ox[k])
    const j = p - 49 * Math.floor(p * nsz * nsz)
    const xq = Math.floor(j * nsz)
    const yq = Math.floor(j - 7 * xq)
    const x = xq * nsx + nsy
    const y = yq * nsx + nsy
    const h = 1 - Math.abs(x) - Math.abs(y)
    // a = b + s * sh, s = floor(b) * 2 + 1, sh = -step(h, 0)
    const sh = h <= 0 ? -1 : 0
    const ax = x + (Math.floor(x) * 2 + 1) * sh
    const ay = y + (Math.floor(y) * 2 + 1) * sh
    const norm = 1.79284291400159 - 0.85373472095314 * (ax * ax + ay * ay + h * h)
    GX[k] = ax * norm; GY[k] = ay * norm; GZ[k] = h * norm
  }
  let rx = 0, ry = 0, rz = 0
  for (let k = 0; k < 4; k++) {
    const m = Math.max(0.6 - (NX[k] * NX[k] + NY[k] * NY[k] + NZ[k] * NZ[k]), 0)
    if (m === 0) continue
    const m2 = m * m, m3 = m2 * m, m4 = m2 * m2
    const pdotx = GX[k] * NX[k] + GY[k] * NY[k] + GZ[k] * NZ[k]
    // d/dx of m^4 (g.x): -8 m^3 (g.x) x + m^4 g
    rx += -8 * m3 * pdotx * NX[k] + m4 * GX[k]
    ry += -8 * m3 * pdotx * NY[k] + m4 * GY[k]
    rz += -8 * m3 * pdotx * NZ[k] + m4 * GZ[k]
  }
  return NOISE_GRAD.set(rx, ry, rz)
}

/** genEmit adds n particles to play st (e5af2dbb store[+0..+60], nofold trace lines 5321-5433). */
/** The per-particle emission inputs (genEmit), rewritten for each particle; nothing keeps them. */
const EMIT_IN: number[] = [0, 0, 0, 0, 0, 0]
const EMIT_SHAPE: ShapeFields = { shape: 0, inside: false, sx: 0, sy: 0, sz: 0, spread: 0 }

function genEmit(pg: GeneratorParticles, st: GenPlay, n: number, inputs: ArrayLike<number>, age = st.age): void {
  if (n <= 0) return
  // Every field, property and flag below is fixed for the call: read once, with the same
  // expressions (defaults, `?? 0`) the per-particle reads had.
  const properties = pg.properties
  const emissionRadius = properties?.emissionRadius
  const emissionVelocityScale = properties?.emissionVelocityScaleProperty
  const initialRotation = properties?.initialParticleRotation
  const life = flt(pg, 'lifetime')
  const variance = Math.min(Math.max(flt(pg, 'lifetimeVariance'), 0), life)
  const rate = flt(pg, 'particleRotationRate', 0)
  const rate1 = flt(pg, 'particleRotationRate', 1)
  const v0 = flt(pg, 'initialVelocity', 0), v1 = flt(pg, 'initialVelocity', 1), v2 = flt(pg, 'initialVelocity', 2)
  const w0 = flt(pg, 'initialVelocityVariance', 0), w1 = flt(pg, 'initialVelocityVariance', 1), w2 = flt(pg, 'initialVelocityVariance', 2)
  const useEmission = !!ints(pg, 'useEmissionVelocity')
  const localSpace = !!ints(pg, 'localSpaceSimulation')
  const sizeVariance = flt(pg, 'initialSizeVariance')
  const size0 = flt(pg, 'initialSize')
  const shapeFields = EMIT_SHAPE
  shapeFields.shape = ints(pg, 'emitterShape') | 0
  shapeFields.inside = !!ints(pg, 'emitInsideShape')
  shapeFields.sx = flt(pg, 'emitterScaleFactor', 0)
  shapeFields.sy = flt(pg, 'emitterScaleFactor', 1)
  shapeFields.sz = flt(pg, 'emitterScaleFactor', 2)
  shapeFields.spread = flt(pg, 'emitterAngularSpread')
  const ein = EMIT_IN
  const ageIn = age * st.ageScale
  const sysRand = st.sysRand
  const in3 = inputs[3], in4 = inputs[4]
  const rng = st.rng
  for (let k = 0; k < n; k++) {
    // The game's order (genDrawsPerParticle, chainPosition): lifetime, random, shape, velocity, size.
    const x22 = (rng.x = genNext(rng.x)) // lifetime (e5af2dbb 636-641)
    const x1 = (rng.x = genNext(rng.x)) // the particle's random, input 2 (643-646)
    ein[0] = ageIn; ein[1] = sysRand; ein[2] = genUnit(x1); ein[3] = in3; ein[4] = in4; ein[5] = 0
    const radius = genProperty(pg, emissionRadius, ein)
    genShape(shapeFields, radius, rng)
    const dir = SHAPE_DIR
    const vx = v0 + genSigned(rng.x = genNext(rng.x)) * w0 + (useEmission ? dir[0] : 0)
    const vy = v1 + genSigned(rng.x = genNext(rng.x)) * w1 + (useEmission ? dir[1] : 0)
    const vz = v2 + genSigned(rng.x = genNext(rng.x)) * w2 + (useEmission ? dir[2] : 0)
    const r = genSigned(rng.x = genNext(rng.x)) // rotation rate and size (5280-5295)
    const vel = new THREE.Vector3(vx, vy, vz)
    if (!localSpace) vel.applyQuaternion(st.q) // the emitter rotation (4169-4195)
    vel.multiplyScalar(genProperty(pg, emissionVelocityScale, ein))
    const off = new THREE.Vector3(SHAPE_OFF[0], SHAPE_OFF[1], SHAPE_OFF[2])
    const pos = off.clone().applyQuaternion(st.q).add(st.origin)
    st.particles.push({
      age: 0, inv: 1 / (life - variance * genUnit(x22)),
      rate: Math.sign(r) * 0.017453 * ((rate1 - rate) * r + rate),
      rot: genProperty(pg, initialRotation, ein) * 6.2832,
      sx: 1, sy: 1, pos, local: off, spawn: pos.clone(), vel,
      size: r * sizeVariance + size0,
      rand: genUnit(x1), index: st.emitted, dispatch: st.dispatches - 1, color: [1, 1, 1, 1], frame: 0, intensity: 0, alphaFrame: 0, hits: 0, stuck: false,
      // The first collision check casts for real (no cast yet to stagger from), and that cast's
      // phase is the particle's emission slot mod the cadence (a burst's casts spread over the
      // cadence's steps); no extra random is drawn.
      castLeft: 0, castSlot: st.emitted % 4096, planeP: null, planeN: null, planeT: null, planeTri: false, planeOk: false,
    })
    st.emitted++
  }
}

/** Below this speed a particle has stopped (d4423cf1 L13690, 1e-5). */
const GEN_STOPPED = 1e-5
const COL_FROM = new THREE.Vector3()
const COL_DIR = new THREE.Vector3()
const COL_N = new THREE.Vector3()
const COL_P = new THREE.Vector3() // the plane-test hit point
const COL_PN = new THREE.Vector3() // the plane-test hit normal (the cached plane's; COL_N is the response's scratch)
const COL_HIT = { point: COL_P, normal: COL_PN } // the plane-test hit, handed to the response
const COL_CLOSEST = new THREE.Vector3() // the closest point on the hit triangle (the plane test's margin)

/**
 * genCastReal is genCollide's real cast at a cadence `every` > 1, from COL_FROM along COL_DIR:
 * `every` steps of travel ahead (a particle's first cast `phase` times that, its emission slot mod
 * the cadence, so a burst's casts spread over `every` different steps), the budget p.castLeft
 * topped up by the corridor found clear, and the surface it meets cached in the particle's own
 * storage (allocated once): plane point, normal and the hit triangle when the collider writes it.
 * The hit, when it lies within this step's `reach`; null otherwise.
 */
function genCastReal(st: GenPlay, p: GenParticle, speed: number, step: number, reach: number, radius: number, every: number, collide: GenCollider): { point: THREE.Vector3; normal: THREE.Vector3 } | null {
  const phase = p.castSlot >= 0 ? 1 + (p.castSlot % every) : 1
  p.castSlot = -1 // later casts are not staggered again
  genCastStats.real++
  genCastStats.frame++
  const pt = (p.planeT ??= new THREE.Triangle(new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()))
  pt.a.x = Number.NaN // left NaN by a collider that reports no triangle
  const far = collide(COL_FROM, COL_DIR, (speed * step * every * phase + radius) * st.k, false, pt)
  p.castLeft = speed * step * every * phase * st.k
  if (!far) {
    p.planeOk = false
    p.planeTri = false
    return null
  }
  p.planeP = (p.planeP ?? new THREE.Vector3()).copy(far.point)
  p.planeN = (p.planeN ?? new THREE.Vector3()).copy(far.normal)
  p.planeOk = true
  p.planeTri = !Number.isNaN(pt.a.x)
  return far.point.distanceTo(COL_FROM) <= reach * st.k ? far : null
}

/**
 * genCollide runs the collision block of the update program (d4423cf1, nofold trace lines
 * 13398-13760, infinite-library grenade-fireflies.md addenda 1-2) for particle p about to move by
 * `step` (dt . globalVelocityScale): 'kill' when it dies, 'moved' when the response placed it,
 * null when it hits nothing. Gated on enablePhysicsCollision, a free particle (state 0), and its
 * age past the grace collisionTimeDelay / lifetime (when the delay is over 0.01).
 *
 * The game tests the next position against the screen's depth buffer, a hit being within
 * collisionRadius of the surface there, with the normal rebuilt from three depth samples. The view
 * casts along the step (plus collisionRadius) against the map's surfaces instead (INFERRED
 * stand-in: it also meets surfaces the camera does not see).
 *
 * The cast cadence (`every`, genCastEvery / window.__it3dParticleCastEvery) is a distance budget,
 * not a step count (a step's length varies, GEN_STEP_MAX at most): every === 1 casts every step,
 * exactly the old path. Otherwise p.castLeft holds the world units of the cast corridor still known
 * clear; this step's travel is move = speed . step . k, and a real cast fires when castLeft < move
 * (at emission castLeft is 0, so the first check casts; a miss still tops it up, so the "no real
 * cast yet" state is the budget at 0, never the absence of a cached plane). It casts ahead by
 * L = (speed . step . every . phase + max(0, collisionRadius)) . k (phase the particle's emission
 * slot mod `every`, 1 for later casts: a burst's first casts spread over `every` different steps),
 * tops the budget up by L - max(0, collisionRadius) . k, and counts a hit for this step only
 * within this step's reach. A hit's surface is cached (its plane, and its hit triangle grown by
 * max(0, collisionRadius) . k) and the in-between steps test that: the segment's plane crossing
 * counts only inside the grown triangle, and a crossing outside it (a ledge, a crate's edge) casts
 * for real this step instead. A miss clears the cache; the in-between steps then spend the budget
 * with no plane to test. Every check spends move from the budget (floored at 0); any collision
 * response zeroes it so the next check casts along the new direction.
 *
 * The response is the program's:
 * - the attempts count up; past collisionBounceLimit, collisionBehavior 1 kills (age 1e6) and 2
 *   sticks it collisionOffset off the surface along the normal, its velocity zeroed (state 1);
 * - otherwise it bounces from that point: r = v - 2(v.n)n, then z . collisionBounce and x, y .
 *   collisionBounce . collisionBounceForward (game axes), moved on by half a step of the new
 *   velocity (L13649-13673);
 * - a particle left slower than 1e-5 stops, and dies if killInstanceWhenStopped and past the limit.
 */
/** A generator's collision fields, read once a genUpdate call (the same expressions as per particle). */
interface CollideFields {
  delay: number
  life: number
  radius: number
  bounceLimit: number
  behavior: number
  offset: number
  bounce: number
  forward: number
  killWhenStopped: boolean
}

const COLLIDE_FIELDS: CollideFields = { delay: 0, life: 0, radius: 0, bounceLimit: 0, behavior: 0, offset: 0, bounce: 0, forward: 0, killWhenStopped: false }

/** collideFields fills COLLIDE_FIELDS from generator pg (genUpdate, once a call, when it collides). */
function collideFields(pg: GeneratorParticles): CollideFields {
  const f = COLLIDE_FIELDS
  f.delay = flt(pg, 'collisionTimeDelay')
  f.life = flt(pg, 'lifetime')
  f.radius = Math.max(0, flt(pg, 'collisionRadius'))
  f.bounceLimit = ints(pg, 'collisionBounceLimit') | 0
  f.behavior = ints(pg, 'collisionBehavior') | 0
  f.offset = flt(pg, 'collisionOffset')
  f.bounce = flt(pg, 'collisionBounce')
  f.forward = flt(pg, 'collisionBounceForward')
  f.killWhenStopped = !!ints(pg, 'killInstanceWhenStopped')
  return f
}

/**
 * The collision check itself (genCollide's doc above); `cf` the generator's collision fields. The
 * caller has checked enablePhysicsCollision and localSpaceSimulation (once a step).
 */
function genCollide(cf: CollideFields, st: GenPlay, p: GenParticle, dt: number, step: number, collide: GenCollider, every: number): 'kill' | 'moved' | null {
  if (p.stuck) return null
  const delay = cf.delay
  const life = cf.life
  if (delay > 0.01 && life > 0 && p.age < delay / life) return null
  const speed = p.vel.length()
  const radius = cf.radius
  const reach = speed * step + radius
  if (speed <= 0 || reach <= 0) return null
  COL_FROM.copy(p.pos).applyQuaternion(GEN_H).multiplyScalar(st.k).add(st.world)
  COL_DIR.copy(p.vel).applyQuaternion(GEN_H).normalize()
  const move = speed * step * st.k // this step's travel, world units
  let hit: { point: THREE.Vector3; normal: THREE.Vector3 } | null = null
  if (every === 1) {
    genCastStats.real++
    genCastStats.frame++
    hit = collide(COL_FROM, COL_DIR, reach * st.k)
  } else if (p.castLeft < move) {
    // A real cast (a miss still tops the budget: the corridor is known clear).
    hit = genCastReal(st, p, speed, step, reach, radius, every, collide)
  } else {
    // In between: test the step's segment against the cached plane, no cast.
    genCastStats.plane++
    const pp = p.planeP
    const pn = p.planeN
    if (p.planeOk && pp && pn) {
      const denom = COL_DIR.dot(pn)
      if (denom !== 0) {
        const t = ((pp.x - COL_FROM.x) * pn.x + (pp.y - COL_FROM.y) * pn.y + (pp.z - COL_FROM.z) * pn.z) / denom
        if (t >= 0 && t <= reach * st.k) {
          COL_P.copy(COL_FROM).addScaledVector(COL_DIR, t)
          const pt = p.planeT
          // A cached plane whose triangle the caster did not report: a real cast this step, since
          // the edge test needs the triangle. Otherwise the crossing counts only inside the hit
          // triangle grown by the collision radius; outside it (past a ledge) a real cast instead.
          if (pt && p.planeTri && pt.closestPointToPoint(COL_P, COL_CLOSEST).distanceTo(COL_P) <= radius * st.k) {
            COL_PN.copy(pn)
            hit = COL_HIT
          } else hit = genCastReal(st, p, speed, step, reach, radius, every, collide)
        }
      }
    }
  }
  p.castLeft = Math.max(0, p.castLeft - move)
  if (!hit) return null
  p.castLeft = 0 // the response turned the particle: the next check casts along the new direction
  return genCollideResponse(cf, st, p, dt, hit)
}

/**
 * The collision response (d4423cf1 L13649-13673), from a hit found by a cast or a plane test:
 * attempts count up, past the limit behavior 1 kills and 2 sticks it; otherwise it bounces from
 * the hit point and moves on by half a step of the new velocity; left slower than 1e-5 it stops.
 */
function genCollideResponse(cf: CollideFields, st: GenPlay, p: GenParticle, dt: number, hit: { point: THREE.Vector3; normal: THREE.Vector3 }): 'kill' | 'moved' {
  // The normal in game axes, facing the incoming particle.
  COL_N.copy(hit.normal).applyQuaternion(GEN_HINV).normalize()
  if (COL_N.dot(p.vel) > 0) COL_N.negate()
  p.hits++
  const exceeded = p.hits > cf.bounceLimit
  const behavior = cf.behavior
  if (behavior === 1 && exceeded) return 'kill'
  p.pos.copy(hit.point).sub(st.world).divideScalar(st.k).applyQuaternion(GEN_HINV).addScaledVector(COL_N, cf.offset)
  if (behavior === 2 && exceeded) {
    p.vel.set(0, 0, 0)
    p.stuck = true
    return 'moved'
  }
  const b = cf.bounce
  const f = cf.forward
  p.vel.addScaledVector(COL_N, -2 * p.vel.dot(COL_N))
  p.vel.set(p.vel.x * f * b, p.vel.y * f * b, p.vel.z * b)
  p.pos.addScaledVector(p.vel, 0.5 * dt)
  if (p.vel.length() < GEN_STOPPED) {
    if (cf.killWhenStopped && exceeded) return 'kill'
    p.vel.set(0, 0, 0)
  }
  return 'moved'
}

/**
 * genUpdate advances play st's particles by dt (b0475d60, nofold trace of d4423cf1: the age, the
 * rotation, the scales, the motion, the color, the frame and intensity). Its input 1 is the chain's
 * word in the state buffer (b0475d60 687-690 load +20, 899 and 915 into input 1), here the chain
 * after this step's emission, as a unit. The listing converts the raw word with no 2^-32 scale
 * (docs/TODO.md, not yet followed); INFERRED that the update reads the word the same step wrote.
 */
export function genUpdate(pg: GeneratorParticles, st: GenPlay, dt: number, inputs: ArrayLike<number>, collide: GenCollider | null = null): void {
  // The per-call constants, hoisted out of the particle loop: every flt/ints/property read below
  // is fixed for the whole step, so it is read once with its exact expression (same defaults,
  // same ?? 0) and the float operations run in the same order as before.
  const properties = pg.properties
  const overallInstanceScale2 = properties?.overallInstanceScale2
  const overallInstanceScale = properties?.overallInstanceScale
  const instanceScaleY = properties?.instanceScaleY
  const instanceScaleX = properties?.instanceScaleX
  const noiseStrengthMultiplier = properties?.noiseStrengthMultiplier
  const gravityMultiplier = properties?.gravityMultiplier
  const maxParticleVelocityMagnitude = flt(pg, 'maxParticleVelocityMagnitude')
  const noiseFieldRadius = flt(pg, 'noiseFieldRadius')
  const noiseFieldSeed = ints(pg, 'noiseFieldSeed') | 0
  const noiseFieldScale = flt(pg, 'noiseFieldScale')
  const simulateGravity = ints(pg, 'simulateGravity')
  const simulateAirResistance = ints(pg, 'simulateAirResistance')
  const airResistance = flt(pg, 'airResistance')
  const simulateGlobalWind = ints(pg, 'simulateGlobalWind')
  const globalWindFriction = flt(pg, 'globalWindFriction')
  const globalVelocityScale = flt(pg, 'globalVelocityScale')
  const localSpaceSimulation = ints(pg, 'localSpaceSimulation')
  const scale3 = inputs[3]
  const scale4 = inputs[4]
  const seedUnit = genUnit(st.rng.x)
  const cam = st.cam
  const dtGvs = dt * globalVelocityScale
  const ageIn = st.age * st.ageScale
  // The cast cadence for this call (1 = exact, the old behavior); the live window switch shadows
  // the module value so the lead can A/B without a rebuild.
  const castEvery = typeof window !== 'undefined' ? (window as { __it3dParticleCastEvery?: number }).__it3dParticleCastEvery : undefined
  const every = typeof castEvery === 'number' ? Math.max(1, Math.floor(castEvery)) : genCastEvery
  // genCollide's own first gates (enablePhysicsCollision, not localSpaceSimulation) are fixed for
  // the step: checked once here, its fields read once.
  const cf = collide && ints(pg, 'enablePhysicsCollision') && !localSpaceSimulation ? collideFields(pg) : null
  // The properties that read only the step's shared inputs (genUniform) are computed once, with
  // the very inputs every particle would pass them: the same values.
  const sin = STEP_IN
  sin[0] = ageIn; sin[1] = seedUnit; sin[2] = 0; sin[3] = 0; sin[4] = scale3; sin[5] = scale4; sin[6] = cam; sin[7] = 0
  const uOverall2 = genUniform(overallInstanceScale2), vOverall2 = uOverall2 ? genProperty(pg, overallInstanceScale2, sin) : 0
  const uOverall = genUniform(overallInstanceScale), vOverall = uOverall ? genProperty(pg, overallInstanceScale, sin) : 0
  const uScaleY = genUniform(instanceScaleY), vScaleY = uScaleY ? genProperty(pg, instanceScaleY, sin) : 0
  const uScaleX = genUniform(instanceScaleX), vScaleX = uScaleX ? genProperty(pg, instanceScaleX, sin) : 0
  const uNoise = genUniform(noiseStrengthMultiplier), vNoise = uNoise ? genProperty(pg, noiseStrengthMultiplier, sin) : 0
  const uGravity = genUniform(gravityMultiplier), vGravity = uGravity ? genProperty(pg, gravityMultiplier, sin) : 0
  const look = lookFields(pg, sin)
  // A stuck particle (collision state 1) skips the forces and the collision (d4423cf1 L12903,
  // L13190, L13242, L13401: each gated on state 0).
  let w = 0
  const parts = st.particles
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    p.age += dt * p.inv
    if (!(p.age <= 1)) continue // killed
    const speed = p.vel.length()
    const uin = UIN
    uin[0] = ageIn; uin[1] = seedUnit; uin[2] = p.age; uin[3] = p.rand
    uin[4] = scale3; uin[5] = scale4; uin[6] = cam; uin[7] = sat(maxParticleVelocityMagnitude * speed)
    p.rot += p.rate * dt
    const overall = (uOverall2 ? vOverall2 : genProperty(pg, overallInstanceScale2, uin)) * (uOverall ? vOverall : genProperty(pg, overallInstanceScale, uin))
    p.sy = (uScaleY ? vScaleY : genProperty(pg, instanceScaleY, uin)) * overall
    p.sx = (uScaleX ? vScaleX : genProperty(pg, instanceScaleX, uin)) * overall
    const free = !p.stuck
    // The noise field (d4423cf1:12905-13184): within noiseFieldRadius of the emitter, v += dt/2 .
    // 42 . noiseStrengthMultiplier . the simplex gradient at (displacement + seed) . scale.
    if (free && noiseFieldRadius > 0 && noiseStrengthMultiplier && GEN_V.copy(p.pos).sub(st.origin).length() <= noiseFieldRadius) {
      const g = simplexGradient((p.pos.x - p.spawn.x + noiseFieldSeed) * noiseFieldScale, (p.pos.y - p.spawn.y + noiseFieldSeed) * noiseFieldScale, (p.pos.z - p.spawn.z + noiseFieldSeed) * noiseFieldScale)
      p.vel.addScaledVector(g, 0.5 * dt * 42 * (uNoise ? vNoise : genProperty(pg, noiseStrengthMultiplier, uin)))
    }
    // Gravity (L13203): vz += gravityMultiplier . -0.5 . gravity . dt.
    if (free && simulateGravity) p.vel.z += (uGravity ? vGravity : genProperty(pg, gravityMultiplier, uin)) * -0.5 * GEN_GRAVITY * dt
    // Air resistance (L13216-13241): the speed lost min(max(|v|^2 . dt/2 . airResistance, 0), |v|).
    if (free && simulateAirResistance) {
      const l = p.vel.length()
      const d = Math.min(Math.max(l * l * dt * 0.5 * airResistance, 0), l)
      if (l > 0) p.vel.multiplyScalar(1 - d / l)
    }
    // Global wind (L13263-13281): v = lerp(v, windVelocity . globalWindScale, sat(friction . dt)), the wind 0.
    if (free && simulateGlobalWind) p.vel.multiplyScalar(1 - sat(globalWindFriction * dt))
    // Collision (L13398-13760), before the move: a response places the particle itself.
    const hit = cf && collide ? genCollide(cf, st, p, dt, dtGvs, collide, every) : null
    if (hit === 'kill') continue
    // Position (L13785-13840): p += dt . v . globalVelocityScale; the local simulation moves the
    // local offset and places it at the emitter. A collision response has placed it already.
    if (hit === 'moved') {
      genLook(pg, look, p, uin)
      parts[w++] = p
      continue
    }
    if (localSpaceSimulation) {
      p.local.addScaledVector(p.vel, dtGvs)
      p.pos.copy(p.local).applyQuaternion(st.q).add(st.origin)
    } else {
      p.pos.addScaledVector(p.vel, dtGvs)
    }
    genLook(pg, look, p, uin)
    parts[w++] = p
  }
  parts.length = w
}

/** The update's inputs shared by every particle of a step (genUpdate's genUniform values read them). */
const STEP_IN = new Float64Array(8)

/**
 * A generator's look properties for one genUpdate call: each property, whether it is uniform over
 * the step (genUniform) and, when it is, its value at the step's shared inputs.
 */
interface LookFields {
  color: GeneratorColorProperty | undefined
  uColor: boolean
  vColor: number
  alpha: GeneratorProperty | undefined
  uAlpha: boolean
  vAlpha: number
  frame: GeneratorProperty | undefined
  uFrame: boolean
  vFrame: number
  intensity: GeneratorProperty | undefined
  uIntensity: boolean
  vIntensity: number
  alphaFrame: GeneratorProperty | undefined
  uAlphaFrame: boolean
  vAlphaFrame: number
}

const LOOK_FIELDS: LookFields = {
  color: undefined, uColor: false, vColor: 0, alpha: undefined, uAlpha: false, vAlpha: 0, frame: undefined, uFrame: false, vFrame: 0,
  intensity: undefined, uIntensity: false, vIntensity: 0, alphaFrame: undefined, uAlphaFrame: false, vAlphaFrame: 0,
}

/** lookFields fills LOOK_FIELDS for generator pg at the step's shared inputs `sin` (once a genUpdate call). */
function lookFields(pg: GeneratorParticles, sin: ArrayLike<number>): LookFields {
  const f = LOOK_FIELDS
  const properties = pg.properties
  // The color's scalar is read only for a color that is neither absent nor constant (genColor).
  f.color = pg.color
  f.uColor = genUniform(f.color)
  f.vColor = f.uColor && f.color && f.color.constant === undefined ? genProperty(pg, f.color, sin) : 0
  f.alpha = properties?.alphaProperty
  f.uAlpha = genUniform(f.alpha)
  f.vAlpha = f.uAlpha ? genProperty(pg, f.alpha, sin) : 0
  f.frame = properties?.baseMapFrameIndexProperty
  f.uFrame = genUniform(f.frame)
  f.vFrame = f.uFrame ? genProperty(pg, f.frame, sin) : 0
  f.intensity = properties?.particleIntensity
  f.uIntensity = genUniform(f.intensity)
  f.vIntensity = f.uIntensity ? genProperty(pg, f.intensity, sin) : 0
  f.alphaFrame = properties?.alphaMapFrameIndexInput
  f.uAlphaFrame = genUniform(f.alphaFrame)
  f.vAlphaFrame = f.uAlphaFrame ? genProperty(pg, f.alphaFrame, sin) : 0
  return f
}

/** genLook sets particle p's color, frames and intensity in place from its update inputs `uin`. */
function genLook(pg: GeneratorParticles, f: LookFields, p: GenParticle, uin: ArrayLike<number>): void {
  const cp = f.color
  const c = genColor(pg, !cp || cp.constant !== undefined ? 0 : f.uColor ? f.vColor : genProperty(pg, cp, uin))
  const a = f.uAlpha ? f.vAlpha : genProperty(pg, f.alpha, uin)
  // Packed into 8 bits a channel (L14043, x 255 truncated; the vertex program reads x 1/255),
  // written over p.color in place (it exists from genEmit).
  p.color[0] = Math.floor(sat(c[0]) * 255) / 255
  p.color[1] = Math.floor(sat(c[1]) * 255) / 255
  p.color[2] = Math.floor(sat(c[2]) * 255) / 255
  p.color[3] = Math.floor(sat(a) * 255) / 255
  p.frame = f.uFrame ? f.vFrame : genProperty(pg, f.frame, uin)
  p.intensity = f.uIntensity ? f.vIntensity : genProperty(pg, f.intensity, uin)
  p.alphaFrame = f.uAlphaFrame ? f.vAlphaFrame : genProperty(pg, f.alphaFrame, uin)
}

/** emissionWindow: how long generator `gen` emits (seconds); Infinity for a looping play. */
export function emissionWindow(gen: GeneratorEntry, loop: boolean): number {
  if (loop) return Infinity
  return gen.duration?.[1] > 0 ? gen.duration[1] : gen.maxLifetime || 0
}

/**
 * generatorSeconds: how long a play of `gen` can show particles once its effect starts: its delay,
 * its emission window, then its longest particle life (lifetime); bounded by GEN_PLAY_MAX.
 */
export function generatorSeconds(gen: GeneratorEntry): number {
  const life = Math.max(0, gen.particles?.floats?.lifetime?.[0] ?? 0)
  return Math.min(GEN_PLAY_MAX, Math.max(0, gen.delay?.[0] ?? 0) + emissionWindow(gen, false) + life)
}

/** genDispatch is one dispatch's draw: the chain steps once and input 1 is that draw as a unit. */
function genDispatch(st: GenPlay): void {
  st.rng.x = genNext(st.rng.x)
  st.sysRand = genUnit(st.rng.x)
  st.dispatches++
}

/** newPlay is a play of seed `seed` at world point `world`, its anchor's scale `k`. */
export function newPlay(world: THREE.Vector3, k: number, seed: number, ageScale = 1, team: THREE.Color | null = null, colorOverrides: ObjectColorOverrides | null = null): GenPlay {
  const s = seed >>> 0 || 1
  return { world: world.clone(), k, origin: new THREE.Vector3(), q: new THREE.Quaternion(), age: -1, seed: s, rng: { x: s },
    dispatches: 0, sysRand: 0, tick: 0, accum: 0, lastEmit: 0, burst: false, particles: [], emitted: 0, ageScale, team, colorOverrides, cam: 0 }
}

/**
 * stepPlay advances play st by dt (the first step, from age -1, takes it to 0 whatever dt): the
 * initial burst once (e5af2dbb: min(initialParticleCount, max_count)), the continuous emission
 * within its window (410cd8eb: int(emissionRate . (accumulated - last emitted)), at most
 * max_count - alive), then the update.
 */
export function stepPlay(gen: GeneratorEntry, st: GenPlay, dt: number, scaleA: number, scaleB: number, loop: boolean, collide: GenCollider | null = null): void {
  const pg = gen.particles
  if (st.age < 0) dt = 0
  st.age = Math.max(0, st.age) + dt
  const max = Math.min(ints(pg, 'max_count') | 0, GEN_CAPACITY)
  const ins = INS_SCRATCH
  ins[0] = 0; ins[1] = 0; ins[2] = 0; ins[3] = scaleA; ins[4] = scaleB; ins[5] = 0
  if (!st.burst) {
    st.burst = true
    genDispatch(st) // e5af2dbb 608-611: drawn before its particle loop
    const initial = ints(pg, 'initialParticleCount') | 0
    if (initial > 0 && max > 0) genEmit(pg, st, Math.min(initial, max), ins)
  }
  // A tick inside the emission window is a non-kill dispatch of 410cd8eb (INFERRED: the window's
  // end stands for the kill flag, cbGeneratorComputeConstants +156): it draws whether it emits or
  // not. Where max_count binds, the room left (max - alive) still counts deaths at step ends.
  // The dispatches run on a fixed grid of the play's age (GEN_DISPATCH), not on the steps: every
  // grid tick this step reached is one dispatch at the tick's age, so the chain, the births and
  // their draws depend only on (seed, age), and a scrubbed frame shows what playing through would.
  const window = emissionWindow(gen, loop)
  const lastTick = Math.floor(st.age / GEN_DISPATCH + 1e-6)
  for (; st.tick <= lastTick; st.tick++) {
    const tickAge = st.tick * GEN_DISPATCH
    if (!(tickAge < window)) { st.tick = lastTick + 1; break }
    genDispatch(st)
    st.accum = tickAge
    const ein = EIN_SCRATCH
    ein[0] = tickAge * st.ageScale; ein[1] = st.sysRand; ein[2] = 0; ein[3] = scaleA; ein[4] = scaleB; ein[5] = 0
    const n = Math.min(Math.floor(genProperty(pg, pg.properties?.emissionRate, ein) * (st.accum - st.lastEmit)), max - st.particles.length)
    if (n > 0) {
      st.lastEmit = st.accum
      genEmit(pg, st, n, ins, tickAge)
    }
  }
  const upd = UPD_SCRATCH
  upd[0] = 0; upd[1] = 0; upd[2] = 0; upd[3] = scaleA; upd[4] = scaleB
  genUpdate(pg, st, dt, upd, collide)
}

/**
 * advancePlay steps st to `age` (seconds), GEN_STEP_MAX at most a step; `collide` the scene's cast
 * for colliding generators. With `untilMs` (a `performance.now()` deadline) it stops between whole
 * steps once the deadline has passed and more than one step is left (after one step at least,
 * so a late play always moves on): the steps it takes are the
 * same ones an unbounded call takes, so a play finished over several frames ends in the same state.
 */
export function advancePlay(gen: GeneratorEntry, st: GenPlay, age: number, scaleA: number, scaleB: number, loop: boolean, collide: GenCollider | null = null, untilMs = Number.POSITIVE_INFINITY): void {
  if (st.age < 0) stepPlay(gen, st, 0, scaleA, scaleB, loop, collide)
  while (st.age < age - 1e-9) {
    stepPlay(gen, st, Math.min(GEN_STEP_MAX, age - st.age), scaleA, scaleB, loop, collide)
    // At least one step a call, so a late play always moves on.
    if (untilMs !== Number.POSITIVE_INFINITY && age - st.age > GEN_STEP_MAX && performance.now() >= untilMs) return
  }
}

/**
 * The screen's catch-up budget for plays far behind their age (a seek lands in the middle of
 * blasts: each play is simulated from its start, its colliding sparks casting against map cubes
 * not built yet; 221 ms on one Streets seek frame, 2026-11-29). While `beginGenCatchUp(ms)` holds,
 * catching up stops at the deadline and the late plays draw where they got to, finishing over the
 * next frames. Off by default (`endGenCatchUp`): the video export and the first draw run exact.
 */
const genCatchUp = { untilMs: Number.POSITIVE_INFINITY }

/** beginGenCatchUp: this frame's plays catch up for at most `ms` of wall time from now. */
export function beginGenCatchUp(ms: number): void {
  genCatchUp.untilMs = performance.now() + ms
}

/** endGenCatchUp: catch-up is unbounded again (the export's frames, tests). */
export function endGenCatchUp(): void {
  genCatchUp.untilMs = Number.POSITIVE_INFINITY
}

/**
 * catchUpBounded: whether this update is the screen's (between `beginGenCatchUp` and
 * `endGenCatchUp`), where other per-item catch-up work may also spread over frames (`shots3d`'s
 * shot paths); false for the export's frames and the first draw, which must be exact.
 */
export function catchUpBounded(): boolean {
  return genCatchUp.untilMs !== Number.POSITIVE_INFINITY
}


function genQuad(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0]), 3))
  g.setIndex([0, 1, 2, 2, 1, 3])
  return g
}

// GEN_VERTEX: aea262c1. The basis (lines 787-938, the switch on billboardType): 0 the camera's
// right and up; 1 A = normalize(cross(d, up, or X when |d.up| >= 0.99)), B = normalize(cross(A, d)),
// d the camera-to-particle direction; 2 A = the velocity's direction, B = cross(A, d); 3 those two
// mixed by d.up. The corner (939-962) turned by the rotation, times the size along A and B. The
// fades: smoothsteps of the camera distance between nearFadeFalloffRange and farFadeFalloffRange,
// raised to their reductions. Centers and velocities are world space (the view's, y up).
export const GEN_VERTEX = /* glsl */ `
attribute vec3 aCenter;
attribute vec4 aShape;
attribute vec3 aVel;
attribute vec4 aColor;
attribute vec4 aExtra;
uniform int uBillboard;
uniform float uScale;
uniform vec4 uAnim;
uniform vec4 uFade;
uniform vec2 uFadeFar;
varying vec4 vColor;
varying vec4 vC1;
varying vec2 vT3;
varying float vAge;
float satDiv(float n, float d) {
  if (d == 0.0) return n > 0.0 ? 1.0 : 0.0;
  return clamp(n / d, 0.0, 1.0);
}
void main() {
  float t5 = position.x;
  float t1 = position.y;
  vec3 d = normalize(aCenter - cameraPosition);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 A = right;
  vec3 B = up;
  if (uBillboard == 1) {
    vec3 h = abs(d.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    A = normalize(cross(d, h));
    B = normalize(cross(A, d));
  } else if (uBillboard == 2 || uBillboard == 3) {
    vec3 v = aVel / max(length(aVel), 1e-6);
    vec3 c = cross(v, d);
    A = v;
    B = c;
    if (uBillboard == 3) { A = mix(v, c, d.y); B = mix(c, v, d.y); }
  }
  float a = (t5 - 0.5) * aShape.y;
  float b = (0.5 - t1) * aShape.z;
  float cr = cos(aShape.w), sr = sin(aShape.w);
  float p = (a * cr - b * sr) * aShape.x;
  float q = (b * cr + a * sr) * aShape.x;
  vec3 pos = aCenter + p * A + q * B;
  float dist = distance(aCenter, cameraPosition) / uScale;
  float n = satDiv(dist - uFade.x, uFade.y - uFade.x);
  float f = satDiv(dist - uFadeFar.x, uFadeFar.y - uFadeFar.x);
  float nf = n * n * (3.0 - 2.0 * n) * (1.0 - uFade.z) + uFade.z;
  float ff = f * f * (3.0 - 2.0 * f) * (uFade.w - 1.0) + 1.0;
  vColor = vec4(aColor.rgb, aColor.a * nf * ff);
  vC1 = vec4(t5, t1, aExtra.x, aExtra.y);
  vT3 = aExtra.zw;
  vAge = uAnim.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
}`

// GEN_FRAGMENT: the pixel programs' material (ae28c478 lines 683-790; da5eb560 nofold L668-908):
// the UV turned by the map's rotation then transformed; the layer a random one
// (assignRandomTexture), or the frame index advanced by the animation rate (60 frames a second of
// animRate); the color COLOR0 x intensity x the palette at the base's red (v = 1) or the base's rgb
// (its red thrice when single channel); the alpha the alpha map's (red or alpha) or the base's
// (green when single channel, else alpha) x COLOR0.a x the particle opacity; x (1 - metallic).
// Then the exposure (40495cc7 pixel 70ef7e59 lines 792-852, infinite-library shader-input-ledger.md
// §7.1): with useExposureOverride the color takes only exposureAmount of the view's exposure,
// lerp(raw, raw x pvExposure, exposureAmount); onyx applies the view's exposure after every
// material, so uExposure is that lerp divided by it (`genExposure`).
export const GEN_FRAGMENT = /* glsl */ `
#ifdef GEN_LIT
#ifndef LIT_NO_ENV
#include <cube_uv_reflection_fragment>
uniform sampler2D uEnv;
#endif
uniform vec3 uSunDir;
uniform vec3 uSun;
#endif
uniform float uExposure;
uniform sampler2D uBase;
uniform sampler2D uAlpha;
uniform sampler2D uPalette;
uniform vec3 uLayers;
uniform vec4 uBaseXf;
uniform vec4 uAlphaXf;
uniform vec4 uFrames;
uniform vec4 uAnim;
uniform vec4 uFlags;
uniform vec4 uOpts;
uniform vec2 uPal;
varying vec4 vColor;
varying vec4 vC1;
varying vec2 vT3;
varying float vAge;
vec2 turned(float r, vec2 c) {
  if (r == 1.0) return vec2(1.0 - c.y, c.x);
  if (r == 2.0) return vec2(c.y, 1.0 - c.x);
  if (r == 3.0) return vec2(1.0 - c.x, 1.0 - c.y);
  return c;
}
float layerOf(float fc, float index, float rate) {
  if (uOpts.z > 0.5) return floor(vC1.z * fc);
  if (fc == 1.0 || fc <= 0.0) return 0.0;
  float t4 = rate * 60.0 * vAge;
  float t = (fc * index - fract(t4) + t4) / fc;
  float f = fract(abs(t));
  return (t >= -t ? f : -f) * fc;
}
vec4 sheet(sampler2D t, float layers, vec2 uv, float layer) {
  float l = clamp(floor(layer + 0.5), 0.0, layers - 1.0);
  return texture2D(t, vec2(fract(uv.x), (l + fract(uv.y)) / layers));
}
void main() {
  vec2 c = vC1.xy;
  vec4 S = sheet(uBase, uLayers.x, turned(uFlags.x, c) * uBaseXf.xy + uBaseXf.zw, layerOf(uFrames.x, vC1.w, uAnim.x));
  vec3 rgb = uFlags.z > 0.5 ? S.rrr : S.rgb;
  if (uOpts.y > 0.5) {
    float l = clamp(floor(layerOf(uFrames.z, uFrames.w, uAnim.z) + 0.5), 0.0, uLayers.z - 1.0);
    rgb = texture2D(uPalette, vec2(clamp(S.r, 0.0, 1.0), (l + 1.0 - uPal.y) / uLayers.z)).rgb;
  }
  float a = uFlags.z > 0.5 ? S.g : S.a;
  if (uOpts.x > 0.5) {
    vec4 M = sheet(uAlpha, uLayers.y, turned(uFlags.y, c) * uAlphaXf.xy + uAlphaXf.zw, layerOf(uFrames.y, vT3.x, uAnim.y));
    a = uFlags.w > 0.5 ? M.r : M.a;
  }
  float alpha = clamp(a * vColor.a * uOpts.w, 0.0, 65504.0);
  if (alpha <= 0.0) discard;
  vec3 col = max(vColor.rgb * vT3.y * rgb * (1.0 - uPal.x), 0.0) * uExposure;
#ifdef GEN_LIT
  // GEN_LIT_SHADERS: the albedo times the light at the particle, no emissive term. The quad's normal
  // is the camera's back (the billboard faces the eye); the probe's irradiance at it (roughness 1)
  // and the sun's N.L, as the lit particle pools read them (particleDraw3d ParticleLight).
  vec3 Nb = normalize(vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]));
#ifdef LIT_NO_ENV
  vec3 irr = vec3(0.0);
#else
  vec3 irr = textureCubeUV(uEnv, Nb, 1.0).rgb;
#endif
  col *= irr + uSun * clamp(dot(Nb, normalize(uSunDir)), 0.0, 1.0);
#endif
  gl_FragColor = vec4(col, alpha);
}`

/**
 * GEN_LIT_SHADERS: particle-template generator shaders whose pixel programs light the albedo, with no
 * emissive term. CONFIRMED (`libtool dxslice <listing> -from sample:baseMap_texture_textureIndex
 * -comp 0 -factors`): 325f9a65's ef0b4975 and 41d7388d's 2daaed5d multiply the base by point, spot
 * and shadowed spot lights, the sun through its cascade shadow, the air probes and sky colors, then
 * pvExposure. They are the Frag's surface debris 62830502 (generator 1, the rock chunks 569eefdc;
 * generator 0). SUBSTITUTIONS (the lit particle pools' own): the probe at the effect for the air
 * probes and sky, the sun unshadowed, no cluster lights, the normal map not read (the quad faces the
 * camera), roughness 1.
 */
export const GEN_LIT_SHADERS: ReadonlySet<string> = new Set(['325f9a65', '41d7388d'])

/** genLit: generator `gen` is drawn lit (`GEN_LIT_SHADERS`). */
export function genLit(gen: Pick<GeneratorEntry, 'shader'>): boolean {
  return GEN_LIT_SHADERS.has(gen.shader)
}

interface GenPool {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>
  center: THREE.InstancedBufferAttribute
  shape: THREE.InstancedBufferAttribute
  vel: THREE.InstancedBufferAttribute
  color: THREE.InstancedBufferAttribute
  extra: THREE.InstancedBufferAttribute
  n: number
  /** Its program is linked (`linkThenShow`): until then the pool is written but not drawn. */
  ready: boolean
  /** A lit pool (`genLit`): its last play's anchor, where its probe is read. */
  at: THREE.Vector3 | null
}

const NO_OPTS: GenPlayOptions = {}
const POS = new THREE.Vector3()
const ROT = new THREE.Quaternion()
const SCL = new THREE.Vector3()
const V = new THREE.Vector3()
const ORIGIN = new THREE.Vector3()

/**
 * GeneratorPools — the particle generators a layer draws: each play (a generator started at an
 * anchor) simulated to its age and written into its generator's instanced quad. `begin` and `end`
 * frame a drawn frame; a play not drawn in a frame is dropped at its `end`.
 */
export class GeneratorPools {
  private readonly root: THREE.Object3D
  private readonly prefix: string
  private quad: THREE.BufferGeometry | null = null
  private readonly pools = new Map<GeneratorEntry, GenPool | null>()
  /** The generators whose non-looping plays run whole on the GPU (genGpuPool3d); made with their CPU pool. */
  private readonly gpu = new Map<GeneratorEntry, GenGpuPool>()
  /** The generators whose LOOPING plays run whole on the GPU (a second GenGpuPool, `loops` layers only). */
  private readonly gpuLoop = new Map<GeneratorEntry, GenGpuPool>()
  /** GPU generators that met a looping play with no loop pool (counted once each in genGpuStats.reasons.loopPlay). */
  private readonly loopSeen = new Set<GeneratorEntry>()
  /** This layer's plays loop (placed level effects): its GPU generators get a loop pool at load too. */
  private readonly loops: boolean
  private readonly plays = new Map<string, GenPlay>()
  private readonly seen = new Set<string>()
  private written = 0
  /** Per generator, its CPU cost row (`effectCost3d`), made at its first measured play. */
  private readonly costs = new Map<GeneratorEntry, CostRow>()
  /** The scene's cast the colliding generators (enablePhysicsCollision) test against; null: none collide. */
  private readonly collide: GenCollider | null

  /** Every additive generator of this layer is kept out of the bloom (`genNoBloom`; the shield break's sparks). */
  private readonly noBloom: boolean

  /** The scene's sun and probes the lit generators (`genLit`) read; null: they draw unlit (no light given). */
  private readonly light: ParticleLight | null

  constructor(root: THREE.Object3D, prefix: string, collide: GenCollider | null = null, loops = false, noBloom = false, light: ParticleLight | null = null) {
    this.light = light
    this.root = root
    this.prefix = prefix
    this.collide = collide
    this.loops = loops
    this.noBloom = noBloom
  }

  begin(): void {
    // The per-frame real-cast count rolls into the largest seen, then starts over.
    genCastStats.maxFrame = Math.max(genCastStats.maxFrame, genCastStats.frame)
    genCastStats.frame = 0
    for (const p of this.pools.values()) if (p) p.n = 0
    this.seen.clear()
    this.written = 0
    // The lead's live A/B check: the same object every frame, not a copy.
    if (typeof window !== 'undefined') (window as { __it3dParticleCasts?: typeof genCastStats }).__it3dParticleCasts = genCastStats
    if (typeof window !== 'undefined') (window as { __it3dGenGpu?: typeof genGpuStats }).__it3dGenGpu = genGpuStats
  }

  end(): void {
    for (const k of this.plays.keys()) if (!this.seen.has(k)) this.plays.delete(k)
    for (const g of this.gpu.values()) g.end()
    for (const g of this.gpuLoop.values()) g.end()
    for (const p of this.pools.values()) {
      if (!p) continue
      // Count and visibility together: an empty pool is out of every pass (its program's full
      // setup per pass per frame otherwise), the pending link keeps it hidden while it links.
      setGeometryInstanceCount(p.mesh, p.n, p.ready)
      // A lit pool's light, every frame: its GPU pool shares these uniforms (its plays write no p.n).
      if (p.at && this.light) {
        litSun(p.mesh.material, this.light.sun())
        litEnv(p.mesh.material, this.light.envAt(p.at))
      }
      // No array per pool per frame (`end` runs every frame for every pool).
      if (p.n) p.center.needsUpdate = p.shape.needsUpdate = p.vel.needsUpdate = p.color.needsUpdate = p.extra.needsUpdate = true
    }
  }

  /** count: the particles written this frame (all pools). */
  get count(): number {
    return this.written
  }

  /** prepare makes generator `gen`'s pool now (at load, so the warm-up compiles and draws it), not at its first play. */
  prepare(gen: GeneratorEntry, files: EffectFiles): void {
    if (gen.kind === 'particles') this.poolOf(gen, files)
  }

  private poolOf(gen: GeneratorEntry, files: EffectFiles): GenPool | null {
    if (this.pools.has(gen)) return this.pools.get(gen) ?? null
    const pg = gen.particles
    const tex = pg.textures ?? {}
    const base = tex.baseMap
    if (gen.kind !== 'particles' || !base) {
      console.warn('replay 3D: particle generator not drawn (no base map)', gen.name)
      this.pools.set(gen, null)
      return null
    }
    const alpha = tex.alphaMap
    const palette = tex.paletteMap
    const t = (x: IdleTexture) => files.texture(x.file, x.srgb)
    const xf = (k: string) => (pg.floats?.[k] ? new THREE.Vector4(flt(pg, k, 0), flt(pg, k, 1), flt(pg, k, 2), flt(pg, k, 3)) : new THREE.Vector4(1, 1, 0, 0))
    const I = (k: string) => ints(pg, k) | 0
    // gen.blend is weapons.GeneratorEntry.Blend, read from the generator's own efge +0x64
    // (lib_generators.go: `Blend: g.AlphaBlend`), the same efgeAlphaBlendModes rank the particle
    // table below carries (beam.go's beamGenOffBlend is the same 0x64 offset and beamGenAlphaBlends
    // names the same ranks in the same order: opaque, additive, multiply, alpha_blend, ...).
    const blendEntry = particleBlendOf(gen.blend)
    const lit = genLit(gen) && !!this.light
    const material = new THREE.ShaderMaterial({
      vertexShader: GEN_VERTEX,
      fragmentShader: GEN_FRAGMENT,
      uniforms: {
        uBillboard: { value: I('billboardType') },
        uScale: { value: 1 },
        uFade: { value: new THREE.Vector4(flt(pg, 'nearFadeFalloffRange', 0), flt(pg, 'nearFadeFalloffRange', 1), flt(pg, 'nearFadeFalloffReduction'), flt(pg, 'farFadeFalloffReduction')) },
        uFadeFar: { value: new THREE.Vector2(flt(pg, 'farFadeFalloffRange', 0), flt(pg, 'farFadeFalloffRange', 1)) },
        uBase: { value: t(base) },
        uAlpha: { value: t(alpha ?? base) },
        uPalette: { value: t(palette ?? base) },
        uLayers: { value: new THREE.Vector3(Math.max(1, base.layers), Math.max(1, (alpha ?? base).layers), Math.max(1, (palette ?? base).layers)) },
        uBaseXf: { value: xf('baseMap_texture_transform') },
        uAlphaXf: { value: xf('alphaMap_texture_transform') },
        uFrames: { value: new THREE.Vector4(I('baseMap_texture_frameCount'), I('alphaMap_texture_frameCount'), I('paletteMap_texture_frameCount'), flt(pg, 'paletteMapFrameIndexInput')) },
        uAnim: { value: new THREE.Vector4(flt(pg, 'baseMapAnimRate'), flt(pg, 'alphaMapAnimRate'), flt(pg, 'paletteMapAnimRate'), 0) },
        uFlags: { value: new THREE.Vector4(I('baseMapRotation'), I('alphaMapRotation'), I('baseMapSingleChannelColor') ? 1 : 0, I('alphaMapUseRedChannel') ? 1 : 0) },
        uOpts: { value: new THREE.Vector4(alpha ? 1 : 0, palette ? 1 : 0, I('assignRandomTexture') ? 1 : 0, flt(pg, 'particleOpacity')) },
        uPal: { value: new THREE.Vector2(flt(pg, 'inputMetallic'), 0.5) },
        uExposure: { value: 1 },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSun: { value: new THREE.Vector3(0, 0, 0) },
        uEnv: { value: null },
      },
      defines: lit ? { GEN_LIT: '', LIT_NO_ENV: '' } : {},
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendEquation: blendEntry.equation,
      blendSrc: blendEntry.src,
      blendDst: blendEntry.dst,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    })
    drawOnce(material)
    // A lit pool takes its probe now, before its program is linked and its GPU pool clones it: the
    // probe's cube-UV defines are part of the program (litEnv), so they are in the warm-up's link.
    if (lit) {
      litSun(material, this.light!.sun())
      litEnv(material, this.light!.envAt(ORIGIN))
    }
    // The view's exposure is known only at draw time (the auto exposure moves it every frame).
    const override = I('useExposureOverride') !== 0
    const amount = flt(pg, 'exposureAmount')
    if (override) material.onBeforeRender = (renderer) => {
      material.uniforms.uExposure.value = genExposure(amount, renderer.toneMappingExposure)
    }
    this.quad ??= genQuad()
    const g = new THREE.InstancedBufferGeometry()
    g.setAttribute('position', this.quad.getAttribute('position'))
    g.setIndex(this.quad.index)
    const attr = (name: string, n: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(GEN_CAPACITY * n), n).setUsage(THREE.DynamicDrawUsage)
      g.setAttribute(name, a)
      return a
    }
    const pool: GenPool = {
      mesh: new THREE.Mesh(g, material), center: attr('aCenter', 3), shape: attr('aShape', 4), vel: attr('aVel', 3),
      color: attr('aColor', 4), extra: attr('aExtra', 4), n: 0, ready: true, at: lit ? new THREE.Vector3() : null,
    }
    g.instanceCount = 0
    pool.mesh.frustumCulled = false
    pool.mesh.renderOrder = 10
    pool.mesh.visible = false
    pool.mesh.castShadow = pool.mesh.receiveShadow = false
    pool.mesh.name = `${this.prefix}:${gen.name}`
    if (genNoBloom(gen, this.noBloom)) noBloomMeshes.add(pool.mesh)
    this.root.add(pool.mesh)
    this.pools.set(gen, pool)
    warmDrawn.add(pool.mesh)
    // Made at its first play, after the load's warm-up: link off the main thread before it draws,
    // as the particle pools do (a grenade's generator linked inside a draw after ready, 0.8 s on
    // Empyrean, 2.3 s on Breaker, 2026-11-30).
    // A no-bloom pool is also drawn on its own (`noBloomMeshes`, postFx3d): that program too
    // (a grenade's sparks linked it 3.7 s after ready, Breaker 2026-11-30).
    pool.ready = linkThenShow(pool.mesh, () => { pool.ready = true }, noBloomMeshes.has(pool.mesh), 'particle-generator')
    this.gpuOf(gen, material)
    return pool
  }

  /**
   * play draws play `key` of generator `gen` at `anchor` (world space, its contents in GLB axes)
   * `age` seconds after it started; `loop` keeps it emitting. True while the play has particles or
   * is still to emit (or to start).
   */
  play(key: string, gen: GeneratorEntry, files: EffectFiles, anchor: THREE.Matrix4, age: number, seed: number, loop: boolean, scaleA = 1, scaleB = 1, opts: GenPlayOptions = NO_OPTS): boolean {
    const cost = costStart()
    if (!cost) return this.playTimed(key, gen, files, anchor, age, seed, loop, scaleA, scaleB, opts)
    const before = this.written
    const r = this.playTimed(key, gen, files, anchor, age, seed, loop, scaleA, scaleB, opts)
    // The generator's CPU cost (`effectCost3d`), nested inside the row of the effect that played it.
    let row = this.costs.get(gen)
    if (!row) this.costs.set(gen, (row = costRow(`gen:${this.prefix}`, gen.name, gen.kind)))
    costEnd(row, cost, this.written - before, undefined, opts.cameraDistance ?? NaN)
    return r
  }

  private playTimed(key: string, gen: GeneratorEntry, files: EffectFiles, anchor: THREE.Matrix4, age: number, seed: number, loop: boolean, scaleA: number, scaleB: number, opts: GenPlayOptions): boolean {
    if (age < 0) return true
    if (!loop && age >= GEN_PLAY_MAX) return false
    const made = !this.pools.has(gen)
    const pool = this.poolOf(gen, files)
    if (!pool) return false
    // A pool its first play made (a miss: `prepare` it at load) names the play that made it, so a
    // LATE POOLS line says which effect and role to prepare: a generator's name is shared by many
    // effects (4a31718a by about a dozen; Lattice, nit56 2026-12-02).
    if (made) pool.mesh.name += ` (${key.split(':').slice(0, 2).join(':')})`
    pool.at?.setFromMatrixPosition(anchor)
    // A play of a GPU generator: its row in the generator's one pass (no CPU particles); a looping
    // play in the generator's loop pool, when this layer made one.
    const gpu = loop ? this.gpuLoop.get(gen) : this.gpu.get(gen)
    // A GPU generator's looping plays without a loop pool stay on its CPU pool: counted once a generator (reasons.loopPlay).
    if (loop && !gpu && this.gpu.has(gen) && !this.loopSeen.has(gen)) {
      this.loopSeen.add(gen)
      genGpuStats.reasons.loopPlay = (genGpuStats.reasons.loopPlay ?? 0) + 1
    }
    // A pool whose program did not link keeps its plays (linkFailed: reported, never routed to the CPU).
    if (gpu && !gpu.failed) return gpu.play(key, anchor, age, seed, scaleA, scaleB, opts)
    this.seen.add(key)
    anchor.decompose(POS, ROT, SCL)
    const k = Math.max(SCL.x, SCL.y, SCL.z) || 1
    let st = this.plays.get(key)
    let startAtCurrentTime = false
    if (!st || age < st.age || (loop && age - st.age > RESIM_GAP)) {
      const window = emissionWindow(gen, loop)
      st = newPlay(POS, k, seed, opts.normalizedAge && window > 0 && Number.isFinite(window) ? 1 / window : 1, opts.team ?? null, opts.colorOverrides ?? null)
      this.plays.set(key, st)
      startAtCurrentTime = loop && age > RESIM_GAP
    }
    if (opts.team) st.team = opts.team
    if (opts.colorOverrides) st.colorOverrides = opts.colorOverrides
    st.cam = opts.cameraDistance === undefined ? 0 : genCameraInput(gen.particles, opts.cameraDistance / k)
    // The emitter in the play's frame: its offset, and its rotation in game axes.
    st.origin.copy(POS).sub(st.world).divideScalar(st.k).applyQuaternion(GEN_HINV)
    st.q.copy(GEN_HINV).multiply(ROT).multiply(GEN_H)
    if (startAtCurrentTime) {
      // A looping play first drawn well into its life: warmed up over the particles' lifetime, so a
      // paused or scrubbed frame shows the particles playing through would leave alive, not none.
      stepPlay(gen, st, 0, scaleA, scaleB, true, this.collide)
      st.age = age - Math.min(age, Math.max(0, gen.maxLifetime || 0))
      // Its dispatch grid resumes at the warm-up's start (the ticks before it are not run).
      st.tick = Math.ceil(st.age / GEN_DISPATCH - 1e-6)
      st.accum = st.lastEmit = st.tick * GEN_DISPATCH
    }
    advancePlay(gen, st, age, scaleA, scaleB, loop, this.collide, genCatchUp.untilMs)
    if (st.age < age - 1e-9) genCastStats.late++ // drawn behind its age this frame (__it3dParticleCasts.late)
    this.write(pool, gen.particles, st)
    return st.age < emissionWindow(gen, loop) || st.particles.length > 0
  }

  /**
   * write appends play st's particles to pool: world centers, sizes, velocities (turned by the
   * emitter when billboardInLocalSpace), and COLOR0 before the fades: (lerp(c, 1, sat(override
   * mode)) x the override colors (white)) x lerp(particleTint, 1, sat(tint mode)), the modes 0 when
   * tintInsteadOfReplace (aea262c1 nofold L1027-1183).
   */
  private write(pool: GenPool, pg: GeneratorParticles, st: GenPlay): void {
    const u = pool.mesh.material.uniforms
    u.uScale.value = st.k
    u.uAnim.value.w = st.age
    const t74 = sat(ints(pg, 'tintInsteadOfReplace') ? 0 : ints(pg, 'particleColorOverrideMode') | 0)
    const t76 = sat(ints(pg, 'tintInsteadOfReplace') ? 0 : ints(pg, 'tintColorOverrideMode') | 0)
    // The override slots' colors (colorOverrides[mode]): the team slot (3) the play's team, slots
    // 1 and 2 the owner object's own two Forge FX colors (null, or no owner: white, as a Spartan or
    // weapon owner with no FX component gives for the game's own rule). The color and the tint each
    // multiply by their mode's slot (5128ab9a:1033-1090: a team-colored spark reads
    // colorOverrides[3] twice).
    const slot = (mode: number, a: number) => {
      if (mode === 3 && st.team) return [st.team.r, st.team.g, st.team.b][a]
      if ((mode === 1 || mode === 2) && st.colorOverrides) {
        const c = st.colorOverrides[mode - 1]
        if (c) return c[a]
      }
      return 1
    }
    const cm = ints(pg, 'particleColorOverrideMode') | 0
    const tm = ints(pg, 'tintColorOverrideMode') | 0
    const tint = [0, 1, 2].map((a) => ((1 - flt(pg, 'particleTint', a)) * t76 + flt(pg, 'particleTint', a)) * slot(tm, a) * slot(cm, a))
    const pal = u.uPalette.value as THREE.Texture
    const img = pal?.image as { height?: number } | undefined
    const rows = img?.height ? img.height / Math.max(1, (u.uLayers.value as THREE.Vector3).z) : 0
    ;(u.uPal.value as THREE.Vector2).y = rows ? 0.5 / rows : 0.5
    const local = !!ints(pg, 'billboardInLocalSpace')
    for (const p of st.particles) {
      if (pool.n >= GEN_CAPACITY) return
      const i = pool.n++
      this.written++
      V.copy(p.pos).applyQuaternion(GEN_H).multiplyScalar(st.k).add(st.world)
      pool.center.setXYZ(i, V.x, V.y, V.z)
      pool.shape.setXYZW(i, p.size * st.k, p.sx, p.sy, p.rot)
      V.copy(p.vel)
      if (local) V.applyQuaternion(st.q)
      V.applyQuaternion(GEN_H)
      pool.vel.setXYZ(i, V.x, V.y, V.z)
      const c = p.color
      pool.color.setXYZW(i, (t74 * (1 - c[0]) + c[0]) * tint[0], (t74 * (1 - c[1]) + c[1]) * tint[1],
        (t74 * (1 - c[2]) + c[2]) * tint[2], t74 * (1 - c[3]) + c[3])
      pool.extra.setXYZW(i, p.rand, p.frame, p.alphaFrame, p.intensity)
    }
  }

  /** gpuOf makes generator gen's GPU pool beside its CPU pool when it is eligible (counted in genGpuStats). */
  private gpuOf(gen: GeneratorEntry, material: THREE.ShaderMaterial): void {
    const why = genGpuOff() ? ['off'] : genGpuReasons(gen.particles)
    if (!why.length && genGpuCap(gen.particles) > GEN_GPU_MAX_CAP) why.push('maxCountAboveGpuMax')
    // A long emission window keeps only the ONE-SHOT plays on the CPU (their births are a table of at
    // most GEN_EMIT_MAX_SECONDS); a loop's births are a closed form of any age, so its pool is still made.
    const longOnly = !why.length && emissionWindow(gen, false) > GEN_EMIT_MAX_SECONDS
    if (longOnly) why.push('emissionWindowLong')
    if (why.length) {
      genGpuStats.cpu++
      genGpuStats.reasons[why[0]] = (genGpuStats.reasons[why[0]] ?? 0) + 1
      if (!longOnly) return
    } else {
      this.gpu.set(gen, this.gpuPool(gen, material, false))
      genGpuStats.gpu++
    }
    if (!this.loops) return
    // A looping layer's GPU generator: its loops' pool made now too (in the warm-up), unless its loops cannot run there.
    const loopWhy = genGpuLoopReasons(gen.particles)
    if (loopWhy.length) {
      genGpuStats.reasons[loopWhy[0]] = (genGpuStats.reasons[loopWhy[0]] ?? 0) + 1
      return
    }
    this.gpuLoop.set(gen, this.gpuPool(gen, material, true))
    genGpuStats.gpuLoop++
  }

  /** gpuPool makes one GenGpuPool of generator `gen` (its one-shot or its loop plays), added and warm-drawn. */
  private gpuPool(gen: GeneratorEntry, material: THREE.ShaderMaterial, loop: boolean): GenGpuPool {
    this.quad ??= genQuad()
    const g = new GenGpuPool(gen, material, this.quad, loop)
    g.mesh.name = `${this.prefix}:gpu${loop ? '-loop' : ''}:${gen.name}`
    if (genNoBloom(gen, this.noBloom)) noBloomMeshes.add(g.mesh)
    drawOnce(g.mesh.material)
    this.root.add(g.mesh)
    warmDrawn.add(g.mesh)
    linkThenShow(g.mesh, () => {}, noBloomMeshes.has(g.mesh), 'particle-generator-gpu')
    return g
  }

  dispose(): void {
    for (const g of this.gpu.values()) { noBloomMeshes.delete(g.mesh); g.dispose() }
    this.gpu.clear()
    for (const g of this.gpuLoop.values()) { noBloomMeshes.delete(g.mesh); g.dispose(); genGpuStats.gpuLoop = Math.max(0, genGpuStats.gpuLoop - 1) }
    this.gpuLoop.clear()
    for (const p of this.pools.values()) {
      if (!p) continue
      noBloomMeshes.delete(p.mesh)
      p.mesh.removeFromParent()
      p.mesh.geometry.dispose()
      p.mesh.material.dispose()
    }
    this.pools.clear()
    this.plays.clear()
    this.quad?.dispose()
    this.quad = null
  }
}

/** genSeed: a play's seed from a shot's seed, the generator's index and a rank (never 0: the chain would stay at 0). */
export function genSeed(seed: number, gi: number, rank: number): number {
  return ((Math.imul((seed | 0) ^ 0x9e3779b9, 2654435761) + gi * 40503 + rank * 977) >>> 0) || 1
}
