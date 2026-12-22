// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * skinPoints3d.ts — many fixed vertices of a posed body on the CPU (`bodyShell3d`'s hit samples).
 *
 * three's `SkinnedMesh.getVertexPosition` reads the vertex, its bones and its weights from the
 * geometry and multiplies bone by inverse again for every weight, each call: up to 6000 matrix
 * products for one body's 1500 samples, where its skeleton has a few dozen bones. Here the vertices
 * are read once (`skinSet`) and each pass (`skinSetWorld`) makes each bone's matrix once.
 */
import * as THREE from 'three'

interface SkeletonPass {
  /** The pass each bone's matrix was made in. */
  at: number[]
  matrix: THREE.Matrix4[]
}

const passes = new WeakMap<THREE.Skeleton, SkeletonPass>()
let pass = 0

function passOf(s: THREE.Skeleton): SkeletonPass {
  let p = passes.get(s)
  if (!p) passes.set(s, (p = { at: [], matrix: [] }))
  return p
}

/** boneMatrix: bone `b`'s skinning matrix, made at its first use in the pass. */
function boneMatrix(s: THREE.Skeleton, p: SkeletonPass, b: number): THREE.Matrix4 {
  const m = (p.matrix[b] ??= new THREE.Matrix4())
  if (p.at[b] !== pass) {
    m.multiplyMatrices(s.bones[b].matrixWorld, s.boneInverses[b])
    p.at[b] = pass
  }
  return m
}

const BASE = new THREE.Vector3()
/** Fixed vertices of a body's meshes, read once from their geometry (`skinSet`): the pass only skins them. */
export interface SkinSet {
  count: number
  /** Which of the meshes each point is on. */
  mesh: Int32Array
  /** Each point's rest position, its mesh's bind matrix applied when it is skinned, xyz. */
  rest: Float64Array
  /** Its four bones and weights (a rigid point has none). */
  joint: Int32Array
  weight: Float32Array
}

/** skinSet reads the vertices `vertex[i]` of the meshes `mesh[i]`: positions, bones and weights. */
export function skinSet(meshes: readonly THREE.Mesh[], mesh: Int32Array, vertex: Int32Array, count: number): SkinSet {
  const set: SkinSet = { count, mesh, rest: new Float64Array(count * 3), joint: new Int32Array(count * 4), weight: new Float32Array(count * 4) }
  for (let i = 0; i < count; i++) {
    const m = meshes[mesh[i]] as THREE.SkinnedMesh
    const { position, skinIndex, skinWeight } = m.geometry.attributes
    BASE.fromBufferAttribute(position, vertex[i])
    if (m.isSkinnedMesh) {
      BASE.applyMatrix4(m.bindMatrix)
      for (let c = 0; c < 4; c++) {
        set.joint[4 * i + c] = skinIndex.getComponent(vertex[i], c)
        set.weight[4 * i + c] = skinWeight.getComponent(vertex[i], c)
      }
    }
    BASE.toArray(set.rest, 3 * i)
  }
  return set
}

const AFTER = new THREE.Matrix4()

/**
 * skinSetWorld writes in `out` (xyz per point) the set's world positions on the posed body, the bones'
 * world matrices current (and a rigid mesh's own): `getVertexPosition`, then the mesh's world matrix.
 * For an attached skinned mesh the last two steps of that cancel (its bind inverse is its world
 * matrix's inverse), so the bones alone place the point. Morph targets are not read: a Spartan has none.
 */
export function skinSetWorld(meshes: readonly THREE.Mesh[], set: SkinSet, out: Float32Array): void {
  pass++
  const { rest, joint, weight } = set
  let at = -1
  let skeleton: THREE.Skeleton | null = null
  let bones: SkeletonPass | null = null
  let after: ArrayLike<number> | null = null
  for (let i = 0; i < set.count; i++) {
    if (set.mesh[i] !== at) {
      at = set.mesh[i]
      const m = meshes[at] as THREE.SkinnedMesh
      skeleton = m.isSkinnedMesh ? m.skeleton : null
      bones = skeleton ? passOf(skeleton) : null
      after = skeleton === null ? m.matrixWorld.elements
        : m.bindMode === THREE.AttachedBindMode ? null
        : AFTER.copy(m.bindMatrix).invert().premultiply(m.matrixWorld).elements
    }
    let x = rest[3 * i]
    let y = rest[3 * i + 1]
    let z = rest[3 * i + 2]
    if (skeleton !== null && bones !== null) {
      let sx = 0
      let sy = 0
      let sz = 0
      for (let c = 4 * i; c < 4 * i + 4; c++) {
        const w = weight[c]
        if (w === 0) continue
        const b = joint[c]
        const e = boneMatrix(skeleton, bones, b).elements
        sx += w * (e[0] * x + e[4] * y + e[8] * z + e[12])
        sy += w * (e[1] * x + e[5] * y + e[9] * z + e[13])
        sz += w * (e[2] * x + e[6] * y + e[10] * z + e[14])
      }
      x = sx
      y = sy
      z = sz
    }
    if (after !== null) {
      const e = after
      out[3 * i] = e[0] * x + e[4] * y + e[8] * z + e[12]
      out[3 * i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
      out[3 * i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
    } else {
      out[3 * i] = x
      out[3 * i + 1] = y
      out[3 * i + 2] = z
    }
  }
}
