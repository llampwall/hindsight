// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { clearLateCompiler, setLateCompiler } from './compileReady3d'
import { sharedWaterSnapshot } from './water3d'
import { emitterFrame, emitterTurn } from './levelEffects3d'

import {
  blackWhiteOf,
  cameraOffsetOf,
  cameraOffsetShift,
  depthFadeInscatterOf,
  depthFadeRangeOf,
  PARTICLE_GAME_TIME,
  edgeFadeAt,
  edgeFadeOf,
  type EffectFiles,
  facingMeshPoint,
  firstPersonPool,
  litEnv,
  litSun,
  localFacingOf,
  materialOf,
  particleBlendOf,
  particleBlendState,
  particleBlendTable,
  type MeshAxisRule,
  meshAxisRule,
  modeOf,
  nearFarOf,
  parallelQuadAxes,
  PARTICLE_VERTEX,
  ParticlePools,
  quadCenterOffsetOf,
  uploadedSpriteRect,
  particleExposureShare,
  programOf,
  SPRITE_QUAD_HALF_EXTENT,
  SPRITE_RECT_SQUARE,
  SYSTEM_DISABLE_NEAR_FADE,
  smoothNormals,
  spriteRectOf,
  spriteStyleTenQuad,
  verticalQuadHalf,
} from './particleDraw3d'
import {
  APPEARANCE_DOUBLE_SIDED,
  APPEARANCE_EDGE_FADE,
  CAMERA_FIRST_PERSON,
  RENDER_APPEARANCE_DOUBLE_SIDED,
  type IdleSystem,
  type IdleTexture,
  type LiveParticle,
} from './weaponIdleEffects3dModel'

function system(shader: string, program?: string, billboard = 0, model?: string): IdleSystem {
  return {
    location: '66917cbd', event: 0, eventFlags: 0, eventDuration: [1, 1], coordinateSystem: 0, cameraMode: 0, flags: 0, sizeScale: 1,
    particle: '9abe1a85',
    emitter: { flags: 0, appearance: 0, particleFlags: 0, shape: 0, axisScale: [1, 1, 1], direction: [0, 1, 0], startingInterpolant: [0, 0, 0], billboard, properties: {} },
    render: { appearance: 0, blendMode: 9, shader, program, textures: [], constants: {}, model },
  }
}

describe('programOf', () => {
  it('reads the program the Library names, else the himap shader family', () => {
    expect(programOf(system('4391da18', 'sprite'))).toBe('sprite')
    expect(programOf(system('d6b89d52', 'heat'))).toBe('heat')
    expect(programOf(system('9b1c511e'))).toBe('sprite')
    expect(programOf(system('96db07b6'))).toBe('mesh')
    expect(programOf(system('0461c4a7'))).toBe('flow')
  })

  it('does not draw distortion, reflect, or an unknown shader', () => {
    expect(programOf(system('7e36462d', 'distortion'))).toBeNull()
    expect(programOf(system('75c777c7', 'reflect'))).toBeNull()
    expect(programOf(system('4391da18'))).toBeNull()
  })

  it('gives a Library sprite its billboard mode, a mesh particle its mesh', () => {
    expect(modeOf(system('4391da18', 'sprite', 1))).toBe('facing')
    expect(modeOf(system('1b9b5020', 'mesh', 3, 'fx-12345678.bin'))).toBe('mesh')
    // Styles 0 and 1 stand a mesh on the camera's axes (vertex 8b9fc04d, billboardType 0 and 1).
    expect(modeOf(system('c047d2b0', 'sprite', 0, 'fx-a16ed9b7.bin'))).toBe('meshFacing')
    expect(modeOf(system('1b9b5020', 'mesh', 1, 'fx-12345678.bin'))).toBe('meshFacing')
    // A mesh of billboard style 10 lies on the style-10 quad's basis (infinite-library ede2f16).
    expect(modeOf(system('1b9b5020', 'mesh', 10, 'fx-12345678.bin'))).toBe('meshLocal')
    // A no-mesh billboard of style 6 or 10 on the mesh program lies on the marker's XZ plane (1190a1a);
    // a sprite-program billboard of style 6 keeps its own plane.
    expect(modeOf(system('1b9b5020', 'mesh', 6))).toBe('local')
    expect(modeOf(system('1b9b5020', 'mesh', 10))).toBe('local')
    expect(modeOf(system('4391da18', 'sprite', 6))).toBe('localVertical')
    expect(modeOf(system('7e36462d', 'distortion', 0))).toBeNull()
  })
})

describe('materialOf: sprite opacity without an alpha map', () => {
  const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
  const tex = (name: string, mono?: boolean): IdleTexture => ({ name, file: `fx-${name}.png`, layers: 1, srgb: false, signed: false, mono })
  const sprite = (...textures: IdleTexture[]): IdleSystem => {
    const s = system('4391da18', 'sprite', 1)
    s.render.textures = textures
    return s
  }
  const monoUniform = (s: IdleSystem) => materialOf(s, files, 'facing')?.uniforms.uBaseMono.value

  it('reads a one-channel base as its own alpha (the Frag streak, f146d2f5)', () => {
    expect(monoUniform(sprite(tex('baseTexture', true), tex('paletteTexture')))).toBe(1)
  })

  it('reads a heat map flipbook on its layers (the Frag heat ce428a50, 15 layers)', () => {
    const s = system('d6b89d52', 'heat', 1)
    const flipbook = { ...tex('baseTexture'), layers: 15 }
    s.render.textures = [flipbook, tex('alphaMap'), tex('paletteTexture'), { ...flipbook, name: 'heatMap' }, tex('heatPaletteTexture')]
    s.render.constants = { heatMap_texture_frameCount: [15] }
    const u = materialOf(s, files, 'facing')?.uniforms
    expect(u?.uHeatLayers.value).toBe(15)
    // The layer is picked by the heat map's own frame count (Library 7e5acef), 1 when absent.
    expect(u?.uHeatFrames.value).toBe(15)
    s.render.constants = {}
    expect(materialOf(s, files, 'facing')?.uniforms.uHeatFrames.value).toBe(1)
  })

  it('keeps the base alpha channel for a base that has one', () => {
    expect(monoUniform(sprite(tex('baseTexture', false), tex('paletteTexture')))).toBe(0)
    expect(monoUniform(sprite(tex('baseTexture'), tex('paletteTexture')))).toBe(0)
  })
})

describe('materialOf: base and alpha maps with their mip chains (the Flag Spawn dots, effe 8e0fadad)', () => {
  it('asks for the mipped base and alpha maps and the plain palette', () => {
    const asked: Array<[string, boolean]> = []
    const files = { texture: (file: string, _srgb: boolean, mips = false) => { asked.push([file, mips]); return new THREE.Texture() } } as unknown as EffectFiles
    const s = system('e49f1516', 'sprite', 1)
    const tex = (name: string, file: string): IdleTexture => ({ name, file, layers: 1, srgb: true, signed: false })
    // System 4 of the Flag Spawn effect: base 3ef499ba repeated 45x50 across a 0.17 m quad.
    s.render.textures = [tex('baseTexture', 'fx-3ef499ba.png'), tex('alphaMap', 'fx-78da190e.png'), tex('paletteTexture', 'fx-pal.png')]
    s.render.constants = { baseTexture_texture_transform: [45, 50, 0, 0] }
    expect(materialOf(s, files, 'facing')).not.toBeNull()
    expect(asked).toContainEqual(['fx-3ef499ba.png', true])
    expect(asked).toContainEqual(['fx-78da190e.png', true])
    expect(asked).toContainEqual(['fx-pal.png', false])
  })
})

describe('materialOf: the exposure override (useExposureOverride, exposureAmount)', () => {
  const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
  const crackle = (constants: Record<string, number[]>): IdleSystem => {
    const s = system('e2ec040c', 'mesh', 1)
    s.render.textures = ['baseTexture', 'uvDistortionMap', 'alphaMap'].map((name) => ({ name, file: `fx-${name}.png`, layers: 1, srgb: false, signed: false }))
    s.render.constants = constants
    return s
  }
  const exposureAt = (m: THREE.ShaderMaterial | null, view: number): number => {
    m?.onBeforeRender({ toneMappingExposure: view } as THREE.WebGLRenderer, new THREE.Scene(), new THREE.Camera(), new THREE.BufferGeometry(), new THREE.Object3D(), null as unknown as THREE.Group)
    return m?.uniforms.uExposure.value
  }

  it('reads the share: exposureAmount with the override, 1 without', () => {
    expect(particleExposureShare({ useExposureOverride: [1], exposureAmount: [0] })).toBe(0)
    expect(particleExposureShare({ useExposureOverride: [1], exposureAmount: [0.5] })).toBe(0.5)
    expect(particleExposureShare({ useExposureOverride: [0], exposureAmount: [0] })).toBe(1)
    expect(particleExposureShare({})).toBe(1)
  })

  it('draws the broken shield crackle (b7ebbb87, amount 0) unexposed: 1 / the view exposure', () => {
    expect(exposureAt(materialOf(crackle({ useExposureOverride: [1], exposureAmount: [0] }), files, 'facing'), 4)).toBeCloseTo(0.25)
    expect(exposureAt(materialOf(crackle({ useExposureOverride: [1], exposureAmount: [0.5] }), files, 'facing'), 4)).toBeCloseTo(2.5 / 4)
  })

  it('leaves a particle without the override as the scene exposes it', () => {
    const m = materialOf(crackle({}), files, 'facing')
    expect(m?.uniforms.uExposure.value).toBe(1)
    expect(exposureAt(m, 4)).toBe(1)
  })

  it('disableExposure ranks (2 multiply, 4 double_multiply, 7 multiply_add) skip the exposure multiply even without the look\'s own override', () => {
    for (const rank of [2, 4, 7]) {
      const s = crackle({})
      s.render.blendMode = rank
      // share 0 -> shieldExposure(0, view) = 1 / view, which the output pass's own x view cancels.
      expect(exposureAt(materialOf(s, files, 'facing'), 4)).toBeCloseTo(0.25)
    }
  })

  it('a non-disableExposure rank is unaffected by this override', () => {
    const s = crackle({})
    s.render.blendMode = 3
    const m = materialOf(s, files, 'facing')
    expect(m?.uniforms.uExposure.value).toBe(1)
  })
})

describe('materialOf: rank 0 draws opaque (blending off, depth written, outside the transparent pass)', () => {
  const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles

  it('rank 0 disables blending and writes depth', () => {
    const s = system('4391da18', 'sprite', 1)
    s.render.blendMode = 0
    s.render.textures = [{ name: 'baseTexture', file: 'fx-base.png', layers: 1, srgb: false, signed: false }]
    const m = materialOf(s, files, 'facing')
    expect(m?.transparent).toBe(false)
    expect(m?.depthWrite).toBe(true)
    expect(m?.blending).toBe(THREE.NoBlending)
  })

  it('every other rank keeps blending on, depth unwritten, in the transparent pass', () => {
    const s = system('4391da18', 'sprite', 1)
    s.render.blendMode = 9
    s.render.textures = [{ name: 'baseTexture', file: 'fx-base.png', layers: 1, srgb: false, signed: false }]
    const m = materialOf(s, files, 'facing')
    expect(m?.transparent).toBe(true)
    expect(m?.depthWrite).toBe(false)
    expect(m?.blending).toBe(THREE.CustomBlending)
  })
})

describe('materialOf: rank 5 (pre_multiplied_alpha) scales the written alpha by the look\'s own premultiplied_alpha_scale', () => {
  const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles

  it('rank 5 reads premultiplied_alpha_scale into uAlphaScale', () => {
    const s = system('4391da18', 'sprite', 1)
    s.render.blendMode = 5
    s.render.textures = [{ name: 'baseTexture', file: 'fx-base.png', layers: 1, srgb: false, signed: false }]
    s.render.constants = { premultiplied_alpha_scale: [0.4] }
    expect(materialOf(s, files, 'facing')?.uniforms.uAlphaScale.value).toBe(0.4)
  })

  it('rank 5 without the constant defaults to 1 (identity)', () => {
    const s = system('4391da18', 'sprite', 1)
    s.render.blendMode = 5
    s.render.textures = [{ name: 'baseTexture', file: 'fx-base.png', layers: 1, srgb: false, signed: false }]
    expect(materialOf(s, files, 'facing')?.uniforms.uAlphaScale.value).toBe(1)
  })

  it('a non-rank-5 look ignores premultiplied_alpha_scale (uAlphaScale stays 1)', () => {
    const s = system('4391da18', 'sprite', 1)
    s.render.blendMode = 9
    s.render.textures = [{ name: 'baseTexture', file: 'fx-base.png', layers: 1, srgb: false, signed: false }]
    s.render.constants = { premultiplied_alpha_scale: [0.4] }
    expect(materialOf(s, files, 'facing')?.uniforms.uAlphaScale.value).toBe(1)
  })
})

describe('materialOf: the traced recipes (Library 0facd51)', () => {
  const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
  const tex = (name: string, layers = 1): IdleTexture => ({ name, file: `fx-${name}.png`, layers, srgb: false, signed: false })

  it('reads the palette on its own layers, with its desaturation and single-channel flag', () => {
    const s = system('9b1c511e', 'sprite', 1)
    s.render.textures = [tex('baseTexture'), tex('alphaMap'), tex('paletteTexture', 4)]
    s.render.constants = { paletteTexture_texture_frameCount: [4], baseTextureDesaturation: [0.5], singleChannelColor: [1] }
    const u = materialOf(s, files, 'facing')?.uniforms
    expect(u?.uPaletteFrames.value).toBe(4)
    expect(u?.uPaletteDepth.value).toBe(4)
    expect(u?.uDesaturation.value).toBe(0.5)
    expect(u?.uSingleChannel.value).toBe(1)
  })

  it('draws the self-palette program and tells plasma apart by its second noise', () => {
    const self = system('eba5df59', 'selfpalette', 1)
    self.render.textures = [tex('baseTexture'), tex('paletteTexture')]
    expect(programOf(self)).toBe('selfpalette')
    expect(materialOf(self, files, 'facing')?.defines.SELFPALETTE_SHADER).toBe('')
    const plasma = system('7094f70e', 'sprite', 1)
    plasma.render.textures = [tex('baseTexture'), tex('paletteTexture'), tex('plasmaNoiseTextureB', 3)]
    const m = materialOf(plasma, files, 'facing')
    expect(m?.defines.PLASMA_SHADER).toBe('')
    expect(m?.uniforms.uPlasmaNoiseBLayers.value).toBe(3)
    // No depth fade range: no scene depth read (the threshold's fade is 0, 7094f70e 172bcccb L800).
    expect(m?.defines.PLASMA_DEPTH_FADE).toBeUndefined()
    // The Oddball crackle 00407324: range 0.1, prt3 appearance 0x84 (bit 2, the fade's switch), read
    // against the shared scene snapshot.
    plasma.render.constants = { DepthFadeRange: [0.1], DepthFadeExponent: [1], plasmaValueMultiplier: [1] }
    plasma.render.appearance = 0x80
    expect(materialOf(plasma, files, 'facing')?.defines.PLASMA_DEPTH_FADE).toBeUndefined()
    plasma.render.appearance = 0x84
    const faded = materialOf(plasma, files, 'facing')
    expect(faded?.defines.PLASMA_DEPTH_FADE).toBe('')
    expect(faded?.uniforms.uPlasmaFade.value.toArray()).toEqual([expect.closeTo(0.1, 9), 0, 1, 1])
    expect(faded?.uniforms.uWaterDepth).toBe(sharedWaterSnapshot().uniforms.uWaterDepth)
  })

  it('reads the plasma palette by noise difference and height off the surface, its noises crawling on the game clock (66607b16, 172bcccb)', () => {
    const plasma = system('7094f70e', 'sprite', 1)
    plasma.render.textures = [tex('baseTexture'), tex('paletteTexture'), tex('plasmaNoiseTextureB')]
    plasma.render.appearance = 0x84
    plasma.render.constants = { DepthFadeRange: [0.1], DepthFadeInvert: [1], DepthFadeExponent: [1], plasmaValueMultiplier: [1], plasmaNoiseASlideU: [0.55], plasmaNoiseASlideV: [0.55], plasmaNoiseBSlideU: [-0.55], plasmaNoiseBSlideV: [-0.55] }
    const m = materialOf(plasma, files, 'facing')!
    expect(m.uniforms.uPlasmaFade.value.toArray()).toEqual([expect.closeTo(0.1, 6), 1, 1, 1])
    expect(m.uniforms.uPlasmaSlide.value.toArray()).toEqual([0.55, 0.55, -0.55, -0.55])
    // One shared clock, never a copy: the action scene writes it once a frame.
    expect(m.uniforms.uPlasmaTime).toBe(PARTICLE_GAME_TIME)
    // An export without the two flags has them on; an exported 0 turns each off.
    expect(m.uniforms.uPlasmaMode.value.toArray()).toEqual([1, 1])
    plasma.render.constants = { ...plasma.render.constants, plasmaDistortRandomOffset: [0], plasmaDepthFadeAsPaletteV: [0] }
    expect(materialOf(plasma, files, 'facing')!.uniforms.uPlasmaMode.value.toArray()).toEqual([0, 0])
    expect(m.fragmentShader).toContain('float paletteV = plasmaFadeV ? plasmaFade : vParams.x;')
    // With nothing known behind it, a fade is that of a surface out of range: none when inverted.
    expect(m.fragmentShader).toContain('if (uWaterSnap < 0.5) return uPlasmaFade.y > 0.5 ? 0.0 : 1.0;')
  })

  it('draws the broken shield crackle b7ebbb87 only against the surface behind it (e2ec040c f3b6d27e, inverted fade)', () => {
    const crackle = system('e2ec040c', 'mesh', 1)
    crackle.render.blendMode = 9
    crackle.render.textures = [tex('baseTexture'), tex('uvDistortionMap'), tex('alphaMap', 4)]
    crackle.render.constants = { DepthFadeRange: [0.1], DepthFadeInvert: [1], DepthFadeExponent: [1] }
    crackle.render.appearance = 0x84
    const m = materialOf(crackle, files, 'facing')!
    expect(m.defines.COLOR_DEPTH_FADE).toBe('')
    // Range 0.1 wu, inverted, exponent 1; blend 9 fades the color (ecInscatterScale 0).
    expect(m.uniforms.uPlasmaFade.value.toArray()).toEqual([expect.closeTo(0.1, 6), 1, 1, 0])
    expect(m.uniforms.uWaterDepth).toBe(sharedWaterSnapshot().uniforms.uWaterDepth)
    crackle.render.appearance = 0x80
    expect(materialOf(crackle, files, 'facing')!.defines.COLOR_DEPTH_FADE).toBeUndefined()
  })

  it('fades the flame flipbook c8fefad4 color by its DepthFadeRange (Oddball flames 029c944c)', () => {
    const flame = system('c8fefad4', 'sprite', 9)
    flame.render.textures = [tex('baseTexture', 16), tex('alphaMap', 16), tex('paletteTexture')]
    flame.render.constants = { DepthFadeRange: [1], DepthFadeExponent: [1] }
    // prt3 appearance 0x85: bit 2 on (the flames); 0x91 (the shells) would leave it off.
    flame.render.appearance = 0x91
    expect(materialOf(flame, files, 'facing')?.defines.COLOR_DEPTH_FADE).toBeUndefined()
    flame.render.appearance = 0x85
    const m = materialOf(flame, files, 'facing')
    expect(m?.defines.COLOR_DEPTH_FADE).toBe('')
    expect(m?.defines.PLASMA_DEPTH_FADE).toBe(undefined)
    // Blend 9 binds engine-constants entry 2 (ecInscatterScale 0): the color fades (w 0).
    expect(m?.uniforms.uPlasmaFade.value.toArray()).toEqual([1, 0, 1, 0])
    expect(m?.uniforms.uWaterDepth).toBe(sharedWaterSnapshot().uniforms.uWaterDepth)
    flame.render.constants = {}
    expect(materialOf(flame, files, 'facing')?.defines.COLOR_DEPTH_FADE).toBeUndefined()
  })

  it('fades the derived sprite shader 4391da18 by DepthFadeRange x sizeScale (the Frag sphere c9316f79, 41a9bb4d L693-L744)', () => {
    const sphere = system('4391da18', 'sprite', 1)
    sphere.render.blendMode = 9
    sphere.render.textures = [tex('baseTexture')]
    sphere.render.constants = { DepthFadeRange: [0.5], DepthFadeExponent: [1] }
    sphere.render.appearance = 0x90
    expect(materialOf(sphere, files, 'facing')?.defines.COLOR_DEPTH_FADE).toBeUndefined()
    sphere.render.appearance = 0x94
    sphere.sizeScale = 2
    const m = materialOf(sphere, files, 'facing')
    expect(m?.defines.COLOR_DEPTH_FADE).toBe('')
    // The listing divides by DepthFadeRange x sizeScale; rank 9 binds ecInscatterScale 0: the color fades.
    expect(m?.uniforms.uPlasmaFade.value.toArray()).toEqual([expect.closeTo(1, 6), 0, 1, 0])
    expect(m?.uniforms.uWaterDepth).toBe(sharedWaterSnapshot().uniforms.uWaterDepth)
    expect(depthFadeRangeOf('4391da18', { DepthFadeRange: [0.2] }, { sizeScale: 1, effectScale: 0.5 })).toBeCloseTo(0.1, 6)
    // Every sprite-core listing divides by the same product (e478aa64 1e0b2286 L716); the plasma program keeps the bare range.
    expect(depthFadeRangeOf('e478aa64', { DepthFadeRange: [0.8] }, { sizeScale: 2 })).toBeCloseTo(1.6, 6)
    expect(depthFadeRangeOf('7094f70e', { DepthFadeRange: [0.8] }, { sizeScale: 2 })).toBeCloseTo(0.8, 6)
    // DepthFadeAsVCoord forces its fade to 1, as e478aa64's.
    sphere.render.constants = { DepthFadeRange: [0.5], DepthFadeAsVCoord: [1] }
    expect(materialOf(sphere, files, 'facing')?.defines.COLOR_DEPTH_FADE).toBeUndefined()
  })

  it('fades the sprite program e478aa64 color by its DepthFadeRange (the Spike glow c862e267, 1e0b2286 L684-735)', () => {
    const glow = system('e478aa64', 'sprite', 1)
    glow.render.blendMode = 3
    glow.render.textures = [tex('baseTexture')]
    glow.render.constants = { DepthFadeRange: [0.8], DepthFadeExponent: [1] }
    glow.render.appearance = 0x80
    expect(materialOf(glow, files, 'facing')?.defines.COLOR_DEPTH_FADE).toBeUndefined()
    glow.render.appearance = 0x84
    const m = materialOf(glow, files, 'facing')
    expect(m?.defines.COLOR_DEPTH_FADE).toBe('')
    // The tag's own range (0.8 wu); blend 3 binds entry 1 (ecInscatterScale 1): the alpha fades (w 1).
    expect(m?.uniforms.uPlasmaFade.value.toArray()).toEqual([expect.closeTo(0.8, 6), 0, 1, 1])
    // The same shader drawn additive (rank 9) fades its color instead.
    glow.render.blendMode = 9
    expect(materialOf(glow, files, 'facing')?.uniforms.uPlasmaFade.value.w).toBe(0)
    glow.render.blendMode = 3
    expect(m?.uniforms.uWaterDepth).toBe(sharedWaterSnapshot().uniforms.uWaterDepth)
    // DepthFadeAsVCoord forces e478aa64's fade to 1; a range of 0 (the starburst c18204c9) has none.
    glow.render.constants = { DepthFadeRange: [0.1], DepthFadeAsVCoord: [1] }
    expect(materialOf(glow, files, 'facing')?.defines.COLOR_DEPTH_FADE).toBeUndefined()
    glow.render.constants = { DepthFadeRange: [0] }
    expect(materialOf(glow, files, 'facing')?.defines.COLOR_DEPTH_FADE).toBeUndefined()
    // The lerp pair of the listings: rgb x lerp(1, fade, 1 - k), a x lerp(1, fade, k).
    expect(m?.fragmentShader).toContain('color *= mix(1.0, depthFade, 1.0 - uPlasmaFade.w);')
    expect(m?.fragmentShader).toContain('o *= mix(1.0, depthFade, uPlasmaFade.w);')
    // ecInscatterScale per rank (sweep-blend.md section 4): 0 on the additive ranks 1 and 9 only.
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(depthFadeInscatterOf)).toEqual([1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1])
    // Another sprite-core shader keeps no fade.
    const other = system('9b1c511e', 'sprite', 3)
    other.render.textures = [tex('baseTexture')]
    other.render.constants = { DepthFadeRange: [0.1] }
    other.render.appearance = 0x84
    expect(materialOf(other, files, 'facing')?.defines.COLOR_DEPTH_FADE).toBeUndefined()
  })

  it('draws a first-person-only system squished on the idle layer, fading by its unsquished depth (oddball-fp-depth.md 1.4-1.5)', () => {
    const flame = system('c8fefad4', 'sprite', 1)
    flame.render.textures = [tex('baseTexture', 16), tex('alphaMap', 16), tex('paletteTexture')]
    flame.render.constants = { DepthFadeRange: [1], DepthFadeExponent: [1] }
    flame.render.appearance = 0x85
    flame.cameraMode = CAMERA_FIRST_PERSON
    expect(firstPersonPool(flame, true)).toBe(true)
    expect(firstPersonPool(flame, false)).toBe(false)
    expect(firstPersonPool({ ...flame, cameraMode: 0 }, true)).toBe(false)
    expect(firstPersonPool({ ...flame, cameraMode: 2 }, true)).toBe(false)
    const idle = new ParticlePools(new THREE.Object3D(), 'weapon-idle-effect', null, false, false, true)
    const m = idle.poolOf('fp', flame, files)!.mesh.material as THREE.ShaderMaterial
    expect(m.defines.FIRST_PERSON_SQUISH).toBe('')
    expect(m.defines.COLOR_DEPTH_FADE).toBe('')
    // Drawn with the rig's squish (fpDepth3d), its fade's own depth unsquished (s = s' / 0.85).
    expect(m.vertexShader).toContain('gl_Position.z = 0.85 * gl_Position.z - 0.15 * gl_Position.w;')
    expect(m.fragmentShader).toContain('return gl_FragCoord.z / 0.85;')
    expect(m.fragmentShader).toContain('plasmaViewDepth(particleWindowDepth())')
    // A system shared with third person, and a layer that does not squish, keep the world's depth.
    const shared = idle.poolOf('shared', { ...flame, cameraMode: 0 }, files)!.mesh.material as THREE.ShaderMaterial
    expect(shared.defines.FIRST_PERSON_SQUISH).toBeUndefined()
    const shot = new ParticlePools(new THREE.Object3D(), 'game-shot-effect').poolOf('fp', flame, files)!.mesh.material as THREE.ShaderMaterial
    expect(shot.defines.FIRST_PERSON_SQUISH).toBeUndefined()
  })
})

describe('materialOf: Recharge skylight rain 41fb083d (fades, mid point, lit scroll)', () => {
  const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
  const tex = (name: string): IdleTexture => ({ name, file: `fx-${name}.png`, layers: 1, srgb: true, signed: false })
  // 67b260b5: the static droplet sheet on e49f1516, its tag values (le-high.json, the gamefiles census).
  const sheet = (): IdleSystem => {
    const s = system('e49f1516', 'sprite', 10, 'fx-b6dd13c0.bin')
    s.flags = 0x481100
    s.nearFade = [0.2, 1]
    s.farFade = [10000, 0.0001]
    s.render.textures = [tex('baseTexture'), tex('alphaMap')]
    s.render.constants = { ALPHA_BLACK_WHITE_POINT: [1], alphaTextureBlackPoint: [0.05], alphaTextureWhitePoint: [1], alphaTextureMidPoint: [0.6] }
    return s
  }

  it('fades the sheet by its near and far fades, and drops a near fade its flags disable', () => {
    const v = (s: IdleSystem) => (materialOf(s, files, 'meshLocal')?.uniforms.uNearFar.value as THREE.Vector4).toArray()
    expect(v(sheet())).toEqual([0.2, 1, 10000, 0.0001])
    const off = sheet()
    off.flags |= SYSTEM_DISABLE_NEAR_FADE
    expect(v(off)).toEqual([0, 0, 10000, 0.0001])
    const none = sheet()
    delete none.nearFade
    delete none.farFade
    expect(nearFarOf(none).toArray()).toEqual([0, 0, 0, 0])
  })

  it('carries the camera offset times the size scale, and the program shifts every vertex by it', () => {
    const s = sheet()
    expect(materialOf(s, files, 'meshLocal')?.uniforms.uCameraOffset.value).toBe(0)
    s.cameraOffset = -0.1
    s.sizeScale = 2
    expect(cameraOffsetOf(s)).toBeCloseTo(-0.2)
    expect(materialOf(s, files, 'meshLocal')?.uniforms.uCameraOffset.value).toBeCloseTo(-0.2)
    // Every branch builds from the shifted center (and the mesh branch shifts its vertex): the
    // camera-facing mesh (uFacing 7/8), vertical, local, parallel and facing branches.
    expect(PARTICLE_VERTEX.match(/vec3 at = center \+ camShift;/g)).toHaveLength(5)
    expect(PARTICLE_VERTEX).toMatch(/if \(uFacing > 6\.5\) \{[^}]*vec3 at = center \+ camShift;/)
    expect(PARTICLE_VERTEX).toContain('w.xyz += camShift;')
  })

  it('turns the camera offset and the near fade off live through their window switches, uniform only', () => {
    const g = globalThis as Record<string, unknown>
    const s = sheet()
    s.cameraOffset = -0.5
    const u = materialOf(s, files, 'meshLocal')!.uniforms
    try {
      expect(u.uCameraOffset.value).toBeCloseTo(-0.5)
      expect((u.uNearFar.value as THREE.Vector4).toArray()).toEqual([0.2, 1, 10000, 0.0001])
      g.__it3dParticleCameraOffset = false
      g.__it3dParticleNearFade = false
      expect(u.uCameraOffset.value).toBe(0)
      expect((u.uNearFar.value as THREE.Vector4).toArray()).toEqual([0, 0, 10000, 0.0001])
      delete g.__it3dParticleCameraOffset
      delete g.__it3dParticleNearFade
      expect(u.uCameraOffset.value).toBeCloseTo(-0.5)
      expect((u.uNearFar.value as THREE.Vector4).toArray()).toEqual([0.2, 1, 10000, 0.0001])
    } finally {
      delete g.__it3dParticleCameraOffset
      delete g.__it3dParticleNearFade
    }
  })

  it("puts the Frag's -0.5 offset particle 0.5 u nearer the camera, behind it only inside 0.5 u (no clamp)", () => {
    const center = new THREE.Vector3(0, 0, 0)
    for (const d of [1, 2, 3]) {
      const cam = new THREE.Vector3(d, 0, 0)
      const at = center.clone().add(cameraOffsetShift(center, cam, -0.5))
      expect(cam.distanceTo(at)).toBeCloseTo(d - 0.5)
    }
    // A particle 0.3 u from the camera crosses it: the listing has no clamp.
    const near = new THREE.Vector3(0.7, 0, 0)
    const cam = new THREE.Vector3(1, 0, 0)
    expect(near.clone().add(cameraOffsetShift(near, cam, -0.5)).x).toBeCloseTo(1.2)
  })

  it("remaps the sheet's alpha through its mid point, halfway when a shader declares none", () => {
    const u = materialOf(sheet(), files, 'meshLocal')?.uniforms
    expect((u?.uAlphaBW.value as THREE.Vector4).toArray().map((x) => Math.fround(x))).toEqual([1, 0.05, 1, 0.6].map(Math.fround))
    expect(blackWhiteOf({ ALBEDO_BLACK_WHITE_POINT: [1], baseTextureBlackPoint: [0.2], baseTextureWhitePoint: [0.8] }, 'ALBEDO_BLACK_WHITE_POINT', 'baseTexture').toArray())
      .toEqual([1, 0.2, 0.8, 0.5])
    expect(blackWhiteOf({}, 'ALPHA_BLACK_WHITE_POINT', 'alphaTexture').toArray()).toEqual([0, 0, 1, 0.5])
  })

  it('gives the mesh-shaped lit program (9d637765, 6a89ea98) the mesh UV block: slide, distortion, normal UV', () => {
    const s = system('9d637765', 'lit', 10, 'fx-a807529f.bin')
    s.render.textures = [tex('baseTexture'), tex('uvDistortionMap'), tex('alphaMap'), tex('normalMap'), tex('reflection_map')]
    s.render.constants = { basemapSlideV: [-1.5], uvDistortionMapSlideV: [0.25], baseMapUseScrollingUV: [1], baseMapUVDistortionStrength: [0.6], normalMapUseScrollingUV: [1], normalMapUVDistortionStrength: [0.3] }
    const m = materialOf(s, files, 'meshLocal') as THREE.ShaderMaterial
    expect(m.defines.LIT_SHADER).toBe('')
    expect(m.defines.MODEL_SHADER).toBe('')
    expect(m.defines.MESH_FRESNEL).toBeUndefined()
    expect((m.uniforms.uSlide.value as THREE.Vector4).toArray()).toEqual([0, -1.5, 0, 0.25])
    expect((m.uniforms.uDistort.value as THREE.Vector4).toArray()).toEqual([0.6, 0, 1, 0])
    expect((m.uniforms.uNormalScroll.value as THREE.Vector2).toArray()).toEqual([1, 0.3])
    // A lit shader without a distortion map keeps the plain UV (no MODEL_SHADER).
    const plain = system('3bdf674a', 'lit', 1)
    plain.render.textures = [tex('baseTexture'), tex('normalMap')]
    expect(materialOf(plain, files, 'facing')?.defines.MODEL_SHADER).toBeUndefined()
  })
})

describe('materialOf: the tint program (Library 7882650)', () => {
  const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
  const tex = (name: string): IdleTexture => ({ name, file: `fx-${name}.png`, layers: 1, srgb: false, signed: false })

  it('draws 2aed88e9 from its Tex_01 with its random tint', () => {
    const s = system('2aed88e9', 'tint', 1)
    s.render.textures = [tex('Tex_01')]
    s.render.constants = { Tex_01_Mult: [2], Tex_01_Pow: [3], tex01_randomizeUVs: [1], tint_min: [0.1, 0.2, 0.3], tint_max: [0.4, 0.5, 0.6], tint_mult_min: [1], tint_mult_max: [4], randomMult: [1], randomColor: [0] }
    expect(programOf(s)).toBe('tint')
    const m = materialOf(s, files, 'facing')
    expect(m?.defines.TINT_SHADER).toBe('')
    expect((m?.uniforms.uTintTex.value as THREE.Vector4).toArray()).toEqual([2, 3, 1, 0])
    expect((m?.uniforms.uTintMax.value as THREE.Vector4).toArray()).toEqual([0.4, 0.5, 0.6, 1])
    expect((m?.uniforms.uTintMult.value as THREE.Vector4).toArray()).toEqual([1, 4, 1, 0])
  })

  it('draws the lit program unlit by any probe until one is bound (litEnv)', () => {
    const s = system('3bdf674a', 'lit', 1)
    s.render.textures = [tex('baseTexture'), tex('normalMap')]
    s.render.constants = { overrideRoughness: [0.4], nonMetalIor: [1.5], flipNormalMapY: [1], normalMapStrength: [0.8] }
    expect(programOf(s)).toBe('lit')
    const m = materialOf(s, files, 'facing') as THREE.ShaderMaterial
    expect(m.defines.LIT_SHADER).toBe('')
    expect(m.defines.LIT_NO_ENV).toBe('')
    expect((m.uniforms.uLitFlags.value as THREE.Vector4).toArray()).toEqual([1, 1, 1, 1])
    expect((m.uniforms.uLitMat.value as THREE.Vector4).toArray()).toEqual([0, 0.4, 1.5, 0])
    const env = new THREE.Texture()
    env.image = { width: 768, height: 256 }
    litEnv(m, env)
    expect(m.defines.LIT_NO_ENV).toBeUndefined()
    expect(m.defines.ENVMAP_TYPE_CUBE_UV).toBe('')
    expect(m.defines.CUBEUV_MAX_MIP).toBe('6.0')
    expect(Number(m.defines.CUBEUV_TEXEL_HEIGHT)).toBeCloseTo(1 / 256, 9)
    expect(Number(m.defines.CUBEUV_TEXEL_WIDTH)).toBeCloseTo(1 / (3 * 112), 9)
    litEnv(m, null)
    expect(m.defines.LIT_NO_ENV).toBe('')
    expect(m.defines.CUBEUV_MAX_MIP).toBeUndefined()
  })

  it('lights ece67da0 (blast smoke 9abe1a85) by one multiply on the tinted albedo, no added probe or specular', () => {
    // Forward pixel 4a37d315: rgb = base x COLOR0 x (1 - overrideMetallic) x light + heat. With the
    // added terms off, the Spike cloud's tint (0.198, 0.227, 0.202) scales all of its light: under
    // a white probe of 1 and no sun its color is the tint, not the probe's white.
    const s = system('ece67da0', 'lit', 1)
    s.render.textures = [tex('baseTexture'), tex('normalMap'), tex('heatMap'), tex('heatPaletteTexture')]
    s.render.constants = { overrideMetallic: [0], overrideRoughness: [1], nonMetalIor: [0.04], heatIntensity: [1000], heatFalloff: [6] }
    const m = materialOf(s, files, 'facing') as THREE.ShaderMaterial
    const f = (m.uniforms.uLitFlags.value as THREE.Vector4).toArray()
    expect(f).toEqual([1, 0, 0, 0])
    const tint = [0.198, 0.227, 0.202]
    const amb = 1
    // The shader's line with z = w = 0: color = 0 + (amb x 1 + sun x kernel x (1 - F)) x albedo.
    const out = tint.map((t) => (f[2] > 0.5 ? amb : 0) + amb * t)
    expect(out).toEqual(tint)
    expect((m.uniforms.uHeatParams.value as THREE.Vector4).toArray()).toEqual([6, 1000, 0, 0])
  })

  it('lights a lit material by the sun, from the surface toward the light', () => {
    const s = system('cd761c37', 'lit', 1)
    s.render.textures = [tex('baseTexture')]
    const m = materialOf(s, files, 'facing') as THREE.ShaderMaterial
    expect((m.uniforms.uLitFlags.value as THREE.Vector4).toArray()).toEqual([0, 0, 0, 0])
    const sun = new THREE.DirectionalLight(new THREE.Color(1, 0.5, 0.25), 2)
    sun.position.set(0, 10, 0)
    sun.updateMatrixWorld()
    sun.target.updateMatrixWorld()
    litSun(m, sun)
    expect((m.uniforms.uSunDir.value as THREE.Vector3).toArray()).toEqual([0, 1, 0])
    expect((m.uniforms.uSun.value as THREE.Vector3).toArray()).toEqual([2, 1, 0.5])
    litSun(m, null)
    expect((m.uniforms.uSun.value as THREE.Vector3).toArray()).toEqual([0, 0, 0])
  })

  it('draws the radial program from tex01, its ripple and masks on their own layer counts', () => {
    const s = system('8a02d824', 'radial', 1)
    s.render.textures = [tex('tex01'), { ...tex('ripplenoise'), layers: 4 }, { ...tex('mask_tex'), layers: 2 }, tex('mask2_tex')]
    s.render.constants = { ripplenoise_texture_frameCount: [4], tex01_texture_transform: [2, 2, 0.5, 0] }
    expect(programOf(s)).toBe('radial')
    const u = materialOf(s, files, 'facing')?.uniforms
    expect(u?.uRadialHasTex1.value).toBe(1)
    expect(u?.uRadialRippleLayers.value).toBe(4)
    expect(u?.uRadialRippleFrames.value).toBe(4)
    expect(u?.uRadialMaskLayers.value).toBe(2)
    expect((u?.uRadialMasks.value as THREE.Vector2).toArray()).toEqual([1, 1])
    expect((u?.uRadialTex1Xf.value as THREE.Vector4).toArray()).toEqual([2, 2, 0.5, 0])
  })

  it('draws 75d9ae29 from its ripple noise alone, and 455c929b by its recipe (alpha map and palette on their own samplers)', () => {
    const ripple = system('75d9ae29', 'radial', 1)
    ripple.render.textures = [tex('ripplenoise')]
    expect(materialOf(ripple, files, 'facing')?.uniforms.uRadialHasTex1.value).toBe(0)
    const named = system('455c929b', 'radial', 1)
    named.render.textures = [tex('Tex_01'), tex('Texture_02'), tex('Tex_Alpha'), tex('Tex_Palette'), tex('Tex_UVDist')]
    named.render.constants = { ...named.render.constants, Tex_Alpha_Mult: [2], Tex_Alpha_Pow: [3], Palette_Offset_Mult: [0.5], Use_Palette: [1] }
    const u = materialOf(named, files, 'facing')?.uniforms
    expect((u?.uRadialTex2Flags.value as THREE.Vector2).toArray()).toEqual([1, 1])
    expect(u?.uRadialPalette.value).not.toBe(u?.uRadialAlpha.value)
    expect((u?.uRadialTexFactors.value as THREE.Vector4).toArray()).toEqual([2, 3, 1, 1])
    expect((u?.uRadialTexFactors2.value as THREE.Vector4).toArray()).toEqual([1, 1, 0.5, 1])
    expect(u?.uRadialUsePalette.value).toBe(1)
  })

  it('draws billboard styles 6 and 10 fixed in the marker frame, 4 vertical, and not 5, 7, 8, 9', () => {
    expect(modeOf(system('4391da18', 'sprite', 6))).toBe('localVertical')
    expect(modeOf(system('4391da18', 'sprite', 10))).toBe('local')
    expect(modeOf(system('4391da18', 'sprite', 4))).toBe('vertical')
    for (const b of [5, 7, 8, 9]) expect(modeOf(system('4391da18', 'sprite', b))).toBeNull()
    const s = system('4391da18', 'sprite', 10)
    s.render.textures = [tex('baseTexture')]
    expect(materialOf(s, files, 'local')?.uniforms.uFacing.value).toBe(3)
    expect(materialOf(s, files, 'localVertical')?.uniforms.uFacing.value).toBe(4)
    expect(materialOf(s, files, 'vertical')?.uniforms.uFacing.value).toBe(6)
  })

  it('draws nothing for a tint system without its texture', () => {
    expect(materialOf(system('2aed88e9', 'tint', 1), files, 'facing')).toBeNull()
  })
})

describe('particleBlendTable: the game\'s per-rank COLOR blend (libtool blendstate, exe 0x140bb7db0)', () => {
  it('rank 1 additive is One / One with the Add equation', () => {
    expect(particleBlendOf(1)).toEqual({ equation: THREE.AddEquation, src: THREE.OneFactor, dst: THREE.OneFactor })
  })
  it('rank 2 multiply is DestColor / Zero', () => {
    expect(particleBlendOf(2)).toEqual({ equation: THREE.AddEquation, src: THREE.DstColorFactor, dst: THREE.ZeroFactor })
  })
  it('rank 3 alpha_blend is SrcAlpha / InvSrcAlpha', () => {
    expect(particleBlendOf(3)).toEqual({ equation: THREE.AddEquation, src: THREE.SrcAlphaFactor, dst: THREE.OneMinusSrcAlphaFactor })
  })
  it('rank 4 double_multiply is DestColor / SrcColor', () => {
    expect(particleBlendOf(4)).toEqual({ equation: THREE.AddEquation, src: THREE.DstColorFactor, dst: THREE.SrcColorFactor })
  })
  it('rank 5 pre_multiplied_alpha is One / InvSrcAlpha', () => {
    expect(particleBlendOf(5)).toEqual({ equation: THREE.AddEquation, src: THREE.OneFactor, dst: THREE.OneMinusSrcAlphaFactor })
  })
  it('rank 6 maximum is One / One with the Max equation', () => {
    expect(particleBlendOf(6)).toEqual({ equation: THREE.MaxEquation, src: THREE.OneFactor, dst: THREE.OneFactor })
  })
  it('rank 7 multiply_add is One / InvSrcAlpha', () => {
    expect(particleBlendOf(7)).toEqual({ equation: THREE.AddEquation, src: THREE.OneFactor, dst: THREE.OneMinusSrcAlphaFactor })
  })
  it('rank 8 add_src_times_dstalpha is DestAlpha / One', () => {
    expect(particleBlendOf(8)).toEqual({ equation: THREE.AddEquation, src: THREE.DstAlphaFactor, dst: THREE.OneFactor })
  })
  it('rank 9 add_src_times_srcalpha is SrcAlpha / One', () => {
    expect(particleBlendOf(9)).toEqual({ equation: THREE.AddEquation, src: THREE.SrcAlphaFactor, dst: THREE.OneFactor })
  })
  it('rank 10 inv_alpha_blend is InvSrcAlpha / SrcAlpha', () => {
    expect(particleBlendOf(10)).toEqual({ equation: THREE.AddEquation, src: THREE.OneMinusSrcAlphaFactor, dst: THREE.SrcAlphaFactor })
  })
  it('rank 0 (opaque) still falls back to the alpha_blend row in particleBlendOf; particleBlendState is what turns its blending off', () => {
    expect(particleBlendOf(0)).toEqual(particleBlendTable[3])
  })
  it('an unknown rank falls back to the alpha_blend row', () => {
    expect(particleBlendOf(99)).toEqual(particleBlendTable[3])
  })
})

describe('particleBlendState: rank 0 (opaque) draws depth-written with blending off', () => {
  it('rank 0 is opaque: depth written, not in the transparent pass, blending off', () => {
    expect(particleBlendState(0)).toEqual({ transparent: false, depthWrite: true, blending: THREE.NoBlending })
  })
  it('every other rank keeps the prior blended, depth-tested-but-not-written state', () => {
    for (const rank of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 99]) {
      expect(particleBlendState(rank)).toEqual({ transparent: true, depthWrite: false, blending: THREE.CustomBlending })
    }
  })
})

describe('verticalQuadHalf: billboard style 4 (the equipment pad line, prt3 dd5be119)', () => {
  // dd5be119: size, scale and aspectRatio 1; scaleX 0.2 -> 0.3 linear over the camera distance input,
  // scaleY 0.01 -> 0.2 by its curve, both over the effect's [1, 15] (infinite-library
  // equipment-pad-line.md Round 3). scaleX at 5 wu is linear: 0.2 + 0.1 x 4/14; scaleY there is the
  // curve's 0.127 (between its 0.1237 at a quarter and 0.1491 at a half).
  const quad = (scaleX: number, scaleY: number) => {
    const [hw, hh] = verticalQuadHalf({ size: 1, scaleX, scaleY, aspect: 1 }, [0, 0])
    return { width: 2 * hw, height: 2 * hh }
  }
  it('is 0.40 wide and 0.02 tall at 1 wu and nearer', () => {
    const q = quad(0.2, 0.01)
    expect(q.width).toBeCloseTo(0.4, 6)
    expect(q.height).toBeCloseTo(0.02, 6)
  })
  it('is about 0.46 wide and 0.25 tall at 5 wu', () => {
    const q = quad(0.2 + (0.1 * 4) / 14, 0.127)
    expect(q.width).toBeCloseTo(0.457, 3)
    expect(q.height).toBeCloseTo(0.254, 3)
  })
  it('is 0.60 wide and 0.40 tall at 15 wu and farther, its top 0.20 above the particle', () => {
    const q = quad(0.3, 0.2)
    expect(q.width).toBeCloseTo(0.6, 6)
    expect(q.height).toBeCloseTo(0.4, 6)
    expect(q.height / 2).toBeCloseTo(0.2, 6)
  })
  it('puts the aspect ratio on the width, not the height (the particle carries it in scaleY)', () => {
    const [hw, hh] = verticalQuadHalf({ size: 1, scaleX: 0.3, scaleY: 0.2 * 2, aspect: 2 }, [0, 0])
    expect(hw).toBeCloseTo(SPRITE_QUAD_HALF_EXTENT * 0.6, 6)
    expect(hh).toBeCloseTo(SPRITE_QUAD_HALF_EXTENT * 0.2, 6)
  })
})

describe('spriteRectOf: the prt3 sprite rect (runtime gpu_sprite_array) on the unit quad', () => {
  const withRect = (rect?: [number, number, number, number], model?: string) => {
    const s = system('e478aa64', 'sprite', 4, model)
    s.render.spriteRect = rect
    return s
  }
  it('is the square quad when absent (the icon 47051084) or the square itself', () => {
    expect(spriteRectOf(withRect(), 'vertical')).toEqual([1, 1, 0, 0])
    expect(spriteRectOf(withRect([...SPRITE_RECT_SQUARE] as [number, number, number, number]), 'facing')).toEqual([1, 1, 0, 0])
  })
  it('draws the pad line dd5be119 (-0.125, -1, 0.25, 2) 1/8 as wide, centered', () => {
    expect(spriteRectOf(withRect([-0.125, -1, 0.25, 2]), 'vertical')).toEqual([0.125, 1, 0, 0])
  })
  it('shifts an off-center rect by its center over its half extent', () => {
    expect(spriteRectOf(withRect([0, -1, 1, 2]), 'facing')).toEqual([0.5, 1, 1, 0])
  })
  it('leaves a mesh alone', () => {
    expect(spriteRectOf(withRect([-0.125, -1, 0.25, 2], 'm.glb'), 'mesh')).toEqual([1, 1, 0, 0])
  })
  it('sets the material\'s uSpriteShift from the rect', () => {
    const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
    const s = withRect([0, -1, 1, 2])
    s.render.textures = [{ name: 'baseTexture', file: 'fx-base.png', layers: 1, srgb: false, signed: false }]
    const m = materialOf(s, files, 'facing')
    expect(m).not.toBeNull()
    expect((m!.uniforms.uSpriteShift.value as THREE.Vector2).toArray()).toEqual([1, 0])
  })
})

describe('materialOf: appearance bits 5/6 and the prt3 look\'s own double-sided bit', () => {
  const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
  const tex = (name: string): IdleTexture => ({ name, file: `fx-${name}.png`, layers: 1, srgb: false, signed: false })

  it('uEdgeFade is on only when the emitter carries appearance bit 5, its angles in radians', () => {
    const s = system('4391da18', 'sprite', 1)
    s.render.textures = [tex('baseTexture')]
    expect((materialOf(s, files, 'facing')?.uniforms.uEdgeFade.value as THREE.Vector4).x).toBe(0)
    s.emitter.appearance = APPEARANCE_EDGE_FADE
    // Absent angles are 0: cutoff 0, invRange 1 / 1e-4 (8b9fc04d's max(range, 1e-4)).
    const u0 = materialOf(s, files, 'facing')?.uniforms.uEdgeFade.value as THREE.Vector4
    expect([u0.x, u0.y, u0.z]).toEqual([1, 0, 1e4])
    s.emitter.angleFadeRange = 30
    s.emitter.angleFadeCutoff = 10
    const u = edgeFadeOf(s)
    expect(u.y).toBeCloseTo((10 * Math.PI) / 180, 6)
    expect(u.z).toBeCloseTo(180 / (30 * Math.PI), 6)
  })

  it('edge fade: 8b9fc04d\'s saturate((pi/2 - cutoff - acos|dot(view, N)|) x invRange)', () => {
    const s = system('4391da18', 'sprite', 2)
    s.emitter.appearance = APPEARANCE_EDGE_FADE
    const eye = new THREE.Vector3(0, 0, 0)
    const n = new THREE.Vector3(0, 0, 1)
    const at = (deg: number) => new THREE.Vector3(Math.sin((deg * Math.PI) / 180), 0, Math.cos((deg * Math.PI) / 180))
    // The BR75's heat cards (54e44bf4, style 2): range 0, cutoff 0, so seen 45 or 89.9 degrees off
    // the normal they are not faded; only within ~0.006 degrees of edge-on.
    const u0 = edgeFadeOf(s)
    expect(edgeFadeAt(at(45), eye, n, u0)).toBe(1)
    expect(edgeFadeAt(at(89.9), eye, n, u0)).toBe(1)
    expect(edgeFadeAt(at(90), eye, n, u0)).toBeLessThan(1e-3)
    // Range 30, cutoff 10 degrees: full up to 50 degrees off the normal, 0 from 80, linear between.
    s.emitter.angleFadeRange = 30
    s.emitter.angleFadeCutoff = 10
    const u = edgeFadeOf(s)
    expect(edgeFadeAt(at(40), eye, n, u)).toBe(1)
    expect(edgeFadeAt(at(65), eye, n, u)).toBeCloseTo(0.5, 5)
    expect(edgeFadeAt(at(85), eye, n, u)).toBe(0)
    // Off: no fade at all.
    s.emitter.appearance = 0
    expect(edgeFadeAt(at(90), eye, n, edgeFadeOf(s))).toBe(1)
  })

  it('the edge fade is a vertex term on the alpha only (vNearFar), never the fragment\'s view dot', () => {
    expect(PARTICLE_VERTEX).toContain('vNearFar *= clamp((1.5707963 - uEdgeFade.y - edgeA) * uEdgeFade.z, 0.0, 1.0);')
    expect(PARTICLE_VERTEX).toContain('vec3 eyeToP = center + camShift - cameraPosition;')
  })

  it('style 0 (screen) takes the camera back axis as its normal; style 1 does not', () => {
    const s = system('4391da18', 'sprite', 0)
    s.emitter.appearance = APPEARANCE_EDGE_FADE
    expect(edgeFadeOf(s).w).toBe(1)
    s.emitter.billboard = 1
    expect(edgeFadeOf(s).w).toBe(0)
  })

  it('draws single-sided unless the emitter\'s bit 6 OR the prt3 look\'s own bit 0 says double-sided', () => {
    const s = system('4391da18', 'sprite', 1)
    s.render.textures = [tex('baseTexture')]
    expect(materialOf(s, files, 'facing')?.side).toBe(THREE.FrontSide)
    s.emitter.appearance = APPEARANCE_DOUBLE_SIDED
    expect(materialOf(s, files, 'facing')?.side).toBe(THREE.DoubleSide)
    // The emitter's own bit back off; the prt3 look's bit (a DIFFERENT bitfield, its own bit 0) still wins.
    s.emitter.appearance = 0
    s.render.appearance = RENDER_APPEARANCE_DOUBLE_SIDED
    expect(materialOf(s, files, 'facing')?.side).toBe(THREE.DoubleSide)
  })
})

describe('ParticlePools.write: the random U/V mirror code travels to the instanced aBill.w slot', () => {
  it('writes p.mirror into aBill.w, 0 when the particle carries none', () => {
    const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
    const s = system('4391da18', 'sprite', 1)
    s.render.textures = [{ name: 'baseTexture', file: 'fx-baseTexture.png', layers: 1, srgb: false, signed: false }]
    const pools = new ParticlePools(new THREE.Object3D(), 'test')
    const pool = pools.poolOf('p', s, files)!
    const anchor = new THREE.Matrix4()
    const rootInv = new THREE.Matrix4()
    const particle = (mirror: number): LiveParticle => ({
      x: 0, y: 0, z: 0, dir: [0, 1, 0], size: 1, scaleX: 1, scaleY: 1, angle: 0,
      r: 1, g: 1, b: 1, alpha: 1, alphaRaw: 1, alphaBlack: 0, alphaWhite: 1, palette: 0, frame: 0, age: 0, rand0: 0, rand1: 0, mirror,
    })
    pools.write(pool, particle(0), anchor, rootInv)
    pools.write(pool, particle(3), anchor, rootInv)
    expect(pool.bill.getW(0)).toBe(0)
    expect(pool.bill.getW(1)).toBe(3)
  })
})

describe('ParticlePools.write: the raw alpha and its black/white points travel to the instanced aAlphaBW slot (4bddb93)', () => {
  it('writes alphaRaw/alphaBlack/alphaWhite into aAlphaBW.xyz, independent of the already-remapped alpha in aColor.a', () => {
    const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
    const s = system('4391da18', 'sprite', 1)
    s.render.textures = [{ name: 'baseTexture', file: 'fx-baseTexture.png', layers: 1, srgb: false, signed: false }]
    const pools = new ParticlePools(new THREE.Object3D(), 'test')
    const pool = pools.poolOf('p', s, files)!
    const anchor = new THREE.Matrix4()
    const rootInv = new THREE.Matrix4()
    const particle: LiveParticle = {
      x: 0, y: 0, z: 0, dir: [0, 1, 0], size: 1, scaleX: 1, scaleY: 1, angle: 0,
      r: 1, g: 1, b: 1, alpha: 0, alphaRaw: 1, alphaBlack: 0.6, alphaWhite: 0, palette: 0, frame: 0, age: 0, rand0: 0, rand1: 0, mirror: 0,
    }
    pools.write(pool, particle, anchor, rootInv)
    expect(pool.alphaBW.getX(0)).toBeCloseTo(1, 5)
    expect(pool.alphaBW.getY(0)).toBeCloseTo(0.6, 5)
    expect(pool.alphaBW.getZ(0)).toBeCloseTo(0, 5)
    expect(pool.color.getW(0)).toBe(0) // aColor.a: the already-remapped particle alpha, left alone.
  })
})

describe('a camera-facing mesh particle (the shield break pop, a5580db0)', () => {
  const files = { texture: () => new THREE.Texture(), mesh: () => new THREE.SphereGeometry(0.3) } as unknown as EffectFiles
  const pop = (billboard: number) => {
    const s = system('c047d2b0', 'sprite', billboard, 'fx-a16ed9b7.bin')
    s.render.textures = [{ name: 'baseTexture', file: 'fx-101be832.png', layers: 1, srgb: true, signed: false }]
    return s
  }

  it('turns the band around the sphere\'s middle into a full ring square to the view', () => {
    // A camera looking down at the player from the side: any pose gives the same ring.
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(3, 4, 5)
    cam.lookAt(0, 0, 0)
    cam.updateMatrixWorld(true)
    const right = new THREE.Vector3(), up = new THREE.Vector3(), back = new THREE.Vector3()
    cam.matrixWorld.extractBasis(right, up, back)
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * 2 * Math.PI
      // The band lies around the mesh's Halo z, the file's y.
      const p = facingMeshPoint(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), right, up, 0.4)
      expect(p.dot(back)).toBeCloseTo(0, 6)
      expect(p.length()).toBeCloseTo(1, 6)
    }
    expect(facingMeshPoint(new THREE.Vector3(0, 1, 0), right, up, 0.4).dot(back)).toBeCloseTo(1, 6)
  })

  it('leaves the turn to the shader: the instance matrix holds the size and the place, not the direction', () => {
    const pools = new ParticlePools(new THREE.Object3D(), 'shot-effect')
    const pool = pools.poolOf('p', pop(0), files)!
    pools.write(pool, {
      x: 1, y: 2, z: 3, dir: [1, 0, 0], size: 2, scaleX: 1, scaleY: 1, angle: 0.7,
      r: 1, g: 1, b: 1, alpha: 1, alphaRaw: 1, alphaBlack: 0, alphaWhite: 1, palette: 0, frame: 0, age: 0, rand0: 0, rand1: 0, mirror: 0,
    }, new THREE.Matrix4(), new THREE.Matrix4())
    const m = new THREE.Matrix4()
    pool.mesh.getMatrixAt(0, m)
    expect(m.elements.map((v) => +v.toFixed(6) + 0)).toEqual([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 2, 3, 1])
    const facing = (b: number) => materialOf(pop(b), files, 'meshFacing')!.uniforms.uFacing.value
    expect([facing(0), facing(1)]).toEqual([7, 8])
    expect(PARTICLE_VERTEX).toContain('uFacing > 7.5')
  })
})

describe('ParticlePools.write: a style-10 level mesh turns about the emitter X (Recharge rain)', () => {
  // Recharge's raindrops: a streak rising from a splash disc, direction (0.707, 0, -0.707) and a
  // constant quarter-turn rotation (effects 968b70d0, 47bd9701). Both must stand upright.
  const rainPool = (meshAxisScale: boolean | MeshAxisRule = false) => {
    const files = { texture: () => new THREE.Texture(), mesh: () => new THREE.BoxGeometry() } as unknown as EffectFiles
    const s = system('e2ec040c', 'mesh', 10, 'fx-3709ba25.bin')
    s.emitter.direction = [Math.SQRT1_2, 0, -Math.SQRT1_2]
    s.render.textures = [
      { name: 'baseTexture', file: 'fx-c7dfb7c2.png', layers: 1, srgb: true, signed: false },
      { name: 'uvDistortionMap', file: 'fx-248ad7ec.png', layers: 1, srgb: true, signed: false },
    ]
    const pools = new ParticlePools(new THREE.Object3D(), 'level-effect', null, true, meshAxisScale)
    return { pools, pool: pools.poolOf('p', s, files)! }
  }
  const drop: LiveParticle = {
    x: 0, y: 0, z: 0, dir: [Math.SQRT1_2, 0, -Math.SQRT1_2], size: 1, scaleX: 1, scaleY: 1, angle: Math.PI / 2,
    r: 1, g: 1, b: 1, alpha: 1, alphaRaw: 1, alphaBlack: 0, alphaWhite: 1, palette: 0, frame: 0, age: 0, rand0: 0, rand1: 0, mirror: 0,
  }
  const axisOf = (pool: ReturnType<typeof rainPool>['pool'], v: THREE.Vector3) => {
    const m = new THREE.Matrix4()
    pool.mesh.getMatrixAt(0, m)
    return v.transformDirection(m)
  }

  it("stands 968b70d0's drop (streak on mesh x, unrotated placement) upright, its disc flat", () => {
    const { pools, pool } = rainPool()
    expect(pool.mode).toBe('meshLocal')
    pools.write(pool, drop, new THREE.Matrix4(), new THREE.Matrix4())
    const streak = axisOf(pool, new THREE.Vector3(1, 0, 0))
    expect([streak.x, streak.y, streak.z].map((c) => +c.toFixed(6) + 0)).toEqual([0, 1, 0])
  })

  it("stands 47bd9701's drop (streak on mesh y, placement pitched up by pi/2) upright", () => {
    const { pools, pool } = rainPool()
    // The placement's frame: pitch pi/2 turns the emitter's X (Halo forward) to world up.
    const anchor = new THREE.Matrix4().makeRotationZ(Math.PI / 2)
    pools.write(pool, drop, anchor, new THREE.Matrix4())
    const streak = axisOf(pool, new THREE.Vector3(0, 1, 0))
    expect([streak.x, streak.y, streak.z].map((c) => +c.toFixed(6) + 0)).toEqual([0, 1, 0])
  })

  it("stretches the mesh's X by scaleX and its Y and Z by scaleY (968b70d0's streak, scaleX 0.4 to 4)", () => {
    const { pools, pool } = rainPool(true)
    pools.write(pool, { ...drop, size: 0.3, scaleX: 4, scaleY: 0.5 }, new THREE.Matrix4(), new THREE.Matrix4())
    const m = new THREE.Matrix4()
    pool.mesh.getMatrixAt(0, m)
    // The streak (mesh x) stands up 0.3 x 4 long; the splash disc (mesh y, z) lies flat at 0.3 x 0.5.
    const streak = new THREE.Vector3(1, 0, 0).applyMatrix4(m)
    expect([streak.x, streak.y, streak.z].map((c) => +c.toFixed(6) + 0)).toEqual([0, 1.2, 0])
    expect(new THREE.Vector3(0, 1, 0).applyMatrix4(m).length()).toBeCloseTo(0.15, 6)
    expect(new THREE.Vector3(0, 0, 1).applyMatrix4(m).length()).toBeCloseTo(0.15, 6)
  })

  it('keeps a mesh at its size alone in pools without the axis scale (weapons, shots)', () => {
    const { pools, pool } = rainPool(false)
    pools.write(pool, { ...drop, size: 0.3, scaleX: 4, scaleY: 0.5 }, new THREE.Matrix4(), new THREE.Matrix4())
    const m = new THREE.Matrix4()
    pool.mesh.getMatrixAt(0, m)
    expect(new THREE.Vector3(1, 0, 0).applyMatrix4(m).length()).toBeCloseTo(0.3, 6)
    expect(new THREE.Vector3(0, 1, 0).applyMatrix4(m).length()).toBeCloseTo(0.3, 6)
  })

  it("puts the aspect ratio on mesh X under rule 'x' (the Shock Rifle tube 17c8a1d4: scaleX 0.75, aspect 2)", () => {
    const { pools, pool } = rainPool('x')
    pools.write(pool, { ...drop, size: 0.04, scaleX: 0.75, scaleY: 2, aspect: 2 }, new THREE.Matrix4(), new THREE.Matrix4())
    const m = new THREE.Matrix4()
    pool.mesh.getMatrixAt(0, m)
    expect(new THREE.Vector3(1, 0, 0).applyMatrix4(m).length()).toBeCloseTo(0.06, 6)
    expect(new THREE.Vector3(0, 1, 0).applyMatrix4(m).length()).toBeCloseTo(0.04, 6)
    expect(new THREE.Vector3(0, 0, 1).applyMatrix4(m).length()).toBeCloseTo(0.04, 6)
  })

  it("draws the translocator disk 5b759074 flat: mesh 63ea5fd0 at X 0.0063, Y and Z 0.105 (scaleX 0.06, size 0.105)", () => {
    const { pools, pool } = rainPool(meshAxisRule('shot', 'pending'))
    pools.write(pool, { ...drop, size: 0.105, scaleX: 0.06, scaleY: 1, aspect: 1 }, new THREE.Matrix4(), new THREE.Matrix4())
    const m = new THREE.Matrix4()
    pool.mesh.getMatrixAt(0, m)
    expect(new THREE.Vector3(1, 0, 0).applyMatrix4(m).length()).toBeCloseTo(0.0063, 6)
    expect(new THREE.Vector3(0, 1, 0).applyMatrix4(m).length()).toBeCloseTo(0.105, 6)
    expect(new THREE.Vector3(0, 0, 1).applyMatrix4(m).length()).toBeCloseTo(0.105, 6)
  })

  it("puts it on mesh Y and Z under rule 'yz'", () => {
    const { pools, pool } = rainPool('yz')
    pools.write(pool, { ...drop, size: 0.04, scaleX: 0.75, scaleY: 2, aspect: 2 }, new THREE.Matrix4(), new THREE.Matrix4())
    const m = new THREE.Matrix4()
    pool.mesh.getMatrixAt(0, m)
    expect(new THREE.Vector3(1, 0, 0).applyMatrix4(m).length()).toBeCloseTo(0.03, 6)
    expect(new THREE.Vector3(0, 1, 0).applyMatrix4(m).length()).toBeCloseTo(0.08, 6)
  })

  it('meshAxisRule: pending keeps levels and shots on yz and the weapon idle pools at size alone; a decoded order applies to every pool', () => {
    expect(meshAxisRule('level', 'pending')).toBe('yz')
    expect(meshAxisRule('shot', 'pending')).toBe('yz')
    expect(meshAxisRule('idle', 'pending')).toBe(false)
    expect(meshAxisRule('idle', 'x')).toBe('x')
    expect(meshAxisRule('level', 'x')).toBe('x')
    expect(meshAxisRule('shot', 'yz')).toBe('yz')
  })

  it('leaves a direction on the emitter X (the Dam pool) as before', () => {
    const { pools, pool } = rainPool()
    pools.write(pool, { ...drop, dir: [1, 0, 0] }, new THREE.Matrix4(), new THREE.Matrix4())
    const want = new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(1, 0, 0), Math.PI / 2)
      .multiply(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, -1, 0)))
    const got = new THREE.Matrix4()
    pool.mesh.getMatrixAt(0, got)
    got.elements.forEach((e, i) => expect(e).toBeCloseTo(want.elements[i], 6))
  })
})

describe('ParticlePools: a pool made after the warm-up', () => {
  it('compiles through the late compiler and stays hidden until its program is ready', async () => {
    const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
    const s = system('4391da18', 'sprite', 1)
    s.render.textures = [{ name: 'baseTexture', file: 'fx-baseTexture.png', layers: 1, srgb: false, signed: false }]
    let finish = (): void => {}
    const compiled: THREE.Object3D[] = []
    const compiler = (object: THREE.Object3D): Promise<void> => { compiled.push(object); return new Promise((resolve) => { finish = resolve }) }
    setLateCompiler(compiler)
    try {
      const pools = new ParticlePools(new THREE.Object3D(), 'test')
      const pool = pools.poolOf('p', s, files)!
      expect(compiled).toEqual([pool.mesh])
      const particle: LiveParticle = {
        x: 0, y: 0, z: 0, dir: [0, 1, 0], size: 1, scaleX: 1, scaleY: 1, angle: 0,
        r: 1, g: 1, b: 1, alpha: 1, alphaRaw: 1, alphaBlack: 0, alphaWhite: 1, palette: 0, frame: 0, age: 0, rand0: 0, rand1: 0, mirror: 0,
      }
      const frame = (): void => { pools.begin(); pools.write(pool, particle, new THREE.Matrix4(), new THREE.Matrix4()); pools.end() }
      frame()
      expect([pool.mesh.count, pool.mesh.visible]).toEqual([1, false])
      finish()
      await Promise.resolve()
      await Promise.resolve()
      frame()
      expect(pool.mesh.visible).toBe(true)
    } finally {
      clearLateCompiler(compiler)
    }
  })

  it('draws at once without a late compiler', () => {
    const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
    const s = system('4391da18', 'sprite', 1)
    s.render.textures = [{ name: 'baseTexture', file: 'fx-baseTexture.png', layers: 1, srgb: false, signed: false }]
    const pool = new ParticlePools(new THREE.Object3D(), 'test').poolOf('p', s, files)!
    expect(pool.ready).toBe(true)
  })
})
describe('smoothNormals', () => {
  it('turns a face stored twice, wound both ways, to agree: no zero normal', () => {
    // One triangle in the XY plane, then its reversed twin (1d72ba6e's double-sided ribbon).
    const tri = [0, 0, 0, 1, 0, 0, 0, 1, 0]
    const twin = [0, 0, 0, 0, 1, 0, 1, 0, 0]
    const n = smoothNormals(new Float32Array([...tri, ...twin]))
    for (let i = 0; i < 6; i++) {
      expect(Math.hypot(n[3 * i], n[3 * i + 1], n[3 * i + 2])).toBeCloseTo(1, 6)
      expect(Math.abs(n[3 * i + 2])).toBeCloseTo(1, 6)
    }
  })
})

describe('cameraOffsetShift: the particle vertex program\'s camera offset (e49f1516 vertex 8b9fc04d 875-899)', () => {
  const camera = new THREE.Vector3(0, 0, 0)
  it('moves a negative offset toward the camera along the camera-to-particle line, by its size', () => {
    const at = new THREE.Vector3(0, 0, -0.5)
    const shift = cameraOffsetShift(at, camera, -0.1)
    expect(shift.toArray().map((v) => +v.toFixed(6))).toEqual([0, 0, 0.1])
    expect(at.clone().add(shift).distanceTo(camera)).toBeCloseTo(0.4)
  })
  it('moves a positive offset away, and leaves a zero offset or a particle at the eye alone', () => {
    const at = new THREE.Vector3(3, 4, 0)
    expect(at.clone().add(cameraOffsetShift(at, camera, 0.5)).distanceTo(camera)).toBeCloseTo(5.5)
    expect(cameraOffsetShift(at, camera, 0).length()).toBe(0)
    expect(cameraOffsetShift(camera.clone(), camera, -0.1).length()).toBe(0)
  })
})

describe('materialOf: the flow warp and frame blend (FLOW_BLEND, flowCores)', () => {
  it('turns on for a sprite-core shader that carries flowStrength and its flow map, with the flow constants', () => {
    const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
    const s = system('c8fefad4', 'sprite', 1)
    s.render.textures = [
      { name: 'baseTexture', file: 'fx-6341241d.png', layers: 16, srgb: true, signed: false },
      { name: 'alphaMap', file: 'fx-6341241d.png', layers: 16, srgb: true, signed: false },
      { name: 'paletteTexture', file: 'fx-0a18016c.png', layers: 1, srgb: true, signed: false },
      { name: 'oflowmap', file: 'fx-32c13a0a.png', layers: 16, srgb: false, signed: true },
    ]
    s.render.constants = { oflowmap_texture_frameCount: [16], flowStrength: [0.01], oflowLooped: [1], flowAffectsAlpha: [1], oflowmap_texture_transform: [1, 1, 0, 0] }
    const m = materialOf(s, files, 'facing')!
    expect(m.defines.FLOW_BLEND).toBe('')
    expect((m.uniforms.uFlow.value as THREE.Vector4).toArray().map((v) => +v.toFixed(4))).toEqual([16, 0.01, 1, 1])
    expect(m.uniforms.uFlowSigned.value).toBe(1)
    // A 116 library (no flowStrength): the plain flipbook.
    delete s.render.constants.flowStrength
    expect(materialOf(s, files, 'facing')!.defines.FLOW_BLEND).toBeUndefined()
  })

  it('turns on for the flow program (0461c4a7), its alpha the blended base through the flow-pushed reads', () => {
    const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
    // The charged Ravager burn's ground flames, f2a32055 (base fe7d996e, palette b9d0637a, flow 40f50de3).
    const s = system('0461c4a7', 'flow', 0)
    s.render.textures = [
      { name: 'baseTexture', file: 'fx-fe7d996e.png', layers: 15, srgb: true, signed: false },
      { name: 'paletteTexture', file: 'fx-b9d0637a.png', layers: 1, srgb: true, signed: false },
      { name: 'oflowmap', file: 'fx-40f50de3.png', layers: 15, srgb: false, signed: true },
    ]
    s.render.constants = { baseTexture_texture_frameCount: [15], oflowmap_texture_frameCount: [15], flowStrength: [0.1], oflowmap_texture_transform: [1, 1, 0, 0] }
    const m = materialOf(s, files, 'facing')!
    expect(m.defines.FLOW_BLEND).toBe('')
    expect((m.uniforms.uFlow.value as THREE.Vector4).toArray().map((v) => +v.toFixed(4))).toEqual([15, 0.1, 0, 1])
  })
})

describe('ParticlePools.write: the Oddball skull shells sit unrotated in fx_root (STYLE_TEN_MESH_SHADERS)', () => {
  // ef15af85 (shader 9c8f6a88, mesh 2b6a1a75): billboard 10, relative angles (0, +pi/2, -pi/2).
  // The vertex program puts mesh x on the emitter's left, y on its up, z on its forward; the turn
  // returns that to the identity (infinite-library oddball-materials.md section 3).
  const shell = (shader: string) => {
    const files = { texture: () => new THREE.Texture(), mesh: () => new THREE.BoxGeometry() } as unknown as EffectFiles
    const s = system(shader, shader === '1b9b5020' ? 'mesh' : 'sprite', 10, 'fx-2b6a1a75.bin')
    s.emitter.relativeAngles = [[0, Math.PI / 2, -Math.PI / 2], [0, 0, 0]]
    s.render.textures = [
      { name: 'baseTexture', file: 'fx-303a2c30.png', layers: 15, srgb: true, signed: false },
      { name: 'alphaMap', file: 'fx-303a2c30.png', layers: 15, srgb: true, signed: false },
      { name: 'uvDistortionMap', file: 'fx-8108de04.png', layers: 1, srgb: false, signed: true },
    ]
    const pools = new ParticlePools(new THREE.Object3D(), 'weapon-idle-effect', null, false, meshAxisRule('idle'))
    return { s, pools, pool: pools.poolOf('p', s, files)! }
  }
  const at: LiveParticle = {
    x: 0, y: 0, z: 0, dir: [1, 0, 0], size: 1.015, scaleX: 1, scaleY: 1, angle: 0,
    r: 1, g: 1, b: 1, alpha: 1, alphaRaw: 1, alphaBlack: 0, alphaWhite: 1, palette: 0, frame: 0, age: 0, rand0: 0, rand1: 0, mirror: 0,
  }

  for (const shader of ['9c8f6a88', '1b9b5020']) {
    it(`draws ${shader}'s mesh in its location's own axes, times its size`, () => {
      const { s, pools, pool } = shell(shader)
      expect(pool.mode).toBe('meshLocal')
      expect(pool.styleTenMesh).toBe(true)
      const turn = emitterTurn(s)!
      pools.write(pool, at, emitterFrame(new THREE.Matrix4(), turn, new THREE.Matrix4()), new THREE.Matrix4())
      const m = new THREE.Matrix4()
      pool.mesh.getMatrixAt(0, m)
      // The mesh file is in GLB axes, (hx, hz, -hy); the location frame too: the identity times the size.
      const e = m.elements.map((c) => +(c / 1.015).toFixed(6) + 0)
      expect([e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]]).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1])
    })
  }

  it('leaves another style-10 idle mesh (the Energy Sword family) on MESH_LOCAL', () => {
    const files = { texture: () => new THREE.Texture(), mesh: () => new THREE.BoxGeometry() } as unknown as EffectFiles
    const s = system('4391da18', 'sprite', 10, 'fx-sword.bin')
    s.render.textures = [{ name: 'baseTexture', file: 'fx-baseTexture.png', layers: 1, srgb: false, signed: false }]
    const pool = new ParticlePools(new THREE.Object3D(), 'weapon-idle-effect').poolOf('p', s, files)!
    expect(pool.mode).toBe('meshLocal')
    expect(pool.styleTenMesh).toBe(false)
  })
})
describe('localFacingOf: every no-mesh style-10 quad lies on the emitter Y/Z plane (emitterToWorldMatrix registers 1 and 2)', () => {
  it('puts the Energy Sword plasma and the flag cloth glows (no model, mesh program, style 10) on uFacing 5 in any pool', () => {
    const s = system('1b9b5020', 'mesh', 10)
    expect(localFacingOf(s, false)).toBe(5)
    expect(localFacingOf(s, true)).toBe(5)
    const files = { texture: () => new THREE.Texture(), mesh: () => null } as unknown as EffectFiles
    s.render.textures = [
      { name: 'baseTexture', file: 'fx-baseTexture.png', layers: 1, srgb: false, signed: false },
      { name: 'uvDistortionMap', file: 'fx-uvDistortionMap.png', layers: 1, srgb: false, signed: true },
    ]
    const pool = new ParticlePools(new THREE.Object3D(), 'weapon-idle-effect').poolOf('p', s, files)!
    expect(pool.mode).toBe('local')
    expect((pool.mesh.material as THREE.ShaderMaterial).uniforms.uFacing.value).toBe(5)
  })

  it('lays a flag cloth glow on the cloth: same plane, same side, same extent (weapon index idle_effects 2a392328)', () => {
    // cb2f5c51: location 6bcc95e3 (marker rotation (0, 1, 0, 0), GLB), relative yaw -pi/2, center offset (-0.475, -0.05).
    const s = system('e2ec040c', 'mesh', 10)
    s.emitter.relativeAngles = [[-Math.PI / 2, 0, 0], [0, 0, 0]]
    s.emitter.particleCenterOffset = [-0.475, -0.05]
    const frame = emitterFrame(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion(0, 1, 0, 0)), emitterTurn(s)!, new THREE.Matrix4())
    // uFacing 5: side = frame (0, 0, -1) (Halo Y), up = frame (0, 1, 0) (Halo Z), the shader's 'local' branch.
    const side = new THREE.Vector3(0, 0, -1).applyMatrix4(frame)
    const up = new THREE.Vector3(0, 1, 0).applyMatrix4(frame)
    expect(localFacingOf(s, false)).toBe(5)
    // The cloth's across, from the same chain (flagBanner3dModel bannerSystemFrame): model GLB -X; and up.
    expect(side.toArray().map((v) => +v.toFixed(6) + 0)).toEqual([-1, 0, 0])
    expect(up.toArray().map((v) => +v.toFixed(6) + 0)).toEqual([0, 1, 0])
    // A no-yaw system at the same marker (the pole strips d723563f, 2378843f, 7eb309ad) lies across
    // it: side GLB +Z, a quarter turn from the cloth (same program and shader as the cloth for d723563f).
    const strip = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(0, 1, 0, 0))
    expect(strip.toArray().map((v) => +v.toFixed(6) + 0)).toEqual([0, 0, 1])
    // One-sided along +side by 0.475 of the width, 0.05 of the height down: the cloth's quadCenter.
    const [hx, hy, sx, sy] = spriteRectOf(s, 'local')
    expect([hx, hy, +sx.toFixed(6), +sy.toFixed(6)]).toEqual([1, 1, 0.95, -0.1])
    // A system with no offset stays centered.
    expect(spriteRectOf(system('e2ec040c', 'mesh', 10), 'local')).toEqual([1, 1, 0, 0])
  })

  it('keeps uFacing 3 for style 6 on the mesh program and style 10 on another program, outside a Y/Z pool (5 inside)', () => {
    expect(localFacingOf(system('1b9b5020', 'mesh', 6), false)).toBe(3)
    expect(localFacingOf(system('eba5df59', 'selfpalette', 10), false)).toBe(3)
    expect(localFacingOf(system('4391da18', 'sprite', 10), true)).toBe(5)
  })

  it('stands a style-10 sprite-program quad upright on the cloth basis in a weapon pool (flag 4864c20f, 2378843f, 7eb309ad)', () => {
    const s = system('e478aa64', 'sprite', 10)
    expect(spriteStyleTenQuad(s)).toBe(true)
    expect(localFacingOf(s, false)).toBe(5)
    // A sprite-program mesh particle is not a quad.
    expect(spriteStyleTenQuad(system('4391da18', 'sprite', 10, 'fx-sword.bin'))).toBe(false)
  })

  it('moves the flag glow 4864c20f along the cloth from the pole: square rect rebuilt from its offset (0, -0.45)', () => {
    const s = system('e478aa64', 'sprite', 10)
    s.emitter.particleCenterOffset = [0, -0.45]
    expect(uploadedSpriteRect(s)!.map((v) => +v.toFixed(6))).toEqual([-1, -1.9, 2, 2])
    // Centered 0.9 of its half side along cy; its quarter roll (cy onto -side) puts that center
    // 0.9 along +side, the side the cloth's own rect (center +0.95) extends to.
    expect(spriteRectOf(s, 'local').map((v) => +v.toFixed(6) + 0)).toEqual([1, 1, 0, -0.9])
    const turn = 0.25 * 2 * Math.PI
    const cy = -0.9
    expect(+(-Math.sin(turn) * cy).toFixed(6)).toBe(0.9)
    // No offset, no exported rect: no rect, as before.
    expect(uploadedSpriteRect(system('e478aa64', 'sprite', 10))).toBeUndefined()
  })
})
describe('uploadedSpriteRect and quadCenterOffsetOf: the quad comes from the emitter center offset only', () => {
  const flame = () => {
    const s = system('c8fefad4', 'sprite', 1)
    s.render.spriteRect = [-0.7, 0, 1.4, 2]
    s.render.centerOffset = [0, 0.5]
    return s
  }
  it('rebuilds x, y from the emitter offset: the Oddball flames (0, 0.3) give (-0.7, -0.4, 1.4, 2)', () => {
    const s = flame()
    s.emitter.particleCenterOffset = [0, 0.3]
    expect(uploadedSpriteRect(s)!.map((v) => +v.toFixed(6))).toEqual([-0.7, -0.4, 1.4, 2])
    // Half sides 0.7 and 1; the quad's center 0.6 S above the particle (from -0.4 S to +1.6 S).
    expect(spriteRectOf(s, 'facing').map((v) => +v.toFixed(6))).toEqual([0.7, 1, 0, 0.6])
  })
  it('leaves a (0, 0) emitter on the square and pad-line rects as tagged', () => {
    const s = system('e478aa64', 'sprite', 1)
    s.emitter.particleCenterOffset = [0, 0]
    s.render.spriteRect = [-1, -1, 2, 2]
    expect(uploadedSpriteRect(s)).toEqual([-1, -1, 2, 2])
    s.render.spriteRect = [-0.125, -1, 0.25, 2]
    expect(uploadedSpriteRect(s)).toEqual([-0.125, -1, 0.25, 2])
  })
  it('keeps the tag rect for data without the offset', () => {
    expect(uploadedSpriteRect(flame())).toEqual([-0.7, 0, 1.4, 2])
  })
  it('shifts no sprite quad by the prt3 center offset, a mesh still', () => {
    expect(quadCenterOffsetOf(flame(), 'facing')).toBeNull()
    expect(quadCenterOffsetOf(flame(), 'meshLocal')).toEqual([0, 0.5])
  })
})
describe('a no-model camera-facing particle on the mesh program (Flag Spawn effe 8e0fadad system 3, prt3 52510171)', () => {
  // The effect debug's CONFIRMED state: shader e2ec040c (the particle-model program), billboard 1,
  // no model, its emitter frame X = Halo (-1, 0, 0), Y = Halo (0, 0, -1) at the stand origin, and the
  // particle 0.45 along the frame's -Y (Halo up). The pool draws it centered on the instance
  // translation (PARTICLE_VERTEX facing branch), with no sprite shift and no center offset.
  const stand = new THREE.Vector3(-19.025, 140.4063, 41.9133) // Halo (-19.025, -41.9133, 140.4063)
  const frame = new THREE.Matrix4().makeBasis(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1)).setPosition(stand)
  const glow = (): IdleSystem => {
    const s = system('e2ec040c', 'mesh', 1)
    s.render.textures = [
      { name: 'baseTexture', file: 'fx-base.png', layers: 1, srgb: false, signed: false },
      { name: 'uvDistortionMap', file: 'fx-dist.png', layers: 1, srgb: false, signed: false },
    ]
    return s
  }
  it('is a facing pool with the square quad and no shift', () => {
    const s = glow()
    expect(programOf(s)).toBe('mesh')
    expect(modeOf(s)).toBe('facing')
    expect(spriteRectOf(s, 'facing')).toEqual([1, 1, 0, 0])
    expect(quadCenterOffsetOf(s, 'facing')).toBeNull()
  })
  it('writes its instance 0.45 up the pole, the translation the facing vertex centers on', () => {
    const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles
    const pools = new ParticlePools(new THREE.Object3D(), 'test', null, true)
    const pool = pools.poolOf('p', glow(), files)!
    expect(pool.mode).toBe('facing')
    const particle: LiveParticle = {
      x: 0, y: -0.45, z: 0, dir: [1, 0, 0], size: 0.075, scaleX: 2, scaleY: 1.35, angle: 0,
      r: 1, g: 1, b: 1, alpha: 1, alphaRaw: 1, alphaBlack: 0, alphaWhite: 1, palette: 0, frame: 0, age: 0, rand0: 0, rand1: 0, mirror: 0,
    }
    pools.write(pool, particle, frame, new THREE.Matrix4())
    const m = new THREE.Matrix4()
    pool.mesh.getMatrixAt(0, m)
    const at = new THREE.Vector3().setFromMatrixPosition(m)
    expect(at.x).toBeCloseTo(stand.x, 3)
    expect(at.y).toBeCloseTo(stand.y + 0.45, 3)
    expect(at.z).toBeCloseTo(stand.z, 3)
    expect(pool.bill.getX(0)).toBeCloseTo(0.15, 5)
    expect(pool.bill.getY(0)).toBeCloseTo(0.10125, 5)
    // The vertex program has no MODEL_SHADER branch: the mesh program's facing quad is placed as a
    // sprite program's is, around the instance translation.
    expect(PARTICLE_VERTEX).toContain('vec3 center = (m * vec4(0.0, 0.0, 0.0, 1.0)).xyz;')
    expect(PARTICLE_VERTEX).not.toContain('MODEL_SHADER')
  })
})
describe('parallelQuadAxes: billboard style 2 lays the quad x along the particle direction (sprite vertex 8b9fc04d case 2)', () => {
  const r6 = (v: THREE.Vector3) => v.toArray().map((c) => +c.toFixed(6) + 0)

  it('stands the Flag Spawn cone (effe 8e0fadad system 2, prt3 bb6f97ba) along the pole, its center offset up the pole', () => {
    // The app's record of the particle: its basis U Halo (0, 1, 0), W Halo (-1, 0, 0), so its direction
    // U x W is Halo (0, 0, 1), up the pole (GLB (0, 1, 0)): the emitter's direction (1, 0, 0), velocity
    // 0.025, through the attachment marker frame and the relative turn (0, pi/2, 0).
    const halo = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(-1, 0, 0))
    expect(r6(halo)).toEqual([0, 0, 1])
    const v = new THREE.Vector3(halo.x, halo.z, -halo.y)
    // A camera level with the stand, 3 m off along GLB x.
    const { side, up } = parallelQuadAxes(v, new THREE.Vector3(3, 0, 0))
    // The quad's x (the cone's long side, half 0.2) runs up the pole; its y lies across, facing the camera.
    expect(r6(side)).toEqual([0, 1, 0])
    expect(r6(up)).toEqual([0, 0, 1])
    // The camera turns the quad about the pole and never lays it down.
    const turned = parallelQuadAxes(v, new THREE.Vector3(0, 1, -3))
    expect(r6(turned.side)).toEqual([0, 1, 0])
    expect(r6(turned.up)).toEqual([1, 0, 0])
    // The engine rebuilds the sprite rect from the center offset (-0.45, 0): (-0.1, -1, 2, 2), the quad's
    // center 0.9 half sides along its x, which is now up the pole.
    const s = system('e478aa64', 'sprite', 2)
    s.emitter.particleCenterOffset = [-0.45, 0]
    expect(modeOf(s)).toBe('parallel')
    const [hx, hy, sx, sy] = spriteRectOf(s, 'parallel')
    expect([hx, hy, +sx.toFixed(6), +sy.toFixed(6) + 0]).toEqual([1, 1, 0.9, 0])
  })

  it('puts the direction on the shader quad x and the camera cross on its y', () => {
    expect(PARTICLE_VERTEX).toContain('vec3 up = cross(cameraPosition - at, v);')
    expect(PARTICLE_VERTEX).toContain('vec3 w = at + v * r.x + up * r.y;')
  })
})