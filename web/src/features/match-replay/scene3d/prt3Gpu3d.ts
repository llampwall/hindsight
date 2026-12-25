// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * prt3Gpu3d.ts — A LOOPING prt3 SYSTEM'S PARTICLES AS A PURE FUNCTION OF (system, loop, index, time),
 * for the GPU (genGpuStep3d's design applied to `simulateSystem`).
 *
 * `simulateSystem` (weaponIdleEffects3dModel.ts) needs no state from frame to frame: particle k of
 * loop L is born at a closed-form time, and its whole state at age a is `particleAt`'s closed form of
 * its inputs. So unlike a generator (genGpuStep3d, a stepped simulation over state textures), a prt3
 * system needs no pass at all: one instance per (loop back b, index k) evaluates everything in the
 * vertex program from uniforms, the property records (`packPrt3`) and the curve tables (one row of
 * CURVE_TABLE_STEPS + 1 samples per multi-spline curve, the same tables `curveValue` reads).
 *
 * THE SAME AS THE CPU: the loop phase (the seed's shift), the per-loop emission (starting count,
 * births at (n + 0.5) / rate, MAX_PER_SYSTEM a loop), the lifespans, the lookback, the killed-with-
 * event rule, and particleAt's spawn, travel and properties.
 * DIFFERENT, BY DESIGN: the randoms are genDraw's (the GPU generators' scheme, particleRandom3d) keyed
 * by (seedOf3(seed, rank, L), k, j) instead of unitHash(seedOf2(seedOf4(seed, rank, L, k), j)), so
 * individual particles differ while every distribution is the same; and the CPU's MAX_LIVE_PER_SYSTEM
 * cap (the oldest particles dropped past 512) is the newest MAX_LIVE_PER_SYSTEM / MAX_PER_SYSTEM loops
 * here (whole oldest loops dropped). A system that lives forever keeps the CPU's cap exactly: every
 * loop counts by the same rule, so a particle counts the younger ones in closed form and draws only
 * while fewer than MAX_LIVE_PER_SYSTEM are younger (up to MAX_LOOKBACK_LOOPS + 1 loops a play).
 * The ring (shape 2) and the translational offset follow particleAt and spawnOffset; a curve without
 * a table is evaluated exactly from its pieces (`exactRow`).
 *
 * ONE-SHOT PLAYS (a scheduled event's burst, a triggered play: simulateSystem's `once`): the play row
 * says so (uP3Once). Then there is one loop, L = 0, unshifted, its time the seconds since the play
 * started, with no wraparound: only loop 0's particles (instances past the first MAX_PER_SYSTEM draw
 * nothing), killed-with-event particles die at the event's end, and a system whose emission rate is
 * a curve over the system's age (`ageRate`, the sparks 0eda6192) emits on simulateSystem's
 * 1/60 s grid instead (bit 32): instance MAX_PER_SYSTEM + n * gridC + j is step n's birth j, the
 * step's count floor(rate(n) * step + random). DIFFERENT, BY DESIGN: the CPU keeps the newest
 * MAX_PER_SYSTEM grid births of the window; the GPU keeps every one (the grid is sized at load).
 *
 * `prt3GpuReasons` names everything this port does not cover; such a system keeps the CPU path
 * (counted in window.__it3dPrt3Gpu). `PRT3_GPU_GLSL` is the vertex-side function; `prt3GpuMirror`
 * is its TS twin (the test's reference against `simulateSystem`).
 */
import { genDraw, GEN_DRAW_GLSL } from './particleRandom3d'
import {
  APPEARANCE_BITMAP_VERTICAL, APPEARANCE_INTENSITY_ALPHA, APPEARANCE_RANDOM_MIRROR_U, APPEARANCE_RANDOM_MIRROR_V, APPEARANCE_RANDOM_ROTATION,
  startingRotation, CURVE_TABLE_STEPS, EMITTER_INSIDE_SHAPE, EMITTER_OVERRIDE_DIRECTION, FN_CONSTANT, FN_IDENTITY, FN_MULTI_SPLINE, IN_CAMERA_DISTANCE, IN_EMISSION_TIME,
  IN_GAME_TIME, IN_PARTICLE_AGE, IN_PARTICLE_VELOCITY, IN_SCALE_A, IN_SCALE_B, IN_SYSTEM_AGE, IN_SYSTEM_RANDOM, MAX_LIVE_PER_SYSTEM, MAX_LOOKBACK_LOOPS,
  MAX_PER_SYSTEM, OVERRIDE_TEAM, PARTICLE_BW_POINT_SCALE, SHAPE_CUBE, SYSTEM_KILLED_WITH_EVENT, SYSTEM_LIVE_FOREVER, SYSTEM_NO_VELOCITY, curveAt, curveTable,
  VELOCITY_FLOOR, eventSeconds, launchSpeed, movementDrag, movementRotationalDrag, particleBWPoint, seedOf3, unitHash, type CurveSegment, type EffectInputs, type IdleSystem, type LiveParticle, type ParticleFunction,
} from './weaponIdleEffects3dModel'

/** The property slots the port evaluates, in record order, with particleAt's fallback when absent. */
export const PRT3_PROPS = [
  ['emissionRadius', 0], ['velocity', 0], ['lifespan', 1], ['intensity', 1], ['scale', 1], ['size', 0], ['scaleX', 1],
  ['scaleY', 1], ['aspectRatio', 1], ['alpha', 1], ['alpha2', 1], ['alphaBlackPoint', 0], ['alphaWhitePoint', 1],
  ['rotation', 0], ['rotationRate', 0], ['paletteAnimation', 0], ['frameIndex', 0], ['animationRate', 0],
  ['startingCount', 0], ['emissionRate', 0], ['tint', 0], ['tint2', 0], ['emissionAngle', 0], ['translationalOffset', 0],
] as const
export const PRT3_SLOT: Record<string, number> = Object.fromEntries(PRT3_PROPS.map(([n], i) => [n, i]))
/** Texels (vec4) a property record takes. */
export const PRT3_REC = 3
/** The most gradient stops a tint carries on the GPU. */
export const PRT3_STOPS = 4
/** Curve table width (texels a row). */
export const PRT3_CURVE_W = CURVE_TABLE_STEPS + 1
/** The most loops a GPU system draws at once (the CPU's 512-particle cap in whole loops). */
export const PRT3_MAX_LOOPS = Math.max(1, Math.floor(MAX_LIVE_PER_SYSTEM / MAX_PER_SYSTEM))

/** simulateSystem's RATE_STEP (weaponIdleEffects3dModel): the birth grid of an age-rate one-shot. */
export const PRT3_RATE_STEP = 1 / 60
/** The most instances a one-shot play's age-rate grid takes (start particles plus grid births). */
export const PRT3_GRID_MAX = PRT3_MAX_LOOPS * MAX_PER_SYSTEM

/** ageRateOf: system `s`'s emission rate when a one-shot play reads it on the grid (simulateSystem's `ageRate`), else null. */
function ageRateOf(s: IdleSystem): ParticleFunction | null {
  const f = s.emitter.properties.emissionRate
  return f && f.input === IN_SYSTEM_AGE && f.type !== FN_CONSTANT ? f : null
}

/** The samples a curve without a table is bounded over, and the margin on its span (a peak between samples). */
const EXACT_BOUND_SAMPLES = 4096
const EXACT_BOUND_MARGIN = 0.05

/** curveSpan: a curve's [lo, hi] on [0, 1]: its table's, or for an exact curve its samples and piece ends widened by the margin; null when not finite. */
function curveSpan(seg: readonly CurveSegment[]): [number, number] | null {
  const table = curveTable(seg)
  let lo = Infinity, hi = -Infinity
  const at = (y: number) => { lo = Math.min(lo, y); hi = Math.max(hi, y) }
  if (table) { for (const y of table) at(y); return [lo, hi] }
  if (!exactRow(seg)) return null
  for (let i = 0; i <= EXACT_BOUND_SAMPLES; i++) at(curveAt(seg, i / EXACT_BOUND_SAMPLES))
  for (const s of seg) for (const x of [s.end, s.start ?? NaN]) {
    if (!(x >= 0 && x <= 1)) continue
    for (const e of [x - 1e-7, x, x + 1e-7]) if (e >= 0 && e <= 1) at(curveAt(seg, e))
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null
  const m = (hi - lo) * EXACT_BOUND_MARGIN
  return [lo - m, hi + m]
}

/**
 * rateBound: the most rate function `f` reaches on the GPU (its curves' span on [0, 1]), null when not
 * bounded here. A modifier adds or multiplies an input in [0, 1] (a random, an age, the pool's effect
 * scales of 1): its bound widens by 1, or stays (a positive bound times at most 1).
 */
function rateBound(f: ParticleFunction): number | null {
  if (f.modifier && (f.modifier !== 1 && f.modifier !== 2 || CURVE_INPUT_OUTSIDE.has(f.modifierInput ?? 0))) return null
  // A range input outside [0, 1] would mix the two curves past their span.
  if (f.ranged && CURVE_INPUT_OUTSIDE.has(f.rangeInput)) return null
  let lo = 0, hi = 1
  if (f.type === FN_MULTI_SPLINE) {
    const c = f.curves ?? []
    if (c.length === 0) return f.modifier === 1 ? 1 : 0
    const spans = (f.ranged && c.length > 1 ? [c[0], c[1]] : [c[0]]).map((seg) => curveSpan(seg))
    if (spans.some((r) => !r)) return null
    lo = Math.min(...spans.map((r) => r![0])); hi = Math.max(...spans.map((r) => r![1]))
  } else if (f.type !== FN_IDENTITY) return null
  const top = Math.max(0, f.min + (f.max - f.min) * lo, f.min + (f.max - f.min) * hi)
  return f.modifier === 1 ? top + 1 : top
}

/** gridOf: an age-rate one-shot's grid for event seconds `d`: births a step at most (c) and the last step (n). */
function gridOf(f: ParticleFunction, d: number): { c: number; n: number } | null {
  const r = rateBound(f)
  if (r === null) return null
  return { c: Math.ceil(r * PRT3_RATE_STEP), n: Math.floor(d / PRT3_RATE_STEP) }
}

/** Emission shapes `particleAt` decodes that this port does not: line, cylinder (the tube, 2, the globe, 1, and debris, 6, are ported). */
const SHAPES_NOT_PORTED = new Set([7, 10])
const SHAPE_RING = 2
const SHAPE_GLOBE = 1
/**
 * Emission shape 6, Z-15's "debris": the globe's position and no direction of its own (`shapeSpawn`).
 * The exe's spawn (dispatcher 0x14099e27c, shape byte at emitter +0x19) sends it to 0x14110d560, a
 * point of the unit-vector table 0x143b5e6a0 times the radius (inside: times a random's root,
 * 0x1424bb0e2); GPU systems spawn on that same CPU path (the spawn compute d0c4797a only copies the
 * records). It packs as the globe with the emission direction kept. In a world-coordinate system the
 * spawner then drops it onto the ground (particleAt's ground snap, a ray against the map): the vertex
 * program has no map to cast against, so such a system keeps the CPU path (`debrisGround`).
 */
const SHAPE_DEBRIS = 6
/**
 * Pack bits past the first six: 64 ring, 128 the ring keeps the emitter's direction, 256 lives forever,
 * 512 translational offset, 1024 globe, 2048 a velocity of exactly 0 spawns at VELOCITY_FLOOR (`launchSpeed`).
 */
const BIT_RING = 64, BIT_OVERRIDE_DIR = 128, BIT_FOREVER = 256, BIT_OFFSET = 512, BIT_GLOBE = 1024, BIT_SPEED_FLOOR = 2048
/** A lifespan standing for "forever" on the GPU (finite, so float32 uniforms stay exact). */
const FOREVER = 1e30
/** System inputs that are the same in every loop (simulateSystem's `si`): a function of only these gives every loop the same count. */
const LOOP_INVARIANT_INPUTS = new Set([IN_SYSTEM_AGE, IN_SCALE_A, IN_SCALE_B, IN_CAMERA_DISTANCE])

/** loopInvariant: whether property `f`, read with the system inputs, is the same in every loop. */
function loopInvariant(f: ParticleFunction | undefined): boolean {
  if (!f) return true
  if (f.type === FN_CONSTANT && !f.ranged && !f.modifier) return true
  const inputs = [f.input, ...(f.ranged ? [f.rangeInput] : []), ...(f.modifier ? [f.modifierInput ?? 0] : [])]
  return inputs.every((k) => LOOP_INVARIANT_INPUTS.has(k))
}

/** countFloor: the least a loop-invariant count property can read (0 when not a plain constant). */
function countFloor(f: ParticleFunction | undefined): number {
  if (!f || f.type !== FN_CONSTANT || f.modifier) return 0
  return Math.max(0, f.ranged ? Math.min(f.min, f.max) : f.min)
}
/** Inputs a curve may read on the GPU: its value is in [0, 1] there, so the table covers it (else the CPU evaluates the curve exactly). */
const CURVE_INPUT_OUTSIDE = new Set([IN_CAMERA_DISTANCE, IN_GAME_TIME, IN_SCALE_A, IN_SCALE_B, IN_PARTICLE_VELOCITY])

/** The off switch: `window.__it3dPrt3GpuOff = true` before a load keeps every prt3 system on the CPU (a lead A/B switch). */
export function prt3GpuOff(): boolean {
  return typeof window !== 'undefined' && (window as { __it3dPrt3GpuOff?: boolean }).__it3dPrt3GpuOff === true
}

/**
 * The live counters (window.__it3dPrt3Gpu): systems prepared per path at load, and per reason (the
 * first) why a system keeps the CPU path. `drawn`: whether a GPU pool was made this load (prt3GpuPool3d;
 * the placed level and Forge object effects only, the weapon idle effects still count eligibility alone).
 */
export const prt3GpuStats = { gpu: 0, cpu: 0, reasons: {} as Record<string, number>, drawn: false }
if (typeof window !== 'undefined') (window as { __it3dPrt3Gpu?: typeof prt3GpuStats }).__it3dPrt3Gpu = prt3GpuStats

/** prt3GpuReset zeroes the counters: once a load, before the layers' `prepareEffects` (`ActionScene3d`). */
export function prt3GpuReset(): void {
  prt3GpuStats.gpu = prt3GpuStats.cpu = 0
  prt3GpuStats.reasons = {}
  prt3GpuStats.drawn = false
}

/** prt3GpuCount records system `s`'s path (`prepareEffects`, once a pool); returns whether it is GPU-eligible. */
export function prt3GpuCount(s: IdleSystem, once: boolean): boolean {
  const r = prt3GpuOff() ? ['off'] : prt3GpuReasons(s, once)
  if (r.length === 0) { prt3GpuStats.gpu++; return true }
  prt3GpuStats.cpu++
  prt3GpuStats.reasons[r[0]] = (prt3GpuStats.reasons[r[0]] ?? 0) + 1
  return false
}

/**
 * exactRow: a curve `curveTable` keeps exact (a jump between pieces, a steep power piece) as one curve
 * row for exact evaluation on the GPU (curveAt and pieceInput): the piece count, then per piece end,
 * start, width, exponent, coefficient count and the coefficients (highest power first). Null when it
 * does not fit a row or holds a non-finite number.
 */
export function exactRow(segs: readonly CurveSegment[]): Float64Array | null {
  const vals = [segs.length]
  for (const s of segs) vals.push(s.end, s.start ?? 0, s.width ?? 0, s.exponent ?? 1, s.coefs.length, ...s.coefs)
  if (segs.length === 0 || vals.length > PRT3_CURVE_W || vals.some((v) => !Number.isFinite(v))) return null
  return Float64Array.from(vals)
}

/** fnReasons: why property function `f` cannot be evaluated on the GPU (empty: it can). */
function fnReasons(name: string, f: ParticleFunction): string[] {
  const out: string[] = []
  const inputs = [f.input, ...(f.ranged ? [f.rangeInput] : []), ...(f.modifier ? [f.modifierInput ?? 0] : [])]
  if (f.type === FN_MULTI_SPLINE) {
    const c = f.curves ?? []
    if (c.slice(0, 2).some((seg) => !curveTable(seg) && !exactRow(seg))) out.push(`curveExact:${name}`)
    if (CURVE_INPUT_OUTSIDE.has(f.input)) out.push(`curveInput:${name}`)
  } else if (f.type !== FN_IDENTITY && f.type !== FN_CONSTANT) out.push(f.type === 3 ? `periodic:${name}` : `fnType${f.type}:${name}`)
  if (f.colors && f.colors.length > PRT3_STOPS) out.push(`gradientStops:${name}`)
  if (inputs.some((k) => !Number.isFinite(k))) out.push(`input:${name}`)
  return out
}

/**
 * prt3GpuReasons: every reason system `s` keeps the CPU path (empty: the GPU path covers it). `once`:
 * some placement plays it once (a trigger, a scheduled event), so its age-rate grid must fit.
 */
export function prt3GpuReasons(s: IdleSystem, once: boolean): string[] {
  const out: string[] = []
  const p = s.emitter.properties
  const e = s.emitter
  const ageRate = once ? ageRateOf(s) : null
  if (ageRate) {
    // The longest the event can last (eventSeconds' max over ranks) sizes the grid.
    const g = gridOf(ageRate, Math.max(1e-3, Math.max(s.eventDuration[0] || 1, s.eventDuration[1] || 0)))
    if (!g) out.push('rateGridFunction')
    else if (MAX_PER_SYSTEM + (g.n + 1) * g.c > PRT3_GRID_MAX) out.push('rateGridSize')
  }
  if (s.render.model) out.push('mesh')
  if (p.emissionRate?.input === IN_GAME_TIME) out.push('gameTimeRate')
  if (s.flags & SYSTEM_LIVE_FOREVER) {
    // A one-shot's age-rate grid keeps every birth on the GPU but the newest MAX_PER_SYSTEM on the CPU:
    // with particles that never die, the difference stays on screen.
    if (ageRate) out.push('liveForeverGrid')
    // The CPU keeps the newest MAX_LIVE_PER_SYSTEM of up to MAX_LOOKBACK_LOOPS + 1 loops; the GPU
    // counts the newer loops' particles in closed form, which needs the same count rule every loop.
    else if (!(s.flags & SYSTEM_KILLED_WITH_EVENT) && !(loopInvariant(p.startingCount) && loopInvariant(p.emissionRate))) out.push('liveForeverLoopCount')
  }
  const mc = p.maxCount
  if (mc && !(mc.type === FN_CONSTANT && Math.max(mc.min, mc.ranged ? mc.max : mc.min) <= 0 && !mc.modifier)) out.push('maxCount')
  if (SHAPES_NOT_PORTED.has(e.shape)) out.push(`shape${e.shape}`)
  // Shape 6 in a world-coordinate system snaps to the ground at spawn (a ray against the map, particleAt).
  if (e.shape === SHAPE_DEBRIS && s.coordinateSystem === 0) out.push('debrisGround')
  if (e.accelerationStart && e.accelerationEnd && !(s.flags & SYSTEM_NO_VELOCITY)) out.push('selfAcceleration')
  // The physics movement's gravity and rotational drag run in particleAt only (gravityOffset,
  // movementRotationalDrag); the GPU step has the drag alone.
  if (e.movementGravity && !(s.flags & SYSTEM_NO_VELOCITY)) out.push('movementGravity')
  if (movementRotationalDrag(s) > 0) out.push('rotationalDrag')
  if (e.tintOverrideMode === OVERRIDE_TEAM || e.tint2OverrideMode === OVERRIDE_TEAM) out.push('teamTint')
  for (const [name] of PRT3_PROPS) {
    const f = p[name]
    // particleAt reads the emission angle only for a decoded shape, the offset only with an ending interpolant.
    if (name === 'emissionAngle' && e.shape !== SHAPE_RING) continue
    if (name === 'translationalOffset' && !e.endingInterpolant) continue
    if (f) out.push(...fnReasons(name, f))
  }
  return out
}

/** A system's GPU data: the property records, the curve rows, and its constants. */
export interface Prt3Pack {
  /** PRT3_PROPS.length x PRT3_REC vec4s: (type | -1, input, min, max), (rangeInput | -1, modifier, modifierInput, fallback), (row0, row1 | -1, stops, 0). */
  props: Float32Array
  /** rows x PRT3_CURVE_W floats (one curve's table a row; R channel). */
  curves: Float32Array
  rows: number
  /** PRT3_STOPS x 2 tints (tint, tint2) x rgb: a single color in stop 0 (stops 1), a gradient's stops. */
  stops: Float32Array
  /** Event seconds (the loop), loops drawn, flags (bit 0 killed, 1 no velocity, 2 cube, 3 sprayer, 4 cube inside, 5 age-rate grid on a one-shot). */
  d: number
  loops: number
  bits: number
  /** The longest lifespan (simulateSystem's `longest`), and an age-rate one-shot's grid: births a step at most, last step (0, 0: none). */
  longest: number
  gridC: number
  gridN: number
  appearance: number
  sizeScale: number
  dir: [number, number, number]
  perpU: [number, number, number]
  perpW: [number, number, number]
  start: [number, number, number]
  /** The ending interpolant (the spawn point lerps start to end by translationalOffset; bit 512), else start. */
  end: [number, number, number]
  axisScale: [number, number, number]
  /** The emitter's own movement block's drag (1/s, `movementDrag`), 0 for none. */
  drag: number
}

const unit = (x: number, y: number, z: number): [number, number, number] => {
  const l = Math.hypot(x, y, z)
  return l > 1e-9 ? [x / l, y / l, z / l] : [1, 0, 0]
}

/** packPrt3: system `s`'s GPU data (rank: its index in its effect, for its event's duration). Only for a system prt3GpuReasons clears. */
export function packPrt3(s: IdleSystem, rank: number): Prt3Pack {
  const p = s.emitter.properties
  const props = new Float32Array(PRT3_PROPS.length * PRT3_REC * 4)
  const rows: Float64Array[] = []
  const stops = new Float32Array(PRT3_STOPS * 2 * 3)
  PRT3_PROPS.forEach(([name, fallback], slot) => {
    const o = slot * PRT3_REC * 4
    const f = p[name]
    props.set([-1, 0, 0, 0, -1, 0, 0, fallback, -1, -1, 0, 0], o)
    if (!f) return
    const tint = name === 'tint' || name === 'tint2'
    let type = f.type
    let min = f.min, max = f.max
    if (tint) {
      // colorPropertyAt: a gradient's value is its function on [0, 1] (unitRange); a single color is constant.
      const t = name === 'tint' ? 0 : 1
      const cs = f.colors && f.colors.length >= 2 ? f.colors : [f.color ?? [1, 1, 1]]
      cs.slice(0, PRT3_STOPS).forEach((c, i) => stops.set(c, (t * PRT3_STOPS + i) * 3))
      props[o + 10] = cs.length >= 2 ? Math.min(cs.length, PRT3_STOPS) : 1
      min = 0; max = 1
      if (cs.length < 2) { props.set([-1, 0, 0, 0], o); return }
    }
    let row0 = -1, row1 = -1, exact = 0
    // A curve's row: its table, else its pieces for exact evaluation (exactRow; bit 1 row0, bit 2 row1).
    const rowOf = (seg: readonly CurveSegment[], bit: number) => {
      const table = curveTable(seg)
      if (!table) exact |= bit
      return rows.push(table ?? exactRow(seg)!) - 1
    }
    if (type === FN_MULTI_SPLINE) {
      const c = f.curves ?? []
      if (c.length === 0) { type = FN_CONSTANT; min = 0; max = 0 }
      else {
        row0 = rowOf(c[0], 1)
        if (f.ranged && c.length > 1) row1 = rowOf(c[1], 2)
      }
    }
    // An empty multi-spline is 0 before its modifier (propertyAt): a constant 0 with none.
    const empty = f.type === FN_MULTI_SPLINE && type === FN_CONSTANT
    props.set([type, f.input, min, max, f.ranged && !empty ? f.rangeInput : -1, empty ? 0 : f.modifier ?? 0, f.modifierInput ?? 0, fallback, row0, row1, props[o + 10], exact], o)
  })
  const curves = new Float32Array(Math.max(1, rows.length) * PRT3_CURVE_W)
  rows.forEach((r, i) => curves.set(r, i * PRT3_CURVE_W))
  const e = s.emitter
  const d = eventSeconds(s, rank)
  const forever = (s.flags & SYSTEM_LIVE_FOREVER) !== 0
  const life = forever ? FOREVER : p.lifespan ? Math.max(Math.abs(p.lifespan.min), Math.abs(p.lifespan.max)) : 1
  const killed = (s.flags & SYSTEM_KILLED_WITH_EVENT) !== 0
  const back = killed ? 0 : Math.min(MAX_LOOKBACK_LOOPS, Math.ceil(life / d))
  // Forever: simulateSystem keeps the newest MAX_LIVE_PER_SYSTEM of every loop back to
  // MAX_LOOKBACK_LOOPS; a full loop holds at least `least`, so no loop past 1 + ceil(cap / least) keeps one.
  const least = Math.min(MAX_PER_SYSTEM, Math.floor(countFloor(p.startingCount)) + Math.floor(d * countFloor(p.emissionRate)))
  const loops = forever && !killed ? Math.min(back + 1, least > 0 ? 1 + Math.ceil(MAX_LIVE_PER_SYSTEM / least) : back + 1) : Math.min(back + 1, PRT3_MAX_LOOPS)
  const offset = !!(e.endingInterpolant && p.translationalOffset)
  const dir = unit(e.direction[0], e.direction[1], e.direction[2])
  const near = Math.abs(dir[0]) < 0.9
  const ax = near ? 1 : 0, ay = near ? 0 : 1
  const u = unit(-dir[2] * ay, dir[2] * ax, dir[0] * ay - dir[1] * ax)
  const w: [number, number, number] = [dir[1] * u[2] - dir[2] * u[1], dir[2] * u[0] - dir[0] * u[2], dir[0] * u[1] - dir[1] * u[0]]
  const ageRate = ageRateOf(s)
  const grid = ageRate ? gridOf(ageRate, d) : null
  const bits = (killed ? 1 : 0) | (s.flags & SYSTEM_NO_VELOCITY ? 2 : 0) | (e.shape === SHAPE_CUBE ? 4 : 0) | (e.shape === 0 ? 8 : 0) |
    ((e.emitterFlags ?? 0) & EMITTER_INSIDE_SHAPE ? 16 : 0) | (ageRate ? 32 : 0) | (e.shape === SHAPE_RING ? BIT_RING : 0) |
    ((e.emitterFlags ?? 0) & EMITTER_OVERRIDE_DIRECTION || e.shape === SHAPE_DEBRIS ? BIT_OVERRIDE_DIR : 0) | (forever ? BIT_FOREVER : 0) | (offset ? BIT_OFFSET : 0) |
    (e.shape === SHAPE_GLOBE || e.shape === SHAPE_DEBRIS ? BIT_GLOBE : 0) |
    (!(s.flags & SYSTEM_NO_VELOCITY) && launchSpeed(0, e.billboard) !== 0 ? BIT_SPEED_FLOOR : 0)
  const start = [...e.startingInterpolant] as [number, number, number]
  return {
    props, curves, rows: Math.max(1, rows.length), stops, d, loops, bits, longest: life,
    gridC: grid?.c ?? 0, gridN: grid?.n ?? 0, appearance: e.appearance,
    sizeScale: s.sizeScale || 1, dir, perpU: u, perpW: w, start,
    end: offset ? [...e.endingInterpolant!] as [number, number, number] : start,
    axisScale: [...e.axisScale] as [number, number, number], drag: movementDrag(s),
  }
}

/** The frame's uniforms of one play of a system: the loop it is in and the time into that loop (CPU, float64). */
export interface Prt3Frame { loop: number; tau0: number; seedRank: number; t: number; scaleA: number; scaleB: number; cam: number; once: boolean; fromStart?: boolean }

/**
 * prt3Frame: simulateSystem's loop phase at time t for (seed, rank) (the same shift), null before the
 * start. `once` (seconds on t's clock, simulateSystem's `once`): a one-shot play from then, loop 0
 * unshifted; null too once nothing of it can be alive (past its event, or past the event and the
 * longest life). `fromStart` (simulateSystem's `fromStart`, a loop only): t is the seconds since the
 * loop was made, so loop 0 starts at 0, unshifted, and no loop before it draws (the play row's
 * uP3Once -1).
 */
export function prt3Frame(pack: Prt3Pack, t: number, seed: number, rank: number, inputs: EffectInputs, once: number | null = null, fromStart = false): Prt3Frame | null {
  const begun = fromStart && once === null
  const shifted = once !== null ? t - once : begun ? t : t + unitHash(seedOf3(seed, rank, 1)) * pack.d
  if (shifted < 0) return null
  if (once !== null && shifted >= ((pack.bits & 1) ? pack.d : pack.d + PRT3_RATE_STEP + pack.longest)) return null
  const loop = once !== null ? 0 : Math.floor(shifted / pack.d)
  return { loop, tau0: shifted - loop * pack.d, seedRank: Math.imul(Math.imul(0x811c9dc5 ^ (seed | 0), 0x01000193) ^ (rank | 0), 0x01000193), t,
    scaleA: inputs.scaleA, scaleB: inputs.scaleB, cam: inputs.cameraDistance, once: once !== null, fromStart: begun }
}

/**
 * The instances one play of a system draws: a loop's, loops x MAX_PER_SYSTEM; a one-shot's (`once`),
 * MAX_PER_SYSTEM, or with an age-rate grid MAX_PER_SYSTEM start particles plus the grid's births.
 */
export const prt3Instances = (pack: Prt3Pack, once = false) =>
  !once ? pack.loops * MAX_PER_SYSTEM : MAX_PER_SYSTEM + (pack.bits & 32 ? (pack.gridN + 1) * pack.gridC : 0)

/**
 * Input modes of the evaluator: a particle's now, its life's (age 0), its spawn's, the system's
 * (simulateSystem's `si`), and a grid step's rate (`rateInput`: the system's, its age at the step).
 */
const M_PARTICLE = 0, M_LIFE = 1, M_SPAWN = 2, M_SYSTEM = 3, M_RATE = 4
/** The grid step count's random index (genDraw's `index`: step n is GRID_KEY + n). */
const GRID_KEY = 0x40000000
const SYS_INDEX = 0xffffffff

/**
 * prt3GpuMirror: PRT3_GPU_GLSL's prt3Particle in TS (float64), instance `i` of a play at frame `f`;
 * fills `o` and returns true when the particle is alive. The test's reference, never the runtime's.
 */
export function prt3GpuMirror(pack: Prt3Pack, f: Prt3Frame, i: number, o: LiveParticle): boolean {
  const per = MAX_PER_SYSTEM
  const once = f.once
  const grid = once && (pack.bits & 32) !== 0
  if (once && !grid && i >= per) return false
  const b = once ? 0 : Math.floor(i / per), k = once ? i : i % per
  const d = pack.d
  const L = f.loop - b
  if (f.fromStart && L < 0) return false
  const tau = f.tau0 + b * d
  const ps = Math.imul(f.seedRank ^ (L | 0), 0x01000193) >>> 0
  let ageNorm = 0, born = 0, rateTs = 0, speed = 0
  const rnd = (j: number) => genDraw(ps, k, j)
  const inp = (m: number, x: number): number => {
    if (m === M_RATE) {
      if (x === IN_SYSTEM_AGE) return Math.min(1, Math.max(0, rateTs / d))
      m = M_SYSTEM
    }
    if (m === M_SYSTEM) {
      if (x === IN_SYSTEM_AGE) return 0
      if (x === IN_SYSTEM_RANDOM) return genDraw(ps, SYS_INDEX, 3)
      if (x === IN_SCALE_A) return f.scaleA
      if (x === IN_SCALE_B) return f.scaleB
      if (x === IN_CAMERA_DISTANCE) return f.cam
      if (x === IN_GAME_TIME) return f.t
      return genDraw(ps, SYS_INDEX, 100 + x)
    }
    if (x === IN_PARTICLE_AGE) return m === M_PARTICLE ? ageNorm : 0
    if (x === IN_PARTICLE_VELOCITY && m === M_PARTICLE) return speed
    if (x === IN_SYSTEM_AGE) return Math.min(1, (m === M_SPAWN ? born : tau) / d)
    if (x === IN_SYSTEM_RANDOM) return genDraw(ps, SYS_INDEX, 3)
    if (x === IN_EMISSION_TIME) return born / d
    if (x === IN_SCALE_A) return f.scaleA
    if (x === IN_SCALE_B) return f.scaleB
    if (x === IN_CAMERA_DISTANCE) return f.cam
    if (x === IN_GAME_TIME) return f.t
    return rnd(x)
  }
  const tab = (row: number, x: number) => {
    const c = Math.min(1, Math.max(0, x)) * (PRT3_CURVE_W - 1)
    const s = Math.min(PRT3_CURVE_W - 2, Math.floor(c))
    const a = pack.curves[row * PRT3_CURVE_W + s]
    return a + (pack.curves[row * PRT3_CURVE_W + s + 1] - a) * (c - s)
  }
  // An exact row (exactRow): curveAt's first piece whose end is at or past x, else the last.
  const exactAt = (row: number, x: number) => {
    const r = pack.curves.subarray(row * PRT3_CURVE_W, (row + 1) * PRT3_CURVE_W)
    let o = 1
    for (let i = 0; i < r[0] - 1 && !(x <= r[o]); i++) o += 5 + r[o + 4]
    const w = r[o + 2]
    let u = x
    if (w > 0) { const t = (x - r[o + 1]) / w; u = Math.sign(t) * Math.abs(t) ** r[o + 3] }
    let v = 0
    for (let j = 0; j < r[o + 4]; j++) v = v * u + r[o + 5 + j]
    return v
  }
  const curve = (row: number, x: number, exact: boolean) => (exact ? exactAt(row, x) : tab(row, x))
  const prop = (slot: number, m: number): number => {
    const r = pack.props.subarray(slot * PRT3_REC * 4, (slot + 1) * PRT3_REC * 4)
    if (r[0] < 0) return r[7]
    const ranged = r[4] >= 0
    const rr = ranged ? inp(m, r[4]) : 0
    let v: number
    if (r[0] === FN_IDENTITY) v = r[2] + (r[3] - r[2]) * inp(m, r[1])
    else if (r[0] === FN_CONSTANT) v = ranged ? r[2] + (r[3] - r[2]) * rr : r[2]
    else {
      const x = inp(m, r[1])
      const y0 = curve(r[8], x, (r[11] & 1) !== 0)
      const y = r[9] >= 0 ? y0 + (curve(r[9], x, (r[11] & 2) !== 0) - y0) * rr : y0
      v = r[2] + (r[3] - r[2]) * y
    }
    if (r[5] === 1) v += inp(m, r[6])
    else if (r[5] === 2) v *= inp(m, r[6])
    return v
  }
  const tint = (slot: number, t: number): [number, number, number] => {
    const n = pack.props[slot * PRT3_REC * 4 + 10]
    const st = pack.stops, o0 = t * PRT3_STOPS * 3
    if (n < 2) return n === 1 ? [st[o0], st[o0 + 1], st[o0 + 2]] : [1, 1, 1]
    const u = Math.min(1, Math.max(0, prop(slot, M_PARTICLE)))
    const s = u * (n - 1)
    const j = Math.min(n - 2, Math.floor(s))
    const fr = s - j
    const a = o0 + j * 3, c = a + 3
    return [st[a] + (st[c] - st[a]) * fr, st[a + 1] + (st[c + 1] - st[a + 1]) * fr, st[a + 2] + (st[c + 2] - st[a + 2]) * fr]
  }
  // Emission: simulateSystem's loop L, particle k.
  const start = Math.max(0, Math.floor(prop(PRT3_SLOT.startingCount, M_SYSTEM)))
  if (grid) {
    // An age-rate one-shot: start particles first, then step n's births on the 1/60 s grid.
    if (k < per) {
      if (k >= Math.min(per, start)) return false
      born = 0
    } else {
      if (pack.gridC <= 0) return false
      const g = k - per
      const n = Math.floor(g / pack.gridC), j = g - n * pack.gridC
      if (n > pack.gridN) return false
      const ts = n * PRT3_RATE_STEP
      if (ts < tau - pack.longest) return false
      rateTs = ts
      const r = Math.max(0, prop(PRT3_SLOT.emissionRate, M_RATE))
      const c = Math.floor(r * PRT3_RATE_STEP + genDraw(ps, GRID_KEY + n, 7))
      if (j >= c) return false
      born = ts + ((j + 0.5) / c) * PRT3_RATE_STEP
    }
  } else {
    const rate = Math.max(0, prop(PRT3_SLOT.emissionRate, M_SYSTEM))
    const first = rate > 0 ? Math.ceil(L * d * rate - 0.5) : 0
    const emitted = rate > 0 ? Math.min(per, Math.max(0, Math.ceil((L + 1) * d * rate - 0.5) - first)) : 0
    if (k >= Math.min(per, start + emitted)) return false
    born = k < start ? 0 : (first + k - start + 0.5) / rate - L * d
  }
  if (born > tau) return false
  const forever = (pack.bits & BIT_FOREVER) !== 0
  const life = forever ? FOREVER : prop(PRT3_SLOT.lifespan, M_LIFE)
  const age = tau - born
  if (life <= 0 || age < 0 || age >= life) return false
  if ((pack.bits & 1) && (b > 0 || (once && tau >= d))) return false
  if (forever && !once && !(pack.bits & 1)) {
    // simulateSystem's cap: past MAX_LIVE_PER_SYSTEM the oldest is dropped (emission order: loop, then
    // k). Every loop counts the same rule (prt3GpuReasons), so the younger particles count in closed form.
    const rate = Math.max(0, prop(PRT3_SLOT.emissionRate, M_SYSTEM))
    const total = (l: number) => Math.min(per, start + (rate > 0 ? Math.min(per, Math.max(0, Math.ceil((l + 1) * d * rate - 0.5) - Math.ceil(l * d * rate - 0.5))) : 0))
    const now = f.loop
    const t0 = total(now)
    const first0 = rate > 0 ? Math.ceil(now * d * rate - 0.5) : 0
    let alive0 = Math.min(t0, start)
    for (let j = alive0; j < t0; j++) if ((first0 + j - start + 0.5) / rate - now * d <= f.tau0) alive0++
    let younger = b === 0 ? alive0 - k - 1 : alive0 + total(L) - k - 1
    for (let bb = 1; bb < b; bb++) younger += total(now - bb)
    if (younger >= MAX_LIVE_PER_SYSTEM) return false
  }
  // INFERRED on the CPU (simulateSystem): a particle that lives forever reads its normalized age as 0.
  ageNorm = forever ? 0 : age / life
  // particleAt (the sprayer, the cube, the ring, else at the location).
  const v = (n: string) => prop(PRT3_SLOT[n], M_PARTICLE)
  const emission = v('emissionRadius')
  const cube = (pack.bits & 4) !== 0, sprayer = (pack.bits & 8) !== 0, ring = (pack.bits & BIT_RING) !== 0, globe = (pack.bits & BIT_GLOBE) !== 0
  const along = sprayer ? emission : 0
  const radius = sprayer || cube || ring || globe ? 0 : emission
  let [dx, dy, dz] = pack.dir
  let cx = 0, cy = 0, cz = 0
  if (ring) {
    // shapeSpawn's ring: a circle (a disk, inside) in local YZ of radius r, its direction at the
    // emission angle off +X; Halo local (x, y, z) to GLB (x, z, -y), the position times the axis scale.
    const A = v('emissionAngle') * 0.0174533
    const th = rnd(220) * Math.PI * 2
    const rr = pack.bits & 16 ? emission * Math.sqrt(rnd(223)) : emission
    cy = rr * Math.cos(th) * pack.axisScale[1]
    cz = -rr * Math.sin(th) * pack.axisScale[2]
    if (!(pack.bits & BIT_OVERRIDE_DIR)) { dx = Math.cos(A); dy = Math.sin(A) * Math.cos(th); dz = -Math.sin(A) * Math.sin(th) }
  } else if (globe) {
    // shapeSpawn's globe: a point on the sphere (in the ball, inside) of radius r, its direction outward.
    const th = rnd(220) * Math.PI * 2
    const zc = 2 * rnd(221) - 1
    const k = Math.sqrt(Math.max(0, 1 - zc * zc))
    const rr = pack.bits & 16 ? emission * Math.cbrt(rnd(223)) : emission
    cx = rr * k * Math.cos(th) * pack.axisScale[0]
    cy = rr * zc * pack.axisScale[1]
    cz = -rr * k * Math.sin(th) * pack.axisScale[2]
    if (!(pack.bits & BIT_OVERRIDE_DIR)) { dx = k * Math.cos(th); dy = zc; dz = -k * Math.sin(th) }
  }
  const ra = rnd(201) * Math.PI * 2
  // Input 18 is 0.1 x the live speed, and the draw axis lies along the velocity (particleAt). With no
  // self-acceleration here, the velocity is the launch speed along the direction, damped by the
  // movement template's drag (particleAt: v0 e^(-drag age), travel v0 (1 - e^(-drag age)) / drag).
  const vel0 = pack.bits & 2 ? 0 : v('velocity')
  const vel = vel0 === 0 && pack.bits & BIT_SPEED_FLOOR ? VELOCITY_FLOOR : vel0
  const dk = pack.drag
  const travel = dk > 0 ? vel * (-Math.expm1(-dk * age) / dk) : vel * age
  speed = 0.1 * Math.abs(dk > 0 ? vel * Math.exp(-dk * age) : vel)
  const flip = vel < 0 ? -1 : 1
  // spawnOffset: the spawn point lerps the starting to the ending interpolant by the offset at birth.
  const ot = pack.bits & BIT_OFFSET ? prop(PRT3_SLOT.translationalOffset, M_SPAWN) : 0
  const sx = pack.start[0] + (pack.end[0] - pack.start[0]) * ot
  const sy = pack.start[1] + (pack.end[1] - pack.start[1]) * ot
  const sz = pack.start[2] + (pack.end[2] - pack.start[2]) * ot
  if (cube) {
    let c0 = (2 * rnd(210) - 1) * emission, c1 = (2 * rnd(211) - 1) * emission, c2 = (2 * rnd(212) - 1) * emission
    if (!(pack.bits & 16)) {
      const ax = Math.min(2, Math.floor(rnd(213) * 3))
      const e = rnd(214) < 0.5 ? -emission : emission
      if (ax === 0) c0 = e
      else if (ax === 1) c1 = e
      else c2 = e
    }
    cx = c0 * pack.axisScale[0]; cy = c2 * pack.axisScale[1]; cz = -c1 * pack.axisScale[2]
  }
  const [ux, uy, uz] = pack.perpU, [wx, wy, wz] = pack.perpW
  const cr = Math.cos(ra), sr = Math.sin(ra)
  o.x = sx + cx + dx * (along + travel) + radius * (ux * cr + wx * sr)
  o.y = sy + cy + dy * (along + travel) + radius * (uy * cr + wy * sr)
  o.z = sz + cz + dz * (along + travel) + radius * (uz * cr + wz * sr)
  const t1 = tint(PRT3_SLOT.tint, 0), t2 = tint(PRT3_SLOT.tint2, 1)
  const intensity = Math.max(0, v('intensity'))
  const scale = v('scale')
  const alphaRaw = Math.min(1, Math.max(0, v('alpha') * v('alpha2')))
  const app = pack.appearance
  o.dir[0] = dx * flip; o.dir[1] = dy * flip; o.dir[2] = dz * flip
  o.size = Math.max(0, v('size') * scale * pack.sizeScale)
  o.scaleX = v('scaleX')
  o.aspect = v('aspectRatio')
  o.scaleY = v('scaleY') * o.aspect
  // The starting rotation: random (bit 2), else 0.75 turn for a bitmap authored vertically (bit 3).
  o.angle = 2 * Math.PI * (v('rotation') + v('rotationRate') * age + startingRotation(app, () => rnd(302)))
  o.r = t1[0] * t2[0] * intensity
  o.g = t1[1] * t2[1] * intensity
  o.b = t1[2] * t2[2] * intensity
  o.alphaRaw = alphaRaw
  o.alpha = app & APPEARANCE_INTENSITY_ALPHA ? alphaRaw * Math.min(1, intensity) : alphaRaw
  o.alphaBlack = particleBWPoint(v('alphaBlackPoint'))
  o.alphaWhite = particleBWPoint(v('alphaWhitePoint'))
  o.palette = Math.min(1, Math.max(0, v('paletteAnimation')))
  o.frame = v('frameIndex') + v('animationRate') * age
  o.age = age
  o.rand0 = rnd(300)
  o.rand1 = rnd(301)
  o.mirror = (app & APPEARANCE_RANDOM_MIRROR_U && rnd(303) < 0.5 ? 1 : 0) | (app & APPEARANCE_RANDOM_MIRROR_V && rnd(304) < 0.5 ? 2 : 0)
  return true
}

/**
 * PRT3_GPU_GLSL: prt3GpuMirror in GLSL3 (the vertex program's side; `prt3Particle(i)` fills the
 * globals p3*). Uniforms: the pack (uP3Props, uP3Curves RGBA32F with the table in R, uP3Stops) and the
 * play's frame (uP3Frame: loop, tau0, d, t; uP3Seed: seedRank; uP3In: scaleA, scaleB, cam, 0). The
 * pack's constants are uniforms too (uP3Bits ...). UNVERIFIED: not yet linked in a draw (docs/TODO.md).
 */
export const PRT3_GPU_GLSL = /* glsl */ `
uniform sampler2D uP3Props;
uniform sampler2D uP3Curves;
uniform vec3 uP3Stops[${PRT3_STOPS * 2}];
uniform vec4 uP3Frame;   // loop, tau0, event seconds d, film time t
uniform uint uP3Seed;    // seedOf2(seed, rank)
uniform vec4 uP3In;      // scaleA, scaleB, camera distance input, 0
uniform float uP3Once;   // 1: a one-shot play (loop 0, unshifted, no wraparound); -1: a loop from its start (no loop before 0)
uniform int uP3Bits;     // 1 killed with event, 2 no velocity, 4 cube, 8 sprayer, 16 cube inside, 32 age-rate grid
uniform float uP3Longest;
uniform int uP3GridC;
uniform int uP3GridN;
uniform int uP3Appearance;
uniform float uP3SizeScale;
uniform vec3 uP3Dir;
uniform vec3 uP3U;
uniform vec3 uP3W;
uniform vec3 uP3Start;
uniform vec3 uP3End;
uniform vec3 uP3Axis;
uniform float uP3Drag;   // the movement template's drag (1/s), 0 for none
${GEN_DRAW_GLSL}
uint p3Ps; uint p3K; float p3AgeNorm; float p3Born; float p3Tau; float p3RateTs; float p3Speed; vec3 p3Dir;
vec3 p3Pos; vec3 p3Color; float p3Alpha; float p3AlphaRaw; float p3Black; float p3White; float p3Size; float p3ScaleX;
float p3ScaleY; float p3Aspect; float p3Angle; float p3Palette; float p3Frame; float p3Age; float p3Rand0; float p3Rand1; float p3Mirror;
float p3Rnd(int j) { return genDraw(p3Ps, p3K, uint(j)); }
float p3Inp(int m, float xf) {
  int x = int(xf);
  if (m == ${M_RATE}) {
    if (x == ${IN_SYSTEM_AGE}) return clamp(p3RateTs / uP3Frame.z, 0.0, 1.0);
    m = ${M_SYSTEM};
  }
  if (m == ${M_SYSTEM}) {
    if (x == ${IN_SYSTEM_AGE}) return 0.0;
    if (x == ${IN_SYSTEM_RANDOM}) return genDraw(p3Ps, 0xffffffffu, 3u);
    if (x == ${IN_SCALE_A}) return uP3In.x;
    if (x == ${IN_SCALE_B}) return uP3In.y;
    if (x == ${IN_CAMERA_DISTANCE}) return uP3In.z;
    if (x == ${IN_GAME_TIME}) return uP3Frame.w;
    return genDraw(p3Ps, 0xffffffffu, uint(100 + x));
  }
  if (x == ${IN_PARTICLE_AGE}) return m == ${M_PARTICLE} ? p3AgeNorm : 0.0;
  if (x == ${IN_PARTICLE_VELOCITY} && m == ${M_PARTICLE}) return p3Speed;
  if (x == ${IN_SYSTEM_AGE}) return min(1.0, (m == ${M_SPAWN} ? p3Born : p3Tau) / uP3Frame.z);
  if (x == ${IN_SYSTEM_RANDOM}) return genDraw(p3Ps, 0xffffffffu, 3u);
  if (x == ${IN_EMISSION_TIME}) return p3Born / uP3Frame.z;
  if (x == ${IN_SCALE_A}) return uP3In.x;
  if (x == ${IN_SCALE_B}) return uP3In.y;
  if (x == ${IN_CAMERA_DISTANCE}) return uP3In.z;
  if (x == ${IN_GAME_TIME}) return uP3Frame.w;
  return p3Rnd(x);
}
float p3Tab(float row, float x) {
  float c = clamp(x, 0.0, 1.0) * ${(PRT3_CURVE_W - 1).toFixed(1)};
  float s = min(${(PRT3_CURVE_W - 2).toFixed(1)}, floor(c));
  float a = texelFetch(uP3Curves, ivec2(int(s), int(row)), 0).r;
  float b = texelFetch(uP3Curves, ivec2(int(s) + 1, int(row)), 0).r;
  return a + (b - a) * (c - s);
}
float p3Row(int r, int i) { return texelFetch(uP3Curves, ivec2(i, r), 0).r; }
float p3Exact(float rowf, float x) {
  int r = int(rowf);
  int n = int(p3Row(r, 0));
  int o = 1;
  for (int i = 0; i < n - 1 && !(x <= p3Row(r, o)); i++) o += 5 + int(p3Row(r, o + 4));
  float w = p3Row(r, o + 2);
  float u = x;
  if (w > 0.0) { float t = (x - p3Row(r, o + 1)) / w; u = t == 0.0 ? 0.0 : sign(t) * pow(abs(t), p3Row(r, o + 3)); }
  float v = 0.0;
  int nc = int(p3Row(r, o + 4));
  for (int j = 0; j < nc; j++) v = v * u + p3Row(r, o + 5 + j);
  return v;
}
float p3Curve(float row, float x, bool exact) { return exact ? p3Exact(row, x) : p3Tab(row, x); }
float p3Prop(int slot, int m) {
  vec4 a = texelFetch(uP3Props, ivec2(slot * ${PRT3_REC}, 0), 0);
  vec4 b = texelFetch(uP3Props, ivec2(slot * ${PRT3_REC} + 1, 0), 0);
  vec4 c = texelFetch(uP3Props, ivec2(slot * ${PRT3_REC} + 2, 0), 0);
  if (a.x < 0.0) return b.w;
  bool ranged = b.x >= 0.0;
  float rr = ranged ? p3Inp(m, b.x) : 0.0;
  float v;
  if (a.x == ${FN_IDENTITY}.0) v = a.z + (a.w - a.z) * p3Inp(m, a.y);
  else if (a.x == ${FN_CONSTANT}.0) v = ranged ? a.z + (a.w - a.z) * rr : a.z;
  else {
    float x = p3Inp(m, a.y);
    int ex = int(c.w);
    float y0 = p3Curve(c.x, x, (ex & 1) != 0);
    float y = c.y >= 0.0 ? y0 + (p3Curve(c.y, x, (ex & 2) != 0) - y0) * rr : y0;
    v = a.z + (a.w - a.z) * y;
  }
  if (b.y == 1.0) v += p3Inp(m, b.z);
  else if (b.y == 2.0) v *= p3Inp(m, b.z);
  return v;
}
vec3 p3Tint(int slot, int t) {
  float n = texelFetch(uP3Props, ivec2(slot * ${PRT3_REC} + 2, 0), 0).z;
  int o0 = t * ${PRT3_STOPS};
  if (n < 2.0) return n == 1.0 ? uP3Stops[o0] : vec3(1.0);
  float u = clamp(p3Prop(slot, ${M_PARTICLE}), 0.0, 1.0);
  float s = u * (n - 1.0);
  float j = min(n - 2.0, floor(s));
  vec3 a = uP3Stops[o0 + int(j)];
  vec3 b = uP3Stops[o0 + int(j) + 1];
  return a + (b - a) * (s - j);
}
float p3V(int slot) { return p3Prop(slot, ${M_PARTICLE}); }
// A forever system's loop l count (every loop reads the same start and rate: prt3GpuReasons).
float p3Total(float l, float d, float rate, float start) {
  float e = rate > 0.0 ? min(${MAX_PER_SYSTEM}.0, max(0.0, ceil((l + 1.0) * d * rate - 0.5) - ceil(l * d * rate - 0.5))) : 0.0;
  return min(${MAX_PER_SYSTEM}.0, start + e);
}
bool prt3Particle(int i) {
  bool once = uP3Once > 0.5;
  bool grid = once && (uP3Bits & 32) != 0;
  if (once && !grid && i >= ${MAX_PER_SYSTEM}) return false;
  int b = once ? 0 : i / ${MAX_PER_SYSTEM};
  int k = once ? i : i - b * ${MAX_PER_SYSTEM};
  float d = uP3Frame.z;
  float L = uP3Frame.x - float(b);
  if (uP3Once < -0.5 && L < 0.0) return false;
  p3Tau = uP3Frame.y + float(b) * d;
  p3Ps = (uP3Seed ^ uint(int(L))) * 16777619u;
  p3K = uint(k);
  p3AgeNorm = 0.0; p3Born = 0.0; p3RateTs = 0.0; p3Speed = 0.0;
  float start = max(0.0, floor(p3Prop(${PRT3_SLOT.startingCount}, ${M_SYSTEM})));
  if (grid) {
    if (k < ${MAX_PER_SYSTEM}) {
      if (float(k) >= min(${MAX_PER_SYSTEM}.0, start)) return false;
    } else {
      if (uP3GridC <= 0) return false;
      int g = k - ${MAX_PER_SYSTEM};
      int n = g / uP3GridC;
      int j = g - n * uP3GridC;
      if (n > uP3GridN) return false;
      float ts = float(n) * ${PRT3_RATE_STEP.toFixed(17)};
      if (ts < p3Tau - uP3Longest) return false;
      p3RateTs = ts;
      float r = max(0.0, p3Prop(${PRT3_SLOT.emissionRate}, ${M_RATE}));
      float c = floor(r * ${PRT3_RATE_STEP.toFixed(17)} + genDraw(p3Ps, ${GRID_KEY}u + uint(n), 7u));
      if (float(j) >= c) return false;
      p3Born = ts + (float(j) + 0.5) / c * ${PRT3_RATE_STEP.toFixed(17)};
    }
  } else {
    float rate = max(0.0, p3Prop(${PRT3_SLOT.emissionRate}, ${M_SYSTEM}));
    float first = rate > 0.0 ? ceil(L * d * rate - 0.5) : 0.0;
    float emitted = rate > 0.0 ? min(${MAX_PER_SYSTEM}.0, max(0.0, ceil((L + 1.0) * d * rate - 0.5) - first)) : 0.0;
    if (float(k) >= min(${MAX_PER_SYSTEM}.0, start + emitted)) return false;
    p3Born = float(k) < start ? 0.0 : (first + float(k) - start + 0.5) / rate - L * d;
  }
  if (p3Born > p3Tau) return false;
  bool forever = (uP3Bits & ${BIT_FOREVER}) != 0;
  float life = forever ? ${FOREVER.toExponential()} : p3Prop(${PRT3_SLOT.lifespan}, ${M_LIFE});
  float age = p3Tau - p3Born;
  if (life <= 0.0 || age < 0.0 || age >= life) return false;
  if ((uP3Bits & 1) != 0 && (b > 0 || (once && p3Tau >= d))) return false;
  if (forever && !once && (uP3Bits & 1) == 0) {
    float rate = max(0.0, p3Prop(${PRT3_SLOT.emissionRate}, ${M_SYSTEM}));
    float now = uP3Frame.x;
    float t0 = p3Total(now, d, rate, start);
    float first0 = rate > 0.0 ? ceil(now * d * rate - 0.5) : 0.0;
    float alive0 = min(t0, start);
    for (int j = int(alive0); j < int(t0); j++) if ((first0 + float(j) - start + 0.5) / rate - now * d <= uP3Frame.y) alive0 += 1.0;
    float younger = b == 0 ? alive0 - float(k) - 1.0 : alive0 + p3Total(L, d, rate, start) - float(k) - 1.0;
    for (int bb = 1; bb < b; bb++) younger += p3Total(now - float(bb), d, rate, start);
    if (younger >= ${MAX_LIVE_PER_SYSTEM}.0) return false;
  }
  p3AgeNorm = forever ? 0.0 : age / life;
  float emission = p3V(${PRT3_SLOT.emissionRadius});
  bool cube = (uP3Bits & 4) != 0;
  bool sprayer = (uP3Bits & 8) != 0;
  bool ring = (uP3Bits & ${BIT_RING}) != 0;
  bool globe = (uP3Bits & ${BIT_GLOBE}) != 0;
  float along = sprayer ? emission : 0.0;
  float radius = sprayer || cube || ring || globe ? 0.0 : emission;
  vec3 dir = uP3Dir;
  vec3 cc = vec3(0.0);
  if (ring) {
    float A = p3V(${PRT3_SLOT.emissionAngle}) * 0.0174533;
    float th = p3Rnd(220) * 6.283185307179586;
    float rr = (uP3Bits & 16) != 0 ? emission * sqrt(p3Rnd(223)) : emission;
    cc = vec3(0.0, rr * cos(th) * uP3Axis.y, -rr * sin(th) * uP3Axis.z);
    if ((uP3Bits & ${BIT_OVERRIDE_DIR}) == 0) dir = vec3(cos(A), sin(A) * cos(th), -sin(A) * sin(th));
  } else if (globe) {
    float th = p3Rnd(220) * 6.283185307179586;
    float zc = 2.0 * p3Rnd(221) - 1.0;
    float k = sqrt(max(0.0, 1.0 - zc * zc));
    float rr = (uP3Bits & 16) != 0 ? emission * pow(p3Rnd(223), 1.0 / 3.0) : emission;
    cc = vec3(rr * k * cos(th) * uP3Axis.x, rr * zc * uP3Axis.y, -rr * k * sin(th) * uP3Axis.z);
    if ((uP3Bits & ${BIT_OVERRIDE_DIR}) == 0) dir = vec3(k * cos(th), zc, -k * sin(th));
  }
  float ra = p3Rnd(201) * 6.283185307179586;
  float vel = (uP3Bits & 2) != 0 ? 0.0 : p3V(${PRT3_SLOT.velocity});
  if (vel == 0.0 && (uP3Bits & ${BIT_SPEED_FLOOR}) != 0) vel = ${VELOCITY_FLOOR.toFixed(3)};
  float damp = uP3Drag > 0.0 ? exp(-uP3Drag * age) : 1.0;
  float travel = uP3Drag > 0.0 ? vel * (1.0 - damp) / uP3Drag : vel * age;
  p3Speed = 0.1 * abs(vel * damp);
  p3Dir = vel < 0.0 ? -dir : dir;
  float ot = (uP3Bits & ${BIT_OFFSET}) != 0 ? p3Prop(${PRT3_SLOT.translationalOffset}, ${M_SPAWN}) : 0.0;
  vec3 sp = uP3Start + (uP3End - uP3Start) * ot;
  if (cube) {
    vec3 c = (vec3(p3Rnd(210), p3Rnd(211), p3Rnd(212)) * 2.0 - 1.0) * emission;
    if ((uP3Bits & 16) == 0) {
      int ax = min(2, int(floor(p3Rnd(213) * 3.0)));
      float e = p3Rnd(214) < 0.5 ? -emission : emission;
      if (ax == 0) c.x = e; else if (ax == 1) c.y = e; else c.z = e;
    }
    cc = vec3(c.x * uP3Axis.x, c.z * uP3Axis.y, -c.y * uP3Axis.z);
  }
  p3Pos = sp + cc + dir * (along + travel) + radius * (uP3U * cos(ra) + uP3W * sin(ra));
  vec3 t1 = p3Tint(${PRT3_SLOT.tint}, 0);
  vec3 t2 = p3Tint(${PRT3_SLOT.tint2}, 1);
  float intensity = max(0.0, p3V(${PRT3_SLOT.intensity}));
  float scale = p3V(${PRT3_SLOT.scale});
  p3AlphaRaw = clamp(p3V(${PRT3_SLOT.alpha}) * p3V(${PRT3_SLOT.alpha2}), 0.0, 1.0);
  p3Alpha = (uP3Appearance & ${APPEARANCE_INTENSITY_ALPHA}) != 0 ? p3AlphaRaw * min(1.0, intensity) : p3AlphaRaw;
  p3Size = max(0.0, p3V(${PRT3_SLOT.size}) * scale * uP3SizeScale);
  p3ScaleX = p3V(${PRT3_SLOT.scaleX});
  p3Aspect = p3V(${PRT3_SLOT.aspectRatio});
  p3ScaleY = p3V(${PRT3_SLOT.scaleY}) * p3Aspect;
  p3Angle = 6.283185307179586 * (p3V(${PRT3_SLOT.rotation}) + p3V(${PRT3_SLOT.rotationRate}) * age +
    ((uP3Appearance & ${APPEARANCE_RANDOM_ROTATION}) != 0 ? p3Rnd(302) :
     (uP3Appearance & ${APPEARANCE_BITMAP_VERTICAL}) != 0 ? 0.75 : 0.0));
  p3Color = t1 * t2 * intensity;
  // saturate x 0.99999, as the update compute stores them (particleBWPoint).
  p3Black = clamp(p3V(${PRT3_SLOT.alphaBlackPoint}), 0.0, 1.0) * ${PARTICLE_BW_POINT_SCALE};
  p3White = clamp(p3V(${PRT3_SLOT.alphaWhitePoint}), 0.0, 1.0) * ${PARTICLE_BW_POINT_SCALE};
  p3Palette = clamp(p3V(${PRT3_SLOT.paletteAnimation}), 0.0, 1.0);
  p3Frame = p3V(${PRT3_SLOT.frameIndex}) + p3V(${PRT3_SLOT.animationRate}) * age;
  p3Age = age;
  p3Rand0 = p3Rnd(300);
  p3Rand1 = p3Rnd(301);
  p3Mirror = ((uP3Appearance & ${APPEARANCE_RANDOM_MIRROR_U}) != 0 && p3Rnd(303) < 0.5 ? 1.0 : 0.0) +
    ((uP3Appearance & ${APPEARANCE_RANDOM_MIRROR_V}) != 0 && p3Rnd(304) < 0.5 ? 2.0 : 0.0);
  return true;
}`
