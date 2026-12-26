// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * playerHide3d.ts — THE PLAYERS THE MAIN CAMERA CANNOT SEE, LEFT OUT OF THE MAIN VIEW'S DRAWS ONLY.
 *
 * Most of the players inside the view frustum are fully behind map walls (75 to 79%, measured
 * live), and each costs 40 to 52 draws in the main scene pass. For the main view's renders alone
 * (`PlayerHide.draw` around them: the auto exposure meter, the composer), each hidden player's
 * meshes leave the layers the main camera draws: a mesh on layer 0 goes to `OCCLUDED_LAYER`, one on
 * the after-occlusion layer (`AFTER_AO_LAYER`) to `OCCLUDED_AFTER_AO_LAYER`, its other layers kept.
 * three skips a mesh whose layers miss the camera's and still walks its children, so the bones,
 * the skeletons and the world matrices are untouched; `visible` is never changed.
 *
 * The two passes that must still see a hidden player add the matching occluded layer to the
 * camera they test against (`seeOccluded`): the sun's shadow (`shadowSplit3d`, around every shadow
 * update: three and `bodyShadow3d`'s merged meshes test each caster against the view camera's
 * layers), and the team outline's mask (`outline3d.drawMask`: the X-ray outline is what keeps a
 * hidden player readable). Every other render of the scene (the top-down view, the minimap, the
 * video export, the probe captures, the warmup) runs outside `draw`, with every piece on its own
 * layers.
 *
 * Only meshes move (`Mesh`, `SkinnedMesh`; not an instanced or batched mesh, points, lines or
 * sprites): the lights, the particles' pools and the HTML tags are never taken off a layer. The
 * energy shell is a skinned mesh under the body: it is hidden with it. A piece is first settled on
 * the after-occlusion walk's layer (`settleAfterAo`), so the walk that runs inside the scene pass
 * finds nothing to judge on the occluded layers.
 *
 * `restore` gives each moved mesh its layers back, unless something else wrote its layers in
 * between (then that write stands). An object added under a player after `hide` was never moved
 * and is left alone; one removed is restored all the same. No allocation in steady state: the
 * moved meshes and their masks are kept in arrays reused from frame to frame.
 */
import * as THREE from 'three'

import { AFTER_AO_LAYER, settleAfterAo } from './afterAoLayer3d'
import { drawsOf, shownOf } from './shownChildren3d'

/** The layer a hidden player's layer-0 meshes go to (layers 3 to 8 are the exposure meter's). */
export const OCCLUDED_LAYER = 9
/** The layer a hidden player's after-occlusion meshes go to. */
export const OCCLUDED_AFTER_AO_LAYER = 10
/**
 * The layer of the pieces a merged mesh draws in the main view (`pieceMerge3d`: `weaponMerge3d`,
 * `spartanMerge3d`): the main camera
 * never sees it, the passes that must still see each piece (the shadow, the outline mask) see it
 * through `seeOccluded`, as a layer-0 piece. `PlayerHide` never moves a mesh that is only on it
 * (it is not one of the layers the main camera draws): the merged mesh, on layer 0, is hidden instead.
 */
export const MERGED_PIECE_LAYER = 12

const BASE_BIT = 1
const AFTER_AO_BIT = 1 << AFTER_AO_LAYER
const OCCLUDED_BIT = 1 << OCCLUDED_LAYER
const OCCLUDED_AFTER_AO_BIT = 1 << OCCLUDED_AFTER_AO_LAYER
const MERGED_PIECE_BIT = 1 << MERGED_PIECE_LAYER
const SEEN_BITS = BASE_BIT | AFTER_AO_BIT

/** occludedMask: the layer mask a hidden mesh on layer mask `mask` takes. */
export function occludedMask(mask: number): number {
  let out = mask & ~SEEN_BITS
  if (mask & BASE_BIT) out |= OCCLUDED_BIT
  if (mask & AFTER_AO_BIT) out |= OCCLUDED_AFTER_AO_BIT
  return out
}

/**
 * seeOccluded makes `layers` (a camera's, for one render; the caller restores its mask) see the
 * hidden meshes of the layers it sees: layer 0 brings `OCCLUDED_LAYER`, the after-occlusion layer
 * brings `OCCLUDED_AFTER_AO_LAYER`. Outside `PlayerHide.draw` nothing is on either. Layer 0 also
 * brings `MERGED_PIECE_LAYER` (the pieces a merged mesh draws in the main view; nothing is on it
 * while `window.__it3dWeaponMerge` and `window.__it3dSpartanMerge` are off).
 */
export function seeOccluded(layers: THREE.Layers): void {
  if (layers.mask & BASE_BIT) layers.mask |= OCCLUDED_BIT | MERGED_PIECE_BIT
  if (layers.mask & AFTER_AO_BIT) layers.mask |= OCCLUDED_AFTER_AO_BIT
}

type Hideable = THREE.Object3D & { isMesh?: boolean; isInstancedMesh?: boolean; isBatchedMesh?: boolean }

/** hideable: a body or weapon piece (a plain or skinned mesh), not a pool of effect instances. */
function hideable(o: Hideable): boolean {
  return o.isMesh === true && o.isInstancedMesh !== true && o.isBatchedMesh !== true
}

export class PlayerHide {
  /** The meshes `hide` moved, the masks they had and the masks it wrote, index for index. */
  private readonly objects: THREE.Object3D[] = []
  private readonly saved: number[] = []
  private readonly written: number[] = []

  /** The meshes moved by the hide in place (0: none). */
  get hidden(): number {
    return this.objects.length
  }

  /**
   * hide takes the visible meshes under each of `roots` (visible roots only, visible subtrees
   * only: three draws nothing under a hidden object) off the main camera's layers. A hide in
   * place is restored first: the new list replaces it.
   */
  hide(roots: readonly THREE.Object3D[]): void {
    if (this.objects.length > 0) this.restore()
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i]
      if (!root.visible) continue
      const all = drawsOf(root)
      if (all === null) this.visit(root as Hideable)
      else for (let k = 0; k < all.length; k++) this.take(all[k])
    }
  }

  /** restore gives every mesh moved by `hide` its layers back (a second call does nothing). */
  restore(): void {
    const objects = this.objects
    for (let i = 0; i < objects.length; i++) {
      const layers = objects[i].layers
      // Written since (the after-occlusion walk, a pass of its own): that write stands.
      if (layers.mask === this.written[i]) layers.mask = this.saved[i]
    }
    objects.length = 0
    this.saved.length = 0
    this.written.length = 0
  }

  /** draw runs `render` with `roots` hidden, and restores them after it, if it throws too. */
  draw(roots: readonly THREE.Object3D[], render: () => void): void {
    this.hide(roots)
    try {
      render()
    } finally {
      this.restore()
    }
  }

  private take(o: Hideable): void {
    if (!hideable(o)) return
    settleAfterAo(o)
    const mask = o.layers.mask
    if (mask & SEEN_BITS) {
      const next = occludedMask(mask)
      this.objects.push(o)
      this.saved.push(mask)
      this.written.push(next)
      o.layers.mask = next
    }
  }

  private visit(o: Hideable): void {
    this.take(o)
    const children = shownOf(o)
    for (let i = 0; i < children.length; i++) {
      const c = children[i]
      if (c.it3dVisible !== false) this.visit(c as Hideable)
    }
  }
}
