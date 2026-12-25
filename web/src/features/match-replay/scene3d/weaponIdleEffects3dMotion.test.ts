// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// The particle motion fields (infinite-library docs/research/particle-motion.md, 46731893): the
// cube emitter, the self-acceleration, the spawn point's translational offset and how far back a
// looping system's particles are kept. The fixture is Live Fire's birds, level effect c370bea9
// event 0, as the level effects sidecar carries it (GLB axes).
import { describe, expect, it, onTestFinished } from 'vitest'

import {
  EMITTER_INSIDE_SHAPE,
  FN_CONSTANT,
  FN_MULTI_SPLINE,
  FN_PERIODIC,
  IN_PARTICLE_AGE,
  GRAVITY_SCALE,
  MAX_LIVE_PER_SYSTEM,
  SHAPE_CUBE,
  SYSTEM_NO_VELOCITY,
  blendIntegrals,
  cubeSpawn,
  curveIntegrals,
  curveTables,
  dragKernels,
  gravityOffset,
  motionOffset,
  movementDrag,
  movementRotationalDrag,
  propertyAt,
  simulateSystem,
  spawnOffset,
  unitHash,
  type IdleSystem,
  type LiveParticle,
  type ParticleFunction,
} from './weaponIdleEffects3dModel'

const MAX = 3.4028234663852886e38

/** c370bea9's selfAcceleration: two curves over the particle's age, blended by input 22. */
const SELF_ACCELERATION: ParticleFunction = {
  input: 0, rangeInput: 22, type: FN_MULTI_SPLINE, ranged: true, min: 0, max: 1,
  curves: [
    [{ end: 0.50333333, coefs: [-8.7308855, 6.591819, 0, 0.19333333] }, { end: MAX, coefs: [12.243237, -27.6085, 18.487288, -3.1220253] }],
    [{ end: 0.51166666, coefs: [2.5312793, -3.591555, 0.95999944, 0.47] }, { end: MAX, coefs: [3.9442832, -7.5676165, 3.9190507, -0.192384] }],
  ],
}

/** c370bea9's translationalOffset: 1 - wave 8 of the system age (two terms, phases 0 and 3). */
const TRANSLATIONAL_OFFSET: ParticleFunction = {
  input: 1, rangeInput: 26, type: FN_PERIODIC, ranged: true, min: 1, max: 0,
  periodic: [{ onde: 8, frequence: 1, phase: 0, min: 0, max: 1 }, { onde: 8, frequence: 1, phase: 3, min: 0, max: 1 }],
}

const constant = (v: number): ParticleFunction => ({ input: 0, rangeInput: 0, type: FN_CONSTANT, min: v, max: v })
const ranged = (min: number, max: number, rangeInput: number): ParticleFunction => ({ input: 0, rangeInput, type: FN_CONSTANT, ranged: true, min, max })

function birds(): IdleSystem {
  return {
    location: '54b94882', event: 0, eventFlags: 8, eventDuration: [0.5, 2.5], coordinateSystem: 0, cameraMode: 0,
    flags: 0x00400002, sizeScale: 1, particle: '6ca22081',
    emitter: {
      flags: 13, appearance: 0, particleFlags: 16, shape: SHAPE_CUBE, axisScale: [1, 1, 1], direction: [1, 0, 0],
      startingInterpolant: [0, 0, -10], endingInterpolant: [0, 0, 10], billboard: 2, emitterFlags: 0x08,
      accelerationStart: [1, 1.25, 2], accelerationEnd: [0, -0.5, -1],
      properties: {
        emissionRadius: ranged(2, 4, 24), velocity: ranged(2, 5, 21), lifespan: ranged(15, 20, 23),
        startingCount: ranged(2, 6, 25), size: constant(1), selfAcceleration: SELF_ACCELERATION, translationalOffset: TRANSLATIONAL_OFFSET,
      },
    },
    render: { appearance: 0, blendMode: 0, shader: 'bed66782', textures: [], constants: {} },
  }
}

function expectVec(got: readonly number[] | null, want: readonly number[]): void {
  expect(got).not.toBeNull()
  for (let i = 0; i < 3; i++) expect(got![i]).toBeCloseTo(want[i], 9)
}

const rndOf = (seed: number) => (j: number) => unitHash(seed * 7919 + j)

describe('cubeSpawn', () => {
  it('spawns on the surface without the inside flag, one axis pinned to +-r, times the axis scale', () => {
    const scale = [1, 2, 0.5]
    for (let n = 0; n < 200; n++) {
      const [x, y, z] = cubeSpawn(3, false, scale, rndOf(n))
      // GLB (x, y, z) = Halo (x, z, -y): Halo x scaled by scale[0], Halo z by scale[1], Halo y by scale[2].
      const h = [x / scale[0], -z / scale[2], y / scale[1]]
      expect(Math.max(...h.map(Math.abs))).toBeCloseTo(3, 9)
      for (const c of h) expect(Math.abs(c)).toBeLessThanOrEqual(3 + 1e-9)
    }
  })

  it('spawns in the volume with the inside flag', () => {
    let interior = 0
    for (let n = 0; n < 200; n++) {
      const p = cubeSpawn(3, true, [1, 1, 1], rndOf(n))
      for (const c of p) expect(Math.abs(c)).toBeLessThanOrEqual(3)
      if (Math.max(...p.map(Math.abs)) < 2.9) interior++
    }
    expect(interior).toBeGreaterThan(100)
  })

  it('places a cube emitter\'s particle by the emitter flags', () => {
    const s = birds()
    s.emitter.properties.velocity = constant(0)
    // A screen-facing style: under billboard 2 a velocity of 0 spawns at 0.001 (`launchSpeed`) and the particle drifts off the cube.
    s.emitter.billboard = 0
    s.emitter.accelerationStart = s.emitter.accelerationEnd = undefined
    s.emitter.endingInterpolant = undefined
    s.emitter.properties.emissionRadius = constant(2)
    const surface = simulateSystem(s, 3, 1, 0, { scaleA: 1, scaleB: 1, cameraDistance: 0 }, [])
    expect(surface.length).toBeGreaterThan(0)
    for (const p of surface) expect(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z + 10))).toBeCloseTo(2, 9)
    s.emitter.emitterFlags = EMITTER_INSIDE_SHAPE
    const volume = simulateSystem(s, 3, 1, 0, { scaleA: 1, scaleB: 1, cameraDistance: 0 }, [])
    for (const p of volume) expect(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z + 10))).toBeLessThanOrEqual(2)
  })
})

describe('self-acceleration', () => {
  it('integrates a multi-spline piece by piece', () => {
    // c(w) = w^2 up to 0.5, then 1 - w, against a midpoint sum.
    const segs = [{ end: 0.5, coefs: [1, 0, 0] }, { end: MAX, coefs: [-1, 1] }]
    const [j1, j2] = curveIntegrals(segs, 1)
    let n1 = 0
    let n2 = 0
    const N = 200000
    for (let k = 0; k < N; k++) {
      const w = (k + 0.5) / N
      const c = w <= 0.5 ? w * w : 1 - w
      n1 += c / N
      n2 += (1 - w) * c / N
    }
    expect(j1).toBeCloseTo(n1, 8)
    expect(j2).toBeCloseTo(n2, 8)
  })

  it('matches a fine-step integration of v += a dt, p += v dt over a bird\'s life', () => {
    const s = birds()
    // The reference integrates the exact curve (the closed form's own); the tables would differ by up to 1e-3 of its range.
    curveTables.on = false
    onTestFinished(() => { curveTables.on = true })
    for (const r of [0, 0.37, 1]) {
      const input = (k: number) => (k === 22 ? r : 0.5)
      const life = 17.5
      for (const age of [0.3, 6, 9.1, 17.4]) {
        const got = motionOffset(s, input, age, life, 0, [1, 0, 0, 0, 1, 0, 0, 0, 1])!
        const dt = 1e-4
        const v = [0, 0, 0]
        const p = [0, 0, 0]
        const S = s.emitter.accelerationStart!
        const E = s.emitter.accelerationEnd!
        for (let tau = 0; tau < age - 1e-12; tau += dt) {
          const h = Math.min(dt, age - tau)
          const g = propertyAt(SELF_ACCELERATION, (k) => (k === IN_PARTICLE_AGE ? (tau + h / 2) / life : input(k)))
          for (let i = 0; i < 3; i++) {
            const a = S[i] + (E[i] - S[i]) * g
            p[i] += (v[i] + a * h / 2) * h
            v[i] += a * h
          }
        }
        for (let i = 0; i < 3; i++) expect(got[i]).toBeCloseTo(p[i], 3)
      }
    }
  })

  it('gives a bird tens of units of travel over its life', () => {
    const s = birds()
    const d = motionOffset(s, () => 0.5, 17, 17.5, 0, [1, 0, 0, 0, 1, 0, 0, 0, 1])!
    expect(Math.hypot(...d)).toBeGreaterThan(30)
  })

  it('falls back to Simpson\'s rule off the particle age and agrees with the closed form on a constant', () => {
    const f: ParticleFunction = { input: 3, rangeInput: 0, type: FN_MULTI_SPLINE, min: 0, max: 2, curves: [[{ end: MAX, coefs: [1, 0] }]] }
    const [i1, i2] = blendIntegrals(f, () => 0.25, 4, 10)
    expect(i1).toBeCloseTo(0.5 * 4, 9)
    expect(i2).toBeCloseTo(0.5 * 8, 9)
  })

  it('turns a world-coordinate system\'s acceleration into the location\'s frame, and leaves it out without one', () => {
    const s = birds()
    s.emitter.properties.selfAcceleration = constant(0)
    s.emitter.accelerationStart = [1, 0, 0]
    const yaw90 = [0, 0, 1, 0, 1, 0, -1, 0, 0] // world +x is the location's -z
    expectVec(motionOffset(s, () => 0, 2, 10, 0, yaw90), [0, 0, -2])
    expect(motionOffset(s, () => 0, 2, 10, 0, null)).toBeNull()
    s.coordinateSystem = 1
    expectVec(motionOffset(s, () => 0, 2, 10, 0, null), [2, 0, 0])
    s.flags |= SYSTEM_NO_VELOCITY
    expect(motionOffset(s, () => 0, 2, 10, 0, null)).toBeNull()
  })

  it('hands back the velocity the acceleration has added, in the same frame', () => {
    const s = birds()
    s.emitter.properties.selfAcceleration = constant(0)
    s.emitter.accelerationStart = [1, 0, 0]
    const yaw90 = [0, 0, 1, 0, 1, 0, -1, 0, 0]
    const vel: [number, number, number] = [9, 9, 9]
    motionOffset(s, () => 0, 2, 10, 0, yaw90, undefined, vel)
    expectVec(vel, [0, 0, -2])
  })
})

describe('particle velocity input (18) and the draw axis', () => {
  // A sprayer along +x at 1 wu/s whose scaleX is 10 x input 18, with a sideways acceleration of 3 wu/s^2.
  function streak(accel: boolean): IdleSystem {
    const s = birds()
    s.coordinateSystem = 1
    s.emitter.shape = 0
    s.emitter.emitterFlags = 0
    s.emitter.startingInterpolant = [0, 0, 0]
    s.emitter.endingInterpolant = undefined
    s.emitter.accelerationStart = accel ? [0, 3, 0] : undefined
    s.emitter.accelerationEnd = accel ? [0, 3, 0] : undefined
    s.emitter.properties = {
      emissionRadius: constant(0), velocity: constant(1), lifespan: constant(5), startingCount: constant(3), size: constant(1),
      selfAcceleration: constant(0), scaleX: { input: 18, rangeInput: 0, type: FN_MULTI_SPLINE, min: 0, max: 10, curves: [[{ end: MAX, coefs: [1, 0] }]] },
    }
    return s
  }
  const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }

  it('reads 0.1 x the speed: 1 wu/s gives input 0.1', () => {
    const ps = simulateSystem(streak(false), 3, 1, 0, on, [])
    expect(ps.length).toBeGreaterThan(0)
    for (const p of ps) {
      expect(p.scaleX).toBeCloseTo(1, 6)
      expectVec(p.dir, [1, 0, 0])
    }
  })

  it('reads the live speed and turns the axis with the velocity', () => {
    const ps: LiveParticle[] = simulateSystem(streak(true), 3, 1, 0, on, [])
    expect(ps.length).toBeGreaterThan(0)
    for (const p of ps) {
      // v = (1, 3 age, 0): input 18 = 0.1 |v|, the axis along v.
      const vy = 3 * p.age
      const len = Math.hypot(1, vy)
      expect(p.scaleX).toBeCloseTo(len, 6)
      expectVec(p.dir, [1 / len, vy / len, 0])
    }
  })
})

describe('translational offset', () => {
  it('lerps the spawn point between its interpolants by the property at the birth', () => {
    const s = birds()
    for (const sysAge of [0, 0.2, 0.55, 0.9]) {
      const input = (k: number) => (k === 1 ? sysAge : 0.3)
      const t = propertyAt(TRANSLATIONAL_OFFSET, input)
      expectVec(spawnOffset(s, input, 0), [0, 0, -10 + 20 * t])
    }
    s.emitter.endingInterpolant = undefined
    expectVec(spawnOffset(s, () => 0.5, 0), [0, 0, -10])
  })

  it('keeps a live particle where it spawned while the emitter sweeps on', () => {
    const s = birds()
    s.emitter.properties.velocity = constant(0)
    // A screen-facing style: under billboard 2 a velocity of 0 spawns at 0.001 (`launchSpeed`) and the particle drifts off the cube.
    s.emitter.billboard = 0
    s.emitter.accelerationStart = s.emitter.accelerationEnd = undefined
    s.emitter.properties.emissionRadius = constant(0)
    s.emitter.properties.translationalOffset = { input: 1, rangeInput: 0, type: 0, min: 0, max: 1 }
    // Births spread over each loop (a starting count is born at the loop's start, system age 0).
    s.emitter.properties.emissionRate = constant(5)
    const at = (t: number) => simulateSystem(s, t, 5, 0, { scaleA: 1, scaleB: 1, cameraDistance: 0 }, [])
    const key = (p: LiveParticle) => p.rand0
    const before = new Map(at(30).map((p) => [key(p), p.z]))
    const after = at(31.3)
    let same = 0
    for (const p of after) {
      const z = before.get(key(p))
      if (z !== undefined) {
        expect(p.z).toBeCloseTo(z, 9)
        same++
      }
    }
    expect(same).toBeGreaterThan(0)
    // The spawn points spread along the sweep (identity on the system age: -10 to +10).
    const zs = after.map((p) => p.z)
    expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(1)
  })
})

describe('lookback', () => {
  it('keeps a looping system\'s particles for their whole lifespan', () => {
    const s = birds()
    s.eventDuration = [1, 1]
    s.emitter.properties.lifespan = constant(20)
    s.emitter.properties.startingCount = constant(1)
    const out = simulateSystem(s, 100, 3, 0, { scaleA: 1, scaleB: 1, cameraDistance: 0 }, [], null)
    expect(out.length).toBe(20)
    expect(Math.max(...out.map((p) => p.age))).toBeGreaterThan(19)
  })

  it('is bounded by the pool\'s capacity, keeping the newest', () => {
    const s = birds()
    s.eventDuration = [0.01, 0.01]
    s.emitter.properties.lifespan = constant(1000)
    s.emitter.properties.startingCount = constant(64)
    const out = simulateSystem(s, 100, 3, 0, { scaleA: 1, scaleB: 1, cameraDistance: 0 }, [], null)
    expect(out.length).toBe(MAX_LIVE_PER_SYSTEM)
    expect(Math.min(...out.map((p) => p.age))).toBeLessThan(0.01)
  })
})

// The movement template's drag (pmov 7b6b8e9a: drag 2, Solitude's sparks f003617b; GPU update
// 87d4e118 v += dt * (... - p18 * v), infinite-library particle-motion.md section 4).
describe('movement drag', () => {
  it('damps the self-acceleration as the stepped integrator does', () => {
    const s = birds()
    s.emitter.properties.selfAcceleration = constant(0)
    s.emitter.accelerationStart = s.emitter.accelerationEnd = [0, 3, 0]
    s.emitter.movementDrag = constant(2)
    const age = 0.8
    const vel: [number, number, number] = [0, 0, 0]
    const d = motionOffset(s, () => 0, age, 10, 0, [1, 0, 0, 0, 1, 0, 0, 0, 1], undefined, vel)!
    let v = 0
    let p = 0
    const dt = 1e-5
    for (let t = 0; t < age - dt / 2; t += dt) {
      v += dt * (3 - 2 * v)
      p += dt * v
    }
    expect(vel[1]).toBeCloseTo(v, 4)
    expect(d[1]).toBeCloseTo(p, 4)
  })

  it('reads a plain constant only, and 0 without a template', () => {
    const s = birds()
    expect(movementDrag(s)).toBe(0)
    s.emitter.movementDrag = constant(2)
    expect(movementDrag(s)).toBe(2)
    s.emitter.movementDrag = ranged(1, 3, 21)
    expect(movementDrag(s)).toBe(0)
  })

  // The emitter's own movement block (infinite-library effects-gaps.md "Particle gravity": each step
  // v.z -= dt p0 4.1712594, v *= 1 - dt p1, rotation rate *= 1 - dt p2).
  function blast(velocity: number): IdleSystem {
    const s = birds()
    s.coordinateSystem = 1
    s.emitter.shape = 0
    s.emitter.emitterFlags = 0
    s.emitter.startingInterpolant = [0, 0, 0]
    s.emitter.endingInterpolant = undefined
    s.emitter.accelerationStart = s.emitter.accelerationEnd = undefined
    s.emitter.properties = {
      emissionRadius: constant(0), velocity: constant(velocity), lifespan: constant(5), startingCount: constant(3), size: constant(1),
    }
    return s
  }
  const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }

  it('Frag 61b3e97b system 5 (velocity 2, drag 4, gravity 0) is 0.47 wu from the blast at +0.73 s', () => {
    const s = blast(2)
    s.emitter.movementDrag = constant(4)
    expect(2 * dragKernels(movementDrag(s), 0.73)[0]).toBeCloseTo(0.5 * (1 - Math.exp(-4 * 0.73)), 9)
    const ps = simulateSystem(s, 0.73, 1, 0, on, [], 0)
    expect(ps.length).toBeGreaterThan(0)
    for (const p of ps) {
      expect(p.age).toBeCloseTo(0.73, 9)
      expect(Math.hypot(p.x, p.y, p.z)).toBeCloseTo(0.5 * (1 - Math.exp(-4 * 0.73)), 9)
    }
  })

  it('gravity (Spike ab351e9c system 5: 0.8, drag 2) falls as the stepped integrator does', () => {
    const s = blast(0)
    s.emitter.movementDrag = constant(2)
    s.emitter.movementGravity = constant(0.8)
    const age = 0.9
    const vel: [number, number, number] = [0, 0, 0]
    const d = gravityOffset(s, () => 0, age, 5, 0, null, undefined, vel)!
    let v = 0
    let p = 0
    const dt = 1e-5
    for (let t = 0; t < age - dt / 2; t += dt) {
      v -= dt * 0.8 * GRAVITY_SCALE
      v *= 1 - dt * 2
      p += dt * v
    }
    expect(vel[1]).toBeCloseTo(v, 3)
    expect(d[1]).toBeCloseTo(p, 3)
    expect(d[0]).toBe(0)
    expect(d[2]).toBe(0)
    // In the sim: a resting particle moves down by the same amount (GLB -y).
    const ps = simulateSystem(s, age, 1, 0, on, [], 0)
    expect(ps.length).toBeGreaterThan(0)
    for (const q of ps) expect(q.y).toBeCloseTo(p, 3)
    // A negative gravity (Frag system 3: -0.2..-0.5) rises.
    s.emitter.movementGravity = constant(-0.3)
    expect(gravityOffset(s, () => 0, age, 5, 0, null)![1]).toBeGreaterThan(0)
  })

  it('rotational drag (Frag system 5: 3) damps the rotation rate', () => {
    const s = blast(0)
    s.emitter.properties.rotationRate = constant(0.5)
    s.emitter.movementRotationalDrag = constant(3)
    expect(movementRotationalDrag(s)).toBe(3)
    const ps = simulateSystem(s, 0.6, 1, 0, on, [], 0)
    expect(ps.length).toBeGreaterThan(0)
    for (const q of ps) expect(q.angle).toBeCloseTo(2 * Math.PI * 0.5 * (1 - Math.exp(-3 * 0.6)) / 3, 9)
  })

  it('kernels: launch speed 1 under drag 2 travels at most 0.5', () => {
    expect(dragKernels(2, 1)[0]).toBeCloseTo((1 - Math.exp(-2)) / 2, 12)
    expect(dragKernels(2, 50)[0]).toBeCloseTo(0.5, 9)
  })
})