// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shellMerge3d.ts — SHELLS OVER THE MERGED BODY: the player shells' doubles on the merge's meshes.
 *
 * The energy shell (`bodyShell3d`), the events' and the health passes (`shieldEventShell3d`) and
 * the translocator shell (`translocatorShell3d`) each double every piece of a Spartan copy
 * (skinned and rigid, `shellSources3d`) with a per-player material, one draw per piece — the after-AO pass drew some 118 of them a frame
 * on Recharge (2026-12-12 census) while the Spartan merge (`spartanMerge3d`) drew the painted
 * armor itself in a few meshes. Here a second, parallel set per shell kind: one hidden double per
 * MERGED MESH (the merged mesh's geometry and skeleton, the set's own material — the merged
 * geometry's `armorUv` and row attributes are not active in the shell shaders, and three's
 * program parameters read neither, so the doubles share the material's linked program), carrying
 * `noOutline` and culled like the pieces (`refreshBody`).
 *
 * One tracker per avatar, built with the shell (`wearSpartan`, after `makeShell`), synced at the
 * END of `showBodyFx` (`avatar3d`): after `syncSpartanMerge`, so it reads the same frame's engaged
 * state, and `showShell` runs before and leaves the per-piece visibility it copies. Per frame, if
 * the copy's merge is not the one the doubles were built for (`syncSpartanCvw` releases it,
 * `syncSpartanMerge` builds and rebuilds it), the doubles are rebuilt for the new merge — the
 * doubles reference the merge's refcounted geometry, so the old ones go before the merge's release
 * disposes it; the sync is the same frame, before any render. While engaged, each merged set draws
 * at its per-piece set's visibility (each show function sets one boolean across a set, so
 * `meshes[0].visible` is the set's lit state) and the per-piece doubles of the pieces the merge
 * draws stand aside; the pieces the merge keeps (a cutout, a see-through decal) draw their own
 * doubles as ever — never both sets over one surface, never neither while the shell should show.
 * Otherwise the merged sets hide and the per-piece sets draw as the show functions left them.
 *
 * The per-piece sets keep their meshes (`buildSamples` caches indices into the energy set's, and
 * the samples stay valid across the switch); the merged doubles are a parallel structure the
 * tracker owns and releases with the shell.
 */
import * as THREE from 'three'

import { refreshBody } from './bodyCull3d'
import type { BodyShell } from './bodyShell3d'
import { shellSources } from './shellSources3d'
import type { SpartanMerge } from './spartanMerge3d'

/** One shell kind's per-piece set and its per-player material (the kinds share this shape). */
interface ShellSet {
  meshes: THREE.Mesh[]
  material: THREE.Material
}

/**
 * One avatar's tracker: the merged doubles per shell set, the merge they were built for, and the
 * per-piece doubles they replace.
 */
export interface ShellMergeDoubles {
  /** The copy's rig root (the doubles live under the merged meshes' parent). */
  root: THREE.Object3D
  /** The shell's sets (body, each event pass, health, fill, translocator), in draw order. */
  sets: readonly ShellSet[]
  /** The per-piece doubles' sources, in the sets' traversal order (index-aligned with every set's meshes; `shellSources3d`). */
  sources: THREE.Mesh[]
  /** The merge the doubles were built for; null: none built. */
  merge: SpartanMerge | null
  /** The merged meshes' pieces (rigid included): the per-piece doubles the merged ones replace. */
  replaced: Set<THREE.Object3D>
  /** The merged doubles per set, one per skinned merged mesh of `merge`; hidden until the sync shows them. */
  doubles: THREE.Mesh[][]
  /** Per set: its per-piece set is index-aligned with `sources` (a set another filter made is skipped). */
  mappable: boolean[]
}

/**
 * makeShellMergeDoubles: the tracker over `shell`'s sets under `root` (a Spartan copy), the
 * doubles built for `merge` (null: none; `syncShellMergeDoubles` builds them when a merge appears).
 * Hidden where built (CLAUDE.md, "Anything new that draws"): they share their set's material, whose
 * program the warm-up links with the per-piece sets.
 */
export function makeShellMergeDoubles(shell: BodyShell, root: THREE.Object3D, merge: SpartanMerge | null): ShellMergeDoubles {
  // The same sources the sets were made from (`shellSources3d`): index-aligned with every set's meshes.
  const sources = shellSources(root)
  const sets: ShellSet[] = [
    { meshes: shell.meshes, material: shell.material },
    // One set per event pass (`BODY_EVENTS`): several events draw at once.
    ...shell.event.passes.map((p) => ({ meshes: p.meshes, material: p.material })),
    { meshes: shell.health.meshes, material: shell.health.material },
    { meshes: shell.fill.meshes, material: shell.fill.material },
    { meshes: shell.transloc.meshes, material: shell.transloc.material },
  ]
  const tracker: ShellMergeDoubles = {
    root, sets, sources, merge: null, replaced: new Set(),
    doubles: sets.map(() => []),
    mappable: sets.map((s) => s.meshes.length === sources.length),
  }
  rebuildShellMergeDoubles(tracker, merge)
  return tracker
}

/**
 * rebuildShellMergeDoubles: the doubles for `merge` (null: none), the previous ones removed — the
 * merge's geometry is refcounted and `release` disposes it, so the old doubles go before that (the
 * sync runs in the same frame as the release or rebuild, before any render).
 */
export function rebuildShellMergeDoubles(tracker: ShellMergeDoubles, merge: SpartanMerge | null): void {
  for (const set of tracker.doubles) for (const m of set) m.removeFromParent()
  tracker.doubles = tracker.sets.map(() => [])
  tracker.merge = merge
  tracker.replaced.clear()
  if (!merge) return
  for (const p of merge.parts) tracker.replaced.add(p.mesh)
  for (let s = 0; s < tracker.sets.length; s++) {
    const material = tracker.sets[s].material
    for (const mesh of merge.meshes) {
      if (!(mesh instanceof THREE.SkinnedMesh)) continue
      const double = new THREE.SkinnedMesh(mesh.geometry, material)
      // The merged mesh's own transform (identity under the root): the double transforms it the same.
      double.position.copy(mesh.position)
      double.quaternion.copy(mesh.quaternion)
      double.scale.copy(mesh.scale)
      double.castShadow = false
      double.receiveShadow = false
      double.visible = false
      // The set's draw order (the events' and the fill's draw after the camo overlay).
      double.renderOrder = tracker.sets[s].meshes[0]?.renderOrder ?? 0
      double.userData.noOutline = true
      mesh.parent?.add(double)
      double.bind(mesh.skeleton, mesh.bindMatrix)
      tracker.doubles[s].push(double)
    }
  }
  // The doubles are culled like the pieces (`bodyCull3d`).
  refreshBody(tracker.root)
}

/**
 * applyShellMergeDoubles: while the merge draws merged, each set's merged doubles draw at the
 * set's lit state (read from the per-piece set, which `showShell` set this frame) and the
 * per-piece doubles of the pieces the merge draws stand aside; otherwise the merged doubles hide
 * and the per-piece sets draw as the show functions left them. A set the tracker cannot map to
 * its sources never shows its merged doubles (the per-piece set keeps drawing it).
 */
export function applyShellMergeDoubles(tracker: ShellMergeDoubles, engaged: boolean): void {
  for (let s = 0; s < tracker.sets.length; s++) {
    const doubles = tracker.doubles[s]
    if (!engaged || !tracker.mappable[s]) {
      for (const m of doubles) m.visible = false
      continue
    }
    const set = tracker.sets[s]
    const visible = set.meshes[0]?.visible ?? false
    for (const m of doubles) m.visible = visible
    for (let k = 0; k < set.meshes.length; k++) {
      if (tracker.replaced.has(tracker.sources[k])) set.meshes[k].visible = false
    }
  }
}

/** syncShellMergeDoubles: one frame's sync — rebuild for a changed merge, then follow its engaged state. */
export function syncShellMergeDoubles(tracker: ShellMergeDoubles, merge: SpartanMerge | null): void {
  if (merge !== tracker.merge) rebuildShellMergeDoubles(tracker, merge)
  applyShellMergeDoubles(tracker, merge !== null && merge.merged)
}

/** releaseShellMergeDoubles removes the doubles with the shell (the geometry belongs to the merge). */
export function releaseShellMergeDoubles(tracker: ShellMergeDoubles): void {
  for (const set of tracker.doubles) for (const m of set) m.removeFromParent()
  tracker.doubles = tracker.sets.map(() => [])
  tracker.merge = null
  tracker.replaced.clear()
  refreshBody(tracker.root)
}