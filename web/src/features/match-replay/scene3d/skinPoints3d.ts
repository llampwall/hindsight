// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * skinPoints3d.ts — many vertices of a posed body on the CPU (`bodyShell3d`'s hit samples), each
 * bone's skinning matrix made once.
 *
 * three's `SkinnedMesh.getVertexPosition` multiplies bone by inverse again for every weight of every
 * vertex: up to 6000 matrix products for one body's 1500 samples, where its skeleton has a few dozen
 * bones. Here a pass (`beginSkinPass`, nothing moves inside it) keeps each product. The operations
 * and their order are three's (r170), so the points are the same numbers.
 */
import * as THREE from 'three'

interface SkeletonPass {
  /** The pass each bone's matrix was made in. */
  at: number[]
  matrix: THREE.Matrix4[]
}

const passes = new WeakMap<THREE.Skeleton, SkeletonPass>()
let pass = 0

/** beginSkinPass: the bones' world matrices are final from here to the pass's last `skinnedPoint`. */
export function beginSkinPass(): void {
  pass++
}

function boneMatrix(s: THREE.Skeleton, bone: number): THREE.Matrix4 {
  let p = passes.get(s)
  if (!p) passes.set(s, (p = { at: [], matrix: [] }))
  const m = (p.matrix[bone] ??= new THREE.Matrix4())
  if (p.at[bone] !== pass) {
    m.multiplyMatrices(s.bones[bone].matrixWorld, s.boneInverses[bone])
    p.at[bone] = pass
  }
  return m
}

const BASE = new THREE.Vector3()
const PART = new THREE.Vector3()

/** skinnedPoint: vertex `index` of `mesh` in the mesh's own frame, `mesh.getVertexPosition`'s answer (skinned or rigid). */
export function skinnedPoint(mesh: THREE.Mesh, index: number, out: THREE.Vector3): THREE.Vector3 {
  const skinned = mesh as THREE.SkinnedMesh
  if (!skinned.isSkinnedMesh) return mesh.getVertexPosition(index, out)
  THREE.Mesh.prototype.getVertexPosition.call(mesh, index, out) // the rest position, morphs applied
  const { skinIndex, skinWeight } = mesh.geometry.attributes
  BASE.copy(out).applyMatrix4(skinned.bindMatrix)
  out.set(0, 0, 0)
  for (let i = 0; i < 4; i++) {
    const weight = skinWeight.getComponent(index, i)
    if (weight === 0) continue
    out.addScaledVector(PART.copy(BASE).applyMatrix4(boneMatrix(skinned.skeleton, skinIndex.getComponent(index, i))), weight)
  }
  return out.applyMatrix4(skinned.bindMatrixInverse)
}