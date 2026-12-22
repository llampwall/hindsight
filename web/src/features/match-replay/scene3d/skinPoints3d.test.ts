// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { skinSet, skinSetWorld } from './skinPoints3d'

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

/** Every vertex of `meshes`, as three places it in the world, and as the set does. */
function both(meshes: THREE.Mesh[], set = everyVertex(meshes)): { mine: number[]; threes: number[] } {
  const out = new Float32Array(set.count * 3)
  skinSetWorld(meshes, set, out)
  const threes: number[] = []
  for (const m of meshes) {
    for (let i = 0; i < m.geometry.attributes.position.count; i++) threes.push(...m.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(m.matrixWorld).toArray())
  }
  return { mine: [...out], threes }
}

function everyVertex(meshes: THREE.Mesh[]) {
  const mesh: number[] = []
  const vertex: number[] = []
  meshes.forEach((m, k) => { for (let i = 0; i < m.geometry.attributes.position.count; i++) { mesh.push(k); vertex.push(i) } })
  return skinSet(meshes, Int32Array.from(mesh), Int32Array.from(vertex), mesh.length)
}

function expectSame({ mine, threes }: { mine: number[]; threes: number[] }): void {
  expect(mine).toHaveLength(threes.length)
  expect(Math.max(...mine.map((v, i) => Math.abs(v - threes[i])))).toBeLessThan(1e-5)
}

describe('skinSetWorld', () => {
  it("places a skinned piece and a rigid one where three does, pose after pose", () => {
    const r = rig()
    const rigid = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 3))
    rigid.position.set(0.2, 0, -0.4)
    r.bones[2].add(rigid)
    const meshes = [r.mesh, rigid]
    const set = everyVertex(meshes)
    let before: number[] = []
    for (const turn of [0.4, -1.1]) {
      pose(r, turn)
      const now = both(meshes, set)
      expectSame(now)
      expect(now.mine).not.toEqual(before) // the pose moved them: nothing kept from the last pass
      before = now.mine
    }
  })

  it('does not read an attached skin\'s own matrices, which wait for the draw', () => {
    const r = rig()
    const set = everyVertex([r.mesh])
    pose(r, 0.7)
    const want = both([r.mesh], set).threes
    r.mesh.matrixWorld.identity()
    r.mesh.bindMatrixInverse.identity()
    const out = new Float32Array(set.count * 3)
    skinSetWorld([r.mesh], set, out)
    expectSame({ mine: [...out], threes: want })
  })

  it('follows a detached skin through its own matrix', () => {
    const r = rig()
    r.mesh.bindMode = THREE.DetachedBindMode
    pose(r, 0.5)
    expectSame(both([r.mesh]))
  })

  it('makes each bone once a pass', () => {
    const r = rig()
    const set = everyVertex([r.mesh])
    pose(r, 0.7)
    const spy = vi.spyOn(THREE.Matrix4.prototype, 'multiplyMatrices')
    skinSetWorld([r.mesh], set, new Float32Array(set.count * 3))
    expect(spy).toHaveBeenCalledTimes(4)
    spy.mockRestore()
  })
})