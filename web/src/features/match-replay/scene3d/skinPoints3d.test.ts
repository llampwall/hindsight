// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { beginSkinPass, skinnedPoint } from './skinPoints3d'

const VERTS = 40

/** A chain of four bones and a mesh whose vertices take one to four of them. */
function rig() {
  const bones = [0, 1, 2, 3].map(() => new THREE.Bone())
  bones.forEach((b, i) => { b.position.set(0.1 * i, 0.3, -0.05 * i); if (i) bones[i - 1].add(b) })
  const root = new THREE.Group()
  root.add(bones[0])
  const position: number[] = []
  const index: number[] = []
  const weight: number[] = []
  for (let v = 0; v < VERTS; v++) {
    position.push(Math.sin(v), Math.cos(v * 1.7), Math.sin(v * 0.3))
    const used = (v % 4) + 1
    for (let i = 0; i < 4; i++) {
      index.push((v + i) % 4)
      weight.push(i < used ? 1 / used : 0)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4))
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4))
  const mesh = new THREE.SkinnedMesh(g)
  mesh.position.set(1, 2, 3)
  root.add(mesh)
  root.updateMatrixWorld(true)
  mesh.bind(new THREE.Skeleton(bones))
  return { root, bones, mesh }
}

function pose(r: ReturnType<typeof rig>, turn: number) {
  r.bones.forEach((b, i) => b.rotation.set(turn * i, turn, -turn * 0.5))
  r.root.position.set(turn, 0, 4)
  r.root.updateMatrixWorld(true)
}

const points = (mesh: THREE.Mesh, read: (i: number, out: THREE.Vector3) => THREE.Vector3) =>
  Array.from({ length: mesh.geometry.attributes.position.count }, (_, i) => read(i, new THREE.Vector3()).toArray())

describe('skinnedPoint', () => {
  it("answers three's own numbers, pose after pose", () => {
    const r = rig()
    let before: number[][] = []
    for (const turn of [0.4, -1.1]) {
      pose(r, turn)
      beginSkinPass()
      const mine = points(r.mesh, (i, out) => skinnedPoint(r.mesh, i, out))
      expect(mine).toEqual(points(r.mesh, (i, out) => r.mesh.getVertexPosition(i, out)))
      expect(mine).not.toEqual(before) // the pose moved them: nothing kept from the last pass
      before = mine
    }
  })

  it('makes each bone once a pass', () => {
    const r = rig()
    pose(r, 0.7)
    beginSkinPass()
    const spy = vi.spyOn(THREE.Matrix4.prototype, 'multiplyMatrices')
    points(r.mesh, (i, out) => skinnedPoint(r.mesh, i, out))
    expect(spy).toHaveBeenCalledTimes(4)
    spy.mockRestore()
  })

  it('leaves a rigid piece to three', () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 3))
    beginSkinPass()
    expect(points(mesh, (i, out) => skinnedPoint(mesh, i, out))).toEqual(points(mesh, (i, out) => mesh.getVertexPosition(i, out)))
  })
})