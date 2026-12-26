// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { boneReach, installSkinnedBounds, skinnedBound } from './skinnedBounds3d'

/** A limb: a tall box of `segments` bones in a chain, each vertex moved by the two nearest bones. */
function limb(segments = 4, height = 2): THREE.SkinnedMesh {
  const geometry = new THREE.BoxGeometry(0.3, height, 0.3, 1, segments * 4, 1)
  geometry.translate(0, height / 2, 0)
  const position = geometry.getAttribute('position')
  const index: number[] = []
  const weight: number[] = []
  const step = height / segments
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i)
    const b = Math.min(segments - 1, Math.floor(y / step))
    const w = (y - b * step) / step
    index.push(b, Math.min(segments - 1, b + 1), 0, 0)
    weight.push(1 - w, w, 0, 0)
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4))
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4))
  const bones: THREE.Bone[] = []
  for (let b = 0; b < segments; b++) {
    const bone = new THREE.Bone()
    bone.position.y = b === 0 ? 0 : step
    if (b > 0) bones[b - 1].add(bone)
    bones.push(bone)
  }
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial())
  mesh.add(bones[0])
  mesh.bind(new THREE.Skeleton(bones))
  return mesh
}

/** Deterministic pseudo-random rotations: every bone turned up to `max` radians about each axis. */
function pose(mesh: THREE.SkinnedMesh, seed: number, max: number): void {
  let s = seed
  const r = () => { s = (s * 16807) % 2147483647; return ((s / 2147483647) * 2 - 1) * max }
  for (const bone of mesh.skeleton.bones) bone.rotation.set(r(), r(), r())
  mesh.updateMatrixWorld(true)
  mesh.skeleton.update()
}

describe('skinnedBound', () => {
  it('holds every posed vertex, for any rotation of the bones', () => {
    const mesh = limb()
    const sphere = skinnedBound(mesh)
    const v = new THREE.Vector3()
    const count = mesh.geometry.getAttribute('position').count
    let worst = 0
    for (let seed = 1; seed <= 200; seed++) {
      pose(mesh, seed, seed % 2 ? Math.PI : Math.PI / 3)
      for (let i = 0; i < count; i++) worst = Math.max(worst, mesh.getVertexPosition(i, v).distanceTo(sphere.center) - sphere.radius)
    }
    expect(worst).toBeLessThanOrEqual(1e-5)
    // Not a loose pad: a straight limb reaches its full length from its base.
    expect(sphere.radius).toBeLessThan(2.3)
  })

  it('keeps the bind origin in mesh space when first measured on a moving rig', () => {
    const mesh = limb()
    mesh.position.set(2, 0, -3)
    mesh.skeleton.bones[0].position.x = 0.1
    mesh.bind(mesh.skeleton)
    const before = skinnedBound(mesh)
    expect(before.center.x).toBeCloseTo(0.1)

    const rig = new THREE.Group()
    rig.add(mesh)
    rig.position.set(17, -4, 5)
    rig.rotation.y = 0.7
    rig.scale.set(0.8, 0.8, 1)
    rig.updateMatrixWorld(true)
    const liveInverse = mesh.bindMatrixInverse.clone()
    const after = skinnedBound(mesh)
    expect(after.center.distanceTo(before.center)).toBeLessThan(1e-6)
    expect(after.radius).toBeCloseTo(before.radius, 6)
    expect(mesh.bindMatrixInverse.equals(liveInverse)).toBe(true)
  })

  it('keeps an attached charm in view when its first sphere is cached during warm-up', () => {
    installSkinnedBounds()
    const mesh = limb(3, 0.3)
    const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100)
    camera.add(mesh)
    mesh.position.set(0, -0.15, -1)
    const frustum = new THREE.Frustum()
    const vertex = new THREE.Vector3()
    for (const x of [12, -8]) {
      camera.position.x = x
      camera.updateMatrixWorld(true)
      frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
      mesh.getVertexPosition(0, vertex).applyMatrix4(mesh.matrixWorld)
      expect(frustum.containsPoint(vertex)).toBe(true)
      expect(frustum.intersectsObject(mesh)).toBe(true)
    }
  })

  it('computes the per-bone reach once per geometry, shared by copies', () => {
    const mesh = limb()
    const copy = mesh.clone() as THREE.SkinnedMesh
    expect(boneReach(copy)).toBe(boneReach(mesh))
  })

  it('replaces three\'s posed-vertex walk once installed', () => {
    installSkinnedBounds()
    const mesh = limb()
    pose(mesh, 7, Math.PI)
    const walk = mesh.getVertexPosition
    let walked = 0
    mesh.getVertexPosition = function (i, t) { walked++; return walk.call(this, i, t) }
    mesh.computeBoundingSphere()
    expect(walked).toBe(0)
    expect(mesh.boundingSphere!.radius).toBeCloseTo(skinnedBound(mesh).radius, 6)
  })
})
