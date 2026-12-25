// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import type { GLTFParser } from 'three/addons/loaders/GLTFLoader.js'
import { describe, expect, it, vi } from 'vitest'

import { fragmentHead, isMergedMaterial, MERGED_CUT_DEPTH_CACHE_KEY, MERGED_CUT_TEST } from './layeredArrays3d'
import { batchLayered } from './layeredBatch3d'
import { FRAGMENT_HEAD, layeredMaterial, prepareLayerUVs, type LayeredInfo } from './layeredMaterial'
import { convertLayered, convertLayeredRest } from './layeredMerge3d'
import { guardMaterial, Lighting } from './lighting'
import { CLIP_TEXEL, GLOW_TEXEL, KEEP_METAL_TEXEL, KEEP_ROUGH_TEXEL, METER_GLOW_TEXEL, ROW_TEXELS } from './layeredPlan3d'
import { setMeterGlow } from './emitterMeter3d'
import { tightenBounds } from './mapModel'
import { probeParts } from './probes3d'
import { drawersOf, probeSurface, tagSurface } from './surfaceProbe3d'

/** Four textures: color 4x4, normal 4x4, mask 4x4, glow 8x8. */
function textures(): THREE.Texture[] {
  return [4, 4, 4, 8].map((size) => new THREE.Texture({ width: size, height: size } as unknown as HTMLImageElement))
}

/**
 * Two surfaces of a node on the same four-vertex buffer, which share vertices 1 and 2, and a
 * layer-less glass pane on the same buffer.
 */
async function scene(layerSet = 2, more: Partial<LayeredInfo> = {}) {
  const maps = textures()
  const parser = { getDependency: async (_: string, i: number) => maps[i] } as unknown as GLTFParser
  const position = new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3)
  const uv = (k: number) => new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1].map((v) => v + k)), 2)
  const uvs = [uv(0), uv(1), uv(2)]
  const geometry = (index: number[]) => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', position)
    uvs.forEach((a, k) => g.setAttribute(['uv', 'uv1', 'uv2'][k], a))
    g.setIndex(index)
    return g
  }
  const base = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, flatShading: true })
  const infoA: LayeredInfo = { couches: [{ sorte: 'couleur', texture: 0, normale: 1 }], masque: 2, jeuMasque: 1, jeuCouches: layerSet, ...more }
  const infoB: LayeredInfo = { couches: [{ sorte: 'degrade', texture: 3 }], masque: -1, jeuMasque: 0, jeuCouches: layerSet }
  const classicA = await layeredMaterial(base, infoA, parser)
  const classicB = await layeredMaterial(base, infoB, parser)
  classicB.emissive.setRGB(1, 0.5, 0)
  classicB.emissiveIntensity = 2
  const a = new THREE.Mesh(geometry([0, 1, 2]), classicA)
  const b = new THREE.Mesh(geometry([2, 1, 3]), classicB)
  const glass = new THREE.Mesh(geometry([0, 2, 3]), new THREE.MeshStandardMaterial({ transparent: true }))
  prepareLayerUVs(a.geometry, infoA)
  prepareLayerUVs(b.geometry, infoB)
  const root = new THREE.Group()
  root.add(a, b, glass)
  tagSurface(a, Object.assign(new THREE.MeshStandardMaterial(), { name: 'mat_a' }), 1, 'structure')
  tagSurface(b, Object.assign(new THREE.MeshStandardMaterial(), { name: 'mat_b' }), 2, 'structure')
  return { maps, a, b, glass, root, uvs, owned: [classicA, classicB, glass.material] as THREE.Material[] }
}

describe('convertLayered', () => {
  it('keeps live level fog on both classic and merged map programs', async () => {
    const { a, b, glass, owned } = await scene()
    const classic = a.material as THREE.Material
    convertLayered([a, b], [a, b, glass], owned)
    const merged = a.material as THREE.Material
    const programs = [classic, merged].map((material) => {
      guardMaterial(material)
      const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader }
      material.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
      expect(shader.fragmentShader).toContain('float levelFogK = levelFogDist / levelFogZ;')
      return shader
    })
    const lighting = new Lighting({ shadowMap: {} } as THREE.WebGLRenderer, new THREE.Scene())
    lighting.setLevelFog({ tint: [1, 1, 1], density: 0.02, near: 0, far: 40, indirectIntensity: 2, lightIntensity: 0.5 })
    lighting.setLevelHaze(true)
    for (const shader of programs) {
      expect(shader.uniforms.levelFogEnabled.value).toBe(1)
      // The density is scaled by the haze noise's mean (lighting.ts HAZE_NOISE_MEAN, 8cd37d38).
      expect(shader.uniforms.levelFogDensity.value).toBeCloseTo(0.018)
      expect(shader.uniforms.levelFogFar.value).toBe(40)
    }
    lighting.setLevelHaze(false)
    for (const shader of programs) expect(shader.uniforms.levelFogEnabled.value).toBe(0)
  })
  it('merges what the first merge had no texture unit for, on arrays of its own', async () => {
    const { a, b, glass, owned } = await scene()
    // Two units: the first merge keeps a (4x4 maps, color and data), b's 8x8 map is left apart.
    const units = { maxLayers: 256, maxArrays: 2, maxRows: 2048 }
    const first = convertLayered([a, b], [a, b, glass], owned, units)!
    expect([isMergedMaterial(a.material), isMergedMaterial(b.material), first.stats.rejected]).toEqual([true, false, 1])
    const [aMaterial, aRows] = [a.material, a.geometry.getAttribute('cRow')]
    const rest = convertLayeredRest([a, b], [a, b, glass], owned, units)
    expect(rest).toHaveLength(1)
    expect(rest[0].stats).toMatchObject({ rejected: 0, meshes: 1, arrays: ['8x8x1'] })
    expect(isMergedMaterial(b.material)).toBe(true)
    // The first merge's surface keeps its material, and its own rows for the vertices it draws.
    expect(a.material).toBe(aMaterial)
    expect(b.material).not.toBe(a.material)
    const rowsOf = (m: THREE.Mesh) => Array.from((m.geometry.index as THREE.BufferAttribute).array, (v) => m.geometry.getAttribute('cRow').getX(v))
    expect([rowsOf(a), rowsOf(b)]).toEqual([[0, 0, 0], [0, 0, 0]])
    expect(a.geometry.getAttribute('cRow').array.slice(0, 3)).toEqual(aRows.array.slice(0, 3))
    expect(owned).toContain(b.material)
    // Nothing left: no more merges.
    expect(convertLayeredRest([a, b], [a, b, glass], owned, units)).toHaveLength(0)
  })
  it('places a merged material, one row per composition, and duplicates shared vertices', async () => {
    const { maps, a, b, glass, owned } = await scene()
    const disposed = new Set<THREE.Texture>()
    for (const t of maps) t.addEventListener('dispose', () => disposed.add(t))
    const merge = convertLayered([a, b], [a, b, glass], owned)
    expect(merge?.stats).toMatchObject({ materialsBefore: 2, materialsAfter: 1, meshes: 2, rows: 2, rejected: 0, duplicated: 2 })
    expect(merge?.stats.arrays).toEqual(['4x4x1', '4x4x2', '8x8x1'])
    expect(a.material).toBe(b.material)
    expect(isMergedMaterial(a.material)).toBe(true)
    expect(owned).toEqual([glass.material, a.material])
    expect(disposed).toEqual(new Set(maps))
    // The extended buffer serves the three surfaces; vertices 1 and 2 have a copy for b's row.
    const position = a.geometry.getAttribute('position')
    expect([position.count, b.geometry.getAttribute('position'), glass.geometry.getAttribute('position')]).toEqual([6, position, position])
    expect(Array.from(a.geometry.getAttribute('cRow').array)).toEqual([0, 0, 0, 1, 1, 1])
    expect(Array.from(b.geometry.index!.array)).toEqual([4, 5, 3])
    expect([position.getX(4), position.getY(4), position.getX(5), position.getY(5)]).toEqual([-1, 1, 1, -1])
    // b has no mask: it reads a's mask set, to share its material.
    expect(b.geometry.getAttribute('cMacro')).toBe(a.geometry.getAttribute('cMacro'))
    // b's own light is in its row (intensity included), not in the material; the glow texel's w is
    // its probe slot, NEAREST_SLOT (-2) without a level probe.
    const params = merge!.atlas.params.image.data as unknown as Float32Array
    expect(Array.from(params.slice((ROW_TEXELS + GLOW_TEXEL) * 4, (ROW_TEXELS + GLOW_TEXEL) * 4 + 4))).toEqual([2, 1, 0, -2])
  })
  it("keeps the maps a surface outside the merge still draws (a plant's plain material, Aquarius 2026-12-05)", async () => {
    const { maps, a, b, glass, owned } = await scene()
    const classicA = a.material as THREE.Material
    // A plant shares a's layered material; another holds b's glow map on a plain material.
    const plantSame = new THREE.Mesh(new THREE.BufferGeometry(), classicA)
    const plantPlain = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map: maps[3] }))
    const disposed = new Set<THREE.Texture>()
    for (const t of maps) t.addEventListener('dispose', () => disposed.add(t))
    let classicDisposed = false
    classicA.addEventListener('dispose', () => { classicDisposed = true })
    convertLayered([a, b], [a, b, glass, plantSame, plantPlain], owned)
    expect(isMergedMaterial(a.material)).toBe(true)
    expect(classicDisposed).toBe(false)
    // Every map stays: a's through its material, b's glow through the plain one (b's material goes).
    expect(disposed).toEqual(new Set())
    for (const t of maps) expect(t.userData.imageReleased).toBeUndefined()
  })
  it('draws the layers on the set the export names (himap couches_jeu_uv.go: 68dc3af4 reads set 1)', async () => {
    const { a, b, glass, owned } = await scene(1)
    convertLayered([a, b], [a, b, glass], owned)
    expect(isMergedMaterial(a.material)).toBe(true)
    // uv(k) offsets every coordinate by k: vertex 0 reads (1, 1) on set 1, never set 2's (2, 2).
    for (const m of [a, b]) {
      const layer = m.geometry.getAttribute('cUv')
      expect([layer.getX(0), layer.getY(0)]).toEqual([1, 1])
    }
  })
  it("puts a surface's level probe in its row, and keys the rows by it", async () => {
    const { a, b, glass, owned } = await scene()
    a.userData.reflectionProbe = 5
    const merge = convertLayered([a, b], [a, b, glass], owned)
    const params = merge!.atlas.params.image.data as unknown as Float32Array
    const slotOf = (row: number) => params[(row * ROW_TEXELS + GLOW_TEXEL) * 4 + 3]
    expect([slotOf(0), slotOf(1)]).toEqual([5, -2])
    // The same look on another probe is another row, on the same material.
    const again = await scene()
    again.a.userData.reflectionProbe = 5
    again.b.material = again.a.material
    again.b.userData.reflectionProbe = 6
    const twice = convertLayered([again.a, again.b], [again.a, again.b, again.glass], again.owned)
    expect(twice?.stats).toMatchObject({ rows: 2, materialsAfter: 1 })
    const p2 = twice!.atlas.params.image.data as unknown as Float32Array
    expect([p2[GLOW_TEXEL * 4 + 3], p2[(ROW_TEXELS + GLOW_TEXEL) * 4 + 3]]).toEqual([5, 6])
  })

  it("puts a surface's exposure-meter factor in its row, read by the lighting-only chunk", async () => {
    const { a, b, glass, owned } = await scene()
    setMeterGlow(b.material as THREE.Material, 3.5)
    const merge = convertLayered([a, b], [a, b, glass], owned)
    const params = merge!.atlas.params.image.data as unknown as Float32Array
    const factorOf = (row: number) => params[(row * ROW_TEXELS + METER_GLOW_TEXEL) * 4 + 3]
    expect([factorOf(0), factorOf(1)]).toEqual([1, 3.5])
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader }
    ;(a.material as THREE.Material).onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    expect(shader.fragmentShader).toContain(`#define METER_GLOW_K ( P_TEXEL(${METER_GLOW_TEXEL}).w )`)
  })

  it("replaces the shader's maps with arrays read at the vertex's row", async () => {
    const { a, b, glass, owned } = await scene()
    convertLayered([a, b], [a, b, glass], owned)
    const shader = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <common>\n#include <uv_vertex>',
      fragmentShader: '#include <common>\n#include <map_fragment>\n#include <emissivemap_fragment>',
    }
    ;(a.material as THREE.Material).onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    // uMapTermsA / B: the console's map shading knobs (mapTerms3d), one pair shared by every merged material.
    expect(Object.keys(shader.uniforms).sort()).toEqual(['uArr0', 'uArr1', 'uArr2', 'uMapTermsA', 'uMapTermsB', 'uMapTermsC', 'uMapTermsD', 'uParams'])
    expect(shader.fragmentShader).toContain('uniform highp sampler2DArray uArr2;')
    expect(shader.fragmentShader).not.toContain('uLayer')
    // The merged shader reads the row's own roughness / metal switch texels (layeredPlan3d); a
    // uniform array cannot be written per triangle, so KEEP_* are defined from the texel.
    expect(shader.fragmentShader).toContain(`#define KEEP_ROUGH(k) (k < 4 ? P_TEXEL(${KEEP_ROUGH_TEXEL})[k] : 0.0)`)
    expect(shader.fragmentShader).toContain(`#define KEEP_METAL(k) (k < 4 ? P_TEXEL(${KEEP_METAL_TEXEL})[k] : 0.0)`)
    expect(shader.fragmentShader).toContain('KEEP_ROUGH(k) > 0.5 ? -1.0 : o.y')
    expect(shader.fragmentShader).not.toContain('uniform float uKeepRough')
    expect(shader.fragmentShader).toContain(`totalEmissiveRadiance = P_TEXEL(${GLOW_TEXEL}).rgb;`)
    expect(shader.vertexShader).toContain('vRow = cRow;')
  })

  it('merges a cut surface with its clip in its row, on an alpha-tested opaque material whose shadow cuts too', async () => {
    const { a, b, glass, owned } = await scene()
    // a: a cut layered material (glTF MASK at 0.3, a torn poster); b stays uncut.
    ;(a.material as THREE.MeshStandardMaterial).alphaTest = 0.3
    const merge = convertLayered([a, b], [a, b, glass], owned)
    expect(merge?.stats).toMatchObject({ meshes: 2, rows: 2, rejected: 0 })
    const cut = a.material as THREE.MeshStandardMaterial
    const uncut = b.material as THREE.MeshStandardMaterial
    expect(isMergedMaterial(cut) && isMergedMaterial(uncut)).toBe(true)
    expect(cut).not.toBe(uncut)
    // Opaque, depth-writing, alpha-tested at MERGED_CUT_TEST; the uncut material tests nothing.
    expect([cut.transparent, cut.depthWrite, cut.alphaTest]).toEqual([false, true, MERGED_CUT_TEST])
    expect(uncut.alphaTest).toBe(0)
    const params = merge!.atlas.params.image.data as unknown as Float32Array
    const clip = (row: number) => Array.from(params.slice((row * ROW_TEXELS + CLIP_TEXEL) * 4, (row * ROW_TEXELS + CLIP_TEXEL) * 4 + 4))
    expect(clip(0)[0]).toBeCloseTo(0.3)
    expect(clip(0).slice(1)).toEqual([0, 0, 0])
    expect(clip(1)).toEqual([0, 0, 0, 0])
    // The main program: the color stays the layers' composition; the alpha three.js tests is the
    // row's first-layer alpha shifted by its own threshold (discard below 0.3).
    const main = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader }
    cut.onBeforeCompile(main as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    expect(main.fragmentShader).toContain('diffuseColor.rgb = surf.color;\n#define MATERIAL_AO surf.ctl.x\n#ifdef USE_ALPHATEST\ndiffuseColor.a = mergedCutAlpha();\n#endif')
    expect(main.fragmentShader).not.toContain('uTex0')
    expect(main.fragmentShader).toContain(`vec4 cut = P_TEXEL(${CLIP_TEXEL});`)
    expect(main.fragmentShader).toContain(`return a - cut.x + ${MERGED_CUT_TEST.toFixed(1)};`)
    // The shadow: the same row clip on the depth program, shared by the atlas's cut surfaces.
    const depth = a.customDepthMaterial as THREE.MeshDepthMaterial
    expect(depth).toBeInstanceOf(THREE.MeshDepthMaterial)
    expect(b.customDepthMaterial).toBeUndefined()
    expect([depth.alphaTest, depth.transparent, depth.depthWrite]).toEqual([MERGED_CUT_TEST, false, true])
    // The array count, then the arrays each kind of read reaches (the role sets change the text).
    expect(depth.customProgramCacheKey()).toMatch(new RegExp(`^${MERGED_CUT_DEPTH_CACHE_KEY}-${merge!.atlas.arrays.length}-rC`))
    const shadow = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.depth.vertexShader, fragmentShader: THREE.ShaderLib.depth.fragmentShader }
    depth.onBeforeCompile(shadow as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    const at = shadow.fragmentShader.indexOf('diffuseColor.a = mergedCutAlpha();')
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(shadow.fragmentShader.indexOf('#include <alphatest_fragment>'))
    expect(shadow.vertexShader).toContain('vRow = cRow;')
    expect(Object.keys(shadow.uniforms)).toContain('uParams')
  })

  it('draws the rows with a rare feature with their own program, and leaves its code out of the others', async () => {
    const { a, b, glass, owned } = await scene(2, { etirementObjet: true })
    const merge = convertLayered([a, b], [a, b, glass], owned)!
    const special = a.material as THREE.MeshStandardMaterial
    const plain = b.material as THREE.MeshStandardMaterial
    expect(special).not.toBe(plain)
    expect(special.customProgramCacheKey()).toBe(`${plain.customProgramCacheKey()}-fforge`)
    const defines = (m: THREE.MeshStandardMaterial) => {
      const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader }
      m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
      return shader.fragmentShader.match(/#define LAYER_(FORGE|WET|CROSS_CONTROL)\b/g) ?? []
    }
    expect(defines(special)).toEqual(['#define LAYER_FORGE'])
    expect(defines(plain)).toEqual([])
    expect(merge.stats).toMatchObject({ meshes: 2, rejected: 0 })
  })

  it('reads each control map once, and no map of a layer that does not show', () => {
    const s = fragmentHead(1, [false], {}, [])
    const body = s.slice(s.indexOf('Surface layered() {'))
    // One sample per layer for the weights; layerControl takes it.
    expect(body.match(/layerSampleK\(/g)).toHaveLength(4)
    expect(body).toContain('if (!(w > 0.0)) continue;')
    expect(body.indexOf('if (k < first) {')).toBeLessThan(body.indexOf('vec3 c = layerColor(k);'))
    // A Forge style row stacks its own normal chain: no layer of it is skipped.
    expect(s).toContain('return !gForge && w >= 1.0')
  })

  it('defines KEEP_ROUGH exactly once per shader (LAYER_COMPOSE only uses it)', () => {
    // LAYER_COMPOSE is included by both shaders after their own KEEP_* defines: a second define
    // there would re-define the macro with a different body (a GLSL compile error) and reference
    // uKeepRough, which the merged shader does not declare.
    const merged = fragmentHead(3)
    expect(merged.match(/#define KEEP_ROUGH/g)).toHaveLength(1)
    expect(merged).not.toContain('uKeepRough')
    expect(FRAGMENT_HEAD.match(/#define KEEP_ROUGH/g)).toHaveLength(1)
  })
})

describe('batchLayered', () => {
  it('draws same-material surfaces as a single mesh; the inspector still names the surface', async () => {
    const { a, b, glass, root, owned } = await scene()
    const merge = convertLayered([a, b], [a, b, glass], owned)!
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const release = batchLayered(merge, [a, b, glass], tightenBounds)
    expect(info).toHaveBeenCalledTimes(1)
    info.mockRestore()
    const drawn = root.children.filter((o) => o.name === 'merged-map') as THREE.Mesh[]
    expect(drawn).toHaveLength(1)
    expect(Array.from(drawn[0].geometry.index!.array)).toEqual([0, 1, 2, 4, 5, 3])
    expect(drawn[0].material).toBe(a.material)
    expect([a.visible, b.visible, glass.visible]).toEqual([false, false, true])
    expect(drawn[0].geometry.boundingBox?.max.toArray()).toEqual([1, 1, 0])

    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100)
    camera.position.set(0, 0, 10)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    root.updateMatrixWorld(true)
    expect(probeSurface([root], camera, new THREE.Vector2(0.05, -0.1))?.material).toBe('mat_a')

    release()
    expect(root.children.some((o) => o.name === 'merged-map')).toBe(false)
    expect([a.visible, b.visible]).toEqual([true, true])
  })

  it("draws each probe part of a split surface with its probe's material, even alone", async () => {
    const { a, b, glass, root, owned } = await scene()
    const merge = convertLayered([a, b], [a, b, glass], owned)!
    const near = a.material as THREE.MeshStandardMaterial
    const far = near.clone()
    far.userData = near.userData
    // b's triangle is split in two parts for the test: one with a's probe, one with another.
    probeParts.set(b, [
      { material: near, index: new Uint16Array([4, 5, 3]) },
      { material: far, index: new Uint16Array([5, 4, 3]) },
    ])
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const release = batchLayered(merge, [a, b, glass], tightenBounds)
    info.mockRestore()
    const drawn = root.children.filter((o) => o.name === 'merged-map') as THREE.Mesh[]
    expect(drawn.map((m) => [m.material === near ? 'near' : 'far', Array.from(m.geometry.index!.array)])).toEqual([
      ['near', [0, 1, 2, 4, 5, 3]],
      ['far', [5, 4, 3]],
    ])
    expect([a.visible, b.visible]).toEqual([false, false])
    expect(drawersOf(b)).toEqual(drawn) // each part's merged mesh
    release()
    probeParts.delete(b)
    expect([a.visible, b.visible]).toEqual([true, true])
  })

  it('draws a split surface without a merged material one mesh per part, with or without a merge', async () => {
    for (const withMerge of [true, false]) {
      const { a, b, glass, root, owned } = await scene()
      const merge = withMerge ? convertLayered([a, b], [a, b, glass], owned)! : null
      glass.name = 'pane'
      const near = glass.material as THREE.MeshStandardMaterial
      const far = near.clone()
      probeParts.set(glass, [
        { material: near, index: new Uint16Array([0, 2, 3]) },
        { material: far, index: new Uint16Array([3, 2, 0]) },
      ])
      const info = vi.spyOn(console, 'info').mockImplementation(() => {})
      const release = batchLayered(merge, [a, b, glass], tightenBounds)
      info.mockRestore()
      const parts = root.children.filter((o) => o.name === 'pane' && o !== glass) as THREE.Mesh[]
      expect(parts.map((m) => [m.material === near ? 'near' : 'far', Array.from(m.geometry.index!.array)])).toEqual([
        ['near', [0, 2, 3]],
        ['far', [3, 2, 0]],
      ])
      expect(parts[0].geometry.getAttribute('uv')).toBe(glass.geometry.getAttribute('uv'))
      expect(glass.visible).toBe(false)
      expect(drawersOf(glass)).toEqual(parts)
      release()
      probeParts.delete(glass)
      expect(glass.visible).toBe(true)
      expect(drawersOf(glass)).toEqual([])
      expect(root.children.some((o) => o.name === 'pane' && o !== glass)).toBe(false)
    }
  })
})
