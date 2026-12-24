// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { warmDrawn } from './compileReady3d'
import type { EffectFiles } from './particleDraw3d'
import { ShotTracers, tracerBlend, tracerExposed, tracerExposureUniform, tracerLifespan, tracerSpan, tracerSwizzleOf, type ShotTracer } from './shotTracers3d'
import { warmDrawnOf } from './warmup3d'

const constant = (v: number) => ({ input: 0, rangeInput: 0, type: 1, min: v, max: v })

const s7: ShotTracer = {
  event: 0, delay: [0, 0], duration: [10, 10], originFadeRange: 0, originFadeCutoff: 0, edgeFadeRange: 0, edgeFadeCutoff: 0,
  functions: { profileLifespan: constant(1.5), profileSize: constant(0.1), length: constant(1) }, alphaBlend: 9,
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

describe('tracerBlend', () => {
  const state = (m: number) => {
    const b = tracerBlend(m)
    return [b.equation, b.src, b.dst, b.premultiplied]
  }
  it('maps each game alpha blend mode rank to its three.js blend state', () => {
    const add = [THREE.AddEquation, THREE.SrcAlphaFactor, THREE.OneFactor, false]
    expect(state(1)).toEqual([THREE.AddEquation, THREE.OneFactor, THREE.OneFactor, false]) // additive
    expect(state(9)).toEqual(add) // add_src_times_srcalpha
    expect(state(3)).toEqual([THREE.AddEquation, THREE.SrcAlphaFactor, THREE.OneMinusSrcAlphaFactor, false]) // alpha_blend
    expect(state(5)).toEqual([THREE.AddEquation, THREE.OneFactor, THREE.OneMinusSrcAlphaFactor, true]) // pre_multiplied_alpha
    expect(state(2)).toEqual([THREE.AddEquation, THREE.DstColorFactor, THREE.ZeroFactor, false]) // multiply
    expect(state(8)).toEqual([THREE.AddEquation, THREE.DstAlphaFactor, THREE.OneFactor, false]) // add_src_times_dstalpha
    expect(state(14)).toEqual([THREE.ReverseSubtractEquation, THREE.OneFactor, THREE.OneFactor, false]) // revsubtract
  })

  it('draws an unknown rank additive and reports it once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(state(77)).toEqual([THREE.AddEquation, THREE.SrcAlphaFactor, THREE.OneFactor, false])
      expect(state(77)).toEqual([THREE.AddEquation, THREE.SrcAlphaFactor, THREE.OneFactor, false])
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toContain('77')
    } finally {
      warn.mockRestore()
    }
  })

  it('builds the ribbon material in the mode\'s state, one program for every mode', () => {
    const root = new THREE.Group()
    const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
    const tracers = new ShotTracers(root)
    tracers.prepare({ ...s7, texture: { file: 'base', srgb: false, layers: 1 } as ShotTracer['texture'], alphaBlend: 14 }, files)
    const m = (warmDrawnOf(root)[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
    expect([m.blending, m.blendEquation, m.blendSrc, m.blendDst, m.premultipliedAlpha]).toEqual([THREE.CustomBlending, THREE.ReverseSubtractEquation, THREE.OneFactor, THREE.OneFactor, false])
    expect(m.fragmentShader).toBe(tracers.keeper.material.fragmentShader)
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

  it('exposes a tracer as 46a77bf5 does: c x lerp(pvExposure, pvAltExposure, luma), then the manual lerp', () => {
    const c: [number, number, number] = [2, 1, 0.5]
    const w = Math.min(1, 2 * 0.3086 + 1 * 0.6094 + 0.5 * 0.082)
    const e = 0.25 + (4 - 0.25) * w
    expect(tracerExposed(c, 0.25, 4, false, 1).map((x) => x / e)).toEqual(c.map((x) => expect.closeTo(x)))
    // manualExposure with exposureAmount 0.5: halfway between the raw and the exposed color.
    expect(tracerExposed(c, 0.25, 0.25, true, 0.5)[0]).toBeCloseTo(2 + (0.5 - 2) * 0.5)
    // ecDisableExposure 1: the raw color.
    expect(tracerExposed(c, 0.25, 0.25, false, 1, 1)[1]).toBeCloseTo(1)
    // manualExposure off ignores exposureAmount (the S7: 0, 1).
    expect(tracerExposed(c, 0.25, 0.25, false, 0)[2]).toBeCloseTo(0.125)
  })

  it('writes the exposed color divided by the view, which the output multiplies back once', () => {
    const v = new THREE.Vector4()
    // pvAltExposure = pvExposure = the view: no manual exposure writes the color unchanged.
    expect(tracerExposureUniform({}, 0.3, v).toArray()).toEqual([0.3, 0.3, 1, 1 / 0.3])
    expect(tracerExposureUniform({ manualExposure: false, exposureAmount: 0.25 }, 0.3, v).z).toBe(1)
    expect(tracerExposureUniform({ manualExposure: true, exposureAmount: 0.25 }, 0.3, v).z).toBe(0.25)
    // The program's arithmetic on the uniform, times the output's view exposure, is tracerExposed.
    const c: [number, number, number] = [1.5, 0.75, 0.2]
    for (const t of [{}, { manualExposure: true, exposureAmount: 0.5 }, { manualExposure: true, exposureAmount: 0.25 }]) {
      const [pe, pa, amt, inv] = tracerExposureUniform(t, 0.3, v).toArray()
      const lw = Math.min(1, Math.max(0, c[0] * 0.3086 + c[1] * 0.6094 + c[2] * 0.082))
      const shader = c.map((x) => (x + (x * (pe + (pa - pe) * lw) - x) * amt) * inv * 0.3)
      expect(shader.map((x) => Math.round(x * 1e6))).toEqual(tracerExposed(c, 0.3, 0.3, !!t.manualExposure, t.exposureAmount ?? 1).map((x) => Math.round(x * 1e6)))
    }
  })

  it('reads each texture through its exported swizzle, or the old reading before schema 148', () => {
    const r = [1, 0, 0, 0]
    expect(tracerSwizzleOf({ name: 'baseMap', file: 'a', layers: 1, srgb: false, signed: false, mono: true })).toEqual({ rows: [r, r, r, r], add: [0, 0, 0, 0] })
    expect(tracerSwizzleOf(undefined).rows).toEqual([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])
    const rrr1 = { rows: [r, r, r, [0, 0, 0, 0]], add: [0, 0, 0, 1] }
    expect(tracerSwizzleOf({ name: 'baseMap', file: 'a', layers: 1, srgb: false, signed: false, mono: true, swizzle: rrr1 })).toBe(rrr1)
    // The material binds it row-major: mat4 x texel takes dot(row i, texel).
    const root = new THREE.Group()
    const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
    const tracers = new ShotTracers(root)
    tracers.prepare({ ...s7, texture: { name: 'baseMap', file: 'base', srgb: false, signed: false, layers: 1, swizzle: rrr1 } as ShotTracer['texture'], alphaBlend: 3, manualExposure: true, exposureAmount: 0.5 }, files)
    const mesh = warmDrawnOf(root)[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    const texel = new THREE.Vector4(0.6, 0.2, 0.1, 0.4).applyMatrix4(mesh.material.uniforms.uSwizzle0.value).add(mesh.material.uniforms.uSwizzleAdd0.value)
    expect(texel.toArray().map((x) => Math.round(x * 1e6) / 1e6)).toEqual([0.6, 0.6, 0.6, 1])
    expect(mesh.material.uniforms.uExposure.value.z).toBe(0.5)
  })
})
