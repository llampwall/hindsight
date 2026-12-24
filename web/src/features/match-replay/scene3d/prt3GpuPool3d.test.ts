// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./particleDraw3d', async (orig) => {
  const real = await orig<typeof import('./particleDraw3d')>()
  // The real material needs the system's texture files; the pool only swaps its vertex source.
  return { ...real, materialOf: () => new THREE.ShaderMaterial({ uniforms: { uFacing: { value: 1 } }, vertexShader: real.PARTICLE_VERTEX, fragmentShader: 'void main() {}' }) }
})

import type { ActionContext } from './actionScene3d'
import { warmDrawn } from './compileReady3d'
import { LevelEffects3dLayer } from './levelEffects3d'
import { EffectFiles } from './particleDraw3d'
import { prt3GpuCount, prt3GpuReset, prt3GpuStats } from './prt3Gpu3d'
import { Prt3GpuPools, PRT3_PLAY_W, prt3VertexSource } from './prt3GpuPool3d'
import { FN_CONSTANT, type IdleSystem, type ParticleFunction } from './weaponIdleEffects3dModel'

const constant = (v: number, input = 1): ParticleFunction => ({ type: FN_CONSTANT, input, rangeInput: 2, min: v, max: v })

/** A looping facing-sprite system (billboard 1) the GPU path covers. */
function system(): IdleSystem {
  return {
    location: '991df5a2', event: 0, eventFlags: 0, eventDuration: [1, 1], coordinateSystem: 1, cameraMode: 0, flags: 0x00400100, sizeScale: 1,
    particle: 'd0534c4b',
    emitter: {
      flags: 0, appearance: 0, particleFlags: 0, shape: 1, axisScale: [1, 1, 1], direction: [1, 0, 0], startingInterpolant: [0, 0, 0], billboard: 1,
      properties: { emissionRadius: constant(1.5), emissionRate: constant(20), lifespan: constant(2), maxCount: constant(0), size: constant(0.2), velocity: constant(0) },
    },
    render: { appearance: 0, blendMode: 9, shader: '9b1c511e', textures: [], constants: {} },
  }
}

describe('prt3GpuPool3d', () => {
  afterEach(() => { delete (window as { __it3dPrt3GpuOff?: boolean }).__it3dPrt3GpuOff })

  it('makes a pool at load, in the warm-up, and draws a play row per placement without simulating', () => {
    const root = new THREE.Group()
    const pools = new Prt3GpuPools(root, 'level-effect', true)
    const pool = pools.prepare('fx:0', system(), 0, new EffectFiles('/x'), 3)
    expect(pool).not.toBeNull()
    expect(root.children).toContain(pool!.mesh)
    expect(warmDrawn.has(pool!.mesh)).toBe(true)
    expect(pool!.mesh.visible).toBe(false)
    expect((pool!.mesh.material as THREE.ShaderMaterial).vertexShader).toBe(prt3VertexSource())
    pools.begin()
    const frame = new THREE.Matrix4().makeTranslation(1, 2, 3)
    expect(pools.play(pool!, frame, new THREE.Matrix4(), 10, 0, 5)).toBe(true)
    expect(pools.play(pool!, frame, new THREE.Matrix4(), 10, 1, 5)).toBe(true)
    pools.end()
    expect(pool!.geometry.instanceCount).toBe(2 * pool!.per)
    expect(pool!.mesh.visible).toBe(true)
    expect(Array.from(pool!.data.subarray(12, 15))).toEqual([1, 2, 3])
    expect(pool!.data[PRT3_PLAY_W * 4 + 19]).toBe(5)
    // The next frame without plays hides it.
    pools.begin(); pools.end()
    expect(pool!.mesh.visible).toBe(false)
  })

  it('a one-shot play row says so, sizes the row for the play, and draws nothing past its end', () => {
    const pools = new Prt3GpuPools(new THREE.Group(), 'level-effect', true)
    const pool = pools.prepare('fx:0', system(), 0, new EffectFiles('/x'), 1)!
    const once = new Prt3GpuPools(new THREE.Group(), 'level-effect', true).prepare('fx:0', system(), 0, new EffectFiles('/x'), 1, true)!
    expect(once.once).toBe(true)
    expect(pool.once).toBe(false)
    expect(once.per).toBeGreaterThanOrEqual(once.pack.per)
    pools.begin()
    expect(pools.play(pool, new THREE.Matrix4(), new THREE.Matrix4(), 10, 0, 5, 9.5)).toBe(true)
    expect(pool.data[23]).toBe(1)
    expect(Array.from(pool.data.subarray(16, 18))).toEqual([0, 0.5])
    pools.begin()
    // Lifespan 2 s on a 1 s event: nothing left 3.1 s after the start.
    expect(pools.play(pool, new THREE.Matrix4(), new THREE.Matrix4(), 10, 0, 5, 6.9)).toBe(false)
    expect(pools.play(pool, new THREE.Matrix4(), new THREE.Matrix4(), 10, 0, 5)).toBe(true)
    expect(pool.data[23]).toBe(0)
  })

  it('a scheduled effect (Forge sparks 0eda6192) gets a GPU pool at load and no CPU pool', async () => {
    prt3GpuReset()
    const loops = { '0eda6192': { forceLooping: true, loopStartEvent: -1, parallel: false, events: [{ delay: [4, 8], duration: [1, 1] }] } }
    const raw = { effects: { '0eda6192': { systems: [system()], cameraRange: [0, 1] } }, loops,
      placements: [{ effect: '0eda6192', frame: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } }] }
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => raw })))
    try {
      const layer = new LevelEffects3dLayer({ root: new THREE.Group(), levelEffectsUrl: '/maps/x/mesh.glb' } as unknown as ActionContext, 'forge-objects')
      await layer.prepareEffects()
      const l = layer as unknown as { gpu: Prt3GpuPools; pools: { pools: Map<string, unknown> } }
      const pool = l.gpu.get('0eda6192:0')
      expect(pool?.once).toBe(true)
      expect(warmDrawn.has(pool!.mesh)).toBe(true)
      expect(l.pools.pools.has('0eda6192:0')).toBe(false)
      expect(prt3GpuStats).toMatchObject({ gpu: 1, cpu: 0 })
      layer.dispose()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('the off switch keeps the system on the CPU path, and the counters reset per load', () => {
    prt3GpuReset()
    ;(window as { __it3dPrt3GpuOff?: boolean }).__it3dPrt3GpuOff = true
    expect(prt3GpuCount(system(), false)).toBe(false)
    expect(prt3GpuStats.reasons.off).toBe(1)
    prt3GpuReset()
    expect(prt3GpuStats).toMatchObject({ gpu: 0, cpu: 0, reasons: {}, drawn: false })
  })

  it('the vertex source is complete: no unresolved ${} and every uP3 name it reads is declared', () => {
    const src = prt3VertexSource()
    expect(src).not.toContain('${')
    expect(src).toContain('bool prt3Particle(int i)')
    expect(src).toContain('if (!prt3Setup())')
    expect(src).not.toMatch(/attribute vec4 a\w+;/)
    const read = new Set(src.match(/\buP3\w+/g) ?? [])
    for (const name of read) expect(src, name).toMatch(new RegExp(`(uniform \\w+|^\\w+) ${name}(\\[\\d+\\])?;`, 'm'))
    // The per-play values are globals set from the play row, not uniforms.
    for (const name of ['uP3Frame', 'uP3Seed', 'uP3In']) expect(src).not.toMatch(new RegExp(`uniform \\w+ ${name};`))
  })
})
