// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'

import type { EffectFiles, ParticleLight } from './particleDraw3d'
import { particleBlendOf } from './particleDraw3d'
import {
  advancePlay,
  chainPosition,
  drawAt,
  GEN_DISPATCH,
  genDrawsPerParticle,
  generatorSeconds,
  genCameraInput,
  genCastStats,
  genExposure,
  genLit,
  genNoBloom,
  genProperty,
  GeneratorPools,
  newPlay,
  setGenCastEvery,
  stepPlay,
  type GenCollider,
  type GenParticle,
  type GeneratorEntry,
  type GeneratorParticles,
} from './particleGenerators3d'

// The collision tests below set the cast cadence; restore the module default after each.
afterEach(() => setGenCastEvery(4))

const one = { constant: 1 }

/** A generator: `n` particles at once, living `life` s, moving at `vel` (game axes), no emission after. */
function gen(over: Partial<GeneratorParticles> = {}, life = 2, n = 4, vel = [0, 0, 0]): GeneratorEntry {
  return {
    kind: 'particles', event: 0, delay: [0, 0], duration: [0.5, 0.5], name: 'g', shader: 's', blend: 9, maxLifetime: 1,
    particles: {
      ints: { max_count: 16, initialParticleCount: n, emitterShape: 6 },
      floats: { lifetime: [life], initialSize: [0.1], initialVelocity: vel, globalVelocityScale: [1], particleOpacity: [1] },
      properties: { emissionRate: { constant: 0 }, emissionVelocityScaleProperty: one, instanceScaleX: one, instanceScaleY: one,
        overallInstanceScale: one, overallInstanceScale2: one, alphaProperty: one, particleIntensity: one },
      functions: [], colors: [], textures: { baseMap: { name: 'baseMap', file: 'fx-1.png', layers: 1, srgb: true, signed: false } },
      ...over,
    },
  }
}

const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles

describe('genProperty', () => {
  it('reads a constant, and a function within its first record\'s range', () => {
    const pg = gen().particles
    expect(genProperty(pg, { constant: 3 }, [])).toBe(3)
    pg.functions = [{ type: 0, domainMax: 1, rangeMin: 2, rangeMax: 4, flags: 0, exclusionMin: 0, exclusionMax: 0, coefs: [0, 0, 0, 0, 0, 0, 0, 0] }]
    expect(genProperty(pg, { input: 2, function: 0 }, [0, 0, 0.5])).toBeCloseTo(3) // identity at 0.5, ranged 2..4
    expect(genProperty(pg, { input: 2, function: 0, combine: 2, combineInput: 3 }, [0, 0, 0.5, 2])).toBeCloseTo(6)
  })
})

describe('a play', () => {
  it('bursts min(initialParticleCount, max_count) at its start', () => {
    const g = gen({}, 2, 40)
    const st = newPlay(new THREE.Vector3(), 1, 7)
    advancePlay(g, st, 0, 1, 1, false)
    expect(st.particles).toHaveLength(16)
  })

  it('is the same at an age whether stepped there or simulated from its start', () => {
    const g = gen({ ints: { max_count: 16, initialParticleCount: 4, emitterShape: 3 }, floats: { lifetime: [2], initialSize: [0.1],
      initialVelocity: [1, 0, 0], initialVelocityVariance: [0.5, 0.5, 0.5], globalVelocityScale: [1] } })
    const a = newPlay(new THREE.Vector3(), 1, 11)
    for (const t of [0.1, 0.3, 0.45, 0.9]) advancePlay(g, a, t, 1, 1, false)
    const b = newPlay(new THREE.Vector3(), 1, 11)
    advancePlay(g, b, 0.9, 1, 1, false)
    expect(a.particles.length).toBe(b.particles.length)
    a.particles.forEach((p, i) => expect(p.pos.distanceTo(b.particles[i].pos)).toBeLessThan(1e-4))
  })

  it('kills a particle at the end of its life', () => {
    const st = newPlay(new THREE.Vector3(), 1, 3)
    advancePlay(gen({}, 0.5), st, 0.6, 1, 1, false)
    expect(st.particles).toHaveLength(0)
  })

  it('falls under gravity (game z, down)', () => {
    const g = gen({ ints: { max_count: 4, initialParticleCount: 1, emitterShape: 6, simulateGravity: 1 } })
    g.particles.properties.gravityMultiplier = one
    const st = newPlay(new THREE.Vector3(), 1, 5)
    advancePlay(g, st, 1, 1, 1, false)
    expect(st.particles[0].vel.z).toBeLessThan(0)
    expect(st.particles[0].pos.z).toBeLessThan(0)
  })

  it('lasts its delay, its emission window and its particles\' life', () => {
    const g = gen({}, 2)
    g.delay = [0.25, 0.25]
    expect(generatorSeconds(g)).toBeCloseTo(0.25 + 0.5 + 2)
  })
})

describe('collision (d4423cf1 collision block)', () => {
  // A floor at world y = -1 (game z = -1 for a play at the origin, scale 1).
  const floor: GenCollider = (from: THREE.Vector3, dir: THREE.Vector3, length: number) => {
    if (from.y < -1 || dir.y >= 0) return null
    const t = (from.y + 1) / -dir.y
    return t <= length ? { point: from.clone().addScaledVector(dir, t), normal: new THREE.Vector3(0, 1, 0) } : null
  }
  /** One particle falling at 2 u/s (game -z) and drifting at 1 u/s (game +x), colliding with `ints` and `floats`. */
  const falling = (ints: Record<string, number>, floats: Record<string, number[]> = {}) => gen({
    ints: { max_count: 4, initialParticleCount: 1, emitterShape: 6, enablePhysicsCollision: 1, ...ints },
    floats: { lifetime: [4], initialSize: [0.1], initialVelocity: [1, 0, -2], globalVelocityScale: [1], particleOpacity: [1],
      collisionBounce: [0.5], collisionBounceForward: [1], ...floats },
  })

  it('sticks past the bounce limit (behavior 2), collisionOffset off the surface, and stays', () => {
    const st = newPlay(new THREE.Vector3(), 1, 5)
    advancePlay(falling({ collisionBehavior: 2, collisionBounceLimit: 0, simulateGravity: 1 }, { collisionOffset: [0.05] }), st, 2, 1, 1, false, floor)
    const p = st.particles[0]
    expect(p.stuck).toBe(true)
    expect(p.pos.z).toBeCloseTo(-0.95, 6)
    expect(p.vel.length()).toBe(0)
  })

  it('dies past the bounce limit (behavior 1)', () => {
    const st = newPlay(new THREE.Vector3(), 1, 5)
    advancePlay(falling({ collisionBehavior: 1, collisionBounceLimit: 0 }), st, 1, 1, 1, false, floor)
    expect(st.particles).toHaveLength(0)
  })

  it('bounces: z by collisionBounce, x and y by collisionBounce . collisionBounceForward', () => {
    setGenCastEvery(1) // the response math in isolation, not through the cadence's plane cache
    const st = newPlay(new THREE.Vector3(), 1, 5)
    advancePlay(falling({ collisionBehavior: 0, collisionBounceLimit: 3 }, { collisionBounceForward: [0.5] }), st, 0.6, 1, 1, false, floor)
    const p = st.particles[0]
    expect(p.hits).toBe(1)
    expect(p.vel.z).toBeCloseTo(1, 6) // -2 reflected, x 0.5
    expect(p.vel.x).toBeCloseTo(0.25, 6) // 1 x 0.5 x 0.5
    expect(p.pos.z).toBeGreaterThan(-1)
  })

  it('passes through without enablePhysicsCollision or a cast, and waits out collisionTimeDelay', () => {
    const off = newPlay(new THREE.Vector3(), 1, 5)
    advancePlay(falling({ enablePhysicsCollision: 0, collisionBehavior: 1 }), off, 1, 1, 1, false, floor)
    expect(off.particles[0].pos.z).toBeCloseTo(-2, 6)
    const none = newPlay(new THREE.Vector3(), 1, 5)
    advancePlay(falling({ collisionBehavior: 1 }), none, 1, 1, 1, false, null)
    expect(none.particles[0].pos.z).toBeCloseTo(-2, 6)
    // The grace: 2 s of a 4 s life is normalized age 0.5; the floor is crossed at 0.5 s.
    const late = newPlay(new THREE.Vector3(), 1, 5)
    advancePlay(falling({ collisionBehavior: 1 }, { collisionTimeDelay: [2] }), late, 1, 1, 1, false, floor)
    expect(late.particles).toHaveLength(1)
  })
})

describe('update digest (allocation-free refactor guard)', () => {
  // A fixed per-field weight for every field the update touches, so any exact change in any
  // particle field shifts the digest. The expected value below was recorded by this very test on
  // the UNCHANGED code (printed, then pasted back as the literal); the refactored update must
  // reproduce it bit for bit.
  const W = [
    1, 1e3, 1e6, 1e9, 1e12, 1e15, 1e18, // age, inv, rot, sx, sy, size, rand
    2, 2e3, 2e6, 2e9, 2e12, 2e15, 2e18, // color r, g, b, a, frame, intensity, alphaFrame
    3, 3e3, 3e6, 3e9, 3e12, 3e15, 3e18, // pos x, y, z, vel x, y, z
  ]
  const digest = (ps: GenParticle[]): number => {
    let d = 0
    for (const p of ps) {
      d += p.age * W[0] + p.inv * W[1] + p.rot * W[2] + p.sx * W[3] + p.sy * W[4] + p.size * W[5] + p.rand * W[6]
      d += p.color[0] * W[7] + p.color[1] * W[8] + p.color[2] * W[9] + p.color[3] * W[10] + p.frame * W[11]
      d += p.intensity * W[12] + p.alphaFrame * W[13]
      d += p.pos.x * W[14] + p.pos.y * W[15] + p.pos.z * W[16] + p.vel.x * W[17] + p.vel.y * W[18] + p.vel.z * W[19]
    }
    return d
  }
  const ages = [0, 1 / 30, 2 / 30, 3 / 30, 4 / 30, 5 / 30, 0.7, 0.75, 1, 1.25]
  const floor = (from: THREE.Vector3, dir: THREE.Vector3, length: number) => {
    if (from.y < -1 || dir.y >= 0) return null
    const t = (from.y + 1) / -dir.y
    return t <= length ? { point: from.clone().addScaledVector(dir, t), normal: new THREE.Vector3(0, 1, 0) } : null
  }
  // Covers, in order: the constant-color burst, gravity, air resistance, global wind, the noise
  // field, a non-constant color table, and a collision.
  const plays: { gen: GeneratorEntry; seed: number; collide: GenCollider | null }[] = [
    { gen: gen({}, 2, 4, [1, 0, -2]), seed: 7, collide: null },
    { gen: gen({ ints: { max_count: 16, initialParticleCount: 4, emitterShape: 6, simulateGravity: 1 } }), seed: 8, collide: null },
    { gen: gen({ ints: { max_count: 16, initialParticleCount: 4, emitterShape: 6, simulateAirResistance: 1 }, floats: { lifetime: [2], initialSize: [0.1], initialVelocity: [1, 0, -2], globalVelocityScale: [1], particleOpacity: [1], airResistance: [0.5] } }), seed: 9, collide: null },
    { gen: gen({ ints: { max_count: 16, initialParticleCount: 4, emitterShape: 6, simulateGlobalWind: 1 }, floats: { lifetime: [2], initialSize: [0.1], initialVelocity: [1, 0, -2], globalVelocityScale: [1], particleOpacity: [1], globalWindFriction: [0.5] } }), seed: 10, collide: null },
    { gen: gen({ ints: { max_count: 16, initialParticleCount: 4, emitterShape: 6, noiseFieldSeed: 11 }, floats: { lifetime: [2], initialSize: [0.1], initialVelocity: [1, 0, -2], globalVelocityScale: [1], particleOpacity: [1], noiseFieldRadius: [2], noiseFieldScale: [1] }, properties: { emissionRate: { constant: 0 }, emissionVelocityScaleProperty: one, instanceScaleX: one, instanceScaleY: one, overallInstanceScale: one, overallInstanceScale2: one, alphaProperty: one, particleIntensity: one, noiseStrengthMultiplier: one } }), seed: 11, collide: null },
    { gen: gen({ ints: { max_count: 16, initialParticleCount: 4, emitterShape: 6 }, color: { from: 0, to: 3, input: 2 }, colors: [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0]] }), seed: 12, collide: null },
    { gen: gen({ ints: { max_count: 16, initialParticleCount: 4, emitterShape: 6, enablePhysicsCollision: 1, collisionBehavior: 0, collisionBounceLimit: 3, simulateGravity: 1 }, floats: { lifetime: [4], initialSize: [0.1], initialVelocity: [1, 0, -2], globalVelocityScale: [1], particleOpacity: [1], collisionBounce: [0.5], collisionBounceForward: [1] } }), seed: 13, collide: floor },
  ]
  // Recorded by this test on the UNCHANGED code (2026-11-28), before the allocation-free
  // refactor, as [seed, [digest per age]] for the plays above. The refactored update must
  // reproduce it bit for bit. Re-recorded once (perf/gpu-step0, 2026-12-04) for the game's
  // random chain order (particleGenerators3d.ts GEN_SHAPE_DRAWS): a stated picture change.
  const EXPECTED: [number, number[]][] = [[7,[2822918075566105000,2822918075565305000,2822918075564505600,2822918075563705000,2822918075562905600,2822918075562105300,2822918075549305300,2822918075548105000,2822918075542105000,2822918075536106000]],[8,[2395277227240048600,2395277227240048600,2395277227240048600,2395277227240048600,2395277227240048600,2395277227240048600,2395277227240048600,2395277227240048600,2395277227240048600,2395277227240048600]],[9,[1919636402913991200,1920083616285099000,1920514318280309200,1920929412086314500,1921329735914148900,1921716068758421000,1926464106438445600,1926804505698358300,1928323794707801000,1929590277630319000]],[10,[1467995566587933700,1468395566387147300,1468788899523040300,1469175677106668500,1469556008397236200,1469930000832961300,1475132858560192300,1475552083918595000,1477499008776865800,1479215415608203000]],[11,[2016354714568626200,2016599186366396700,2016792569962790100,2016905093003828700,2016953214002762500,2016975757793134600,2013974109790773800,2013385406882299100,2013451930962940700,2013451930956215000]],[12,[2588713850541310000,2588713850541310000,2588713850541310000,2588713850541310000,2588713850541310000,2588713850541310000,2588713850541310000,2588713850541310000,2588713850541310000,2588713850541310000]],[13,[2113073026223259600,2113073026222460000,2113073026221660200,2113073026220859600,2113073026220059600,2113073026219260000,2149073020213460000,2149073020214060000,2149073020217059600,2149073020220059600]]]
  it('matches the digest recorded on the unchanged code, exactly', () => {
    setGenCastEvery(1) // the literal was recorded on the exact, every-step cast
    const got: [number, number[]][] = []
    for (const { gen, seed, collide } of plays) {
      const st = newPlay(new THREE.Vector3(), 1, seed)
      const ds: number[] = []
      for (const t of ages) {
        advancePlay(gen, st, t, 1, 1, false, collide)
        ds.push(digest(st.particles))
      }
      got.push([seed, ds])
    }
    expect(got).toEqual(EXPECTED)
  })

  it('a play caught up under a deadline over many frames ends in the exact state of one unbounded call', () => {
    for (const { gen, seed, collide } of plays) {
      const once = newPlay(new THREE.Vector3(), 1, seed)
      advancePlay(gen, once, 1.25, 1, 1, false, collide)
      const sliced = newPlay(new THREE.Vector3(), 1, seed)
      // A deadline already passed: each call takes one step at most (the first also the zero step).
      let calls = 0
      while (sliced.age < 1.25 - 1e-9 && calls < 200) { advancePlay(gen, sliced, 1.25, 1, 1, false, collide, 0); calls++ }
      expect(calls).toBeGreaterThan(10)
      expect(sliced.age).toBe(once.age)
      expect(digest(sliced.particles)).toBe(digest(once.particles))
    }
  })
})

describe('collision cast cadence (a real cast every Nth step)', () => {
  // The seed-13 collision play of the digest, its floor wrapped to count every cast it receives.
  const play = (calls: { n: number }) => {
    const g = gen({ ints: { max_count: 16, initialParticleCount: 4, emitterShape: 6, enablePhysicsCollision: 1, collisionBehavior: 0, collisionBounceLimit: 3, simulateGravity: 1 }, floats: { lifetime: [4], initialSize: [0.1], initialVelocity: [1, 0, -2], globalVelocityScale: [1], particleOpacity: [1], collisionBounce: [0.5], collisionBounceForward: [1] } })
    const st = newPlay(new THREE.Vector3(), 1, 13)
    const floor: GenCollider = (from: THREE.Vector3, dir: THREE.Vector3, length: number) => {
      calls.n++
      if (from.y < -1 || dir.y >= 0) return null
      const t = (from.y + 1) / -dir.y
      return t <= length ? { point: from.clone().addScaledVector(dir, t), normal: new THREE.Vector3(0, 1, 0) } : null
    }
    return { g, st, floor }
  }
  const worldY = (p: GenParticle) => p.pos.z // world y = game z, for a play at the origin scale 1

  it('at every = 4 keeps every particle at or above the floor, still bounces, and cuts the casts to about a third', () => {
    const ages = [0, 1 / 30, 2 / 30, 3 / 30, 4 / 30, 5 / 30, 0.7, 0.75, 1, 1.25]
    // exact run, to compare the cast count against
    const ex = { n: 0 }
    setGenCastEvery(1)
    const e = play(ex)
    for (const t of ages) advancePlay(e.g, e.st, t, 1, 1, false, e.floor)
    // cadence run
    const ca = { n: 0 }
    setGenCastEvery(4)
    const c = play(ca)
    for (const t of ages) advancePlay(c.g, c.st, t, 1, 1, false, c.floor)
    for (const p of c.st.particles) expect(worldY(p)).toBeGreaterThanOrEqual(-1 - 1e-6)
    expect(c.st.particles.some((p) => p.hits > 0)).toBe(true)
    // The budget cuts the casts well below every-step; the phase-staggered first casts are longer
    // (phase up to `every`), so the bound is looser than the old /3.
    expect(ca.n).toBeLessThan(ex.n / 2 + 10)
  })

  it('at every = 1 does no plane tests', () => {
    setGenCastEvery(1)
    const before = genCastStats.plane
    const { g, st, floor } = play({ n: 0 })
    advancePlay(g, st, 1, 1, 1, false, floor)
    expect(genCastStats.plane).toBe(before)
  })

  it('at every = 4 over varying step lengths keeps every particle at or above the floor', () => {
    setGenCastEvery(4)
    const { g, st, floor } = play({ n: 0 })
    // Alternating tiny (1/240) and full (1/30) steps: a lookahead sized from the current step alone
    // would tunnel the floor on a step whose travel exceeds it.
    const dts: number[] = []
    for (let i = 0; i < 10; i++) dts.push(1 / 240, 1 / 30)
    let t = 0
    for (const dt of dts) {
      t += dt
      stepPlay(g, st, dt, 1, 1, false, floor)
    }
    expect(t).toBeCloseTo(3 / 8, 5) // 10/240 + 10/30 = 3/8
    for (const p of st.particles) expect(worldY(p)).toBeGreaterThanOrEqual(-1 - 1e-6)
  })

  it('stages a burst of colliding particles so one step carries at most about half of them', () => {
    // A flat open area: the only floor is far below (y = -25), so every real cast misses; the miss
    // still tops the distance budget (the corridor is known clear), and the phase staggers the
    // budget so the recasts spread over the cadence's steps. The collider counts every call it
    // receives, bucketed by the step that made it.
    const perStep: number[] = []
    const counting: GenCollider = (from: THREE.Vector3, dir: THREE.Vector3, length: number) => {
      perStep[perStep.length - 1] = (perStep[perStep.length - 1] ?? 0) + 1
      if (from.y < -25 || dir.y >= 0) return null
      const t = (from.y + 25) / -dir.y
      return t <= length ? { point: from.clone().addScaledVector(dir, t), normal: new THREE.Vector3(0, 1, 0) } : null
    }
    const g = gen({ ints: { max_count: 64, initialParticleCount: 48, emitterShape: 6, enablePhysicsCollision: 1, simulateGravity: 1 },
      floats: { lifetime: [4], initialSize: [0.1], initialVelocity: [0, 0, -1], globalVelocityScale: [1], particleOpacity: [1], collisionBounce: [0.5], collisionBounceForward: [1] } })
    const st = newPlay(new THREE.Vector3(), 1, 21)
    setGenCastEvery(4)
    for (let i = 0; i <= 12; i++) { perStep.push(0); advancePlay(g, st, i / 30, 1, 1, false, counting) }
    const total = perStep.reduce((a, b) => a + b, 0)
    expect(total).toBeGreaterThan(0)
    // The burst's 48 first casts land together on its first real step (index 1); the count cadence
    // would then put the whole burst's recasts on every following step. The distance budget plus
    // the phase's staggered budget spread the recasts instead: after that first step, no single
    // step carries more than about half the burst, and the recasts span several steps.
    const afterFirst = perStep.slice(2)
    expect(Math.max(...afterFirst)).toBeLessThanOrEqual(48 / 2)
    expect(afterFirst.filter((n) => n > 0).length).toBeGreaterThan(1)
  })

  it('lets a particle fall off the edge of a finite surface, not bounce off the plane beyond it', () => {
    // The surface is one finite triangle, the plane y = 0 for x <= 0 only; the cast's 5th argument
    // receives it (a brute ray-triangle test), so the plane test sees the edge.
    const tri = new THREE.Triangle(new THREE.Vector3(-6, 0, -3), new THREE.Vector3(-6, 0, 3), new THREE.Vector3(0, 0, 3))
    const triAB = new THREE.Vector3()
    const triAC = new THREE.Vector3()
    const finite: GenCollider = (from: THREE.Vector3, dir: THREE.Vector3, length: number, _sight?: boolean, triangle?: THREE.Triangle | null) => {
      if (dir.y >= 0) return null
      // Ray-plane: y = 0, the triangle's plane.
      const t = -from.y / dir.y
      if (!(t > 0) || t > length) return null
      const qx = from.x + dir.x * t
      const qz = from.z + dir.z * t
      if (qx > 0) return null // past the triangle's edge (x > 0)
      triAB.copy(tri.b).sub(tri.a)
      triAC.copy(tri.c).sub(tri.a)
      const dAB = triAB.x * (qx - tri.a.x) + triAB.z * (qz - tri.a.z)
      const dAC = triAC.x * (qx - tri.a.x) + triAC.z * (qz - tri.a.z)
      const dAA = triAB.x * triAC.x + triAB.z * triAC.z
      const dCA = -triAC.x * triAB.x - triAC.z * triAB.z + dAB
      if (dAB < 0 || dCA < 0 || dAA * dAB > dAB * dAB + dCA * dAC) return null
      if (triangle) { triangle.a.copy(tri.a); triangle.b.copy(tri.b); triangle.c.copy(tri.c) }
      return { point: new THREE.Vector3(qx, 0, qz), normal: new THREE.Vector3(0, 1, 0) }
    }
    // Launched along +x just above the floor, falling under gravity: it crosses the edge at
    // x = 0 and must drop below the floor's height past it (no bounce off air).
    const g = gen({ ints: { max_count: 4, initialParticleCount: 1, emitterShape: 6, enablePhysicsCollision: 1, simulateGravity: 1 },
      floats: { lifetime: [4], initialSize: [0.1], initialVelocity: [1.5, 0, -1], globalVelocityScale: [1], particleOpacity: [1], collisionBounce: [0.5], collisionBounceForward: [1] } })
    const st = newPlay(new THREE.Vector3(), 1, 23)
    setGenCastEvery(4)
    stepPlay(g, st, 0, 1, 1, false, finite)
    for (let i = 0; i < 90; i++) stepPlay(g, st, 1 / 30, 1, 1, false, finite)
    const p = st.particles[0]
    expect(p.pos.x).toBeGreaterThan(0.3) // past the edge, well clear of the collision radius
    expect(p.pos.z).toBeLessThan(-0.05) // below the floor's height: it fell off
  })

  it('bouncing on a large triangle: the cached hit triangle keeps the plane tests from becoming recasts', () => {
    // A large floor triangle (y = -1) that writes its vertices into the cast's triangle argument.
    // A spark bouncing on it should mostly plane-test the cached surface; if the first hit's
    // triangle were never captured, every plane test would fall "outside" a degenerate triangle and
    // recast, so real casts would be nearly as many as plane tests.
    const tri = new THREE.Triangle(new THREE.Vector3(-4, -1, -4), new THREE.Vector3(4, -1, -4), new THREE.Vector3(4, -1, 4))
    const floorTri: GenCollider = (from: THREE.Vector3, dir: THREE.Vector3, length: number, _sight?: boolean, triangle?: THREE.Triangle | null) => {
      if (from.y < -1 || dir.y >= 0) return null
      const t = (from.y + 1) / -dir.y
      if (t > length) return null
      if (triangle) { triangle.a.copy(tri.a); triangle.b.copy(tri.b); triangle.c.copy(tri.c) }
      return { point: from.clone().addScaledVector(dir, t), normal: new THREE.Vector3(0, 1, 0) }
    }
    const g = gen({ ints: { max_count: 4, initialParticleCount: 1, emitterShape: 6, enablePhysicsCollision: 1, collisionBehavior: 0, collisionBounceLimit: 99, simulateGravity: 1 },
      floats: { lifetime: [4], initialSize: [0.1], initialVelocity: [0, 0, -2], globalVelocityScale: [1], particleOpacity: [1], collisionBounce: [0.5], collisionBounceForward: [1] } })
    const st = newPlay(new THREE.Vector3(), 1, 29)
    setGenCastEvery(4)
    const r0 = genCastStats.real, pl0 = genCastStats.plane
    advancePlay(g, st, 2, 1, 1, false, floorTri)
    const real = genCastStats.real - r0
    const plane = genCastStats.plane - pl0
    expect(real).toBeGreaterThan(0)
    expect(plane).toBeGreaterThan(2 * real) // the cached triangle keeps the in-between steps plane-testing
  })

  it('rolls the per-frame real-cast count into genCastStats.frame and maxFrame', () => {
    genCastStats.frame = 0 // a clean frame, so this run's casts are all that count
    setGenCastEvery(1) // exact: every check is a real cast
    const { g, st, floor } = play({ n: 0 })
    const f0 = genCastStats.frame
    advancePlay(g, st, 1 / 30, 1, 1, false, floor) // a real step: the burst's particles cast
    const f1 = genCastStats.frame
    expect(f1).toBeGreaterThan(f0)
    const before = genCastStats.maxFrame
    const pools = new GeneratorPools(new THREE.Group(), 'test')
    pools.begin() // the frame's count rolls into maxFrame and the counter starts over
    expect(genCastStats.maxFrame).toBeGreaterThanOrEqual(Math.max(before, f1))
    expect(genCastStats.frame).toBe(0)
    pools.dispose()
  })
})

describe('GeneratorPools', () => {
  it('keeps an idle loop alive after fifteen seconds', () => {
    const pools = new GeneratorPools(new THREE.Group(), 'test')
    const g = gen({}, 5, 1)
    pools.begin()
    expect(pools.play('idle', g, files, new THREE.Matrix4(), 100, 9, true)).toBe(true)
    pools.end()
    expect(pools.count).toBe(1)
    pools.dispose()
  })
  it('warms a loop first drawn deep into its life over its particles\' lifetime (a paused frame is not empty)', () => {
    const pools = new GeneratorPools(new THREE.Group(), 'test')
    // The plasma grenade's resting glow shape: no burst, a continuous emission, 0.75 s lives.
    const g = { ...gen({ properties: { ...gen().particles.properties, emissionRate: { constant: 20 } } }, 0.75, 0), maxLifetime: 0.75 }
    pools.begin()
    pools.play('rest', g, files, new THREE.Matrix4(), 14, 9, true)
    pools.end()
    expect(pools.count).toBeGreaterThan(10)
    // The same frame again (paused): the same particles, no more.
    const n = pools.count
    pools.begin()
    pools.play('rest', g, files, new THREE.Matrix4(), 14, 9, true)
    pools.end()
    expect(pools.count).toBe(n)
    pools.dispose()
  })
  it('draws game +z as the view\'s up, at the anchor, and re-simulates on a scrub back', () => {
    // The CPU pool's writer (the GPU path, genGpuPool3d, has its own tests).
    ;(window as { __it3dGenGpuOff?: boolean }).__it3dGenGpuOff = true
    onTestFinished(() => { delete (window as { __it3dGenGpuOff?: boolean }).__it3dGenGpuOff })
    const root = new THREE.Group()
    const pools = new GeneratorPools(root, 'test')
    const g = gen({}, 5, 1, [0, 0, 1])
    const anchor = new THREE.Matrix4().makeTranslation(10, 0, 0)
    pools.begin()
    expect(pools.play('k', g, files, anchor, 1, 9, false)).toBe(true)
    pools.end()
    const mesh = root.children[0] as THREE.Mesh
    const c = mesh.geometry.getAttribute('aCenter') as THREE.InstancedBufferAttribute
    expect(pools.count).toBe(1)
    expect(c.getX(0)).toBeCloseTo(10)
    expect(c.getY(0)).toBeCloseTo(1, 3) // 1 s at 1 u/s up
    expect(c.getZ(0)).toBeCloseTo(0)
    pools.begin()
    pools.play('k', g, files, anchor, 0.5, 9, false)
    pools.end()
    expect(c.getY(0)).toBeCloseTo(0.5, 3)
    // A play not drawn in a frame is dropped; its pool draws nothing.
    pools.begin()
    pools.end()
    expect(mesh.visible).toBe(false)
    pools.dispose()
  })

  it('waits before its start and stops past GEN_PLAY_MAX', () => {
    const pools = new GeneratorPools(new THREE.Group(), 'test')
    pools.begin()
    expect(pools.play('a', gen(), files, new THREE.Matrix4(), -0.1, 1, false)).toBe(true)
    expect(pools.play('b', gen(), files, new THREE.Matrix4(), 20, 1, false)).toBe(false)
    pools.end()
    expect(pools.count).toBe(0)
  })

  // Forge FX colors (Color Override 1 and 2): fed as the owner object's own colors from
  // GenPlayOptions.colorOverrides into override slots 1 and 2 (aColor), the same place the team
  // slot (3) is fed. Absent or null: white, as before (a Spartan or weapon owner with no FX
  // component). GPU disabled so the CPU writer (write()) runs.
  describe('owner Color Override 1 and 2 (Forge FX colors) in aColor', () => {
    afterEach(() => { delete (window as { __it3dGenGpuOff?: boolean }).__it3dGenGpuOff })
    // particleTint: [1, 1, 1] is the authored tint a real generator always carries (white, no
    // tint); the synthetic `gen()` fixture has none, and the write() tint multiply (particleTint x
    // its slots) would zero the color without it, masking the override slots under test.
    const mode = (particleColorOverrideMode: number) => gen({
      ints: { max_count: 16, initialParticleCount: 1, emitterShape: 6, particleColorOverrideMode },
      floats: { lifetime: [2], initialSize: [0.1], initialVelocity: [0, 0, 0], globalVelocityScale: [1], particleOpacity: [1], particleTint: [1, 1, 1] },
    })
    it('replaces slot 1 with the owner\'s first FX color when the generator reads it', () => {
      (window as { __it3dGenGpuOff?: boolean }).__it3dGenGpuOff = true
      const root = new THREE.Group()
      const pools = new GeneratorPools(root, 'test')
      pools.begin()
      pools.play('owner1', mode(1), files, new THREE.Matrix4(), 0, 1, false, 1, 1, { colorOverrides: [[0.2, 0.4, 0.6], null] })
      pools.end()
      const mesh = root.children[0] as THREE.Mesh
      const c = mesh.geometry.getAttribute('aColor') as THREE.InstancedBufferAttribute
      expect(c.getX(0)).toBeCloseTo(0.2)
      expect(c.getY(0)).toBeCloseTo(0.4)
      expect(c.getZ(0)).toBeCloseTo(0.6)
      pools.dispose()
    })
    it('replaces slot 2 with the owner\'s second FX color', () => {
      (window as { __it3dGenGpuOff?: boolean }).__it3dGenGpuOff = true
      const root = new THREE.Group()
      const pools = new GeneratorPools(root, 'test')
      pools.begin()
      pools.play('owner2', mode(2), files, new THREE.Matrix4(), 0, 1, false, 1, 1, { colorOverrides: [null, [0.9, 0.1, 0.5]] })
      pools.end()
      const mesh = root.children[0] as THREE.Mesh
      const c = mesh.geometry.getAttribute('aColor') as THREE.InstancedBufferAttribute
      expect(c.getX(0)).toBeCloseTo(0.9)
      expect(c.getY(0)).toBeCloseTo(0.1)
      expect(c.getZ(0)).toBeCloseTo(0.5)
      pools.dispose()
    })
    it('keeps white for slot 1 or 2 when the play has no owner colors', () => {
      (window as { __it3dGenGpuOff?: boolean }).__it3dGenGpuOff = true
      const root = new THREE.Group()
      const pools = new GeneratorPools(root, 'test')
      pools.begin()
      pools.play('noOwner', mode(1), files, new THREE.Matrix4(), 0, 1, false)
      pools.end()
      const mesh = root.children[0] as THREE.Mesh
      const c = mesh.geometry.getAttribute('aColor') as THREE.InstancedBufferAttribute
      expect(c.getX(0)).toBeCloseTo(1)
      expect(c.getY(0)).toBeCloseTo(1)
      expect(c.getZ(0)).toBeCloseTo(1)
      pools.dispose()
    })
    it('leaves the team slot (3) unchanged by colorOverrides', () => {
      (window as { __it3dGenGpuOff?: boolean }).__it3dGenGpuOff = true
      const root = new THREE.Group()
      const pools = new GeneratorPools(root, 'test')
      pools.begin()
      pools.play('team', mode(3), files, new THREE.Matrix4(), 0, 1, false, 1, 1,
        { team: new THREE.Color(0.3, 0.7, 0.9), colorOverrides: [[0.2, 0.4, 0.6], null] })
      pools.end()
      const mesh = root.children[0] as THREE.Mesh
      const c = mesh.geometry.getAttribute('aColor') as THREE.InstancedBufferAttribute
      expect(c.getX(0)).toBeCloseTo(0.3)
      expect(c.getY(0)).toBeCloseTo(0.7)
      expect(c.getZ(0)).toBeCloseTo(0.9)
      pools.dispose()
    })
  })
})

describe('genCameraInput (input 6, INFERRED normalization)', () => {
  const pg = (far: number[]) => ({ ints: {}, floats: { farFadeFalloffRange: far }, properties: {} }) as unknown as GeneratorParticles
  it('is the distance over the far fade end, saturated', () => {
    expect(genCameraInput(pg([10, 15]), 7.5)).toBeCloseTo(0.5)
    expect(genCameraInput(pg([10, 15]), 30)).toBe(1)
  })
  it('is 0 without a far range or a distance', () => {
    expect(genCameraInput(pg([0, 0]), 5)).toBe(0)
    expect(genCameraInput(pg([10, 15]), 0)).toBe(0)
  })
})

describe('genNoBloom (stand-in: the Frag and shield-break sparks on 40495cc7)', () => {
  it('holds the Frag detonation sparks (effe 5251a763: abc28390, 4a31718a) out of the bloom when additive', () => {
    expect(genNoBloom({ name: 'abc28390', blend: 9 })).toBe(true)
    expect(genNoBloom({ name: '4a31718a', blend: 9 })).toBe(true)
    expect(genNoBloom({ name: '4a31718a', blend: 3 })).toBe(false)
  })

  it('leaves other generators in the bloom unless their layer holds them out (the unnamed shield-break sparks)', () => {
    expect(genNoBloom({ name: '00000000', blend: 9 })).toBe(false)
    expect(genNoBloom({ name: '00000000', blend: 9 }, true)).toBe(true)
    expect(genNoBloom({ name: '00000000', blend: 3 }, true)).toBe(false)
  })
})

describe('genExposure (40495cc7 useExposureOverride)', () => {
  it('leaves the color raw at exposureAmount 0 and takes the whole exposure at 1', () => {
    expect(genExposure(0, 4)).toBeCloseTo(0.25, 9)
    expect(genExposure(1, 4)).toBeCloseTo(1, 9)
    expect(genExposure(0.5, 3)).toBeCloseTo(2 / 3, 9)
  })

  it('reads a missing view exposure as 1', () => {
    expect(genExposure(0, 0)).toBe(1)
  })
})

describe('the game\'s random chain (e5af2dbb, 410cd8eb)', () => {
  // Each particle's draws, computed alone from (seed, its dispatch, its index, j), equal the ones the
  // sequential CPU emission gave it: lifetime (j 0), its random (j 1), size and rotation rate (j D-1).
  for (const shape of [0, 1, 2, 3, 4, 5, 6]) {
    for (const inside of [0, 1]) {
      it(`shape ${shape}, emitInsideShape ${inside}: drawAt(chainPosition) is the sequential draw`, () => {
        const g = gen({
          ints: { max_count: 512, initialParticleCount: 8, emitterShape: shape, emitInsideShape: inside },
          floats: { lifetime: [3], lifetimeVariance: [1], initialSize: [0.1], initialSizeVariance: [0.3], initialVelocityVariance: [1, 1, 1], globalVelocityScale: [1] },
          properties: { emissionRate: { constant: 1500 }, emissionRadius: one, emissionVelocityScaleProperty: one, instanceScaleX: one,
            instanceScaleY: one, overallInstanceScale: one, overallInstanceScale2: one, alphaProperty: one, particleIntensity: one },
        })
        const seed = 4242 + shape
        const D = genDrawsPerParticle(g.particles)
        const st = newPlay(new THREE.Vector3(), 1, seed)
        const seen = new Map<number, GenParticle>()
        for (const t of [0, 0.01, 0.05, 0.11, 0.2, 0.31, 0.45]) {
          advancePlay(g, st, t, 1, 1, false)
          for (const p of st.particles) if (!seen.has(p.index)) seen.set(p.index, p)
        }
        expect(seen.size).toBeGreaterThan(500)
        for (const p of seen.values()) {
          const life = drawAt(seed, chainPosition(p.dispatch, p.index, 0, D))
          expect(p.inv).toBe(1 / (3 - 1 * (life * 2.3283064e-10)))
          expect(p.rand).toBe(drawAt(seed, chainPosition(p.dispatch, p.index, 1, D)) * 2.3283064e-10)
          const r = drawAt(seed, chainPosition(p.dispatch, p.index, D - 1, D)) * 4.656613e-10 - 1
          expect(p.size).toBe(r * 0.3 + 0.1)
        }
        // The dispatch is the age grid's: a particle's dispatch is the burst (0) or tick + 1.
        for (const p of seen.values()) expect(p.dispatch).toBeLessThanOrEqual(Math.floor(0.45 / GEN_DISPATCH + 1e-6) + 1)
        // Particle 500 alone: nothing of the 499 before it is needed beyond its dispatch.
        const p500 = seen.get(500)!
        expect(p500.rand).toBe(drawAt(seed, chainPosition(p500.dispatch, 500, 1, D)) * 2.3283064e-10)
      })
    }
  }

  it('gives every particle the same spawn draws stepped at 1/144, 1/60, 1/30, unevenly, or in one seek', () => {
    const g = gen({
      ints: { max_count: 512, initialParticleCount: 5, emitterShape: 3, emitInsideShape: 1 },
      floats: { lifetime: [3], lifetimeVariance: [1], initialSize: [0.1], initialSizeVariance: [0.3], initialVelocityVariance: [1, 1, 1], globalVelocityScale: [1] },
      properties: { emissionRate: { constant: 230 }, emissionRadius: one, emissionVelocityScaleProperty: one, instanceScaleX: one,
        instanceScaleY: one, overallInstanceScale: one, overallInstanceScale2: one, alphaProperty: one, particleIntensity: one },
    })
    const end = 0.5
    const spawns = (ages: number[]) => {
      const st = newPlay(new THREE.Vector3(), 1, 77)
      const seen = new Map<number, string>()
      for (const t of ages) {
        advancePlay(g, st, t, 1, 1, false)
        for (const p of st.particles) {
          if (!seen.has(p.index)) seen.set(p.index, JSON.stringify([p.dispatch, p.inv, p.rand, p.size, p.rate, p.local.toArray()]))
        }
      }
      return [...seen.entries()].sort((a, b) => a[0] - b[0])
    }
    const grid = (h: number) => Array.from({ length: Math.round(end / h) + 1 }, (_, k) => Math.min(end, k * h))
    const at60 = spawns(grid(1 / 60))
    expect(at60.length).toBeGreaterThan(80) // 5 + floor(230 / 60) = 3 a tick (the game's int per dispatch)
    expect(spawns(grid(1 / 144))).toEqual(at60)
    expect(spawns(grid(1 / 30))).toEqual(at60)
    expect(spawns([0, 0.013, 0.071, 0.072, 0.2, 0.33, end])).toEqual(at60)
    expect(spawns([end])).toEqual(at60)
  })
})

describe('materialOf: the generator\'s COLOR blend by rank (particleBlendTable), not the old two-case rule', () => {
  // materialOf is private; drive it through GeneratorPools.prepare and read the pool it makes.
  function materialFor(blend: number): THREE.ShaderMaterial {
    const pools = new GeneratorPools(new THREE.Object3D(), 'test')
    const g = gen({}, 1, 1)
    g.blend = blend
    pools.prepare(g, files)
    const pool = (pools as unknown as {
      pools: Map<GeneratorEntry, { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> } | null>
    }).pools.get(g)
    if (!pool) throw new Error('pool not built')
    return pool.mesh.material
  }

  it('rank 1 additive: color One/One, Add (not the old SrcAlpha/One)', () => {
    const m = materialFor(1)
    const want = particleBlendOf(1)
    expect(m.blendEquation).toBe(want.equation)
    expect(m.blendSrc).toBe(want.src)
    expect(m.blendDst).toBe(want.dst)
  })

  it('rank 9 add_src_times_srcalpha: color SrcAlpha/One (the old additive path)', () => {
    const m = materialFor(9)
    const want = particleBlendOf(9)
    expect(m.blendEquation).toBe(want.equation)
    expect(m.blendSrc).toBe(want.src)
    expect(m.blendDst).toBe(want.dst)
  })

  it('rank 2 multiply: color DestColor/Zero (the old two-case rule drew this as plain alpha_blend)', () => {
    const m = materialFor(2)
    expect(m.blendEquation).toBe(THREE.AddEquation)
    expect(m.blendSrc).toBe(THREE.DstColorFactor)
    expect(m.blendDst).toBe(THREE.ZeroFactor)
  })

  it('rank 6 maximum: the Max equation, color One/One', () => {
    const m = materialFor(6)
    expect(m.blendEquation).toBe(THREE.MaxEquation)
    expect(m.blendSrc).toBe(THREE.OneFactor)
    expect(m.blendDst).toBe(THREE.OneFactor)
  })

  it('rank 3 alpha_blend (and rank 0 opaque, which falls back to it): color SrcAlpha/InvSrcAlpha', () => {
    const m3 = materialFor(3)
    expect(m3.blendSrc).toBe(THREE.SrcAlphaFactor)
    expect(m3.blendDst).toBe(THREE.OneMinusSrcAlphaFactor)
    const m0 = materialFor(0)
    expect(m0.blendSrc).toBe(THREE.SrcAlphaFactor)
    expect(m0.blendDst).toBe(THREE.OneMinusSrcAlphaFactor)
  })

  it('the canvas ALPHA channel factors stay fixed at Zero/One whatever the rank', () => {
    for (const blend of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const m = materialFor(blend)
      expect(m.blendSrcAlpha).toBe(THREE.ZeroFactor)
      expect(m.blendDstAlpha).toBe(THREE.OneFactor)
    }
  })
})

describe('lit particle generators (GEN_LIT_SHADERS): the Frag debris 62830502 drawn lit, not at its texture\'s own white', () => {
  function materialOf(shader: string, light: ParticleLight | null): THREE.ShaderMaterial {
    const pools = new GeneratorPools(new THREE.Object3D(), 'test', null, false, false, light)
    const g = gen({}, 1, 1)
    g.shader = shader
    g.blend = 3
    pools.prepare(g, files)
    const pool = (pools as unknown as { pools: Map<GeneratorEntry, { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> } | null> }).pools.get(g)
    if (!pool) throw new Error('pool not built')
    return pool.mesh.material
  }
  const sun = new THREE.DirectionalLight(0xffffff, 3)
  const light: ParticleLight = { sun: () => sun, envAt: () => null }

  it('names the two debris shaders and no other', () => {
    expect(genLit({ shader: '325f9a65' })).toBe(true)
    expect(genLit({ shader: '41d7388d' })).toBe(true)
    expect(genLit({ shader: '5e257145' })).toBe(false)
  })
  it('compiles the lit branch at load with the sun bound, for the rock chunks 325f9a65', () => {
    const m = materialOf('325f9a65', light)
    expect(m.defines.GEN_LIT).toBe('')
    expect(m.defines.LIT_NO_ENV).toBe('')
    expect((m.uniforms.uSun.value as THREE.Vector3).x).toBeCloseTo(3)
    expect(m.fragmentShader).toContain('#ifdef GEN_LIT')
  })
  it('leaves an unlit shader, and a layer given no light, on the unlit program', () => {
    expect(materialOf('5e257145', light).defines.GEN_LIT).toBeUndefined()
    expect(materialOf('325f9a65', null).defines.GEN_LIT).toBeUndefined()
  })
})