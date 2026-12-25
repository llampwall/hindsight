// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * clumpPatches3d.ts — A TERRAIN'S SCATTERED CLUMPS (GRASS), DRAWN BY PATCH OF GROUND.
 *
 * Each kind of clump is one instanced mesh over the whole map, so it was always in view and always
 * drawn whole: on Live Fire six draws put 1.85 M triangles in every picture, wherever the camera
 * looked (2026-12-24). `splitClumps` cuts such a mesh at load into patches of neighboring clumps, each
 * an instanced mesh of its own on the same vertices, index and material. three then leaves out the
 * patches outside the view, and the depth pyramid's test those behind a wall (`mapPieces3d.cullPieces`
 * takes a patch as one piece, by its box over all its clumps).
 *
 * The clumps, their poses and their material are the ones the whole mesh had. They are cutouts that
 * write depth, so the order they draw in does not show.
 */
import * as THREE from 'three'

/** A patch holds at most this many clumps: small enough to be hidden, few enough to stay cheap to ask for. */
export const PATCH_CLUMPS = 2000

/** On the `userData` of a patch: it never moves, so the hidden-object test may take it. */
const PATCH_KEY = 'levelupClumpPatch'

/** isClumpPatch: `o` is a patch made by `splitClumps`. */
export function isClumpPatch(o: THREE.Object3D): boolean {
  return o.userData[PATCH_KEY] === true
}

/** patchesOf splits the points (`xyz`, 3 floats each) in halves along the longer side until none holds more than `most`. */
export function patchesOf(xyz: ArrayLike<number>, most = PATCH_CLUMPS): Uint32Array[] {
  const out: Uint32Array[] = []
  const split = (ids: Uint32Array): void => {
    if (ids.length <= most) {
      if (ids.length > 0) out.push(ids)
      return
    }
    const lo = [Infinity, Infinity, Infinity]
    const hi = [-Infinity, -Infinity, -Infinity]
    for (const i of ids) for (let a = 0; a < 3; a++) {
      const v = xyz[i * 3 + a]
      if (v < lo[a]) lo[a] = v
      if (v > hi[a]) hi[a] = v
    }
    let axis = 0
    for (let a = 1; a < 3; a++) if (hi[a] - lo[a] > hi[axis] - lo[axis]) axis = a
    ids.sort((p, q) => xyz[p * 3 + axis] - xyz[q * 3 + axis] || p - q)
    const half = ids.length >> 1
    split(ids.slice(0, half))
    split(ids.slice(half))
  }
  split(Uint32Array.from({ length: Math.floor(xyz.length / 3) }, (_, i) => i))
  return out
}

/** shell: a geometry of its own on `source`'s buffers, so each patch keeps its own vertex array. */
function shell(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setIndex(source.index)
  for (const [name, a] of Object.entries(source.attributes)) g.setAttribute(name, a)
  for (const { start, count, materialIndex } of source.groups) g.addGroup(start, count, materialIndex)
  if (source.boundingBox === null) source.computeBoundingBox()
  if (source.boundingSphere === null) source.computeBoundingSphere()
  g.boundingBox = source.boundingBox!.clone()
  g.boundingSphere = source.boundingSphere!.clone()
  return g
}

/**
 * splitClumps puts the patches of `mesh` in its place and returns them. The mesh is left as it is, and
 * returned alone, when it carries what a split would lose (children, a per-instance color, morph or
 * vertex attribute). One already small enough is marked and kept.
 */
export function splitClumps(mesh: THREE.InstancedMesh, most = PATCH_CLUMPS): THREE.InstancedMesh[] {
  const perInstance = Object.values(mesh.geometry.attributes).some((a) => (a as THREE.InstancedBufferAttribute).isInstancedBufferAttribute === true)
  if (mesh.children.length > 0 || mesh.instanceColor !== null || mesh.morphTexture !== null || perInstance || !mesh.parent) return [mesh]
  const from = mesh.instanceMatrix.array
  const xyz = new Float32Array(mesh.count * 3)
  for (let i = 0; i < mesh.count; i++) for (let a = 0; a < 3; a++) xyz[i * 3 + a] = from[i * 16 + 12 + a]
  const parts = patchesOf(xyz, most)
  const parent = mesh.parent
  const patches = parts.length < 2 ? [mesh] : parts.map((ids) => {
    const patch = new THREE.InstancedMesh(shell(mesh.geometry), mesh.material, ids.length)
    const to = patch.instanceMatrix.array
    ids.forEach((id, k) => { for (let e = 0; e < 16; e++) to[k * 16 + e] = from[id * 16 + e] })
    patch.name = mesh.name
    patch.position.copy(mesh.position)
    patch.quaternion.copy(mesh.quaternion)
    patch.scale.copy(mesh.scale)
    patch.matrix.copy(mesh.matrix)
    patch.matrixAutoUpdate = mesh.matrixAutoUpdate
    patch.layers.mask = mesh.layers.mask
    patch.renderOrder = mesh.renderOrder
    patch.visible = mesh.visible
    patch.castShadow = mesh.castShadow
    patch.receiveShadow = mesh.receiveShadow
    patch.customDepthMaterial = mesh.customDepthMaterial
    patch.userData = { ...mesh.userData }
    return patch
  })
  if (patches[0] !== mesh) {
    parent.remove(mesh)
    parent.add(...patches)
    mesh.dispose()
  }
  for (const p of patches) {
    p.userData[PATCH_KEY] = true
    p.computeBoundingBox()
    p.computeBoundingSphere()
  }
  return patches
}
