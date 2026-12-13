// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { InstancePool, SegmentPool } from './actionKit'
import { warmDrawn } from './compileReady3d'
import { setDrawRangeCount, setGeometryInstanceCount, setInstanceCount } from './instanceCount3d'
import { warmDrawnOf, withOneInstance, withVisibleObjects } from './warmup3d'

describe('actionKit pools', () => {
  it('register their mesh for the warm-up, which draws each empty one at one degenerate instance', () => {
    const scene = new THREE.Scene()
    const instances = new InstancePool(scene, new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 8)
    const segments = new SegmentPool(scene, new THREE.MeshBasicMaterial(), 8)
    expect(warmDrawn.has(instances.mesh)).toBe(true)
    expect(warmDrawn.has(segments.mesh)).toBe(true)
    expect(warmDrawnOf(scene)).toEqual([instances.mesh, segments.mesh])

    const drawn: number[] = []
    const scale = new THREE.Vector3()
    withOneInstance(warmDrawnOf(scene), () => {
      for (const pool of [instances, segments]) {
        drawn.push(pool.mesh.count)
        const m = new THREE.Matrix4()
        pool.mesh.getMatrixAt(0, m)
        expect(scale.setFromMatrixScale(m).length()).toBe(0)
      }
    })
    expect(drawn).toEqual([1, 1])
    expect(instances.mesh.count).toBe(0)
    expect(segments.mesh.count).toBe(0)
    instances.dispose()
    segments.dispose()
  })
})

describe('setInstanceCount', () => {
  const quad = () => new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 4)

  it('hides the mesh while its count is 0 and shows it again once it has instances', () => {
    const mesh = quad()
    setInstanceCount(mesh, 0)
    expect(mesh.count).toBe(0)
    expect(mesh.visible).toBe(false)
    setInstanceCount(mesh, 2)
    expect(mesh.count).toBe(2)
    expect(mesh.visible).toBe(true)
    setInstanceCount(mesh, 0)
    expect(mesh.count).toBe(0)
    expect(mesh.visible).toBe(false)
  })

  it('combines with another reason to hide: a mesh hidden for another reason stays hidden', () => {
    const mesh = quad()
    setInstanceCount(mesh, 3, false)
    expect(mesh.count).toBe(3)
    expect(mesh.visible).toBe(false)
    setInstanceCount(mesh, 0, false)
    expect(mesh.count).toBe(0)
    expect(mesh.visible).toBe(false)
    setInstanceCount(mesh, 1)
    expect(mesh.visible).toBe(true)
  })
})

describe('setGeometryInstanceCount', () => {
  // The particle generator, lit generator, prt3 GPU and GPU generator pools: a plain Mesh drawing
  // an InstancedBufferGeometry, its drawn count written per frame.
  const instQuad = () => {
    const g = new THREE.InstancedBufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3))
    g.instanceCount = 0
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial())
    mesh.visible = false
    return mesh
  }
  const instCount = (mesh: THREE.Mesh) => (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount

  it('hides the mesh while its count is 0 and shows it again once it has instances', () => {
    const mesh = instQuad()
    setGeometryInstanceCount(mesh, 0)
    expect(instCount(mesh)).toBe(0)
    expect(mesh.visible).toBe(false)
    setGeometryInstanceCount(mesh, 3)
    expect(instCount(mesh)).toBe(3)
    expect(mesh.visible).toBe(true)
    setGeometryInstanceCount(mesh, 0)
    expect(instCount(mesh)).toBe(0)
    expect(mesh.visible).toBe(false)
  })

  it('combines with another reason to hide: a mesh hidden for another reason stays hidden', () => {
    const mesh = instQuad()
    setGeometryInstanceCount(mesh, 2, false)
    expect(instCount(mesh)).toBe(2)
    expect(mesh.visible).toBe(false)
    setGeometryInstanceCount(mesh, 0)
    expect(mesh.visible).toBe(false)
    setGeometryInstanceCount(mesh, 1)
    expect(mesh.visible).toBe(true)
  })

  it('the warm-up still draws a pool hidden at count 0 at one instance, then it is hidden and empty again', () => {
    const scene = new THREE.Scene()
    const mesh = instQuad()
    scene.add(mesh)
    setGeometryInstanceCount(mesh, 0)
    warmDrawn.add(mesh)
    let count = -1
    let visible = false
    withVisibleObjects([mesh], () => {
      withOneInstance(warmDrawnOf(scene), () => {
        count = instCount(mesh)
        visible = mesh.visible
      })
    })
    expect(count).toBe(1)
    expect(visible).toBe(true)
    expect(instCount(mesh)).toBe(0)
    expect(mesh.visible).toBe(false)
  })
})

describe('setDrawRangeCount', () => {
  // The trail, contrail, explosion and light-volume strips: their drawn count is a draw range.
  const strip = () => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3))
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial())
    mesh.visible = false
    return mesh
  }

  it('hides the mesh while its draw range count is 0 and shows it again once it has some', () => {
    const mesh = strip()
    setDrawRangeCount(mesh, mesh.geometry, 0)
    expect(mesh.geometry.drawRange.count).toBe(0)
    expect(mesh.visible).toBe(false)
    setDrawRangeCount(mesh, mesh.geometry, 6)
    expect(mesh.geometry.drawRange.count).toBe(6)
    expect(mesh.visible).toBe(true)
    setDrawRangeCount(mesh, mesh.geometry, 0)
    expect(mesh.geometry.drawRange.count).toBe(0)
    expect(mesh.visible).toBe(false)
  })

  it('combines with another reason to hide: a mesh hidden for another reason stays hidden', () => {
    const mesh = strip()
    setDrawRangeCount(mesh, mesh.geometry, 6, false)
    expect(mesh.geometry.drawRange.count).toBe(6)
    expect(mesh.visible).toBe(false)
    setDrawRangeCount(mesh, mesh.geometry, 0)
    expect(mesh.visible).toBe(false)
    setDrawRangeCount(mesh, mesh.geometry, 6)
    expect(mesh.visible).toBe(true)
  })
})

describe('empty pools are not drawn', () => {
  it('an empty InstancePool is hidden, and shown again once its layer places instances', () => {
    const scene = new THREE.Scene()
    const pool = new InstancePool(scene, new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 8)
    expect(pool.mesh.count).toBe(0)
    expect(pool.mesh.visible).toBe(false)
    pool.begin()
    pool.end()
    expect(pool.mesh.count).toBe(0)
    expect(pool.mesh.visible).toBe(false)
    pool.begin()
    pool.add(new THREE.Vector3(), null, 1, new THREE.Color())
    pool.end()
    expect(pool.mesh.count).toBe(1)
    expect(pool.mesh.visible).toBe(true)
    pool.dispose()
  })

  it('the warm-up still draws a hidden empty pool at one instance (withVisibleObjects forces it shown)', () => {
    const scene = new THREE.Scene()
    const pool = new InstancePool(scene, new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 8)
    let count = -1
    let visible = false
    withVisibleObjects([pool.mesh], () => {
      withOneInstance(warmDrawnOf(scene), () => {
        count = pool.mesh.count
        visible = pool.mesh.visible
      })
    })
    expect(count).toBe(1)
    expect(visible).toBe(true)
    expect(pool.mesh.count).toBe(0)
    expect(pool.mesh.visible).toBe(false)
    pool.dispose()
  })
})
