// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shellSources3d.ts — WHICH MESHES OF A SPARTAN COPY THE ENERGY SHELLS DOUBLE.
 *
 * The shells (bodyShell3d's energy shell, shieldEventShell3d's events' and health passes,
 * translocatorShell3d's carrier pass) double every piece of a dressed copy with a per-player
 * material: a skinned piece with a skinned double bound to the copy's skeleton, and a rigid
 * accessory (an attachment under its bone — a kneepad, a belt piece, a shoulder pad, hung by
 * `spartanArmor3d.dressSpartan`) with a plain-mesh double under the same parent, following its bone
 * exactly like the piece does. Before this the passes doubled `SkinnedMesh` only, so a rigid
 * accessory carried no shell whenever the merge did not draw it (`shellMerge3d`: off, fallen back,
 * or the piece kept on its own draw — a cutout, a see-through decal).
 *
 * One predicate here, used by every make and by `shellMerge3d`'s sources: the sets' meshes and the
 * tracker's sources stay index-aligned, and the merged doubles keep replacing the per-piece doubles
 * of exactly the pieces the merge draws. A mesh the shells skip carries `noOutline` (every pass's own
 * doubles, the merged shadow, the merge's meshes, the camo overlays): not a piece, and doubling a
 * double would draw the shell twice over one surface.
 */
import * as THREE from 'three'

/** isShellSource: `o` is a mesh of a copy the energy shells double (a piece, skinned or rigid). */
export function isShellSource(o: THREE.Object3D): o is THREE.Mesh {
  return o instanceof THREE.Mesh && !o.userData.noOutline
}

/** shellSources: `root`'s shell sources in traversal order, those `keep` accepts (the sets index-align with them). */
export function shellSources(root: THREE.Object3D, keep: (m: THREE.Mesh) => boolean = () => true): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  root.traverse((o) => {
    if (isShellSource(o) && keep(o)) out.push(o)
  })
  return out
}

/** A shell kind's doubles: `lit`, as its show function left the set; `aside`, by index, the doubles a merged one stands in for (`shellMerge3d`). */
export interface ShellPieces {
  meshes: THREE.Mesh[]
  lit?: boolean
  aside?: Uint8Array | null
}

/**
 * lightShell shows the set's doubles, or none; those set aside stay hidden. A set already so is not gone through: a player
 * has seven sets of some twenty doubles, dark nearly always, and each was written every picture.
 */
export function lightShell(set: ShellPieces, on: boolean, aside: Uint8Array | null = set.aside ?? null): void {
  if (set.lit === on && (set.aside ?? null) === aside) return
  set.lit = on
  set.aside = aside
  const meshes = set.meshes
  for (let k = 0; k < meshes.length; k++) meshes[k].visible = on && (aside === null || aside[k] === 0)
}

/**
 * shellDouble: a hidden `noOutline` double of piece `src` under `src`'s parent, with a shells'
 * per-player `material`: a skinned mesh bound to `src`'s skeleton for a skinned piece, a plain mesh
 * for a rigid accessory (under the same parent, it follows its bone like the piece does). The
 * source's transform and culling the double copies; the geometry belongs to the piece.
 */
export function shellDouble(src: THREE.Mesh, material: THREE.Material): THREE.Mesh {
  const skinned = src instanceof THREE.SkinnedMesh ? src : null
  const m: THREE.Mesh = skinned ? new THREE.SkinnedMesh(skinned.geometry, material) : new THREE.Mesh(src.geometry, material)
  m.position.copy(src.position)
  m.quaternion.copy(src.quaternion)
  m.scale.copy(src.scale)
  m.castShadow = false
  m.receiveShadow = false
  m.frustumCulled = src.frustumCulled
  m.visible = false
  m.userData.noOutline = true
  src.parent?.add(m)
  if (skinned) (m as THREE.SkinnedMesh).bind(skinned.skeleton, skinned.bindMatrix)
  return m
}