// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * spartan3d.ts — A PLAYER'S SPARTAN COPY: the game's skinned model (`WeaponModels.spartan`)
 * cloned with its skeleton, its driven bones (`pose3d`) bound to the source's game clips
 * (`clips3d.spartanClipsOf`, `clipSample3d.ClipRig`). Its materials are copies: in the team
 * tint for the default armor; dressed in the player's armor, painted with its coating
 * (`armorMaterial3d`), the others (decals) as is. The team reads from the team outline
 * (`outline3d`).
 *
 * The copy shares geometries and textures with the source (released by `WeaponModels.dispose`)
 * and, dressed in the player's armor, with the piece library (`armorLibrary3d`); it owns its
 * tinted materials and its skeletons, which `releaseSpartan` releases. Meshes bound to the
 * same skin, armor pieces included, share ONE skeleton: it is only recomputed once per frame.
 */
import * as THREE from 'three'
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js'

import type { CoatPaint } from './armorCoat3d'
import { ARMURE_NEUTRE, RUGOSITE_ARMURE_NEUTRE, armorMaterial } from './armorMaterial3d'
import type { Dress } from './armory3d'
import { hideBareBones } from './bareBones3d'
import { playerCvwFlags, setCvwFlags, type BakedLight } from './bakedLightShader'
import { cullBody, refreshBody, releaseBody } from './bodyCull3d'
import { buildBodyShadow, releaseMergedShadow } from './bodyShadow3d'
import { spartanClipsOf } from './clips3d'
import { graftHeroLights } from './heroLightShader3d'
import { ClipRig } from './clipSample3d'
import { rigSpartan, type SpartanRig } from './pose3d'
import { dressSpartan } from './spartanArmor3d'
import { SpartanMerge, spartanMergeOn } from './spartanMerge3d'
import { cloneMaterial } from './cloneMaterial3d'
import { guardLevelFog } from './lighting'
import { markProbeRecipient } from './playerProbe3d'

export interface SpartanCopy {
  source: THREE.Object3D
  rig: SpartanRig
  materials: THREE.Material[]
  skeletons: THREE.Skeleton[]
  /**
   * Its painted armor drawn merged (`spartanMerge3d`), built only while `window.__it3dSpartanMerge`
   * is on (undefined: not built yet; `syncSpartanMerge` builds it on the copy's next frame with the
   * switch on); released with the copy.
   */
  merge?: SpartanMerge
  /** The level's CVW team override (`BakedLight.cvwTeamOverride`), 0 without baked light. */
  cvwMode: number
  /** The CVW bits its materials carry now (`playerCvwFlags`). */
  cvwFlags: number
}

/**
 * copySpartan: a copy of `source`, dressed in the player's outfit `dress` (`spartanArmor3d`,
 * painted) when given, otherwise in the model's default armor tinted to team `tint`; null if
 * `source` doesn't have the Spartan's bones. `baked`: the map's baked light, grafted onto its
 * materials (it composes with the painted material's patch, `bakedLightShader.apply`).
 */
export function copySpartan(source: THREE.Object3D, tint: THREE.Color, dress: Dress | null = null, baked: BakedLight | null = null): SpartanCopy | null {
  const root = cloneSkinned(source)
  const skeletons = shareSkeletons(root)
  const dressed = dress !== null && skeletons.length === 1 && dressSpartan(root, skeletons[0], dress.outfit)
  if (dress && skeletons.length !== 1) console.warn('3D replay: the Spartan copy carries several skeletons, default armor')
  // A skinned mesh's bounding sphere dates from its rest pose: a body that falls or stretches out
  // grows past it. Its meshes are culled against a sphere around its pelvis instead, fitted every
  // render (`bodyCull3d`).
  cullBody(root)
  const rig = rigOf(root, source)
  if (!rig) {
    for (const s of skeletons) s.dispose()
    return null
  }
  const materials = dressed ? copyMaterials(root, (m) => paintMaterial(m, dress.coat.get(m))) : copyMaterials(root, (m) => tinted(m, tint))
  for (const m of materials) {
    markProbeRecipient(m, 'world')
    guardLevelFog(m)
  }
  if (baked) for (const m of materials) baked.apply(m)
  // A third-person player takes the level's CVW character light (bit 0, `playerCvwFlags`); under a
  // team override its team is not known yet (`syncSpartanCvw` sets it on its first frame).
  const cvwMode = baked?.cvwTeamOverride ?? 0
  const cvwFlags = baked ? playerCvwFlags(cvwMode, null) : 0
  for (const m of materials) setCvwFlags(m, cvwFlags)
  // A camera script's hero lights light Spartans only (`heroLightShader3d`); off, nothing changes.
  for (const m of materials) graftHeroLights(m)
  // The shadow pass draws the body in one skinned mesh instead of one per piece (`bodyShadow3d`),
  // built on the final materials (a cutout piece keeps its own shadow) and culled like the pieces.
  buildBodyShadow(root)
  // The main view draws the painted armor in a few merged skinned meshes (`spartanMerge3d`), built
  // on the final materials, culled like the pieces (`refreshBody` registers them). Switch off: nothing.
  const merge = spartanMergeOn() && skeletons.length === 1 ? SpartanMerge.build(root, skeletons[0], materials) : undefined
  refreshBody(root)
  // Last, on what hangs from the bones by now: the rest of the skeleton leaves the draw's walks.
  hideBareBones(root)
  return { source, rig, materials, skeletons, merge, cvwMode, cvwFlags }
}

/**
 * syncSpartanCvw: under the level's CVW team override, `copy`'s CVW bits for its team `ally` as the
 * page sees it (`playerCvwFlags`). A change drops the merged draw, built on the old bits
 * (`materialGrafts3d.graftValues`), for `syncSpartanMerge` to rebuild. No override: nothing changes.
 */
export function syncSpartanCvw(copy: SpartanCopy, ally: boolean | null): void {
  if (copy.cvwMode === 0) return
  const flags = playerCvwFlags(copy.cvwMode, ally)
  if (flags === copy.cvwFlags) return
  copy.cvwFlags = flags
  for (const m of copy.materials) setCvwFlags(m, flags)
  if (copy.merge) {
    copy.merge.release()
    copy.merge = undefined
  }
}

/**
 * syncSpartanMerge: copy `copy`'s merged draw for this frame (`spartanMerge3d`), once its probe,
 * camo and visibility are set. Built on the first frame the switch is on if the copy was made with
 * it off (on a frame its armor is not under camo: the survey leaves see-through pieces out), then
 * asked each frame whether it can draw (it falls back to the pieces otherwise). Switch off and
 * nothing built: nothing happens.
 *
 * A copy whose root chain is hidden draws nothing (a first-person player's body, `showWeapon`), so
 * its merge stays off and uncounted, like under camo: the after-occlusion walk skips a hidden
 * subtree, so the only writer that gives a piece its layer back after a see-through episode
 * (`afterAoLayer3d`'s undo) cannot run while it is hidden, and a merge asked each frame would fall
 * back on the stranded layer for as long as the copy is hidden. The walk undoes the stranding on
 * the frame the copy shows (it runs right before every draw), and the merge engages again on the
 * next frame.
 */
export function syncSpartanMerge(copy: SpartanCopy): void {
  const materials = copy.materials
  let cloaked = false
  for (let i = 0; i < materials.length; i++) if (cloakedBy.get(materials[i]) === true) { cloaked = true; break }
  const shown = shownChain(copy.rig.root)
  if (!copy.merge) {
    if (!spartanMergeOn() || copy.skeletons.length !== 1 || cloaked || !shown) return
    copy.merge = SpartanMerge.build(copy.rig.root, copy.skeletons[0], materials)
    refreshBody(copy.rig.root)
  }
  // Under camo the pieces draw (`activeCamo3d`: after the scene copy, in their own order); a hidden
  // copy draws neither its pieces nor its merged meshes.
  copy.merge.update(spartanMergeOn() && !cloaked && shown)
}

/** shownChain: `root` and every node above it is visible (the copy's draws would show). */
function shownChain(root: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = root; o; o = o.parent) if (!o.visible) return false
  return true
}

/**
 * A copy material's own blend state, read the first time it is asked (`ownBlendOf`, before any
 * cloak): an armor decal is a blended piece (glTF alphaMode BLEND with extras.decal, `mat_ab771bde`
 * on Streets d2d08aa2), transparent without depth writes, and stays so out of camo
 * (`avatar3d.cloak`).
 */
const ownBlend = new WeakMap<THREE.Material, { transparent: boolean; depthWrite: boolean; opacity: number }>()
export function ownBlendOf(m: THREE.Material): { transparent: boolean; depthWrite: boolean; opacity: number } {
  let own = ownBlend.get(m)
  if (!own) ownBlend.set(m, (own = { transparent: m.transparent, depthWrite: m.depthWrite, opacity: m.opacity }))
  return own
}
/** Whether `avatar3d.cloak` last left a material under camo (absent: never cloaked). */
export const cloakedBy = new WeakMap<THREE.Material, boolean>()

/** rigOf: `root`'s (a copy of `source`) driven bones, bound to the source's clips if it has any. */
export function rigOf(root: THREE.Object3D, source: THREE.Object3D): SpartanRig | null {
  const clips = spartanClipsOf(source)
  return rigSpartan(root, clips ? new ClipRig(root, clips) : null)
}

/** releaseSpartan removes the copy from the scene and releases its materials, skeletons, merged draw and merged shadow. */
export function releaseSpartan(copy: SpartanCopy): void {
  copy.merge?.release()
  releaseMergedShadow(copy.rig.root)
  releaseBody(copy.rig.root)
  copy.rig.root.removeFromParent()
  for (const m of copy.materials) m.dispose()
  for (const s of copy.skeletons) s.dispose()
}

/** The team tint's share in the default armor: the neutral gray dominates, the team shows through. */
const DEFAULT_ARMOR_TEAM_SHARE = 0.3

/**
 * tinted: a copy of `m` for the default armor (a player whose armor is not known): the
 * unpainted pieces' neutral gray, pulled toward `tint`, matte and metal-free — readable under
 * any light, with no dependence on the model's base color.
 */
function tinted(m: THREE.Material, tint: THREE.Color): THREE.Material {
  const c = cloneMaterial(m)
  if (c instanceof THREE.MeshStandardMaterial) {
    c.map = null
    c.color.setScalar(ARMURE_NEUTRE).lerp(tint, DEFAULT_ARMOR_TEAM_SHARE)
    c.roughness = RUGOSITE_ARMURE_NEUTRE
    c.metalness = 0
  }
  return c
}

/**
 * paintMaterial: a copy of `m` painted with `paint`; with no paint (a material the view does
 * not paint), a plain copy.
 */
function paintMaterial(m: THREE.Material, paint: CoatPaint | undefined): THREE.Material {
  if (!paint || !(m instanceof THREE.MeshStandardMaterial)) return cloneMaterial(m)
  return armorMaterial(m, paint)
}

/**
 * copyMaterials replaces each of `root`'s materials with its copy `copy` (one per source
 * material); returns the copies.
 */
function copyMaterials(root: THREE.Object3D, copy: (m: THREE.Material) => THREE.Material): THREE.Material[] {
  const copies = new Map<THREE.Material, THREE.Material>()
  const swap = (m: THREE.Material): THREE.Material => {
    let c = copies.get(m)
    if (!c) {
      c = copy(m)
      copies.set(m, c)
    }
    return c
  }
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    const mesh = o as THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material)
  })
  return [...copies.values()]
}

/**
 * shareSkeletons binds each of `root`'s skinned meshes to the first skeleton with the same
 * bones and the same bind matrices; returns the remaining skeletons (the ones the copy owns).
 */
function shareSkeletons(root: THREE.Object3D): THREE.Skeleton[] {
  const kept: THREE.Skeleton[] = []
  const dropped = new Set<THREE.Skeleton>()
  root.traverse((o) => {
    if (!(o instanceof THREE.SkinnedMesh)) return
    const own = o.skeleton
    if (kept.includes(own)) return
    const twin = kept.find((s) => sameSkin(own, s))
    if (!twin) {
      kept.push(own)
      return
    }
    dropped.add(own)
    o.bind(twin, o.bindMatrix)
  })
  for (const s of dropped) s.dispose()
  return kept
}

function sameSkin(a: THREE.Skeleton, b: THREE.Skeleton): boolean {
  if (a.bones.length !== b.bones.length) return false
  return a.bones.every((bone, i) => bone === b.bones[i] && a.boneInverses[i].equals(b.boneInverses[i]))
}
