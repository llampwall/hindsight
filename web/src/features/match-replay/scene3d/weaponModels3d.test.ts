// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LoadGate } from './loadGate3d'
import { fetchMesh } from './meshFetch'
import { armorMaterial } from './armorMaterial3d'
import { FINITE_NORMAL, shadesFaceted } from './lighting'
import { applyDecalDraw, prepareModel, WeaponModelPool, WeaponModels } from './weaponModels3d'
import { BakedLight, bakedLightOf } from './bakedLightShader'
import { packAtlas } from './bakedLight'

vi.mock('./meshFetch', () => ({ fetchMesh: vi.fn() }))

/** A transcoded KTX2 texture as KTX2Loader hands it: BC7 levels, `levels` of them from `size`. */
function compressed(size = 4, levels = 3): THREE.CompressedTexture {
  const mipmaps = Array.from({ length: levels }, (_, i) => {
    const side = Math.max(1, size >> i)
    return { data: new Uint8Array(Math.max(1, Math.ceil(side / 4)) ** 2 * 16).fill(i + 1), width: side, height: side }
  })
  const t = new THREE.CompressedTexture(mipmaps, size, size, THREE.RGBA_BPTC_Format)
  t.minFilter = levels > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter
  t.generateMipmaps = false
  return t
}

/** A KTX2Loader stand-in: every image it is asked for is a transcoded `compressed()` texture. */
function fakeKtx2() {
  const urls: string[] = []
  const loader = {
    load(url: string, onLoad: (t: THREE.CompressedTexture) => void) {
      urls.push(url)
      onLoad(compressed())
    },
    // Embedded images reach the transcoder as bytes (no blob URL); counted like a load.
    parse(_bytes: ArrayBuffer, onLoad: (t: THREE.CompressedTexture) => void) {
      urls.push('bytes')
      onLoad(compressed())
    },
  }
  return { urls, loader: loader as unknown as KTX2Loader }
}

/**
 * ktx2Glb: one square under `structure` and one under `decor` whose base color is a KTX2 image
 * (`KHR_texture_basisu`, required).
 */
function ktx2Glb(): ArrayBuffer {
  const bin = new ArrayBuffer(48 + 32 + 12 + 4)
  new Float32Array(bin, 0, 12).set([-1, 1, -1, 1, 1, -1, 1, 1, 1, -1, 1, 1])
  new Float32Array(bin, 48, 8).set([0, 0, 1, 0, 1, 1, 0, 1])
  new Uint16Array(bin, 80, 6).set([0, 2, 1, 0, 3, 2])
  new Uint8Array(bin, 92, 4).set([0xab, 0x4b, 0x54, 0x58])
  const mesh = (material: number) => ({ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material }] })
  const json = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_texture_basisu'],
    extensionsRequired: ['KHR_texture_basisu'],
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: 'structure', children: [2] }, { name: 'decor', children: [3] }, { mesh: 0 }, { mesh: 1 }],
    meshes: [mesh(0), mesh(1)],
    materials: [
      { name: 'structure' },
      { name: 'decor', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
    ],
    textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
    images: [{ bufferView: 3, mimeType: 'image/ktx2' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-1, 1, -1], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
      { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 48, target: 34962 },
      { buffer: 0, byteOffset: 48, byteLength: 32, target: 34962 },
      { buffer: 0, byteOffset: 80, byteLength: 12, target: 34963 },
      { buffer: 0, byteOffset: 92, byteLength: 4 },
    ],
    buffers: [{ byteLength: bin.byteLength }],
  }
  const text = new TextEncoder().encode(JSON.stringify(json))
  const jsonLength = Math.ceil(text.length / 4) * 4
  const out = new Uint8Array(12 + 8 + jsonLength + 8 + bin.byteLength)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, out.length, true)
  view.setUint32(12, jsonLength, true)
  view.setUint32(16, 0x4e4f534a, true)
  out.fill(0x20, 20, 20 + jsonLength)
  out.set(text, 20)
  const binAt = 20 + jsonLength
  view.setUint32(binAt, bin.byteLength, true)
  view.setUint32(binAt + 4, 0x004e4942, true)
  out.set(new Uint8Array(bin), binAt + 8)
  return out.buffer
}

// GLTFLoader hands an embedded image to its loader as a blob URL, which jsdom does not make.
const realCreate = URL.createObjectURL
const realRevoke = URL.revokeObjectURL
beforeEach(() => {
  vi.clearAllMocks()
  URL.createObjectURL = () => 'blob:it3d-test'
  URL.revokeObjectURL = () => {}
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  URL.createObjectURL = realCreate
  URL.revokeObjectURL = realRevoke
  vi.restoreAllMocks()
})

describe('prepareModel', () => {
  it('gives a normal-less model (Spartan, armor piece, weapon) a finite normal its painted copies keep', () => {
    // A GLB built before the game's normals carries no `normal`: without a default, three's shadow
    // pass normalizes WebGL's generic (0, 0, 0) and the sun's shadow coordinate on the model is NaN.
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map: new THREE.Texture() }))
    const root = new THREE.Group().add(mesh)
    prepareModel(root)
    const m = mesh.material as THREE.MeshStandardMaterial & { defaultAttributeValues?: Record<string, readonly number[]> }
    expect([m.flatShading, mesh.castShadow, mesh.receiveShadow]).toEqual([true, true, true])
    expect(m.defaultAttributeValues?.normal).toEqual(FINITE_NORMAL)
    const painted = armorMaterial(m, {
      maps: { asg: null, mask0: null, mask1: null },
      paint: { data: new Float32Array(0), globals: [0, 0, 1, 1], offset: [0, 0] },
      gradients: { value: new THREE.Texture() },
    }) as THREE.MeshStandardMaterial & { defaultAttributeValues?: Record<string, readonly number[]> }
    expect(painted.defaultAttributeValues?.normal).toEqual(FINITE_NORMAL)
  })

  it('draws a colored sheet decal blended over the body: depth write off, pulled forward, no shadow', () => {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0.6, 0, 0.8, 0, 0.6, 0.8], 3))
    const material = new THREE.MeshStandardMaterial({ map: new THREE.Texture() })
    material.userData = { decal: true } // what GLTFLoader copies from the material's extras
    const mesh = new THREE.Mesh(geometry, material)
    prepareModel(new THREE.Group().add(mesh))
    expect([material.transparent, material.depthWrite, material.polygonOffset]).toEqual([true, false, true])
    expect([material.polygonOffsetFactor, material.polygonOffsetUnits]).toEqual([-1, -1])
    expect([mesh.castShadow, mesh.receiveShadow]).toEqual([false, true])
  })

  it('shades a model with the game\'s vertex normals smooth, its normals untouched', () => {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
    const normals = [0, 0, 1, 0.6, 0, 0.8, 0, 0.6, 0.8]
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial())
    prepareModel(new THREE.Group().add(mesh))
    const m = mesh.material as THREE.MeshStandardMaterial
    expect(m.flatShading).toBe(false)
    expect(Array.from(geometry.getAttribute('normal').array)).toEqual(normals.map(Math.fround))
  })
})

describe('applyDecalDraw', () => {
  it('draws a first-person rig decal material blended over the body: depth write off, pulled forward, no shadow', () => {
    // A rig GLB's colored sheet decal as GLTFLoader hands it: its baked print as map, extras.decal
    // in userData, no surfaceBrute (firstPersonArms3d's unpainted branch).
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
    const material = new THREE.MeshStandardMaterial({ map: new THREE.Texture() })
    material.userData = { decal: true }
    const mesh = new THREE.Mesh(geometry, material)
    mesh.castShadow = true
    applyDecalDraw(mesh, material)
    expect([material.transparent, material.depthWrite, material.polygonOffset]).toEqual([true, false, true])
    expect([material.polygonOffsetFactor, material.polygonOffsetUnits]).toEqual([-1, -1])
    expect(mesh.castShadow).toBe(false)
  })

  it('leaves a first-person rig material without a decal mark untouched', () => {
    const material = new THREE.MeshStandardMaterial({ map: new THREE.Texture() })
    material.userData = { surfaceBrute: true } // a raw rig material the view paints
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material)
    mesh.castShadow = true
    applyDecalDraw(mesh, material)
    expect([material.transparent, material.depthWrite, material.polygonOffset]).toEqual([false, true, false])
    expect(mesh.castShadow).toBe(true)
  })
})

describe('shadesFaceted', () => {
  it('is faceted only for a geometry without a normal attribute', () => {
    const bare = new THREE.BufferGeometry()
    bare.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
    expect(shadesFaceted(bare)).toBe(true)
    const withNormals = bare.clone()
    withNormals.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
    expect(shadesFaceted(withNormals)).toBe(false)
  })
})

describe('WeaponModels.loadedSources', () => {
  it('returns the loaded models, empty with no model loaded', () => {
    const models = new WeaponModels('/weapons')
    expect(models.loadedSources()).toEqual([])
    models.dispose()
    expect(models.loadedSources()).toEqual([])
  })
})

describe('WeaponModels KTX2', () => {
  it('routes a weapon GLB KTX2 image through the KTX2 loader it was given', async () => {
    const { urls, loader } = fakeKtx2()
    vi.mocked(fetchMesh).mockResolvedValueOnce(ktx2Glb())
    const gate = new LoadGate()
    const models = new WeaponModels('/weapons', gate, undefined, undefined, undefined, loader)
    expect(models.model('2b1824d5')).toBeNull()
    await gate.idle(2000)
    const model = models.model('2b1824d5')
    expect(model).not.toBeNull()
    expect(urls).toHaveLength(1)
    const decor = model!.getObjectByName('decor')!.children[0] as THREE.Mesh
    expect((decor.material as THREE.MeshStandardMaterial).map).toBeInstanceOf(THREE.CompressedTexture)
    models.dispose()
  })

  it('keeps a KTX2 weapon GLB absent without a KTX2 loader (the PNG-only cache of before)', async () => {
    vi.mocked(fetchMesh).mockResolvedValueOnce(ktx2Glb())
    const gate = new LoadGate()
    const models = new WeaponModels('/weapons', gate, undefined, undefined, undefined, null)
    expect(models.model('2b1824d5')).toBeNull()
    await gate.idle(2000)
    expect(models.model('2b1824d5')).toBeNull()
    expect(vi.mocked(fetchMesh)).toHaveBeenCalledTimes(1)
    models.dispose()
  })
})

describe('WeaponModels.dispose', () => {
  it("frees a painted material's raw masks with its own images", async () => {
    vi.mocked(fetchMesh).mockResolvedValueOnce(ktx2Glb())
    const gate = new LoadGate()
    const models = new WeaponModels('/weapons', gate, undefined, undefined, undefined, fakeKtx2().loader)
    models.model('2b1824d5')
    await gate.idle(2000)
    const material = (models.model('2b1824d5')!.getObjectByName('decor')!.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial
    const masks = { asg: compressed(), mask0: compressed(), mask1: null }
    material.userData.armorMaps = masks
    const freed: unknown[] = []
    for (const t of [material.map!, masks.asg, masks.mask0]) t.addEventListener('dispose', () => freed.push(t))
    models.dispose()
    expect(new Set(freed)).toEqual(new Set([material.map, masks.asg, masks.mask0]))
  })
})

describe('WeaponModels.grenadeLoaded', () => {
  it('requests the grenade model and resolves with it once loaded, past the load gate', async () => {
    vi.mocked(fetchMesh).mockResolvedValueOnce(ktx2Glb())
    const { loader } = fakeKtx2()
    const models = new WeaponModels('/weapons', new LoadGate(), undefined, undefined, undefined, loader)
    const model = await models.grenadeLoaded(1)
    expect(model).not.toBeNull()
    expect(model).toBe(models.grenade(1))
    expect(vi.mocked(fetchMesh)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchMesh).mock.calls[0][0]).toBe('/weapons/grenade1.glb')
    models.dispose()
  })

  it('waits on a load already requested instead of starting another', async () => {
    vi.mocked(fetchMesh).mockResolvedValueOnce(ktx2Glb())
    const { loader } = fakeKtx2()
    const models = new WeaponModels('/weapons', new LoadGate(), undefined, undefined, undefined, loader)
    expect(models.grenade(0)).toBeNull() // the layer's request
    expect(await models.grenadeLoaded(0)).not.toBeNull()
    expect(vi.mocked(fetchMesh)).toHaveBeenCalledTimes(1)
    models.dispose()
  })

  it('resolves null for a grenade model that fails to load', async () => {
    vi.mocked(fetchMesh).mockRejectedValueOnce(new Error('404'))
    const models = new WeaponModels('/weapons', new LoadGate())
    expect(await models.grenadeLoaded(2)).toBeNull()
    models.dispose()
  })
})

describe('WeaponModels.loadedBytes / onGrowth', () => {
  it('is 0 before anything loads, grows once a weapon GLB loads, and calls onGrowth', async () => {
    vi.mocked(fetchMesh).mockResolvedValueOnce(ktx2Glb())
    const gate = new LoadGate()
    const onGrowth = vi.fn()
    const { loader } = fakeKtx2()
    const models = new WeaponModels('/weapons', gate, undefined, undefined, undefined, loader, onGrowth)
    expect(models.loadedBytes()).toBe(0)
    expect(models.model('2b1824d5')).toBeNull() // starts the load
    await gate.idle(2000)
    expect(models.model('2b1824d5')).not.toBeNull()
    expect(models.loadedBytes()).toBeGreaterThan(0)
    expect(onGrowth).toHaveBeenCalledTimes(1)
    models.dispose()
  })

  it('never calls onGrowth for a model that fails to load (absent)', async () => {
    vi.mocked(fetchMesh).mockRejectedValueOnce(new Error('404'))
    const gate = new LoadGate()
    const onGrowth = vi.fn()
    const models = new WeaponModels('/weapons', gate, undefined, undefined, undefined, undefined, onGrowth)
    expect(models.model('2b1824d5')).toBeNull()
    await gate.idle(2000)
    expect(models.model('2b1824d5')).toBeNull()
    expect(onGrowth).not.toHaveBeenCalled()
    models.dispose()
  })
})

describe('WeaponModelPool lit copies', () => {
  const source = (): { model: THREE.Group; material: THREE.MeshStandardMaterial } => {
    const material = new THREE.MeshStandardMaterial({ emissive: 0x112233 })
    const model = new THREE.Group()
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), material)
    mesh.position.set(0, 1, 0)
    model.add(mesh)
    return { model, material }
  }

  it('gives each copy its own baked materials and the reflection at its center, the source untouched', () => {
    const { model, material } = source()
    const baked = new BakedLight([], packAtlas([]), 1)
    const probe = new THREE.Texture()
    const asked: THREE.Vector3[] = []
    const pool = new WeaponModelPool(new THREE.Group(), null, { baked: () => baked, reflectionAt: (p) => { asked.push(p.clone()); return probe } })
    pool.begin()
    pool.add(model, new THREE.Vector3(10, 0, 0), new THREE.Quaternion())
    const copy = (pool as unknown as { used: THREE.Object3D[] }).used[0]!
    const lit = pool.litMaterials(copy)
    expect(lit).toHaveLength(1)
    expect(lit[0]).not.toBe(material)
    expect(bakedLightOf(lit[0]!)).toBe(baked)
    expect(bakedLightOf(material)).toBeNull()
    expect(lit[0]!.envMap).toBe(probe)
    expect(material.envMap).toBeNull()
    expect(asked[0]!.toArray()).toEqual([10, 1, 0])
    expect(copy.visible).toBe(true)
  })

  it('carries the source glow each frame and keeps a late copy hidden until linked', async () => {
    const { model, material } = source()
    const baked = new BakedLight([], packAtlas([]), 1)
    let release = (): void => {}
    const linked = new Promise<void>((resolve) => { release = resolve })
    const pool = new WeaponModelPool(new THREE.Group(), null, { baked: () => baked, link: () => linked })
    pool.begin()
    pool.add(model, new THREE.Vector3(), new THREE.Quaternion())
    const copy = (pool as unknown as { used: THREE.Object3D[] }).used[0]!
    expect(copy.visible).toBe(false)
    material.emissiveIntensity = 3
    release()
    await linked
    pool.begin()
    pool.add(model, new THREE.Vector3(), new THREE.Quaternion())
    expect(copy.visible).toBe(true)
    expect(pool.litMaterials(copy)[0]!.emissiveIntensity).toBe(3)
  })

  it('prepares one hidden copy at load, linked, which the first add takes', () => {
    const { model } = source()
    const baked = new BakedLight([], packAtlas([]), 1)
    const link = vi.fn(() => new Promise<void>(() => {}))
    const pool = new WeaponModelPool(new THREE.Group(), null, { baked: () => baked, link })
    const prepared = pool.prepare(model)
    expect(prepared?.visible).toBe(false)
    expect(pool.prepare(model)).toBeNull()
    pool.begin()
    pool.add(model, new THREE.Vector3(), new THREE.Quaternion())
    expect((pool as unknown as { used: THREE.Object3D[] }).used[0]).toBe(prepared)
    expect(prepared?.visible).toBe(true)
    expect(link).not.toHaveBeenCalled()
  })

  it('shares the source materials without a baked light', () => {
    const { model, material } = source()
    const pool = new WeaponModelPool(new THREE.Group(), null, { baked: () => null })
    pool.begin()
    pool.add(model, new THREE.Vector3(), new THREE.Quaternion())
    const copy = (pool as unknown as { used: THREE.Object3D[] }).used[0]!
    expect(pool.litMaterials(copy)).toEqual([])
    expect((copy.children[0] as THREE.Mesh).material).toBe(material)
  })
})