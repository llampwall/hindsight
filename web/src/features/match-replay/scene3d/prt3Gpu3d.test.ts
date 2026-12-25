// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import {
  EMITTER_INSIDE_SHAPE, EMITTER_OVERRIDE_DIRECTION, FN_CONSTANT, FN_IDENTITY, FN_MULTI_SPLINE, FN_PERIODIC, IN_SYSTEM_AGE, SYSTEM_KILLED_WITH_EVENT,
  SYSTEM_LIVE_FOREVER, curveTable, simulateSystem,
  type IdleSystem, type LiveParticle, type ParticleFunction,
} from './weaponIdleEffects3dModel'
import { PRT3_GPU_GLSL, packPrt3, prt3Frame, prt3GpuCount, prt3GpuMirror, prt3GpuReasons, prt3GpuStats, prt3Instances } from './prt3Gpu3d'

const constant = (v: number, input = 1): ParticleFunction => ({ type: FN_CONSTANT, input, rangeInput: 2, min: v, max: v })

/**
 * Solitude's "Starfield Large" cbecafee system 1 as libtool reads it (`libtool effect cbecafee`): a
 * shape-1 emitter of radius 1.5 about +X, 150 a second, lifespans 6 to 8 s, alpha a bump on the age,
 * scale two curves ranged by the age, size on the camera input, intensity a curve on random 22, a
 * three-stop tint picked by random 2. The curves' polynomials are stand-ins of the same shape.
 */
function starfield(): IdleSystem {
  return {
    location: '991df5a2', event: 0, eventFlags: 0, eventDuration: [1, 1], coordinateSystem: 1, cameraMode: 0, flags: 0x00400100, sizeScale: 1,
    particle: 'd0534c4b',
    emitter: {
      flags: 0, appearance: 0, particleFlags: 0, shape: 1, axisScale: [1, 1, 1], direction: [1, 0, 0], startingInterpolant: [0, 0, 0], billboard: 1,
      properties: {
        alpha: { type: FN_MULTI_SPLINE, input: 0, rangeInput: 2, min: 0, max: 1, curves: [[{ end: 1, coefs: [-4, 4, 0] }]] },
        emissionRadius: constant(1.5),
        emissionRate: { ...constant(150), rangeInput: 3 },
        frameIndex: constant(1, 0),
        intensity: { type: FN_MULTI_SPLINE, input: 22, rangeInput: 2, min: 50, max: 0.1, curves: [[{ end: 1, coefs: [0.19, 0] }]] },
        lifespan: { type: FN_CONSTANT, input: 1, rangeInput: 24, ranged: true, min: 6, max: 8 },
        maxCount: constant(0),
        scale: { type: FN_MULTI_SPLINE, input: 0, rangeInput: 0, ranged: true, min: 0.2, max: 0, curves: [[{ end: 1, coefs: [0.605, 0.395] }], [{ end: 1, coefs: [0.5, 0.5] }]] },
        size: { type: FN_IDENTITY, input: 11, rangeInput: 2, min: 0.1, max: 0.5 },
        tint: { type: FN_CONSTANT, input: 2, rangeInput: 2, ranged: true, min: 0, max: 1, colors: [[1, 1, 1], [0.033, 0.254, 0.597], [1, 0.074, 0]] },
        tint2: { ...constant(1, 0), color: [1, 1, 1] },
        velocity: constant(0),
      },
    },
    render: { appearance: 0, blendMode: 9, shader: '9b1c511e', textures: [], constants: {} },
  }
}

/**
 * A scheduled burst shaped like Solitude's sparks 0eda6192 (Forge object effects, a sequential
 * event): a 2 s event whose emission rate is a curve over the system's age (25 a second falling to 0),
 * so a one-shot emits on simulateSystem's 1/60 s grid; lifespans 0.4 to 0.8 s. Stand-in values.
 */
function sparks(killed = false): IdleSystem {
  const s = starfield()
  s.eventDuration = [2, 2]
  if (killed) s.flags |= SYSTEM_KILLED_WITH_EVENT
  s.emitter.properties = {
    ...s.emitter.properties,
    emissionRate: { type: FN_MULTI_SPLINE, input: IN_SYSTEM_AGE, rangeInput: 2, min: 0, max: 25, curves: [[{ end: 1, coefs: [-1, 1] }]] },
    lifespan: { type: FN_CONSTANT, input: 1, rangeInput: 24, ranged: true, min: 0.4, max: 0.8 },
    startingCount: constant(3),
    velocity: constant(2),
  }
  return s
}

/** A curve `curveTable` keeps exact: a steep power piece (x^0.25 over 0.4) then a jump down to 0.3. */
const jumpCurve = () => [{ end: 0.4, start: 0, width: 0.4, exponent: 0.25, coefs: [1, 0] }, { end: 1, coefs: [0.3] }]

/** The Starfield (20 a second, 1 to 2 s) with alpha on the exact curve over the particle's age. */
function exactAlpha(): IdleSystem {
  const s = starfield()
  s.emitter.properties = {
    ...s.emitter.properties,
    emissionRate: constant(20),
    lifespan: { type: FN_CONSTANT, input: 1, rangeInput: 24, ranged: true, min: 1, max: 2 },
    alpha: { type: FN_MULTI_SPLINE, input: 0, rangeInput: 2, min: 0, max: 1, curves: [jumpCurve()] },
  }
  return s
}

/** The sparks with an emission rate on an exact curve over the system's age (25 then 7.5 a second), times a random (modifier 2). */
function exactRateSparks(): IdleSystem {
  const s = sparks()
  s.emitter.properties = {
    ...s.emitter.properties,
    emissionRate: { type: FN_MULTI_SPLINE, input: IN_SYSTEM_AGE, rangeInput: 2, min: 0, max: 25, curves: [[{ end: 0.5, coefs: [1] }, { end: 1, coefs: [0.3] }]], modifier: 2, modifierInput: 5 },
  }
  return s
}

/** A ring emitter (shape 2, as Solitude's sparks 0eda6192): radius 1.5, an emission angle of 10 to 40 degrees, 20 a second for 1 to 2 s. Stand-in values. */
function ring(inside = false, override = false): IdleSystem {
  const s = starfield()
  s.emitter.shape = 2
  s.emitter.axisScale = [1, 1.5, 0.5]
  s.emitter.emitterFlags = (inside ? EMITTER_INSIDE_SHAPE : 0) | (override ? EMITTER_OVERRIDE_DIRECTION : 0)
  s.emitter.properties = {
    ...s.emitter.properties,
    emissionAngle: { type: FN_IDENTITY, input: 5, rangeInput: 2, min: 10, max: 40 },
    emissionRate: constant(20),
    lifespan: { type: FN_CONSTANT, input: 1, rangeInput: 24, ranged: true, min: 1, max: 2 },
    velocity: constant(2),
  }
  return s
}

/** A system whose particles never die by age: 1 at each 1 s loop's start and `rate` a second, drifting 0.5 wu/s. Stand-in values. */
function forever(rate = 3): IdleSystem {
  const s = starfield()
  s.flags |= SYSTEM_LIVE_FOREVER
  s.emitter.properties = { ...s.emitter.properties, emissionRate: constant(rate), startingCount: constant(1), velocity: constant(0.5) }
  return s
}

/** The Starfield with an ending interpolant: the spawn point moves (0,0,0) to (0, 2, -1) over the event (translationalOffset on the system age). */
function offset(): IdleSystem {
  const s = starfield()
  s.emitter.endingInterpolant = [0, 2, -1]
  s.emitter.properties = {
    ...s.emitter.properties,
    emissionRate: constant(20),
    lifespan: { type: FN_CONSTANT, input: 1, rangeInput: 24, ranged: true, min: 0.5, max: 1.5 },
    translationalOffset: { type: FN_IDENTITY, input: IN_SYSTEM_AGE, rangeInput: 2, min: 0, max: 1 },
  }
  return s
}

const blank = (): LiveParticle => ({
  x: 0, y: 0, z: 0, dir: [0, 0, 0], size: 0, scaleX: 0, scaleY: 0, aspect: 0, angle: 0, r: 0, g: 0, b: 0, alpha: 0,
  alphaRaw: 0, alphaBlack: 0, alphaWhite: 0, palette: 0, frame: 0, age: 0, rand0: 0, rand1: 0, mirror: 0,
})

interface Stats { n: number; lo: number[]; hi: number[]; mean: number[]; abs: number[]; dir: number[]; alpha: number; size: number; r: number; g: number; b: number; age: number }

function statsOf(ps: LiveParticle[]): Stats {
  const s: Stats = { n: ps.length, lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity], mean: [0, 0, 0], abs: [0, 0, 0], dir: [0, 0, 0], alpha: 0, size: 0, r: 0, g: 0, b: 0, age: 0 }
  for (const p of ps) {
    ;[p.x, p.y, p.z].forEach((v, i) => {
      s.lo[i] = Math.min(s.lo[i], v); s.hi[i] = Math.max(s.hi[i], v)
      s.mean[i] += v / ps.length; s.abs[i] += Math.abs(v) / ps.length; s.dir[i] += Math.abs(p.dir[i]) / ps.length
    })
    s.alpha += p.alpha / ps.length; s.size += p.size / ps.length; s.age += p.age / ps.length
    s.r += p.r / ps.length; s.g += p.g / ps.length; s.b += p.b / ps.length
  }
  return s
}

describe('prt3Gpu3d', () => {
  const inputs = { scaleA: 1, scaleB: 1, cameraDistance: 0.4 }

  it('covers the Starfield system and names what it does not', () => {
    const s = starfield()
    expect(prt3GpuReasons(s, false)).toEqual([])
    expect(prt3GpuReasons(s, true)).toEqual([])
    // An age-rate one-shot whose grid outgrows the instances it may take stays on the CPU.
    const long = sparks()
    long.eventDuration = [20, 20]
    expect(prt3GpuReasons(long, true)).toEqual(['rateGridSize'])
    expect(prt3GpuReasons(long, false)).toEqual([])
    const periodic: IdleSystem = { ...s, emitter: { ...s.emitter, shape: 7, properties: { ...s.emitter.properties, alpha: { type: FN_PERIODIC, input: 0, rangeInput: 0, min: 0, max: 1, periodic: [{ onde: 1, frequence: 1, phase: 0, min: 0, max: 1 }] } } } }
    expect(prt3GpuReasons(periodic, false)).toEqual(['shape7', 'periodic:alpha'])
    const before = { ...prt3GpuStats, reasons: { ...prt3GpuStats.reasons } }
    expect(prt3GpuCount(s, false)).toBe(true)
    expect(prt3GpuCount(periodic, false)).toBe(false)
    expect(prt3GpuStats.gpu).toBe(before.gpu + 1)
    expect(prt3GpuStats.reasons.shape7).toBe((before.reasons.shape7 ?? 0) + 1)
    // The ring, forever and the translational offset are covered; a forever system whose count varies by loop is not.
    expect(prt3GpuReasons(ring(), false)).toEqual([])
    expect(prt3GpuReasons(forever(), false)).toEqual([])
    expect(prt3GpuReasons(offset(), true)).toEqual([])
    const varying = forever()
    varying.emitter.properties.emissionRate = { ...constant(0), ranged: true, rangeInput: 3, min: 2, max: 6 }
    expect(prt3GpuReasons(varying, false)).toEqual(['liveForeverLoopCount'])
    // Curves without a table evaluate exactly, and an exact age rate bounds its one-shot grid.
    expect(curveTable(jumpCurve())).toBeNull()
    expect(prt3GpuReasons(exactAlpha(), false)).toEqual([])
    expect(prt3GpuReasons(exactRateSparks(), true)).toEqual([])
  })

  it('matches simulateSystem\'s statistics over a grid of ages (the GLSL function\'s TS twin)', () => {
    const s = starfield()
    const pack = packPrt3(s, 1)
    const rows: string[] = []
    for (const t of [0.5, 1.7, 3.3, 7.9, 25.9, 60.1, 333.3]) {
      const cpu = statsOf(simulateSystem(s, t, 7, 1, inputs, []).map((p) => ({ ...p, dir: [...p.dir] as [number, number, number] })))
      const f = prt3Frame(pack, t, 7, 1, inputs)!
      const gpu: LiveParticle[] = []
      for (let i = 0; i < prt3Instances(pack); i++) {
        const o = blank()
        if (prt3GpuMirror(pack, f, i, o)) gpu.push(o)
      }
      const g = statsOf(gpu)
      rows.push(`t=${t} n ${cpu.n}/${g.n} alpha ${cpu.alpha.toFixed(3)}/${g.alpha.toFixed(3)} size ${cpu.size.toFixed(4)}/${g.size.toFixed(4)} rgb ${cpu.r.toFixed(2)},${cpu.g.toFixed(2)},${cpu.b.toFixed(2)}/${g.r.toFixed(2)},${g.g.toFixed(2)},${g.b.toFixed(2)} age ${cpu.age.toFixed(2)}/${g.age.toFixed(2)}`)
      const near = (a: number, b: number, rel: number, abs = 0) => expect(Math.abs(a - b)).toBeLessThanOrEqual(rel * Math.max(Math.abs(a), Math.abs(b)) + abs)
      near(cpu.n, g.n, 0.05, 2)
      for (let i = 0; i < 3; i++) { near(cpu.lo[i], g.lo[i], 0, 0.08); near(cpu.hi[i], g.hi[i], 0, 0.08) }
      near(cpu.age, g.age, 0.05, 0.05)
      near(cpu.alpha, g.alpha, 0.06, 0.01)
      near(cpu.size, g.size, 0.06, 0.001)
      for (const k of ['r', 'g', 'b'] as const) near(cpu[k], g[k], 0.1, 0.5)
    }
    if (process.env.PRT3_GPU_NUMBERS) process.stdout.write(`${rows.join('\n')}\n`)
  })

  it('starts a bitmap authored vertically (appearance bit 3) at 0.75 turn unless bit 2 draws a random one', () => {
    const anglesOf = (appearance: number) => {
      const s = starfield()
      s.emitter.appearance = appearance
      const pack = packPrt3(s, 1)
      const f = prt3Frame(pack, 7.9, 7, 1, inputs)!
      const out: number[] = []
      for (let i = 0; i < prt3Instances(pack); i++) {
        const o = blank()
        if (prt3GpuMirror(pack, f, i, o)) out.push(o.angle)
      }
      expect(out.length).toBeGreaterThan(0)
      return out
    }
    expect(anglesOf(0).every((a) => a === 0)).toBe(true)
    expect(anglesOf(1 << 3).every((a) => Math.abs(a - 1.5 * Math.PI) < 1e-9)).toBe(true)
    expect(anglesOf((1 << 3) | (1 << 2)).some((a) => Math.abs(a - 1.5 * Math.PI) > 1e-3)).toBe(true)
    // The GLSL takes the same branch on the uniform every program already has (no new variant).
    expect(PRT3_GPU_GLSL).toContain('(uP3Appearance & 8) != 0 ? 0.75 : 0.0')
  })

  /**
   * oneShotTotals: every particle alive at `ages` seconds into a one-shot started at 5 s, over many
   * play seeds (a pass's seed, as levelEffects3d passes it), CPU (`simulateSystem` with `once`) and
   * GPU (the mirror of a one-shot play row).
   */
  function oneShotTotals(s: IdleSystem, age: number, seeds: number): { cpu: LiveParticle[]; gpu: LiveParticle[] } {
    const pack = packPrt3(s, 1)
    const cpu: LiveParticle[] = [], gpu: LiveParticle[] = []
    for (let seed = 0; seed < seeds; seed++) {
      const playSeed = 3 + 4096 * seed
      for (const p of simulateSystem(s, 5 + age, playSeed, 1, inputs, [], 5)) cpu.push({ ...p, dir: [...p.dir] as [number, number, number] })
      const f = prt3Frame(pack, 5 + age, playSeed, 1, inputs, 5)
      if (!f) continue
      expect(f).toMatchObject({ loop: 0, once: true })
      for (let i = 0; i < prt3Instances(pack, true); i++) {
        const o = blank()
        if (prt3GpuMirror(pack, f, i, o)) gpu.push(o)
      }
    }
    return { cpu, gpu }
  }

  const close = (a: number, b: number, rel: number, abs = 0) => expect(Math.abs(a - b)).toBeLessThanOrEqual(rel * Math.max(Math.abs(a), Math.abs(b)) + abs)

  it('plays a one-shot as simulateSystem does with `once` (alive count within 3.5%, properties within 10%)', () => {
    const rows: string[] = []
    const cases: [string, IdleSystem, number[], number][] = [
      ['starfield', starfield(), [0.05, 0.2, 0.9, 6.5, 7.7], 200],
      ['sparks', sparks(), [0.05, 0.3, 0.9, 1.6, 2.3], 1500],
      ['sparks killed', sparks(true), [0.3, 1.6, 1.99], 1500],
    ]
    for (const [name, s, ages, seeds] of cases) {
      for (const age of ages) {
        const { cpu, gpu } = oneShotTotals(s, age, seeds)
        const c = statsOf(cpu), g = statsOf(gpu)
        rows.push(`${name} age=${age} n ${c.n}/${g.n} alpha ${c.alpha.toFixed(3)}/${g.alpha.toFixed(3)} size ${c.size.toFixed(4)}/${g.size.toFixed(4)} age ${c.age.toFixed(3)}/${g.age.toFixed(3)} x ${c.hi[0].toFixed(2)}/${g.hi[0].toFixed(2)}`)
        expect(c.n, `${name} ${age}`).toBeGreaterThan(0)
        close(c.n, g.n, 0.035)
        close(c.age, g.age, 0.1, 0.002)
        close(c.alpha, g.alpha, 0.1, 0.005)
        close(c.size, g.size, 0.1, 0.0005)
        for (const k of ['r', 'g', 'b'] as const) close(c[k], g[k], 0.1, 0.5)
        for (let i = 0; i < 3; i++) { close(c.lo[i], g.lo[i], 0.1, 0.08); close(c.hi[i], g.hi[i], 0.1, 0.08) }
      }
    }
    if (process.env.PRT3_GPU_NUMBERS) process.stdout.write(`${rows.join('\n')}\n`)
  }, 30_000)

  /** loopTotals: every particle alive at film time `t` of a looping play, over many seeds (each its own phase), CPU and GPU mirror. */
  function loopTotals(s: IdleSystem, t: number, seeds: number): { cpu: LiveParticle[]; gpu: LiveParticle[] } {
    const pack = packPrt3(s, 1)
    const cpu: LiveParticle[] = [], gpu: LiveParticle[] = []
    for (let seed = 0; seed < seeds; seed++) {
      const playSeed = 11 + 4096 * seed
      for (const p of simulateSystem(s, t, playSeed, 1, inputs, [])) cpu.push({ ...p, dir: [...p.dir] as [number, number, number] })
      const f = prt3Frame(pack, t, playSeed, 1, inputs)
      if (!f) continue
      for (let i = 0; i < prt3Instances(pack); i++) {
        const o = blank()
        if (prt3GpuMirror(pack, f, i, o)) gpu.push(o)
      }
    }
    return { cpu, gpu }
  }

  it('plays the ring, forever systems and the translational offset as simulateSystem does (alive count within 3.5%, properties within 10%)', () => {
    const rows: string[] = []
    const cases: [string, IdleSystem, number[], number, boolean][] = [
      ['ring', ring(), [0.4, 2.5, 30.7], 300, false],
      ['ring inside', ring(true), [2.5, 30.7], 300, false],
      ['ring override', ring(false, true), [2.5], 300, false],
      ['ring once', ring(), [0.3, 0.9, 1.8], 400, true],
      ['forever', forever(), [0.5, 9.3, 200.4], 100, false],
      ['forever capped', forever(10), [9.3, 70.6, 500.2], 60, false],
      // 800 seeds: the starfield is a globe (shape 1), a 3D spread whose mean is noisier than the ring's.
      ['forever once', forever(), [0.6, 4.2], 800, true],
      ['offset', offset(), [0.7, 12.4], 300, false],
      ['offset once', offset(), [0.3, 0.9], 400, true],
      ['exact alpha', exactAlpha(), [0.7, 12.4], 300, false],
      ['exact alpha once', exactAlpha(), [0.3, 1.5], 400, true],
      ['exact rate once', exactRateSparks(), [0.3, 0.9, 1.4], 1500, true],
    ]
    for (const [name, s, times, seeds, once] of cases) {
      for (const t of times) {
        const { cpu, gpu } = once ? oneShotTotals(s, t, seeds) : loopTotals(s, t, seeds)
        const c = statsOf(cpu), g = statsOf(gpu)
        rows.push(`${name} t=${t} n ${c.n}/${g.n} mean ${c.mean.map((v) => v.toFixed(3))}/${g.mean.map((v) => v.toFixed(3))} abs ${c.abs.map((v) => v.toFixed(3))}/${g.abs.map((v) => v.toFixed(3))} dir ${c.dir.map((v) => v.toFixed(3))}/${g.dir.map((v) => v.toFixed(3))} age ${c.age.toFixed(3)}/${g.age.toFixed(3)}`)
        if (process.env.PRT3_GPU_NUMBERS) process.stdout.write(`${rows[rows.length - 1]}\n`)
        expect(c.n, `${name} ${t}`).toBeGreaterThan(0)
        close(c.n, g.n, 0.035)
        close(c.age, g.age, 0.1, 0.002)
        close(c.alpha, g.alpha, 0.1, 0.005)
        close(c.size, g.size, 0.1, 0.0005)
        for (const k of ['r', 'g', 'b'] as const) close(c[k], g[k], 0.1, 0.5)
        for (let i = 0; i < 3; i++) {
          close(c.lo[i], g.lo[i], 0.1, 0.08); close(c.hi[i], g.hi[i], 0.1, 0.08)
          // A mean near 0 (a symmetric spread) is noise of the spread's size: 5% of the mean distance.
          close(c.mean[i], g.mean[i], 0.1, 0.03 + 0.05 * c.abs[i]); close(c.abs[i], g.abs[i], 0.1, 0.01); close(c.dir[i], g.dir[i], 0.1, 0.01)
        }
      }
    }
  }, 30_000)

  it('a one-shot draws nothing before its start, nor once it is over', () => {
    const s = sparks(true)
    const pack = packPrt3(s, 1)
    expect(prt3Frame(pack, 4.9, 3, 1, inputs, 5)).toBeNull()
    expect(prt3Frame(pack, 7, 3, 1, inputs, 5)).toBeNull()
    expect(simulateSystem(s, 7, 3, 1, inputs, [], 5)).toEqual([])
    const open = sparks()
    expect(prt3Frame(packPrt3(open, 1), 5 + 2.9, 3, 1, inputs, 5)).toBeNull()
    expect(simulateSystem(open, 5 + 2.9, 3, 1, inputs, [], 5)).toEqual([])
    // A loop's frame is unchanged by the one-shot path.
    expect(prt3Frame(pack, 7, 3, 1, inputs)).toMatchObject({ once: false })
  })

  it('spawns shape 6 (debris) on the sphere of the emission radius, keeping the emission direction, as simulateSystem does', () => {
    // The Ravager's charged blast 13afb919 event 1: shape 6 of radius 2.5, no velocity of note.
    const s = starfield()
    s.emitter.shape = 6
    s.emitter.properties = { ...s.emitter.properties, emissionRadius: constant(2.5) }
    expect(prt3GpuReasons(s, false)).toEqual([])
    const check = (ps: LiveParticle[]) => {
      expect(ps.length).toBeGreaterThan(20)
      let off = 0
      for (const p of ps) {
        expect(Math.hypot(p.x, p.y, p.z)).toBeCloseTo(2.5, 5)
        expect(p.dir[0]).toBeCloseTo(1, 6)
        // Off the plane across the emission direction: a sphere, not a ring around it.
        if (Math.abs(p.x) > 1) off++
      }
      expect(off).toBeGreaterThan(ps.length / 4)
    }
    check(simulateSystem(s, 3.3, 7, 1, inputs, []))
    const pack = packPrt3(s, 1)
    const f = prt3Frame(pack, 3.3, 7, 1, inputs)!
    const gpu: LiveParticle[] = []
    for (let i = 0; i < prt3Instances(pack); i++) {
      const o = blank()
      if (prt3GpuMirror(pack, f, i, o)) gpu.push(o)
    }
    check(gpu)
  })

  it('keeps shape 6 of a world-coordinate system on the CPU path, where its ground snap casts against the map', () => {
    const s = starfield()
    s.emitter.shape = 6
    s.coordinateSystem = 0
    expect(prt3GpuReasons(s, false)).toContain('debrisGround')
    s.coordinateSystem = 1
    expect(prt3GpuReasons(s, false)).not.toContain('debrisGround')
  })

  it('spawns a velocity of exactly 0 at 0.001 under billboard styles 2, 3 and 9, as simulateSystem does (exe 0x14099e60b)', () => {
    // The Starfield's globe at velocity 0: outward at 0.001 wu/s under style 2, at rest under style 1.
    for (const [billboard, speed] of [[2, 0.001], [3, 0.001], [9, 0.001], [1, 0]] as const) {
      const s = starfield()
      s.emitter.billboard = billboard
      const check = (ps: LiveParticle[]) => {
        expect(ps.length).toBeGreaterThan(20)
        for (const p of ps) expect(Math.hypot(p.x, p.y, p.z) - 1.5, `billboard ${billboard}`).toBeCloseTo(speed * p.age, 6)
      }
      check(simulateSystem(s, 3.3, 7, 1, inputs, []))
      const pack = packPrt3(s, 1)
      const f = prt3Frame(pack, 3.3, 7, 1, inputs)!
      const gpu: LiveParticle[] = []
      for (let i = 0; i < prt3Instances(pack); i++) {
        const o = blank()
        if (prt3GpuMirror(pack, f, i, o)) gpu.push(o)
      }
      check(gpu)
    }
    expect(PRT3_GPU_GLSL).toContain('vel = 0.001;')
  })

  it('reads input 18 as 0.1 x the speed and lays the axis along the velocity, as simulateSystem does', () => {
    const s = starfield()
    // A backward launch at 4 wu/s, scaleX 10 x input 18: 4 on both paths, the axis along -X.
    s.emitter.properties = { ...s.emitter.properties, velocity: constant(-4), scaleX: { type: FN_IDENTITY, input: 18, rangeInput: 2, min: 0, max: 10 } }
    // The globe's own direction is outward; the override keeps the emission direction (+X).
    s.emitter.emitterFlags = EMITTER_OVERRIDE_DIRECTION
    expect(prt3GpuReasons(s, false)).toEqual([])
    const cpu = simulateSystem(s, 3.3, 7, 1, inputs, [])
    expect(cpu.length).toBeGreaterThan(0)
    for (const p of cpu) {
      expect(p.scaleX).toBeCloseTo(4, 6)
      expect(p.dir[0]).toBeCloseTo(-1, 6)
    }
    const pack = packPrt3(s, 1)
    const f = prt3Frame(pack, 3.3, 7, 1, inputs)!
    let n = 0
    for (let i = 0; i < prt3Instances(pack); i++) {
      const o = blank()
      if (!prt3GpuMirror(pack, f, i, o)) continue
      n++
      expect(o.scaleX).toBeCloseTo(4, 6)
      expect(o.dir[0]).toBeCloseTo(-1, 6)
    }
    expect(n).toBeGreaterThan(0)
    // A curve on input 18 can pass 1 (above 10 wu/s), outside the GPU table: it keeps the CPU path.
    const curved: IdleSystem = { ...s, emitter: { ...s.emitter, properties: { ...s.emitter.properties, scaleX: { type: FN_MULTI_SPLINE, input: 18, rangeInput: 2, min: 0, max: 1, curves: [[{ end: 1, coefs: [1, 0] }]] } } } }
    expect(prt3GpuReasons(curved, false)).toEqual(['curveInput:scaleX'])
  })

  it('writes GLSL with every template value filled', () => {
    expect(PRT3_GPU_GLSL).not.toContain('${')
    expect(PRT3_GPU_GLSL).not.toContain('undefined')
    expect(PRT3_GPU_GLSL).toContain('bool prt3Particle(int i)')
  })
})
