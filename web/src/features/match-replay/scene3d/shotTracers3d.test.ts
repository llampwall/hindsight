// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { warmDrawn } from './compileReady3d'
import type { EffectFiles } from './particleDraw3d'
import { ShotTracers, tracerLifespan, tracerSpan, type ShotTracer } from './shotTracers3d'
import { warmDrawnOf } from './warmup3d'

const constant = (v: number) => ({ input: 0, rangeInput: 0, type: 1, min: v, max: v })

const s7: ShotTracer = {
  event: 0, delay: [0, 0], duration: [10, 10], originFadeRange: 0, originFadeCutoff: 0, edgeFadeRange: 0, edgeFadeCutoff: 0,
  functions: { profileLifespan: constant(1.5), profileSize: constant(0.1), length: constant(1) }, alphaBlend: 0,
}

describe('shotTracers3d', () => {
  it('reads the profile lifespan from its function', () => {
    expect(tracerLifespan(s7)).toBeCloseTo(1.5)
  })

  it('lays the trail from the muzzle to the round, then drops the oldest profiles first', () => {
    // The S7's round at 600 u/s to a wall 90 u away: the head reaches it at 0.15 s.
    expect(tracerSpan(90, 600, 0.1, 1.5)).toEqual({ tail: 0, head: 60 })
    expect(tracerSpan(90, 600, 0.5, 1.5)).toEqual({ tail: 0, head: 90 })
    const late = tracerSpan(90, 600, 1.6, 1.5)!
    expect(late.tail).toBeCloseTo(60)
    expect(late.head).toBe(90)
    expect(tracerSpan(90, 600, 1.7, 1.5)).toBeNull()
  })

  it('draws the first frame\'s length at age 0, so a seek to the shot\'s own ms shows it', () => {
    expect(tracerSpan(90, 600, 0, 1.5)).toEqual({ tail: 0, head: 10 })
    expect(tracerSpan(5, 600, 0, 1.5)).toEqual({ tail: 0, head: 5 })
    expect(tracerSpan(90, 600, 0.05, 1.5)).toEqual({ tail: 0, head: 30 })
  })

  it('draws nothing without a speed or a lifespan', () => {
    expect(tracerSpan(90, 0, 0.1, 1.5)).toBeNull()
    expect(tracerSpan(90, 600, 0.1, 0)).toBeNull()
  })
})

describe('ShotTracers warm ribbon', () => {
  it('makes one hidden ribbon per prepared tracer, in its own material state and in warmDrawn, so the warm-up draws it into every target', () => {
    const root = new THREE.Group()
    const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
    const tracers = new ShotTracers(root)
    const t: ShotTracer = { ...s7, texture: { file: 'base', srgb: false, layers: 1 } as ShotTracer['texture'], alphaBlend: 3 }
    tracers.prepare(t, files)
    tracers.prepare(t, files)
    const pools = warmDrawnOf(root)
    expect(pools).toHaveLength(1)
    const mesh = pools[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    expect([warmDrawn.has(mesh), mesh.visible, mesh.frustumCulled, mesh.parent]).toEqual([true, false, false, root])
    // The play's ribbon state: its map bound and straight alpha (rank 3), the same program and layout.
    expect(mesh.material.uniforms.uMap.value).toBeInstanceOf(THREE.Texture)
    expect(mesh.material.blendDst).toBe(THREE.OneMinusSrcAlphaFactor)
    expect(Object.keys(mesh.geometry.attributes).sort()).toEqual(['aDir', 'aPal', 'aSeg', 'position', 'uv'])
  })
})
