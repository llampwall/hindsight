// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import {
  emitterFrame,
  systemFrames,
  systemPlayCount,
  emitterTurn,
  frameAnchor,
  padIncomingPlacements,
  parseForgeObjectEffects,
  parseColorOverrides,
  eventStartsAt,
  newEventClock,
  sequentialEvents,
  MP_TYPE_FX,
  functionReach,
  lastMoveStart,
  levelEffectAnchor,
  parseLevelEffects,
  PLACEMENT_NOT_AUTOMATIC,
  placementPlays,
  systemReach,
  triggerOf,
  worldToEmitter,
  FLAG_CAPTURED_GATE,
  playsFromGateStart,
  parallelSetSpans,
  parallelStartsAt,
  type EffectEventTimes,
  type EffectLoop,
} from './levelEffects3d'
import { packPrt3, prt3Frame, prt3GpuMirror, prt3Instances } from './prt3Gpu3d'
import { lightAge, type ShotLight } from './shotLights3d'
import type { MotionInfo, MotionTrigger } from './mapMotion3d'
import type { PadSpot } from './pickups3d'
import {
  FN_CONSTANT,
  FN_IDENTITY,
  FN_MULTI_SPLINE,
  FN_PERIODIC,
  IN_EMISSION_TIME,
  IN_GAME_TIME,
  IN_PARTICLE_AGE,
  IN_PARTICLE_RANDOM,
  SHAPE_CUBE,
  SYSTEM_WORLD_ORIENTATION,
  motionOffset,
  propertyAt,
  simulateSystem,
  type IdleSystem,
  type LiveParticle,
  type ParticleFunction,
} from './weaponIdleEffects3dModel'

/** A looping system with every position property set: the culling bound must hold all its particles. */
function busySystem(props: Record<string, ParticleFunction>, shape = 0): IdleSystem {
  return {
    location: '00000000', event: 7, eventFlags: 0, eventDuration: [0.7, 0], coordinateSystem: 0, cameraMode: 0, flags: 0, sizeScale: 1.5,
    emitter: { flags: 0, appearance: 0, particleFlags: 0, shape, axisScale: [0.8, 0, 0], direction: [0.3, 1, 0.2], startingInterpolant: [0.1, -0.2, 0.3], billboard: 0, properties: props },
    render: { appearance: 0, blendMode: 0, shader: '', textures: [], constants: {} },
    particle: 'test',
  }
}

const BUSY: Record<string, ParticleFunction> = {
  emissionRate: { input: 0, rangeInput: 0, type: FN_CONSTANT, min: 40, max: 40 },
  lifespan: { input: 0, rangeInput: IN_PARTICLE_RANDOM, type: FN_CONSTANT, ranged: true, min: 0.4, max: 1.6 },
  velocity: { input: IN_PARTICLE_AGE, rangeInput: IN_PARTICLE_RANDOM, type: FN_MULTI_SPLINE, ranged: true, min: 0, max: 3, curves: [[{ end: 1, coefs: [-1.5, 1, 1] }], [{ end: 1, coefs: [2, -3, 0.5, 0.2] }]] },
  emissionRadius: { input: IN_PARTICLE_RANDOM, rangeInput: 0, type: FN_IDENTITY, min: 0.2, max: 1.1 },
  size: { input: IN_PARTICLE_AGE, rangeInput: 0, type: FN_PERIODIC, min: 0.05, max: 0.4, periodic: [{ onde: 9, frequence: 2, phase: 0.1, min: 0, max: 1 }] },
  scale: { input: IN_EMISSION_TIME, rangeInput: 0, type: FN_IDENTITY, min: 1, max: 1.3 },
  scaleX: { input: IN_PARTICLE_RANDOM, rangeInput: 0, type: FN_IDENTITY, min: 0.5, max: 2.5 },
  scaleY: { input: 0, rangeInput: 0, type: FN_CONSTANT, min: 1.2, max: 1.2 },
}

describe('level effect culling bounds', () => {
  it('bounds each property over every input it can take', () => {
    const curve: ParticleFunction = BUSY.velocity
    for (let a = 0; a <= 1; a += 0.05) for (const r of [0, 0.5, 1]) {
      expect(Math.abs(propertyAt(curve, (k) => (k === IN_PARTICLE_RANDOM ? r : a)))).toBeLessThanOrEqual(functionReach(curve, 0))
    }
    // A position property on the game time grows without bound: never culled.
    expect(functionReach({ ...BUSY.emissionRadius, input: IN_GAME_TIME }, 0)).toBe(Infinity)
    expect(functionReach(undefined, -2)).toBe(2)
  })

  it('holds every particle the system draws, quads included, at every age', () => {
    for (const shape of [0, 3]) {
      const s = busySystem(BUSY, shape)
      const reach = systemReach(s, Math.SQRT2)
      expect(Number.isFinite(reach)).toBe(true)
      const out: LiveParticle[] = []
      let seen = 0
      let farthest = 0
      for (let t = 0; t < 12; t += 0.037) {
        simulateSystem(s, t, 3, 1, { scaleA: 1, scaleB: 1, cameraDistance: 0.5 }, out)
        for (const p of out) {
          const r = Math.hypot(p.x, p.y, p.z) + p.size * Math.hypot(p.scaleX, p.scaleY)
          farthest = Math.max(farthest, r)
          seen++
        }
      }
      expect(seen).toBeGreaterThan(1000)
      expect(farthest).toBeLessThanOrEqual(reach)
    }
  })

  it('never culls a system whose position follows the game time', () => {
    const s = busySystem({ ...BUSY, velocity: { ...BUSY.velocity, input: IN_GAME_TIME } })
    expect(systemReach(s, Math.SQRT2)).toBe(Infinity)
  })
})

describe('a gated placement plays from its gate\'s start', () => {
  // The Flag Delivery Plate's capture effect 53467df6, its big column (systems 0, 1 and 4): one
  // particle a loop (startingCount 1, emissionRate 0), lifespans 0.85, 1 and 0.85 s, on event 0
  // of 1 s. The effect does not loop in its own tag (forceLooping false, loopStartEvent -1), but the
  // attachment update creates it with the loop request, so it reruns event 0 while `flag_captured`
  // is on (2.5 s): from the capture at 0, 1 and 2 s (forge-objects.md "Non-looping attachments").
  const constant = (v: number): ParticleFunction => ({ input: 0, rangeInput: 0, type: FN_CONSTANT, min: v, max: v })
  const column = (life: number): IdleSystem => ({
    location: '00000000', event: 0, eventFlags: 0, eventDuration: [1, 1], coordinateSystem: 0, cameraMode: 0, flags: 0, sizeScale: 1,
    emitter: { flags: 0, appearance: 0, particleFlags: 0, shape: 0, axisScale: [1, 1, 1], direction: [1, 0, 0], startingInterpolant: [0, 0, 0], billboard: 2, properties: {
      startingCount: constant(1), emissionRate: constant(0), lifespan: constant(life), velocity: constant(0.1), size: constant(1),
    } },
    render: { appearance: 0, blendMode: 0, shader: '', textures: [], constants: {} },
    particle: 'column',
  })
  const columns: [number, IdleSystem][] = [[0, column(0.85)], [1, column(1)], [4, column(0.85)]]
  const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }
  const blank = (): LiveParticle => ({
    x: 0, y: 0, z: 0, dir: [0, 0, 0], size: 0, scaleX: 0, scaleY: 0, aspect: 0, angle: 0, r: 0, g: 0, b: 0, alpha: 0,
    alphaRaw: 0, alphaBlack: 0, alphaWhite: 0, palette: 0, frame: 0, age: 0, rand0: 0, rand1: 0, mirror: 0,
  })
  const gpuAges = (s: IdleSystem, rank: number, t: number, seed: number): number[] => {
    const pack = packPrt3(s, rank)
    const f = prt3Frame(pack, t, seed, rank, on, null, true)
    if (!f) return []
    const ages: number[] = []
    for (let i = 0; i < prt3Instances(pack); i++) {
      const o = blank()
      if (prt3GpuMirror(pack, f, i, o)) ages.push(o.age)
    }
    return ages
  }

  it('covers both gated kinds and no ungated placement', () => {
    expect(playsFromGateStart({ gate: FLAG_CAPTURED_GATE })).toBe(true)
    expect(playsFromGateStart({ gate: 'bd8059b5' })).toBe(true) // the flag spawn's flag_missing
    expect(playsFromGateStart({})).toBe(false)
  })

  it('at the capture\'s frame every column system is at age 0, none born later, none already aged', () => {
    // The seed is the placement index (levelEffects3d's `seed` for a placement with no trigger).
    for (let seed = 0; seed < 24; seed++) {
      for (const [rank, s] of columns) {
        const first = simulateSystem(s, 0, seed, rank, on, [], null, true)
        expect(first.map((p) => p.age)).toEqual([0])
        expect(gpuAges(s, rank, 0, seed)).toEqual([0])
        const life = s.emitter.properties.lifespan!.min
        // The loop starts themselves, then the half-frames between them (the GPU pack holds the
        // lifespan as float32, so a time landing exactly on 0.85 s would test the rounding instead).
        const times = [0, 1, 2, ...Array.from({ length: 150 }, (_, f) => (f + 0.5) / 60)]
        for (const t of times) {
          // Born only at the loop starts 0, 1, 2 s after the capture: one particle of age t mod 1
          // while it lives, every system on that one clock.
          const into = t - Math.floor(t)
          const want = into < life ? [into] : []
          const cpu = simulateSystem(s, t, seed, rank, on, [], null, true).map((p) => p.age)
          expect(cpu.length).toBe(want.length)
          for (let k = 0; k < want.length; k++) expect(cpu[k]).toBeCloseTo(want[k], 9)
          const gpu = gpuAges(s, rank, t, seed)
          expect(gpu.length).toBe(want.length)
          for (let k = 0; k < want.length; k++) expect(gpu[k]).toBeCloseTo(want[k], 6)
        }
      }
    }
  })

  // The plate's loops entry: parallel, event 0 of 1 s and event 1 of 0.3 s (systems 5 and 6 and the
  // light 67a4f75b). A parallel set restarts every event together when the longest ends
  // (oddball-effect-chain.md 12.2), so event 1 plays at 0, 1 and 2 s, not every 0.3 s.
  const plate: EffectLoop = { forceLooping: false, loopStartEvent: -1, parallel: true, events: [{ delay: [0, 0], duration: [1, 1] }, { delay: [0, 0], duration: [0.3, 0.3] }] }
  const plateEvents = plate as EffectLoop & { events: EffectEventTimes[] }
  const frames = Array.from({ length: 150 }, (_, f) => (f + 0.5) / 60)

  it('marks which events of a parallel set span it', () => {
    expect(parallelSetSpans(plate)).toEqual([true, false])
    // The flag spawn's 8e0fadad: one event, nothing to restart apart.
    expect(parallelSetSpans({ forceLooping: true, loopStartEvent: -1, parallel: true, events: [{ delay: [0, 0], duration: [1, 1] }] })).toBeNull()
    expect(parallelSetSpans({ ...plate, parallel: false })).toBeNull()
    expect(parallelSetSpans({ ...plate, events: [{ delay: [0, 0], duration: [1, 1] }, { delay: [0, 0], duration: [1, 1] }] })).toBeNull()
    // A delayed event ends the set later than event 0 does: neither spans it.
    expect(parallelSetSpans({ ...plate, events: [{ delay: [0, 0], duration: [1, 1] }, { delay: [0.5, 0.5], duration: [0.8, 0.8] }] })).toEqual([false, false])
  })

  it('starts the shorter event once a pass, with the set, over the capture\'s 2.5 s', () => {
    const clock = newEventClock()
    const seen = new Set<number>()
    for (const t of frames) {
      const starts = parallelStartsAt(plateEvents, 3, t, clock)
      expect(starts[0]).toBeCloseTo(Math.floor(t), 9)
      expect(starts[1]).toBeCloseTo(Math.floor(t), 9)
      seen.add(Math.round(starts[1] * 1000))
    }
    expect([...seen].sort((a, b) => a - b)).toEqual([0, 1000, 2000])
    // A delayed shorter event starts after its delay, then waits for the set.
    const delayed = { ...plate, events: [{ delay: [0, 0], duration: [1, 1] }, { delay: [0.4, 0.4], duration: [0.3, 0.3] }] } as EffectLoop & { events: EffectEventTimes[] }
    const c2 = newEventClock()
    expect(parallelStartsAt(delayed, 3, 0.2, c2)[1]).toBe(-Infinity)
    expect(parallelStartsAt(delayed, 3, 0.5, c2)[1]).toBeCloseTo(0.4, 9)
    expect(parallelStartsAt(delayed, 3, 1.3, c2)[1]).toBeCloseTo(0.4, 9)
    expect(parallelStartsAt(delayed, 3, 1.45, c2)[1]).toBeCloseTo(1.4, 9)
    // Rewound (a new capture): the walk starts over.
    expect(parallelStartsAt(delayed, 3, 0.5, c2)[1]).toBeCloseTo(0.4, 9)
  })

  it('draws an event-1 system once a pass, CPU and GPU alike, and its light through its event', () => {
    // An event-1 system shaped as system 5: one particle a play, lifespan 0.5 s, on the 0.3 s event.
    const ev1: IdleSystem = { ...column(0.5), event: 1, eventDuration: [0.3, 0.3] }
    const rank = 5
    for (const seed of [0, 7]) {
      const clock = newEventClock()
      for (const t of frames) {
        const once = parallelStartsAt(plateEvents, seed, t, clock)[1]
        const into = t - Math.floor(t)
        const want = into < 0.5 ? [into] : []
        const cpu = simulateSystem(ev1, t, seed, rank, on, [], once).map((p) => p.age)
        expect(cpu.length).toBe(want.length)
        for (let k = 0; k < want.length; k++) expect(cpu[k]).toBeCloseTo(want[k], 9)
        const pack = packPrt3(ev1, rank)
        const f = prt3Frame(pack, t, seed, rank, on, once)
        const gpu: number[] = []
        if (f) for (let i = 0; i < prt3Instances(pack, true); i++) { const o = blank(); if (prt3GpuMirror(pack, f, i, o)) gpu.push(o.age) }
        expect(gpu.length).toBe(want.length)
        for (let k = 0; k < want.length; k++) expect(gpu[k]).toBeCloseTo(want[k], 6)
        // The light 67a4f75b (event 1, 0.3 s): lit over the first 0.3 s of each pass only.
        const light = lightAge({ duration: [0.3, 0.3] } as ShotLight, t - once, false)
        expect(light === null).toBe(into >= 0.3)
      }
    }
  })
})

describe('level effects on moving nodes', () => {
  const dock = (x: number): MotionTrigger => ({
    box: new THREE.Box3(new THREE.Vector3(x, 0, 0), new THREE.Vector3(x + 1, 2, 1)),
    info: { period: 215 } as MotionInfo,
    starts: [9, 107.5],
  })
  it('rides the node whose box holds it, faces included', () => {
    const nodes = [dock(0), dock(5)]
    expect(triggerOf(nodes, new THREE.Vector3(5.5, 1, 0.5))).toBe(nodes[1])
    expect(triggerOf(nodes, new THREE.Vector3(1.04, 1, 0.5))).toBe(nodes[0])
    expect(triggerOf(nodes, new THREE.Vector3(3, 1, 0.5))).toBeNull()
  })
  it('plays from the latest move start, wrapping to the previous loop', () => {
    // Film 100 s with the clip at 50: the latest start was clip 9, 41 s ago.
    expect(lastMoveStart(dock(0), 50, 100)).toBeCloseTo(59)
    // Clip 5: before both starts, so the last loop's 107.5, 112.5 s ago.
    expect(lastMoveStart(dock(0), 5, 300)).toBeCloseTo(187.5)
    expect(lastMoveStart({ ...dock(0), starts: [] }, 5, 300)).toBeNull()
  })
})

describe('level effects', () => {
  it('keeps valid placements of known effects', () => {
    const effect = { systems: [], cameraRange: [0, 1] }
    const placement = { effect: '52dcca45', position: [1, 2, 3], orientation: [0, 0, 0] }
    expect(parseLevelEffects({ effects: { '52dcca45': effect }, placements: [placement, { ...placement, effect: 'unknown' }] })?.placements).toEqual([placement])
    expect(parseLevelEffects({ effects: {}, placements: 'bad' })).toBeNull()
  })
  it('drops the systems flagged "don\'t render system" (bit 7) when the index is parsed', () => {
    // System 0 of the Frag's ground blast 61b3e97b: flags 0x00400080 (use gpu, don't render; the
    // game simulates it as a child-effect carrier and never draws it, CONFIRMED from the exe).
    const effect = { systems: [{ particle: 'c862e267', flags: 0x00400080 }, { particle: '9abe1a85', flags: 0x00400000 }], cameraRange: [0, 1] }
    const placement = { effect: '61b3e97b', position: [1, 2, 3], orientation: [0, 0, 0] }
    const parsed = parseLevelEffects({ effects: { '61b3e97b': effect }, placements: [placement] })
    expect(parsed?.effects['61b3e97b'].systems.map((s) => s.particle)).toEqual(['9abe1a85'])
  })
  it('maps Halo position and object Euler angles into the scene', () => {
    // Forward is the local X axis; Halo (x, y, z) is the view's (x, z, -y).
    const fwd = (o: [number, number, number]) => new THREE.Vector3(1, 0, 0).transformDirection(levelEffectAnchor({ effect: '52dcca45', position: [0, 0, 0], orientation: o })).toArray().map((v) => +v.toFixed(6) + 0)
    const m = levelEffectAnchor({ effect: '52dcca45', position: [1, 2, 3], orientation: [0, 0, 0] })
    expect(new THREE.Vector3().setFromMatrixPosition(m).toArray()).toEqual([1, 3, -2])
    // Pitch pi/2 points forward straight up, whatever the yaw (the Dam pool's 52dcca45).
    expect(fwd([-5.649, Math.PI / 2, 0])).toEqual([0, 1, 0])
    // Yaw pi/2 turns forward from Halo +X to Halo +Y (the view's -Z).
    expect(fwd([Math.PI / 2, 0, 0])).toEqual([0, 0, -1])
  })
})

describe('emitter frames (infinite-library levl-effect-matrix.md)', () => {
  type Angles = [[number, number, number], [number, number, number]]
  /** A local, style-10 system of the Grad Board's shape; `relativeDirection` a constant t. */
  function system(flags: number, relativeAngles?: Angles, t = 0): IdleSystem {
    return {
      location: '54b94882', event: 0, eventFlags: 0, eventDuration: [1, 1], coordinateSystem: 1, cameraMode: 0, flags, sizeScale: 1,
      emitter: {
        flags: 0, appearance: 0, particleFlags: 0, shape: 0, axisScale: [0, 0, 0], direction: [1, 0, 0], startingInterpolant: [0, 0, 0], billboard: 10,
        properties: { relativeDirection: { input: 1, rangeInput: 3, type: FN_CONSTANT, min: t, max: t } },
        ...(relativeAngles ? { relativeAngles } : {}),
      },
      render: { appearance: 0, blendMode: 9, shader: 'bf9d915f', textures: [], constants: {} },
      particle: 'board',
    }
  }
  /** The frame's axes (view axes, rounded) and its position. */
  function axes(m: THREE.Matrix4) {
    const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3()
    m.extractBasis(x, y, z)
    const r = (v: THREE.Vector3) => v.toArray().map((n) => +n.toFixed(6) + 0)
    return { x: r(x), y: r(y), z: r(z), at: r(new THREE.Vector3().setFromMatrixPosition(m)) }
  }
  const frameOf = (orientation: [number, number, number], s: IdleSystem) => {
    const location = levelEffectAnchor({ effect: 'test', position: [15.57, 42.2, 0.57], orientation })
    const turn = emitterTurn(s)
    return turn ? emitterFrame(location, turn, new THREE.Matrix4()) : location
  }

  it("turns the Grad Board's emitters to the identity, standing its quads on the wall glass", () => {
    // 45fbed43 at (15.57, 42.20, 0.57), rotation (0, -pi/2, 0); relative direction A (0, +pi/2, 0), t = 0.
    const f = axes(frameOf([0, -Math.PI / 2, 0], system(0x00483101, [[0, Math.PI / 2, 0], [0, 0, 0]])))
    expect([f.x, f.y, f.z]).toEqual([[1, 0, 0], [0, 1, 0], [0, 0, 1]])
    expect(f.at).toEqual([15.57, 0.57, -42.2].map((n) => +n.toFixed(6)))
    // The placement alone points its X straight down (Halo -Z) and lays the Y-Z quad flat.
    expect(axes(levelEffectAnchor({ effect: 'test', position: [0, 0, 0], orientation: [0, -Math.PI / 2, 0] })).x).toEqual([0, -1, 0])
  })

  it("leaves the Dam pool's emitters on the placement frame (no relative direction, no bit 10)", () => {
    const pool = system(0x00481101)
    expect(emitterTurn(pool)).toBeNull()
    // Zero angles in the data are no turn either.
    expect(emitterTurn(system(0x00481101, [[0, 0, 0], [0, 0, 0]]))).toBeNull()
    // 52dcca45's placement (-5.649, pi/2, 0): X stays world up, the disc flat.
    expect(axes(frameOf([-5.649, Math.PI / 2, 0], pool)).x).toEqual([0, 1, 0])
  })

  it('replaces the rotation with the fixed world frame for system flags bit 10, keeping the position', () => {
    const s = system(SYSTEM_WORLD_ORIENTATION | 0x00400000, [[0, Math.PI / 2, 0], [0, 0, 0]])
    for (const orientation of [[0, -Math.PI / 2, 0], [-5.649, Math.PI / 2, 0.3]] as [number, number, number][]) {
      const f = axes(frameOf(orientation, s))
      // Halo X = (0, 0, 1): the view's up; Halo Y = (0, -1, 0): the view's +Z, so the local z (Halo -Y) is
      // the view's -Z; Halo Z = (1, 0, 0): the view's +X.
      expect([f.x, f.y, f.z]).toEqual([[0, 1, 0], [1, 0, 0], [0, 0, -1]])
      expect(f.at).toEqual([15.57, 0.57, -42.2].map((n) => +n.toFixed(6)))
    }
  })

  it('blends A toward B by the relativeDirection output', () => {
    // A = 0, B = yaw pi/2, t = 0.5: a yaw of pi/4 (Halo +X turned toward +Y, the view's -Z).
    const f = axes(frameOf([0, 0, 0], system(0, [[0, 0, 0], [Math.PI / 2, 0, 0]], 0.5)))
    expect(f.x).toEqual([Math.SQRT1_2, 0, -Math.SQRT1_2].map((n) => +n.toFixed(6)))
    // The Generic Skull's flames (bfcde6cd): A = (0, pi/2, -pi/2) raises the emitter's X to the location's up.
    expect(axes(frameOf([0, 0, 0], system(0, [[0, Math.PI / 2, -Math.PI / 2], [0, 0, 0]]))).x).toEqual([0, 1, 0])
  })

  it("keeps a world-coordinate system's self-acceleration along the map's axes under a relative direction", () => {
    // A world system (coordinate 0) falling at 2 u/s^2 along the map's -Y, its emitter turned by a
    // relative direction on a tilted placement: the layer turns the acceleration into the emitter frame
    // the particles are drawn in (`worldToEmitter(emitterFrame(...))`), so drawn it is -Y again.
    const s: IdleSystem = { ...system(0, [[0.4, Math.PI / 2, -0.3], [0, 0, 0]]), coordinateSystem: 0 }
    s.emitter.accelerationStart = [0, -2, 0]
    s.emitter.accelerationEnd = [0, -2, 0]
    const location = levelEffectAnchor({ effect: 'test', position: [1, 2, 3], orientation: [0.7, -0.5, 0.2] })
    const frame = frameOf([0.7, -0.5, 0.2], s)
    const drawn = (toFrame: number[]) => {
      const d = motionOffset(s, () => 0, 2, Infinity, 1, toFrame)
      expect(d).not.toBeNull()
      return new THREE.Vector3(...d!).applyMatrix3(new THREE.Matrix3().setFromMatrix4(frame))
    }
    // a t^2 / 2 at t = 2: 4 units down the map's Y.
    const world = drawn(worldToEmitter(frame))
    expect(world.x).toBeCloseTo(0, 9)
    expect(world.y).toBeCloseTo(-4, 9)
    expect(world.z).toBeCloseTo(0, 9)
    // Inverting the bare placement frame instead would tip the fall off the map's axis.
    expect(drawn(worldToEmitter(location)).distanceTo(world)).toBeGreaterThan(1)
  })
})

describe('level effect motion', () => {
  it('turns map axes into the placement frame', () => {
    const anchor = levelEffectAnchor({ effect: 'c370bea9', position: [4, 5, 6], orientation: [0.7, 0.3, -0.2] })
    const m = worldToEmitter(anchor)
    const local = new THREE.Vector3(0.2, -1, 3)
    const world = local.clone().transformDirection(anchor).multiplyScalar(local.length())
    const back = [0, 1, 2].map((r) => m[3 * r] * world.x + m[3 * r + 1] * world.y + m[3 * r + 2] * world.z)
    for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(local.getComponent(i), 9)
  })

  it('bounds a cube emitter that sweeps its spawn point and accelerates', () => {
    const s = busySystem({
      ...BUSY,
      lifespan: { input: 0, rangeInput: IN_PARTICLE_RANDOM, type: FN_CONSTANT, ranged: true, min: 4, max: 6 },
      translationalOffset: { input: 1, rangeInput: 0, type: FN_IDENTITY, min: 0, max: 1 },
      selfAcceleration: { input: IN_PARTICLE_AGE, rangeInput: IN_PARTICLE_RANDOM, type: FN_MULTI_SPLINE, ranged: true, min: 0, max: 1, curves: [[{ end: 0.5, coefs: [-8.7, 6.6, 0, 0.19] }, { end: 3.4e38, coefs: [12.2, -27.6, 18.5, -3.1] }], [{ end: 3.4e38, coefs: [2.5, -3.6, 0.96, 0.47] }]] },
    }, SHAPE_CUBE)
    s.emitter.axisScale = [1, 2, 0.5]
    s.emitter.endingInterpolant = [0, 0, 10]
    s.emitter.accelerationStart = [1, 1.25, 2]
    s.emitter.accelerationEnd = [0, -0.5, -1]
    const m = worldToEmitter(levelEffectAnchor({ effect: 'c370bea9', position: [0, 0, 0], orientation: [1.1, 0, 0] }))
    const reach = systemReach(s, Math.SQRT2)
    const out: LiveParticle[] = []
    let farthest = 0
    for (let t = 0; t < 12; t += 0.11) {
      simulateSystem(s, t, 3, 1, { scaleA: 1, scaleB: 1, cameraDistance: 0.5, worldToEmitter: m }, out)
      for (const p of out) farthest = Math.max(farthest, Math.hypot(p.x, p.y, p.z) + p.size * Math.hypot(p.scaleX, p.scaleY))
    }
    expect(farthest).toBeGreaterThan(5)
    expect(farthest).toBeLessThanOrEqual(reach)
  })
})

describe('placementPlays: placements the game does not create automatically (Streets sky, 748cde43)', () => {
  const at = { effect: '748cde43', position: [0, 0, 0] as [number, number, number], orientation: [0, 0, 0] as [number, number, number] }
  it('plays a plain placement, and one flagged "don\'t create automatically" only from its trigger', () => {
    expect(placementPlays(at, null)).toBe(true)
    // 0x21: bit 0 "Don't create automatically" and bit 5 "On All Bsps", the four shared globals effects.
    expect(placementPlays({ ...at, flags: 0x21 }, null)).toBe(false)
    expect(placementPlays({ ...at, flags: PLACEMENT_NOT_AUTOMATIC }, { info: {} })).toBe(true)
    expect(placementPlays({ ...at, flags: 0x20 }, null)).toBe(true)
  })
  it('keeps the placement flags through parseLevelEffects', () => {
    const fx = { effect: '748cde43', cameraRange: [0, 0], systems: [] }
    const parsed = parseLevelEffects({ effects: { '748cde43': fx }, placements: [{ ...at, flags: 33 }] })
    expect(parsed?.placements[0].flags).toBe(33)
  })
})

describe('weapon pad incoming effects', () => {
  const gold = { effect: 'a20750b2', cameraRange: [1, 60], systems: [] }
  const blue = { effect: 'c22ccf69', cameraRange: [1, 60], systems: [] }
  const frame = { origin: [0, 0, 0.1], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
  const padIncoming = { power: 'a20750b2', other: 'c22ccf69', frame, markerFound: true }
  it('keeps an index whose only content is the pad pair, and drops an undecoded effect', () => {
    const index = parseForgeObjectEffects({ effects: { a20750b2: gold }, placements: [], padIncoming })
    expect(index?.padIncoming?.power).toBe('a20750b2')
    expect(index?.padIncoming?.other).toBeUndefined()
    expect(parseForgeObjectEffects({ effects: {}, placements: [], padIncoming })).toBeNull()
  })
  it('places the Power item\'s effect on a power pad and the other on the rest, at the feet plus fx_root', () => {
    const spot = (family: string, slot: string | null, feet: THREE.Vector3) => ({ family, slot, feet, pad: { weapon: family } }) as unknown as PadSpot
    const spots = [
      spot('power', 'power', new THREE.Vector3(1, 2, -3)),
      spot('rifle', 'power', new THREE.Vector3(4, 0, 0)),
      spot('powerup', 'power', new THREE.Vector3(0, 0, 0)),
      spot('power', 'rack', new THREE.Vector3(0, 0, 0)),
    ]
    const out = padIncomingPlacements({ power: 'a20750b2', other: 'c22ccf69', frame: frame as never }, spots, { a20750b2: gold, c22ccf69: blue })
    expect(out.map((p) => p.effect)).toEqual(['a20750b2', 'c22ccf69'])
    // three (1, 2, -3) is Halo (1, 3, 2); fx_root 0.1 above.
    expect(out[0].frame?.origin[0]).toBeCloseTo(1)
    expect(out[0].frame?.origin[1]).toBeCloseTo(3)
    expect(out[0].frame?.origin[2]).toBeCloseTo(2.1)
    expect(out[0].pad).toBe(spots[0].pad)
  })
})

describe('Forge object effects', () => {
  const effect = { effect: '77778b1a', cameraRange: [0, 1], systems: [] }
  it('reads each placement at its frame, and is null when nothing is placed', () => {
    const frame = { origin: [1, 2, 3], x: [0, 2, 0], y: [-1, 0, 0], z: [0, 0, 1] }
    const index = parseForgeObjectEffects({ effects: { '77778b1a': effect }, placements: [{ effect: '77778b1a', frame }, { effect: '77778b1a' }] })
    expect(index?.placements).toHaveLength(1)
    expect(parseForgeObjectEffects({ effects: { '77778b1a': effect }, placements: [] })).toBeNull()
    expect(parseForgeObjectEffects(null)).toBeNull()
  })
  it('carries each placement\'s marker frames, and drops malformed ones', () => {
    const frame = { origin: [1, 2, 3], x: [0, 2, 0], y: [-1, 0, 0], z: [0, 0, 1] }
    const index = parseForgeObjectEffects({ effects: { '77778b1a': effect }, placements: [
      { effect: '77778b1a', frame, markerFrames: { e5627476: [frame, { origin: [1] }], abcd0000: [null] } },
      { effect: '77778b1a', frame },
    ] })
    expect(index?.placements[0].markerFrames).toEqual({ e5627476: [frame] })
    expect(index?.placements[1].markerFrames).toBeUndefined()
  })
  it('carries an FX object\'s color overrides, and drops malformed ones', () => {
    const frame = { origin: [1, 2, 3], x: [0, 2, 0], y: [-1, 0, 0], z: [0, 0, 1] }
    const index = parseForgeObjectEffects({ effects: { be3a4833: { ...effect, effect: 'be3a4833' } }, placements: [
      { effect: 'be3a4833', frame, colorOverrides: [[0.1, 0.2, 0.3], null] },
      { effect: 'be3a4833', frame, colorOverrides: [[0.1, 'x', 0.3]] },
      { effect: 'be3a4833', frame },
    ] })
    expect(index?.placements.map(p => p.colorOverrides)).toEqual([[[0.1, 0.2, 0.3], null], undefined, undefined])
    expect(parseColorOverrides([null, null])).toBeUndefined()
  })
  it('leaves the placements on FX objects (mp type 32) out when the Map effects switch was off at open', () => {
    const frame = { origin: [1, 2, 3], x: [0, 2, 0], y: [-1, 0, 0], z: [0, 0, 1] }
    const raw = { effects: { be3a4833: { ...effect, effect: 'be3a4833' } }, placements: [
      { effect: 'be3a4833', frame, mpType: MP_TYPE_FX },
      { effect: 'be3a4833', frame, mpType: 11 },
      { effect: 'be3a4833', frame },
    ] }
    expect(parseForgeObjectEffects(raw)?.placements.map(p => p.mpType)).toEqual([32, 11, undefined])
    expect(parseForgeObjectEffects(raw, false)?.placements.map(p => p.mpType)).toEqual([11, undefined])
    expect(parseForgeObjectEffects({ ...raw, placements: [raw.placements[0]] }, false)).toBeNull()
  })
  it('reads each effect looping rule, dropping malformed ones', () => {
    const frame = { origin: [1, 2, 3], x: [0, 2, 0], y: [-1, 0, 0], z: [0, 0, 1] }
    const index = parseForgeObjectEffects({ effects: { be3a4833: { ...effect, effect: 'be3a4833' } }, placements: [{ effect: 'be3a4833', frame }],
      loops: { be3a4833: { forceLooping: true, loopStartEvent: -1 }, cbecafee: { forceLooping: 'yes', loopStartEvent: -1 } } })
    expect(index?.loops).toEqual({ be3a4833: { forceLooping: true, loopStartEvent: -1 } })
  })
  it('plays a sequential effect in turn, each event after its own delay', () => {
    const sparks = { forceLooping: true, loopStartEvent: -1, parallel: false, events: [
      { delay: [4, 8] as [number, number], duration: [2, 2] as [number, number] },
      { delay: [0.5, 1.5] as [number, number], duration: [2, 2] as [number, number] },
    ] }
    const index = parseForgeObjectEffects({ effects: { '0eda6192': { ...effect, effect: '0eda6192' } }, placements: [{ effect: '0eda6192', frame: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } }],
      loops: { '0eda6192': sparks } })
    expect(index?.loops?.['0eda6192']).toEqual(sparks)
    expect(sequentialEvents(sparks)).toBe(true)
    expect(sequentialEvents({ ...sparks, parallel: true })).toBe(false)
    expect(sequentialEvents({ forceLooping: true, loopStartEvent: -1 })).toBe(false)
    // An attachment loops whatever the effect's own flag (exe 0x140898c24): a non-looping
    // sequential effect walks its events in turn too.
    expect(sequentialEvents({ ...sparks, forceLooping: false })).toBe(true)
    const clock = newEventClock()
    expect(eventStartsAt(sparks, 7, 3.9, clock)).toEqual([-Infinity, -Infinity])
    // Walked frame by frame, then once from scratch: the same starts.
    let last: number[] = []
    for (let t = 0; t <= 60; t += 1 / 30) last = [...eventStartsAt(sparks, 7, t, clock)]
    expect(eventStartsAt(sparks, 7, 60, newEventClock())).toEqual(last)
    // Event 0 waits 4 to 8 s after event 1 ends; event 1 0.5 to 1.5 s after event 0 ends.
    const [a, b] = last
    if (a > b) expect(a - (b + 2)).toBeGreaterThanOrEqual(4)
    else expect(b - (a + 2)).toBeGreaterThanOrEqual(0.5)
    expect(Math.abs(a - b)).toBeLessThanOrEqual(10)
    // Rewound: back to the first play.
    const first = eventStartsAt(sparks, 7, 7.9, clock)[0]
    expect(first).toBeGreaterThanOrEqual(4)
    expect(first).toBeLessThanOrEqual(7.9)
  })
  it('turns a Halo frame into the view axes, keeping its scale', () => {
    const m = frameAnchor({ origin: [1, 2, 3], x: [0, 2, 0], y: [-1, 0, 0], z: [0, 0, 1] })
    const at = new THREE.Vector3().setFromMatrixPosition(m)
    expect(at.toArray()).toEqual([1, 3, -2])
    // Local forward (view +X) is the frame's X: Halo (0, 2, 0), view (0, 0, -2).
    const fwd = new THREE.Vector3(1, 0, 0).applyMatrix4(m).sub(at)
    expect(fwd.x).toBeCloseTo(0); expect(fwd.y).toBeCloseTo(0); expect(fwd.z).toBeCloseTo(-2)
    expect(m.determinant()).toBeGreaterThan(0)
  })
})

describe('systemFrames', () => {
  const f = (x: number) => ({ origin: [x, 0, 0] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], z: [0, 0, 1] as [number, number, number] })
  // The Flag Spawn's 8e0fadad: system 1 names e5627476 (three instances on the stand), the rest `replace`.
  const p = { markerFrames: { e5627476: [f(1), f(2), f(3)] } }
  it('plays a system at every instance of its own marker', () => {
    expect(systemFrames(p, 'e5627476')).toEqual([f(1), f(2), f(3)])
    expect(frameAnchor(systemFrames(p, 'e5627476')![1]).elements[12]).toBeCloseTo(2)
  })
  it('keeps the placement frame for replace, no location or a marker the model lacks', () => {
    expect(systemFrames(p, '54b94882')).toBeNull()
    expect(systemFrames(p, undefined)).toBeNull()
    expect(systemFrames({}, 'e5627476')).toBeNull()
    expect(systemFrames({ markerFrames: { e5627476: [] } }, 'e5627476')).toBeNull()
  })
  it('counts the most plays a placement makes, 1 at its own frame', () => {
    expect(systemPlayCount([{}, p], 'e5627476')).toBe(3)
    expect(systemPlayCount([{}, p], '54b94882')).toBe(1)
    expect(systemPlayCount([], 'e5627476')).toBe(1)
  })
})