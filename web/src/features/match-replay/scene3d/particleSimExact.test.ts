// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * The CPU particle simulations' exactness guard for cost-only refactors: every state field of the
 * GPU generators' plays (`particleGenerators3d`) and of the effect emitters' particles
 * (`weaponIdleEffects3dModel` simulateSystem / simulateOnce), over seeded runs that walk every
 * emitter shape, function kind and force, to nine decimals. The snapshot was recorded on the code
 * BEFORE the hoisting and allocation work (perf/particles, 2026-12-03); any larger change fails it.
 *
 * Nine decimals, not every bit: JavaScript leaves the last bits of `Math.sin`, `Math.pow` and the
 * like to the engine, so full doubles held on Node 22 only and failed on Node 24 with the same code.
 */
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import {
  advancePlay,
  newPlay,
  setGenCastEvery,
  type GenCollider,
  type GenParticle,
  type GeneratorEntry,
  type GeneratorFunction,
  type GeneratorParticles,
} from './particleGenerators3d'
import {
  FN_CONSTANT,
  FN_IDENTITY,
  FN_MULTI_SPLINE,
  FN_PERIODIC,
  CAMERA_FIRST_PERSON,
  simulateOnce,
  simulateSystem,
  type IdleSystem,
  type LiveParticle,
} from './weaponIdleEffects3dModel'

afterEach(() => setGenCastEvery(4))

/** The state as recorded: every number to nine decimals (see the header). */
const recorded = (state: unknown): string => JSON.stringify(state, (_key, v: unknown) => (typeof v === 'number' ? Number(v.toFixed(9)) : v))

const fnRec = (type: number, coefs: number[], rangeMin = 0, rangeMax = 1, domainMax = 1, flags = 0): GeneratorFunction =>
  ({ type, domainMax, rangeMin, rangeMax, flags, exclusionMin: 0, exclusionMax: 0, coefs: [...coefs, 0, 0, 0, 0, 0, 0, 0, 0].slice(0, 8) })

// Function records: 0 identity 0.5..2; 1 a two-segment transition (sqrt then cubic) over 0.2..1.5;
// 5 a periodic wave (kind 9); 6 a power (kind 9 record) with saturation; 7 a cubic.
const FUNCTIONS: GeneratorFunction[] = [
  fnRec(0, [], 0.5, 2),
  fnRec(2, [1, 0, 0, 0, 0.2, 1.5], 0.1, 1.3, 0.4),
  fnRec(7, [0.5, -0.25, 0.1, 0.3], 0, 1, 1),
  fnRec(4, [2, -0.5], 0, 1, 1),
  fnRec(1, [0.75], 0, 1, 1),
  fnRec(3, [9, 0, 0, 0, 3, 0.25, 0.2, 1.1], 0.3, 2.5, 1),
  fnRec(9, [0.2, 1.4, 2.5], 0, 1, 1, 8),
  fnRec(7, [-1, 1.5, 0.2, 0.1], -0.5, 1.5, 1),
]

function richGen(shape: number, inside: number, extra: Partial<GeneratorParticles> = {}, ints: Record<string, number> = {}, floats: Record<string, number[]> = {}): GeneratorEntry {
  return {
    kind: 'particles', event: 0, delay: [0, 0], duration: [0.8, 0.8], name: `g${shape}`, shader: 's', blend: 9, maxLifetime: 1.5,
    particles: {
      ints: { max_count: 48, initialParticleCount: 6, emitterShape: shape, emitInsideShape: inside, useEmissionVelocity: 1, ...ints },
      floats: {
        lifetime: [1.2], lifetimeVariance: [0.4], initialSize: [0.1], initialSizeVariance: [0.05], initialVelocity: [0.5, -0.25, 1],
        initialVelocityVariance: [0.3, 0.2, 0.1], globalVelocityScale: [1.1], particleOpacity: [1], emitterScaleFactor: [1.5, 0.75, 2],
        emitterAngularSpread: [0.6], particleRotationRate: [10, 40], maxParticleVelocityMagnitude: [0.25], ...floats,
      },
      properties: {
        emissionRate: { input: 0, function: 1 },
        emissionRadius: { input: 2, function: 0, blend: 3, blendInput: 1 },
        emissionVelocityScaleProperty: { input: 2, function: 2, combine: 1, combineInput: 3 },
        initialParticleRotation: { input: 2, function: 4 },
        instanceScaleX: { input: 2, function: 5 },
        instanceScaleY: { input: 3, function: 6, combine: 2, combineInput: 4 },
        overallInstanceScale: { input: 7, function: 7 },
        overallInstanceScale2: { constant: 1.25 },
        alphaProperty: { input: 2, function: 2 },
        particleIntensity: { input: 0, function: 5 },
        baseMapFrameIndexProperty: { input: 2, function: 3 },
        alphaMapFrameIndexInput: { input: 6, function: 0 },
        gravityMultiplier: { input: 2, function: 0 },
        noiseStrengthMultiplier: { input: 2, function: 7 },
      },
      color: { from: 0, to: 3, input: 2, function: 2 },
      colors: [[1, 0.2, 0], [0.1, 1, 0.3], [0, 0.4, 1], [1, 1, 0.5]],
      functions: FUNCTIONS, textures: {},
      ...extra,
    },
  }
}

/** A floor at world y = -0.6 (a finite plane, so the cadence's plane cache runs). */
const floor: GenCollider = (from, dir, length, _sight, triangle) => {
  if (from.y < -0.6 || dir.y >= 0) return null
  const t = (from.y + 0.6) / -dir.y
  if (t > length) return null
  if (triangle) { triangle.a.set(-50, -0.6, -50); triangle.b.set(50, -0.6, -50); triangle.c.set(0, -0.6, 50) }
  return { point: from.clone().addScaledVector(dir, t), normal: new THREE.Vector3(0, 1, 0) }
}

const genState = (ps: GenParticle[]) => ps.map((p) => [p.age, p.inv, p.rate, p.rot, p.sx, p.sy, p.pos.x, p.pos.y, p.pos.z, p.local.x, p.local.y, p.local.z,
  p.spawn.x, p.spawn.y, p.spawn.z, p.vel.x, p.vel.y, p.vel.z, p.size, p.rand, ...p.color, p.frame, p.intensity, p.alphaFrame, p.hits, p.stuck ? 1 : 0])

describe('GPU generator plays: full state, as recorded on the unrefactored code', () => {
  const ages = [0, 0.05, 0.2, 0.37, 0.6, 0.9, 1.3]
  const cases: { name: string; gen: GeneratorEntry; seed: number; collide: GenCollider | null; every: number }[] = []
  for (let shape = 0; shape <= 6; shape++) {
    for (const inside of [0, 1]) cases.push({ name: `shape ${shape} inside ${inside}`, gen: richGen(shape, inside), seed: 100 + shape * 2 + inside, collide: null, every: 4 })
  }
  cases.push({ name: 'forces and noise', gen: richGen(3, 1, {}, { simulateGravity: 1, simulateAirResistance: 1, simulateGlobalWind: 1, noiseFieldSeed: 5 },
    { airResistance: [0.4], globalWindFriction: [0.3], noiseFieldRadius: [4], noiseFieldScale: [0.8] }), seed: 77, collide: null, every: 4 })
  cases.push({ name: 'local space', gen: richGen(0, 0, {}, { localSpaceSimulation: 1, billboardInLocalSpace: 1 }), seed: 78, collide: null, every: 4 })
  cases.push({ name: 'collision cadence 4', gen: richGen(3, 0, {}, { simulateGravity: 1, enablePhysicsCollision: 1, collisionBehavior: 0, collisionBounceLimit: 2 },
    { collisionBounce: [0.6], collisionBounceForward: [0.8], collisionRadius: [0.05], collisionOffset: [0.01] }), seed: 79, collide: floor, every: 4 })
  cases.push({ name: 'collision exact, sticking', gen: richGen(1, 1, {}, { simulateGravity: 1, enablePhysicsCollision: 1, collisionBehavior: 2, collisionBounceLimit: 1 },
    { collisionBounce: [0.5], collisionBounceForward: [1], collisionOffset: [0.02] }), seed: 80, collide: floor, every: 1 })
  cases.push({ name: 'no color, no properties', gen: richGen(5, 0, { color: undefined, properties: {} }), seed: 81, collide: null, every: 4 })

  it('matches the recorded state', () => {
    const out: Record<string, unknown> = {}
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.7, 1.1))
    for (const c of cases) {
      setGenCastEvery(c.every)
      const st = newPlay(new THREE.Vector3(1, 2, 3), 1.5, c.seed, 1, null)
      st.q.copy(q)
      st.origin.set(0.2, -0.1, 0.4)
      st.cam = 0.35
      const frames: unknown[] = []
      for (const t of ages) {
        advancePlay(c.gen, st, t, 0.8, 0.6, false, c.collide)
        frames.push(genState(st.particles))
      }
      out[c.name] = frames
    }
    expect(recorded(out)).toMatchSnapshot()
  })
})

const MAX = 3.4028234663852886e38

function emitterSystem(shape: number, flags = 0): IdleSystem {
  const periodic = { type: FN_PERIODIC, input: 0, rangeInput: 23, ranged: true, min: 0.2, max: 1.4,
    periodic: [{ onde: 12, frequence: 3, phase: 0.1, min: 0, max: 1 }, { onde: 9, frequence: 2, phase: 0.3, min: 0.2, max: 0.9 }] }
  return {
    location: 'l', event: 3, eventFlags: 0, eventDuration: [0.7, 1.1], coordinateSystem: 1,
    cameraMode: CAMERA_FIRST_PERSON, flags, sizeScale: 1.2, particle: 'p',
    emitter: {
      flags: 0, appearance: 0x1f, particleFlags: 0, shape, axisScale: [0.5, 1, 1.5], direction: [0.2, 1, 0.1], emitterFlags: 0x04,
      startingInterpolant: [0, 0.1, 0], endingInterpolant: [0.3, 0, -0.2], accelerationStart: [0, -1, 0], accelerationEnd: [0.5, 0.2, 0], billboard: 0,
      properties: {
        lifespan: { type: FN_CONSTANT, input: 1, rangeInput: 24, ranged: true, min: 0.4, max: 0.9 },
        emissionRate: { type: FN_IDENTITY, input: 14, rangeInput: 0, min: 4, max: 30 },
        startingCount: { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 3, max: 3 },
        emissionRadius: { type: FN_IDENTITY, input: 22, rangeInput: 0, min: 0.1, max: 0.5 },
        emissionAngle: { type: FN_CONSTANT, input: 1, rangeInput: 0, min: 25, max: 25 },
        velocity: { type: FN_MULTI_SPLINE, input: 0, rangeInput: 21, ranged: true, min: 0.5, max: 3, curves: [[{ end: 0.5, coefs: [1, 0] }, { end: MAX, coefs: [-1, 1] }], [{ end: MAX, coefs: [0.5, 0.25] }]] },
        size: periodic,
        scale: { type: FN_IDENTITY, input: 0, rangeInput: 0, min: 1, max: 0.5, modifier: 2, modifierInput: 13 },
        alpha: { type: FN_MULTI_SPLINE, input: 0, rangeInput: 2, min: 1, max: 0, curves: [[{ end: MAX, coefs: [1, 0] }]] },
        alpha2: periodic,
        intensity: { type: FN_PERIODIC, input: 0, rangeInput: 0, min: 1, max: 3, periodic: [{ onde: 14, frequence: 5, phase: 0, min: 0, max: 1 }] },
        rotation: { type: FN_IDENTITY, input: 0, rangeInput: 0, min: 0, max: 0.5 },
        rotationRate: periodic,
        frameIndex: { type: FN_CONSTANT, input: 0, rangeInput: 0, min: 2, max: 2 },
        animationRate: { type: FN_CONSTANT, input: 0, rangeInput: 0, min: 6, max: 6 },
        paletteAnimation: { type: FN_IDENTITY, input: 22, rangeInput: 0, min: 0, max: 1 },
        translationalOffset: { type: FN_PERIODIC, input: 1, rangeInput: 0, min: 0, max: 1, periodic: [{ onde: 13, frequence: 1, phase: 0, min: 0, max: 1 }] },
        selfAcceleration: { type: FN_PERIODIC, input: 0, rangeInput: 0, min: 0, max: 1, periodic: [{ onde: 15, frequence: 2, phase: 0, min: 0, max: 1 }] },
        tint: { type: FN_PERIODIC, input: 0, rangeInput: 0, min: 0, max: 1, periodic: [{ onde: 16, frequence: 1, phase: 0, min: 0, max: 1 }], colors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
        tint2: { type: FN_CONSTANT, input: 0, rangeInput: 0, min: 0, max: 0, color: [0.5, 0.6, 0.7] },
      },
    },
    render: { appearance: 0, blendMode: 9, shader: 's', textures: [], constants: {} },
  } as unknown as IdleSystem
}

// The instrument's fields (`life`, `intensity`, read by levelEffectDebug3d) came after the recording.
const liveState = (ps: LiveParticle[]) => ps.map(({ life: _life, intensity: _intensity, ...p }) => Object.values(p).flat())

describe('effect emitter particles: full state, as recorded on the unrefactored code', () => {
  it('matches the recorded state', () => {
    const inputs = { scaleA: 0.9, scaleB: 0.7, cameraDistance: 0.3, worldToEmitter: [1, 0, 0, 0, 0, 1, 0, -1, 0], teamColor: [0.2, 0.4, 0.9] as [number, number, number] }
    const out: Record<string, unknown> = {}
    for (const shape of [0, 2, 7, 9, 10, 4]) {
      for (const t of [0.05, 0.33, 0.8, 2.6]) {
        out[`system ${shape} @${t}`] = liveState(simulateSystem(emitterSystem(shape), t, 17, shape * 3, inputs, []))
        out[`once ${shape} @${t}`] = liveState(simulateOnce(emitterSystem(shape), t, 19, shape * 5, inputs, []))
        out[`triggered ${shape} @${t}`] = liveState(simulateSystem(emitterSystem(shape, 1 << 13), t, 23, 2, inputs, [], 0.01))
      }
    }
    expect(recorded(out)).toMatchSnapshot()
  })
})
