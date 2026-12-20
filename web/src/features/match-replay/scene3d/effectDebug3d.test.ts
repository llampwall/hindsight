// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { billHalfOf, effectDebug, effectDebugArmed, effectDebugReset, effectSystemHidden, drawLine, generatorRow, farFadeAt, nearFadeAt, noteOnceEffect, noteSystemTotals, registerEffectDebug, systemRow } from './effectDebug3d'
import { ParticlePools, type EffectFiles } from './particleDraw3d'
import { FN_CONSTANT, simulateOnce, type IdleSystem } from './weaponIdleEffects3dModel'

const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles

/** The Frag fireball's system 3 of 5251a763 (heat d6b89d52, particle 6a617574): near fade gone at 1 u, full at 3 u. */
function fireball(): IdleSystem {
  return {
    location: '66917cbd', event: 1, eventFlags: 0, eventDuration: [0.5, 0.5], coordinateSystem: 0, cameraMode: 0, flags: 0x00400800, sizeScale: 1,
    particle: '6a617574', nearFade: [1, 2],
    emitter: { flags: 0, appearance: 0, particleFlags: 0, shape: 1, axisScale: [1, 1, 1], direction: [1, 0, 0], startingInterpolant: [0, 0, 0], billboard: 0, properties: {} },
    render: {
      appearance: 0, blendMode: 9, shader: 'd6b89d52', program: 'heat', constants: {},
      textures: ['baseTexture', 'alphaMap', 'paletteTexture', 'heatMap', 'heatPaletteTexture'].map((name) => ({ name, file: `fx-${name}.png`, layers: 1, srgb: false, signed: false })),
    },
  } as IdleSystem
}

const g = globalThis as Record<string, unknown>

afterEach(() => {
  delete g.__it3dParticleNearFade
  delete g.__it3dParticleCameraOffset
  effectDebugReset()
})

describe('fade math', () => {
  it('is the vertex program near and far fade (1 when off)', () => {
    const nf = new THREE.Vector4(1, 2, 0, 0)
    expect(nearFadeAt(1, nf)).toBe(0)
    expect(nearFadeAt(2, nf)).toBeCloseTo(0.5)
    expect(nearFadeAt(3, nf)).toBe(1)
    expect(farFadeAt(50, nf)).toBe(1)
    expect(nearFadeAt(0, new THREE.Vector4(0, 0, 0, 0))).toBe(1)
    expect(farFadeAt(9, new THREE.Vector4(0, 0, 10, 2))).toBeCloseTo(0.5)
  })
})

describe('the near fade switch on the detonation path', () => {
  it('changes the uniform the pool material of a heat fireball reads (ParticlePools.poolOf, what playOnce draws through)', () => {
    const pools = new ParticlePools(new THREE.Object3D(), 'test')
    const pool = pools.poolOf('5251a763:3', fireball(), files)!
    const m = pool.mesh.material as THREE.ShaderMaterial
    expect((m.uniforms.uNearFar.value as THREE.Vector4).toArray()).toEqual([1, 2, 0, 0])
    g.__it3dParticleNearFade = false
    expect((m.uniforms.uNearFar.value as THREE.Vector4).toArray()).toEqual([0, 0, 0, 0])
    delete g.__it3dParticleNearFade
    expect((m.uniforms.uNearFar.value as THREE.Vector4).toArray()).toEqual([1, 2, 0, 0])
  })
})

describe('window.__it3dEffectDebug', () => {
  it('arms on its first call, then lists the last detonation systems with their fades', () => {
    const pools = new ParticlePools(new THREE.Object3D(), 'test')
    const pool = pools.poolOf('5251a763:3', fireball(), files)!
    const material = pool.mesh.material as THREE.ShaderMaterial
    const rows: ReturnType<typeof systemRow>[] = []
    const off = registerEffectDebug(() => rows)
    try {
      expect(effectDebugArmed()).toBe(false)
      expect(effectDebug().armed).toBe(false)
      expect(effectDebugArmed()).toBe(true)
      noteOnceEffect('5251a763')
      // A camera 2 u above the blast; two particles at the blast and 1 u up toward the camera.
      const frame = new THREE.Matrix4()
      const camera = new THREE.Vector3(0, 2, 0)
      const ps = [{ x: 0, y: 0, z: 0, alpha: 1 }, { x: 0, y: 1, z: 0, alpha: 0.5 }]
      rows.push(systemRow('5251a763', 3, 'impact', ps, frame, camera, 2, 0.008, true, material))
      rows.push(systemRow('ab351e9c', 0, 'impact', ps, frame, camera, 2, 1, true, material))
      const a = effectDebug()
      expect(a.effect).toBe('5251a763')
      expect(a.switches.nearFade).toBe(true)
      expect(a.systems).toHaveLength(1)
      const s = a.systems[0]
      expect(s.particles).toBe(2)
      expect(s.nearFade?.[0]).toBe(0)
      expect(s.nearFade?.[1]).toBeCloseTo(0.5)
      expect(s.alpha).toEqual([0.5, 1])
      expect(s.cameraInput).toBe(0.008)
      expect(s.softDepth).toBe(1)
      expect(JSON.parse(JSON.stringify(a))).toEqual(a)
      // The switch shows in the next frame's row.
      g.__it3dParticleNearFade = false
      rows.length = 0
      rows.push(systemRow('5251a763', 3, 'impact', ps, frame, camera, 2, 0.008, true, material))
      const b = effectDebug('5251a763')
      expect(b.switches.nearFade).toBe(false)
      expect(b.systems[0].nearFade).toEqual([1, 1])
      expect(b.systems[0].uNearFar).toEqual([0, 0, 0, 0])
    } finally {
      off()
    }
  })

  it('reports the first particle as the draw gets it: world position, size, flipbook layer, life fraction and path', () => {
    const pools = new ParticlePools(new THREE.Object3D(), 'test')
    const material = pools.poolOf('5251a763:3', fireball(), files)!.mesh.material as THREE.ShaderMaterial
    const frames = (material.uniforms.uFrames.value as THREE.Vector2).x
    const layers = (material.uniforms.uLayers.value as THREE.Vector2).x
    const frame = new THREE.Matrix4().makeTranslation(1, 2, 3)
    const ps = [{ x: 0, y: 1, z: 0, alpha: 0.75, size: 1.4, scaleX: 1, scaleY: 0.5, frame: 0.42, age: 0.5, life: 1.5 }]
    const row = systemRow('61b3e97b', 5, 'impact', ps, frame, null, NaN, 1, true, material, 'cpu')
    expect(row.path).toBe('cpu')
    expect(row.first).toEqual({
      pos: [1, 3, 3], size: 1.4, half: [1.4, 0.7], frame: 0.42, frames, layers,
      layer: Math.min(layers - 1, Math.floor(0.42 * frames)), age: 0.5, life: 1.5, lifeFraction: 0.5 / 1.5, alpha: 0.75,
    })
    // Without a path the row keeps its old shape (sources that do not record it).
    expect(systemRow('61b3e97b', 5, 'impact', ps, frame, null, NaN, 1, true, material).first).toBeUndefined()
    expect(systemRow('61b3e97b', 5, 'impact', [], frame, null, NaN, 1, true, material, 'cpu').first).toBeNull()
  })

  it('keeps per play totals over the armed window: spawned, peak alive, first spawn, last death', () => {
    noteSystemTotals('61b3e97b', 3, 'impact', 7, 0, 2, 2)
    expect(effectDebug().totals).toEqual([]) // not armed yet: the arming call clears and answers none
    noteOnceEffect('61b3e97b')
    noteSystemTotals('61b3e97b', 3, 'impact', 7, 0.0, 2, 2)
    noteSystemTotals('61b3e97b', 3, 'impact', 7, 0.5, 1, 2)
    noteSystemTotals('61b3e97b', 3, 'impact', 7, 0.9, 0, 2)
    noteSystemTotals('61b3e97b', 3, 'impact', 7, 1.2, 0, -1) // the play over: not simulated
    noteSystemTotals('61b3e97b', 4, 'impact', 7, 1.2, 0, -1) // never seen alive
    noteSystemTotals('5251a763', 3, 'impact', 9, 0.1, 2, 2)
    const a = effectDebug()
    expect(a.totals).toHaveLength(2)
    const t3 = a.totals.find((t) => t.system === 3)!
    expect(t3).toMatchObject({ spawned: 2, peakAlive: 2, firstSpawn: 0, lastAlive: 0.5, lastDeath: 0.9, frames: 4 })
    const t4 = a.totals.find((t) => t.system === 4)!
    expect(t4).toMatchObject({ spawned: 0, peakAlive: 0, firstSpawn: null, lastAlive: null, lastDeath: null })
    // A reset clears them after answering.
    expect(effectDebug('61b3e97b', true).totals).toHaveLength(2)
    expect(effectDebug('61b3e97b').totals).toEqual([])
  })
})

describe('simulateOnce counts', () => {
  const k = (v: number) => ({ type: FN_CONSTANT, input: 1, rangeInput: 3, min: v, max: v })
  /** A burst of 2 at the event's start, 0.85 s lives, no rate (61b3e97b system 3's counts and lifespan floor). */
  function burst(): IdleSystem {
    const s = fireball()
    return { ...s, emitter: { ...s.emitter, properties: { startingCount: k(2), maxCount: k(2), lifespan: k(0.85), emissionRate: k(0) } } } as IdleSystem
  }
  const inputs = { scaleA: 1, scaleB: 1, cameraDistance: 0 }

  it('counts the particles born by the age, the dead included, and leaves the drawn ones as before', () => {
    const counts = { spawned: -1 }
    expect(simulateOnce(burst(), 0.2, 1, 3, inputs, [], Infinity, counts)).toHaveLength(2)
    expect(counts.spawned).toBe(2)
    expect(simulateOnce(burst(), 0.9, 1, 3, inputs, [], Infinity, counts)).toHaveLength(0)
    expect(counts.spawned).toBe(2)
    expect(simulateOnce(burst(), 0.9, 1, 3, inputs, [])).toHaveLength(0)
  })
})

describe('billHalfOf', () => {
  it('spans the billboard half sides of the instances written this frame', () => {
    const bill = new THREE.InstancedBufferAttribute(new Float32Array([9, 9, 0, 0, 0.02, 0.03, 0, 0, 0.05, 0.01, 0, 0]), 4)
    expect(billHalfOf(bill, 1, 3)).toEqual([expect.closeTo(0.02, 6), expect.closeTo(0.05, 6), expect.closeTo(0.01, 6), expect.closeTo(0.03, 6)])
    expect(billHalfOf(bill, 2, 2)).toBeNull()
  })
})
describe('effectSystemHidden: the per-system hide switch window.__it3dEffectHide', () => {
  const g = globalThis as { __it3dEffectHide?: unknown }
  afterEach(() => {
    delete g.__it3dEffectHide
  })
  it('hides nothing while unset', () => {
    expect(effectSystemHidden('61b3e97b', 6)).toBe(false)
  })
  it('hides exactly the listed effect:system pairs, as an array or a Set', () => {
    g.__it3dEffectHide = ['61b3e97b:6']
    expect(effectSystemHidden('61b3e97b', 6)).toBe(true)
    expect(effectSystemHidden('61b3e97b', 5)).toBe(false)
    expect(effectSystemHidden('ab351e9c', 6)).toBe(false)
    g.__it3dEffectHide = new Set(['61b3e97b:5'])
    expect(effectSystemHidden('61b3e97b', 5)).toBe(true)
    expect(effectSystemHidden('61b3e97b', 6)).toBe(false)
  })
  it('ignores a value that is neither an array nor a Set', () => {
    g.__it3dEffectHide = '61b3e97b:6'
    expect(effectSystemHidden('61b3e97b', 6)).toBe(false)
  })
})
describe('the readout and hide keys for generators and carriers', () => {
  const g = globalThis as { __it3dEffectHide?: unknown }
  afterEach(() => {
    delete g.__it3dEffectHide
  })
  it('hides a generator g<index> and a carrier c<index> apart from the system of the same number', () => {
    g.__it3dEffectHide = ['187ef3ed:g1', '61b3e97b:c0']
    expect(effectSystemHidden('187ef3ed', 'g1')).toBe(true)
    expect(effectSystemHidden('187ef3ed', 1)).toBe(false)
    expect(effectSystemHidden('187ef3ed', 'g0')).toBe(false)
    expect(effectSystemHidden('61b3e97b', 'c0')).toBe(true)
    expect(effectSystemHidden('61b3e97b', 0)).toBe(false)
  })
  it('writes one line per row, keyed as the hide switch takes it', () => {
    const trail = generatorRow('187ef3ed', 1, 'impact', { kind: 'trail', shader: '8e501074', name: 'b37bf530' }, 1)
    expect(trail.system).toBe(-1)
    expect(drawLine(trail)).toBe('187ef3ed:g1 trail 8e501074 b37bf530 n=1')
    const smoke = { ...generatorRow('61b3e97b', 0, 'impact', { kind: 'particles' }, 0), generator: undefined, system: 6, particle: '9abe1a85', particles: 10 }
    expect(drawLine(smoke)).toBe('61b3e97b:6 9abe1a85 n=10')
  })
})