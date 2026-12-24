// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { BACK_FACE_NAME, buildBackFaces } from './backFaces3d'
import { batchCulling, batchLayer, compactGeometry, fogCullDistance, kindOf, LAYER_BATCH_NAME, readableIndices } from './layerBatch3d'
import { LevelBatch } from './levelBatch3d'
import { applyForce, cullUnits, mapCullState, unitBounds, withMainScenePass } from './mapCull3d'
import { drawnBy } from './surfaceProbe3d'

/** A geometry reading `count` triangles out of a shared vertex buffer of 100 vertices, from `first`. */
function sharedGeometry(position: THREE.BufferAttribute, uv: THREE.BufferAttribute, first: number, count: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', position)
  g.setAttribute('uv', uv)
  g.setIndex(Array.from({ length: count * 3 }, (_, i) => first + i))
  return g
}

function buffers() {
  const position = new THREE.BufferAttribute(new Float32Array(Array.from({ length: 300 }, (_, i) => i)), 3)
  const uv = new THREE.BufferAttribute(new Float32Array(Array.from({ length: 200 }, (_, i) => i / 200)), 2)
  return { position, uv }
}

function place(root: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, x: number, name = 'structure'): THREE.Mesh {
  const node = new THREE.Group()
  node.name = name
  node.position.set(x, 0, 0)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.castShadow = true
  node.add(mesh)
  root.add(node)
  return mesh
}

describe('layerBatch3d', () => {
  it('compacts a surface to the vertices its index reads', () => {
    const { position, uv } = buffers()
    const g = sharedGeometry(position, uv, 30, 2) // vertices 30..35 of 100
    const c = compactGeometry(g, ['position', 'uv'])
    expect(c.getAttribute('position').count).toBe(6)
    expect(Array.from(c.index!.array)).toEqual([0, 1, 2, 3, 4, 5])
    expect(c.getAttribute('position').getX(0)).toBe(90)
    expect(c.getAttribute('uv').getX(5)).toBeCloseTo(70 / 200)
    expect(c.getAttribute('normal')).toBeUndefined()
  })

  it('keeps the vertex normals of a smooth merged layered surface in its batch, and leaves them out of a faceted one', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const root = new THREE.Group()
      const { position, uv } = buffers()
      const normal = new THREE.BufferAttribute(new Float32Array(300).fill(1), 3)
      const merged = (flat: boolean) => {
        const m = new THREE.MeshStandardMaterial({ flatShading: flat })
        m.userData.layersMerged = true // layeredArrays3d MERGED_KEY: what isMergedMaterial reads
        return m
      }
      const withMergedAttributes = (g: THREE.BufferGeometry) => {
        for (const name of ['cMacro', 'cUv']) g.setAttribute(name, uv)
        for (const name of ['cRow', 'cCoh']) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(100), 1))
        return g
      }
      const smoothGeometry = withMergedAttributes(sharedGeometry(position, uv, 0, 2))
      smoothGeometry.setAttribute('normal', normal)
      const facetedGeometry = withMergedAttributes(sharedGeometry(position, uv, 6, 2))
      const smooth = merged(false)
      const faceted = merged(true)
      place(root, smoothGeometry, smooth, 0)
      place(root, facetedGeometry, faceted, 10)
      const result = batchLayer(root)
      const batches = result.meshes.filter((m) => (m as THREE.BatchedMesh).isBatchedMesh)
      expect(batches.find((b) => b.material === smooth)?.geometry.getAttribute('normal')).toBeDefined()
      expect(batches.find((b) => b.material === faceted)?.geometry.getAttribute('normal')).toBeUndefined()
      result.dispose()
    } finally {
      info.mockRestore()
    }
  })

  it('compacts a normalized 8-bit attribute without truncating it', () => {
    const { position, uv } = buffers()
    const g = sharedGeometry(position, uv, 30, 2)
    const bytes = new Int8Array(300)
    for (let v = 0; v < 100; v++) bytes.set([0, 64, -127], v * 3)
    g.setAttribute('normal', new THREE.BufferAttribute(bytes, 3, true))
    const c = compactGeometry(g, ['position', 'normal'])
    const n = c.getAttribute('normal') as THREE.BufferAttribute
    expect(n.array).toBeInstanceOf(Int8Array)
    expect(n.normalized).toBe(true)
    expect(Array.from(n.array.slice(0, 3))).toEqual([0, 64, -127])
  })

  it('batches a cached layer again with the back faces whole after their index left the CPU', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const root = new THREE.Group()
      const { position, uv } = buffers()
      const plain = new THREE.MeshStandardMaterial()
      const surfaces = [place(root, sharedGeometry(position, uv, 0, 4), plain, 0), place(root, sharedGeometry(position, uv, 12, 2), plain, 10)]
      const backs = buildBackFaces(root, surfaces, () => {})
      const backPositions = () => {
        const layer = batchLayer(root)
        const batch = layer.meshes.find((m) => m.name === BACK_FACE_NAME)!
        const out = Array.from(batch.geometry.getAttribute('position').array)
        layer.dispose()
        return out
      }
      const first = backPositions()
      // What three does right after each back's index is uploaded, between two matches on the same layer.
      for (const m of backs.meshes) m.geometry.index!.onUploadCallback()
      expect(backs.meshes[0].geometry.index!.array.length).toBe(0)
      const second = backPositions()
      expect(first.every(Number.isFinite)).toBe(true)
      expect(second).toEqual(first)
      expect(error).not.toHaveBeenCalled()
    } finally {
      info.mockRestore()
      error.mockRestore()
    }
  })
  it('tells batches from instanced meshes by the material', () => {
    expect(kindOf(new THREE.MeshStandardMaterial(), false)).toBe('batch')
    const classic = new THREE.MeshStandardMaterial()
    classic.userData.textures = [new THREE.Texture()]
    expect(kindOf(classic, false)).toBe('instance')
    expect(kindOf(classic, true)).toBe('batch')
  })

  it('draws placements of one material in one batch, hides them and keeps their rays', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const root = new THREE.Group()
      const { position, uv } = buffers()
      const a = sharedGeometry(position, uv, 0, 4)
      const b = sharedGeometry(position, uv, 12, 2)
      const plain = new THREE.MeshStandardMaterial()
      const classic = new THREE.MeshStandardMaterial()
      classic.userData.textures = [new THREE.Texture()]
      const glass = new THREE.MeshStandardMaterial({ transparent: true })
      const placed = [place(root, a, plain, 0), place(root, a, plain, 10), place(root, b, plain, 20)]
      const leaves = [place(root, a, classic, 30), place(root, a, classic, 40)]
      const back = place(root, b, new THREE.MeshBasicMaterial({ side: THREE.BackSide }), 50)
      back.name = BACK_FACE_NAME
      const kept = place(root, a, glass, 60)
      const shadow = place(root, a, plain, 70, 'ombre')
      shadow.parent!.visible = false

      const result = batchLayer(root)
      expect(result.batched).toBe(6)
      const batches = result.meshes.filter((m) => (m as THREE.BatchedMesh).isBatchedMesh) as THREE.BatchedMesh[]
      const instanced = result.meshes.filter((m) => (m as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[]
      expect(batches).toHaveLength(2) // the plain material, the back faces
      expect(instanced).toHaveLength(1)
      expect(instanced[0].count).toBe(2)
      expect(batches.map((m) => m.name).sort()).toEqual([BACK_FACE_NAME, LAYER_BATCH_NAME].sort())
      for (const m of [...placed, ...leaves, back]) {
        expect(m.visible).toBe(false)
        expect(drawnBy(m)).not.toBeNull()
      }
      expect(kept.visible).toBe(true)
      expect(drawnBy(kept)).toBeNull()
      expect(drawnBy(shadow)).toBeNull()
      // The batch places each surface where it was.
      const plainBatch = batches.find((m) => m.name === LAYER_BATCH_NAME)!
      const at = new THREE.Matrix4()
      plainBatch.getMatrixAt(2, at)
      expect(new THREE.Vector3().setFromMatrixPosition(at).x).toBe(20)
      expect(plainBatch.castShadow).toBe(true)
      instanced[0].getMatrixAt(1, at)
      expect(new THREE.Vector3().setFromMatrixPosition(at).x).toBe(40)
      // Rays still find the hidden surfaces, never the batches.
      root.updateMatrixWorld(true)
      const ray = new THREE.Raycaster(new THREE.Vector3(5, 5, -100), new THREE.Vector3(0, 0, 1))
      const hits = ray.intersectObjects(root.children, true).map((h) => h.object)
      expect(hits.every((o) => !result.meshes.includes(o as THREE.Mesh))).toBe(true)

      result.dispose()
      expect(result.meshes.every((m) => m.parent === null)).toBe(true)
      // dispose must undo what batchLayer did to the ORIGINAL surfaces, not just free the batches:
      // a session-cached layer root a later match reattaches is batched again from scratch
      // (`candidate` skips an already-hidden mesh), so a surface left hidden here is lost forever.
      for (const m of [...placed, ...leaves, back]) {
        expect(m.visible).toBe(true)
        expect(drawnBy(m)).toBeNull()
      }
    } finally {
      info.mockRestore()
    }
  })

  it('a reused root batches again exactly as a cold one, after dispose', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const root = new THREE.Group()
      const { position, uv } = buffers()
      const a = sharedGeometry(position, uv, 0, 4)
      const b = sharedGeometry(position, uv, 12, 2)
      const plain = new THREE.MeshStandardMaterial()
      const classic = new THREE.MeshStandardMaterial()
      classic.userData.textures = [new THREE.Texture()]
      place(root, a, plain, 0)
      place(root, a, plain, 10)
      place(root, b, plain, 20)
      place(root, a, classic, 30)
      place(root, a, classic, 40)

      const first = batchLayer(root)
      const firstBatched = first.batched
      const firstMeshCount = first.meshes.length
      first.dispose()

      // The bug this reproduces: without the dispose fix, every surface batchLayer hid on the
      // first pass stays `visible: false` forever, so this second pass (standing in for the next
      // match that reattaches the same session-cached layer) would batch 0 surfaces instead of
      // finding the same candidates again.
      const second = batchLayer(root)
      expect(second.batched).toBe(firstBatched)
      expect(second.meshes.length).toBe(firstMeshCount)
      second.dispose()
    } finally {
      info.mockRestore()
    }
  })

  it('registers a batch\'s instances with the map cull: one unit per source surface, its triangles and world box', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const root = new THREE.Group()
      const { position, uv } = buffers()
      const a = sharedGeometry(position, uv, 0, 4) // vertices 0..11: x 0..33
      const b = sharedGeometry(position, uv, 12, 2) // vertices 12..17: x 36..51
      const plain = new THREE.MeshStandardMaterial()
      const placed = [place(root, a, plain, 0), place(root, a, plain, 100), place(root, b, plain, 200)]
      const result = batchLayer(root)
      const batch = result.meshes.find((m) => m.name === LAYER_BATCH_NAME) as LevelBatch
      expect(batch).toBeInstanceOf(LevelBatch)
      expect(batch.cullUnitOf).not.toBeNull()
      expect(batch.cullUnitOf!.length).toBe(3)
      expect(cullUnits.size).toBe(3)
      for (const m of placed) expect(cullUnits.keys).toContain(m.uuid)
      const unit = (m: THREE.Mesh) => cullUnits.keys.indexOf(m.uuid)
      const { boxes, triangles } = unitBounds()
      // The box is the compacted surface's, not the shared buffer's, placed where the surface stood.
      expect(boxes[unit(placed[1]) * 6]).toBe(100)
      expect(boxes[unit(placed[1]) * 6 + 3]).toBe(133)
      expect(boxes[unit(placed[2]) * 6]).toBe(236)
      expect(triangles[unit(placed[0])]).toBe(4)
      expect(triangles[unit(placed[2])]).toBe(2)

      // The main scene pass with the knob on draws our counts: a hidden unit's entry drops, three's list stays.
      const inner = batch as unknown as { _multiDrawCounts: Int32Array; _multiDrawCount: number }
      const counts = () => Array.from(inner._multiDrawCounts.subarray(0, inner._multiDrawCount))
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      const draw = () => batch.onBeforeRender({ info: { render: { frame: 0 } } } as unknown as THREE.WebGLRenderer, scene, camera, batch.geometry, batch.material as THREE.Material, null as unknown as THREE.Group)
      applyForce(cullUnits, { hideIds: [unit(placed[1])] })
      mapCullState.enabled = true
      try {
        withMainScenePass(() => {
          draw()
          expect(counts()).toEqual([12, 0, 6])
        })
        mapCullState.enabled = false // the knob off: everything draws
        withMainScenePass(() => {
          draw()
          expect(counts()).toEqual([12, 12, 6])
        })
      } finally {
        mapCullState.enabled = false
      }
      result.dispose()
      expect(cullUnits.size).toBe(0)
    } finally {
      info.mockRestore()
    }
  })

  it('puts the fog cull where the haze leaves under half a color level, and nowhere without fog', () => {
    const d = fogCullDistance(new THREE.FogExp2(0x000000, 0.02))!
    expect(1 - Math.exp(-((0.02 * d) ** 2))).toBeGreaterThan(1 - 1 / 512)
    expect(d).toBeGreaterThan(120)
    expect(d).toBeLessThan(140)
    expect(fogCullDistance(new THREE.Fog(0x000000, 60, 220))).toBe(220)
    expect(fogCullDistance(null)).toBeNull()
    expect(fogCullDistance(new THREE.FogExp2(0x000000, 0))).toBeNull()
  })

  it('culls a batch against the fog only when asked, and never in the shadow pass', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const seen: number[] = []
    // The batch's wrapper binds the prototype's method when it is built: spy first.
    const spy = vi.spyOn(THREE.BatchedMesh.prototype, 'onBeforeRender').mockImplementation((_r, _s, camera) => {
      seen.push((camera as THREE.PerspectiveCamera).far)
    })
    try {
      const { position, uv } = buffers()
      const root = new THREE.Group()
      place(root, sharedGeometry(position, uv, 0, 2), new THREE.MeshStandardMaterial(), 0)
      const b = batchLayer(root).meshes[0] as THREE.BatchedMesh
      const scene = new THREE.Scene()
      scene.fog = new THREE.FogExp2(0x000000, 0.02)
      const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 700)
      const draw = (s: THREE.Scene | null) => b.onBeforeRender({} as THREE.WebGLRenderer, s as THREE.Scene, camera, b.geometry, b.material as THREE.Material, null as unknown as THREE.Group)
      draw(scene)
      batchCulling.fog = true
      draw(scene)
      draw(null) // the shadow pass
      expect(seen[0]).toBe(700)
      expect(seen[1]).toBeCloseTo(fogCullDistance(scene.fog)!)
      expect(seen[2]).toBe(700)
    } finally {
      batchCulling.fog = false
      spy.mockRestore()
      info.mockRestore()
    }
  })

  it('a small opaque batch without the fog cull keeps one full draw list for every camera', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const calls: { culled: boolean; sorted: boolean; rebuild: boolean }[] = []
    const spy = vi.spyOn(THREE.BatchedMesh.prototype, 'onBeforeRender').mockImplementation(function (this: THREE.BatchedMesh) {
      const self = this as unknown as { _visibilityChanged: boolean }
      calls.push({ culled: this.perObjectFrustumCulled, sorted: this.sortObjects, rebuild: self._visibilityChanged })
      self._visibilityChanged = false
    })
    try {
      const { position, uv } = buffers()
      const root = new THREE.Group()
      place(root, sharedGeometry(position, uv, 0, 2), new THREE.MeshStandardMaterial(), 0)
      const b = batchLayer(root).meshes[0] as THREE.BatchedMesh
      const a = new THREE.PerspectiveCamera(60, 1, 0.1, 700)
      const away = new THREE.PerspectiveCamera(60, 1, 0.1, 700)
      away.lookAt(0, 0, 100)
      away.updateMatrixWorld()
      const draw = (c: THREE.Camera) => b.onBeforeRender({} as THREE.WebGLRenderer, new THREE.Scene(), c, b.geometry, b.material as THREE.Material, null as unknown as THREE.Group)
      draw(a)
      draw(away)
      draw(a)
      // Every render runs three's method with the per-item cull and the sort off; only the first
      // asks for a rebuild (the full list), the later ones keep it (three returns early).
      expect(calls.every((k) => !k.culled && !k.sorted)).toBe(true)
      expect(calls.map((k) => k.rebuild)).toEqual([true, false, false])
      // The batch's own flags are left as they were.
      expect(b.perObjectFrustumCulled).toBe(true)
    } finally {
      spy.mockRestore()
      info.mockRestore()
    }
  })

  it('batches a back mesh whose draw-only index was already uploaded and emptied, from its sources, without a NaN vertex', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const root = new THREE.Group()
      const { position, uv } = buffers()
      const front = place(root, sharedGeometry(position, uv, 30, 2), new THREE.MeshStandardMaterial(), 0)
      const backs = buildBackFaces(root, [front], () => {})
      expect(backs.meshes).toHaveLength(1)
      const back = backs.meshes[0]
      // What the probe capture's draw did before this pass: three uploaded the index, which emptied it.
      back.geometry.index!.onUploadCallback()
      expect(back.geometry.index!.array.length).toBe(0)
      expect(readableIndices(back)).toEqual(new Uint16Array(Array.from({ length: 6 }, (_, i) => 30 + i)))

      const result = batchLayer(root)
      const batch = result.meshes.find((m) => m.name === BACK_FACE_NAME) as THREE.BatchedMesh
      expect(batch).toBeDefined()
      const box = new THREE.Box3()
      batch.getBoundingBoxAt(0, box)
      expect([box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z]).toEqual([90, 91, 92, 105, 106, 107])
      expect(error).not.toHaveBeenCalled()
      expect(drawnBy(back)).not.toBeNull()
      result.dispose()
      backs.dispose()
    } finally {
      error.mockRestore()
      info.mockRestore()
    }
  })

  it('leaves alone a surface whose emptied index nothing can stand in for', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const root = new THREE.Group()
      const { position, uv } = buffers()
      const g = sharedGeometry(position, uv, 30, 2)
      const mesh = place(root, g, new THREE.MeshStandardMaterial(), 0)
      g.index!.array = new Uint16Array(0)
      expect(readableIndices(mesh)).toBeNull()
      const result = batchLayer(root)
      expect(result.batched).toBe(0)
      expect(mesh.visible).toBe(true)
      result.dispose()
    } finally {
      info.mockRestore()
    }
  })
})