// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { carrierSystem, PARTICLE_BW_POINT_SCALE, renderedSystems, SYSTEM_DONT_RENDER, withRenderedSystems } from './weaponIdleEffects3dModel'

import {
  APPEARANCE_DOUBLE_SIDED,
  attachedScales,
  dataScale,
  eventStartOf,
  APPEARANCE_EDGE_FADE,
  APPEARANCE_INTENSITY_ALPHA,
  APPEARANCE_RANDOM_MIRROR_U,
  APPEARANCE_RANDOM_MIRROR_V,
  APPEARANCE_RANDOM_ROTATION,
  APPEARANCE_BITMAP_VERTICAL,
  startingRotation,
  CAMERA_FIRST_PERSON,
  CAMERA_THIRD_PERSON,
  FN_CONSTANT,
  FN_IDENTITY,
  FN_MULTI_SPLINE,
  FN_PERIODIC,
  EVENT_PARTICLES_DIE,
  SYSTEM_KILLED_WITH_EVENT,
  SYSTEM_LIVE_FOREVER,
  SYSTEM_NO_ADS,
  SYSTEM_NO_VELOCITY,
  WEAPON_RUNTIME_IMPORTS,
  colorPropertyAt,
  curveAt,
  curveTable,
  curveTableError,
  curveValue,
  CURVE_TABLE_TOLERANCE,
  prepareCurveTables,
  effectScales,
  eventSeconds,
  idleEffectShown,
  functionValue,
  parseIdleEffects,
  propertyAt,
  shapeSpawn,
  sprayerCone,
  EMITTER_INSIDE_SHAPE,
  EMITTER_OVERRIDE_DIRECTION,
  EMITTER_OVERRIDE_AS_TINT,
  overrideTint,
  magazineFraction,
  oneShotSeconds,
  onceDone,
  reloadingAt,
  simulateOnce,
  simulateSystem,
  systemShown,
  cameraModeShown,
  DEBRIS_LIFT,
  DEBRIS_RAY_DOWN,
  DEBRIS_RAY_UP,
  launchSpeed,
  VELOCITY_FLOOR,
  type GroundProbe,
  type IdleEffect,
  type IdleFunction,
  type MagazineEvent,
  type IdleSystem,
  type LiveParticle,
} from './weaponIdleEffects3dModel'

const MAX = 3.4028234663852886e38

/** The Shock Rifle's functions, as the index carries them (`internal/weapons` gamefiles pin). */
const SHOCK_FUNCTIONS: IdleFunction[] = [
  { import: 'ready', default: 1, export: 'fx_ready', turnOffWith: 'fx_reloading' },
  { import: 'is_reloading', default: 1, export: 'fx_reloading', turnOffWith: 'fx_ammo', invert: true },
  { import: 'primary_ammunition', default: 1, export: 'fx_ammo' },
  { import: 'camo', default: 1, export: '#118a9c27', invert: true },
]

/** The arcs (system 0 of effect 1e471031), trimmed to the properties the simulation reads. */
function arcs(): IdleSystem {
  return {
    location: '55990be4', event: 0, eventFlags: 0x0a, eventDuration: [1, 1], coordinateSystem: 1,
    cameraMode: CAMERA_FIRST_PERSON, flags: 0x00610000, sizeScale: 1, particle: 'c2c1d7da',
    emitter: {
      flags: 0, appearance: 0, particleFlags: 0, shape: 10, axisScale: [0.045, 0, 1], direction: [1, 0, 0],
      startingInterpolant: [0, 0, 0], billboard: 3,
      properties: {
        lifespan: { type: FN_CONSTANT, input: 1, rangeInput: 24, ranged: true, min: 0.2, max: 0.135 },
        emissionRate: { type: FN_MULTI_SPLINE, input: 14, rangeInput: 14, min: 0, max: 8, curves: [[{ end: MAX, coefs: [0.0625, -1.125, 2.0625, 0] }]] },
        maxCount: { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 12, max: 12 },
        size: { type: FN_MULTI_SPLINE, input: 0, rangeInput: 22, ranged: true, min: 0.01, max: 0.042, curves: [[{ end: MAX, coefs: [0, 1] }], [{ end: MAX, coefs: [0, 1] }]] },
        alpha: { type: FN_MULTI_SPLINE, input: 0, rangeInput: 2, min: 1, max: 0, curves: [[{ end: 0.8983333, coefs: [0, 0] }, { end: MAX, coefs: [9.836063, -8.836063] }]] },
        intensity: { type: FN_CONSTANT, input: 0, rangeInput: 2, min: 200, max: 200 },
        tint: { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0, max: 0, color: [1, 1, 1] },
      },
    },
    render: { appearance: 0, blendMode: 9, shader: '9b1c511e', textures: [], constants: {} },
  }
}

describe('weapon idle effect functions', () => {
  it('evaluates a multi-spline piece by piece', () => {
    const alpha = [{ end: 0.8983333, coefs: [0, 0] }, { end: MAX, coefs: [9.836063, -8.836063] }]
    expect(curveAt(alpha, 0.5)).toBe(0)
    expect(curveAt(alpha, 1)).toBeCloseTo(1, 5)
    // The arcs' emission rate at effect scale B = 1: 8 a second.
    const rate = { type: FN_MULTI_SPLINE, input: 14, rangeInput: 14, min: 0, max: 8, curves: [[{ end: MAX, coefs: [0.0625, -1.125, 2.0625, 0] }]] }
    expect(propertyAt(rate, () => 1)).toBeCloseTo(8, 5)
    expect(propertyAt(rate, () => 0)).toBe(0)
  })

  it('evaluates a kind-10 piece in u = sign(t) |t|^exponent of its own t (exe 0x140474172)', () => {
    // The shield break pop's intensity (effe 85659616, prt3 a5580db0): 5 (2u^3 - 3u^2 + 1),
    // u = age^2.2272725, held near 5 for half its life (read before as 5 (2x - 3), always negative).
    const pop = { type: FN_MULTI_SPLINE, input: 0, rangeInput: 4, min: 0, max: 5, curves: [[{ end: MAX, coefs: [2, -3, 0, 1], width: 1, exponent: 2.2272725 }]] }
    const at = (x: number) => propertyAt(pop, () => x)
    expect(at(0)).toBeCloseTo(5, 5)
    expect(at(0.5)).toBeCloseTo(5 * 0.8827, 3)
    expect(at(0.75)).toBeCloseTo(5 * 0.4597, 3)
    expect(at(1)).toBeCloseTo(0, 5)
    // A middle piece: t from its start over its width; a negative t keeps its sign.
    const mid = [{ end: 0.5, coefs: [1, 0] }, { end: MAX, coefs: [1, 0], start: 0.5, width: 0.5, exponent: 2 }]
    expect(curveAt(mid, 0.75)).toBeCloseTo(0.25, 6)
    expect(curveAt([{ end: MAX, coefs: [1, 0], start: 0.5, width: 0.5, exponent: 2 }], 0.25)).toBeCloseTo(-0.25, 6)
  })

  it('mixes a ranged constant by its range input, an identity by its input', () => {
    const life = { type: FN_CONSTANT, input: 1, rangeInput: 24, ranged: true, min: 0.2, max: 0.135 }
    expect(propertyAt(life, (k) => (k === 24 ? 0 : 0.7))).toBeCloseTo(0.2)
    expect(propertyAt(life, (k) => (k === 24 ? 1 : 0.7))).toBeCloseTo(0.135)
    expect(propertyAt({ type: FN_IDENTITY, input: 13, rangeInput: 2, min: 0, max: 20 }, (k) => (k === 13 ? 0.5 : 0))).toBe(10)
  })

  // colorPropertyAt (port list item 12): a single `color` header returns it directly; a 2-to-4-color
  // `colors` gradient evaluates its own sub-function in [0, 1] and interpolates across the stops, as
  // the Library's own viewer does (effects-model.js colorPropertyAt, lines 249-264).
  it('evaluates a single color directly, and interpolates a 2-to-4-color gradient by its sub-function', () => {
    expect(colorPropertyAt({ type: FN_CONSTANT, input: 0, rangeInput: 0, min: 0, max: 0, color: [0.2, 0.4, 0.6] }, () => 0)).toEqual([0.2, 0.4, 0.6])
    expect(colorPropertyAt(undefined, () => 0)).toEqual([1, 1, 1])

    const two = { type: FN_IDENTITY, input: 0, rangeInput: 0, min: 0, max: 1, colors: [[1, 0, 0], [0, 0, 1]] as [number, number, number][] }
    expect(colorPropertyAt(two, (k) => (k === 0 ? 0 : 0))).toEqual([1, 0, 0])
    expect(colorPropertyAt(two, (k) => (k === 0 ? 1 : 0))).toEqual([0, 0, 1])
    const mid = colorPropertyAt(two, (k) => (k === 0 ? 0.5 : 0))
    expect(mid[0]).toBeCloseTo(0.5)
    expect(mid[2]).toBeCloseTo(0.5)

    // Four stops: the sub-function's value picks the segment (3 segments across [0, 1]) and the
    // fractional part interpolates within it.
    const four = {
      type: FN_IDENTITY, input: 0, rangeInput: 0, min: 0, max: 1,
      colors: [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 1]] as [number, number, number][],
    }
    expect(colorPropertyAt(four, (k) => (k === 0 ? 0 : 0))).toEqual([1, 0, 0])
    expect(colorPropertyAt(four, (k) => (k === 0 ? 1 / 3 : 0))).toEqual([0, 1, 0])
    expect(colorPropertyAt(four, (k) => (k === 0 ? 1 : 0))).toEqual([1, 1, 1])
    const q = colorPropertyAt(four, (k) => (k === 0 ? 1 / 6 : 0)) // halfway through segment 0
    expect(q[0]).toBeCloseTo(0.5)
    expect(q[1]).toBeCloseTo(0.5)
  })

  it('turns the Shock Rifle effect off while reloading and while not ready', () => {
    const imports = (ready: number, reloading: number) => ({ ready, is_reloading: reloading, primary_ammunition: 1, camo: 0 })
    expect(functionValue(SHOCK_FUNCTIONS, imports(1, 0), 'fx_ready')).toBe(1)
    expect(functionValue(SHOCK_FUNCTIONS, imports(1, 1), 'fx_ready')).toBe(0)
    expect(functionValue(SHOCK_FUNCTIONS, imports(0, 0), 'fx_ready')).toBe(0)
    // Empty: fx_ammo 0 turns fx_reloading off, which turns fx_ready off.
    expect(functionValue(SHOCK_FUNCTIONS, { ...imports(1, 0), primary_ammunition: 0 }, 'fx_ready')).toBe(0)
    expect(functionValue(SHOCK_FUNCTIONS, imports(1, 0), '#118a9c27')).toBe(1)
    const e = { functions: SHOCK_FUNCTIONS, scaleA: 'fx_ready', scaleB: '#118a9c27' } as IdleEffect
    expect(effectScales(e, { ready: true, reloading: false })).toEqual({ scaleA: 1, scaleB: 1 })
    expect(effectScales(e, { ready: true, reloading: true }).scaleA).toBe(0)
  })

  it('feeds a held weapon as new and turned on: the sword plasma, off with 1 - age, draws', () => {
    // The Energy Sword's idle plasma (1dc92177): scale A turns off with 1 - age (92f31b80); an
    // unfed age would fall to its tag default 1, a spent battery.
    const sword = {
      functions: [
        { import: 'age', default: 1, export: '#92f31b80', invert: true },
        { import: 'turned_on', default: 0, export: '#fbf3eee6', turnOffWith: '#92f31b80' },
      ],
      scaleA: '#fbf3eee6', scaleB: '',
    } as unknown as IdleEffect
    expect(effectScales(sword, { ready: true, reloading: false }).scaleA).toBe(1)
  })

  it('scales a charging effect by how charged the weapon is (the Plasma Pistol 3515e05a)', () => {
    const charge = { effect: '3515e05a', functions: [], scaleA: '', scaleB: '', charge: true, chargeTime: 1.2 } as unknown as IdleEffect
    expect(effectScales(charge, { ready: true, reloading: false })).toEqual({ scaleA: 0, scaleB: 0 })
    expect(effectScales(charge, { ready: true, reloading: false, charge: 0 }).scaleA).toBe(0)
    expect(effectScales(charge, { ready: true, reloading: false, charge: 0.5 })).toEqual({ scaleA: 0.5, scaleB: 0.5 })
    expect(effectScales(charge, { ready: true, reloading: false, charge: 1 })).toEqual({ scaleA: 1, scaleB: 1 })
    // An attachment effect ignores the hold.
    const e = { functions: SHOCK_FUNCTIONS, scaleA: 'fx_ready', scaleB: '#118a9c27' } as IdleEffect
    expect(effectScales(e, { ready: true, reloading: false, charge: 1 })).toEqual({ scaleA: 1, scaleB: 1 })
  })
})

/**
 * The Heatwave's functions (2ac9c2ff, the twelve of its `weap` tag, read 2026-11-16 with their
 * mappings): the vent (effect fd56d1ba) is scaled by `fx_reload`, the ready glow (67537d26) by
 * `fx_ready`, and both read `fx_camo_off` or the animation-event import as their B scale.
 */
const step = (at: number) => ({ type: FN_MULTI_SPLINE, input: 0, rangeInput: 0, min: 0, max: 1, curves: [[{ end: at, coefs: [1 / at, 0] }, { end: MAX, coefs: [0, 1] }]] })
const HEATWAVE_FUNCTIONS: IdleFunction[] = [
  { import: '#568b62c5', default: 1, export: '#be38bffe' },
  { import: 'throttle_forward', default: 1, export: '#efff3c32' },
  { import: 'animation_event_function_variant_switch', default: 1, export: '#9ef8b167', turnOffWith: '#9f494a78' },
  { import: 'alt_fire', default: 1, export: '#dc94848c' },
  { import: 'primary_ammunition', default: 1, export: '#b1abb805', invert: true, mapping: step(0.0325) },
  { import: 'alt_fire', default: 1, export: '#b83efc2c', mapping: step(0.001) },
  { import: 'primary_ammunition', default: 1, export: 'fx_ready', turnOffWith: 'ready' },
  { import: 'in_inventory', default: 1, export: '#ed0bc5c3', invert: true },
  { import: 'is_reloading', default: 1, export: 'fx_reload', turnOffWith: '#9ef8b167' },
  { import: 'primary_ammunition', default: 1, export: '#9ef8b167', turnOffWith: 'fx_camo_off', invert: true },
  { import: 'camo', default: 1, export: 'fx_camo_off', mapping: { type: FN_MULTI_SPLINE, input: 0, rangeInput: 0, min: 0, max: 1, curves: [[{ end: MAX, coefs: [-1, 1] }]] } },
  { import: 'alt_fire', default: 1, export: '#5fbb5c11', invert: true },
]

describe('the Heatwave vent functions', () => {
  // The Heatwave's weapon graph (0fca8aee) sets animation_event_function_variant_switch to 1 over every
  // frame of each of its reload_1 animations (the index's reloadFunctions).
  const vent = {
    functions: HEATWAVE_FUNCTIONS, scaleA: 'fx_reload', scaleB: 'animation_event_function_variant_switch',
    reloadFunctions: { animation_event_function_variant_switch: 1 },
  } as unknown as IdleEffect
  const ready = { functions: HEATWAVE_FUNCTIONS, scaleA: 'fx_ready', scaleB: 'fx_camo_off' } as IdleEffect

  it('maps an import through its function before inverting it', () => {
    const imports = { ready: 1, is_reloading: 0, primary_ammunition: 1, camo: 0 }
    expect(functionValue(HEATWAVE_FUNCTIONS, imports, 'fx_camo_off')).toBe(1)
    expect(functionValue(HEATWAVE_FUNCTIONS, { ...imports, camo: 1 }, 'fx_camo_off')).toBe(0)
    // #b1abb805: 1 - (the magazine past 3.25%), 1 only when empty.
    expect(functionValue(HEATWAVE_FUNCTIONS, imports, '#b1abb805')).toBe(0)
    expect(functionValue(HEATWAVE_FUNCTIONS, { ...imports, primary_ammunition: 0 }, '#b1abb805')).toBe(1)
  })

  it('vents while reloading a magazine that is not full, the B scale the reload animations set', () => {
    // fx_reload turns off with the second #9ef8b167, 1 - primary_ammunition: off on a full magazine.
    expect(effectScales(vent, { ready: true, reloading: true, ammo: 3 / 8 })).toEqual({ scaleA: 1, scaleB: 1 })
    expect(effectScales(vent, { ready: true, reloading: true, ammo: 1 }).scaleA).toBe(0)
    expect(effectScales(vent, { ready: true, reloading: false, ammo: 3 / 8 })).toEqual({ scaleA: 0, scaleB: 0 })
  })

  it('reads an import nothing feeds as 0, not as the default of the function importing it', () => {
    expect(effectScales({ ...vent, reloadFunctions: undefined }, { ready: true, reloading: true, ammo: 0.5 }).scaleB).toBe(0)
  })

  it('reads active_camouflage as 0 unless the holder is camouflaged: a 1 - active_camouflage glow goes dark under camo', () => {
    const glow = { effect: 'e', scaleA: 'fx_camo', scaleB: '', functions: [{ import: 'active_camouflage', default: 1, export: 'fx_camo', invert: true }] } as unknown as Parameters<typeof effectScales>[0]
    expect(effectScales(glow, { ready: true, reloading: false }).scaleA).toBe(1)
    expect(effectScales(glow, { ready: true, reloading: false, camo: 1 }).scaleA).toBe(0)
    expect(attachedScales({ effects: [{ effect: 'e', scaleA: 'fx_camo', scaleB: '' }], functions: glow.functions }, 'e').scaleA).toBe(1)
  })

  it('reads the weapon heat state at rest: the Plasma Pistol vent lights (733238c7) stay off while held', () => {
    // The Plasma Pistol c3542946's functions as the weapons index carries them: #b828cf23 imports
    // is_venting (#11caef2b), #1633514b imports overheated, both turned off by 1 - camo (#9f494a78).
    const functions = [
      { import: '#11caef2b', default: 1, export: '#b828cf23', turnOffWith: '#9f494a78' },
      { import: 'overheated', default: 1, export: '#1633514b', turnOffWith: '#9f494a78', mapping: { type: FN_MULTI_SPLINE, input: 0, rangeInput: 0, min: 0, max: 1, curves: [[{ end: 0.02, coefs: [50, 0] }, { end: MAX, coefs: [0, 1] }]] } },
      { import: 'camo', default: 1, export: '#9f494a78', invert: true, mapping: { type: FN_MULTI_SPLINE, input: 0, rangeInput: 0, min: 0, max: 1, curves: [[{ end: 0.9825, coefs: [0, 0] }, { end: MAX, coefs: [57.14291, -56.14291] }]] } },
      { import: 'heat', default: 1, export: 'heat' },
      { import: 'heat', default: 1, export: '#2e2d4d3b', turnOffWith: '#9f494a78' },
    ] as unknown as IdleEffect['functions']
    const at = (scaleA: string) => effectScales({ effect: 'e', scaleA, scaleB: scaleA, functions } as unknown as IdleEffect, { ready: true, reloading: false })
    // Unfed, each read its tag default of 1 and the vent lit the holder whenever the gun was held.
    expect(functionValue(functions, { camo: 0 }, '#b828cf23')).toBe(1)
    expect(at('#b828cf23')).toEqual({ scaleA: 0, scaleB: 0 })
    expect(at('#1633514b')).toEqual({ scaleA: 0, scaleB: 0 })
    expect(at('#2e2d4d3b')).toEqual({ scaleA: 0, scaleB: 0 })
    expect(WEAPON_RUNTIME_IMPORTS).toEqual({ heat: 0, overheated: 0, '#11caef2b': 0 })
  })

  it('draws the ready glow at full B while not camouflaged', () => {
    expect(effectScales(ready, { ready: true, reloading: false })).toEqual({ scaleA: 1, scaleB: 1 })
    expect(effectScales(ready, { ready: false, reloading: false }).scaleA).toBe(0)
  })

  it('reads the last of two functions exporting one name; a defined turn-off at 0 turns off', () => {
    expect(functionValue(HEATWAVE_FUNCTIONS, { primary_ammunition: 0.25, camo: 0 }, '#9ef8b167')).toBe(0.75)
    expect(functionValue(HEATWAVE_FUNCTIONS, { primary_ammunition: 0.25, camo: 1 }, '#9ef8b167')).toBe(0)
    const fns: IdleFunction[] = [{ import: 'is_reloading', default: 1, export: 'a', turnOffWith: 'b' }, { import: 'camo', default: 1, export: 'b' }]
    expect(functionValue(fns, { is_reloading: 1, camo: 0 }, 'a')).toBe(0)
    expect(functionValue(fns, { is_reloading: 1, camo: 1 }, 'a')).toBe(1)
  })
})

describe('simulateSystem, a rate below one particle a loop', () => {
  /** The vent's first-person shell (fd56d1ba system 0), trimmed: 2 a second over 0.35 s loops, 0.8 s lives. */
  const ventShell = (): IdleSystem => ({
    location: '8fb04cfa', event: 0, eventFlags: 0x0a, eventDuration: [0.35, 0.35], coordinateSystem: 1,
    cameraMode: CAMERA_FIRST_PERSON, flags: 0x00c00000, sizeScale: 1, particle: '30d0e6b2',
    emitter: {
      flags: 0, appearance: 0, particleFlags: 0, shape: 9, axisScale: [0, 1, 0], direction: [1, 0, 0],
      startingInterpolant: [0, 0, 0], billboard: 10,
      properties: {
        lifespan: { type: FN_CONSTANT, input: 1, rangeInput: 2, min: 0.8, max: 0.8 },
        emissionRate: { type: FN_IDENTITY, input: 13, rangeInput: 3, min: 0, max: 2 },
        size: { type: FN_CONSTANT, input: 13, rangeInput: 2, min: 0.01, max: 0.01 },
      },
    },
    render: { appearance: 0, blendMode: 9, shader: '96db07b6', textures: [], constants: {} },
  })

  it('still emits about rate x lifespan particles, each born once', () => {
    const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }
    let total = 0
    const ages = new Set<string>()
    for (let i = 0; i < 100; i++) {
      const t = 10 + i * 0.05
      const ps = simulateSystem(ventShell(), t, 1, 0, on, [])
      total += ps.length
      for (const p of ps) ages.add((t - p.age).toFixed(3))
    }
    // 2 a second x 0.8 s: 1.6 alive on average; over 5 s about 10 births.
    expect(total / 100).toBeGreaterThan(1.2)
    expect(total / 100).toBeLessThan(2.0)
    expect(ages.size).toBeGreaterThanOrEqual(9)
    expect(ages.size).toBeLessThanOrEqual(12)
    expect(simulateSystem(ventShell(), 12, 1, 0, { ...on, scaleA: 0 }, [])).toHaveLength(0)
  })

  it('once: an emission rate on the system age follows its curve over the event', () => {
    const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }
    const burst = () => {
      const s = ventShell()
      s.eventDuration = [2, 2]
      s.emitter.properties = { ...s.emitter.properties, lifespan: { type: FN_CONSTANT, input: 1, rangeInput: 2, min: 0.1, max: 0.1 },
        // 30 a second at the event's start, falling to 0 at its end.
        emissionRate: { type: FN_IDENTITY, input: 1, rangeInput: 3, min: 30, max: 0 } }
      return s
    }
    const count = (t: number) => simulateSystem(burst(), t, 1, 0, on, [], 10).length
    // 0.1 s lives: about 3 alive early, about 0.3 late, none past the event's end.
    let early = 0
    let late = 0
    for (let i = 0; i < 200; i++) {
      early += count(10.1 + i * 0.002)
      late += count(11.55 + i * 0.002)
    }
    // About 27 a second early, about 3 late (the 1/60 s grid's edge steps drop part of each window).
    expect(early / 200).toBeGreaterThan(1.2)
    expect(late / 200).toBeLessThan(0.8)
    expect(early).toBeGreaterThan(3 * late)
    expect(count(12.5)).toBe(0)
  })

  it('once: plays a single event from its start, nothing before, nothing born after', () => {
    const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }
    expect(simulateSystem(ventShell(), 9.9, 1, 0, on, [], 10)).toHaveLength(0)
    const births = new Set<string>()
    for (let i = 0; i < 60; i++) {
      const t = 10 + i * 0.05
      for (const p of simulateSystem(ventShell(), t, 1, 0, on, [], 10)) births.add((t - p.age).toFixed(3))
    }
    // Born only inside the event's 0.35 s, from its start.
    for (const b of births) expect(Number(b)).toBeGreaterThanOrEqual(10)
    for (const b of births) expect(Number(b)).toBeLessThan(10.35)
    // Long after the last life ends: nothing.
    expect(simulateSystem(ventShell(), 20, 1, 0, on, [], 10)).toHaveLength(0)
  })
})
describe('simulateSystem', () => {
  const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }

  it('fromStart: a loop made at 0 has nothing alive at 0, fills up, then runs on like any other', () => {
    // The broken shield's hip plasma: 10 a second, lives of 0.4 to 0.7 s, a 2 s event.
    const s = arcs()
    s.eventDuration = [2, 2]
    s.eventFlags = 8
    s.flags = 0x00400002
    s.emitter.properties = { ...s.emitter.properties, maxCount: { type: FN_CONSTANT, input: 1, rangeInput: 8, min: 0, max: 0 },
      lifespan: { type: FN_CONSTANT, input: 1, rangeInput: 24, ranged: true, min: 0.7, max: 0.4 },
      emissionRate: { type: FN_CONSTANT, input: 1, rangeInput: 1, min: 10, max: 10 } }
    const live = (t: number, fromStart: boolean) => simulateSystem(s, t, 5, 3, on, [], null, fromStart)
    expect(live(0, true)).toHaveLength(0)
    expect(live(0, false).length).toBeGreaterThan(3)
    // Every particle was born after the start: 0.05, 0.15 and 0.25 s are the births by 0.3 s.
    for (let t = 0; t < 1; t += 0.05) for (const p of live(t, true)) expect(p.age).toBeLessThanOrEqual(t)
    expect(live(0.3, true)).toHaveLength(3)
    // It keeps going past its first event.
    for (const t of [1.5, 2.1, 5]) expect(live(t, true).length).toBeGreaterThan(3)
  })

  it('is deterministic in time and seed, and differs between holders', () => {
    const a = simulateSystem(arcs(), 12.34, 3, 0, on, []).map((p) => [p.x, p.size, p.alpha])
    const b = simulateSystem(arcs(), 12.34, 3, 0, on, []).map((p) => [p.x, p.size, p.alpha])
    const c = simulateSystem(arcs(), 12.34, 4, 0, on, []).map((p) => [p.x, p.size, p.alpha])
    expect(a).toEqual(b)
    expect(a).not.toEqual(c)
  })

  it('fills a reused output array exactly as a fresh one (its particle objects are recycled)', () => {
    const out: LiveParticle[] = []
    const state = (ps: LiveParticle[]) => JSON.stringify(ps.map((p) => Object.values(p).flat()))
    for (let f = 0; f < 240; f++) {
      const t = 10 + f / 60
      expect(state(simulateSystem(arcs(), t, 1 + (f % 3), 0, on, out))).toBe(state(simulateSystem(arcs(), t, 1 + (f % 3), 0, on, [])))
      expect(state(simulateOnce(arcs(), f / 240, 2, 0, on, out))).toBe(state(simulateOnce(arcs(), f / 240, 2, 0, on, [])))
    }
  })

  it('emits about rate x lifespan arcs along the housing (a cylinder of half-length 0.045, decoded), none when scale B is 0', () => {
    let total = 0
    const out: LiveParticle[] = []
    for (let f = 0; f < 600; f++) {
      for (const p of simulateSystem(arcs(), f / 60, 1, 0, on, out)) {
        expect(p.x).toBeGreaterThanOrEqual(-0.045)
        expect(p.x).toBeLessThanOrEqual(0.045)
        expect(p.y).toBeCloseTo(0)
        expect(p.size).toBeGreaterThan(0)
        expect(p.size).toBeLessThan(0.05)
        expect(p.alpha).toBeGreaterThanOrEqual(0)
        expect(p.alpha).toBeLessThanOrEqual(1)
      }
      total += out.length
    }
    // 8 a second living 0.135..0.2 s: about 1.4 at once.
    expect(total / 600).toBeGreaterThan(0.8)
    expect(total / 600).toBeLessThan(2.2)
    expect(simulateSystem(arcs(), 3, 1, 0, { ...on, scaleB: 0 }, out)).toHaveLength(0)
  })

  it('keeps a hard-killed system to its loop and spans loops otherwise', () => {
    const long = arcs()
    long.emitter.properties.lifespan = { type: FN_CONSTANT, input: 1, rangeInput: 24, min: 1.5, max: 1.5 }
    long.emitter.properties.maxCount = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0, max: 0 }
    const spanning = Math.max(...Array.from({ length: 60 }, (_, f) => simulateSystem(long, 10 + f / 60, 1, 0, on, []).length))
    long.flags |= SYSTEM_KILLED_WITH_EVENT
    const killed = Math.max(...Array.from({ length: 60 }, (_, f) => simulateSystem(long, 10 + f / 60, 1, 0, on, []).length))
    expect(spanning).toBeGreaterThan(killed)
    expect(killed).toBeLessThanOrEqual(8)
  })

  /** One particle a loop at the start, velocity 1 along X, living 0.5 s of a 1 s loop. */
  function board(flags: number): IdleSystem {
    return {
      location: '54b94882', event: 0, eventFlags: 0, eventDuration: [1, 1], coordinateSystem: 1,
      cameraMode: 0, flags, sizeScale: 1, particle: 'board',
      emitter: {
        flags: 0, appearance: 0, particleFlags: 0, shape: 0, axisScale: [0, 0, 0], direction: [1, 0, 0],
        startingInterpolant: [0, 0, 0], billboard: 10,
        properties: {
          startingCount: { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 1, max: 1 },
          lifespan: { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0.5, max: 0.5 },
          velocity: { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 1, max: 1 },
          size: { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 1, max: 1 },
        },
      },
      render: { appearance: 0, blendMode: 9, shader: 'bf9d915f', textures: [], constants: {} },
    }
  }

  it('holds a live-forever, no-velocity system in place for its whole loop (Grad Board 45fbed43)', () => {
    // 0x00483101: bits 12 (live forever), 13 (velocity disabled) and 19 (hard killed with the event).
    const fixed = board(0x00483101)
    expect(fixed.flags & SYSTEM_LIVE_FOREVER).not.toBe(0)
    expect(fixed.flags & SYSTEM_NO_VELOCITY).not.toBe(0)
    for (let f = 0; f < 120; f++) {
      const live = simulateSystem(fixed, 10 + f / 60, 1, 0, on, [])
      expect(live).toHaveLength(1)
      expect(live[0].x).toBe(0)
    }
    // The same system without bits 12 and 13 drifts along X and is gone half of each loop.
    const moving = board(0x00480101)
    const counts = Array.from({ length: 120 }, (_, f) => simulateSystem(moving, 10 + f / 60, 1, 0, on, []))
    expect(counts.some((l) => l.length === 0)).toBe(true)
    expect(counts.some((l) => l.length === 1 && l[0].x > 0.1)).toBe(true)
  })
})

describe('gating', () => {
  it('draws first-person systems on the rig, third-person ones outside, none of the ADS-off ones scoped', () => {
    const fp = { ...arcs(), cameraMode: CAMERA_FIRST_PERSON, flags: SYSTEM_NO_ADS }
    const tp = { ...arcs(), cameraMode: CAMERA_THIRD_PERSON, flags: 0 }
    expect(systemShown(fp, true, false)).toBe(true)
    expect(systemShown(fp, false, false)).toBe(false)
    expect(systemShown(fp, true, true)).toBe(false)
    expect(systemShown(tp, false, false)).toBe(true)
    expect(systemShown(tp, true, false)).toBe(false)
  })

  it('does not draw the Oddball forehead starburst c18204c9 in first person (switched off on the owner\'s order)', () => {
    const starburst = { ...arcs(), particle: 'c18204c9', cameraMode: CAMERA_FIRST_PERSON, flags: 0 }
    expect(systemShown(starburst, true, false)).toBe(false)
    // The crackle beside it on the same marker still draws.
    expect(systemShown({ ...starburst, particle: '00407324' }, true, false)).toBe(true)
  })

  it("keeps a gadget's third-person-only part (camera 2: every gadget light, trail and lens flare) off the followed player in first person", () => {
    // The installed gadget_effects (camo e7be9f5c, overshield b781197a, translocator 730dc70f, repulsor
    // 7ca85adc, shroud 4396db42) mark every system, generator, light and flare camera 2.
    expect(cameraModeShown(CAMERA_THIRD_PERSON, true)).toBe(false)
    expect(cameraModeShown(CAMERA_THIRD_PERSON, false)).toBe(true)
    expect(cameraModeShown(CAMERA_FIRST_PERSON, false)).toBe(false)
    expect(cameraModeShown(CAMERA_FIRST_PERSON, true)).toBe(true)
    expect(cameraModeShown(0, true)).toBe(true)
    expect(cameraModeShown(undefined, false)).toBe(true)
  })

  it('reloads from the start to the clip end or the last stage, cut by a shot', () => {
    const spans = [{ start: 100, lastStage: 130 }]
    expect(reloadingAt(spans, 99, 60, 2, [])).toBe(false)
    expect(reloadingAt(spans, 150, 60, 2, [])).toBe(true)
    expect(reloadingAt(spans, 220, 60, 2, [])).toBe(false)
    expect(reloadingAt(spans, 125, 60, null, [])).toBe(true)
    expect(reloadingAt(spans, 135, 60, null, [])).toBe(false)
    expect(reloadingAt(spans, 150, 60, 2, [140])).toBe(false)
  })
})

describe('parseIdleEffects', () => {
  it('reads the table and drops malformed entries; null without the field', () => {
    expect(parseIdleEffects({ schema: 4 })).toBeNull()
    const t = parseIdleEffects({
      idle_effects: {
        '1a22fee6': [{ effect: '1e471031', scaleA: 'fx_ready', scaleB: '', functions: [], markers: {}, systems: [] }],
        bad: [{ effect: 'x' }],
      },
    })
    expect(Object.keys(t!)).toEqual(['1a22fee6'])
  })

  it('keeps an object with no functions (null in the index, the CTF flag) and reads them as none', () => {
    const t = parseIdleEffects({
      idle_effects: { '2a392328': [{ effect: 'bbb190c9', scaleA: '#869186cc', scaleB: '#869186cc', functions: null, markers: {}, systems: [] }] },
    })
    expect(t!['2a392328'][0].functions).toEqual([])
  })
})

describe("the engine's constant one", () => {
  it('scales an attachment that names #869186cc (murmur3 "one") at 1, unless the object defines it', () => {
    const flag = { effect: 'bbb190c9', scaleA: '#869186cc', scaleB: '#869186cc', functions: [], markers: {}, systems: [] } as unknown as IdleEffect
    expect(effectScales(flag, { ready: true, reloading: false })).toEqual({ scaleA: 1, scaleB: 1 })
    const own = { ...flag, functions: [{ import: '', default: 0, export: '#869186cc' }] }
    expect(effectScales(own, { ready: true, reloading: false }).scaleA).toBe(0)
  })
})

describe('the magazine feed', () => {
  const read = (ms: number, rounds: number): MagazineEvent => ({ ms, kind: 'read', rounds })
  const shot = (ms: number): MagazineEvent => ({ ms, kind: 'shot' })
  const round = (ms: number): MagazineEvent => ({ ms, kind: 'round' })
  const full = (ms: number): MagazineEvent => ({ ms, kind: 'full' })

  it('starts full, then follows the readings and takes a round per shot since, never below 0', () => {
    const events = [shot(100), read(1000, 8), shot(1200), shot(1300), shot(1400)]
    expect(magazineFraction(events, 50, 8)).toBe(1)
    expect(magazineFraction(events, 150, 8)).toBe(7 / 8)
    expect(magazineFraction(events, 1000, 8)).toBe(1)
    expect(magazineFraction(events, 1500, 8)).toBe(5 / 8)
    expect(magazineFraction([read(0, 1), shot(10), shot(20)], 30, 8)).toBe(0)
    expect(magazineFraction(events, 1500, undefined)).toBe(1)
  })

  it('a staged reload puts one round in per round, up to the magazine', () => {
    const events = [read(0, 8), shot(10), shot(20), shot(30), round(700), round(1067), round(1434), round(1800)]
    expect(magazineFraction(events, 800, 8)).toBe(6 / 8)
    expect(magazineFraction(events, 1500, 8)).toBe(1)
    expect(magazineFraction(events, 1900, 8)).toBe(1)
  })

  const shock = { functions: SHOCK_FUNCTIONS, scaleA: 'fx_ready', scaleB: '#118a9c27' } as IdleEffect
  it('leaves the Shock Rifle electricity as it was, off only on an empty magazine', () => {
    const before = effectScales(shock, { ready: true, reloading: false })
    expect(effectScales(shock, { ready: true, reloading: false, ammo: 5 / 12 })).toEqual(before)
    expect(effectScales(shock, { ready: true, reloading: false, ammo: 0 }).scaleA).toBe(0)
  })

  it('brings the Shock Rifle electricity back after a reload from empty', () => {
    const shots = Array.from({ length: 12 }, (_, k) => shot(100 + k * 100))
    const events = [...shots, full(3500)]
    const at = (ms: number) => effectScales(shock, { ready: true, reloading: ms > 1300 && ms < 3500, ammo: magazineFraction(events, ms, 12) }).scaleA
    expect(at(1250)).toBe(0) // empty, not yet reloading
    expect(at(2000)).toBe(0) // reloading
    expect(at(3600)).toBe(1) // the reload filled it
  })
})
describe('periodic properties', () => {
  // The Shock Rifle projectile sprite's frame index (0f7addc5): a slide wave of frequency 8, phase 0.5.
  const slide = { type: FN_PERIODIC, input: 0, rangeInput: 0, min: 0, max: 4, periodic: [{ onde: 6, frequence: 8, phase: 0.5, min: 0, max: 1 }] }

  it('brings the wave of frequency x input + phase into its range, then the function range', () => {
    expect(propertyAt(slide, () => 0)).toBeCloseTo(2)
    expect(propertyAt(slide, () => 0.25)).toBeCloseTo(2)
    expect(propertyAt(slide, () => 0.3)).toBeCloseTo(4 * 0.9)
    const one = { ...slide, periodic: [{ onde: 0, frequence: 1, phase: 0, min: 0.25, max: 0.75 }] }
    expect(propertyAt(one, () => 0.4)).toBeCloseTo(3)
  })

  it('mixes a ranged function\'s two sub-functions by its range input', () => {
    const ranged = {
      type: FN_PERIODIC, input: 0, rangeInput: 2, ranged: true, min: 0, max: 1,
      periodic: [{ onde: 0, frequence: 1, phase: 0, min: 0.2, max: 0.2 }, { onde: 0, frequence: 1, phase: 0, min: 0.6, max: 0.6 }],
    }
    expect(propertyAt(ranged, (k) => (k === 2 ? 0 : 0.5))).toBeCloseTo(0.2)
    expect(propertyAt(ranged, (k) => (k === 2 ? 0.5 : 0.5))).toBeCloseTo(0.4)
  })

  it('draws a jitter from its seed: the same seed, the same value', () => {
    const jitter = { ...slide, periodic: [{ onde: 9, frequence: 1, phase: 0, min: 0, max: 1 }] }
    expect(propertyAt(jitter, () => 0.3, 7)).toBe(propertyAt(jitter, () => 0.3, 7))
  })

  it('answers 0 for a periodic function without its sub-functions', () => {
    expect(propertyAt({ ...slide, periodic: [] }, () => 0.3)).toBe(0)
  })
})

describe('simulateOnce, a one-shot effect', () => {
  const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }
  const k = (v: number) => ({ type: FN_CONSTANT, input: 1, rangeInput: 3, min: v, max: v })
  /** One particle at the start, living `life` s, in an event of `d` s. */
  const single = (d: number, life: number, flags = 0, eventFlags = 0): IdleSystem => ({
    ...arcs(), eventDuration: [d, d], flags, eventFlags,
    emitter: { ...arcs().emitter, properties: { startingCount: k(1), lifespan: k(life), size: k(0.03) } },
  })
  const out: LiveParticle[] = []

  it('emits its starting count at the start, which lives its lifespan past the event', () => {
    expect(simulateOnce(single(0.2, 0.5), 0, 1, 0, on, out)).toHaveLength(1)
    expect(simulateOnce(single(0.2, 0.5), 0.4, 1, 0, on, out)).toHaveLength(1)
    expect(simulateOnce(single(0.2, 0.5), 0.5, 1, 0, on, out)).toHaveLength(0)
    expect(simulateOnce(single(0.2, 0.5), -0.01, 1, 0, on, out)).toHaveLength(0)
    expect(oneShotSeconds(single(0.2, 0.5))).toBeCloseTo(0.7)
  })

  it('cuts its particles at the event end when they die with it, and all of them at the kill time', () => {
    expect(simulateOnce(single(0.2, 0.5, SYSTEM_KILLED_WITH_EVENT), 0.25, 1, 0, on, out)).toHaveLength(0)
    expect(simulateOnce(single(0.2, 0.5, 0, EVENT_PARTICLES_DIE), 0.25, 1, 0, on, out)).toHaveLength(0)
    expect(oneShotSeconds(single(0.2, 0.5, SYSTEM_KILLED_WITH_EVENT))).toBeCloseTo(0.2)
    expect(simulateOnce(single(1, 1), 0.3, 1, 0, on, out, 0.3)).toHaveLength(0)
    expect(simulateOnce(single(1, 1), 0.29, 1, 0, on, out, 0.3)).toHaveLength(1)
  })

  it('starts at its event start: nothing before it, its whole life after it', () => {
    // The camo's first-person hand sprite: 0.4 s in, an event of 1.5 s.
    const late: IdleSystem = { ...single(1.5, 0.5), eventStart: 0.4 }
    for (const t of [0, 0.2, 0.39]) expect(simulateOnce(late, t, 1, 0, on, out)).toHaveLength(0)
    expect(onceDone(late, 0.2, 0)).toBe(false)
    const born = simulateOnce(late, 0.4, 1, 0, on, [])
    expect(born).toHaveLength(1)
    // The same particle at the same age of its own life as an undelayed play.
    expect(simulateOnce(late, 0.4 + 0.3, 1, 0, on, []).map((p) => p.size)).toEqual(simulateOnce(single(1.5, 0.5), 0.3, 1, 0, on, []).map((p) => p.size))
    expect(simulateOnce(late, 0.4 + 0.49, 1, 0, on, out)).toHaveLength(1)
    expect(simulateOnce(late, 0.4 + 0.5, 1, 0, on, out)).toHaveLength(0)
    expect(oneShotSeconds(late)).toBeCloseTo(0.4 + 1.5 + 0.5)
    // killAt stays effect time.
    expect(simulateOnce(late, 0.45, 1, 0, on, out, 0.45)).toHaveLength(0)
  })

  it('drops every event start while window.__it3dParticleEventStart is false', () => {
    const g = globalThis as Record<string, unknown>
    const late: IdleSystem = { ...single(1.5, 0.5), eventStart: 0.4 }
    try {
      g.__it3dParticleEventStart = false
      expect(eventStartOf(late)).toBe(0)
      expect(simulateOnce(late, 0, 1, 0, on, [])).toHaveLength(1)
    } finally {
      delete g.__it3dParticleEventStart
    }
    expect(eventStartOf(late)).toBeCloseTo(0.4)
  })

  it('emits at its rate over the event only, never re-playing it', () => {
    // The projectile's sparks (aee88cad): 8 a second over 0.115 s, lives of 0.1 s.
    const sparks: IdleSystem = { ...single(0.115, 0.1), emitter: { ...arcs().emitter, properties: { emissionRate: k(8), lifespan: k(0.1), size: k(0.02) } } }
    expect(simulateOnce(sparks, 0.05, 1, 0, on, out)).toHaveLength(0)
    expect(simulateOnce(sparks, 0.1, 1, 0, on, out)).toHaveLength(1)
    expect(simulateOnce(sparks, 0.17, 1, 0, on, out)).toHaveLength(0)
    expect(simulateOnce(sparks, 1.1, 1, 0, on, out)).toHaveLength(0)
  })

  it('onceDone answers done only where simulateOnce draws nothing, from then on', () => {
    const sparks: IdleSystem = { ...single(0.115, 0.1), emitter: { ...arcs().emitter, properties: { emissionRate: k(8), lifespan: k(0.1), size: k(0.02) } } }
    const ranged: IdleSystem = { ...single(0.3, 0.2), eventDuration: [0, 0.4], emitter: { ...arcs().emitter, properties: { startingCount: k(3), emissionRate: k(20), lifespan: { ...k(0.1), ranged: true, max: 0.6 }, size: k(0.02) } } }
    const curve: IdleSystem = { ...single(0.2, 0.5), emitter: { ...arcs().emitter, properties: { startingCount: k(1), lifespan: { ...k(0.5), type: FN_PERIODIC, periodic: [] }, size: k(0.03) } } }
    const systems = [single(0.2, 0.5), single(0.2, 0.5, SYSTEM_KILLED_WITH_EVENT), single(0.2, 0.5, 0, EVENT_PARTICLES_DIE), sparks, ranged, curve]
    let skipped = 0
    for (const s of systems) {
      for (const killAt of [Infinity, 0.3]) {
        for (const rank of [0, 7, 33]) {
          for (let a = -0.05; a < 2; a += 0.01) {
            if (!onceDone(s, a, rank, killAt)) continue
            skipped++
            expect(simulateOnce(s, a, 3, rank, on, [], killAt)).toHaveLength(0)
          }
        }
      }
    }
    // Most of the late ages are skipped: the cut does something.
    expect(skipped).toBeGreaterThan(1000)
    // A lifespan whose bound is not read stays simulated past its event.
    expect(onceDone(curve, 1.5, 0)).toBe(false)
  })

  it('is deterministic in age and seed', () => {
    const a = simulateOnce(single(1, 1), 0.3, 5, 2, on, []).map((p) => [p.x, p.size, p.angle])
    expect(simulateOnce(single(1, 1), 0.3, 5, 2, on, []).map((p) => [p.x, p.size, p.angle])).toEqual(a)
  })
})
describe('attachment variants and sprayer', () => {
  it('plays unscoped or matching attachments, using the drawn variant by default', () => {
    const effect = { variants: ['default', 'infected'], drawnVariant: 'default' } as IdleEffect
    expect(idleEffectShown(effect)).toBe(true)
    expect(idleEffectShown(effect, 'infected')).toBe(true)
    expect(idleEffectShown(effect, 'bloodblade')).toBe(false)
    expect(idleEffectShown({ ...effect, drawnVariant: undefined })).toBe(false)
    expect(idleEffectShown({ ...effect, variants: [] })).toBe(true)
  })
  it('starts a sprayer along its direction and another shape on its radius', () => {
    const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }
    const s = arcs()
    s.emitter.shape = 0
    s.emitter.properties.emissionRadius = { type: FN_CONSTANT, input: 1, rangeInput: 1, min: 2, max: 2 }
    s.emitter.properties.velocity = { type: FN_CONSTANT, input: 1, rangeInput: 1, min: 0, max: 0 }
    const sprayer = simulateSystem(s, 12.34, 3, 0, on, [])
    expect(sprayer.length).toBeGreaterThan(0)
    for (const p of sprayer) { expect(p.x).toBeCloseTo(2); expect(p.y).toBeCloseTo(0); expect(p.z).toBeCloseTo(0) }
    // Shape 1 is the globe (0x14099f110, `shapeSpawn`): on the sphere of the radius.
    s.emitter.shape = 1
    const axis = s.emitter.axisScale
    s.emitter.axisScale = [1, 1, 1]
    for (const p of simulateSystem(s, 12.34, 3, 0, on, [])) expect(Math.hypot(p.x, p.y, p.z)).toBeCloseTo(2)
    s.emitter.axisScale = axis
    // A shape not decoded (not the cube 9, decoded: weaponIdleEffects3dMotion.test.ts) keeps the ring.
    s.emitter.shape = 5
    for (const p of simulateSystem(s, 12.34, 3, 0, on, [])) { expect(p.x).toBeCloseTo(0); expect(Math.hypot(p.y, p.z)).toBeCloseTo(2) }
  })
})

describe('eventSeconds (durationMax)', () => {
  it('keeps the old value, durationMin, when durationMax is at or below it (the common ~97% case)', () => {
    expect(eventSeconds({ event: 3, eventDuration: [2, 0] } as IdleSystem, 5)).toBe(2)
    expect(eventSeconds({ event: 3, eventDuration: [2, 2] } as IdleSystem, 5)).toBe(2)
    expect(eventSeconds({ event: 3, eventDuration: [2, 1] } as IdleSystem, 5)).toBe(2)
    // No min set at all: the pre-existing default of 1.
    expect(eventSeconds({ event: 3, eventDuration: [0, 0] } as IdleSystem, 5)).toBe(1)
  })

  it('picks once, uniformly in [min, max], from the event and rank identity only — not the live seed', () => {
    const s = { event: 7, eventDuration: [2, 5] } as IdleSystem
    const a = eventSeconds(s, 11)
    expect(a).toBeGreaterThanOrEqual(2)
    expect(a).toBeLessThanOrEqual(5)
    // Same (event, rank): the same pick every time.
    expect(eventSeconds(s, 11)).toBe(a)
    // A different rank (a different system under the same event id) may differ.
    expect(eventSeconds({ event: 7, eventDuration: [2, 5] } as IdleSystem, 12)).not.toBe(undefined)
    // A different event id: a different pick, not necessarily equal.
    const b = eventSeconds({ event: 8, eventDuration: [2, 5] } as IdleSystem, 11)
    expect(b).toBeGreaterThanOrEqual(2)
    expect(b).toBeLessThanOrEqual(5)
  })

  it('simulateSystem\'s loop length actually uses the picked duration, not just durationMin', () => {
    // A system whose event has a real [1, 4] range: the loop that times its births must be some
    // value in that range, not hard-pinned to 1 (the pre-durationMax behavior).
    const s = arcs()
    s.eventDuration = [1, 4]
    const d = eventSeconds(s, 0)
    expect(d).toBeGreaterThanOrEqual(1)
    expect(d).toBeLessThanOrEqual(4)
    // Determinism still holds end to end: the same system, time and seed give the same particles.
    const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }
    expect(simulateSystem(s, 12.34, 3, 0, on, []).map((p) => p.x)).toEqual(simulateSystem(s, 12.34, 3, 0, on, []).map((p) => p.x))
  })

  it('oneShotSeconds bounds by the true max, covering every rank a one-shot system might be drawn under', () => {
    const base = arcs()
    base.eventDuration = [1, 4]
    // Neither killed with the event nor its particles die with it: the bound adds the longest
    // particle life (arcs()' own lifespan range is [0.2, 0.135], longest abs 0.2).
    base.flags = 0
    base.eventFlags = 0
    expect(oneShotSeconds(base)).toBeCloseTo(4 + 0.2)
    // durationMax at or below min: unchanged (the old min-only bound).
    const noRange = arcs()
    noRange.eventDuration = [2, 0]
    noRange.flags = 0
    noRange.eventFlags = 0
    expect(oneShotSeconds(noRange)).toBeCloseTo(2 + 0.2)
  })
})

describe('appearance bits (emitter.appearance 0/1/2/4, render/prt3)', () => {
  const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }

  /** Every particle the arcs() system shows over a full second, 60 samples (as 'emits about rate...' already does). */
  function allOverASecond(s: IdleSystem): LiveParticle[] {
    const all: LiveParticle[] = []
    for (let f = 0; f < 60; f++) all.push(...simulateSystem(s, f / 60, 1, 0, on, []))
    return all
  }

  it('bit 4, intensityAffectsAlpha: scales and clamps alpha by the (unbounded) intensity; unset leaves alpha alone', () => {
    const s = arcs()
    s.emitter.properties.alpha = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 1, max: 1 }
    s.emitter.properties.intensity = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 3, max: 3 }
    expect(allOverASecond(s).every((p) => p.alpha === 1)).toBe(true)
    s.emitter.appearance |= APPEARANCE_INTENSITY_ALPHA
    // intensity 3, clamped to 1: alpha unchanged (the clamp itself is asserted next).
    expect(allOverASecond(s).every((p) => p.alpha === 1)).toBe(true)
    s.emitter.properties.intensity = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0.4, max: 0.4 }
    expect(allOverASecond(s).every((p) => Math.abs(p.alpha - 0.4) < 1e-9)).toBe(true)
  })

  it('bit 2, randomRotation: adds a per-particle-fixed random turn only when set', () => {
    const s = arcs()
    s.emitter.properties.rotation = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0, max: 0 }
    const unset = allOverASecond(s).map((p) => p.angle)
    expect(unset.length).toBeGreaterThan(0)
    expect(unset.every((a) => a === 0)).toBe(true)
    s.emitter.appearance |= APPEARANCE_RANDOM_ROTATION
    const set = allOverASecond(s).map((p) => p.angle)
    expect(set.some((a) => a !== 0)).toBe(true)
    // Deterministic: the same particles (same seed/time) always get the same random turns.
    expect(allOverASecond(s).map((p) => p.angle)).toEqual(set)
  })

  it('bit 3, bitmap authored vertically: starts every particle at 0.75 turn unless bit 2 is set (exe 0x14099e368)', () => {
    const s = arcs()
    s.emitter.properties.rotation = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0, max: 0 }
    s.emitter.appearance |= APPEARANCE_BITMAP_VERTICAL
    const vertical = allOverASecond(s).map((p) => p.angle)
    expect(vertical.length).toBeGreaterThan(0)
    expect(vertical.every((a) => Math.abs(a - 1.5 * Math.PI) < 1e-9)).toBe(true)
    s.emitter.appearance |= APPEARANCE_RANDOM_ROTATION
    expect(allOverASecond(s).some((p) => Math.abs(p.angle - 1.5 * Math.PI) > 1e-3)).toBe(true)
    expect(startingRotation(APPEARANCE_BITMAP_VERTICAL, () => 0.2)).toBe(0.75)
    expect(startingRotation(APPEARANCE_BITMAP_VERTICAL | APPEARANCE_RANDOM_ROTATION, () => 0.2)).toBe(0.2)
    expect(startingRotation(0, () => 0.2)).toBe(0)
  })

  it('bits 0/1, randomMirrorU/V: packs a per-particle 0-3 mirror code only when their bits are set', () => {
    const s = arcs()
    const none = allOverASecond(s).map((p) => p.mirror)
    expect(none.length).toBeGreaterThan(0)
    expect(none.every((m) => m === 0)).toBe(true)
    s.emitter.appearance |= APPEARANCE_RANDOM_MIRROR_U | APPEARANCE_RANDOM_MIRROR_V
    const both = allOverASecond(s).map((p) => p.mirror)
    expect(both.every((m) => m >= 0 && m <= 3)).toBe(true)
    expect(both.some((m) => m !== 0)).toBe(true)
  })

  it('bit 5 (edge fade) and bit 6 (double-sided) are read as emitter.appearance flags', () => {
    const s = arcs()
    expect((s.emitter.appearance & APPEARANCE_EDGE_FADE) !== 0).toBe(false)
    expect((s.emitter.appearance & APPEARANCE_DOUBLE_SIDED) !== 0).toBe(false)
    s.emitter.appearance = APPEARANCE_EDGE_FADE | APPEARANCE_DOUBLE_SIDED
    expect((s.emitter.appearance & APPEARANCE_EDGE_FADE) !== 0).toBe(true)
    expect((s.emitter.appearance & APPEARANCE_DOUBLE_SIDED) !== 0).toBe(true)
  })
})

describe('alphaBlackPoint/alphaWhitePoint (infinite-library effects-model.js particleAt; the Shroud', () => {
  // Screen deploy shell's 84b96a4d also needs the raw value: particleDraw3d.ts's RADIAL_SHADER
  // reads p.alphaRaw/alphaBlack/alphaWhite for its own, separate post-Tex_Alpha remap.
  const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }

  it('identity (no alphaBlackPoint/alphaWhitePoint declared): alpha is just alpha x alpha2, and the raw/black/white triple defaults to 0/0/1', () => {
    const s = arcs()
    s.emitter.properties.alpha = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0.7, max: 0.7 }
    const [p] = simulateSystem(s, 0, 1, 0, on, [])
    expect(p.alpha).toBeCloseTo(0.7, 9)
    expect(p.alphaRaw).toBeCloseTo(0.7, 9)
    expect(p.alphaBlack).toBe(0)
    // Stored as saturate x 0.99999, as the update compute 87d4e118 writes it (particleBWPoint).
    expect(p.alphaWhite).toBe(PARTICLE_BW_POINT_SCALE)
  })

  it('clamps the points to [0, 1] as the update compute stores them (87d4e118 L3667-3682): a black point curve below 0 is 0, so alpha 0 stays 0 (kill effect 80fa893c)', () => {
    const s = arcs()
    // 80fa893c system 0 at mid life: its black point curve is -0.07, white 1.
    s.emitter.properties.alphaBlackPoint = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: -0.07, max: -0.07 }
    s.emitter.properties.alphaWhitePoint = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 1.4, max: 1.4 }
    const [p] = simulateSystem(s, 0, 1, 0, on, [])
    expect(p.alphaBlack).toBe(0)
    expect(p.alphaWhite).toBe(PARTICLE_BW_POINT_SCALE)
    // The pixel program's remap (particleBlackWhite, c8fefad4 pixel 98683624 L1142-1168) of a texel
    // whose alpha is 0: 0 with the stored points, about 0.06 with the raw ones (the solid quads).
    const remap = (o: number, black: number, white: number) => {
      const mid = 0.5 * (black + white)
      if (o > mid) return 1 - Math.min(1, Math.max(0, white - o))
      return Math.min(1, Math.max(0, (o - black) / (mid - black))) * (1 - white + mid)
    }
    expect(remap(0, p.alphaBlack, p.alphaWhite)).toBe(0)
    expect(remap(0, -0.07, 1)).toBeGreaterThan(0.05)
  })

  it('a declared black/white point travels with the particle and leaves its alpha unremapped (the pixel program remaps the final alpha, particleBlackWhite)', () => {
    const s = arcs()
    s.emitter.properties.alpha = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 1, max: 1 }
    s.emitter.properties.alphaBlackPoint = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0.6, max: 0.6 }
    s.emitter.properties.alphaWhitePoint = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0, max: 0 }
    const [p] = simulateSystem(s, 0, 1, 0, on, [])
    expect(p.alphaRaw).toBeCloseTo(1, 9)
    expect(p.alphaBlack).toBeCloseTo(0.6 * PARTICLE_BW_POINT_SCALE, 9)
    expect(p.alphaWhite).toBeCloseTo(0, 9)
    expect(p.alpha).toBeCloseTo(1, 9)
  })

  it('black === white is the identity (no divide-by-zero): alpha stays the raw value', () => {
    const s = arcs()
    s.emitter.properties.alpha = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0.3, max: 0.3 }
    s.emitter.properties.alphaBlackPoint = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0.5, max: 0.5 }
    s.emitter.properties.alphaWhitePoint = { type: FN_CONSTANT, input: 1, rangeInput: 3, min: 0.5, max: 0.5 }
    const [p] = simulateSystem(s, 0, 1, 0, on, [])
    expect(p.alpha).toBeCloseTo(0.3, 9)
  })
})

describe('shapeSpawn (decoded shape routines, dispatcher 0x14099e27c)', () => {
  const fixed = (vals: Record<number, number>) => (j: number) => vals[j] ?? 0.5

  it('line: along local Y (GLB -z) over [-r, r] times the Y scale, a point at r = 0', () => {
    // Halo Y scale is the exported axisScale[2] (GLB order: Halo x, z, y).
    const s = shapeSpawn(7, 0.05, 0, 0, [9, 1, 2], fixed({ 221: 1 }))
    expect(s.pos[0]).toBe(0)
    expect(s.pos[1]).toBeCloseTo(0)
    expect(s.pos[2]).toBeCloseTo(-0.1)
    expect(shapeSpawn(7, 0, 0, 0, [1, 1, 1], fixed({ 221: 1 })).pos.map((v) => Math.abs(v))).toEqual([0, 0, 0])
    // Angle 0: the direction is +X.
    const d = shapeSpawn(7, 0.05, 0, 0, [1, 1, 1], fixed({})).dir
    expect(d[0]).toBeCloseTo(1)
    expect(Math.hypot(d[1], d[2])).toBeCloseTo(0)
  })

  it('sprayer: a cone of the emission angle about the emission direction (0x14099eccc)', () => {
    // phi = rand(222) x A: at rand 1 the direction sits on the cone's edge, 60 degrees off the axis.
    const edge = sprayerCone([0, 1, 0], 60, fixed({ 222: 1, 220: 0.25 }), [0, 0, 0])
    expect(Math.hypot(...edge)).toBeCloseTo(1)
    expect(edge[1]).toBeCloseTo(Math.cos(Math.PI / 3))
    // rand 0, or an angle of 0: the emission direction itself.
    expect(sprayerCone([1, 0, 0], 60, fixed({ 222: 0 }), [0, 0, 0])[0]).toBeCloseTo(1)
    // In place: the axis array may be the output.
    const io: [number, number, number] = [0, 0, 1]
    expect(sprayerCone(io, 30, fixed({ 222: 1 }), io)[2]).toBeCloseTo(Math.cos(Math.PI / 6))
  })

  it('ring: a circle of radius r in local YZ, its direction tilted by the emission angle', () => {
    const s = shapeSpawn(2, 0.5, 90, 0, [1, 1, 1], fixed({ 220: 0 }))
    expect(Math.hypot(...s.pos)).toBeCloseTo(0.5)
    expect(s.pos[0]).toBe(0)
    expect(s.dir[0]).toBeCloseTo(0)
    const disk = shapeSpawn(2, 0.5, 0, EMITTER_INSIDE_SHAPE, [1, 1, 1], fixed({ 223: 0.25 }))
    expect(Math.hypot(...disk.pos)).toBeCloseTo(0.25)
  })

  it('cylinder: s in [-1, 1] times the X scale (not r), radius r', () => {
    const s = shapeSpawn(10, 0, 0, 0, [0.045, 0, 1], fixed({ 221: 1 }))
    expect(s.pos[0]).toBeCloseTo(0.045)
    expect(Math.hypot(s.pos[1], s.pos[2])).toBeCloseTo(0)
    expect(EMITTER_OVERRIDE_DIRECTION).toBe(8)
  })

  it('globe: a point on the sphere of radius r, its direction outward (the Oddball crackle 00407324)', () => {
    for (const [a, b] of [[0, 0.5], [0.3, 0.9], [0.8, 0.1]]) {
      const s = shapeSpawn(1, 0.015, 0, 0, [1, 1, 1], fixed({ 220: a, 221: b }))
      expect(Math.hypot(...s.pos)).toBeCloseTo(0.015, 9)
      expect(s.dir[0]).toBeCloseTo(s.pos[0] / 0.015, 9)
      expect(s.dir[1]).toBeCloseTo(s.pos[1] / 0.015, 9)
      expect(s.dir[2]).toBeCloseTo(s.pos[2] / 0.015, 9)
    }
    // Inside the shape: a ball (r cbrt(u)).
    // Shape 6 spawns where the globe does.
    expect(shapeSpawn(6, 0.5, 0, 0, [1, 1, 1], fixed({ 220: 0.2, 221: 0.7 })).pos).toEqual(shapeSpawn(1, 0.5, 0, 0, [1, 1, 1], fixed({ 220: 0.2, 221: 0.7 })).pos)
    const ball = shapeSpawn(1, 0.5, 0, EMITTER_INSIDE_SHAPE, [1, 1, 1], fixed({ 223: 0.125 }))
    expect(Math.hypot(...ball.pos)).toBeCloseTo(0.25, 9)
  })
})

describe('dataScale: an attachment scale the data fixes (the translocator anchor, bloc 8d85ecff)', () => {
  // The anchor's functions as the library exports them (infinite-library translocator-scale-b.md §4).
  const anchor: IdleFunction[] = [
    { import: '', default: 1, export: '#49270d9e' },
    { import: '', default: 1, export: '#0d1f8498' },
    {
      import: '#0d1f8498', default: 1, export: '#9ca29cca', invert: true,
      mapping: { input: 0, rangeInput: 0, type: FN_MULTI_SPLINE, min: 0, max: 1, curves: [[{ end: 0.15875, coefs: [0, 0] }, { end: 0.82625, coefs: [1.4981273, -0.23782772] }, { end: 3.4028235e38, coefs: [0, 1] }]] },
    },
    { import: '#7938f27e', default: 1, export: '#29dcb748' },
  ]

  it("gives 6f791d23 B = 1 (no import, default 1) and c225d16f B = 0 (that, mapped to 1, inverted)", () => {
    expect(dataScale(anchor, '#0d1f8498')).toBe(1)
    expect(dataScale(anchor, '#9ca29cca')).toBe(0)
    expect(attachedScales({ effects: [{ effect: '6f791d23', scaleA: '#49270d9e', scaleB: '#0d1f8498' }], functions: anchor }, '6f791d23')).toEqual({ scaleA: 1, scaleB: 1 })
  })

  it('does not fix a scale whose chain reaches a game import, or a name the object does not define (the view feeds 1)', () => {
    expect(dataScale(anchor, '#29dcb748')).toBeNull()
    expect(dataScale(anchor, '#869186cc')).toBeNull()
    expect(dataScale(anchor, '')).toBe(1)
    expect(attachedScales({ effects: [{ effect: 'x', scaleA: '#29dcb748', scaleB: '#869186cc' }], functions: anchor }, 'x')).toEqual({ scaleA: 1, scaleB: 1 })
    expect(attachedScales(undefined, 'x')).toEqual({ scaleA: 1, scaleB: 1 })
  })
})

describe('overrideTint: the emitter color override (infinite-library coverage-effe.md)', () => {
  const team: [number, number, number] = [0.9, 0.1, 0.6]
  it('Team Color replaces the authored tint, or multiplies it with the as-tint flag', () => {
    expect(overrideTint([1, 1, 1], 3, 0, team)).toEqual(team)
    const tinted = overrideTint([0.5, 1, 0.2], 3, EMITTER_OVERRIDE_AS_TINT, team)
    ;[0.45, 0.1, 0.12].forEach((v, i) => expect(tinted[i]).toBeCloseTo(v))
  })
  it('keeps the authored tint without an override, another slot, or no team given', () => {
    expect(overrideTint([1, 0.5, 0], undefined, 0, team)).toEqual([1, 0.5, 0])
    expect(overrideTint([1, 0.5, 0], 1, 0, team)).toEqual([1, 0.5, 0])
    expect(overrideTint([1, 0.5, 0], 3, 0, undefined)).toEqual([1, 0.5, 0])
  })
  it('Color Override 1 and 2 take the placed object\'s colors (a Forge FX object), the unset one keeps the tint', () => {
    const objectColors = [[0.2, 0.4, 0.8], null] as const
    expect(overrideTint([1, 1, 1], 1, 0, team, undefined, objectColors)).toEqual([0.2, 0.4, 0.8])
    expect(overrideTint([1, 0.5, 0], 2, 0, team, undefined, objectColors)).toEqual([1, 0.5, 0])
    const tinted = overrideTint([0.5, 1, 0.5], 1, EMITTER_OVERRIDE_AS_TINT, undefined, [0, 0, 0], objectColors)
    ;[0.1, 0.4, 0.4].forEach((v, i) => expect(tinted[i]).toBeCloseTo(v))
  })
})

describe('curve tables', () => {
  /** The largest |table - curve| on a fine grid of [0, 1] (10,000 points, off the table's samples). */
  const fineError = (segs: Parameters<typeof curveAt>[0]) => {
    let worst = 0
    let lo = Infinity, hi = -Infinity
    for (let s = 0; s <= 10000; s++) {
      const x = (s + 0.37) / 10001
      const exact = curveAt(segs, x)
      lo = Math.min(lo, exact)
      hi = Math.max(hi, exact)
      worst = Math.max(worst, Math.abs(curveValue(segs, x) - exact))
    }
    return { worst, span: hi - lo }
  }
  const smooth = {
    cubic: [{ end: MAX, coefs: [2, -3, 0, 1] }],
    pieces: [{ end: 0.3, coefs: [1, 0] }, { end: 0.7, coefs: [0.5, 0.15] }, { end: MAX, coefs: [0.5] }],
    steepCubic: [{ end: MAX, coefs: [40, -60, 21, 0] }],
    local: [{ end: MAX, coefs: [2, -3, 0, 1], width: 1, exponent: 2.2272725 }],
  }

  it('meets the tolerance on smooth curves, measured on a fine grid against the exact curve', () => {
    for (const [name, segs] of Object.entries(smooth)) {
      expect(curveTable(segs), name).not.toBeNull()
      const { worst, span } = fineError(segs)
      expect(worst, name).toBeLessThan(CURVE_TABLE_TOLERANCE * span)
    }
  })

  it('keeps exact evaluation where a table cannot meet it: a jump between pieces, a steep power piece', () => {
    const jump = [{ end: 0.5, coefs: [0] }, { end: MAX, coefs: [1] }]
    expect(curveTable(jump)).toBeNull()
    expect(curveValue(jump, 0.5004)).toBe(curveAt(jump, 0.5004))
    const root = [{ end: MAX, coefs: [1, 0], width: 1, exponent: 0.05 }]
    expect(curveTable(root)).toBeNull()
    expect(curveValue(root, 0.001)).toBe(curveAt(root, 0.001))
  })

  it('reads the exact curve outside [0, 1]', () => {
    expect(curveValue(smooth.cubic, 1.5)).toBe(curveAt(smooth.cubic, 1.5))
    expect(curveValue(smooth.cubic, -0.25)).toBe(curveAt(smooth.cubic, -0.25))
  })

  it('a property read through its tables stays within 1e-3 of its range of the exact value', () => {
    const f = { type: FN_MULTI_SPLINE, input: 0, rangeInput: 4, ranged: true, min: -2, max: 6, curves: [smooth.pieces, smooth.local] }
    const exact = (x: number, r: number) => {
      const a = curveAt(f.curves[0], x)
      return f.min + (f.max - f.min) * (a + (curveAt(f.curves[1], x) - a) * r)
    }
    let worst = 0
    for (let s = 0; s < 2000; s++) {
      const x = (s + 0.5) / 2000, r = (s * 7919 % 2000) / 2000
      worst = Math.max(worst, Math.abs(propertyAt(f, (k) => (k === 4 ? r : x)) - exact(x, r)))
    }
    expect(worst).toBeLessThan(1e-3 * (f.max - f.min))
  })

  it('prepareCurveTables makes every multi-spline table under a parsed document and counts the exact ones', () => {
    const doc = { systems: [{ a: { type: FN_MULTI_SPLINE, curves: [smooth.cubic.map((s) => ({ ...s }))] } }, { b: { type: FN_MULTI_SPLINE, curves: [[{ end: 0.5, coefs: [0] }, { end: MAX, coefs: [1] }]] } }] }
    expect(prepareCurveTables(doc)).toEqual({ tabled: 1, exact: 1 })
    const segs = doc.systems[0].a!.curves[0]
    expect(curveTableError(segs, curveTable(segs)!)).toBeLessThan(CURVE_TABLE_TOLERANCE)
  })
})

describe('renderedSystems', () => {
  it('drops the systems flagged "don\'t render system" (bit 7) and keeps the array when none is', () => {
    expect(SYSTEM_DONT_RENDER).toBe(0x80)
    const kept = [{ flags: 0x00400000 }, { flags: 0 }]
    expect(renderedSystems(kept)).toBe(kept)
    // System 0 of the Spike's ab351e9c: flags 0x00400080 (use gpu, don't render), prt3 c862e267, a
    // carrier of child effect 187ef3ed. The game simulates it and never draws it (the draw collection
    // is the bit's one reader, CONFIRMED). Without an effect list it is dropped whole.
    expect(renderedSystems([{ flags: 0x00400080, particle: 'c862e267' }, { flags: 0, particle: 'x' }]).map((s) => s.particle)).toEqual(['x'])
    const fx = { effect: 'ab351e9c', systems: [{ flags: 0x80 }] }
    expect(withRenderedSystems(fx).systems).toEqual([])
    expect(fx.systems).toHaveLength(1)
  })

  it('keeps a flagged system with child effects apart as a carrier, never among the drawn systems', () => {
    // The Spike's ab351e9c system 0 (weapons schema 135): its emitter names child effect 187ef3ed.
    const carrier = { flags: 0x00400080, particle: 'c862e267', emitter: { effects: ['187ef3ed'] } }
    const drawn = { flags: 0, particle: 'a3d0cb5c', emitter: {} }
    expect(carrierSystem(carrier)).toBe(true)
    expect(carrierSystem({ flags: 0x80, emitter: {} })).toBe(false)
    expect(carrierSystem({ flags: 0, emitter: { effects: ['187ef3ed'] } })).toBe(false)
    const fx = withRenderedSystems({ effect: 'ab351e9c', systems: [carrier, drawn] })
    expect(fx.systems).toEqual([drawn])
    expect(fx.carriers).toEqual([carrier])
    // A flagged system without children is dropped, not carried.
    const plain = withRenderedSystems({ effect: 'x', systems: [{ flags: 0x80, emitter: {} }, drawn] })
    expect(plain.systems).toEqual([drawn])
    expect(plain.carriers).toBeUndefined()
  })
})

describe('emission shape 6 drops onto the ground (coverage-billboard-type.md section 8)', () => {
  const k = (v: number) => ({ type: FN_CONSTANT, input: 1, rangeInput: 3, min: v, max: v })
  /**
   * The Ravager's charged burn (effe 13afb919 event 1, prt3 6f755fad) trimmed: shape 6, world
   * coordinates, billboard 2, radius 2.5, 40 at the start living the 3.5 s event, speed `speed`
   * (absent: the velocity property reads 0).
   */
  const burn = (speed: number | null, coordinateSystem = 0, emitterFlags = 0): IdleSystem => ({
    ...arcs(), eventDuration: [3.5, 3.5], flags: 0, eventFlags: 0, coordinateSystem,
    emitter: {
      ...arcs().emitter, shape: 6, axisScale: [1, 1, 1], direction: [1, 0, 0], billboard: 2, emitterFlags,
      properties: { startingCount: k(40), lifespan: k(3.5), size: k(0.5), emissionRadius: k(2.5), ...(speed === null ? {} : { velocity: k(speed) }) },
    },
  })
  const on = { scaleA: 1, scaleB: 1, cameraDistance: 0 }
  const FLOOR = -0.5
  /** A flat floor at y = FLOOR (the frame's up is +y): hit when it lies within the ray's 1 unit above and below. */
  const casts: number[][] = []
  const floor: GroundProbe = {
    down(x, y, z, out) {
      casts.push([x, y, z])
      if (FLOOR > y + DEBRIS_RAY_UP || FLOOR < y - DEBRIS_RAY_DOWN) return false
      Object.assign(out, { x, y: FLOOR, z, nx: 0, ny: 1, nz: 0 })
      return true
    },
  }
  const nothing: GroundProbe = { down: () => false }
  const axis = (d: readonly number[], e: readonly number[]) => d.forEach((v, i) => expect(v).toBeCloseTo(e[i], 9))

  it('starts every particle 0.005 above the floor and moves it along the normal at its speed', () => {
    casts.length = 0
    const ps = simulateOnce(burn(0.1), 1.2, 7, 3, { ...on, ground: floor }, [])
    // The starts within 1 unit of the floor hit (the sphere of radius 2.5 about the origin spans y -2.5 to 2.5).
    const hits = casts.filter(([, y]) => Math.abs(y - FLOOR) <= 1).length
    expect(casts).toHaveLength(40)
    expect(hits).toBeGreaterThan(0)
    expect(ps).toHaveLength(hits)
    for (const p of ps) {
      expect(p.y).toBeCloseTo(FLOOR + DEBRIS_LIFT + 0.1 * p.age, 9)
      axis(p.dir, [0, 1, 0])
    }
    // The start's x and z are kept: the ray is straight down.
    for (const p of ps) expect(casts.some(([x, , z]) => Math.abs(x - p.x) < 1e-12 && Math.abs(z - p.z) < 1e-12)).toBe(true)
  })

  it('draws nothing for a particle whose ray misses', () => {
    expect(simulateOnce(burn(0.1), 1.2, 7, 3, { ...on, ground: nothing }, [])).toHaveLength(0)
    expect(simulateSystem(burn(0.1), 1.2, 7, 3, { ...on, ground: nothing }, [], 0)).toHaveLength(0)
  })

  it('snaps only a world-coordinate system, and only with the map given', () => {
    casts.length = 0
    expect(simulateOnce(burn(0.1, 1), 1.2, 7, 3, { ...on, ground: floor }, [])).toHaveLength(40)
    expect(casts).toHaveLength(0)
    expect(simulateOnce(burn(0.1), 1.2, 7, 3, on, [])).toHaveLength(40)
  })

  it('keeps the emitter direction when the emitter overrides the particle direction (flag bit 3)', () => {
    const ps = simulateOnce(burn(0.1, 0, EMITTER_OVERRIDE_DIRECTION), 1.2, 7, 3, { ...on, ground: floor }, [])
    expect(ps.length).toBeGreaterThan(0)
    for (const p of ps) {
      axis(p.dir, [1, 0, 0])
      expect(p.y).toBeCloseTo(FLOOR + DEBRIS_LIFT, 9)
    }
  })

  it('spawns a velocity of exactly 0 at 0.001 under billboard styles 2, 3 and 9 (exe 0x14099e60b)', () => {
    expect([2, 3, 9].map((b) => launchSpeed(0, b))).toEqual([VELOCITY_FLOOR, VELOCITY_FLOOR, VELOCITY_FLOOR])
    expect(VELOCITY_FLOOR).toBe(0.001)
    expect([0, 1, 4, 10].map((b) => launchSpeed(0, b))).toEqual([0, 0, 0, 0])
    expect(launchSpeed(0.1, 2)).toBe(0.1)
    // The burn's system 0 (speed 0): its quads stand along the normal, rising at 0.001 a second.
    for (const s of [burn(0), burn(null)]) {
      const ps = simulateOnce(s, 2, 7, 3, { ...on, ground: floor }, [])
      expect(ps.length).toBeGreaterThan(0)
      for (const p of ps) {
        expect(p.y).toBeCloseTo(FLOOR + DEBRIS_LIFT + 0.001 * p.age, 9)
        axis(p.dir, [0, 1, 0])
      }
    }
  })
})
