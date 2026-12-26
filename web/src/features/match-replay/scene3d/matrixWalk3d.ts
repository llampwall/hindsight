// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * matrixWalk3d.ts — THE SCENE'S WORLD MATRICES, brought up to date once per drawn frame.
 *
 * three's `updateMatrixWorld` descends into every child: `matrixWorldAutoUpdate = false` only stops
 * that object's own world matrix (three r16x), not its subtree's, so a frozen root (`freezeStatic`:
 * the map, a variant layer) was walked anyway, and so were hidden ones. The walk here skips both.
 */
import * as THREE from 'three'

import { isBare } from './bareBones3d'
import { posedOf } from './shownChildren3d'

/**
 * withMatricesOnce runs `draw` (the composer's passes: the scene, the outline mask, the occlusion
 * normals, each a `renderer.render` of the same scene at the same instant) with the scene's world
 * matrices brought up to date once, not once per pass: each render otherwise walks every moving
 * object again (players and their bones, props, effects; about 5.6 ms a frame on Empyrean).
 * Nothing in those passes moves an object (the outline stands keep their own frozen matrices).
 * The walk skips hidden and frozen subtrees (`updateVisibleMatrices`).
 */
export function withMatricesOnce(scene: THREE.Scene, draw: () => void, fast = true): void {
  const auto = scene.matrixWorldAutoUpdate
  if (auto) {
    if (fast) updateVisibleMatrices(scene, false)
    else scene.updateMatrixWorld()
  }
  scene.matrixWorldAutoUpdate = false
  // The draw's stamp: set only when the walk ran, so every matrix is current for the whole draw.
  const outer = stamp
  if (auto) stamp = ++stamps
  const updates = skinning.updates
  const skipped = skinning.skipped
  try {
    draw()
  } finally {
    scene.matrixWorldAutoUpdate = auto
    stamp = outer
    if (auto) {
      skinning.frames++
      skinning.lastUpdates = skinning.updates - updates
      skinning.lastSkipped = skinning.skipped - skipped
    }
  }
}

/** The stamps handed out so far. */
let stamps = 0
/** The current draw's stamp (`withMatricesOnce`), 0 outside one. */
let stamp = 0

/**
 * drawStamp: the stamp of the drawn frame in progress, 0 outside one (tests, the video export, a
 * probe, a warmup). Inside it the world matrices are current and nothing moves until it ends, so
 * work that depends only on them (a skeleton's bone matrices, the body spheres) is done once per
 * stamp, not once per `renderer.render`.
 */
export function drawStamp(): number {
  return stamp
}

/**
 * The skeleton updates (`Skeleton.update`): all of them, those the stamp spared, and the last drawn
 * frame's. Published on `window.__it3dSkinning` (read it live: `lastUpdates` per frame).
 */
export const skinning = { updates: 0, plain: 0, skipped: 0, frames: 0, lastUpdates: 0, lastSkipped: 0, rigBones: 0 }

/**
 * THE SKELETONS, UPDATED ONCE PER DRAWN FRAME. three r170 recomputes a skeleton's bone matrices and
 * re-uploads its bone texture once per `renderer.info.render.frame` (`WebGLObjects.update`), and
 * that counter goes up at every `renderer.render`: the shadow merge's nested render, the scene pass,
 * the outline mask, the auto exposure meter. Nothing moves between them, so inside a stamp a
 * skeleton already updated at that stamp is not updated again (its matrices and texture are those
 * of the same matrices). Outside a stamp, three's own behavior is untouched. A skeleton first met in
 * a later pass (culled from the earlier ones) is updated there, from the walk's current matrices.
 */
const UPDATED = Symbol('it3dSkeletonStamp')
/** three's own `Skeleton.update`, kept on the prototype so a reloaded module (dev) wraps it, not a wrapper. */
const ORIGINAL = Symbol.for('it3dSkeletonUpdate')
type Stamped = THREE.Skeleton & { [UPDATED]?: number }
const proto = THREE.Skeleton.prototype as THREE.Skeleton & { [ORIGINAL]?: () => void }
const threeUpdate = (proto[ORIGINAL] ??= proto.update)
proto.update = function (this: Stamped) {
  if (stamp !== 0) {
    if (this[UPDATED] === stamp) {
      skinning.skipped++
      return
    }
    this[UPDATED] = stamp
  }
  skinning.updates++
  if (skinPlain(this)) skinning.plain++
  else threeUpdate.call(this)
}

/** A skeleton's matrices side by side: its bones' own numbers, one hop away, and its inverses in one run of 12 a bone. */
interface PlainSkin { bones: readonly THREE.Bone[]; inverses: readonly THREE.Matrix4[]; worlds: ArrayLike<number>[]; inverse: Float64Array | null }
const PLAIN = Symbol('it3dPlainSkin')
/** plainOf: null inverses where one is not a plain placement (its last row not 0, 0, 0, 1): three's own arithmetic then. */
function plainOf(s: THREE.Skeleton): PlainSkin {
  const n = s.bones.length, inverse = new Float64Array(12 * n)
  let plain = s.boneInverses.length === n
  for (let i = 0; i < n && plain; i++) {
    const e = s.boneInverses[i].elements
    if (!s.bones[i] || e[3] !== 0 || e[7] !== 0 || e[11] !== 0 || e[15] !== 1) plain = false
    else for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) inverse[12 * i + 3 * c + r] = e[4 * c + r]
  }
  return { bones: s.bones, inverses: s.boneInverses, worlds: plain ? s.bones.map((b) => b.matrixWorld.elements) : [], inverse: plain ? inverse : null }
}

/**
 * skinPlain is three's `Skeleton.update` for placements, whose last row is 0, 0, 0, 1: the same sums in the same order
 * without the terms that are always 0, over arrays in a row in place of 240 small objects. Six tenths of the time in the
 * bench with a cold cache (scripts/bone-bench.mjs), the same numbers. False: this skeleton is three's to do.
 */
export function skinPlain(s: THREE.Skeleton): boolean {
  const kept = s as THREE.Skeleton & { [PLAIN]?: PlainSkin }
  let p = kept[PLAIN]
  if (p === undefined || p.bones !== s.bones || p.inverses !== s.boneInverses || p.bones.length !== s.bones.length) p = kept[PLAIN] = plainOf(s)
  const inv = p.inverse
  if (inv === null) return false
  const worlds = p.worlds, out = s.boneMatrices
  for (let i = 0, n = worlds.length, b = 0, o = 0; i < n; i++, b += 12, o += 16) {
    const e = worlds[i]
    const a0 = e[0], a1 = e[1], a2 = e[2], a4 = e[4], a5 = e[5], a6 = e[6], a8 = e[8], a9 = e[9], a10 = e[10]
    let x = inv[b], y = inv[b + 1], z = inv[b + 2]
    out[o] = a0 * x + a4 * y + a8 * z; out[o + 1] = a1 * x + a5 * y + a9 * z; out[o + 2] = a2 * x + a6 * y + a10 * z; out[o + 3] = 0
    x = inv[b + 3]; y = inv[b + 4]; z = inv[b + 5]
    out[o + 4] = a0 * x + a4 * y + a8 * z; out[o + 5] = a1 * x + a5 * y + a9 * z; out[o + 6] = a2 * x + a6 * y + a10 * z; out[o + 7] = 0
    x = inv[b + 6]; y = inv[b + 7]; z = inv[b + 8]
    out[o + 8] = a0 * x + a4 * y + a8 * z; out[o + 9] = a1 * x + a5 * y + a9 * z; out[o + 10] = a2 * x + a6 * y + a10 * z; out[o + 11] = 0
    x = inv[b + 9]; y = inv[b + 10]; z = inv[b + 11]
    out[o + 12] = a0 * x + a4 * y + a8 * z + e[12]; out[o + 13] = a1 * x + a5 * y + a9 * z + e[13]; out[o + 14] = a2 * x + a6 * y + a10 * z + e[14]; out[o + 15] = 1
  }
  if (s.boneTexture !== null) s.boneTexture.needsUpdate = true
  return true
}
if (typeof window !== 'undefined') (window as unknown as { __it3dSkinning?: typeof skinning }).__it3dSkinning = skinning

/**
 * updateVisibleMatrices is three's `updateMatrixWorld` that does not descend into a hidden object,
 * nor into a frozen one (`matrixWorldAutoUpdate` false) unless its parent moved (`force`): on
 * Empyrean 3540 of the 5929 objects three's walk visits are hidden (pools of Spartan copies and
 * their bones, cached weapon models). A hidden object's world matrix is only read once it shows,
 * and the walk of that frame brings it up to date first: its parent, auto updated, forces it.
 *
 * Two exceptions. The bones hidden only because nothing hangs from them (`bareBones3d`) are walked.
 * And a visible skinned mesh may be skinned by bones the walk did not reach (a bone under a hidden
 * node: the first-person rig's armor pieces come and go): those bones, and the chain of parents
 * above each up to the walk, are brought up to date after it (`reachBones`).
 */
export function updateVisibleMatrices(root: THREE.Object3D, force: boolean): void {
  walk++
  skeletons.clear()
  visit(root, force)
  for (const s of skeletons) reachBones(s)
}

/** The walk's number: an object visited by walk n carries it (`reached`). */
let walk = 0
const REACHED = Symbol.for('it3dWalkReached')
type Walked = THREE.Object3D & { [REACHED]?: number }
/** The skeletons of the visible skinned meshes the walk met. */
const skeletons = new Set<THREE.Skeleton>()

/**
 * THE RIGS ALREADY BROUGHT UP TO DATE THIS FRAME. `placeAvatars` refreshes each Spartan's rig
 * (`refreshSpartanMatrices`: `refreshBones` from its root) before the draw, and the walk
 * then recomputed the same bones, its group having been updated (which forces every child). A rig
 * refreshed since the last walk (`markRefreshed`), whose root has the same local pose and the same
 * parent world matrix as at the refresh, keeps its bones' world matrices: the walk passes through
 * them without recomputing. Anything else under the rig (a weapon on the grip, a skinned mesh, a
 * carried item, whose local place is set after the refresh) is visited as before, forced, so it is
 * recomputed from its bone's current matrix. A bone whose local pose changes after the refresh must
 * bring its own subtree up to date (`recoilArms` does: `bone.updateMatrixWorld(true)`).
 */
const RIG = Symbol.for('it3dRigRefreshed')
interface RigMark {
  walk: number
  position: THREE.Vector3
  quaternion: THREE.Quaternion
  scale: THREE.Vector3
  parentWorld: THREE.Matrix4
}
type Marked = THREE.Object3D & { [RIG]?: RigMark }

/** markRefreshed: the world matrices of `root` and its bones were just brought up to date (`refreshSpartanMatrices`). */
export function markRefreshed(root: THREE.Object3D): void {
  const o = root as Marked
  const m = (o[RIG] ??= { walk: -1, position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3(), parentWorld: new THREE.Matrix4() })
  m.walk = walk
  m.position.copy(o.position)
  m.quaternion.copy(o.quaternion)
  m.scale.copy(o.scale)
  if (o.parent) m.parentWorld.copy(o.parent.matrixWorld)
}

/**
 * refreshBones brings `o` and the bones chained under it (a bone's own bones, shown or not) up to date
 * from their local poses, `o`'s parent being current: exactly the nodes `passRig` keeps. What hangs
 * from them otherwise (the skinned pieces, the weapon in hand, the copies put away, a carried item) is
 * left to the draw's walk, which recomputes it anyway: three's `updateMatrixWorld(true)` did all of it
 * twice for what shows, and once for nothing for what does not. Code that reads such a thing between
 * the pose and the draw brings it up to date itself (`updateWorldMatrix(true, false)`).
 */
export function refreshBones(o: THREE.Object3D): void {
  if (o.matrixAutoUpdate) o.updateMatrix()
  if (o.matrixWorldAutoUpdate) {
    if (o.parent === null) o.matrixWorld.copy(o.matrix)
    else o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix)
  }
  o.matrixWorldNeedsUpdate = false
  const children = o.children
  for (let i = 0; i < children.length; i++) {
    const c = children[i]
    if ((c as THREE.Bone).isBone) refreshBones(c)
  }
}
/** refreshedNow: `o` is a rig root refreshed since the previous walk, nothing on its root or above it changed since. */
function refreshedNow(o: THREE.Object3D): boolean {
  const m = (o as Marked)[RIG]
  return m !== undefined && m.walk === walk - 1 && o.parent !== null && o.matrixWorldAutoUpdate
    && m.position.equals(o.position) && m.quaternion.equals(o.quaternion) && m.scale.equals(o.scale)
    && m.parentWorld.equals(o.parent.matrixWorld)
}

/** passRig: `o` (a refreshed rig's root or one of its bones) keeps its world matrix; its bones likewise, the rest is visited forced. */
function passRig(o: THREE.Object3D): void {
  ;(o as Walked)[REACHED] = walk
  o.matrixWorldNeedsUpdate = false
  const children = posedOf(o)
  for (let i = 0; i < children.length; i++) {
    const c = children[i]
    if (!c.it3dVisible && !isBare(c)) continue
    if ((c as THREE.Bone).isBone) {
      skinning.rigBones++
      passRig(c)
    } else visit(c, true)
  }
}

function visit(o: THREE.Object3D, force: boolean): void {
  if (force && refreshedNow(o)) {
    passRig(o)
    return
  }
  ;(o as Walked)[REACHED] = walk
  if (o.matrixAutoUpdate) o.updateMatrix()
  if (o.matrixWorldNeedsUpdate || force) {
    if (o.matrixWorldAutoUpdate) {
      if (o.parent === null) o.matrixWorld.copy(o.matrix)
      else o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix)
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) bindInverse(o as THREE.SkinnedMesh)
    }
    o.matrixWorldNeedsUpdate = false
    force = true
  }
  if ((o as THREE.SkinnedMesh).isSkinnedMesh) skeletons.add((o as THREE.SkinnedMesh).skeleton)
  const children = posedOf(o)
  for (let i = 0; i < children.length; i++) {
    const c = children[i]
    if ((c.it3dVisible || isBare(c)) && (c.matrixWorldAutoUpdate || force)) visit(c, force)
  }
}

/**
 * bindInverse is the rest of three's `SkinnedMesh.updateMatrixWorld` (r170): an attached skinned
 * mesh's bind inverse follows its world matrix. Without it the shader skins with the inverse of the
 * world matrix the mesh had at its last full walk, so the mesh is drawn moved by however far it has
 * moved since: the first-person rig, which follows the camera, left the view (2026-11-23).
 */
function bindInverse(m: THREE.SkinnedMesh): void {
  if (m.bindMode === THREE.AttachedBindMode) m.bindMatrixInverse.copy(m.matrixWorld).invert()
  else m.bindMatrixInverse.copy(m.bindMatrix).invert()
}

const chain: THREE.Object3D[] = []

/** reachBones brings up to date the skeleton's bones the walk did not reach, with their parents. */
function reachBones(s: THREE.Skeleton): void {
  for (const bone of s.bones) {
    if (!bone || (bone as Walked)[REACHED] === walk) continue
    chain.length = 0
    for (let o: THREE.Object3D | null = bone; o && (o as Walked)[REACHED] !== walk; o = o.parent) chain.push(o)
    for (let i = chain.length - 1; i >= 0; i--) {
      const o = chain[i]
      if (o.matrixAutoUpdate) o.updateMatrix()
      if (o.parent === null) o.matrixWorld.copy(o.matrix)
      else o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix)
      o.matrixWorldNeedsUpdate = false
      ;(o as Walked)[REACHED] = walk
    }
  }
}