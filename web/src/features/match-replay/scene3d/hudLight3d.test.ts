// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { encodeLight } from '../model/reticleScreens'
import { containedBox, encodeLightTwin, HUD_LIGHT_FRAGMENT, HUD_LIGHT_SOURCES, HudLightPass, lightRectOf, uvRectOf } from './hudLight3d'

describe('lightRectOf', () => {
  it("places the whole layer canvas at its box's corner inside the cover's rect, y up", () => {
    // A 1000 x 500 cover over the whole view; a 200 x 100 layer at (100, 50): x 0.1..0.3, top row at y 0.9.
    const r = lightRectOf([0, 0, 1, 1], 100, 50, 1000, 500, 200, 100)
    expect(r[0]).toBeCloseTo(0.1); expect(r[1]).toBeCloseTo(0.7); expect(r[2]).toBeCloseTo(0.3); expect(r[3]).toBeCloseTo(0.9)
    // The cover laid over the view's right half, its top half: composed with that rect.
    const s = lightRectOf([0.5, 0.5, 1, 1], 0, 0, 1000, 500, 1000, 500)
    expect(s).toEqual([0.5, 0.5, 1, 1])
    const t = lightRectOf([0.5, 0.5, 1, 1], 500, 250, 1000, 500, 500, 250)
    expect(t).toEqual([0.75, 0.5, 1, 0.75])
  })
})

describe('encodeLightTwin', () => {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  const srgb = (v: number) => { const c = Math.min(1, Math.max(0, v)); return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055 }
  it("adds the light the readback path's encodeLight then lightOf decode adds, within its 8 bits", () => {
    // Premultiplied linear light L, as the float16 layer holds it; the readback reads it unpremultiplied.
    const texels: [number, number, number, number][] = [[0.5, 0.25, 0.1, 1], [0.02, 0.3, 0.6, 0.6], [1.4, 0.8, 0.2, 1], [0.001, 0, 0.004, 0.3], [0, 0, 0, 0], [2, 3, 0.5, 1]]
    const src = new Float32Array(texels.length * 4)
    texels.forEach(([r, g, b, a], i) => { src.set(a > 0 ? [r / a, g / a, b / a, a] : [0, 0, 0, 0], i * 4) })
    const out = new Uint8ClampedArray(src.length)
    encodeLight(src, 1, out)
    texels.forEach(([r, g, b], i) => {
      const twin = encodeLightTwin([r, g, b])
      for (let j = 0; j < 3; j++) {
        // The 8-bit canvas stores it premultiplied (rgb x a); the light pass decodes that sRGB value.
        const stored = (out[i * 4 + j] / 255) * (out[i * 4 + 3] / 255)
        expect(Math.abs(srgb(twin[j]) - stored)).toBeLessThanOrEqual(1 / 255 + 1e-9)
        expect(Math.abs(lin(srgb(twin[j])) - twin[j])).toBeLessThan(1e-9)
      }
    })
  })
})

describe('uvRectOf', () => {
  it('maps an element box to the view in UV, y up', () => {
    const view = { left: 100, top: 50, width: 1000, height: 500 }
    expect(uvRectOf({ left: 100, top: 50, width: 1000, height: 500 }, view)).toEqual([0, 0, 1, 1])
    // The top-left quarter of the view: its top edge is UV y 1.
    expect(uvRectOf({ left: 100, top: 50, width: 500, height: 250 }, view)).toEqual([0, 0.5, 0.5, 1])
    expect(uvRectOf({ left: 0, top: 0, width: 0, height: 10 }, view)).toBeNull()
  })
})

describe('containedBox', () => {
  it('centers the drawing buffer as object-fit: contain does', () => {
    // A 16:9 buffer in a 4:3 element: bars above and below.
    expect(containedBox({ left: 0, top: 0, width: 1200, height: 900 }, 1920, 1080)).toEqual({ left: 0, top: 112.5, width: 1200, height: 675 })
  })
})

describe('HudLightPass', () => {
  it('has one sampler per source in one program', () => {
    for (let i = 0; i < HUD_LIGHT_SOURCES.length; i++) expect(HUD_LIGHT_FRAGMENT).toContain(`uniform sampler2D tLight${i};`)
    expect(HUD_LIGHT_SOURCES).toEqual(['reticle', 'scope', 'killBand', 'shield', 'corner', 'wires'])
  })
  it("lays each source's covering layer on the scene before adding its light (the game's UI surface order)", () => {
    for (let i = 0; i < HUD_LIGHT_SOURCES.length; i++) {
      expect(HUD_LIGHT_FRAGMENT).toContain(`uniform sampler2D tCover${i};`)
      const cover = HUD_LIGHT_FRAGMENT.indexOf(`coverOf(s, tCover${i}`)
      expect(cover).toBeGreaterThan(0)
      expect(HUD_LIGHT_FRAGMENT.indexOf(`lightOf(tLight${i}`, cover)).toBeGreaterThan(cover)
    }
    const pass = new HudLightPass()
    const canvas = document.createElement('canvas')
    pass.set('scope', canvas, [0, 0, 1, 1], 1, canvas)
    expect(pass.active).toBe(true)
    pass.set('scope', null, null, 0)
    expect(pass.active).toBe(false)
    pass.dispose()
  })

  it('makes a new texture when a canvas changes size (three keeps a texture\'s first storage: a resized canvas drew as a scaled ghost)', () => {
    const pass = new HudLightPass()
    try {
      const uniforms = (pass as unknown as { uniforms: Record<string, THREE.IUniform> }).uniforms
      const light = document.createElement('canvas'), cover = document.createElement('canvas')
      light.width = cover.width = 1600; light.height = cover.height = 900
      pass.set('shield', light, [0, 0, 1, 1], 1, cover)
      const first = uniforms.tLight3.value, firstCover = uniforms.tCover3.value
      pass.set('shield', light, [0, 0, 1, 1], 1, cover)
      expect(uniforms.tLight3.value).toBe(first)
      expect(uniforms.tCover3.value).toBe(firstCover)
      light.width = cover.width = 1120; light.height = cover.height = 630
      pass.set('shield', light, [0, 0, 1, 1], 1, cover)
      expect(uniforms.tLight3.value).not.toBe(first)
      expect(uniforms.tCover3.value).not.toBe(firstCover)
      expect((uniforms.tLight3.value as THREE.CanvasTexture).image).toBe(light)
    } finally {
      pass.dispose()
    }
  })

  it("composites a GPU-made surface (linear P, coverage A) as scene x (1 - A g) + P g, in the one program", () => {
    for (let i = 0; i < HUD_LIGHT_SOURCES.length; i++) expect(HUD_LIGHT_FRAGMENT).toContain(`if (uSurface${i} > 0.5) s = surfaceOf(s, tLight${i}`)
    expect(HUD_LIGHT_FRAGMENT).toContain('return s * (1.0 - clamp(p.a * gain, 0.0, 1.0)) + max(p.rgb, vec3(0.0)) * gain;')
    const pass = new HudLightPass()
    try {
      const uniforms = (pass as unknown as { uniforms: Record<string, THREE.IUniform> }).uniforms
      const tex = new THREE.Texture()
      pass.setSurface('shield', tex, [0, 0, 1, 1], 0.9)
      expect(pass.active).toBe(true)
      expect(uniforms.uSurface3.value).toBe(1)
      expect(uniforms.tLight3.value).toBe(tex)
      expect(uniforms.uGain3.value).toBe(0.9)
      // A canvas pair takes the slot back.
      pass.set('shield', document.createElement('canvas'), [0, 0, 1, 1], 1)
      expect(uniforms.uSurface3.value).toBe(0)
      pass.setSurface('shield', tex, [0, 0, 1, 1], 1)
      pass.setSurface('shield', null, null, 0)
      expect(pass.active).toBe(false)
      expect(uniforms.uSurface3.value).toBe(0)
    } finally {
      pass.dispose()
    }
  })

  it('takes a float16 layer as a half-float texture in linear mode, and every clear resets it', () => {
    for (let i = 0; i < HUD_LIGHT_SOURCES.length; i++) expect(HUD_LIGHT_FRAGMENT).toContain(`if (uLinear${i} > 0.5) s += linearLightOf(tLight${i}, uLightRect${i}`)
    const pass = new HudLightPass()
    try {
      const uniforms = (pass as unknown as { uniforms: Record<string, THREE.IUniform> }).uniforms
      const layer = document.createElement('canvas'), cover = document.createElement('canvas')
      pass.set('scope', layer, [0, 0, 1, 1], 1, cover, [0.1, 0.2, 0.3, 0.4])
      expect(uniforms.uLinear1.value).toBe(1)
      expect((uniforms.uLightRect1.value as THREE.Vector4).toArray()).toEqual([0.1, 0.2, 0.3, 0.4])
      const tex = uniforms.tLight1.value as THREE.CanvasTexture
      expect(tex.type).toBe(THREE.HalfFloatType)
      expect(tex.internalFormat).toBe('RGBA16F')
      expect(tex.premultiplyAlpha).toBe(true)
      // Again: the same texture, marked for upload.
      pass.set('scope', layer, [0, 0, 1, 1], 1, cover, [0.1, 0.2, 0.3, 0.4])
      expect(uniforms.tLight1.value).toBe(tex)
      // Back to an sRGB light canvas: a byte texture, linear mode off.
      pass.set('scope', layer, [0, 0, 1, 1], 1, cover)
      expect(uniforms.uLinear1.value).toBe(0)
      expect((uniforms.tLight1.value as THREE.CanvasTexture).type).toBe(THREE.UnsignedByteType)
      pass.set('scope', layer, [0, 0, 1, 1], 1, cover, [0, 0, 1, 1])
      pass.set('scope', null, null, 0)
      expect(uniforms.uLinear1.value).toBe(0)
      pass.set('scope', layer, [0, 0, 1, 1], 1, cover, [0, 0, 1, 1])
      pass.setSurface('scope', new THREE.Texture(), [0, 0, 1, 1], 1)
      expect(uniforms.uLinear1.value).toBe(0)
    } finally {
      pass.dispose()
    }
  })

  it('is active only while a source has light, and adds none while suspended', () => {
    const pass = new HudLightPass()
    try {
      expect(pass.active).toBe(false)
      const canvas = document.createElement('canvas')
      pass.set('reticle', canvas, [0.4, 0.4, 0.6, 0.6], 0.8)
      expect(pass.active).toBe(true)
      const uniforms = (pass as unknown as { uniforms: Record<string, THREE.IUniform> }).uniforms
      expect(uniforms.uGain0.value).toBe(0.8)
      expect((uniforms.tLight0.value as THREE.CanvasTexture).premultiplyAlpha).toBe(true)
      let gainInside = -1
      const renderer = { autoClear: true, setRenderTarget: () => {} } as unknown as THREE.WebGLRenderer
      const quad = (pass as unknown as { quad: { render: () => void } }).quad
      quad.render = () => { gainInside = uniforms.uGain0.value as number }
      const target = { texture: null } as unknown as THREE.WebGLRenderTarget
      pass.without(() => pass.render(renderer, target, target))
      expect(gainInside).toBe(0)
      expect(uniforms.uGain0.value).toBe(0.8)
      pass.set('reticle', null, null, 0)
      expect(pass.active).toBe(false)
    } finally {
      pass.dispose()
    }
  })
})
