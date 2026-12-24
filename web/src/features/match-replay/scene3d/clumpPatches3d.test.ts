// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { isClumpPatch, patchesOf, splitClumps } from './clumpPatches3d'
import { cullUnits, mapCullState } from './mapCull3d'
import { cullPieces, isPiece, withoutHidden } from './mapPieces3d'

const was = { ...mapCullState }
const removals: (() => void)[] = []
afterEach(() => {
  for (const r of removals.splice(0)) r()
  Object.assign(mapCullState, was)
})

/** `n` clumps on a line of 1 m steps, scattered in the buffer, each turned and scaled its own way. */
function field(n: number): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.2, 0.4), new THREE.MeshBasicMaterial({ alphaTest: 0.5, side: THREE.DoubleSide }), n)
  const at = new THREE.Vector3()
  const turn = new THREE.Quaternion()
  const size = new THREE.Vector3()
  for (let i = 0; i < n; i++) {
    at.set((i * 7) % n, 0, (i % 3) * 0.1)
    turn.setFromAxisAngle(new THREE.Vector3(0, 1, 0), i)
    mesh.setMatrixAt(i, new THREE.Matrix4().compose(at, turn, size.setScalar(1 + i / n)))
  }
  mesh.name = 'decorHerbe_test_0'
  mesh.receiveShadow = true
  mesh.userData.tag = 'kept'
  new THREE.Group().add(mesh)
  return mesh
}

const poses = (meshes: readonly THREE.InstancedMesh[]) =>
  meshes.flatMap((m) => Array.from({ length: m.count }, (_, i) => Array.from(m.instanceMatrix.array.slice(i * 16, i * 16 + 16)).join())).sort()

describe('patchesOf', () => {
  it('keeps every point once, none over the limit, each patch a stretch of its own', () => {
    const n = 101
    const parts = patchesOf(Float32Array.from({ length: n * 3 }, (_, i) => (i % 3 === 0 ? ((i / 3) * 7) % n : 0)), 10)
    expect(parts.flatMap((p) => [...p]).sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i))
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(10)
    const spans = parts.map((p) => [...p].map((i) => (i * 7) % n)).map((x) => [Math.min(...x), Math.max(...x)]).sort((a, b) => a[0] - b[0])
    for (let i = 1; i < spans.length; i++) expect(spans[i][0]).toBeGreaterThan(spans[i - 1][1])
  })
})

describe('splitClumps', () => {
  it('draws the same clumps with the same buffers and material, in the mesh\'s place', () => {
    const mesh = field(100)
    const parent = mesh.parent!
    const before = poses([mesh])
    const patches = splitClumps(mesh, 25)
    expect(patches).toHaveLength(4)
    expect(poses(patches)).toEqual(before)
    expect(parent.children).toEqual(patches)
    for (const p of patches) {
      expect([p.material, p.geometry.index, p.geometry.attributes.position]).toEqual([mesh.material, mesh.geometry.index, mesh.geometry.attributes.position])
      expect([p.name, p.receiveShadow, p.castShadow, p.userData.tag, isClumpPatch(p)]).toEqual([mesh.name, true, false, 'kept', true])
    }
    expect(new Set(patches.map((p) => p.geometry)).size).toBe(4)
  })

  it('leaves whole a mesh that carries something per clump', () => {
    const mesh = field(100)
    mesh.setColorAt(0, new THREE.Color())
    expect(splitClumps(mesh, 25)).toEqual([mesh])
    expect(isClumpPatch(mesh)).toBe(false)
  })

  it('makes each patch a piece the test may hide, by a box over all its clumps', () => {
    const mesh = field(100)
    const root = mesh.parent!
    const patches = splitClumps(mesh, 25)
    root.updateMatrixWorld(true)
    removals.push(cullPieces(root, 'test'))
    mapCullState.enabled = true
    const box = new THREE.Box3()
    const m = new THREE.Matrix4()
    for (const p of patches) {
      expect(isPiece(p)).toBe(true)
      for (let i = 0; i < p.count; i++) {
        p.getMatrixAt(i, m)
        expect(p.boundingBox!.clone().expandByScalar(1e-4).containsBox(box.copy(p.geometry.boundingBox!).applyMatrix4(m))).toBe(true)
      }
    }
    cullUnits.setVisible(cullUnits.keys.indexOf(`piece|${patches[1].uuid}`), false)
    expect(withoutHidden(() => patches.map((p) => p.layers.mask))).toEqual([1, 0, 1, 1])
    expect(patches.map((p) => p.layers.mask)).toEqual([1, 1, 1, 1])
  })
})
