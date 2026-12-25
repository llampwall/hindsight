// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Tests: the held weapons' idle effects layer — drawn on the holder's drawn weapon in third person,
 * on the rig's marker in first person, each system in its own view, off with the Shots switch,
 * while reloading and while scoped (first-person systems).
 */
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import { testReplayDoc } from '../test/testDoc'
import type { Action3dInputs } from './action3dInputs'
import type { ActionContext } from './actionScene3d'
import { warmDrawn } from './compileReady3d'
import type { PlacedObjective } from './objectives3d'
import { partFrame, particleMesh, smoothNormals, WeaponIdleEffects3dLayer } from './weaponIdleEffects3d'
import { GeneratorPools } from './particleGenerators3d'
import { Trails } from './trailGenerators3d'
import {
  CAMERA_FIRST_PERSON,
  CAMERA_THIRD_PERSON,
  FN_CONSTANT,
  SYSTEM_NO_ADS,
  magazineFraction,
  needsMagazine,
  simulateSystem,
  type EffectInputs,
  type IdleEffect,
  type IdleSystem,
  type LiveParticle,
} from './weaponIdleEffects3dModel'

const TEXTURES = [
  { name: 'baseTexture', file: 'fx-a119e9dd.png', layers: 4, srgb: true, signed: false },
  { name: 'alphaMap', file: 'fx-a119e9dd.png', layers: 4, srgb: true, signed: false },
  { name: 'paletteTexture', file: 'fx-b5c0b591.png', layers: 1, srgb: true, signed: false },
]

/** A sprite system: three particles living the whole event, perpendicular to the barrel. */
function system(cameraMode: number, flags: number): IdleSystem {
  const k = (v: number) => ({ type: FN_CONSTANT, input: 1, rangeInput: 3, min: v, max: v })
  return {
    location: '55990be4', event: 0, eventFlags: 0, eventDuration: [1, 1], coordinateSystem: 1, cameraMode, flags,
    sizeScale: 1, particle: cameraMode === CAMERA_FIRST_PERSON ? 'fp' : 'tp',
    emitter: {
      flags: 0, appearance: 0, particleFlags: 0, shape: 10, axisScale: [0.045, 0, 1], direction: [1, 0, 0],
      startingInterpolant: [0, 0, 0], billboard: 3,
      properties: { startingCount: k(3), lifespan: k(1), size: k(0.02), intensity: k(200), tint: { ...k(0), color: [1, 1, 1] } },
    },
    render: { appearance: 0, blendMode: 9, shader: '9b1c511e', textures: TEXTURES, constants: { baseTexture_texture_frameCount: [4], useAlphaMapRed: [1] } },
  }
}

const INDEX = {
  idle_effects: {
    '1a22fee6': [{
      effect: '1e471031', scaleA: 'fx_ready', scaleB: '#118a9c27',
      functions: [
        { import: 'ready', default: 1, export: 'fx_ready', turnOffWith: 'fx_reloading' },
        { import: 'is_reloading', default: 1, export: 'fx_reloading', turnOffWith: 'fx_ammo', invert: true },
        { import: 'primary_ammunition', default: 1, export: 'fx_ammo' },
        { import: 'camo', default: 1, export: '#118a9c27', invert: true },
      ],
      markers: { '55990be4': [[0.306, 0.044, 0]] },
      systems: [system(CAMERA_FIRST_PERSON, SYSTEM_NO_ADS), system(CAMERA_THIRD_PERSON, 0)],
    }],
  },
}

function track(slot: number, xuid: string) {
  return { slot, team: 0, xuid, startFrame: 0, endFrame: 1000, points: [{ t: 0, x: 0, y: 0, z: 0 }, { t: 1000, x: 4, y: 0, z: 0 }] }
}

/** A (slot 512) holds a Shock Rifle, B (slot 513) another weapon, from birth loadouts. */
function shockDoc(over: Parameters<typeof testReplayDoc>[0] = {}): ReplayDocumentReady {
  return testReplayDoc({
    frameIntervalMs: 100,
    tracks: [track(512, 'A'), track(513, 'B')],
    loadouts: [
      { t: 0, slot: 512, w: ['0x1A22FEE6', '0xBBBB'], src: 'birth', k: [0, 1] },
      { t: 0, slot: 513, w: ['0xAAAA', '0xBBBB'], src: 'birth', k: [0, 1] },
    ],
    ...over,
  })
}

interface Setup {
  doc?: ReplayDocumentReady
  /** The rendering camera's world position (ctx.cameraPosition); absent: none. */
  camera?: [number, number, number]
  shots?: boolean
  firstPerson?: boolean
  scoped?: boolean
  anchor?: boolean
  index?: unknown
  /** The objects the objectives layer placed this frame (`placedObjects`); absent: no objectives layer. */
  placed?: PlacedObjective[]
}

async function layerFor(o: Setup = {}) {
  const root = new THREE.Group()
  const model = new THREE.Object3D()
  model.position.set(10, 2, 3)
  const drawn = vi.fn((xuid: string) => (xuid === 'A' || xuid === 'B' ? { model, source: model } : null))
  const anchor = vi.fn((_key: string, _marker: string, out: THREE.Matrix4) => {
    out.makeTranslation(1, 1, 1)
    return o.anchor ?? true
  })
  const flashes = { add: vi.fn() }
  const ctx = {
    doc: o.doc ?? shockDoc(),
    root,
    flashes,
    inputs: () => ({ show: { shots: o.shots ?? true }, framesPerSecond: 10, locale: 'en' } as unknown as Action3dInputs),
    drawnWeapon: drawn,
    firstPersonSlot: () => (o.firstPerson ? 512 : null),
    scopeMounted: () => o.scoped ?? false,
    weaponLibrary: () => '/api/weapons',
    firstPersonEffectAnchor: anchor,
    cameraPosition: (out: THREE.Vector3) => (o.camera ? out.set(...o.camera) : null),
    weaponClipSeconds: (_key: string, action: string) => (action === 'reload_full' ? 2 : action === 'ready' ? 0.5 : null),
  } as unknown as ActionContext
  const placed = o.placed
  const layer = new WeaponIdleEffects3dLayer(ctx, () => Promise.resolve<unknown>(o.index ?? INDEX), undefined, placed ? { placedObjects: () => placed } : undefined)
  layer.update(50) // starts the index read
  await Promise.resolve()
  await Promise.resolve()
  const pools = () => root.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh)
  const drawnCount = (name: string) => pools().filter((p) => p.name === `weapon-idle-effect:${name}`).reduce((n, p) => n + (p.visible ? p.count : 0), 0)
  return { layer, drawn, anchor, pools, drawnCount, flashes }
}

describe('WeaponIdleEffects3dLayer', () => {
  it('plays both generator kinds at their own marker or the attachment fallback', async () => {
    const points: number[] = [], trailPoints: number[] = []
    const particle = vi.spyOn(GeneratorPools.prototype, 'play').mockImplementation((_k, _g, _f, anchor) => { points.push(new THREE.Vector3().setFromMatrixPosition(anchor).x); return true })
    const trail = vi.spyOn(Trails.prototype, 'play').mockImplementation((_k, _g, anchor) => { trailPoints.push(new THREE.Vector3().setFromMatrixPosition(anchor).x); return true })
    const fx = INDEX.idle_effects['1a22fee6'][0]
    const index = { idle_effects: { '1a22fee6': [{ ...fx, marker: 'root', markers: { root: [[0, 0, 0]], part: [[1, 0, 0], [2, 0, 0]] },
      systems: [], generators: [{ kind: 'particles', location: 'part' }, { kind: 'trail', location: 'missing' }] }] } }
    const { layer } = await layerFor({ index })
    layer.update(50)
    expect(particle).toHaveBeenCalledTimes(2)
    expect(trail).toHaveBeenCalledTimes(1)
    expect(points).toEqual([11, 12])
    expect(trailPoints).toEqual([10])
    layer.dispose()
    particle.mockRestore(); trail.mockRestore()
  })
  it('turns a generator by its part orientation, not a world-up stand-in (the Oddball sparks 6182862e)', async () => {
    const directions: THREE.Vector3[] = []
    const particle = vi.spyOn(GeneratorPools.prototype, 'play').mockImplementation((_k, _g, _f, anchor) => {
      directions.push(new THREE.Vector3(1, 0, 0).transformDirection(anchor)); return true
    })
    const fx = INDEX.idle_effects['1a22fee6'][0]
    const makeIndex = (gen: Record<string, unknown>) => ({ idle_effects: { '1a22fee6': [{ ...fx, marker: 'root', markers: { root: [[0, 0, 0]] }, markerRotations: { root: [[0, 0, 0, 1]] }, systems: [], generators: [{ kind: 'particles', location: '54b94882', ...gen }] }] } })
    const a = await layerFor({ index: makeIndex({ partOrientation: [0, Math.PI / 2, 0] }) }); a.layer.update(50); a.layer.dispose()
    const b = await layerFor({ index: makeIndex({}) }); b.layer.update(50); b.layer.dispose()
    expect(directions[0].y).toBeCloseTo(1)
    expect(directions[1].x).toBeCloseTo(1)
    particle.mockRestore()
  })
  it('draws the third-person systems on the drawn rifle, at its marker, and asks nothing of other weapons', async () => {
    const { layer, drawn, drawnCount, pools } = await layerFor()
    layer.update(50)
    expect(drawnCount('tp')).toBe(3)
    expect(drawnCount('fp')).toBe(0)
    expect(drawn).not.toHaveBeenCalledWith('B')
    // In world space: the model's position plus the marker, plus the particle's spread along the barrel
    // (a cylinder: +-the X scale, 0.045; decoded, dispatcher 0x14099e27c).
    const m = new THREE.Matrix4()
    const tp = pools().find((p) => p.name === 'weapon-idle-effect:tp')!
    tp.getMatrixAt(0, m)
    const at = new THREE.Vector3().setFromMatrixPosition(m)
    expect(at.x).toBeGreaterThanOrEqual(10.306 - 0.045 - 1e-6)
    expect(at.x).toBeLessThanOrEqual(10.306 + 0.045 + 1e-6)
    expect(at.y).toBeCloseTo(2.044)
    expect(at.z).toBeCloseTo(3)
    layer.dispose()
  })

  it('turns a system by its relative angles (the Shock Rifle arcs\' roll about the barrel)', async () => {
    const fx = INDEX.idle_effects['1a22fee6'][0]
    const rolled = system(CAMERA_THIRD_PERSON, 0)
    rolled.emitter.startingInterpolant = [0, 0.1, 0]
    rolled.emitter.relativeAngles = [[0, 0, Math.PI / 2], [0, 0, 0]]
    const index = { idle_effects: { '1a22fee6': [{ ...fx, systems: [rolled] }] } }
    const { layer, pools } = await layerFor({ index })
    layer.update(50)
    const m = new THREE.Matrix4()
    pools().find((p) => p.name === 'weapon-idle-effect:tp')!.getMatrixAt(0, m)
    const at = new THREE.Vector3().setFromMatrixPosition(m)
    // The offset 0.1 up (GLB y) rolled a quarter about the barrel (X) lies across it (GLB z).
    expect(at.y).toBeCloseTo(2.044)
    expect(Math.abs(at.z - 3)).toBeCloseTo(0.1)
    layer.dispose()
  })

  it('lights the effect\'s cheap lights in their own view, at the attachment marker, but not a run-time colored one', async () => {
    const fx = INDEX.idle_effects['1a22fee6'][0]
    const fn = (v: number) => ({ input: 0, function: { type: FN_CONSTANT, input: 0, rangeInput: 0, min: v, max: v } })
    const light = (name: string, camera: number, override = 0) => ({
      light: name, event: 0, start: 0, delay: [0, 0], duration: [1, 1], camera, offset: [0, 0, 0], flags: 0, override,
      color: { ...fn(1), colors: [[0.23, 0.5, 0.96]] }, intensity: fn(0.0125), radius: fn(0.25),
    })
    const index = { idle_effects: { '1a22fee6': [{ ...fx, marker: 'ee18be86', markers: { ...fx.markers, ee18be86: [[0.2, 0, 0]] },
      lights: [light('fp', CAMERA_FIRST_PERSON), light('tp', CAMERA_THIRD_PERSON), light('team', CAMERA_THIRD_PERSON, 3)] }] } }
    const { layer, flashes } = await layerFor({ index })
    flashes.add.mockClear()
    layer.update(50)
    expect(flashes.add).toHaveBeenCalledTimes(1)
    const [pos, color, intensity, radius] = flashes.add.mock.calls[0] as [THREE.Vector3, THREE.Color, number, number]
    expect(pos.x).toBeCloseTo(10.2)
    expect(color.b).toBeCloseTo(0.96)
    expect(intensity).toBeCloseTo(Math.PI * 0.0125)
    expect(radius).toBeCloseTo(0.25)
    layer.dispose()
  })

  it('draws the first-person systems on the rig marker instead, and none while scoped', async () => {
    const fp = await layerFor({ firstPerson: true })
    fp.layer.update(50)
    expect(fp.drawnCount('fp')).toBe(3)
    expect(fp.drawnCount('tp')).toBe(0)
    expect(fp.anchor).toHaveBeenCalledWith('1a22fee6', '55990be4', expect.any(THREE.Matrix4), 0)
    fp.layer.dispose()
    const scoped = await layerFor({ firstPerson: true, scoped: true })
    scoped.layer.update(50)
    expect(scoped.drawnCount('fp')).toBe(0)
    scoped.layer.dispose()
    const hidden = await layerFor({ firstPerson: true, anchor: false })
    hidden.layer.update(50)
    expect(hidden.drawnCount('fp')).toBe(0)
    // The console hook lists the system with no particles, and its holder.
    const rows = (window as unknown as { __it3dIdleEffects?: { key: string; slot: number; particles: number }[] }).__it3dIdleEffects ?? []
    expect(rows).toContainEqual(expect.objectContaining({ key: '1a22fee6:1e471031:0', slot: 512, particles: -1 }))
    hidden.layer.dispose()
  })

  it('draws a placed objective object\'s third-person systems at its marker on the placed copy, in any view', async () => {
    const fx = INDEX.idle_effects['1a22fee6'][0]
    const ball = (camera: number, particle: string) => ({ ...system(camera, 0), particle })
    // The Oddball's attachment: no weapon function gates it (its scale is fixed by the data).
    const index = { idle_effects: { ...INDEX.idle_effects, '0017592c': [{ ...fx, effect: 'bfcde6cd', scaleA: '', scaleB: '', functions: [],
      systems: [ball(CAMERA_THIRD_PERSON, 'ball'), ball(CAMERA_FIRST_PERSON, 'ballfp')] }] } }
    const object = new THREE.Object3D()
    object.position.set(20, 1, 0)
    const placed: PlacedObjective[] = [{ key: '0017592c', object, variant: null, ink: null }]
    for (const firstPerson of [false, true]) {
      const { layer, drawnCount, pools } = await layerFor({ index, placed, firstPerson })
      layer.update(50)
      expect(drawnCount('ball')).toBe(3)
      expect(drawnCount('ballfp')).toBe(0)
      const m = new THREE.Matrix4()
      pools().find((p) => p.name === 'weapon-idle-effect:ball')!.getMatrixAt(0, m)
      const at = new THREE.Vector3().setFromMatrixPosition(m)
      expect(Math.abs(at.x - 20.306)).toBeLessThanOrEqual(0.045 + 1e-6)
      expect(at.y).toBeCloseTo(1.044)
      layer.dispose()
    }
  })

  it('draws nothing on a placed object of another variant than the effect\'s', async () => {
    const fx = INDEX.idle_effects['1a22fee6'][0]
    const index = { idle_effects: { '2a392328': [{ ...fx, scaleA: '', scaleB: '', functions: [], variants: ['f6bae26f'], drawnVariant: '42c9679f',
      systems: [{ ...system(CAMERA_THIRD_PERSON, 0), particle: 'flag' }] }] } }
    const object = new THREE.Object3D()
    const off = await layerFor({ index, placed: [{ key: '2a392328', object, variant: null, ink: null }] })
    off.layer.update(50)
    expect(off.drawnCount('flag')).toBe(0)
    off.layer.dispose()
    const on = await layerFor({ index, placed: [{ key: '2a392328', object, variant: 'f6bae26f', ink: null }] })
    on.layer.update(50)
    expect(on.drawnCount('flag')).toBe(3)
    on.layer.dispose()
  })

  it('draws a flag\'s team variant, tinted by its ink, without the systems the banner dressing draws', async () => {
    const fx = INDEX.idle_effects['1a22fee6'][0]
    const sys = (particle: string) => ({ ...system(CAMERA_THIRD_PERSON, 0), particle })
    // The flag's effects carry no functions (null in the index) and scale by the engine's `one`.
    const effect = (variant: string, particles: string[]) => ({ ...fx, scaleA: '#869186cc', scaleB: '#869186cc', functions: null,
      variants: [variant], drawnVariant: '42c9679f', systems: particles.map(sys) })
    const index = { idle_effects: { '2a392328': [
      effect('f6bae26f', ['glow', '89299b6f']),
      effect('6565cd0e', ['glow', '89299b6f', 'e40c5d9f', '5653df7d']),
    ] } }
    const ink = new THREE.Color(0.5, 0.25, 1)
    const placed: PlacedObjective[] = [{ key: '2a392328', object: new THREE.Object3D(), variant: '6565cd0e', ink }]
    const { layer, drawnCount, pools } = await layerFor({ index, placed })
    layer.update(50)
    expect(drawnCount('glow')).toBe(3) // cobra's only: the neutral effect stays off
    for (const banner of ['89299b6f', 'e40c5d9f', '5653df7d']) expect(drawnCount(banner)).toBe(0)
    const glow = pools().find((p) => p.name === 'weapon-idle-effect:glow')!
    const color = glow.geometry.getAttribute('aColor')
    const g = color.getX(0) / ink.r
    expect(g).toBeGreaterThan(0)
    expect(color.getY(0)).toBeCloseTo(g * ink.g)
    expect(color.getZ(0)).toBeCloseTo(g * ink.b)
    layer.dispose()
  })

  it('uses the cloth layer for its glow masks through a seek, leaving the other flag effects alone', async () => {
    const fx = INDEX.idle_effects['1a22fee6'][0]
    const sys = (particle: string, file: string) => {
      const s = system(CAMERA_THIRD_PERSON, 0)
      s.particle = particle
      s.render.textures = TEXTURES.map(t => t.name === 'alphaMap' ? { ...t, file, layers: 30 } : t)
      s.render.constants.alphaMap_texture_frameCount = [30]
      const k = (v: number) => ({ type: FN_CONSTANT, input: 0, rangeInput: 4, min: v, max: v })
      s.emitter.properties.frameIndex = k(0)
      s.emitter.properties.animationRate = k(0.5)
      return s
    }
    const file = 'fx-ce45c9ba.png'
    const systems = [sys('89299b6f', file), sys('cb2f5c51', file), sys('c4546903', file), sys('other', 'fx-11111111.png')]
    const effect = { ...fx, scaleA: '#869186cc', scaleB: '#869186cc', functions: null, variants: ['6565cd0e'], drawnVariant: '42c9679f', systems }
    const index = { idle_effects: { '2a392328': [effect] } }
    const placed = [{ key: '2a392328', object: new THREE.Object3D(), variant: '6565cd0e', ink: new THREE.Color() }]
    const { layer, pools } = await layerFor({ index, placed })
    const mask = (id: string) => {
      const mesh = pools().find(p => p.name === 'weapon-idle-effect:' + id)!
      const u = (mesh.material as THREE.ShaderMaterial).uniforms
      return Math.floor(u.uAlphaAnim.value.x * u.uFrames.value.y)
    }
    try {
      layer.update(50) // 5 s at 10 fps, halfway through the sheet
      expect(mask('cb2f5c51')).toBe(15)
      expect(mask('c4546903')).toBe(15)
      expect(mask('other')).toBe(0)
      layer.update(41)
      expect(mask('cb2f5c51')).toBe(1)
      layer.update(40)
      expect(mask('cb2f5c51')).toBe(0)
    } finally {
      layer.dispose()
    }
  })

  it('prepareEffects makes the pools of every system of the match\'s weapons before any frame, hidden and marked for the warm-up', async () => {
    const root = new THREE.Group()
    const ctx = { doc: shockDoc(), root, weaponLibrary: () => '/api/weapons' } as unknown as ActionContext
    const layer = new WeaponIdleEffects3dLayer(ctx, () => Promise.resolve<unknown>(INDEX))
    await layer.prepareEffects()
    const pools = root.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh)
    expect(pools.map((p) => p.name).sort()).toEqual(['weapon-idle-effect:fp', 'weapon-idle-effect:tp'])
    expect(pools.every((p) => warmDrawn.has(p) && !p.visible)).toBe(true)
    layer.dispose()
  })

  it('is off with the Shots switch', async () => {
    const { layer, drawnCount } = await layerFor({ shots: false })
    layer.update(50)
    expect(drawnCount('tp')).toBe(0)
    layer.dispose()
  })

  it('is off while reloading (the reload clip length from its start), on again after', async () => {
    const doc = shockDoc({ actions: [{ t: 40, ms: 4000, slot: 512, kind: 'reload' }] } as Parameters<typeof testReplayDoc>[0])
    const { layer, drawnCount } = await layerFor({ doc })
    layer.update(50)
    expect(drawnCount('tp')).toBe(0)
    layer.update(61)
    expect(drawnCount('tp')).toBe(3)
    layer.dispose()
  })

  it('is deterministic: the same frame draws the same particles', async () => {
    const a = await layerFor()
    a.layer.update(77)
    const b = await layerFor()
    b.layer.update(12)
    b.layer.update(77)
    const at = (pools: THREE.InstancedMesh[]) => {
      const m = new THREE.Matrix4()
      const p = pools.find((x) => x.name === 'weapon-idle-effect:tp')!
      return Array.from({ length: p.count }, (_, i) => (p.getMatrixAt(i, m), m.elements.slice()))
    }
    expect(at(b.pools())).toEqual(at(a.pools()))
    a.layer.dispose()
    b.layer.dispose()
  })
})

describe('particle meshes', () => {
  it('reads the library records and smooths normals across shared positions', () => {
    // Two triangles of a bent strip sharing an edge: the shared vertices get the mean normal.
    const rec = new Float32Array([
      0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
      0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1, -1, 1, 1,
    ])
    const g = particleMesh(rec)
    expect(g.getAttribute('position').count).toBe(6)
    expect(g.getAttribute('uv').getX(1)).toBe(1)
    const n = smoothNormals(g.getAttribute('position').array as Float32Array)
    expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1)
  })
})

describe('partFrame (a generator part\'s relative offset and orientation)', () => {
  it('pitches the Oddball sparks 6182862e up: part orientation (0, pi/2, 0) turns +X to up, offset 0.02 forward', () => {
    const gen = { kind: 'particles', event: 1, delay: [0, 0], duration: [1, 1], name: '', shader: '', blend: 9, maxLifetime: 2, particles: {} as never, partOffset: [0.02, 0, 0], partOrientation: [0, Math.PI / 2, 0] } as Parameters<typeof partFrame>[0]
    const m = partFrame(gen, new THREE.Matrix4())
    const x = new THREE.Vector3(1, 0, 0).transformDirection(m)
    expect(x.x).toBeCloseTo(0, 6)
    expect(x.y).toBeCloseTo(1, 6)
    expect(x.z).toBeCloseTo(0, 6)
    expect(new THREE.Vector3().setFromMatrixPosition(m).x).toBeCloseTo(0.02, 9)
    // No part frame: the anchor as it is.
    const a = new THREE.Matrix4().makeTranslation(1, 2, 3)
    expect(partFrame({ ...gen, partOffset: undefined, partOrientation: undefined }, a.clone()).equals(a)).toBe(true)
  })
})
describe('lodCutoff (the effect\'s non-rendering level of detail)', () => {
  it('draws nothing in third person at or past the cutoff from the attachment marker, as the Oddball past 30', async () => {
    const plays: string[] = []
    const particle = vi.spyOn(GeneratorPools.prototype, 'play').mockImplementation((k) => { plays.push(k); return true })
    const fx = INDEX.idle_effects['1a22fee6'][0]
    const index = { idle_effects: { '1a22fee6': [{ ...fx, marker: 'root', markers: { root: [[0, 0, 0]] }, markerRotations: { root: [[0, 0, 0, 1]] }, systems: [], lodCutoff: 30, generators: [{ kind: 'particles', location: 'root' }] }] } }
    // The drawn model stands at (10, 2, 3).
    const near = await layerFor({ index, camera: [10, 2, 3 + 29] }); near.layer.update(50); near.layer.dispose()
    const n = plays.length
    expect(n).toBeGreaterThan(0)
    const far = await layerFor({ index, camera: [10, 2, 3 + 31] }); far.layer.update(50); far.layer.dispose()
    expect(plays.length).toBe(n)
    particle.mockRestore()
  })
})

describe('the per-play work that draws nothing', () => {
  it('skips the film\'s magazine replay for a weapon whose effects carry no magazine size, exactly: without a size magazineFraction is 1 for every effect', () => {
    const effect = (magazine?: number) => ({ magazine } as unknown as IdleEffect)
    expect(needsMagazine([])).toBe(false)
    expect(needsMagazine([effect(), effect(0)])).toBe(false)
    expect(needsMagazine([effect(), effect(4)])).toBe(true)
    expect(magazineFraction([], 500, undefined)).toBe(1)
    expect(magazineFraction([], 500, 0)).toBe(1)
    expect(magazineFraction([{ ms: 0, kind: 'shot' }], 500, undefined)).toBe(1)
  })

  it('simulateSystem reads its inputs within the call: one reused inputs object draws the same particles, and nothing keeps it after', () => {
    const s = system(CAMERA_THIRD_PERSON, 0)
    const a: LiveParticle[] = []
    simulateSystem(s, 0.5, 7, 3, { scaleA: 1, scaleB: 1, cameraDistance: 0 }, a)
    const scratch: EffectInputs = { scaleA: 0, scaleB: 0, cameraDistance: 0 }
    const b: LiveParticle[] = []
    scratch.scaleA = 1
    scratch.scaleB = 1
    simulateSystem(s, 0.5, 7, 3, scratch, b)
    expect(b).toEqual(a)
    const before = JSON.stringify(b)
    scratch.scaleA = 99
    scratch.scaleB = 99
    expect(JSON.stringify(b)).toBe(before)
  })

  it('builds the debug rows only once the hook has been read (they are this frame\'s only)', async () => {
    const { layer } = await layerFor()
    layer.update(50)
    expect(window.__it3dIdleEffects).toEqual([])
    layer.update(50)
    const rows = window.__it3dIdleEffects ?? []
    expect(rows.length).toBeGreaterThan(0)
    layer.dispose()
  })
})