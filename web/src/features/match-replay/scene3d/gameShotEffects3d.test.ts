// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Tests: a shot's game effects — the firing effect at every instance of the weapon's markers, the
 * flight effect riding the projectile at its speed and held at the hit for its death delay, the
 * impact effect from the projectile's arrival in the surface's frame; nothing for a weapon the
 * library has no shot for.
 */
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import type { ShotFxEntry } from '../model/shotFx'
import type { ActionContext } from './actionScene3d'
import {
  activateEffectEnd,
  activateFlareKey,
  activateFlareShown,
  burstSpec,
  cameraInput,
  detonatesAirborne,
  parseShieldBody,
  firingDrawn,
  flightDrawn,
  muzzleStandIn,
  frameAlong,
  GameShotEffects,
  genPlayOptions,
  impactAxis,
  LOC_FORWARD,
  LOC_NORMAL,
  LOC_REFLECTION,
  markerTurn,
  nearFadeEnd,
  padItemScales,
  padItemFlareKey,
  padItemPartScales,
  PAD_ITEM_DRAWN_EFFECTS,
  PAD_ITEM_PART_IMPORTS,
  parsePadItems,
  parseShotEffects,
  shotEmitterFrame,
  shotBarrel,
  shotSeconds,
  weaponDetonationsOf,
  type ShotEffect,
  type ShotTable,
  type WeaponShot,
} from './gameShotEffects3d'
import { carriedIds, parseShotEffects as parseShotEffectsCarried } from './gameShotEffects3d'
import { genCameraInput, genProperty, type GeneratorParticles } from './particleGenerators3d'

describe('genPlayOptions', () => {
  // The Plasma grenade's resting sparks (effe e633fce7, efge 7405a301, weapon library): overallInstanceScale
  // on input 6 through function 2, a cubic (type 7) from 1 to 5; far fade end 30.
  const sparks: GeneratorParticles = {
    ints: {}, floats: { farFadeFalloffRange: [20, 30] }, properties: {}, colors: [], textures: {},
    functions: [
      { type: 3, domainMax: 1, rangeMin: 1, rangeMax: 0, flags: 52, exclusionMin: 0.001, exclusionMax: 0.002, coefs: [2, 0, 0, 0, 1, 0, 0, 1] },
      { type: 0, domainMax: 1, rangeMin: 0.1, rangeMax: 1, flags: 52, exclusionMin: 0.001, exclusionMax: 0.002, coefs: [0, 0, 0, 0, 0, 0, 0, 0] },
      { type: 7, domainMax: 3.4028235e38, rangeMin: 1, rangeMax: 5, flags: 52, exclusionMin: 0.001, exclusionMax: 0.002, coefs: [0.66666675, -2.3333335, 2.6666667, 0, 0, 0, 0, 0] },
    ],
  }
  const overall = { input: 6, function: 2 }
  const inputs = (cam: number) => [0, 0, 0, 0, 1, 1, cam, 0]

  it('gives a play the camera\'s distance to its anchor, which input 6 reads', () => {
    const anchor = new THREE.Matrix4().makeTranslation(3, 4, 0)
    const o = genPlayOptions(anchor, new THREE.Vector3(0, 0, 0))
    expect(o.cameraDistance).toBeCloseTo(5)
    // The resting sparks grow with it: their smallest size at the camera, larger 5 units off.
    const near = genProperty(sparks, overall, inputs(0))
    const far = genProperty(sparks, overall, inputs(genCameraInput(sparks, o.cameraDistance!)))
    expect(near).toBeCloseTo(1)
    expect(far).toBeGreaterThan(near)
    expect(genProperty(sparks, overall, inputs(genCameraInput(sparks, 30)))).toBeCloseTo(5, 3)
  })

  it('leaves input 6 at 0 without a camera', () => {
    expect(genPlayOptions(new THREE.Matrix4(), null).cameraDistance).toBeUndefined()
  })
})

describe('weaponDetonationsOf', () => {
  const fx = (effect: string): ShotEffect => ({ effect, cameraRange: [0, 0], deathDelay: 0, systems: [] })
  const shot = (extra: Partial<WeaponShot>): WeaponShot => ({ projectile: 'p', initialVelocity: 12, finalVelocity: 0, maxRange: 175, markers: {}, markerRotations: {}, flight: [], ...extra })
  const t: ShotTable = {
    weapons: {
      // The M41 SPNKr (267e2ad4): no detonation role; its surface entry is the debris and the blast.
      '71ab0a2c': shot({ roles: { 'impact.default': '62830502' }, surface: ['62830502', '61b3e97b'] }),
      // The Cindershot (83314c19): an airborne detonation only, no surface entry.
      '230447b1': shot({ roles: { detonationAirborne: '06a69000' } }),
      old: shot({}),
      // The Ravager: a normal shot's blast, and its charged barrel's burning ground (schema 148).
      ravager: shot({ roles: { detonationAirborne: 'a1041770' }, chargedBarrel: 1, barrels: [{ projectile: '58aee1fa', flight: [], roles: { detonationAirborne: '13afb919', detonationGround: '13afb919' } }] }),
      ravagerOld: shot({ roles: { detonationAirborne: 'a1041770' }, chargedBarrel: 1, barrels: [{ projectile: '58aee1fa', flight: [] }] }),
    },
    effects: { a1041770: fx('a1041770'), '13afb919': fx('13afb919'), '62830502': fx('62830502'), '61b3e97b': fx('61b3e97b'), '06a69000': fx('06a69000') },
    grenades: {},
  }
  it('plays a projectile\'s surface detonation, debris and blast, when it names no detonation role', () => {
    expect(weaponDetonationsOf(t, '71ab0a2c', false).map((e) => e.effect)).toEqual(['62830502', '61b3e97b'])
  })
  it('plays its airborne detonation where it names only that one, and nothing for an older library', () => {
    expect(weaponDetonationsOf(t, '230447b1', false).map((e) => e.effect)).toEqual(['06a69000'])
    expect(weaponDetonationsOf(t, 'old', false)).toEqual([])
  })
  it('plays the charged barrel\'s own detonation for a charged shot, the first barrel\'s in an older library', () => {
    const ids = (key: string, charged: boolean) => [true, false].map((airborne) => weaponDetonationsOf(t, key, airborne, charged).map((e) => e.effect))
    expect(ids('ravager', false)).toEqual([['a1041770'], ['a1041770']])
    expect(ids('ravager', true)).toEqual([['13afb919'], ['13afb919']])
    expect(ids('ravagerOld', true)).toEqual([['a1041770'], ['a1041770']])
  })
})

describe('pad items: the equipment pickup effect on its pad', () => {
  // The Threat Sensor (eqip 72b63d69), as TestPadItemEffectsFromGame reads it: effe 7e955dc0 at
  // fx_root, its scale A override ground_pickup, its scale B the function 0 of import `on`, a
  // constant 0.175 mapping; ground_pickup a function of no import, default 1.
  const raw = {
    '72b63d69': {
      effects: [
        { effect: '7e955dc0', marker: 'c510bc96', scaleA: '#869186cc', scaleB: '#b112b96c', scaleAOverride: '#5810c712' },
        { effect: 'b291bcfe', marker: 'c510bc96', scaleA: '#869186cc', scaleB: '' },
        { marker: 'bad' },
      ],
      functions: [
        { import: '#f51b39c9', default: 1, export: '#b112b96c', mapping: { input: 0, rangeInput: 0, type: FN_CONSTANT, min: 0.175, max: 0.175 } },
        { import: '', default: 1, export: '#5810c712' },
      ],
      markers: { c510bc96: { p: [0.0529, 0, 0], q: [0, 0, 1, 0] } },
    },
    broken: { functions: [] },
  }
  it('keeps the items whose shape holds, and their well-formed effects', () => {
    const items = parsePadItems(raw)
    expect(Object.keys(items)).toEqual(['72b63d69'])
    expect(items['72b63d69'].effects.map((e) => e.effect)).toEqual(['7e955dc0', 'b291bcfe'])
    const t = parseShotEffects({ shot_effects: { weapons: {}, effects: {}, padItems: raw } })
    expect(Object.keys(t?.padItems ?? {})).toEqual(['72b63d69'])
    expect(parseShotEffects({ shot_effects: { weapons: {}, effects: {} } })?.padItems).toBeUndefined()
  })
  it('feeds the pad script\'s values: scale A is ground_pickup (1, brackets off), scale B the item\'s 0.175', () => {
    const item = parsePadItems(raw)['72b63d69']
    const s = padItemScales(item, item.effects[0])
    expect(s.scaleA).toBe(1)
    expect(s.scaleB).toBeCloseTo(0.175, 6)
    // The line's alpha2 is 1 - scale B: 0.825, drawn.
    expect(1 - s.scaleB).toBeCloseTo(0.825, 6)
  })
  it('draws only the reviewed pickup effect, not the items\' cheap light effect', () => {
    expect(PAD_ITEM_DRAWN_EFFECTS.has('7e955dc0')).toBe(true)
    expect(PAD_ITEM_DRAWN_EFFECTS.has('b291bcfe')).toBe(false)
  })
})

describe('pad items: the power-up\'s own lens flare and light', () => {
  // The Active Camo (eqip e7be9f5c), as TestPadItemPowerupGlowFromGame reads it: lens ad46ef83 and
  // gldf edd08e1f at b3f6c033, both scaled by 105e91da = invert(`on` f51b39c9), default 0.
  const curve = (v: number, color?: [number, number, number]) => ({ min: v, max: v, ...(color ? { color } : {}) })
  const light = { input: 0, function: { input: 0, rangeInput: 0, type: FN_CONSTANT, min: 0.035, max: 0.035 } }
  const raw = {
    e7be9f5c: {
      effects: [],
      functions: [{ import: '#f51b39c9', default: 0, export: '#105e91da', invert: true }],
      markers: { b3f6c033: { p: [0, 0.0209, 0], q: [0, 0, 0, 1] } },
      flares: [
        {
          lens: 'ad46ef83', marker: 'b3f6c033', scaleA: '#105e91da', scaleB: '', falloff: [1.396, 1.571], farFade: [60, 90], nearFade: [0, 0],
          occlusion: { reflectionRadius: 0.1, innerRadius: 0.075, pixels: [4, 100000] },
          reflections: [{ texture: 'fx-85d1c1c9.png', srgb: true, rotationOffset: 0, radius: curve(0.01), scaleX: curve(1), scaleY: curve(1), intensity: curve(25), color: curve(1, [0.082, 0.314, 0.776]) }],
        },
        { marker: 'b3f6c033', reflections: [] },
      ],
      lights: [{
        light: 'edd08e1f', marker: 'b3f6c033', scaleA: '#105e91da', scaleB: '', cameraFade: [30, 60], event: 0, flags: 0, override: 0,
        color: { input: 0, function: { input: 0, rangeInput: 0, type: FN_CONSTANT, min: 0, max: 1 }, colors: [[0.047, 0.356, 0.905]] }, intensity: light,
        radius: { input: 0, function: { input: 0, rangeInput: 0, type: FN_CONSTANT, min: 0.2, max: 0.2 } },
      }],
    },
  }
  it('keeps the drawable flare and the light with their marker, scales and camera fade', () => {
    const item = parsePadItems(raw).e7be9f5c
    expect(item.flares?.map((f) => [f.marker, f.scaleA, f.flare.reflections.length, f.flare.farFade])).toEqual([['b3f6c033', '#105e91da', 1, [60, 90]]])
    expect(item.lights?.map((l) => [l.light, l.marker, l.cameraFade])).toEqual([['edd08e1f', 'b3f6c033', [30, 60]]])
    expect(parsePadItems({ x: { effects: [], functions: [], markers: {} } }).x.flares).toBeUndefined()
  })
  it('shows them on the pad (`on` 0: invert gives 1) and would hide them with the item in use', () => {
    const item = parsePadItems(raw).e7be9f5c
    expect(PAD_ITEM_PART_IMPORTS['#f51b39c9']).toBe(0)
    expect(padItemPartScales(item, item.flares![0]).scaleA).toBe(1)
    expect(padItemPartScales(item, item.lights![0]).scaleA).toBe(1)
    // The gate's arithmetic: `on` 1 would turn them off (its writer is not decoded).
    expect(functionValue(item.functions, { ...PAD_ITEM_PART_IMPORTS, '#f51b39c9': 1 }, '#105e91da')).toBe(0)
  })
  it('keys one flare source per item, flare and pad', () => {
    expect(padItemFlareKey('e7be9f5c', 0, 3)).not.toBe(padItemFlareKey('e7be9f5c', 0, 4))
  })
  it('reads an activate effect\'s lens flares and shows each inside its event, in its view', () => {
    // The camo's activate effect b6c254ee: lens 9e681ef4 at 837cc441 (shape as served; times illustrative).
    const flare = { ...raw.e7be9f5c.flares[0], lens: '9e681ef4', location: '837cc441', cameraMode: 0, start: 0.4, duration: 1.5 }
    const body = parseShieldBody({ effect: 'b6c254ee', locations: { '837cc441': '837cc441' }, flares: [flare, { ...flare, cameraMode: 2 }, { location: 'x', reflections: [] }] })!
    expect(body.flares?.map((f) => [f.location, f.cameraMode, f.start, f.duration, f.flare.reflections.length])).toEqual([['837cc441', 0, 0.4, 1.5, 1], ['837cc441', 2, 0.4, 1.5, 1]])
    const [both, third] = body.flares!
    expect(activateFlareShown(both, 0.3, true)).toBe(false)
    expect(activateFlareShown(both, 0.5, true)).toBe(true)
    expect(activateFlareShown(both, 1.9, false)).toBe(false)
    expect(activateFlareShown(third, 0.5, true)).toBe(false)
    expect(activateFlareShown(third, 0.5, false)).toBe(true)
    expect(activateFlareKey('camo', 0, 1)).not.toBe(activateFlareKey('camo', 0, 2))
    expect(parseShieldBody({ effect: 'x', locations: {} })!.flares).toBeUndefined()
  })
  it('fades the light out with camera distance between 30 and 60 game units', () => {
    const l = parsePadItems(raw).e7be9f5c.lights![0]
    expect(cameraFadeFactor(l, 20)).toBe(1)
    expect(cameraFadeFactor(l, 45)).toBeCloseTo(0.5, 6)
    expect(cameraFadeFactor(l, 60)).toBe(0)
  })
})
import { Beams } from './beamGenerators3d'
import { warmDrawn } from './compileReady3d'
import { Trails } from './trailGenerators3d'
import { GEN_PLAY_MAX, GeneratorPools, type GeneratorEntry } from './particleGenerators3d'
import { CAMERA_FIRST_PERSON, CAMERA_INDEPENDENT, CAMERA_THIRD_PERSON, FN_CONSTANT, functionValue, SYSTEM_KILLED_WITH_EVENT, type IdleSystem } from './weaponIdleEffects3dModel'
import { cameraFadeFactor } from './clusteredLights'

const TEXTURES = [
  { name: 'baseTexture', file: 'fx-262e7dba.png', layers: 4, srgb: true, signed: false },
  { name: 'alphaMap', file: 'fx-262e7dba.png', layers: 4, srgb: true, signed: false },
  { name: 'paletteTexture', file: 'fx-b5c0b591.png', layers: 1, srgb: true, signed: false },
]
const k = (v: number) => ({ type: FN_CONSTANT, input: 1, rangeInput: 3, min: v, max: v })

/** A system of one sprite living `life` s in an event of `d` s, at `location`. */
function system(particle: string, location: string, d: number, life: number, opts: Partial<IdleSystem> = {}, billboard = 0): IdleSystem {
  return {
    location, event: 0, eventFlags: 0, eventDuration: [d, d], coordinateSystem: 1, cameraMode: CAMERA_INDEPENDENT, flags: 0,
    sizeScale: 1, particle,
    emitter: {
      flags: 0, appearance: 0, particleFlags: 0, shape: 0, axisScale: [0, 0, 0], direction: [1, 0, 0],
      startingInterpolant: [0, 0, 0], billboard,
      properties: { startingCount: k(1), lifespan: k(life), size: k(0.03), intensity: k(200), tint: { ...k(0), color: [1, 1, 1] } },
    },
    render: { appearance: 0, blendMode: 9, shader: '9b1c511e', textures: TEXTURES, constants: { useAlphaMapRed: [1] } },
    ...opts,
  }
}

const EFFECTS: Record<string, ShotEffect> = {
  '136580d8': { effect: '136580d8', cameraRange: [0, 0], deathDelay: 0.1, systems: [system('muzzle', 'ee18be86', 0.2, 0.2, { cameraMode: CAMERA_THIRD_PERSON })] },
  '9f69be2d': { effect: '9f69be2d', cameraRange: [1, 120], deathDelay: 0.1, systems: [system('plume', 'b9820a92', 1, 1, { flags: SYSTEM_KILLED_WITH_EVENT }, 2)] },
  '3b3d55b3': { effect: '3b3d55b3', cameraRange: [0, 0], deathDelay: 0, systems: [system('core', LOC_NORMAL, 1.3, 0.5)] },
}

const SHOCK: WeaponShot = {
  projectile: '96555d72', initialVelocity: 50, finalVelocity: 50, maxRange: 100,
  firing: '136580d8', markers: { ee18be86: [[0.374, 0.043, 0], [0.386, 0.043, 0.009]] }, markerRotations: {},
  flight: ['9f69be2d'], impact: '3b3d55b3', impactFrom: 'material effects',
}

const INDEX = { shot_effects: { weapons: { '1a22fee6': SHOCK, bad: { flight: 'no' } }, effects: EFFECTS } }

async function setup(hit = true) {
  const root = new THREE.Group()
  const model = new THREE.Object3D()
  model.position.set(10, 2, 3)
  const hitFace = vi.fn(() => (hit ? { point: new THREE.Vector3(10, 0, 0), normal: new THREE.Vector3(-1, 0, 0) } : null))
  const ctx = {
    root,
    ground: { hitFace },
    weaponLibrary: () => '/api/weapons',
    drawnWeapon: (xuid: string) => (xuid === 'A' ? { model, source: model } : null),
    scopeMounted: () => false,
    cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0),
  } as unknown as ActionContext
  const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(INDEX))
  fx.has('1a22fee6') // starts the index read
  await Promise.resolve()
  await Promise.resolve()
  const e = { seed: 3 } as unknown as ShotFxEntry
  const from = new THREE.Vector3(0, 0, 0)
  const dir = new THREE.Vector3(1, 0, 0)
  const at = (age: number, key = '1a22fee6', xuid: string | null = 'A') => {
    fx.begin()
    const drawn = fx.draw({ e, key, xuid, firstPerson: false, from, dir, age })
    fx.end()
    return drawn
  }
  const pools = () => root.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh)
  const count = (name: string) => pools().filter((p) => p.name === `game-shot-effect:${name}`).reduce((n, p) => n + (p.visible ? p.count : 0), 0)
  const position = (name: string) => {
    const p = pools().find((x) => x.name === `game-shot-effect:${name}`)!
    const m = new THREE.Matrix4()
    p.getMatrixAt(0, m)
    return new THREE.Vector3().setFromMatrixPosition(m)
  }
  return { fx, at, count, position, hitFace }
}

describe('GameShotEffects: the firing effect whatever the flight', () => {
  // The Mangler's shape (80977ba5, weapon library): a slowing round (75 to 45 u/s), its firing
  // effect 0365be00 with third-person systems at one marker and first-person ones at the same.
  const firingFx: ShotEffect = {
    effect: '0365be00', cameraRange: [0, 0], deathDelay: 0,
    systems: [
      system('tpFlame', '4372ce4c', 0.2, 0.2, { cameraMode: CAMERA_THIRD_PERSON }),
      system('fpFlame', '4372ce4c', 0.2, 0.2, { cameraMode: CAMERA_FIRST_PERSON }),
    ],
  }
  const slowing: WeaponShot = {
    projectile: 'p', initialVelocity: 75, finalVelocity: 45, maxRange: 100,
    firing: '0365be00', markers: { '4372ce4c': [[0.3, 0.05, 0]] }, markerRotations: {}, flight: ['9f69be2d'],
  }
  const doc = { shot_effects: { weapons: { '80977ba5': slowing, '1a22fee6': SHOCK, bare: { ...slowing, firing: undefined } }, effects: { ...EFFECTS, '0365be00': firingFx } } }

  async function harness() {
    const root = new THREE.Group()
    const other = new THREE.Object3D()
    other.position.set(20, 1, 0)
    const rig = new THREE.Matrix4().makeTranslation(-5, 3, 0)
    const ctx = {
      root,
      ground: { hitFace: () => null },
      weaponLibrary: () => '/api/weapons',
      drawnWeapon: (xuid: string) => (xuid === 'B' ? { model: other, source: other } : null),
      // The followed player's first-person rig: its muzzle marker at (-5, 3, 0).
      firstPersonEffectAnchor: (_key: string, _loc: string, out: THREE.Matrix4) => { out.copy(rig); return true },
      scopeMounted: () => false,
      cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0),
    } as unknown as ActionContext
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc))
    await fx.readTable()
    const pools = () => root.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh)
    const count = (name: string) => pools().filter((p) => p.name === `game-shot-effect:${name}`).reduce((n, p) => n + (p.visible ? p.count : 0), 0)
    const position = (name: string) => {
      const p = pools().find((x) => x.name === `game-shot-effect:${name}`)!
      const m = new THREE.Matrix4()
      p.getMatrixAt(0, m)
      return new THREE.Vector3().setFromMatrixPosition(m)
    }
    return { fx, count, position }
  }
  const shot = (xuid: string | null, firstPerson: boolean, key = '80977ba5') => ({ e: { seed: 5 } as unknown as ShotFxEntry, key, xuid, firstPerson, from: new THREE.Vector3(), dir: new THREE.Vector3(1, 0, 0), age: 0.05 })

  it('fires a slowing round\'s firing effect, though its flight is not the game look\'s', async () => {
    const h = await harness()
    const t = parseShotEffects(doc)!
    expect(flightDrawn(t, slowing)).toBe(false)
    expect(h.fx.drawsFiring('80977ba5')).toBe(true)
    expect(h.fx.drawsFiring('bare')).toBe(false)
    h.fx.dispose()
  })

  it('plays the followed player\'s first-person systems on his rig and another shooter\'s third-person ones on that shooter\'s gun, in the same frame', async () => {
    const h = await harness()
    h.fx.begin()
    expect(h.fx.drawFiring(shot(null, true))).toBe(true)
    expect(h.fx.drawFiring(shot('B', false))).toBe(true)
    h.fx.end()
    // One first-person flame, at the rig's muzzle; one third-person flame, at B's gun's marker.
    expect(h.count('fpFlame')).toBe(1)
    expect(h.position('fpFlame').x).toBeCloseTo(-5)
    expect(h.position('fpFlame').y).toBeCloseTo(3)
    expect(h.count('tpFlame')).toBe(1)
    expect(h.position('tpFlame').x).toBeCloseTo(20.3)
    // No flight drawn by the firing alone.
    expect(h.count('plume')).toBe(0)
    h.fx.dispose()
  })

  it('keeps a constant-speed weapon\'s whole game look, and the stand-in spray only where nothing fires at the muzzle', async () => {
    const h = await harness()
    const t = parseShotEffects(doc)!
    expect(flightDrawn(t, SHOCK)).toBe(true)
    h.fx.begin()
    expect(h.fx.draw({ ...shot('B', false, '1a22fee6'), age: 0.1 })).toBe(true)
    h.fx.end()
    expect(h.count('muzzle')).toBe(2)
    expect(h.count('plume')).toBe(1)
    // The stand-in: off for the game look and for a weapon with a firing effect; on without one.
    expect(muzzleStandIn(t, SHOCK, true)).toBe(false)
    expect(muzzleStandIn(t, slowing, false)).toBe(false)
    expect(h.fx.standInSpray('80977ba5', false)).toBe(false)
    expect(muzzleStandIn(t, t.weapons.bare, false)).toBe(true)
    expect(muzzleStandIn(t, undefined, false)).toBe(true)
    expect(muzzleStandIn(null, slowing, false)).toBe(true)
    expect(firingDrawn(t, slowing)).toBe(true)
    h.fx.dispose()
  })
})

describe('GameShotEffects', () => {
  it('runs the firing effect\'s traced beam of the shot\'s view from the muzzle to where the shot ends', async () => {
    const beam = (camera: number, shader = 'db4e7b09') => ({ kind: 'beam', name: '02db6752', shader, blend: 9, maxLifetime: 0.2, camera, event: 0, delay: [0, 0], duration: [0.2, 0.2], location: 'f674aea6', secondaryLocation: '4d3e4062', beam: { ints: {}, floats: {}, properties: {}, functions: [], colors: [], textures: {} } })
    const original = EFFECTS['136580d8']
    // 00000000: a beam shader whose programs are not traced (b3afcad4 is, since 2026-12-01).
    const firing = { ...original, generators: [beam(CAMERA_FIRST_PERSON), beam(CAMERA_THIRD_PERSON), beam(CAMERA_THIRD_PERSON, '00000000')] }
    INDEX.shot_effects.effects['136580d8'] = firing as unknown as ShotEffect
    const goals: THREE.Vector3[] = [], froms: THREE.Vector3[] = []
    const play = vi.spyOn(Beams.prototype, 'play').mockImplementation((_k, _g, _f, anchor, goal) => {
      froms.push(new THREE.Vector3().setFromMatrixPosition(anchor)); goals.push(new THREE.Vector3().setFromMatrixPosition(goal)); return true
    })
    try {
      const s = await setup()
      expect(s.fx.drawsBeam('1a22fee6')).toBe(true)
      s.at(0.05)
      // The third-person beam only (the first-person one is the other view's, 00000000 is not traced).
      expect(play).toHaveBeenCalledTimes(1)
      expect(froms[0].x).toBeCloseTo(10.374)
      // The hit: the scenery at x = 10.
      expect(goals[0].x).toBeCloseTo(10)
      s.fx.dispose()
    } finally {
      play.mockRestore()
      INDEX.shot_effects.effects['136580d8'] = original
    }
  })

  it('plays the firing effect at every marker instance of the drawn weapon, the flight at the projectile', async () => {
    const s = await setup()
    expect(s.at(0.1)).toBe(true)
    expect(s.count('muzzle')).toBe(2)
    expect(s.position('muzzle').x).toBeCloseTo(10.374)
    expect(s.count('plume')).toBe(1)
    // 50 u/s for 0.1 s.
    expect(s.position('plume').x).toBeCloseTo(5)
    expect(s.count('core')).toBe(0)
    s.fx.dispose()
  })

  it('holds the flight at the hit for its death delay, and plays the impact from the arrival', async () => {
    const s = await setup()
    s.at(0.25)
    expect(s.count('plume')).toBe(1)
    expect(s.position('plume').x).toBeCloseTo(10)
    expect(s.count('core')).toBe(1)
    expect(s.position('core').x).toBeCloseTo(10)
    s.at(0.31)
    expect(s.count('plume')).toBe(0)
    expect(s.count('core')).toBe(1)
    // The hit is traced once, to the projectile's range.
    expect(s.hitFace).toHaveBeenCalledTimes(1)
    expect(s.hitFace).toHaveBeenCalledWith(expect.any(THREE.Vector3), expect.any(THREE.Vector3), 100)
    s.fx.dispose()
  })

  it('plays no impact for a shot that hits nothing within range, and nothing for an unknown weapon', async () => {
    const s = await setup(false)
    s.at(2.1)
    expect(s.count('core')).toBe(0)
    expect(s.at(0.1, 'aaaaaaaa')).toBe(false)
    expect(s.count('plume')).toBe(0)
    s.fx.dispose()
  })

  it('lands a round on its player target instead of the scenery, and draws nothing before its fire instant', async () => {
    const s = await setup()
    const e = { seed: 9 } as unknown as ShotFxEntry
    const target = { point: new THREE.Vector3(5, 1, 0), normal: new THREE.Vector3(-1, 0, 0) }
    const dir = new THREE.Vector3(5, 1, 0).normalize()
    const round = (age: number) => {
      s.fx.begin()
      s.fx.draw({ e, key: '1a22fee6', xuid: 'A', firstPerson: false, from: new THREE.Vector3(), dir, age, target })
      s.fx.end()
    }
    // 5.1 u at 50 u/s: arrived at 0.102 s.
    round(0.15)
    expect(s.count('core')).toBe(1)
    expect(s.position('core').x).toBeCloseTo(5)
    expect(s.position('core').y).toBeCloseTo(1)
    expect(s.position('plume').x).toBeCloseTo(5)
    expect(s.hitFace).not.toHaveBeenCalled()
    round(-0.01)
    expect(s.count('core') + s.count('plume') + s.count('muzzle')).toBe(0)
    s.fx.dispose()
  })

  it('says which weapons fly with a drawn flight effect', async () => {
    const s = await setup()
    expect(s.fx.drawsFlight('1a22fee6')).toBe(true)
    expect(s.fx.drawsFlight('aaaaaaaa')).toBe(false)
    expect(s.fx.drawsFlight(null)).toBe(false)
    // A projectile that slows down is not drawn: how it slows is not read.
    const t = parseShotEffects(INDEX)!
    expect(flightDrawn(t, SHOCK)).toBe(true)
    expect(flightDrawn(t, { ...SHOCK, finalVelocity: 0 })).toBe(false)
    expect(flightDrawn(t, { ...SHOCK, flight: ['ffffffff'] })).toBe(false)
    s.fx.dispose()
  })

  it('a spread flies the projectile\'s effects on every bolt, round its ricochet, with one firing effect and an impact where a bolt ends on a face', async () => {
    const weapons = INDEX.shot_effects.weapons as Record<string, unknown>
    // The Heatwave's shape (2ac9c2ff): a final velocity of 0 keeps the speed.
    weapons.spread = { ...SHOCK, finalVelocity: 0, maxRange: 25, bounceRange: 8, directionOffsets: [[0, 0], [0.1, 0]] }
    try {
      const s = await setup()
      expect(s.fx.drawsSpread('spread')).toBe(true)
      expect(s.fx.drawsSpread('1a22fee6')).toBe(false)
      const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
      const bolts = [
        { points: [V(0, 0, 0), V(10, 0, 0), V(5, 0, 0)], at: [0, 10, 15], hit: { point: V(5, 0, 0), normal: V(1, 0, 0) } },
        { points: [V(0, 0, 0), V(0, 0, 25)], at: [0, 25], hit: null },
      ]
      const e = { seed: 3 } as unknown as ShotFxEntry
      const dir = V(1, 0, 0)
      const at = (age: number) => {
        s.fx.begin()
        s.fx.drawSpread({ e, key: 'spread', xuid: 'A', firstPerson: false, from: V(0, 0, 0), dir, age }, bolts)
        s.fx.end()
      }
      at(0.1)
      expect(s.count('muzzle')).toBe(2)
      expect(s.count('plume')).toBe(2)
      expect(s.position('plume').x).toBeCloseTo(5)
      // 50 u/s for 0.24 s: 12 u, 2 past the face.
      at(0.24)
      expect(s.position('plume').x).toBeCloseTo(8)
      expect(s.count('core')).toBe(0)
      // Both past their ends (15 and 25 u): the first alone ended on a face.
      at(0.55)
      expect(s.count('core')).toBe(1)
      expect(s.position('core').x).toBeCloseTo(5)
      // The caller's aim is untouched.
      expect(dir.toArray()).toEqual([1, 0, 0])
      s.fx.dispose()
    } finally {
      delete weapons.spread
    }
  })

  it('a shot from the second barrel flies that barrel\'s projectile (the Hydra\'s missile against its rocket)', async () => {
    const root = new THREE.Group()
    const ctx = { root, ground: { hitFace: () => null }, weaponLibrary: () => '/api/weapons', scopeMounted: () => false, cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const barrel = (flight: string) => ({ projectile: flight, flight: [flight] })
    const hydra: WeaponShot = {
      ...barrel('aaaaaaaa'), initialVelocity: 50, finalVelocity: 50, accelerationRange: [0, 0], maxRange: 100, markers: {}, markerRotations: {},
      barrels: [{ ...barrel('bbbbbbbb'), initialVelocity: 13, finalVelocity: 20, accelerationRange: [3, 10], maxRange: 175 }],
    }
    const effects = Object.fromEntries(['aaaaaaaa', 'bbbbbbbb'].map((id) => [id, { effect: id, cameraRange: [0, 0], deathDelay: 0.1, systems: [system(id, LOC_NORMAL, 5, 1)] } as ShotEffect]))
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>({ shot_effects: { weapons: { '767db96d': hydra }, effects } }))
    fx.has('767db96d')
    await Promise.resolve()
    await Promise.resolve()
    const pool = (name: string) => root.children.find((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.name === `game-shot-effect:${name}`)
    const xOf = (name: string, secondBarrel: boolean, age: number) => {
      fx.begin()
      fx.draw({ e: { seed: 3, secondBarrel } as unknown as ShotFxEntry, key: '767db96d', xuid: null, firstPerson: false, from: new THREE.Vector3(), dir: new THREE.Vector3(1, 0, 0), age })
      fx.end()
      const p = pool(name)
      if (!p?.visible || p.count !== 1) return null
      const m = new THREE.Matrix4()
      p.getMatrixAt(0, m)
      return m.elements[12]
    }
    expect(xOf('aaaaaaaa', false, 0.2)).toBeCloseTo(10, 1)
    expect(xOf('bbbbbbbb', true, 0.2)).toBeCloseTo(2.6, 1)
    expect(xOf('aaaaaaaa', true, 0.2)).toBeNull()
    // Its life covers the slow barrel's flight to range (about 9 s), so the shot is still walked then.
    expect(fx.shotLife('767db96d')!).toBeGreaterThan(8.5)
    // A library before schema 146 has no flight for the second barrel: the first one's.
    const old: WeaponShot = { ...hydra, barrels: [barrel('bbbbbbbb')] }
    expect(shotBarrel(old, { secondBarrel: true })).toBe(old)
    fx.dispose()
  })

  it('draws a charged shot\'s own barrel flight AND its chargedVisual core, not barrel 0\'s flight (fix/pp-core2)', async () => {
    // The Plasma Pistol (c3542946): barrel 0's flight f179e25b (the normal shot's), barrel 1 (the
    // charged barrel, chargedBarrel: 1) projectile 38f12438's own flight 092cb13d and its
    // chargedVisual 38a5150e (the white-hot core). A charged shot (`e.charged`) must draw barrel
    // 1's flight and its chargedVisual, and must NOT draw barrel 0's flight.
    const root = new THREE.Group()
    const ctx = {
      root,
      ground: { hitFace: () => null },
      weaponLibrary: () => '/api/weapons',
      scopeMounted: () => false,
      cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0),
    } as unknown as ActionContext
    const effects: Record<string, ShotEffect> = {
      f179e25b: { effect: 'f179e25b', cameraRange: [0, 0], deathDelay: 0.1, systems: [system('shell0', LOC_NORMAL, 1, 1)] },
      '092cb13d': { effect: '092cb13d', cameraRange: [0, 0], deathDelay: 0.1, systems: [system('shell1', LOC_NORMAL, 1, 1)] },
      '38a5150e': { effect: '38a5150e', cameraRange: [0, 0], deathDelay: 0.1, systems: [system('core', LOC_NORMAL, 1, 1)] },
    }
    const pp: WeaponShot = {
      projectile: '90827fa2', initialVelocity: 50, finalVelocity: 50, maxRange: 100,
      markers: {}, markerRotations: {}, flight: ['f179e25b'],
      barrels: [{ projectile: '38f12438', flight: ['092cb13d'], chargedVisual: '38a5150e' }],
      chargedBarrel: 1,
    }
    const doc = { shot_effects: { weapons: { c3542946: pp }, effects } }
    const pool = (name: string) => root.children.find((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.name === `game-shot-effect:${name}`)
    const count = (name: string) => (pool(name)?.visible ? pool(name)!.count : 0)

    // The action layer's draw path (`GameShotEffects.draw`): a charged film shot.
    const fxA = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc))
    fxA.has('c3542946')
    await Promise.resolve()
    await Promise.resolve()
    const e = { seed: 3, charged: true } as unknown as ShotFxEntry
    fxA.begin()
    fxA.draw({ e, key: 'c3542946', xuid: null, firstPerson: true, from: new THREE.Vector3(), dir: new THREE.Vector3(1, 0, 0), age: 0.05 })
    fxA.end()
    expect(count('shell1')).toBe(1)
    expect(count('core')).toBe(1)
    expect(count('shell0')).toBe(0)
    fxA.dispose()

    // The flights layer's own draw path (`drawShotFlight`), as a film's own projectile placement.
    const root2 = new THREE.Group()
    const ctx2 = { ...ctx, root: root2 } as unknown as ActionContext
    const pool2 = (name: string) => root2.children.find((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.name === `game-shot-effect:${name}`)
    const count2 = (name: string) => (pool2(name)?.visible ? pool2(name)!.count : 0)
    const fxB = new GameShotEffects(ctx2, () => Promise.resolve<unknown>(doc))
    fxB.has('c3542946')
    await Promise.resolve()
    await Promise.resolve()
    fxB.begin()
    expect(fxB.drawShotFlight('c3542946', new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 0, 0), 0.05, 3, true)).toBe(true)
    fxB.end()
    expect(count2('shell1')).toBe(1)
    expect(count2('core')).toBe(1)
    expect(count2('shell0')).toBe(0)
    fxB.dispose()

    // Flights3dLayer's own instance is made `new GameShotEffects(ctx, undefined, false)` — `debug:
    // false` (round 1's bug: the window hook recorded only `if (this.debug)`, so it never saw a
    // row from this instance at all; fixed in round 2 to record unconditionally into a shared log).
    const root3 = new THREE.Group()
    const ctx3 = { ...ctx, root: root3 } as unknown as ActionContext
    const fxC = new GameShotEffects(ctx3, () => Promise.resolve<unknown>(doc), false)
    fxC.has('c3542946')
    await Promise.resolve()
    await Promise.resolve()
    fxC.begin()
    window.__it3dShotFlightDebug!() // rows are kept from the first call on
    expect(fxC.drawShotFlight('c3542946', new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 0, 0), 0.05, 3, true, 879)).toBe(true)
    fxC.end()
    const rows = window.__it3dShotFlightDebug!()
    const row = [...rows].reverse().find((r) => r.weapon === 'c3542946' && r.drawPath === 'flightsLayer')
    expect(row?.frame).toBe(879)
    expect(row?.chargedVisualAsked).toBe(true)
    expect(row?.effects.find((eff) => eff.id === '38a5150e')?.poolPresent).toBe(true)
    expect(row?.effects.find((eff) => eff.id === '092cb13d')?.poolPresent).toBe(true)
    fxC.dispose()
  })

  it('reports each chargedVisual system\'s own draw facts, and keeps the charged row behind a flood of plain ones (round 3, fix/pp-core3)', async () => {
    // The real Plasma Pistol chargedVisual 38a5150e exports four systems (test.36 readout): a
    // sprite (e4e08588, additive, blendMode 9, nearFade [3, 8]) and three others; here, one sprite
    // and one mesh-program system, the real nearFade and blendMode values, so `nearFarFactor` and
    // `blend` can be checked against the Library's own export instead of a guessed shape.
    const root = new THREE.Group()
    const ctx = {
      root,
      ground: { hitFace: () => null },
      weaponLibrary: () => '/api/weapons',
      scopeMounted: () => false,
      // The bolt is drawn at (1, 0, 0) below: 6.5 u from here (the brief's own estimate of the
      // live readout's camera distance).
      cameraPosition: (out: THREE.Vector3) => out.set(7.5, 0, 0),
    } as unknown as ActionContext
    const effects: Record<string, ShotEffect> = {
      f179e25b: { effect: 'f179e25b', cameraRange: [0, 0], deathDelay: 0.1, systems: [system('shell0', LOC_NORMAL, 1, 1)] },
      '092cb13d': { effect: '092cb13d', cameraRange: [0, 0], deathDelay: 0.1, systems: [system('shell1', LOC_NORMAL, 1, 1)] },
      '38a5150e': {
        effect: '38a5150e', cameraRange: [1, 120], deathDelay: 0.1,
        systems: [
          // e4e08588: real nearFade [3, 8], blendMode 9 (additive).
          system('e4e08588', LOC_NORMAL, 1, 1, { nearFade: [3, 8], render: { appearance: 0, blendMode: 9, shader: '9b1c511e', textures: TEXTURES, constants: { useAlphaMapRed: [1] } } }),
          // 3b034390: real mesh-program system, no model file (no 3D mesh exported for it),
          // cameraOffset -0.02; the mesh program's own distortion map (materialOf requires one
          // when `program === 'mesh'`, `particleDraw3d.ts` `model && !dist`), as the real export
          // carries (fx-2178e580.png).
          system('3b034390', LOC_NORMAL, 1, 1, {
            cameraOffset: -0.02, nearFade: [0.15, 0.3],
            render: { appearance: 0, blendMode: 9, shader: '1b9b5020', program: 'mesh', textures: [...TEXTURES, { name: 'uvDistortionMap', file: 'fx-2178e580.png', layers: 1, srgb: false, signed: true }], constants: { useAlphaMapRed: [1] } },
          }),
        ],
      },
    }
    const pp: WeaponShot = {
      projectile: '90827fa2', initialVelocity: 50, finalVelocity: 50, maxRange: 100,
      markers: {}, markerRotations: {}, flight: ['f179e25b'],
      barrels: [{ projectile: '38f12438', flight: ['092cb13d'], chargedVisual: '38a5150e' }],
      chargedBarrel: 1,
    }
    const doc = { shot_effects: { weapons: { c3542946: pp }, effects } }
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc), false)
    fx.has('c3542946')
    await Promise.resolve()
    await Promise.resolve()
    fx.begin()
    window.__it3dShotFlightDebug!() // rows are kept from the first call on
    expect(fx.drawShotFlight('c3542946', new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 0, 0), 0.05, 3, true, 9001)).toBe(true)
    fx.end()

    const row = window.__it3dShotFlightDebug!({ weapon: 'c3542946', charged: true }).find((r) => r.frame === 9001)
    const core = row?.effects.find((eff) => eff.id === '38a5150e')
    expect(core?.systemFacts.length).toBe(2)
    const [sprite, mesh] = core!.systemFacts
    expect(sprite.kind).toBe('sprite')
    expect(sprite.blend).toBe('additive')
    expect(sprite.cameraDistance).toBeCloseTo(6.5)
    // nearFade [3, 8] at distance 6.5: (6.5 - 3) / 8 = 0.4375, no far fade carried here.
    expect(sprite.nearFarFactor).toBeCloseTo(0.4375, 4)
    // Billboard 0 (SCREEN) on the mesh program with no model file resolves to 'facing' (`modeOf`:
    // the no-model mesh branch only covers billboard styles 6 and 10), so this one still reads as
    // a drawn sprite kind, not 'mesh' — CONFIRMED by this test, not the hollow core's cause by
    // itself (it still submits an instance with alpha > 0 below).
    expect(mesh.kind).toBe('sprite')
    // nearFade [0.15, 0.3] is fully past its range at 6.5 u: factor 1 (not the invisible cause here).
    expect(mesh.nearFarFactor).toBeCloseTo(1, 4)
    expect(mesh.alpha).toBeGreaterThan(0)
    expect(mesh.instanceCount).toBe(1)

    // Flood the plain (unfiltered) log past its cap so the charged row would fall out of it...
    for (let i = 0; i < 250; i++) {
      fx.begin()
      fx.drawShotFlight('c3542946', new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 0, 0), 0.05, 3, false, 1000 + i)
      fx.end()
    }
    // ... but the charged ring (`chargedFlightDebugLog`) keeps it, merged into every read (filtered
    // or not): it is gone from a plain-row search of the window hook's own uncapped intent, yet
    // still present because it is charged.
    const after = window.__it3dShotFlightDebug!({ weapon: 'c3542946', charged: true }).find((r) => r.frame === 9001)
    expect(after).toBeDefined()
    expect(window.__it3dShotFlightDebug!().some((r) => r.frame === 9001)).toBe(true)
    fx.dispose()
  })

  it('draws a grenade detonation from its projectile role, the ground one standing in for the air', async () => {
    const root = new THREE.Group()
    const ctx = { root, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const doc = { shot_effects: { ...(INDEX as { shot_effects: object }).shot_effects, grenades: { 0: { projectile: '580b8831', flight: [], roles: { detonationGround: '3b3d55b3' } } } } }
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc))
    fx.has('x')
    await Promise.resolve()
    await Promise.resolve()
    const core = () => root.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.name === 'game-shot-effect:core')
    fx.begin()
    expect(fx.drawGrenadeDetonation(0, new THREE.Vector3(4, 1, 2), true, 0.2, 7)).toBe(true)
    fx.end()
    const m = new THREE.Matrix4()
    core()[0].getMatrixAt(0, m)
    expect(new THREE.Vector3().setFromMatrixPosition(m).toArray()).toEqual([4, 1, 2])
    // No role for another rank; the detonation's own 1.3 s event and 0.5 s life.
    expect(fx.drawGrenadeDetonation(1, new THREE.Vector3(), false, 0.2, 7)).toBe(false)
    expect(fx.detonationSeconds()).toBeCloseTo(1.8)
    fx.dispose()
  })

  it('plays the Frag blast cloud (5251a763 systems 3 and 5) faster and smaller, its other systems as read (EXCEPTION)', async () => {
    const root = new THREE.Group()
    const ctx = { root, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const blast: ShotEffect = {
      effect: '5251a763', cameraRange: [0, 0], deathDelay: 0,
      systems: ['s0', 's1', 's2', 'cloud', 'ring'].map((p) => system(p, LOC_NORMAL, 0.5, 1)),
    }
    const doc = { shot_effects: { weapons: {}, effects: { '5251a763': blast }, grenades: { 0: { projectile: '580b8831', flight: [], roles: { detonationGround: '5251a763' } } } } }
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc))
    fx.has('x')
    await Promise.resolve()
    await Promise.resolve()
    const pool = (name: string) => root.children.find((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.name === `game-shot-effect:${name}`)
    const count = (name: string) => (pool(name)?.visible ? pool(name)!.count : 0)
    // A facing sprite's half side (its `aBill` x: size times scaleX).
    const scale = (name: string) => (pool(name)!.geometry.getAttribute('aBill') as THREE.InstancedBufferAttribute).getX(0)
    const at = (age: number) => {
      fx.begin()
      fx.drawGrenadeDetonation(0, new THREE.Vector3(), false, age, 7)
      fx.end()
    }
    at(0.2)
    expect(scale('cloud') / scale('ring')).toBeCloseTo(0.8)
    // A 1 s life: the cloud is gone at 0.7 s (1.05 s at 1.5x), the ring (system 4) still shows.
    at(0.7)
    expect(count('cloud')).toBe(0)
    expect(count('ring')).toBe(1)
    fx.dispose()
  })

  it("picks ground or airborne by the game's downward ray of the projectile's material effect radius (exe 0x1408eed90)", async () => {
    // The Frag's radius, 0.5: at rest on the floor, and just inside the ray, the ground; above it, or
    // with no floor under it, the air; a library without the radius leaves the pick to the caller.
    expect(detonatesAirborne(0.5, 0.05)).toBe(false)
    expect(detonatesAirborne(0.5, 0.5)).toBe(false)
    expect(detonatesAirborne(0.5, 0.51)).toBe(true)
    expect(detonatesAirborne(0.5, Infinity)).toBe(true)
    expect(detonatesAirborne(undefined, 0.05)).toBeNull()
    const ctx = { root: new THREE.Group(), weaponLibrary: () => '/api/weapons' } as unknown as ActionContext
    const doc = { shot_effects: { weapons: {}, effects: {}, grenades: { 0: { projectile: '580b8831', flight: [], materialEffectRadius: 0.5 }, 1: { projectile: '6071a622', flight: [] } } } }
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc))
    fx.has('x')
    await Promise.resolve()
    await Promise.resolve()
    expect([fx.grenadeAirborne(0, 0.1), fx.grenadeAirborne(0, 1.2), fx.grenadeAirborne(1, 1.2)]).toEqual([false, true, null])
  })

  it('on the ground plays the surface effects of a grenade naming no ground detonation, with their scorch; in the air its own (the Frag)', async () => {
    const root = new THREE.Group()
    const hitFace = vi.fn(() => ({ point: new THREE.Vector3(4, 0, 2), normal: new THREE.Vector3(0, 1, 0) }))
    const ctx = { root, ground: { hitFace, version: 0 }, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const scorch = { start: 0, fadeTime: 25, randomRotation: true, decals: [{ albedo: { file: 'fx-d0f6b117.png', layers: 1, srgb: true }, blend: 23, radius: [0.6, 0.8] as [number, number], clampAngle: 0, cullAngle: 110, depthBias: 0.002, aspect: 1 }] }
    const effects: Record<string, ShotEffect> = {
      '5251a763': { effect: '5251a763', cameraRange: [0, 0], deathDelay: 0, systems: [system('air', LOC_NORMAL, 0.5, 1)] },
      '62830502': { effect: '62830502', cameraRange: [0, 0], deathDelay: 0, systems: [system('debris', LOC_NORMAL, 0.5, 1)] },
      '61b3e97b': { effect: '61b3e97b', cameraRange: [0, 0], deathDelay: 0, systems: [system('blast', LOC_NORMAL, 0.5, 1)], decals: [scorch] },
    }
    const doc = { shot_effects: { weapons: {}, effects, grenades: { 0: { projectile: '580b8831', flight: [], roles: { detonationAirborne: '5251a763' }, surface: ['62830502', '61b3e97b'] } } } }
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc))
    fx.has('x')
    await Promise.resolve()
    await Promise.resolve()
    const mesh = (name: string) => root.children.find((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.name === name)
    const count = (name: string) => (mesh(name)?.visible ? mesh(name)!.count : 0)
    // The flights layer keeps one point per blast.
    const blast = new THREE.Vector3(4, 0.05, 2)
    const at = (airborne: boolean, age: number) => {
      fx.begin()
      fx.drawGrenadeDetonation(0, blast, airborne, age, 7)
      fx.end()
    }
    at(false, 0.2)
    expect([count('game-shot-effect:air'), count('game-shot-effect:debris'), count('game-shot-effect:blast')]).toEqual([0, 1, 1])
    expect(count('game-shot-decal:fx-d0f6b117.png')).toBe(1)
    const m = new THREE.Matrix4()
    mesh('game-shot-decal:fx-d0f6b117.png')!.getMatrixAt(0, m)
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3()
    m.decompose(p, q, s)
    expect(p.x).toBeCloseTo(4)
    expect(p.z).toBeCloseTo(2)
    expect(p.y).toBeGreaterThan(0)
    expect(p.y).toBeLessThan(0.01)
    // Twice its radius across (0.6 to 0.8), lying on the floor (its +Z along the normal).
    expect(s.x).toBeGreaterThanOrEqual(1.2)
    expect(s.x).toBeLessThanOrEqual(1.6)
    expect(new THREE.Vector3(0, 0, 1).applyQuaternion(q).y).toBeCloseTo(1)
    // The surface is cast once per blast; the scorch outlives the blast's particles.
    at(false, 10)
    expect(hitFace).toHaveBeenCalledTimes(1)
    expect([count('game-shot-effect:blast'), count('game-shot-decal:fx-d0f6b117.png')]).toEqual([0, 1])
    expect(fx.detonationSeconds()).toBeCloseTo(25)
    at(true, 0.2)
    expect([count('game-shot-effect:air'), count('game-shot-effect:blast'), count('game-shot-decal:fx-d0f6b117.png')]).toEqual([1, 0, 0])
    fx.dispose()
  })

  it('stamps the scorch on the surface nearer the blast, down or along the grenade\'s last heading (a Spike on a wall)', async () => {
    const root = new THREE.Group()
    // A floor at y = 0 and a wall at x = 5 facing -x.
    const hitFace = vi.fn((from: THREE.Vector3, dir: THREE.Vector3, far: number) => {
      const hits: { point: THREE.Vector3; normal: THREE.Vector3; t: number }[] = []
      if (dir.y < 0) hits.push({ t: -from.y / dir.y, point: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0) })
      if (dir.x > 0) hits.push({ t: (5 - from.x) / dir.x, point: new THREE.Vector3(), normal: new THREE.Vector3(-1, 0, 0) })
      const h = hits.filter((x) => x.t >= 0 && x.t <= far).sort((a, b) => a.t - b.t)[0]
      return h ? { point: from.clone().addScaledVector(dir, h.t), normal: h.normal } : null
    })
    const ctx = { root, ground: { hitFace, version: 0 }, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const scorch = { start: 0, fadeTime: 25, randomRotation: true, decals: [{ albedo: { file: 'fx-49b21946.png', layers: 1, srgb: true }, blend: 23, radius: [0.6, 0.8] as [number, number], clampAngle: 0, cullAngle: 110, depthBias: 0.002, aspect: 1 }] }
    const effects: Record<string, ShotEffect> = {
      ab351e9c: { effect: 'ab351e9c', cameraRange: [0, 0], deathDelay: 0, systems: [system('blast', LOC_NORMAL, 0.5, 1)], decals: [scorch] },
    }
    const doc = { shot_effects: { weapons: {}, effects, grenades: { 3: { projectile: '49097214', flight: [], roles: {}, surface: ['ab351e9c'] } } } }
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc))
    fx.has('x')
    await Promise.resolve()
    await Promise.resolve()
    const decal = () => root.children.find((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.name === 'game-shot-decal:fx-49b21946.png')!
    const stamp = (at: THREE.Vector3, into: THREE.Vector3 | null) => {
      fx.begin()
      fx.drawGrenadeDetonation(3, at, false, 0.2, 7, into)
      fx.end()
      const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3()
      decal().getMatrixAt(0, m)
      m.decompose(p, q, s)
      return { count: decal().visible ? decal().count : 0, p, facing: new THREE.Vector3(0, 0, 1).applyQuaternion(q) }
    }
    // Stuck on the wall 1.5 u up, out of the floor's reach: on the wall, along its normal.
    const wall = stamp(new THREE.Vector3(4.98, 1.5, 0), new THREE.Vector3(1, 0, 0))
    expect(wall.count).toBe(1)
    expect(wall.p.x).toBeCloseTo(5, 1)
    expect(wall.p.y).toBeCloseTo(1.5)
    expect(wall.facing.x).toBeCloseTo(-1)
    // At rest on the floor 0.4 u from the wall, rolling toward it: the floor is nearer.
    const floor = stamp(new THREE.Vector3(4.6, 0.02, 0), new THREE.Vector3(1, 0, 0))
    expect(floor.p.y).toBeLessThan(0.01)
    expect(floor.facing.y).toBeCloseTo(1)
    // No heading: down only, as before; nothing under reach, no stamp.
    expect(stamp(new THREE.Vector3(4.98, 1.5, 1), null).count).toBe(0)
    fx.dispose()
  })

  it('makes a supplied effect\'s pools at load, before its first draw (the Shroud shell)', async () => {
    const root = new THREE.Group()
    const ctx = { root, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>({}))
    const shell: ShotEffect = { effect: 'shell', cameraRange: [0, 0], deathDelay: 0, systems: [system('hex', LOC_NORMAL, 0.4, 0.5)] }
    await fx.prepareSupplied(null)
    expect(root.children.some((c) => c.name.endsWith(':hex'))).toBe(false)
    await fx.prepareSupplied(shell)
    expect(root.children.some((c) => c instanceof THREE.InstancedMesh && c.name.endsWith(':hex'))).toBe(true)
    fx.dispose()
  })

  it('plays a grenade\'s detonation-started effect once from its timer start, and nothing for a rank without one (the Plasma 20842fec)', async () => {
    const root = new THREE.Group()
    const ctx = { root, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const effects: Record<string, ShotEffect> = { '20842fec': { effect: '20842fec', cameraRange: [0, 0], deathDelay: 0, systems: [system('spark', LOC_NORMAL, 0.95, 0.5)] } }
    const doc = { shot_effects: { weapons: {}, effects, grenades: { 1: { projectile: '6071a622', flight: [], roles: { detonationStarted: '20842fec' } } } } }
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc))
    fx.has('x')
    await Promise.resolve()
    await Promise.resolve()
    const mesh = () => root.children.find((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.name === 'game-shot-effect:spark')
    const count = () => (mesh()?.visible ? mesh()!.count : 0)
    const at = (age: number) => {
      fx.begin()
      const drawn = fx.drawGrenadeStarted(1, new THREE.Vector3(1, 1, 1), age, 5)
      fx.end()
      return drawn
    }
    expect(at(0.2)).toBe(true)
    expect(count()).toBe(1)
    expect(at(2)).toBe(true)
    expect(count()).toBe(0)
    expect(fx.drawGrenadeStarted(0, new THREE.Vector3(), 0.2, 5)).toBe(false)
    fx.dispose()
  })

  it('plays a grenade flight effect\'s trail generators on the grenade, from their delay (the Dynamo c2a02d49, the Spike f021d4cb)', async () => {
    const play = vi.spyOn(Trails.prototype, 'play').mockReturnValue(true)
    const root = new THREE.Group()
    const ctx = { root, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const trail = { kind: 'trail', delay: [0.05, 0.05], trail: { ints: {}, floats: {}, textures: {} } }
    const effects = { ...EFFECTS, c2a02d49: { effect: 'c2a02d49', cameraRange: [0, 0], deathDelay: 0.1, systems: [], generators: [trail] } }
    const doc = { shot_effects: { weapons: {}, effects, grenades: { 2: { projectile: '1d92b3ea', flight: ['c2a02d49'] } } } }
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc), false)
    fx.hasGrenade(2)
    await Promise.resolve()
    await Promise.resolve()
    fx.begin()
    expect(fx.drawGrenade(2, new THREE.Vector3(4, 1, 2), 0.02, 7)).toBe(true)
    fx.end()
    expect(play).not.toHaveBeenCalled() // before its 0.05 s delay
    fx.begin()
    fx.drawGrenade(2, new THREE.Vector3(4, 1, 2), 0.25, 7)
    fx.end()
    expect(play).toHaveBeenCalledTimes(1)
    const [, gen, anchor, now] = play.mock.calls[0]
    expect(gen).toBe(trail)
    expect(now).toBeCloseTo(0.2)
    expect(new THREE.Vector3().setFromMatrixPosition(anchor).toArray()).toEqual([4, 1, 2])
    play.mockRestore()
    fx.dispose()
  })

  it('plays generators under the same keys as the built strings, memoized, and skips a one-shot particle play past its life', async () => {
    const trails = vi.spyOn(Trails.prototype, 'play').mockReturnValue(true)
    const gens = vi.spyOn(GeneratorPools.prototype, 'play').mockReturnValue(true)
    const root = new THREE.Group()
    const ctx = { root, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0), flashes: { add: () => {} }, ground: { version: 0, hitFace: () => null } } as unknown as ActionContext
    const trail = { kind: 'trail', delay: [0, 0], trail: { ints: {}, floats: {}, textures: {} } }
    const sparks = { kind: 'particles', name: 'sparks', delay: [0.1, 0.1], particles: { ints: {}, floats: {}, textures: {} } }
    const effects = { ...EFFECTS, d0000001: { effect: 'd0000001', cameraRange: [0, 0], deathDelay: 0, systems: [], generators: [trail, sparks] } }
    const doc = { shot_effects: { weapons: {}, effects, grenades: { 1: { projectile: '1d92b3ea', flight: [], roles: { detonationGround: 'd0000001' } } } } }
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc), false)
    fx.hasGrenade(1)
    await Promise.resolve()
    await Promise.resolve()
    const keys: string[] = []
    for (const [seed, age] of [[7, 0.5], [7, 0.6], [-123456789, 0.5], [2147483647, 3]] as const) {
      fx.begin()
      expect(fx.drawGrenadeDetonation(1, new THREE.Vector3(1, 2, 3), false, age, seed)).toBe(true)
      fx.end()
      keys.push(...trails.mock.calls.splice(0).map((c) => c[0]), ...gens.mock.calls.splice(0).map((c) => c[0]))
    }
    // The keys the built template strings gave (`${role}:${effect}:${gi}:${seed}:${rank}`), slot 400.
    expect(keys).toEqual([
      'impact:d0000001:0:7:400', 'impact:d0000001:1:7:400',
      'impact:d0000001:0:7:400', 'impact:d0000001:1:7:400',
      'impact:d0000001:0:-123456789:400', 'impact:d0000001:1:-123456789:400',
      'impact:d0000001:0:2147483647:400', 'impact:d0000001:1:2147483647:400',
    ])
    // Past its longest life a one-shot particle play is not made (GeneratorPools.play draws nothing for it).
    fx.begin()
    fx.drawGrenadeDetonation(1, new THREE.Vector3(1, 2, 3), false, GEN_PLAY_MAX + 0.1, 7)
    fx.drawGrenadeDetonation(1, new THREE.Vector3(1, 2, 3), false, 0.05, 7) // the sparks not started yet
    fx.end()
    expect(gens).not.toHaveBeenCalled()
    expect(trails.mock.calls.map((c) => c[0])).toEqual(['impact:d0000001:0:7:400', 'impact:d0000001:0:7:400'])
    // The memo: one string per play, the same every frame; a rank or seed it cannot number is built.
    const e = effects.d0000001 as unknown as Parameters<GameShotEffects['playKey']>[0]
    expect(fx.playKey(e, 'flight', 1, 5, 101)).toBe('flight:d0000001:1:5:101')
    expect(fx.playKey(e, 'flight', 1, 5, 101)).toBe(fx.playKey(e, 'flight', 1, 5, 101))
    expect(fx.playKey(e, 'flight', 1, 5, 4000)).toBe('flight:d0000001:1:5:4000')
    expect(fx.playKey(e, 'flight', 1, 5.5, 3)).toBe('flight:d0000001:1:5.5:3')
    expect(fx.playKey(e, 'firing', 0, -1, 0)).toBe('firing:d0000001:0:-1:0')
    trails.mockRestore()
    gens.mockRestore()
    expect(new GeneratorPools(new THREE.Group(), 'test').play('k', sparks as unknown as GeneratorEntry, {} as never, new THREE.Matrix4(), GEN_PLAY_MAX, 7, false)).toBe(false)
    fx.dispose()
  })

  it('drawEffect draws every system of a directly-supplied effect at a fixed point, world up as the normal (the Shroud Screen deploy shell)', async () => {
    const root = new THREE.Group()
    const ctx = { root, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const fx = new GameShotEffects(ctx, undefined, false)
    const shell: ShotEffect = { effect: '6e724bd2', cameraRange: [0, 0], deathDelay: 0, systems: [system('shell', 'root', 0.4, 0.4)] }
    const core = () => root.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.name === 'game-grenade-effect:shell')
    fx.begin()
    expect(fx.drawEffect(shell, new THREE.Vector3(2, 1, -3), 0.1, 11, 500)).toBe(true)
    fx.end()
    expect(core()[0]?.visible).toBe(true)
    const m = new THREE.Matrix4()
    core()[0].getMatrixAt(0, m)
    expect(new THREE.Vector3().setFromMatrixPosition(m).toArray()).toEqual([2, 1, -3])
    // null fx (nothing drawable in the library): false, nothing drawn.
    fx.begin()
    expect(fx.drawEffect(null, new THREE.Vector3(), 0.1, 11, 500)).toBe(false)
    fx.end()
    expect(core()[0]?.visible).toBe(false)
    fx.dispose()
  })

  it('prepareShots makes a weapon\'s firing, flight and impact pools before any shot, hidden and marked for the warm-up draw', async () => {
    const root = new THREE.Group()
    const ctx = { root, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(INDEX))
    await fx.prepareShots(['1a22fee6', 'aaaaaaaa'])
    const pools = root.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh)
    expect(pools.map((p) => p.name).sort()).toEqual(['game-shot-effect:core', 'game-shot-effect:muzzle', 'game-shot-effect:plume'])
    for (const p of pools) {
      expect(warmDrawn.has(p)).toBe(true)
      expect(p.visible).toBe(false)
      expect(p.count).toBe(0)
    }
    // A play reuses them.
    fx.begin()
    fx.draw({ e: { seed: 3 } as unknown as ShotFxEntry, key: '1a22fee6', xuid: null, firstPerson: false, from: new THREE.Vector3(), dir: new THREE.Vector3(1, 0, 0), age: 0.1, target: { point: new THREE.Vector3(10, 0, 0), normal: new THREE.Vector3(-1, 0, 0) } })
    fx.end()
    expect(root.children.filter((c) => c instanceof THREE.InstancedMesh)).toHaveLength(3)
    fx.dispose()
  })

  it('draws a firing effect\'s first-person-only system squished like the rig, its third-person one unsquished (oddball-fp-depth.md 1.2-1.4)', async () => {
    // The BR75's effe 54e44bf4: first-person systems at primary_trigger and the brake ports, third-person ones apart.
    const root = new THREE.Group()
    const ctx = { root, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const firing: ShotEffect = {
      effect: '54e44bf4', cameraRange: [0, 0], deathDelay: 0.1,
      systems: [system('fpFlame', 'ee18be86', 0.1, 0.07, { cameraMode: CAMERA_FIRST_PERSON }, 2), system('tpFlame', 'ee18be86', 0.05, 0.07, { cameraMode: CAMERA_THIRD_PERSON }, 2)],
    }
    const br75: WeaponShot = { ...SHOCK, firing: '54e44bf4', flight: [], impact: '' }
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>({ shot_effects: { weapons: { '2b1824d5': br75 }, effects: { '54e44bf4': firing } } }))
    await fx.prepareShots(['2b1824d5'])
    const material = (name: string) => (root.children.find((c) => c.name === `game-shot-effect:${name}`) as THREE.InstancedMesh).material as THREE.ShaderMaterial
    expect(material('fpFlame').defines.FIRST_PERSON_SQUISH).toBe('')
    expect(material('fpFlame').vertexShader).toContain('gl_Position.z = 0.85 * gl_Position.z - 0.15 * gl_Position.w;')
    expect(material('tpFlame').defines.FIRST_PERSON_SQUISH).toBeUndefined()
    fx.dispose()
  })

  it('prepareGrenades makes a grenade\'s detonation pools, not a first-person system (a grenade draws third person)', async () => {
    const root = new THREE.Group()
    const ctx = { root, weaponLibrary: () => '/api/weapons', cameraPosition: (out: THREE.Vector3) => out.set(0, 0, 0) } as unknown as ActionContext
    const blast: ShotEffect = {
      effect: 'b1a57000', cameraRange: [0, 0], deathDelay: 0,
      systems: [system('near', LOC_NORMAL, 1, 1, { cameraMode: CAMERA_FIRST_PERSON }), system('far', LOC_NORMAL, 1, 1)],
    }
    const glow: ShotEffect = { effect: 'e633fce7', cameraRange: [0, 0], deathDelay: 0, systems: [system('glow', LOC_NORMAL, 1, 1)] }
    const doc = { shot_effects: { weapons: {}, effects: { b1a57000: blast, e633fce7: glow }, grenades: {
      0: { projectile: '580b8831', flight: [], roles: { detonationAirborne: 'b1a57000' } },
      1: { projectile: 'caaadcb0', flight: [], idle: ['e633fce7'] },
    } } }
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc), false)
    await fx.prepareGrenades([0, 5])
    expect(root.children.filter((c) => c instanceof THREE.InstancedMesh).map((c) => c.name)).toEqual(['game-grenade-effect:far'])
    // A grenade lying on a dispenser plays its idle effect from the first frame.
    await fx.prepareGrenades([], [1])
    expect(root.children.filter((c) => c instanceof THREE.InstancedMesh).map((c) => c.name)).toEqual(['game-grenade-effect:far', 'game-grenade-effect:glow'])
    // 'all': every rank's idle effects (the resting set is empty before the props pose); made once.
    await fx.prepareGrenades([], 'all')
    expect(root.children.filter((c) => c instanceof THREE.InstancedMesh)).toHaveLength(2)
    fx.dispose()
  })

  it('draws no firing effect without a drawn weapon (no shape outside a drawn barrel)', async () => {
    const s = await setup()
    s.at(0.1, '1a22fee6', null)
    expect(s.count('muzzle')).toBe(0)
    expect(s.count('plume')).toBe(1)
    s.fx.dispose()
  })
})

describe('firingLights: a staged shot takes its weapon\'s own firing light, and none without one', () => {
  it('adds the firing effect\'s light at the drawn weapon\'s marker, nothing for a firing effect without a light', async () => {
    const fn = (min: number, max: number) => ({ input: 0, function: { input: 0, rangeInput: 0, type: 0, min, max } })
    const light = { light: '301ce89b', event: 0, start: 0, delay: [0, 0], duration: [0.2, 0.2], camera: 0, offset: [0, 0, 0], flags: 0, override: 0,
      color: { ...fn(0, 0), colors: [[0.1, 0.77, 0.08]] }, intensity: fn(3, 3), radius: fn(2, 2) }
    const effects: Record<string, ShotEffect> = {
      lit: { effect: 'lit', cameraRange: [0, 0], deathDelay: 0, systems: [], lights: [light] } as unknown as ShotEffect,
      dark: { effect: 'dark', cameraRange: [0, 0], deathDelay: 0, systems: [] },
    }
    const shot = (firing: string): WeaponShot => ({ ...SHOCK, firing, flight: [], markers: { ee18be86: [[0.5, 0, 0]] } })
    const doc = { shot_effects: { weapons: { lit: shot('lit'), dark: shot('dark') }, effects } }
    const model = new THREE.Object3D()
    model.position.set(10, 2, 3)
    const add = vi.fn()
    const ctx = { root: new THREE.Group(), weaponLibrary: () => '/api/weapons', drawnWeapon: () => ({ model, source: model }), flashes: { add } } as unknown as ActionContext
    const fx = new GameShotEffects(ctx, () => Promise.resolve<unknown>(doc), false)
    fx.has('lit')
    await Promise.resolve()
    await Promise.resolve()
    const g = (key: string, age: number) => ({ e: { seed: 1 } as unknown as ShotFxEntry, key, xuid: 'A', firstPerson: false, from: new THREE.Vector3(), dir: new THREE.Vector3(1, 0, 0), age })
    fx.firingLights(g('dark', 0.05))
    expect(add).not.toHaveBeenCalled()
    fx.firingLights(g('lit', 0.05))
    expect(add).toHaveBeenCalledTimes(1)
    const [at, , intensity, range] = add.mock.calls[0] as [THREE.Vector3, THREE.Color, number, number]
    expect(at.x).toBeCloseTo(10.5)
    expect(intensity).toBeCloseTo(Math.PI * 3)
    expect(range).toBeCloseTo(2)
    // Past its event the light is out.
    fx.firingLights(g('lit', 0.5))
    expect(add).toHaveBeenCalledTimes(1)
    fx.dispose()
  })
})

describe('shot effect frames and timing', () => {
  it('reads the table and drops malformed weapons', () => {
    expect(parseShotEffects({ schema: 10 })).toBeNull()
    const t = parseShotEffects(INDEX)!
    expect(Object.keys(t.weapons)).toEqual(['1a22fee6'])
    expect(Object.keys(t.effects)).toHaveLength(3)
    // A library before schema 12 has no grenades; a malformed entry is dropped.
    expect(t.grenades).toEqual({})
    const g = parseShotEffects({ shot_effects: { ...(INDEX as { shot_effects: object }).shot_effects, grenades: { 1: { projectile: '6071a622', flight: ['5740a83d'] }, 2: { projectile: 'x' } } } })!
    expect(g.grenades).toEqual({ 1: { projectile: '6071a622', flight: ['5740a83d'], idle: [] } })
    // The equipment's resting effects (schema 41): the plasma's e633fce7.
    const r = parseShotEffects({ shot_effects: { ...(INDEX as { shot_effects: object }).shot_effects, grenades: { 1: { projectile: '6071a622', flight: ['5740a83d'], idle: ['e633fce7'] } } } })!
    expect(r.grenades[1].idle).toEqual(['e633fce7'])
  })

  it('reads the depleted loop (schema 65) and leaves it out when absent or malformed', () => {
    const base = (INDEX as { shot_effects: object }).shot_effects
    expect(parseShotEffects(INDEX)!.shieldDepleted).toBeUndefined()
    expect(parseShotEffects({ shot_effects: { ...base, shieldDepleted: { effect: 3 } } })!.shieldDepleted).toBeUndefined()
    const d = parseShotEffects({ shot_effects: { ...base, shieldDepleted: { effect: '5f5e948b', locations: { '54b94882': 'fx_root', aac8ebce: 'aac8ebce', bad: 4 } } } })!.shieldDepleted
    expect(d).toEqual({ effect: '5f5e948b', locations: { '54b94882': 'fx_root', aac8ebce: 'aac8ebce' } })
  })

  it('reads the break effect (schema 68) and leaves it out when absent or malformed', () => {
    const base = (INDEX as { shot_effects: object }).shot_effects
    expect(parseShotEffects(INDEX)!.shieldBreak).toBeUndefined()
    expect(parseShotEffects({ shot_effects: { ...base, shieldBreak: { locations: {} } } })!.shieldBreak).toBeUndefined()
    const b = parseShotEffects({ shot_effects: { ...base, shieldBreak: { effect: '85659616', locations: { c510bc96: 'fx_root' } } } })!.shieldBreak
    expect(b).toEqual({ effect: '85659616', locations: { c510bc96: 'fx_root' } })
  })

  it('reads the translocator entry (schema 58) and leaves it out when absent or malformed', () => {
    const base = (INDEX as { shot_effects: object }).shot_effects
    expect(parseShotEffects(INDEX)!.translocator).toBeUndefined()
    expect(parseShotEffects({ shot_effects: { ...base, translocator: { anchor: 3 } } })!.translocator).toBeUndefined()
    const tl = parseShotEffects({
      shot_effects: {
        ...base,
        translocator: {
          equipment: 'a1344fc2', anchor: '8d85ecff', anchorMarkers: { c510bc96: [0, 0.5, 0] },
          anchorEffects: [{ effect: '6f791d23', marker: 'c510bc96', scaleA: '#49270d9e', scaleB: '#0d1f8498' }, { marker: 'x' }],
          ownerMarker: 'c510bc96', anchorInitiateMarker: '794a44d7', roles: { anchorInitiateTeleport: 'c0a24219' },
        },
      },
    })!.translocator!
    expect(tl.anchorEffects.map((e) => e.effect)).toEqual(['6f791d23'])
    expect(tl.anchorFunctions).toEqual([])
    expect(tl.roles.anchorInitiateTeleport).toBe('c0a24219')
  })

  it('lives a flight to range, then the longer of the flight death delay and the impact', () => {
    const t = parseShotEffects(INDEX)!
    // 100 u at 50 u/s, then the impact's 1.3 s event and 0.5 s life.
    expect(shotSeconds(t, SHOCK)).toBeCloseTo(2 + 1.8)
    // A pull of three at 60 a second adds its last round's 2/60 s.
    const burst = { ...SHOCK, shotsPerFire: [3, 3] as [number, number], roundsPerSecond: [60, 60] as [number, number] }
    expect(burstSpec(burst)).toEqual({ shots: 3, roundsPerSecond: 60 })
    expect(burstSpec(SHOCK)).toBeNull()
    expect(shotSeconds(t, burst)).toBeCloseTo(2 / 60 + 2 + 1.8)
  })

  it('builds a frame along its X, Y the world up made perpendicular', () => {
    const m = frameAlong(new THREE.Vector3(1, 2, 3), new THREE.Vector3(0, 0, 2), new THREE.Matrix4())
    const x = new THREE.Vector3()
    const y = new THREE.Vector3()
    const z = new THREE.Vector3()
    m.extractBasis(x, y, z)
    expect(x.toArray()).toEqual([0, 0, 1])
    expect(y.y).toBeCloseTo(1)
    // Right-handed: Z = X x Y.
    expect(z.x).toBeCloseTo(-1)
    // Straight up: another perpendicular.
    frameAlong(new THREE.Vector3(), new THREE.Vector3(0, 1, 0), m).extractBasis(x, y, z)
    expect(Math.abs(x.dot(y))).toBeLessThan(1e-9)
  })

  it('orients the impact locations along the normal, the flight and its reflection', () => {
    const n = new THREE.Vector3(0, 1, 0)
    const d = new THREE.Vector3(1, -1, 0).normalize()
    const out = new THREE.Vector3()
    expect(impactAxis(LOC_NORMAL, n, d, out).toArray()).toEqual([0, 1, 0])
    expect(impactAxis(LOC_FORWARD, n, d, out).y).toBeCloseTo(-Math.SQRT1_2)
    expect(impactAxis(LOC_REFLECTION, n, d, out).y).toBeCloseTo(Math.SQRT1_2)
  })

  it('feeds the camera distance over the effect camera range', () => {
    const e = EFFECTS['9f69be2d']
    expect(cameraInput(e, 0)).toBe(0)
    expect(cameraInput(e, 60.5)).toBeCloseTo(0.5)
    expect(cameraInput(e, 500)).toBe(1)
    // An unset range saturates past its start (INFERRED, camera-distance-curve.md).
    expect(cameraInput({ ...EFFECTS['136580d8'], cameraRange: [0, 0] }, 30)).toBe(1)
  })

  it('maps the normalized distance through the effect camera curve and a system range override', () => {
    const base = EFFECTS['9f69be2d']
    const curve = (type: number, min: number, max: number) => ({ input: 0, rangeInput: 0, type, min, max })
    // The pit's spray 6d4e3b65: unset range, constant-1 curve: feeds 1 at any distance.
    const constant = { ...base, cameraRange: [0, 0] as [number, number], cameraCurve: curve(1, 1, 1) }
    expect(cameraInput(constant, 0)).toBe(1)
    expect(cameraInput(constant, 12)).toBe(1)
    // An inverted identity (1 -> 0) over [1, 120].
    const inverted = { ...base, cameraCurve: curve(0, 1, 0) }
    expect(cameraInput(inverted, 0)).toBe(1)
    expect(cameraInput(inverted, 60.5)).toBeCloseTo(0.5)
    expect(cameraInput(inverted, 500)).toBe(0)
    // A system's own range replaces the effect's.
    const sys = { ...base.systems[0], cameraRange: [0, 10] as [number, number] }
    expect(cameraInput(base, 5, sys)).toBeCloseTo(0.5)
  })

  it('feeds the Frag blasts (61b3e97b, 5251a763) their decoded curve: identity 0 -> 1 over [1, 120]', () => {
    // Both decoders read it (himap litProprieteParticule, export cameraCurve; the Library's
    // ParticleEffect.CameraCurve, libtool effect -json): type 0, min 0, max 1, LOD 0 range [1, 120].
    const frag = { ...EFFECTS['9f69be2d'], effect: '61b3e97b', cameraRange: [1, 120] as [number, number], cameraCurve: { input: 0, rangeInput: 0, type: 0, min: 0, max: 1 } }
    expect(cameraInput(frag, 2)).toBeCloseTo(1 / 119, 6)
    expect(cameraInput(frag, 6)).toBeCloseTo(5 / 119, 6)
    expect(cameraInput(frag, 12)).toBeCloseTo(11 / 119, 6)
    expect(cameraInput(frag, 30)).toBeCloseTo(29 / 119, 6)
  })
})

describe('markerTurn: an effect frame from a marker rotation and the model heading', () => {
  const x = () => new THREE.Vector3(1, 0, 0)
  it('the anchor damage_location (x turned up about GLB z) emits upward', () => {
    const q = markerTurn([0, 0, Math.SQRT1_2, Math.SQRT1_2], 0, new THREE.Quaternion())!
    const v = x().applyQuaternion(q)
    expect(v.y).toBeCloseTo(1)
  })
  it('an upright marker keeps x level and turns it with the heading (Halo yaw 90: Halo +y, three -z)', () => {
    const q = markerTurn([0, 0, 0, 1], 90, new THREE.Quaternion())!
    const v = x().applyQuaternion(q)
    expect(v.y).toBeCloseTo(0)
    expect(v.z).toBeCloseTo(-1)
  })
  it('null without a rotation (an older library)', () => {
    expect(markerTurn(undefined, 0, new THREE.Quaternion())).toBeNull()
  })
})

describe('nearFadeEnd: how far a camera keeps to see an effect clear of its near fades', () => {
  const sys = (nearFade: [number, number] | undefined, flags = 0, cameraMode = 0) =>
    ({ nearFade, flags, cameraMode }) as unknown as ShotEffect['systems'][number]
  it('is the largest near cutoff + range among the shown systems (the Frag 5251a763: 4.5 u, its lit smoke)', () => {
    const fx = { systems: [sys([0.25, 5]), sys([1, 1.5]), sys([2, 2.5]), sys(undefined)] } as unknown as ShotEffect
    expect(nearFadeEnd(fx)).toBeCloseTo(5.25)
    const cloud = { systems: [sys([1, 1.5]), sys([2, 2.25]), sys([2, 2.5])] } as unknown as ShotEffect
    expect(nearFadeEnd(cloud)).toBeCloseTo(4.5)
  })
  it('leaves out a fade its flags disable (bit 21) and a system the third-person view does not show', () => {
    const fx = { systems: [sys([2, 2.5], 1 << 21), sys([3, 3], 0, 1), sys([1, 1])] } as unknown as ShotEffect
    expect(nearFadeEnd(fx)).toBeCloseTo(2)
    expect(nearFadeEnd(undefined)).toBe(0)
  })
})
describe('shotEmitterFrame: a shot system drawn in its emitter frame (relative direction, world orientation)', () => {
  const sys = (relativeAngles: number[][] | undefined, flags = 0) =>
    ({ flags, emitter: { relativeAngles, properties: {} } }) as unknown as ShotEffect['systems'][number]
  const at = new THREE.Matrix4().makeTranslation(1, 2, 3)
  it('keeps the location frame for a system without a turn', () => {
    expect(shotEmitterFrame(sys(undefined), at)).toBe(at)
    expect(shotEmitterFrame(sys([[0, 0, 0], [0, 0, 0]]), at)).toBe(at)
  })
  it('turns the location frame by relative angles A (a yaw of pi/2: the emitter X onto the view -Z)', () => {
    const m = shotEmitterFrame(sys([[Math.PI / 2, 0, 0], [0, 0, 0]]), at)
    const x = new THREE.Vector3(1, 0, 0).transformDirection(m)
    expect(x.x).toBeCloseTo(0)
    expect(x.z).toBeCloseTo(-1)
    expect(new THREE.Vector3().setFromMatrixPosition(m).toArray()).toEqual([1, 2, 3])
  })
  it('replaces the rotation with the world frame for system flags bit 10 (emitter X up)', () => {
    const m = shotEmitterFrame(sys(undefined, 1 << 10), at)
    const x = new THREE.Vector3(1, 0, 0).transformDirection(m)
    expect(x.y).toBeCloseTo(1)
  })
})

describe('activateEffectEnd', () => {
  it('cuts an activate effect at its ability deactivation unless secondary flag 26 keeps it', () => {
    // The Repulsor: ability 0.2 s, bit 26 clear; its 0.5 s first-person systems stop at 0.2 s.
    const repulsor = parseShieldBody({ effect: '79e2aacd', locations: {}, abilitySeconds: 0.2 })!
    expect(activateEffectEnd(repulsor, 0.6)).toBeCloseTo(0.2)
    // Active Camo: ability 1.5 s, bit 26 set; its slam at 1.1 s plays out to the effect's own end.
    const camo = parseShieldBody({ effect: 'b6c254ee', locations: {}, abilitySeconds: 1.5, livesAfterDeactivation: true })!
    expect(activateEffectEnd(camo, 2.7)).toBeCloseTo(2.7)
    // No timed deactivation (the Threat Sensor's -1, not exported): the effect's own length.
    expect(activateEffectEnd(parseShieldBody({ effect: '242a1fb1', locations: {}, abilitySeconds: -1 })!, 1)).toBe(1)
  })
})

describe('parseShieldBody armsMarkers', () => {
  it('keeps the first-person arms markers an activate effect names, by marker key', () => {
    const camo = parseShieldBody({
      effect: 'b6c254ee',
      locations: { '837cc441': '837cc441', c510bc96: 'fx_root' },
      armsMarkers: {
        '837cc441': [{ bone: 'b_l_hand', position: [0.0005, -0.002, 0.0196], rotation: [0, 0, 0, 1] }],
        fx_root: [{ bone: 'b_pedestal', position: [-0.0094, 0, 0], rotation: [0, 0, 0, 1] }],
        broken: [{ bone: '', position: [0, 0, 0], rotation: [0, 0, 0, 1] }],
      },
    })!
    expect(camo.armsMarkers?.get('837cc441')?.[0]?.bone).toBe('b_l_hand')
    expect(camo.armsMarkers?.get('fx_root')?.[0]?.p.x).toBeCloseTo(-0.0094)
    expect(camo.armsMarkers?.has('broken')).toBe(false)
    // A shield body effect carries none.
    expect(parseShieldBody({ effect: '85659616', locations: {} })!.armsMarkers).toBeUndefined()
  })
})

describe('carried child effects (schema 135)', () => {
  it('parses a carrier apart from the drawn systems and lists the children each once', () => {
    const sys = (flags: number, effects?: string[]) => ({
      location: '00000000', event: 2, eventFlags: 0, eventDuration: [1, 1], coordinateSystem: 0, cameraMode: 0, flags, sizeScale: 1,
      emitter: { flags: 0, appearance: 0, particleFlags: 0, shape: 0, axisScale: [0, 0, 0], direction: [0, 0, 1], startingInterpolant: [0, 0, 0], billboard: 0, properties: {}, ...(effects ? { effects } : {}) },
      render: { appearance: 0, blendMode: 0, shader: '', program: '', constants: {}, textures: [] }, particle: 'c862e267',
    })
    const t = parseShotEffectsCarried({ shot_effects: { weapons: {}, grenades: {}, effects: {
      ab351e9c: { effect: 'ab351e9c', cameraRange: [0, 100], deathDelay: 0, systems: [sys(0x00400080, ['187ef3ed', '187ef3ed']), sys(0)] },
    } } })
    const fx = t?.effects.ab351e9c
    expect(fx?.systems).toHaveLength(1)
    expect(fx?.carriers).toHaveLength(1)
    expect(carriedIds(fx!)).toEqual(['187ef3ed'])
  })
})
