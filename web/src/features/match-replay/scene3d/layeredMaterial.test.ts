// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import type { GLTFParser } from 'three/addons/loaders/GLTFLoader.js'
import { describe, expect, it } from 'vitest'

import {
  bombRow,
  colorIsControl,
  DETAIL_LAYER,
  FRAGMENT_HEAD,
  HEIGHT_FAMILY_COMPOSITE,
  HEIGHT_FAMILY_DEFAULT,
  HEIGHT_FAMILY_OTHER,
  HEIGHT_FAMILY_TERRAIN,
  familyOf,
  forgeChainXY,
  heightFamily,
  LAYER_COMPOSE,
  LAYER_INJECTIONS,
  LAYER_ROWS,
  layeredMaterial,
  layerUvSelectors,
  MAX_LAYERS,
  PACKED_LAYERS,
  ownProgram,
  packLayers,
  perMaterialCode,
  prepareLayerUVs,
  usesMaskSet,
  type LayerInfo,
} from './layeredMaterial'
import { fragmentHead, LayeredAtlas, mergedMaterial } from './layeredArrays3d'
import { packRow } from './layeredPlan3d'

const row = (data: Float32Array, k: number, i: number) => Array.from(data.slice((k * LAYER_ROWS + i) * 4, (k * LAYER_ROWS + i) * 4 + 4))

describe('packLayers', () => {
  it('packs declared reflectance, including zero, and blends it into physical lighting', () => {
    const packed = packLayers([{ sorte: 'couleur', f0: 0.02 }, { sorte: 'couleur', f0: 0 }, { sorte: 'couleur' }], [], [])
    expect(row(packed.uLayer, 0, 10)).toEqual(Array.from(new Float32Array([0.02, 1, 0, 0])))
    expect(row(packed.uLayer, 1, 10)).toEqual([0, 1, 0, 0])
    expect(row(packed.uLayer, 2, 10)).toEqual([0, 0, 0, 0])
    expect(LAYER_COMPOSE).toContain('mix(s.f0, L_F0(k).x, w)')
    expect(LAYER_INJECTIONS.find(([from]) => from === '#include <lights_physical_fragment>')?.[1]).toContain('mix(vec3(clamp(surf.f0, 0.0, 1.0)), diffuseColor.rgb, metalnessFactor)')
  })

  it('packs each layer\'s map code (signed normal, raw channel orders) on row 12.w, for the per-material shader', () => {
    const codes = [perMaterialCode(false), perMaterialCode(true), perMaterialCode(false, 3, 2), perMaterialCode(false, 0, 0, true)]
    expect(codes).toEqual([0, 1, 0b0100110, 128])
    const packed = packLayers([{ sorte: 'couleur' }, { sorte: 'couleur' }, { sorte: 'degrade' }, { sorte: 'degrade' }], [true, true, true, true], [], undefined, false, false, undefined, codes)
    expect([0, 1, 2, 3].map((k) => row(packed.uLayer, k, 12)[3])).toEqual(codes)
    expect(FRAGMENT_HEAD).toContain('normalOf(L_NRM_SIGNED(k) == 1 ? rg * 0.5 + 0.5 : rg, k)')
    expect(FRAGMENT_HEAD).toContain('channels(layerTap(t, L_XFORM(k), k), L_COL_CHANNELS(k))')
    expect(FRAGMENT_HEAD).toContain('startHeight(layerControlAt(uCtl0, 0).a, m.a)')
    expect(FRAGMENT_HEAD).not.toMatch(/texture2D\(uCtl\d, at\(/)
  })

  it('reads a clump\'s control (Channels 5, himap imageControleTouffe) as 1 - A, 1, R, B', () => {
    expect((perMaterialCode(false, 5, 5) >> 4) & 7).toBe(5)
    expect((perMaterialCode(false, 5, 5) >> 1) & 7).toBe(5)
    expect(FRAGMENT_HEAD).toContain('mode == 5 ? vec4(1.0 - s.a, 1.0, s.r, s.b)')
  })

  it('packs a terrain layer\'s texture bombing on row 10.zw, the contrast negative when not height-aware', () => {
    const packed = packLayers([{ sorte: 'couleur', bombe: [3, 10, 1] }, { sorte: 'degrade', bombe: [12, 20, 0] }, { sorte: 'degrade', f0: 0.04, bombe: [0, 10, 1] }, { sorte: 'degrade' }], [], [])
    expect(row(packed.uLayer, 0, 10)).toEqual([0, 0, 3, 10])
    expect(row(packed.uLayer, 1, 10)).toEqual([0, 0, 12, -20])
    expect(row(packed.uLayer, 2, 10)).toEqual(Array.from(new Float32Array([0.04, 1, 0, 0])))
    expect(row(packed.uLayer, 3, 10)).toEqual([0, 0, 0, 0])
    expect(bombRow(undefined)).toEqual([0, 0])
    expect(bombRow([3, 0, 1])).toEqual([0, 0])
    // The game's hash (pixel program 66a7b3c0): ceil cells x 123, two LCG steps, [-1, 1) x amplitude.
    expect(LAYER_COMPOSE).toContain('uvec2 b = floatBitsToUint(cell * 123.0);')
    expect(LAYER_COMPOSE).toContain('uvec2(b.y ^ b.x, b.y + b.x) * 1664525u + 1013904223u')
    expect(LAYER_COMPOSE).toContain('vec2 f = pow(fract(uv), vec2(abs(bomb.y)));')
    // The per-material shader reads each template layer's control once before its other maps (the
    // four taps give the bombing weights and the control, its height and a color that is the
    // control map), and stops the bombing after the layers. The merged shader carries none of it:
    // a terrain keeps its own program (ownProgram).
    // The fourth layer's control goes through CTL3 (uCtl2 when a Forge style material binds its own
    // normal map on uCtl3, FORGE_BASE).
    for (const k of [0, 1, 2]) expect(FRAGMENT_HEAD).toContain(`layerPrepare(uCtl${k}, ${k});`)
    expect(FRAGMENT_HEAD).toContain('layerPrepare(CTL3, 3);')
    expect(FRAGMENT_HEAD).toContain('gCtl = bombMix(c0, c1, c2, c3, gBombT);')
    expect(FRAGMENT_HEAD).toContain('if (!(k == gCtlK && L_COLOR_IS_CTL(k))) s = channels(layerTap(t, L_XFORM(k), k), L_COL_CHANNELS(k));')
    expect(FRAGMENT_HEAD).toContain('if (k != gCtlK) c = channels(texture2D(t, atOn(L_CXFORM(k), L_HAS_CTL(k))), L_CTL_CHANNELS(k));')
    expect(FRAGMENT_HEAD).toContain('#endif\n  gBombK = -1;')
    expect(FRAGMENT_HEAD).not.toContain('bombPrepare')
    const merged = fragmentHead(1)
    expect(merged).not.toContain('bombPrepare')
    expect(merged).not.toContain('layerTap(')
    expect(merged).not.toContain('terrainFamily()) {')
    expect(ownProgram({ couches: [{ sorte: 'couleur' }, { sorte: 'degrade', bombe: [3, 10, 1] }] })).toBe(true)
    expect(ownProgram({ couches: [{ sorte: 'degrade', hauteurTerrain: [1, 0.2] }] })).toBe(true)
    expect(ownProgram({ couches: [{ sorte: 'couleur', bombe: [0, 10, 1] }] })).toBe(false)
    // A terrain gradient layer's color map is its packed map: one sample serves both.
    expect(colorIsControl({ sorte: 'degrade', texture: 7, controle: 7, echelle: [1, 1], echelleControle: [1, 1] })).toBe(true)
    expect(colorIsControl({ sorte: 'degrade', texture: 7, controle: 7, echelle: [2, 2], echelleControle: [1, 1] })).toBe(false)
    expect(colorIsControl({ sorte: 'couleur', texture: 6, controle: 7 })).toBe(false)
  })

  it('packs the roughness and metal switches (off: the layer keeps the one below)', () => {
    const packed = packLayers([{ sorte: 'couleur' }, { sorte: 'degrade', sansRugosite: true }, { sorte: 'degrade', sansMetal: true }], [], [])
    expect(Array.from(packed.keepRough)).toEqual([0, 1, 0, 0, 0])
    expect(Array.from(packed.keepMetal)).toEqual([0, 0, 1, 0, 0])
    // The shared composition asks each shader for the switches through KEEP_*: the per-material
    // one reads the uniform arrays, the merged one the row's own texels (layeredArrays3d).
    expect(LAYER_COMPOSE).toContain('KEEP_ROUGH(k) > 0.5 ? -1.0 : o.y')
    expect(LAYER_COMPOSE).toContain('KEEP_METAL(k) > 0.5 ? -1.0 : o.z')
    // A negative control component keeps the value below.
    expect(LAYER_COMPOSE).toContain('ctl.y < 0.0 ? s.ctl.y : mix(s.ctl.y, ctl.y, w)')
  })

  it('injects F0 into the real standard shader for both material paths', async () => {
    const layers: LayerInfo[] = [{ sorte: 'couleur', f0: 0.02 }]
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTFParser
    const single = await layeredMaterial(new THREE.MeshStandardMaterial(), { couches: layers, masque: -1, jeuMasque: 0, jeuCouches: 0 }, parser)
    const atlas = new LayeredAtlas([], new Float32Array(packRow(layers, [], [0, 0, 0])), 1)
    const merged = mergedMaterial(new THREE.MeshStandardMaterial(), atlas)
    for (const material of [single, merged]) {
      const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader }
      material.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
      expect(shader.fragmentShader).toContain('material.specularColor = mix(vec3(clamp(surf.f0, 0.0, 1.0))')
      // The merged shader takes the first drawn layer's, 0.04 under it (layered()).
      expect(shader.fragmentShader).toContain(material === single ? 'L_F0(0).y > 0.5 ? L_F0(0).x : 0.04' : 'f.y > 0.5 ? f.x : s.f0')
    }
    atlas.dispose()
  })
  const degrade: LayerInfo = {
    sorte: 'degrade',
    echelle: [2, 3],
    decalage: [0.25, 0.5],
    echelleNormale: [4, 5],
    decalageNormale: [0.125, 0.75],
    echelleControle: [6, 7],
    decalageControle: [1, 2],
    teinte: [0.1, 0.2, 0.3],
    haut: [0.4, 0.5, 0.6],
    milieu: [0.7, 0.8, 0.9],
    bas: [1, 1.5, 2],
    melange: 1,
    opacite: 0.5,
    intensiteNormale: 3,
    melangeNormale: 1,
  }

  it('places each layer constant on its uLayer row', () => {
    const data = packLayers([{ sorte: 'couleur' }, degrade], [false, true], [false, true]).uLayer
    expect(data.length).toBe(PACKED_LAYERS * LAYER_ROWS * 4)
    const f = (v: number[]) => Array.from(new Float32Array(v))
    expect(row(data, 1, 0)).toEqual([2, 3, 0.25, 0.5])
    expect(row(data, 1, 1)).toEqual([4, 5, 0.125, 0.75])
    expect(row(data, 1, 2)).toEqual([6, 7, 1, 2])
    expect(row(data, 1, 3)).toEqual(f([0.1, 0.2, 0.3, 1]))
    expect(row(data, 1, 4)).toEqual(f([0.4, 0.5, 0.6, 1]))
    expect(row(data, 1, 5)).toEqual(f([0.7, 0.8, 0.9, 0.5]))
    expect(row(data, 1, 6)).toEqual([1, 1.5, 2, 3])
    expect(row(data, 1, 7)).toEqual([1, 1, 1, 1])
  })

  it('packs the detail block at DETAIL_LAYER, and leaves it absent (opacity 0) without one', () => {
    const detail: LayerInfo = { sorte: 'degrade', echelle: [8, 8], haut: [0.9, 0.8, 0.7], melange: 1, melangeNormale: 1, opacite: 1, matiere: [0.3, 0.6, 0] }
    const without = packLayers([{ sorte: 'couleur' }], [false], [false])
    expect(row(without.uLayer, DETAIL_LAYER, 5)[3]).toBe(0)
    const data = packLayers([{ sorte: 'couleur' }], [false], [false], detail, true, true)
    expect(row(data.uLayer, DETAIL_LAYER, 0)).toEqual([8, 8, 0, 0])
    expect(row(data.uLayer, DETAIL_LAYER, 4)).toEqual(Array.from(new Float32Array([0.9, 0.8, 0.7, 1])))
    expect(row(data.uLayer, DETAIL_LAYER, 5)[3]).toBe(1)
    // Has a normal, whiteout normal mode, has a control, rank DETAIL_LAYER.
    expect(row(data.uLayer, DETAIL_LAYER, 7)).toEqual([1, 1, 1, DETAIL_LAYER])
    expect(row(data.uLayer, DETAIL_LAYER, 9)).toEqual(Array.from(new Float32Array([0.3, 0.6, 0, 1])))
    // The template layers are unchanged by it.
    expect(data.uLayer.slice(0, DETAIL_LAYER * LAYER_ROWS * 4)).toEqual(without.uLayer.slice(0, DETAIL_LAYER * LAYER_ROWS * 4))
  })

  it('flags a roughness remap with a raw metal (metalBrut) as 2 on the matiere row', () => {
    // Live Fire's hallway floor b8438144, layer 1: roughness red x 0.18 + 0.40, metal raw.
    const f = (v: number[]) => Array.from(new Float32Array(v))
    const data = packLayers([{ sorte: 'couleur', matiere: [0.58, 0.4, 0], metalBrut: true }, { sorte: 'couleur', matiere: [0.3, 0.2, 1] }, { sorte: 'couleur' }], [false, false, false], [true, true, true]).uLayer
    expect(row(data, 0, 9)).toEqual(f([0.58, 0.4, 0, 2]))
    expect(row(data, 1, 9)).toEqual(f([0.3, 0.2, 1, 1]))
    expect(row(data, 2, 9)).toEqual([0, 0, 0, 0])
  })

  it('reads the raw metal for a metalBrut layer and the constant otherwise', () => {
    expect(FRAGMENT_HEAD).toContain('p.w > 0.5 && p.w < 1.5 ? p.z : (L_KIND(k) < 0.5 ? c.r : 0.0)')
  })

  it('files a layer\'s template rank, defaulting to its position', () => {
    // Template layers 1, 2 and 4 (Live Fire's boulders): the third reads layer 4's channel.
    const data = packLayers([{ sorte: 'couleur' }, { sorte: 'degrade' }, { sorte: 'degrade', rang: 3 }], [false, false, false], [false, false, false]).uLayer
    expect(row(data, 0, 7)[3]).toBe(0)
    expect(row(data, 1, 7)[3]).toBe(1)
    expect(row(data, 2, 7)[3]).toBe(3)
  })

  it('marks a normal or control laid on the mask coordinates with 2', () => {
    const data = packLayers([{ sorte: 'degrade', normaleMacro: true, controleMacro: true }, { sorte: 'degrade', controleMacro: true }], [true, false], [true, false]).uLayer
    expect(row(data, 0, 7)).toEqual([2, 0, 2, 0])
    // A flag without a loaded map stays 0.
    expect(row(data, 1, 7)).toEqual([0, 0, 0, 1])
  })

  it('gives their defaults to absent fields and absent layers', () => {
    const data = packLayers([{ sorte: 'couleur' }], [false], [false]).uLayer
    // A present layer with no fields: neutral transforms, sorte couleur, normal intensity 1.
    for (let i = 0; i < 3; i++) expect(row(data, 0, i)).toEqual([1, 1, 0, 0])
    expect(row(data, 0, 3)).toEqual([0, 0, 0, 0])
    expect(row(data, 0, 6)).toEqual([0, 0, 0, 1])
    expect(row(data, 0, 7)).toEqual([0, 0, 0, 0])
    // An absent layer: neutral transforms, zero everywhere else (intensity included).
    for (let i = 0; i < 3; i++) expect(row(data, 3, i)).toEqual([1, 1, 0, 0])
    for (let i = 3; i < LAYER_ROWS; i++) expect(row(data, 3, i)).toEqual([0, 0, 0, 0])
  })
})

describe('layeredMaterial', () => {
  it('passes each layer\'s maps and constants to the shader', async () => {
    const textures = Array.from({ length: 7 }, () => new THREE.Texture())
    const parser = { getDependency: async (_: string, index: number) => textures[index] } as unknown as GLTFParser
    const couches: LayerInfo[] = [
      { sorte: 'couleur', texture: 0, normale: 1, controle: 2, teinte: [0.25, 0.5, 1] },
      { sorte: 'degrade', texture: 3, normale: 4, controle: 5, opacite: 0.75 },
    ]
    const m = await layeredMaterial(new THREE.MeshStandardMaterial(), { couches, masque: 6, jeuMasque: 1, jeuCouches: 0 }, parser)
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '', fragmentShader: '' }
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    const packed = packLayers(couches, [true, true], [true, true])
    expect(shader.uniforms.uLayer.value).toEqual(packed.uLayer)
    // The switch arrays hold the template layers (the detail block has no switches).
    expect(Array.from(shader.uniforms.uKeepRough.value as Float32Array)).toEqual([0, 0, 0, 0])
    expect(Array.from(shader.uniforms.uKeepMetal.value as Float32Array)).toEqual([0, 0, 0, 0])
    expect([shader.uniforms.uCount.value, shader.uniforms.uHasMask.value]).toEqual([2, 1])
    expect(['uTex0', 'uNrm0', 'uCtl0', 'uTex1', 'uNrm1', 'uCtl1', 'uMask'].map((key) => shader.uniforms[key].value)).toEqual(textures)
    expect([textures[0].colorSpace, textures[3].colorSpace, textures[6].colorSpace]).toEqual([
      THREE.SRGBColorSpace, THREE.NoColorSpace, THREE.NoColorSpace,
    ])
    expect(shader.uniforms.uTex2.value).toBeNull()
  })

  it('declares only one constants array per material', async () => {
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTFParser
    const info = { couches: [{ sorte: 'couleur' as const, texture: 0, normale: 1 }], masque: -1, jeuMasque: 1, jeuCouches: 0 }
    const m = await layeredMaterial(new THREE.MeshStandardMaterial(), info, parser)
    const shader = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <common>\n#include <uv_vertex>',
      fragmentShader: '#include <common>\n#include <map_fragment>',
    }
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    const arrays = Object.entries(shader.uniforms).filter(([, u]) => u.value instanceof Float32Array)
    expect(arrays.map(([name]) => name).sort()).toEqual(['uKeepMetal', 'uKeepRough', 'uLayer'])
    expect(row(shader.uniforms.uLayer.value as Float32Array, 0, 7)).toEqual([1, 0, 0, 0])
    expect(shader.fragmentShader).toContain(`uniform vec4 uLayer[${PACKED_LAYERS} * LAYER_ROWS];`)
    expect(shader.fragmentShader).toContain(`uniform float uKeepRough[${MAX_LAYERS}];`)
    expect(shader.fragmentShader).toContain(`#define KEEP_ROUGH(k) (k < ${MAX_LAYERS} ? uKeepRough[k] : 0.0)`)
    expect(m.customProgramCacheKey()).toBe('couches-v18')
  })

  it("packs the shader's processing kind on layer 0 (the height blend's family)", async () => {
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTFParser
    const couches: LayerInfo[] = [{ sorte: 'couleur', hauteur: [1, 0, 0] }, { sorte: 'degrade', hauteur: [0.5, 0.1, 1] }]
    for (const [traitement, family] of [['CompositeDefault', HEIGHT_FAMILY_COMPOSITE], ['Default', HEIGHT_FAMILY_DEFAULT], ['VirtualTextureDefault', HEIGHT_FAMILY_OTHER], [undefined, HEIGHT_FAMILY_OTHER]] as const) {
      expect(heightFamily(traitement)).toBe(family)
      const m = await layeredMaterial(new THREE.MeshStandardMaterial(), { couches, masque: 0, jeuMasque: 1, jeuCouches: 2, traitement }, parser)
      const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>\n#include <uv_vertex>', fragmentShader: '#include <common>\n#include <map_fragment>' }
      m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
      const packed = shader.uniforms.uLayer.value as Float32Array
      expect(row(packed, 0, 12)[2]).toBe(family)
      expect(row(packed, 1, 12)[2]).toBe(0)
    }
    // The composite form: threshold min(rank, h + 0.5 R) - R, a gate on each layer's mask channel,
    // and the base's running height -1 where its own channel is 0.
    expect(LAYER_COMPOSE).toContain('#define L_FAMILY L_ROW(0, 12).z')
    expect(LAYER_COMPOSE).toContain(`return abs(L_FAMILY - ${HEIGHT_FAMILY_COMPOSITE.toFixed(1)}) < 0.5;`)
    expect(LAYER_COMPOSE).toContain('float threshold = composite ? min(rank, h + 0.5 * p.y) - p.y : min(rank, h - 0.5 * p.y);')
    expect(LAYER_COMPOSE).toContain('bool shown = !composite || (mask > 0.0 && next > threshold);')
    expect(LAYER_COMPOSE).toContain('if (shown) h += p.z * (max(h, next) - h);')
    expect(LAYER_COMPOSE).toContain('return compositeFamily() && !(mask > 0.0) ? -1.0 :')
    // Layer 0's color carries the gradient's green weight (g0, 1 outside a Forge style row).
    expect(FRAGMENT_HEAD).toContain('baseColorGate(c0 * g0, m.a, useHeight)')
  })

  it("packs a terrain's height blend (66a7b3c0's layer loop) and draws it in both shaders", async () => {
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTFParser
    const couches: LayerInfo[] = [{ sorte: 'degrade', hauteurTerrain: [3, 0] }, { sorte: 'degrade', hauteurTerrain: [1.75, 0.25] }]
    expect(familyOf({ couches })).toBe(HEIGHT_FAMILY_TERRAIN)
    expect(familyOf({ couches: [{ sorte: 'degrade' }], traitement: 'CompositeDefault' })).toBe(HEIGHT_FAMILY_COMPOSITE)
    const m = await layeredMaterial(new THREE.MeshStandardMaterial(), { couches, masque: 0, jeuMasque: 1, jeuCouches: 2 }, parser)
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>\n#include <uv_vertex>', fragmentShader: '#include <common>\n#include <map_fragment>' }
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    const packed = shader.uniforms.uLayer.value as Float32Array
    expect(row(packed, 0, 12)[2]).toBe(HEIGHT_FAMILY_TERRAIN)
    // Row 8: the scale and width in .xy, .w 0 (not the template height blend).
    expect(row(packed, 1, 8)).toEqual([1.75, 0.25, 0, 0])
    expect(LAYER_COMPOSE).toContain('float h = mask - 0.5 + (blue - 0.5) * L_TSCALE(k);')
    expect(LAYER_COMPOSE).toContain('float t = clamp((h - H) * 0.5 / max(L_TWIDTH(k), 1e-6) + 0.5, 0.0, 1.0) * clamp(mask * 50.0, 0.0, 1.0);')
    expect(LAYER_COMPOSE).toContain(`bool terrainFamily() { return L_FAMILY > ${HEIGHT_FAMILY_TERRAIN - 0.5}; }`)
    expect(FRAGMENT_HEAD).toContain('if (terrain) terrainWeight(th, m.a, layerBlue(0), 0);')
    expect(FRAGMENT_HEAD).toContain('float w = terrain ? terrainWeight(th, mw, layerBlue(1), 1) :')
    expect(FRAGMENT_HEAD).toContain('return k == gCtlK ? gCtl.a : 0.5;')
  })
})

describe('prepareLayerUVs', () => {
  const uv = (v: number) => new THREE.Float32BufferAttribute([v, v, v, v], 2)
  const geometry = (sets: number) => {
    const g = new THREE.BufferGeometry()
    ;['uv', 'uv1'].slice(0, sets).forEach((name, k) => g.setAttribute(name, uv(k)))
    return g
  }
  const flagged = { couches: [{ sorte: 'degrade' as const, controleMacro: true }], masque: -1, jeuMasque: 1, jeuCouches: 0 }

  it('binds the mask set for a map laid on it, without a mask', () => {
    const g = geometry(2)
    expect(prepareLayerUVs(g, flagged)).toBe(true)
    expect(g.getAttribute('cMacro')).toBe(g.getAttribute('uv1'))
    expect(g.getAttribute('cUv')).toBe(g.getAttribute('uv'))
  })

  it('binds the mask set for the base layer\'s second control map, without a mask', () => {
    const g = geometry(2)
    const info = { couches: [{ sorte: 'degrade' as const, controle: 0, controleUV2: { texture: 1 } }], masque: -1, jeuMasque: 1, jeuCouches: 0 }
    expect(prepareLayerUVs(g, info)).toBe(true)
    expect(g.getAttribute('cMacro')).toBe(g.getAttribute('uv1'))
  })

  it('falls back to the layer set when the geometry lacks the mask set', () => {
    const g = geometry(1)
    expect(prepareLayerUVs(g, flagged)).toBe(true)
    expect(g.getAttribute('cMacro')).toBe(g.getAttribute('uv'))
  })

  it('binds the layers and the mask on set 1 when the export names it (68dc3af4, Live Fire\'s rock walls)', () => {
    const g = geometry(2)
    g.setAttribute('uv2', uv(2))
    expect(prepareLayerUVs(g, { couches: [{ sorte: 'couleur' as const, texture: 0 }], masque: 1, jeuMasque: 1, jeuCouches: 1 })).toBe(true)
    expect(g.getAttribute('cUv')).toBe(g.getAttribute('uv1'))
    expect(g.getAttribute('cMacro')).toBe(g.getAttribute('uv1'))
  })

  it('binds mesh UV0 as the coh set, the very buffer, whatever the layer and mask sets', () => {
    const g = geometry(2)
    g.setAttribute('uv2', uv(2))
    expect(prepareLayerUVs(g, { ...flagged, jeuCouches: 2 })).toBe(true)
    expect(g.getAttribute('cCoh')).toBe(g.getAttribute('uv'))
    expect(g.getAttribute('cUv')).toBe(g.getAttribute('uv2'))
  })
})

describe('layeredMaterial cutout on the mask', () => {
  it('reads the cut from the mask alpha when decoupeMasque is set', async () => {
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTFParser
    const info = { couches: [{ sorte: 'degrade' as const, texture: 0 }], masque: 1, jeuMasque: 1, jeuCouches: 0, decoupeMasque: true }
    const m = await layeredMaterial(new THREE.MeshStandardMaterial(), info, parser)
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '', fragmentShader: '#include <common>\n#include <map_fragment>' }
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    expect(shader.uniforms.uMaskCut.value).toBe(1)
    expect(shader.fragmentShader).toContain('uMaskCut > 0.5 ? texture2D(uMask, vMacro).a')
  })
})

describe('layeredMaterial on a skinned mesh', () => {
  it('drops the fourth layer only in the skinned program, so it stays within 16 texture units', async () => {
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTFParser
    const info = { couches: [{ sorte: 'degrade' as const, texture: 0 }], masque: -1, jeuMasque: 0, jeuCouches: 0 }
    const m = await layeredMaterial(new THREE.MeshStandardMaterial(), info, parser)
    const compile = (skinning: boolean) => {
      const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '', fragmentShader: '#include <common>\n#include <map_fragment>', skinning }
      m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
      return shader.fragmentShader
    }
    const skinned = compile(true)
    expect(skinned.startsWith('#define LAYERED_THREE_LAYERS\n')).toBe(true)
    expect(compile(false)).not.toContain('#define LAYERED_THREE_LAYERS')
    // The fourth layer's sampling sits inside the guard, so the skinned program never reads uTex3.
    const guard = skinned.indexOf('#ifndef LAYERED_THREE_LAYERS')
    const fourth = skinned.indexOf('if (uCount > 3)')
    expect(guard).toBeGreaterThan(-1)
    expect(fourth).toBeGreaterThan(guard)
    expect(skinned.indexOf('#endif', fourth)).toBeGreaterThan(fourth)
    expect(skinned.slice(guard, fourth)).not.toContain('uTex3')
  })
})

describe('Forge style normal chain (db8cbebb 6020912e)', () => {
  it('weights the base, adds the zones, lerps the grime toward flat, then adds the material normal once', () => {
    // Base: xy (0.2, -0.1) at w0 = G0 0.5 -> (0.1, -0.05). Zone 1 additive at 0.5: + (0.1, 0.2).
    // Grime lerp at 0.25 toward flat: x 0.75. Material normal (0.3, 0.1) added once.
    const xy = forgeChainXY(
      [
        { xy: [0.2, -0.1], w: 0.5, additive: true },
        { xy: [0.2, 0.4], w: 0.5, additive: true },
        { xy: [0, 0], w: 0.25, additive: false },
      ],
      [0.3, 0.1],
    )
    expect(xy[0]).toBeCloseTo((0.1 + 0.1) * 0.75 + 0.3, 6)
    expect(xy[1]).toBeCloseTo((-0.05 + 0.2) * 0.75 + 0.1, 6)
  })

  it('mirrors the chain in the shader: green weight, additive or lerp stacking, base added in the UV0 frame', () => {
    expect(LAYER_COMPOSE).toContain('gForgeXY = L_NBLEND(k) > 0.5 ? gForgeXY + w * n.xy : mix(gForgeXY, n.xy, w);')
    expect(LAYER_COMPOSE).toContain('xy += vec2(dot(wb, T0), dot(wb, B0));')
    expect(FRAGMENT_HEAD).toContain('gColorG = s.g;')
    expect(FRAGMENT_HEAD).toContain('stack(s, c, n, layerControl(ctl, k), w * g, k);')
    expect(LAYER_INJECTIONS.find(([from]) => from === '#include <normal_fragment_maps>')?.[1]).toContain('normal = gForge ? forgeN : layerN;')
  })

  it("binds a Forge material's own normal map on the fourth control unit and defines FORGE_BASE", async () => {
    const textures = Array.from({ length: 8 }, () => new THREE.Texture())
    const parser = { getDependency: async (_: string, i: number) => textures[i] } as unknown as GLTFParser
    const couches: LayerInfo[] = [
      { sorte: 'degrade', texture: 0, normale: 1, controle: 2 },
      { sorte: 'degrade', texture: 3, normale: 4, controle: 2, melangeNormale: 1 },
    ]
    const info = { couches, masque: 5, jeuMasque: 1, jeuCouches: 0, etirementObjet: true, normaleBase: 6 }
    const m = await layeredMaterial(new THREE.MeshStandardMaterial(), info, parser)
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>\n#include <uv_vertex>', fragmentShader: '#include <common>\n#include <map_fragment>' }
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    expect(shader.uniforms.uCtl3.value).toBe(textures[6])
    expect(shader.uniforms.uStretch.value).toBe(1)
    expect(shader.fragmentShader.startsWith('#define FORGE_BASE\n')).toBe(true)
    expect(m.customProgramCacheKey()).toBe('couches-v18-fb')
    // Without etirementObjet the base normal is not read.
    const plain = await layeredMaterial(new THREE.MeshStandardMaterial(), { ...info, etirementObjet: false }, parser)
    expect(plain.customProgramCacheKey()).toBe('couches-v18')
  })
})

// Live Fire's hazard strips (material 9e83bb08, shader 9a933a15): layer 1 samples TEXCOORD2 (the
// material's set 2), layer 2 the sheet on TEXCOORD0.xy (set 0); the export writes `jeu` 0 on layer 2.
describe('per-layer UV sets', () => {
  const hazard = { couches: [{ sorte: 'couleur' as const, texture: 0 }, { sorte: 'couleur' as const, texture: 1, jeu: 0 }], masque: 2, jeuMasque: 1, jeuCouches: 2 }

  it('selects mesh UV0 for a layer on set 0 and the mask set for one on set 1', () => {
    expect(layerUvSelectors(hazard)).toEqual([0, 1])
    expect(layerUvSelectors({ ...hazard, masque: -1, couches: [hazard.couches[0], { ...hazard.couches[1], jeu: 1 }] })).toEqual([0, 2])
    expect(layerUvSelectors({ ...hazard, couches: [hazard.couches[0], { ...hazard.couches[1], jeu: 2 }] })).toEqual([0, 0])
  })

  it('packs the selector in row 12.w bits 8-9 beside the map code, for both shaders', () => {
    const packed = packLayers(hazard.couches, [], [], undefined, false, false, HEIGHT_FAMILY_OTHER, [perMaterialCode(true)], layerUvSelectors(hazard))
    expect(row(packed.uLayer, 0, 12)[3]).toBe(perMaterialCode(true))
    expect(row(packed.uLayer, 1, 12)[3]).toBe(256)
    const merged = packRow(hazard.couches, [], [0, 0, 0], undefined, undefined, undefined, undefined, HEIGHT_FAMILY_OTHER, undefined, undefined, layerUvSelectors(hazard))
    expect(row(merged, 1, 12)[3]).toBe(256)
    expect(row(merged, 0, 12)[3]).toBe(0)
  })

  it('reads the mask set when a maskless layer lies on it', () => {
    const maskless = { ...hazard, masque: -1, couches: [hazard.couches[0], { ...hazard.couches[1], jeu: 1 }] }
    expect(usesMaskSet(maskless)).toBe(true)
    expect(usesMaskSet({ ...hazard, masque: -1 })).toBe(false)
    const uv = (v: number) => new THREE.Float32BufferAttribute([v, v, v, v], 2)
    const g = new THREE.BufferGeometry()
    ;['uv', 'uv1', 'uv2'].forEach((name, k) => g.setAttribute(name, uv(k)))
    expect(prepareLayerUVs(g, maskless)).toBe(true)
    expect(g.getAttribute('cMacro')).toBe(g.getAttribute('uv1'))
    expect(g.getAttribute('cUv')).toBe(g.getAttribute('uv2'))
  })

  it('points every layer transform read at the layer own set', () => {
    expect(LAYER_COMPOSE).toContain('#define L_XFORM(k) layerXf(k, 0)')
    expect(LAYER_COMPOSE).toContain('#define L_CXFORM(k) layerXf(k, 2)')
    expect(LAYER_COMPOSE).toContain('gCouche = s == 1 ? vCoh : (s == 2 ? vMacro : gCoucheBase);')
    expect(LAYER_COMPOSE.match(/varying vec2 vCoh;/g)).toHaveLength(1)
    expect(fragmentHead(1, [false]).match(/varying vec2 vCoh;/g)).toHaveLength(1)
    expect(fragmentHead(1, [false]).match(/vec2 gDx;/g)).toHaveLength(1)
  })
})
