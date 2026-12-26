// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * skinnedBounds3d.ts — A SKINNED MESH'S BOUNDING SPHERE, BOUND FOR EVERY POSE AT ONCE.
 *
 * three's SkinnedMesh.computeBoundingSphere walks every vertex through its bones (applyBoneTransform)
 * and caches the result: a sphere of whatever pose the mesh had the first time three sorted or culled
 * it, wrong for every later pose, and paid once per COPY although copies share their geometry. Every
 * weapon rig, first-person rig and depth-prepass copy paid it in the load's warm-up: 14.6 s in the
 * composer render and 11.2 s in the lens render of a Live Fire reopen (profile, 2026-12-21).
 *
 * Here the sphere is a bound that holds for every pose, from the rig alone:
 *
 * - For each bone j, `reach[j]` is the farthest a vertex that bone j moves (skin weight > 0) lies
 *   from j in j's own bind space (boneInverse_j x bindMatrix x v). Bones move rigidly, so a posed
 *   vertex's copy through j stays that far from j's posed origin.
 * - Bone j's origin lies within `L_j` of its chain's top bone t (the first ancestor whose parent is
 *   not a bone): the sum of the local translation lengths along the chain, which rotations do not
 *   change.
 * - A skinned vertex is a weighted mean (weights sum to 1) of its copies through its bones, so it lies
 *   in their convex hull, which lies in the ball of radius max_j(|p_t - c| + L_j + reach[j]) about any
 *   center c. The center is the first top bone's bind position in the mesh's frame.
 *
 * The proof assumes what a skeleton's pose does in this viewer outside a ragdoll: bones rotate, their
 * local translations keep their length, their scale is at most 1 (a hidden head scales down), and
 * the top bones keep their place in the mesh's frame. A ragdoll's bones translate freely
 * (`ragdollBake3d`), so a body is fitted around its posed pelvis every frame instead (`bodyCull3d`,
 * whose spheres are set and never computed here).
 *
 * `reach` is computed once per geometry and shared by its copies; a mesh's sphere costs one pass over
 * its bones. The sphere is pose independent, so three's cache of it is right for every later frame,
 * for culling and for SkinnedMesh.raycast's early-out alike.
 */
import * as THREE from 'three'

interface Reach {
  /** The bind matrix and first bone inverse it was computed with: a copy with others recomputes. */
  key: Float32Array
  reach: Float32Array
}

const REACH = new WeakMap<THREE.BufferGeometry, Reach>()

const V = new THREE.Vector3()
const P = new THREE.Vector3()

function keyOf(mesh: THREE.SkinnedMesh): Float32Array {
  const k = new Float32Array(32)
  k.set(mesh.bindMatrix.elements, 0)
  const inv = mesh.skeleton.boneInverses[0]
  if (inv) k.set(inv.elements, 16)
  return k
}

function sameKey(a: Float32Array, b: Float32Array): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** boneReach: per bone, the farthest vertex it moves, in its bind space (-1: it moves none). */
export function boneReach(mesh: THREE.SkinnedMesh): Float32Array {
  const geometry = mesh.geometry
  const key = keyOf(mesh)
  const cached = REACH.get(geometry)
  if (cached && sameKey(cached.key, key)) return cached.reach
  const bones = mesh.skeleton.bones.length
  const reach = new Float32Array(bones).fill(-1)
  const position = geometry.getAttribute('position')
  const index = geometry.getAttribute('skinIndex')
  const weight = geometry.getAttribute('skinWeight')
  const inverses = mesh.skeleton.boneInverses
  if (position && index && weight) {
    for (let i = 0; i < position.count; i++) {
      V.fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix)
      for (let k = 0; k < 4; k++) {
        if (weight.getComponent(i, k) <= 0) continue
        const j = index.getComponent(i, k)
        const inv = inverses[j]
        if (!inv || j >= bones) continue
        const d = P.copy(V).applyMatrix4(inv).length()
        if (d > reach[j]) reach[j] = d
      }
    }
  }
  REACH.set(geometry, { key, reach })
  return reach
}

const BIND = new THREE.Matrix4()
const INVERSE_BIND = new THREE.Matrix4()
const TOP = new THREE.Vector3()
const CENTER = new THREE.Vector3()

/** skinnedBound: the pose-independent bound of `mesh`, in its own frame, written into `target`. */
export function skinnedBound(mesh: THREE.SkinnedMesh, target = new THREE.Sphere()): THREE.Sphere {
  const reach = boneReach(mesh)
  const bones = mesh.skeleton.bones
  const inverses = mesh.skeleton.boneInverses
  const members = new Set<THREE.Object3D>(bones)
  // For attached skins three updates bindMatrixInverse to the inverse *current* world matrix.
  // A charm first measured on the rig would cache the camera offset in its local sphere.
  // Take the inverse of the original bind transform, leaving the live skinning matrix alone.
  INVERSE_BIND.copy(mesh.bindMatrix).invert()
  const bindOrigin = (j: number, out: THREE.Vector3): THREE.Vector3 =>
    out.set(0, 0, 0).applyMatrix4(BIND.copy(inverses[j]).invert()).applyMatrix4(INVERSE_BIND)
  let centered = false
  let radius = 0
  for (let j = 0; j < bones.length; j++) {
    if (reach[j] < 0) continue
    let chain = 0
    let top: THREE.Object3D = bones[j]
    while (top.parent && members.has(top.parent)) {
      chain += top.position.length()
      top = top.parent
    }
    const t = bones.indexOf(top as THREE.Bone)
    if (t < 0 || !inverses[t]) continue
    bindOrigin(t, TOP)
    if (!centered) {
      CENTER.copy(TOP)
      centered = true
    }
    radius = Math.max(radius, TOP.distanceTo(CENTER) + chain + reach[j])
  }
  target.center.copy(centered ? CENTER : CENTER.set(0, 0, 0))
  target.radius = centered ? radius : -1
  return target
}

let installed = false

/**
 * installSkinnedBounds makes three's SkinnedMesh.computeBoundingSphere the pose-independent bound
 * (`skinnedBound`), for every skinned mesh of the session. Once; idempotent.
 */
export function installSkinnedBounds(): void {
  if (installed) return
  installed = true
  THREE.SkinnedMesh.prototype.computeBoundingSphere = function (this: THREE.SkinnedMesh) {
    this.boundingSphere ??= new THREE.Sphere()
    skinnedBound(this, this.boundingSphere)
  }
}
