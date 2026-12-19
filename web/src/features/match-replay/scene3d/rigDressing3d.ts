// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * rigDressing3d.ts — THE TRACKED PLAYER'S ARM PIECES ON THE FIRST-PERSON RIG.
 *
 * The rig carries its default arms; `RigDressing3d` replaces them with the player's own
 * pieces: the scenes (`ArmPieces3d`) are bound to the rig's bones (`attachPiece`) and placed on
 * its root, the default arms (arm material, read through `RigPaint3d`'s copies) are hidden.
 * The key (rig, player, manifest) avoids re-placing; a generation abandons a late load when the
 * player changes. Each rig keeps its pieces until the player changes.
 */
import * as THREE from 'three'
import type { LoadGate } from './loadGate3d'

import { ArmPieces3d, attachPiece, armPlan, type ArmIndex } from './armPieces3d'
import { isArmMaterial } from './firstPersonArms3d'
import { ownMaterialsUnder } from './fpDepth3d'
import { AWAITING_PAINT } from './rigPaint3d'
import type { SpartanArmory } from './armory3d'

/** What the dressing reads from `FirstPersonArms3d`. */
export interface SourceDressing {
  /** The arm piece catalog, fetched once. */
  pieceIndex: Promise<ArmIndex | null>
  loader: ArmPieces3d
  /** The view's abort signal: a load in progress is abandoned. */
  signal: AbortSignal
  armory(): SpartanArmory | null
  xuid(): string | null
  /** A placed material's source material (paint copies). */
  sourceMaterial(material: THREE.Material): THREE.Material
  /** The pieces are placed: the rig's paint must be redone. */
  invalidatePaint(file: string): void
  done?(file: string, root: THREE.Object3D): void
  gate?: LoadGate
}

/**
 * RigDressing3d: places the tracked player's arm pieces on the first-person rigs;
 * `changePlayer` abandons the load in progress, removes the placed pieces, and restores the
 * default arms.
 */
export class RigDressing3d {
  private readonly rigs = new Map<string, { key: string; loading: boolean; loaded: THREE.SkinnedMesh[]; hidden: THREE.Object3D[]; root?: THREE.Object3D; awaiting?: boolean }>()
  private generation = 0
  private readonly source: SourceDressing

  constructor(source: SourceDressing) {
    this.source = source
  }

  /** Is the dressing currently loading (a switch must wait)? */
  busy(file?: string): boolean { return file ? !!this.rigs.get(file)?.loading : [...this.rigs.values()].some((rig) => rig.loading) }

  /** The player changes (or the view is released): abandon the load in progress and remove the pieces. */
  changePlayer(): void {
    this.generation++
    for (const rig of this.rigs.values()) this.remove(rig)
    this.rigs.clear()
  }

  /**
   * refresh places the tracked player's pieces on rig `file`: nothing if the key (rig,
   * player, manifest) is already placed. The default arms hide before placement (same
   * materials).
   */
  refresh(file: string, root: THREE.Object3D): void {
    const xuid = this.source.xuid()
    const regions = xuid ? this.source.armory()?.regions(xuid) ?? null : null
    const key = `${file}|${xuid ?? ''}|${regions ? 'manifest' : 'default'}`
    const previous = this.rigs.get(file)
    if (key === previous?.key) return
    if (previous) this.remove(previous)
    const rig: { key: string; loading: boolean; loaded: THREE.SkinnedMesh[]; hidden: THREE.Object3D[]; root?: THREE.Object3D; awaiting?: boolean } = { key, loading: true, loaded: [], hidden: [] }
    this.rigs.set(file, rig)
    const generation = this.generation
    const loading = this.source.pieceIndex.then(async (index) => {
      if (!index || generation !== this.generation || this.rigs.get(file) !== rig) return
      const scenes = await Promise.all(armPlan(index, regions).map((piece) => this.source.loader.piece(piece.file)))
      if (generation !== this.generation || this.rigs.get(file) !== rig || this.source.signal.aborted) return
      const meshes: THREE.SkinnedMesh[] = []
      for (const scene of scenes) if (scene) meshes.push(...attachPiece(scene, root))
      if (!meshes.length) return
      // Placed HIDDEN, flagged for the paint (`AWAITING_PAINT`): shown in their raw materials, they
      // linked inside a draw while the paint computed. The rig's baked arms stay on until the
      // paint covering the pieces lands (`reveal`), then the two swap in one frame.
      for (const mesh of meshes) {
        mesh.visible = false
        mesh.userData[AWAITING_PAINT] = true
        root.add(mesh)
      }
      rig.loaded = meshes
      rig.root = root
      rig.awaiting = true
      // The pieces add materials the paint must cover.
      this.source.invalidatePaint(file)
    }).catch((error: unknown) => console.warn('3D replay: arm pieces unavailable', error))
      .finally(() => {
        if (generation === this.generation && this.rigs.get(file) === rig) {
          rig.loading = false
          this.source.done?.(file, root)
        }
      })
    void (this.source.gate?.track(loading) ?? loading)
  }

  /**
   * reveal: the rig `root`'s paint is on (`RigPaint3d` `landed`): its pieces waiting hidden show
   * and its default arms hide, in the same frame.
   */
  reveal(root: THREE.Object3D): void {
    for (const rig of this.rigs.values()) {
      if (rig.root !== root || !rig.awaiting) continue
      rig.awaiting = false
      this.hideBuiltInArms(root, rig.hidden)
      for (const mesh of rig.loaded) {
        delete mesh.userData[AWAITING_PAINT]
        mesh.visible = true
      }
    }
  }

  /** remove removes the placed pieces (their skeletons are released) and restores their default arms. */
  private remove(rig: { loaded: THREE.SkinnedMesh[]; hidden: THREE.Object3D[] }): void {
    for (const mesh of rig.loaded) {
      mesh.removeFromParent()
      mesh.skeleton.dispose()
    }
    for (const object of rig.hidden) object.visible = true
  }

  /** hideBuiltInArms hides the rig's default arm meshes (arm material). */
  private hideBuiltInArms(root: THREE.Object3D, hidden: THREE.Object3D[]): void {
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || !object.visible) return
      // A hand gadget hung on the rig (`HeldGadget`, painted with its own coat) is not an arm: hidden
      // here at the pieces' reveal, the camo module never drew in the hand (e67b8f52, 2026-12-18).
      if (ownMaterialsUnder(object)) return
      const materials = Array.isArray(object.material) ? object.material : [object.material]
      if (!materials.some((m) => isArmMaterial(this.source.sourceMaterial(m)))) return
      object.visible = false
      hidden.push(object)
    })
  }
}
