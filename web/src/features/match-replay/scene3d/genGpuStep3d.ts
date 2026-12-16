// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * genGpuStep3d.ts — GENERATORS, WHOLE LIFECYCLE ON THE GPU (design steps 1 and 3).
 *
 * Collision (design 2.1, step 3): a colliding generator (enablePhysicsCollision) tests each step's cast
 * (along the velocity, the step's travel plus collisionRadius, as the CPU pool's) against the frame's
 * scene depth (`depthCollide`, the game's method: d4423cf1's update reads the screen depth, the normal
 * from three depth samples): a hit only moving into a surface from its front. Then genCollideResponse's
 * bounce, stick or kill. Off screen it flies on, as in the game.
 *
 * docs/design/particles-gpu-lifecycle.md sections 1.1, 1.2, 1.5, 2.2, 2.3. One pass per generator
 * per frame covers every live play: the state texture is `cap` slots wide and one row per play. Each
 * texel finds its play in the play table (written once at play start), its particle index in its own
 * state (lookB.w, the slot's occupant), spawns on the GPU from `genDraw(seed, index, j)` when the
 * emission formula E(age) passes that index, then runs genUpdate's step (fx2's GPU_UPDATE_FRAGMENT
 * math, `stepOne`). The CPU writes uniforms per frame and one table row per play: never a particle.
 *
 * Emission (1.4): E(a) = min(initialParticleCount, cap) + floor(rate x min(a, window)), rate the
 * generator's constant emissionRate (a curve keeps the CPU path for now). A particle whose E-birth
 * falls inside a step is spawned at that step's start (age 0) and gets that step's update, as genEmit
 * then genUpdate do on the CPU.
 *
 * Cap (2.3), the slot chain: particle i lives in slot i mod cap; a slot's next occupant (i + cap) is
 * taken on the first step after its occupant died where E has passed it. That is the game's
 * refuse-while-full when lifetimes are equal (INFERRED close otherwise). `cap` here is the data's
 * max_count (genGpuCap); the CPU pool stays at 512.
 *
 * Seeks (1.5.3): the frame's uniforms carry the film time stepped from and to; a reset (a backward
 * seek or a jump past GEN_RESIM_GAP) makes every row re-simulate from its play's start, the step
 * loop bounded by a uniform. A play that started inside the frame steps from age 0 the same way.
 *
 * Steps use the CPU's grid: from the row's last age to its target, GEN_STEP_MAX at most, a first
 * dt = 0 step at age 0 (advancePlay from age -1).
 */
import { GEN_CAPACITY, GEN_STEP_MAX, genProperty, genUpdate, newPlay,
  type GeneratorEntry, type GeneratorParticles, type GenParticle } from './particleGenerators3d'
import { GEN_DRAW, GEN_DRAW_GLSL, genDraw } from './particleRandom3d'
import { GPU_PROP, GPU_PROP_COUNT, GPU_UPDATE_FRAGMENT, gpuUpdateTwin, usesWave8, newGpuState, type PackedGenerator } from './particleGpuUpdate3d'
import * as THREE from 'three'

const flt = (pg: GeneratorParticles, k: string, i = 0) => pg.floats?.[k]?.[i] ?? 0
const ints = (pg: GeneratorParticles, k: string) => pg.ints?.[k] ?? 0

/** A seek farther than this (seconds of film) re-simulates every row instead of stepping. */
export const GEN_RESIM_GAP = 1

/** emissionRateConstant: the generator's constant emission rate (0 when absent); null for a curve. */
export function emissionRateConstant(pg: GeneratorParticles): number | null {
  const p = pg.properties?.emissionRate
  if (!p) return 0
  return p.constant !== undefined ? p.constant : null
}

/**
 * genGpuCap: the slots a play row has: the generator's own max_count (Jordan lifted the 512 on the
 * GPU path, 2026-12-04). The CPU pool keeps min(max_count, GEN_CAPACITY) (genGpuCpuCap), so the
 * off-switch A/B shows the difference.
 */
export function genGpuCap(pg: GeneratorParticles): number {
  return Math.max(0, ints(pg, 'max_count') | 0)
}

/** genGpuCpuCap: the CPU pool's cap for the same generator (GEN_CAPACITY = 512 kept there). */
export function genGpuCpuCap(pg: GeneratorParticles): number {
  return Math.min(genGpuCap(pg), GEN_CAPACITY)
}

/**
 * The off switch: `window.__it3dGenGpuOff = true` before a load keeps every generator on the CPU.
 * A lead A/B switch for checking this path live, NOT a shipped toggle.
 */
export function genGpuOff(): boolean {
  return typeof window !== 'undefined' && (window as { __it3dGenGpuOff?: boolean }).__it3dGenGpuOff === true
}

/** The collision off switch (`window.__it3dGenGpuCollideOff = true` before a load): colliding generators keep the CPU pool. A lead A/B switch, NOT a shipped toggle. */
export function genGpuCollideOff(): boolean {
  return typeof window !== 'undefined' && (window as { __it3dGenGpuCollideOff?: boolean }).__it3dGenGpuCollideOff === true
}

/**
 * The live counters (window.__it3dGenGpu): generators per path (gpuLoop: GPU generators with a loop pool too), passes issued, rows evicted, row growths,
 * passes that re-simulated every row (a seek), and rows started fresh (each re-simulated once from its start).
 */
export const genGpuStats = {
  gpu: 0, gpuLoop: 0, cpu: 0, passes: 0, collidePasses: 0, evicted: 0, grown: 0, resims: 0, freshRows: 0, reasons: {} as Record<string, number>,
  // Pools whose pass or draw program did not link (read once each, after the driver says it finished).
  // Such a pool keeps its plays (the simulation is on the GPU: a failed link is a bug to fix, never a
  // CPU fallback) and draws nothing; each failure is a console.error and a `linkFailures` record,
  // which `theater.mjs state` prints as GPU GENERATOR LINK FAILED and `readycheck` fails on.
  passLinkFailed: 0, drawLinkFailed: 0,
  linkFailures: [] as GenGpuLinkFailure[],
}

/** One GPU generator program that did not link (window.__it3dGenGpu.linkFailures). */
export interface GenGpuLinkFailure { pool: string; program: 'pass' | 'draw'; log: string; matchId: string | null }

/** At most this many link failures are kept (one bug fails every pool alike). */
export const GEN_GPU_LINK_FAILURES_MAX = 64

/** genGpuEligible: generator pg runs the GPU lifecycle (genGpuReasons finds nothing against it). */
export function genGpuEligible(pg: GeneratorParticles): boolean {
  return !genGpuOff() && genGpuReasons(pg).length === 0
}

/**
 * genGpuReasons: every reason generator pg stays on the CPU pool (empty: it runs on the GPU). Counted
 * per generator in `genGpuStats.reasons` (window.__it3dGenGpu.reasons) by the first reason.
 */
export function genGpuReasons(pg: GeneratorParticles): string[] {
  const out: string[] = []
  // Colliding generators collide on the screen's depth in the pass (depthCollide), as the game does;
  // `window.__it3dGenGpuCollideOff = true` before a load keeps them on the CPU pool's casts (lead A/B).
  if (ints(pg, 'enablePhysicsCollision') && genGpuCollideOff()) out.push('collision')
  if (usesWave8(pg)) out.push('wave8')
  if (!emissionRateTabulable(pg)) out.push('emissionRateInput')
  if (genGpuCap(pg) <= 0) out.push('noMaxCount')
  return out
}

/**
 * The emission dispatch grid (step 0, perf/gpu-step0 GEN_DISPATCH: the game's per-frame dispatch at
 * 60 fps, on a fixed grid of the play's age). When step 0 merges, this is its constant.
 */
export const GEN_EMIT_DISPATCH = 1 / 60
/** The longest emission window tabulated (seconds); a longer one keeps the CPU pool. */
export const GEN_EMIT_MAX_SECONDS = 60

/**
 * emissionRateTabulable: the emission rate depends on nothing a play brings (inputs 1, 3 and 4: the
 * system random and the two scales), so its births are one table per generator: a constant, or a
 * curve on the system age (input 0; inputs 2, 5, 6, 7 are 0 at emission).
 */
export function emissionRateTabulable(pg: GeneratorParticles): boolean {
  const p = pg.properties?.emissionRate
  if (!p || p.constant !== undefined) return true
  const perPlay = (i: number | undefined) => i === 1 || i === 3 || i === 4
  return !perPlay(p.input) && !(p.blend && perPlay(p.blendInput)) && !(p.combine && perPlay(p.combineInput))
}

/**
 * A looping play's emission (a placed level effect that emits forever): after the burst, `n` particles
 * every `d` dispatches (d = 0: the burst only). Step 0's rule (floor(rate x (tick age - last emitting
 * tick age)), the last emitting age moved by each emitting tick) in exact arithmetic is exactly this:
 * the first emitting tick d is the smallest with floor(rate x d / 60) > 0, and every emit resets the
 * gap. So E(a) is a closed form of age for any age, with no table end (the one-shot table stops at
 * GEN_EMIT_MAX_SECONDS). The one-shot table's float64 flooring (TODO "GPU emission table") is not
 * reproduced here; a constant rate only (a curve on the system age has no period).
 */
export interface LoopEmission { n: number; d: number }

export function loopEmission(rate: number): LoopEmission {
  if (!(rate > 0)) return { n: 0, d: 0 }
  let d = Math.max(1, Math.ceil(1 / (rate * GEN_EMIT_DISPATCH)))
  while (Math.floor(rate * d * GEN_EMIT_DISPATCH) < 1) d++
  while (d > 1 && Math.floor(rate * (d - 1) * GEN_EMIT_DISPATCH) >= 1) d--
  return { n: Math.floor(rate * d * GEN_EMIT_DISPATCH), d }
}

/** The emission's fixed fields (once per generator); `loop` set for a looping play's (its window Infinity). */
export interface Emission { initial: number; rate: number; cap: number; pg: GeneratorParticles; loop: LoopEmission | null }

export function emissionOf(pg: GeneratorParticles, loop = false): Emission {
  const cap = genGpuCap(pg)
  const rate = emissionRateConstant(pg) ?? 0
  return { initial: Math.min(Math.max(0, ints(pg, 'initialParticleCount') | 0), cap), rate, cap, pg, loop: loop ? loopEmission(rate) : null }
}

/**
 * genGpuLoopReasons: why generator pg's LOOPING plays stay on the CPU pool (empty: they run on the GPU,
 * genGpuReasons met too). A loop's emission rate must be a constant (loopRateCurve), and its slot chain
 * must never bind (loopCapBinds): each slot's occupant dead before the next one is due, so a seek deep
 * into the loop steps each slot over its occupant's life only, never from the play's start.
 */
export function genGpuLoopReasons(pg: GeneratorParticles): string[] {
  if (emissionRateConstant(pg) === null) return ['loopRateCurve']
  if (capBinds(emissionOf(pg, true), Infinity)) return ['loopCapBinds']
  return []
}

const TABLES = new WeakMap<GeneratorParticles, Map<number, Float64Array>>()

/**
 * emissionTable: C[k], the particles a play has emitted by dispatch k (age k x GEN_EMIT_DISPATCH),
 * the burst included: step 0's stepPlay rule, line for line. Each tick inside the window emits
 * n = floor(rate(tick age) x (tick age - last emitting tick age)); a tick that emits moves the last
 * emitting age, so the fraction it floors away is dropped. Made once per generator and window (load).
 */
export function emissionTable(e: Emission, window: number): Float64Array {
  let byWindow = TABLES.get(e.pg)
  if (!byWindow) TABLES.set(e.pg, (byWindow = new Map()))
  const hit = byWindow.get(window)
  if (hit) return hit
  const last = Math.max(0, Math.ceil(Math.min(window, GEN_EMIT_MAX_SECONDS) / GEN_EMIT_DISPATCH))
  const c = new Float64Array(last + 1)
  const ein = [0, 0, 0, 0, 0, 0]
  let total = e.initial, lastEmit = 0
  for (let k = 0; k <= last; k++) {
    const tickAge = k * GEN_EMIT_DISPATCH
    if (tickAge < window) {
      ein[0] = tickAge
      const n = Math.floor(genProperty(e.pg, e.pg.properties?.emissionRate, ein) * (tickAge - lastEmit))
      if (n > 0) { lastEmit = tickAge; total += n }
    }
    c[k] = total
  }
  byWindow.set(window, c)
  return c
}

/** The dispatch a play at age a has reached (step 0's floor(age / GEN_DISPATCH + 1e-6)). */
export const dispatchOf = (a: number) => Math.floor(a / GEN_EMIT_DISPATCH + 1e-6)

/** emittedBy: E(a), the particles a play has emitted by age a (window: its emission window), from the table. */
export function emittedBy(e: Emission, a: number, window: number): number {
  if (a < 0) return 0
  if (e.loop) return e.initial + (e.loop.d > 0 ? e.loop.n * Math.floor(dispatchOf(a) / e.loop.d) : 0)
  const c = emissionTable(e, window)
  return c[Math.min(dispatchOf(a), c.length - 1)]
}

/** birthDispatch: the first dispatch whose count passes particle s (bisection: the pass runs the same, uniform-bound). */
export function birthDispatch(e: Emission, window: number, s: number): number {
  if (e.loop) {
    if (s < e.initial) return 0
    if (e.loop.d <= 0) return -1
    return (Math.floor((s - e.initial) / e.loop.n) + 1) * e.loop.d
  }
  const c = emissionTable(e, window)
  let lo = 0, hi = c.length - 1
  if (c[hi] <= s) return -1
  while (lo < hi) { const mid = (lo + hi) >> 1; if (c[mid] > s) hi = mid; else lo = mid + 1 }
  return lo
}

/** One play's row inputs (the play table's row, 4 texels). */
export interface PlayRow {
  origin: [number, number, number]
  q: [number, number, number, number]
  seed: number
  ageScale: number
  scaleA: number
  scaleB: number
  cam: number
  /** The emission window (seconds; a large number for a looping play). */
  window: number
  /** Film seconds the play starts at. */
  start: number
  /** The emitter the last frame had (a local-space play's particles start a frame where it put them); default: this one. */
  prevOrigin?: [number, number, number]
  prevQ?: [number, number, number, number]
  /** The pass number its row was (re)started for: the pass starts a row fresh when its number is not past it. */
  written?: number
}

/** One particle's spawn (the play's frame), a pure function of (row, index). */
export interface Spawn {
  /** The offset in the emitter's frame (genEmit's `local`): a local-space generator's state. */
  local: [number, number, number]
  pos: [number, number, number]
  vel: [number, number, number]
  inv: number
  rate: number
  rot: number
  size: number
  rand: number
}

const qrot = (q: readonly number[], x: number, y: number, z: number): [number, number, number] => {
  const v = new THREE.Vector3(x, y, z).applyQuaternion(new THREE.Quaternion(q[0], q[1], q[2], q[3]))
  return [v.x, v.y, v.z]
}

/**
 * hashedSpawn is genEmit for particle `index` with draws from genDraw instead of the play's chain
 * (the shapes of genShape, same math). `ageIn` is input 0 at its emission step.
 */
export function hashedSpawn(pg: GeneratorParticles, row: PlayRow, index: number, ageIn: number): Spawn {
  const d = (j: number) => genDraw(row.seed, index, j)
  const unit = d, signed = (j: number) => d(j) * 2 - 1, angle = (j: number) => d(j) * 6.2831855
  const life = flt(pg, 'lifetime')
  const variance = Math.min(Math.max(flt(pg, 'lifetimeVariance'), 0), life)
  const rate0 = flt(pg, 'particleRotationRate', 0), rate1 = flt(pg, 'particleRotationRate', 1)
  const rand = unit(GEN_DRAW.rand)
  const r = signed(GEN_DRAW.rateSize)
  const ein = [ageIn, row.seed * 2.3283064e-10, rand, row.scaleA, row.scaleB, 0]
  const radius = genProperty(pg, pg.properties?.emissionRadius, ein)
  const inside = !!ints(pg, 'emitInsideShape')
  const sx = flt(pg, 'emitterScaleFactor', 0), sy = flt(pg, 'emitterScaleFactor', 1), sz = flt(pg, 'emitterScaleFactor', 2)
  const spread = flt(pg, 'emitterAngularSpread')
  let off: [number, number, number] = [0, 0, 0], dir: [number, number, number] = [0, 0, 0]
  const a = angle(GEN_DRAW.shape0), ca = Math.cos(a), sa = Math.sin(a)
  switch (ints(pg, 'emitterShape') | 0) {
    case 0: case 3: {
      const c = (ints(pg, 'emitterShape') | 0) === 0 ? Math.cos(signed(GEN_DRAW.shape1) * spread) : Math.cos(angle(GEN_DRAW.shape1) - 3.1415927)
      const s = Math.sqrt(Math.max(0, 1 - c * c))
      const m = (inside ? Math.cbrt(unit(GEN_DRAW.shape2)) : 1) * radius
      off = [s * ca * sx * m, s * sa * sy * m, c * sz * m]; dir = [s * ca, s * sa, c]
      break
    }
    case 1: {
      const m = (inside ? Math.cbrt(unit(GEN_DRAW.shape2)) : 1) * radius
      off = [ca * sx * m, sa * sy * m, 0]; dir = [ca, sa, 0]
      break
    }
    case 2: {
      const u = signed(GEN_DRAW.shape1)
      const v = inside ? Math.cbrt(unit(GEN_DRAW.shape2)) * 2 - 1 : 1
      off = [sx * radius * u, sy * radius * v, 0]; dir = [u, 1, 0]
      break
    }
    case 4: {
      const m = (inside ? Math.sqrt(unit(GEN_DRAW.shape2)) : 1) * radius
      off = [ca * sx * m, sa * sy * m, m * sz]; dir = [ca, sa, 1]
      break
    }
    case 5: {
      const u = signed(GEN_DRAW.shape1)
      const m = (inside ? Math.sqrt(unit(GEN_DRAW.shape2)) : 1) * radius
      off = [ca * sx * m, sa * sy * m, u * sz * m]; dir = [ca, sa, u]
      break
    }
    default: break
  }
  const useEm = ints(pg, 'useEmissionVelocity') ? 1 : 0
  const v0 = flt(pg, 'initialVelocity', 0) + signed(GEN_DRAW.velX) * flt(pg, 'initialVelocityVariance', 0) + useEm * dir[0]
  const v1 = flt(pg, 'initialVelocity', 1) + signed(GEN_DRAW.velY) * flt(pg, 'initialVelocityVariance', 1) + useEm * dir[1]
  const v2 = flt(pg, 'initialVelocity', 2) + signed(GEN_DRAW.velZ) * flt(pg, 'initialVelocityVariance', 2) + useEm * dir[2]
  // genEmit: a local-space generator keeps its velocity in the emitter's frame (not turned by it).
  const localSpace = !!ints(pg, 'localSpaceSimulation')
  let vel: [number, number, number] = localSpace ? [v0, v1, v2] : qrot(row.q, v0, v1, v2)
  const vs = genProperty(pg, pg.properties?.emissionVelocityScaleProperty, ein)
  vel = [vel[0] * vs, vel[1] * vs, vel[2] * vs]
  const p = qrot(row.q, off[0], off[1], off[2])
  return {
    pos: [p[0] + row.origin[0], p[1] + row.origin[1], p[2] + row.origin[2]], vel, local: off,
    inv: 1 / (life - variance * unit(GEN_DRAW.life)),
    rate: Math.sign(r) * 0.017453 * ((rate1 - rate0) * r + rate0),
    rot: genProperty(pg, pg.properties?.initialParticleRotation, ein) * 6.2832,
    size: r * flt(pg, 'initialSizeVariance') + flt(pg, 'initialSize'),
    rand,
  }
}

/** The step grid of one row over a frame: [dt, age after the step] pairs (the CPU's advancePlay grid). */
export function rowSteps(from: number, to: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let cur = from
  if (cur < 0) { out.push([0, 0]); cur = 0 }
  while (cur < to - 1e-9) {
    const dt = Math.min(GEN_STEP_MAX, to - cur)
    cur += dt
    out.push([dt, cur])
  }
  return out
}

/**
 * cpuRowReference: the CPU's own update (genUpdate, float64) over one play with births from E and
 * spawns from hashedSpawn under the slot chain; the reference the GPU twin is held to. Returns the
 * live particles by slot. `frames` are the (from, to) ages it is stepped over, as the pass is, each
 * with the play's emitter for that frame when it moves (the row's origin and turn).
 */
export function cpuRowReference(gen: GeneratorEntry, row: PlayRow, frames: ReadonlyArray<readonly [number, number, PlayRow?]>): Map<number, GenParticle> {
  const pg = gen.particles
  // A looping play's row has window Infinity (emissionWindow(gen, true)).
  const e = emissionOf(pg, !Number.isFinite(row.window))
  const st = newPlay(new THREE.Vector3(), 1, row.seed, row.ageScale)
  st.origin.set(...row.origin); st.q.set(...row.q); st.cam = row.cam
  const occ = new Int32Array(e.cap).map((_, s) => s)
  const bySlot = new Map<number, GenParticle>()
  const born = new Uint8Array(e.cap)
  const grid = frames.flatMap(([from, to, at]) => rowSteps(from, to).map(([dt, a1]) => [dt, a1, at ?? row] as const))
  for (const [dt, a1, at] of grid) {
    // The emitter this frame (GeneratorPools.play sets st.origin and st.q from the anchor each frame).
    st.origin.set(...at.origin); st.q.set(...at.q)
    row = at
    st.age = a1
    const n = emittedBy(e, a1, row.window)
    for (let s = 0; s < e.cap; s++) {
      const p = bySlot.get(s)
      const free = !p || !(p.age <= 1)
      if (!free) continue
      const cand = born[s] ? occ[s] + e.cap : occ[s]
      if (cand >= n) continue
      const sp = hashedSpawn(pg, row, cand, a1 * row.ageScale)
      occ[s] = cand; born[s] = 1
      bySlot.set(s, {
        age: 0, inv: sp.inv, rate: sp.rate, rot: sp.rot, sx: 1, sy: 1,
        pos: new THREE.Vector3(...sp.pos), local: new THREE.Vector3(...sp.local), spawn: new THREE.Vector3(...sp.pos), vel: new THREE.Vector3(...sp.vel),
        // index: its emission index; dispatch -1: the hashed spawn has no dispatch chain (particleRandom3d).
        size: sp.size, rand: sp.rand, index: cand, dispatch: -1, color: [1, 1, 1, 1], frame: 0, intensity: 0, alphaFrame: 0, hits: 0, stuck: false,
        castLeft: 0, castSlot: -1, planeP: null, planeN: null, planeT: null, planeTri: false, planeOk: false,
      })
    }
    for (const [s, p] of bySlot) {
      if (!(p.age <= 1)) continue
      st.particles = [p]
      genUpdate(pg, st, dt, [0, 0, 0, row.scaleA, row.scaleB])
      if (st.particles.length === 0) p.age = 2
      bySlot.set(s, p)
    }
  }
  for (const [s, p] of bySlot) if (!(p.age <= 1)) bySlot.delete(s)
  return bySlot
}

/** capBinds: whether a play can emit more than its cap (the slot chain matters; else slot s holds particle s only). */
export function capBinds(e: Emission, window: number): boolean {
  if (e.loop) {
    // A loop binds unless particle j + cap is always born at least a life (plus three steps: the birth
    // steps' rounding and the death step) after particle j: the fewest emitting dispatches between them.
    const { n, d } = e.loop
    if (d <= 0) return e.initial > e.cap
    const gap = Math.min(Math.floor(e.cap / n), e.initial > 0 ? Math.floor((e.cap - e.initial) / n) + 1 : Infinity)
    return gap * d * GEN_EMIT_DISPATCH < Math.max(0, flt(e.pg, 'lifetime')) + 3 * GEN_STEP_MAX
  }
  const c = emissionTable(e, window)
  return c[c.length - 1] > e.cap
}

/**
 * freshPlan: how a fresh (re-simulated) row's slot s reaches age a1 when the cap cannot bind (slot s
 * holds particle s only): unborn at a1; dead at a1 (born at step k, its life `lifeSec` over with two
 * steps to spare), set without stepping; or stepped from its birth step k (the grid's step k ends at
 * k x GEN_STEP_MAX; k = 0 is the first, dt = 0 step). The pass runs it per texel, so a seek's GPU work
 * per slot is at most its lifetime in steps, never the play's age.
 */
/**
 * occupantAt: the particle a fresh row's slot `slot` holds at age a1 when the cap cannot bind: the last
 * one E has passed on its chain (slot, slot + cap, ...); -1 when none is born. A one-shot play never
 * emits past its cap then, so it is the slot itself; a loop's chain moves on for as long as it plays.
 */
export function occupantAt(e: Emission, window: number, slot: number, a1: number): number {
  const n = emittedBy(e, a1, window)
  if (slot >= n) return -1
  return slot + e.cap * Math.floor((n - 1 - slot) / e.cap)
}

export function freshPlan(e: Emission, window: number, s: number, a1: number, lifeSec: number): { state: 'unborn' | 'dead' | 'step'; k: number } {
  // s: the slot's occupant at a1 (occupantAt; the slot itself for a one-shot play).
  if (s < 0 || s >= emittedBy(e, a1, window)) return { state: 'unborn', k: 0 }
  const b = birthDispatch(e, window, s) * GEN_EMIT_DISPATCH
  let k = b <= 0 ? 0 : Math.ceil(b / GEN_STEP_MAX - 1e-6)
  if (k > 0 && emittedBy(e, k * GEN_STEP_MAX, window) <= s) k++
  if (k > 1 && emittedBy(e, (k - 1) * GEN_STEP_MAX, window) > s) k--
  const start = Math.max(0, (k - 1) * GEN_STEP_MAX)
  return { state: start + lifeSec + 2 * GEN_STEP_MAX < a1 ? 'dead' : 'step', k }
}

/**
 * seekSteps: the pass's step bound for a re-simulation (a seek, a fresh row): the lifetime plus three
 * steps, not the play's age, unless the cap binds (then every occupant before the last is stepped).
 */
export function seekSteps(gen: GeneratorEntry, span: number, loop = false): number {
  const e = emissionOf(gen.particles, loop)
  const window = loop ? Infinity : gen.duration?.[1] > 0 ? gen.duration[1] : gen.maxLifetime || 0
  const bound = capBinds(e, window) ? span : Math.min(span, Math.max(0, flt(gen.particles, 'lifetime')) + 3 * GEN_STEP_MAX)
  return Math.ceil(bound / GEN_STEP_MAX) + 2
}

/**
 * One row's GPU state in float32 (4 floats a slot each), as the render targets hold it (GEN_STATE_COUNT
 * attachments): pos/age, vel/rot, look A, look B (sx, sy, intensity, 0), spawn A (spawn.xyz, inv) and
 * spawn B (rate, rand, size, the slot's occupant index). The spawn values are written once, at birth:
 * only a newborn computes its draws (step 0's LCG walk is paid once a particle).
 */
export interface RowState { posAge: Float32Array; velRot: Float32Array; lookA: Float32Array; lookB: Float32Array; spawnA: Float32Array; spawnB: Float32Array; prev?: PlayRow }

/** The pass's attachments (WebGL2 guarantees 4 draw buffers; the load checks MAX_DRAW_BUFFERS >= this). */
export const GEN_STATE_COUNT = 6

export function newRowState(cap: number): RowState {
  const f = () => new Float32Array(cap * 4)
  const s = { posAge: f(), velRot: f(), lookA: f(), lookB: f(), spawnA: f(), spawnB: f() }
  for (let i = 0; i < cap; i++) { s.posAge[i * 4 + 3] = -1; s.spawnB[i * 4 + 3] = i }
  return s
}

/**
 * gpuRowTwin is the pass's main() for one row in JS over float32 state (the test's twin; the runtime
 * path never runs it): from age `from` (< 0: fresh) to `to`, spawn on E, then fx2's update twin.
 */
export function gpuRowTwin(pg: GeneratorParticles, packed: PackedGenerator, row: PlayRow, s: RowState, from: number, to: number): void {
  const e = emissionOf(pg, !Number.isFinite(row.window))
  if (from < 0) Object.assign(s, newRowState(e.cap))
  const one = newGpuState(1)
  const localSpace = !!ints(pg, 'localSpaceSimulation')
  const gvs = flt(pg, 'globalVelocityScale')
  // A fresh row whose cap cannot bind: a slot dead at `to` is marked dead without stepping (the pass's
  // seek bound, freshPlan).
  const skip = new Uint8Array(e.cap)
  if (from < 0 && !capBinds(e, row.window)) {
    for (let k = 0; k < e.cap; k++) {
      // The slot's occupant at `to` (a loop's chain has moved past the slot itself); the steps before
      // its birth do nothing to it, so stepping from 0 lands where the pass's shortcut from its birth
      // step does.
      const occ = occupantAt(e, row.window, k, to)
      if (occ < 0) continue
      s.spawnB[k * 4 + 3] = occ
      const life = 1 / hashedSpawn(pg, row, occ, 0).inv
      if (freshPlan(e, row.window, occ, to, life).state === 'dead') { skip[k] = 1; s.posAge[k * 4 + 3] = 2 }
    }
  }
  let stepNo = 0
  for (const [dt, a1] of rowSteps(from, to)) {
    const n = emittedBy(e, a1, row.window)
    // The CPU's p.pos at a frame's first step is where the LAST frame's emitter put it (genUpdate
    // places it after each move): a local-space particle alive before this frame reads the previous
    // emitter on its first step, the current one after.
    const prevAt = stepNo++ === 0 && from >= 0 && s.prev ? s.prev : row
    for (let k = 0; k < e.cap; k++) {
      if (skip[k]) continue
      let anchor = prevAt
      let born = false
      const o = k * 4
      let age = s.posAge[o + 3]
      let occ = s.spawnB[o + 3]
      if (age < 0 || age > 1) {
        const cand = age < 0 ? occ : occ + e.cap
        if (cand < n) {
          const sp = hashedSpawn(pg, row, cand, a1 * row.ageScale)
          const at = localSpace ? sp.local : sp.pos
          s.posAge.set([at[0], at[1], at[2], 0], o)
          s.velRot.set([sp.vel[0], sp.vel[1], sp.vel[2], sp.rot], o)
          occ = cand; age = 0
          anchor = row
          born = true
          s.spawnA.set([sp.pos[0], sp.pos[1], sp.pos[2], sp.inv], o)
          s.spawnB.set([sp.rate, sp.rand, sp.size, occ], o)
        } else continue
      }
      one.spawn.set(s.spawnA.subarray(o, o + 4), 0)
      one.stat.set([s.spawnB[o], s.spawnB[o + 1], s.spawnB[o + 2], 0], 0)
      one.posAge.set(s.posAge.subarray(o, o + 4), 0)
      one.velRot.set(s.velRot.subarray(o, o + 4), 0)
      // Local space (genUpdate): the state is the emitter-frame offset; the forces read the particle at
      // the emitter's current place (the play frame), and the move goes into the offset.
      const lx = s.posAge[o], ly = s.posAge[o + 1], lz = s.posAge[o + 2]
      if (localSpace) {
        // A particle that has not moved since birth (age 0: a newborn, or the burst after its dt = 0
        // step) has p.pos equal to p.spawn exactly on the CPU, so the noise's argument is exactly the
        // seed offset: a tie (x0 = y0 = z0) that the simplex corner ordering resolves its own way.
        // Rebuilding the place from the float32 offset misses the tie by a rounding and picks other
        // corners: a velocity kick of about 1.5e-2. So such a particle reads its spawn exactly.
        const w = qrot(anchor.q, lx, ly, lz)
        if (born || s.posAge[o + 3] === 0) one.posAge.set(s.spawnA.subarray(o, o + 3), 0)
        else one.posAge.set([w[0] + anchor.origin[0], w[1] + anchor.origin[1], w[2] + anchor.origin[2]], 0)
      }
      one.birthPos[3] = -1
      gpuUpdateTwin(packed, one, 1, { dt, ageIn: a1 * row.ageScale, seedUnit: row.seed * 2.3283064e-10, scale3: row.scaleA, scale4: row.scaleB,
        cam: row.cam, origin: row.origin, play: 0, step: -2 })
      if (localSpace) {
        const m = dt * gvs
        one.posAge.set([lx + one.velRot[0] * m, ly + one.velRot[1] * m, lz + one.velRot[2] * m], 0)
      }
      s.posAge.set(one.posAge.subarray(0, 4), o)
      s.velRot.set(one.velRot.subarray(0, 4), o)
      s.lookA.set(one.lookA.subarray(0, 4), o)
      s.lookB.set([one.lookB[0], one.lookB[1], one.lookB[2], 0], o)
    }
  }
  s.prev = row
}

// --- the play table and the frame schedule (the runtime's CPU side) ---------------------------

/** Texels a play row takes in the play table: 4 the pass reads, 2 the draw reads (genGpuPool3d), 1 the split times both read, 2 the last frame's emitter. */
export const PLAY_TEXELS = 9

/** m/s^2 9.81 over 3.048 m a game unit (particleGenerators3d GEN_GRAVITY), as GLSL. */
const GPU_GRAVITY_GLSL = '3.217'

/** writePlayRow packs row r into the play table (RGBA32F, PLAY_TEXELS x rows); the seed as raw bits. */
export function writePlayRow(table: Float32Array, r: number, p: PlayRow | null): void {
  const o = r * PLAY_TEXELS * 4
  if (!p) { table.fill(0, o, o + PLAY_TEXELS * 4); return }
  const bits = new Uint32Array(table.buffer, table.byteOffset, table.length)
  table.set([p.origin[0], p.origin[1], p.origin[2], p.start], o)
  table.set(p.q, o + 4)
  table.set([0, p.ageScale, p.scaleA, p.scaleB], o + 8)
  bits[o + 8] = p.seed >>> 0
  table.set([p.cam, p.window, 1, 0], o + 12)
  table.set([...splitTime(p.start), p.written ?? 0, 0], o + PLAY_TIME_TEXEL * 4)
  table.set(p.prevOrigin ?? p.origin, o + 7 * 4)
  table.set(p.prevQ ?? p.q, o + 8 * 4)
}

/**
 * playEnd: how long after its start a play of gen can show a particle: its emission window when it
 * emits continuously (else its burst only), then its longest particle life (lifetime: the variance only
 * shortens it), and one step. A play is done then, and its row is free (GeneratorPools stops it).
 */
export function playEnd(gen: GeneratorEntry, loop = false): number {
  // A looping play never ends on its own: its row is freed when it is not drawn (GenGpuPool.end).
  if (loop) return Infinity
  const pg = gen.particles
  const window = gen.duration?.[1] > 0 ? gen.duration[1] : gen.maxLifetime || 0
  // The last birth's dispatch (the table's last rise: a curve that drops to 0 ends the births early).
  const e = emissionOf(pg)
  const c = emissionTable(e, window)
  const lastBirth = c[c.length - 1] > 0 ? birthDispatch(e, window, c[c.length - 1] - 1) * GEN_EMIT_DISPATCH : 0
  return lastBirth + Math.max(0, flt(pg, 'lifetime')) + GEN_STEP_MAX
}

/** One frame's pass uniforms for a generator. */
export interface PassUniforms { from: number; to: number; reset: boolean; maxSteps: number }

/**
 * GenGpuSchedule is one GPU generator's CPU side: its rows, its play table, and per frame whether a
 * pass runs and with what uniforms. It never sees a particle: its work per frame is O(rows), per play
 * one row write (`rowWrites`). `loopIters` counts every loop iteration it runs (the proof test).
 */
export class GenGpuSchedule {
  readonly cap: number
  table: Float32Array
  private until: Float64Array
  private starts: Float64Array
  /** Called when a play finds no free row: grows the rows (true) or refuses (false: the oldest is evicted). */
  onFull: (() => boolean) | null = null
  /** A play's row is freed this long after its start: its emission window and its longest particle life. */
  readonly playSeconds: number
  private lastT = Number.NaN
  rowWrites = 0
  loopIters = 0
  /** Rows written since the last upload (the region to copy). */
  dirty = new Set<number>()

  readonly gen: GeneratorEntry
  rows: number

  constructor(gen: GeneratorEntry, rows: number, loop = false) {
    this.gen = gen
    this.rows = rows
    this.cap = genGpuCap(gen.particles)
    this.table = new Float32Array(rows * PLAY_TEXELS * 4)
    this.until = new Float64Array(rows).fill(-Infinity)
    this.starts = new Float64Array(rows).fill(Infinity)
    this.playSeconds = playEnd(gen, loop)
  }

  /** grow makes the rows ows (more), keeping every row's contents and times. */
  grow(rows: number): void {
    if (rows <= this.rows) return
    const table = new Float32Array(rows * PLAY_TEXELS * 4)
    table.set(this.table)
    const until = new Float64Array(rows).fill(-Infinity)
    until.set(this.until)
    const starts = new Float64Array(rows).fill(Infinity)
    starts.set(this.starts)
    this.table = table
    this.until = until
    this.starts = starts
    this.rows = rows
  }

  /** startPlay takes a free row (or evicts the oldest, counted) and writes it: the play's one CPU write. */
  startPlay(p: PlayRow): number {
    let r = this.freeRow(p.start)
    if (r < 0 && this.onFull?.()) r = this.freeRow(p.start)
    if (r < 0) {
      let oldest = 0
      for (let i = 1; i < this.rows; i++) if (this.starts[i] < this.starts[oldest]) oldest = i
      r = oldest
      genGpuStats.evicted++
    }
    this.starts[r] = p.start
    this.until[r] = p.start + this.playSeconds
    writePlayRow(this.table, r, p)
    this.rowWrites++
    genGpuStats.freshRows++
    this.dirty.add(r)
    return r
  }

  private freeRow(start: number): number {
    for (let i = 0; i < this.rows; i++) {
      this.loopIters++
      if (this.until[i] <= start) return i
    }
    return -1
  }

  /** release frees row r (its play was not drawn this frame): one row write. */
  /** restart rewrites row r in place for a play that started again (a seek moved its start): one row write. */
  restart(r: number, p: PlayRow): void {
    this.starts[r] = p.start
    this.until[r] = p.start + this.playSeconds
    writePlayRow(this.table, r, p)
    this.rowWrites++
    genGpuStats.freshRows++
    this.dirty.add(r)
  }

  release(r: number): void {
    this.until[r] = -Infinity
    this.starts[r] = Infinity
    writePlayRow(this.table, r, null)
    this.dirty.add(r)
  }

  /** frame: this frame's pass at film time t, or null when no row is live (no pass at all). */
  frame(t: number, freshAge = 0): PassUniforms | null {
    const from = this.lastT
    this.lastT = t
    let live = false, maxAge = 0
    for (let i = 0; i < this.rows; i++) {
      this.loopIters++
      if (this.starts[i] <= t && t < this.until[i]) { live = true; maxAge = Math.max(maxAge, t - this.starts[i]) }
    }
    if (!live) return null
    const reset = !(t >= from) || t - from > GEN_RESIM_GAP
    const span = reset ? maxAge : Math.max(t - from, freshAge)
    genGpuStats.passes++
    return { from: reset ? Number.NaN : from, to: t, reset, maxSteps: Math.ceil(span / GEN_STEP_MAX) + 2 }
  }
}

// --- the pass ---------------------------------------------------------------------------------

// --- the pass ---------------------------------------------------------------------------------

/** fx2's helpers (rec, wave, shapeOf, fnUnit, colorAt, q8, the simplex gradient), every loop on a uniform bound. */
function helperLibrary(): string {
  const src = GPU_UPDATE_FRAGMENT
  const curves = src.slice(src.indexOf('vec4 rec('), src.indexOf('float inAt('))
  const rest = src.slice(src.indexOf('vec3 colorAt('), src.indexOf('// One step of one particle'))
  return (curves + rest).replace(/for \(int k = 0; k < 4; k\+\+\)/g, 'for (int k = 0; k < uFour; k++)')
}

/** Texel 6 of a play row: its start film time split integer second + fraction, then the pass number it was (re)written for. */
export const PLAY_TIME_TEXEL = 6

/** splitTime: film seconds as (integer second, fraction), so float32 keeps sub-millisecond ages late in a match. */
export function splitTime(t: number): [number, number] {
  const i = Math.floor(t)
  return [i, t - i]
}

/**
 * The pass (GLSL3, RawShaderMaterial): one full-screen triangle over a `cap x rows` state target,
 * every play of the generator at once. Design 3.3: ONE evaluator call site (`propAll`, the only
 * caller of fnUnit, called once inside a two-phase loop: a newborn's emission properties, then the
 * update's), every loop bounded by a uniform, the property records and curves in the uGen texture.
 * Film time arrives as integer second + fraction (uToI/uToF) and each row's start likewise. Built at
 * first use (genStepFragment): particleGenerators3d and this module import each other.
 */
let stepFragment: string | null = null
export const genStepFragment = (): string => (stepFragment ??= buildStepFragment())
const buildStepFragment = () => /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uPosAge;
uniform sampler2D uVelRot;
uniform sampler2D uLookA;
uniform sampler2D uLookB;
uniform sampler2D uSpA;
uniform sampler2D uSpB;
uniform sampler2D uPlays;
uniform sampler2D uGen;
uniform int uFnCount;
uniform int uColorBase;
uniform int uColorCount;
uniform int uPropBase;
uniform int uFour;    // 4: the curve segments' and the simplex corners' loop bound (a uniform: not unrolled)
uniform int uTwo;     // 2: the phase loop's bound
uniform vec4 uColor;
uniform vec4 uForces;
uniform vec4 uFlags;
uniform vec4 uAir;
uniform float uFromI;
uniform float uFromF;
uniform float uToI;
uniform float uToF;
uniform float uPassNo; // this pass's number: a row (re)written for it (r6.z) starts fresh
uniform bool uReset;
uniform float uLocal; // localSpaceSimulation (a uniform: one program for both)
uniform int uMaxSteps;
uniform float uStepMax;
uniform float uCap;
uniform vec4 uEmit;   // initial, a loop's particles per emit, the cap binds (1) or not (0), a loop's dispatches per emit (0: not a loop)
uniform int uEmitBase;  // the emission table's first texel in uGen (C[k] in .x, emissionTable)
uniform int uEmitLast;  // its last dispatch
uniform int uEmitBits;  // the bisection's steps (a uniform bound)
uniform float uDispatch; // GEN_EMIT_DISPATCH
uniform vec4 uSpawnA; // lifetime, lifetimeVariance (clamped), rotation rate 0, 1
uniform vec4 uSpawnB; // initialVelocity xyz, useEmissionVelocity
uniform vec4 uSpawnC; // initialVelocityVariance xyz, initialSizeVariance
uniform vec4 uSpawnD; // emitterScaleFactor xyz, emitterAngularSpread
uniform vec4 uSpawnE; // emitterShape, emitInsideShape, initialSize, 0
uniform sampler2D uDepth;  // the frame's scene depth (the draw's target), or a 1x1 stand-in with uCol.x 0
uniform mat4 uViewProj;
uniform mat4 uInvViewProj;
uniform vec3 uEye;         // the camera's world position
uniform vec2 uDepthTexel;  // one depth texel in uv
uniform mat3 uGenHm;       // game axes to world (GEN_H)
uniform vec4 uCol;   // collides this pass (enablePhysicsCollision, not local space, a depth bound), collisionRadius, the grace age (collisionTimeDelay / lifetime), collisionBounceLimit
uniform vec4 uCol2;  // collisionBehavior, collisionOffset, collisionBounce, collisionBounceForward
uniform float uColKill; // killInstanceWhenStopped
layout(location = 0) out vec4 oPosAge;
layout(location = 1) out vec4 oVelRot;
layout(location = 2) out vec4 oLookA;
layout(location = 3) out vec4 oLookB;
layout(location = 4) out vec4 oSpA;
layout(location = 5) out vec4 oSpB;
float gSeedUnit, gScale3, gScale4, gCam;
vec3 gOrigin;
vec4 gQ;
vec3 gOriginPrev;
vec4 gQPrev;
vec3 gWorld;  // the row's world point (play texel 4), its scale gK
float gK;
bool gBorn; // the particle has not moved since birth (its age was 0 before this step)
bool gPrev; // this step places the particle with the last frame's emitter (see gpuRowTwin)
float inp[8];
float pv[${GPU_PROP_COUNT}];
float fu[${GPU_PROP_COUNT * 2}];
float sat1(float v) { return clamp(v, 0.0, 1.0); }
${helperLibrary()}
float inAt(float i) {
  int k = int(i);
  if (k < 0 || k >= 8) return 0.0;
  float v = inp[k];
  return v != v ? 0.0 : v;
}
vec4 propRec(int s, int k) { return texelFetch(uGen, ivec2(uPropBase + s * 2 + k, 0), 0); }
// THE evaluator: properties [first, first + count) at the current inputs into pv[]. One loop over
// (property, curve) pairs calls fnUnit (its only call site), a second combines them (fx2's per-property evaluator, once).
void propAll(int first, int count) {
  for (int j = first * 2; j < (first + count) * 2; j++) {
    int s = j / 2;
    vec4 a = propRec(s, 0);
    vec4 b = propRec(s, 1);
    bool blend = j != s * 2;
    int fn = blend ? int(b.x) : int(a.w);
    bool use = a.x == 2.0 && int(a.w) >= 0 && int(a.w) < uFnCount && (!blend || b.x != 0.0);
    fu[j] = use ? fnUnit(fn, inAt(a.z)) : 0.0;
  }
  for (int s = first; s < first + count; s++) {
    vec4 a = propRec(s, 0);
    vec4 b = propRec(s, 1);
    float v = 0.0;
    int fn = int(a.w);
    if (a.x == 1.0) v = a.y;
    else if (a.x == 2.0 && fn >= 0 && fn < uFnCount) {
      float u = fu[s * 2];
      if (b.x != 0.0) u += (fu[s * 2 + 1] - u) * inAt(b.y);
      vec4 h = rec(fn, 0);
      v = h.z + (h.w - h.z) * u;
      if (b.z == 1.0) v += inAt(b.w);
      else if (b.z == 2.0) v *= inAt(b.w);
    }
    pv[s] = v;
  }
}
${GEN_DRAW_GLSL}
vec3 qrot(vec4 q, vec3 v) { vec3 t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
// The world point the screen's depth buffer holds at uv (this frame's camera).
vec3 depthPoint(vec2 uv) {
  float d = texture(uDepth, uv).x;
  vec4 w = uInvViewProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return w.xyz / w.w;
}
// genCollide on the screen's depth buffer, as the game's update does (d4423cf1 L13398-13760), with the
// CPU cast's shape: from the particle along its velocity for this step's travel plus collisionRadius.
// A hit: the cast's end at or behind the surface the depth holds there (not hidden far behind it), the
// particle moving INTO that surface from its front (the normal from three depth samples, facing the
// eye). A particle leaving a surface (a spark born on the floor) or behind it flies on, as a cast along
// its velocity would. Then genCollideResponse (L13649-13673). Off screen or over the sky: no hit.
// 0 none, 1 moved, 2 killed.
int depthCollide(float dt, inout vec3 pos, inout vec3 vel, inout float hits, inout bool stuck) {
  float speed = length(vel);
  if (!(speed > 0.0)) return 0;
  float reach = (speed * dt * uFlags.w + uCol.y) * gK;
  if (!(reach > 0.0)) return 0;
  vec3 w0 = uGenHm * pos * gK + gWorld;
  vec3 dir = normalize(uGenHm * vel);
  vec3 we = w0 + dir * reach;
  vec4 c = uViewProj * vec4(we, 1.0);
  if (c.w <= 0.0) return 0;
  vec2 ndc = c.xy / c.w;
  if (abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0) return 0;
  vec2 uv = ndc * 0.5 + 0.5;
  if (texture(uDepth, uv).x >= 1.0) return 0;
  vec3 s = depthPoint(uv);
  float pe = distance(uEye, we), sd = distance(uEye, s);
  float tol = 1e-3 * sd; // the depth's precision at that distance (24 bits)
  if (pe < sd - tol || pe > sd + reach + tol) return 0;
  vec3 n = cross(depthPoint(uv + vec2(uDepthTexel.x, 0.0)) - s, depthPoint(uv + vec2(0.0, uDepthTexel.y)) - s);
  n = length(n) > 1e-12 ? normalize(n) : normalize(uEye - s);
  if (dot(n, uEye - s) < 0.0) n = -n;
  // Moving into the surface, from its front: t is the cast's distance to the surface's plane.
  float den = dot(dir, n);
  if (!(den < -1e-6)) return 0;
  float t = dot(s - w0, n) / den;
  if (t < -tol || t > reach + tol) return 0;
  vec3 hp = w0 + dir * clamp(t, 0.0, reach);
  // To the particle's frame (game axes, the row's scale), the normal facing the incoming particle.
  mat3 hi = transpose(uGenHm);
  vec3 ng = normalize(hi * n);
  if (dot(ng, vel) > 0.0) ng = -ng;
  hits += 1.0;
  bool exceeded = hits > uCol.w;
  int behavior = int(uCol2.x);
  if (behavior == 1 && exceeded) return 2;
  pos = hi * (hp - gWorld) / gK + ng * uCol2.y;
  if (behavior == 2 && exceeded) { vel = vec3(0.0); stuck = true; return 1; }
  vel -= 2.0 * dot(vel, ng) * ng;
  vel = vec3(vel.xy * (uCol2.w * uCol2.z), vel.z * uCol2.z);
  pos += vel * (0.5 * dt);
  if (length(vel) < 1e-5) {
    if (uColKill > 0.5 && exceeded) return 2;
    vel = vec3(0.0);
  }
  return 1;
}
// hashedSpawn (genGpuStep3d.ts) after its emission properties (pv radius, velocity scale, rotation).
void spawnFinish(uint seed, uint index, float rand, float r, vec4 q, float cand, out vec4 pa, out vec4 vr, out vec4 sa, out vec4 sb) {
  float radius = pv[${GPU_PROP.emissionRadius}];
  bool inside = uSpawnE.y > 0.5;
  int shape = int(uSpawnE.x);
  vec3 sc = uSpawnD.xyz;
  float a = genDraw(seed, index, ${GEN_DRAW.shape0}u) * 6.2831855;
  float ca = cos(a), sn = sin(a);
  float d1 = genDraw(seed, index, ${GEN_DRAW.shape1}u), d2 = genDraw(seed, index, ${GEN_DRAW.shape2}u);
  vec3 off = vec3(0.0), dir = vec3(0.0);
  if (shape == 0 || shape == 3) {
    float c = shape == 0 ? cos((d1 * 2.0 - 1.0) * uSpawnD.w) : cos(d1 * 6.2831855 - 3.1415927);
    float s = sqrt(max(0.0, 1.0 - c * c));
    float m = (inside ? pow(d2, 1.0 / 3.0) : 1.0) * radius;
    off = vec3(s * ca * sc.x * m, s * sn * sc.y * m, c * sc.z * m); dir = vec3(s * ca, s * sn, c);
  } else if (shape == 1) {
    float m = (inside ? pow(d2, 1.0 / 3.0) : 1.0) * radius;
    off = vec3(ca * sc.x * m, sn * sc.y * m, 0.0); dir = vec3(ca, sn, 0.0);
  } else if (shape == 2) {
    float u = d1 * 2.0 - 1.0;
    float v = inside ? pow(d2, 1.0 / 3.0) * 2.0 - 1.0 : 1.0;
    off = vec3(sc.x * radius * u, sc.y * radius * v, 0.0); dir = vec3(u, 1.0, 0.0);
  } else if (shape == 4) {
    float m = (inside ? sqrt(d2) : 1.0) * radius;
    off = vec3(ca * sc.x * m, sn * sc.y * m, m * sc.z); dir = vec3(ca, sn, 1.0);
  } else if (shape == 5) {
    float u = d1 * 2.0 - 1.0;
    float m = (inside ? sqrt(d2) : 1.0) * radius;
    off = vec3(ca * sc.x * m, sn * sc.y * m, u * sc.z * m); dir = vec3(ca, sn, u);
  }
  vec3 jit = vec3(genDraw(seed, index, ${GEN_DRAW.velX}u), genDraw(seed, index, ${GEN_DRAW.velY}u), genDraw(seed, index, ${GEN_DRAW.velZ}u)) * 2.0 - 1.0;
  // genEmit: a local-space generator keeps the velocity in the emitter's frame and its state is the offset.
  vec3 v0 = uSpawnB.xyz + jit * uSpawnC.xyz + uSpawnB.w * dir;
  vec3 vel = (uLocal > 0.5 ? v0 : qrot(q, v0)) * pv[${GPU_PROP.emissionVelocity}];
  vec3 pos = qrot(q, off) + gOrigin;
  pa = vec4(uLocal > 0.5 ? off : pos, 0.0);
  vr = vec4(vel, pv[${GPU_PROP.initialRotation}] * 6.2832);
  sa = vec4(pos, 1.0 / (uSpawnA.x - uSpawnA.y * genDraw(seed, index, ${GEN_DRAW.life}u)));
  sb = vec4(sign(r) * 0.017453 * ((uSpawnA.w - uSpawnA.z) * r + uSpawnA.z), rand, r * uSpawnC.w + uSpawnE.z, cand);
}
// genUpdate's step after its properties (pv[0..10]): fx2's stepOne, its property values read from pv.
void updateFinish(float dt, bool last, vec4 sp, vec4 st, inout vec4 pa, inout vec4 vr, inout vec4 la, inout vec4 lb) {
  // Local space: the forces read the particle at the emitter's current place, the move goes into the offset.
  // A particle not moved since birth (age 0) reads its spawn exactly: the CPU's p.pos equals p.spawn
  // then, and the noise's argument sits on a simplex tie (gpuRowTwin).
  vec3 pos = uLocal > 0.5 ? (gBorn ? sp.xyz : gPrev ? qrot(gQPrev, pa.xyz) + gOriginPrev : qrot(gQ, pa.xyz) + gOrigin) : pa.xyz;
  vec3 vel = vr.xyz;
  float rot = vr.w + st.x * dt;
  // The collision state (lb.w): the attempts so far, negative once stuck (state 1: no forces, no collision).
  float hits = abs(lb.w);
  bool stuck = lb.w < 0.0;
  if (!stuck && uForces.x > 0.0 && propRec(${GPU_PROP.noise}, 0).x != 0.0 && length(pos - gOrigin) <= uForces.x) {
    vec3 gr = simplexGradient((pos - sp.xyz + uForces.y) * uForces.z);
    vel += gr * (0.5 * dt * 42.0 * pv[${GPU_PROP.noise}]);
  }
  if (!stuck && uFlags.x > 0.5) vel.z += pv[${GPU_PROP.gravity}] * -0.5 * ${GPU_GRAVITY_GLSL} * dt;
  if (!stuck && uFlags.y > 0.5) {
    float l = length(vel);
    float d = min(max(l * l * dt * 0.5 * uAir.x, 0.0), l);
    if (l > 0.0) vel *= 1.0 - d / l;
  }
  if (!stuck && uFlags.z > 0.5) vel *= 1.0 - sat1(uAir.y * dt);
  // Collision before the move (genCollide): a response places the particle itself, or kills it.
  int hit = 0;
  if (uCol.x > 0.5 && !stuck && pa.w >= uCol.z) hit = depthCollide(dt, pos, vel, hits, stuck);
  if (hit == 2) { pa.w = 2.0; vr = vec4(vel, rot); return; }
  pa = vec4(hit == 1 ? pos : (uLocal > 0.5 ? pa.xyz : pos) + vel * (dt * uFlags.w), pa.w);
  vr = vec4(vel, rot);
  lb.w = stuck ? -hits : hits;
  if (!last) return;
  float overall = pv[${GPU_PROP.overall2}] * pv[${GPU_PROP.overall}];
  vec3 c = vec3(1.0);
  int from = int(uColor.y);
  if (uColor.x == 1.0) c = colorAt(from);
  else if (uColor.x == 2.0) {
    float cs = pv[${GPU_PROP.color}];
    float nn = (uColor.z - uColor.y) * 0.99999;
    float ci = floor(nn * sat1(cs));
    float f = nn * cs - ci;
    vec3 ca = colorAt(from + int(ci));
    vec3 cb = colorAt(from + int(ci) + 1);
    c = ca + (cb - ca) * f;
  }
  la = vec4(q8(c.r) * 256.0 + q8(c.g), q8(c.b) * 256.0 + q8(pv[${GPU_PROP.alpha}]), pv[${GPU_PROP.frame}], pv[${GPU_PROP.alphaFrame}]);
  lb = vec4(pv[${GPU_PROP.scaleX}] * overall, pv[${GPU_PROP.scaleY}] * overall, pv[${GPU_PROP.intensity}], lb.w);
}
// emittedBy: the table's count at the dispatch age a has reached (step 0's per-dispatch rule, made at load).
float emitTab(int k) { return texelFetch(uGen, ivec2(uEmitBase + clamp(k, 0, uEmitLast), 0), 0).x; }
// A looping play (uEmit.w = d > 0): the burst, then uEmit.y particles every d dispatches, any age (LoopEmission).
float emitted(float a, float window) {
  if (a < 0.0) return 0.0;
  // A loop's ages run to the film's length: float32 holds 600 s to 6e-5 s (0.004 of a dispatch), so its
  // floor takes 0.02 of a dispatch of slack (0.33 ms; the CPU reference 1e-6).
  if (uEmit.w > 0.5) return uEmit.x + uEmit.y * float(int(floor(a / uDispatch + 0.02)) / int(uEmit.w));
  return emitTab(int(floor(a / uDispatch + 1e-3)));
}
// birthDispatch: the first dispatch whose count passes s (bisection, bounded by a uniform).
float birthAge(float s) {
  if (uEmit.w > 0.5) return s < uEmit.x ? 0.0 : (floor((s - uEmit.x) / uEmit.y) + 1.0) * uEmit.w * uDispatch;
  int lo = 0, hi = uEmitLast;
  for (int i = 0; i < uEmitBits; i++) {
    if (lo >= hi) break;
    int mid = (lo + hi) / 2;
    if (emitTab(mid) > s) hi = mid; else lo = mid + 1;
  }
  return float(lo) * uDispatch;
}
void main() {
  ivec2 ij = ivec2(gl_FragCoord.xy);
  vec4 pa = texelFetch(uPosAge, ij, 0);
  vec4 vr = texelFetch(uVelRot, ij, 0);
  vec4 la = texelFetch(uLookA, ij, 0);
  vec4 lb = texelFetch(uLookB, ij, 0);
  vec4 sa = texelFetch(uSpA, ij, 0);
  vec4 sb = texelFetch(uSpB, ij, 0);
  vec4 r0 = texelFetch(uPlays, ivec2(0, ij.y), 0);
  vec4 r1 = texelFetch(uPlays, ivec2(1, ij.y), 0);
  vec4 r2 = texelFetch(uPlays, ivec2(2, ij.y), 0);
  vec4 r3 = texelFetch(uPlays, ivec2(3, ij.y), 0);
  vec4 r6 = texelFetch(uPlays, ivec2(${PLAY_TIME_TEXEL}, ij.y), 0);
  if (r3.z > 0.5) {
    uint seed = floatBitsToUint(r2.x);
    gOriginPrev = texelFetch(uPlays, ivec2(7, ij.y), 0).xyz; gQPrev = texelFetch(uPlays, ivec2(8, ij.y), 0);
    vec4 r4 = texelFetch(uPlays, ivec2(4, ij.y), 0);
    gWorld = r4.xyz; gK = r4.w > 0.0 ? r4.w : 1.0;
    gOrigin = r0.xyz; gQ = r1; gSeedUnit = float(seed) * 2.3283064e-10; gScale3 = r2.z; gScale4 = r2.w; gCam = r3.x;
    // Ages from split times: the integer seconds subtract exactly, the fractions keep their precision.
    float a1 = (uToI - r6.x) + (uToF - r6.y);
    bool fresh = uReset || r6.z >= uPassNo;
    float cur = fresh ? -1.0 : (uFromI - r6.x) + (uFromF - r6.y);
    if (a1 < 0.0) { pa = vec4(0.0, 0.0, 0.0, -1.0); sb.w = float(ij.x); }
    else {
      if (cur < 0.0) { pa = vec4(0.0, 0.0, 0.0, -1.0); sb.w = float(ij.x); }
      bool first = cur < 0.0;
      if (first) cur = 0.0;
      // A stepping row's first step this frame places live local-space particles with the last frame's emitter.
      bool prevStep = !first;
      bool run = true;
      // A fresh row whose cap cannot bind (freshPlan): slot s holds particle s only; unborn or dead at a1
      // without stepping, else stepped from its birth step: the work is its lifetime, not the play's age.
      if (first && uEmit.z < 0.5) {
        // The slot's occupant at a1 (occupantAt): the slot itself for a one-shot play, a loop's chain moved on.
        int na = int(emitted(a1, r3.y));
        int capi = int(uCap);
        float s = ij.x < na ? float(ij.x + capi * ((na - 1 - ij.x) / capi)) : float(na);
        sb.w = ij.x < na ? s : float(ij.x);
        if (s >= float(na)) run = false;
        else {
          float bAge = birthAge(s);
          float kb = bAge <= 0.0 ? 0.0 : ceil(bAge / uStepMax - 1e-4);
          if (kb > 0.0 && emitted(kb * uStepMax, r3.y) <= s) kb += 1.0;
          if (kb > 1.0 && emitted((kb - 1.0) * uStepMax, r3.y) > s) kb -= 1.0;
          float start = max(0.0, (kb - 1.0) * uStepMax);
          float lifeSec = uSpawnA.x - uSpawnA.y * genDraw(seed, uint(s), ${GEN_DRAW.life}u);
          if (start + lifeSec + 2.0 * uStepMax < a1) { pa.w = 2.0; run = false; }
          else if (kb > 0.0) { cur = start; first = false; }
        }
      }
      for (int k = 0; k < uMaxSteps; k++) {
        if (!run) break;
        float dt = 0.0;
        if (!first) { if (cur >= a1 - 1e-9) break; dt = min(uStepMax, a1 - cur); cur += dt; }
        first = false;
        bool prevNow = prevStep;
        prevStep = false;
        bool last = cur >= a1 - 1e-9;
        float ageIn = cur * r2.y;
        bool dead = pa.w < 0.0 || pa.w > 1.0;
        float cand = pa.w < 0.0 ? sb.w : sb.w + uCap;
        if (dead && cand >= emitted(cur, r3.y)) continue;
        float rand = 0.0, r = 0.0;
        gPrev = prevNow && !dead;
        // Phase 0 (newborns): the emission properties and the spawn, its draws once; phase 1: the update.
        for (int ph = dead ? 0 : 1; ph < uTwo; ph++) {
          if (ph == 0) {
            rand = genDraw(seed, uint(cand), ${GEN_DRAW.rand}u);
            r = genDraw(seed, uint(cand), ${GEN_DRAW.rateSize}u) * 2.0 - 1.0;
            inp[0] = ageIn; inp[1] = gSeedUnit; inp[2] = rand; inp[3] = gScale3; inp[4] = gScale4; inp[5] = 0.0; inp[6] = 0.0; inp[7] = 0.0;
          } else {
            gBorn = pa.w == 0.0;
            pa.w += dt * sa.w;
            if (!(pa.w <= 1.0)) break;
            inp[0] = ageIn; inp[1] = gSeedUnit; inp[2] = pa.w; inp[3] = sb.y;
            inp[4] = gScale3; inp[5] = gScale4; inp[6] = gCam; inp[7] = sat1(uForces.w * length(vr.xyz));
          }
          propAll(ph == 0 ? ${GPU_PROP.emissionRadius} : 0, ph == 0 ? 3 : (last ? ${GPU_PROP.alphaFrame + 1} : ${GPU_PROP.gravity + 1}));
          if (ph == 0) { spawnFinish(seed, uint(cand), rand, r, r1, cand, pa, vr, sa, sb); lb.w = 0.0; }
          else updateFinish(dt, last, sa, vec4(sb.xyz, 0.0), pa, vr, la, lb);
        }
      }
    }
  }
  oPosAge = pa; oVelRot = vr; oLookA = la; oLookB = lb; oSpA = sa; oSpB = sb;
}`

