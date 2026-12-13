// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponMerge3d.ts — A PAINTED WEAPON IN ONE TO THREE DRAWS INSTEAD OF ONE PER PART.
 *
 * A painted weapon (a held copy, `avatar3d.showWeapon`; a pickup's pool copy, `pickups3d`) is some
 * seventeen rigid parts, each its own draw of the same paint program (`armorMaterial3d`), differing
 * only in its paint and its maps. `WeaponMerge.build` surveys a weapon instance's plain painted
 * parts (`plainPart`), places each part's maps in the session's texture arrays
 * (`textureArrayStore3d`), groups the parts whose maps share arrays and whose material state is the
 * same (`groupParts`), and draws each group as ONE mesh in the weapon root's frame (position,
 * normal, tangent when the parts have one, uv, and the part's row in the instance's paint table,
 * `paintTable3d`) with the merged paint material (`armorMerged3d`), given the light patches the
 * group's parts carry, read from their own program key and applied in the same order
 * (`materialGrafts3d`), then verified: the merged key after its base must equal the parts' after
 * theirs, or the group keeps its parts' draws (`keyMismatch`, both keys in `lastMismatch`). The
 * grafts' per-material values (`uLevelReflection`, the environment map) are part of the group's
 * signature and copied onto the merged material. The merged geometry is shared by every
 * instance with the same parts at the same transforms (reference counted); the table and the
 * materials are the instance's own. The machinery is `pieceMerge3d`'s, shared with the Spartan
 * body's merge (`spartanMerge3d`); this module is the weapon's survey, switch and stats.
 *
 * THE PARTS KEEP EVERYTHING BUT THE MAIN VIEW'S DRAW. While the merged meshes draw, each merged
 * part moves from layer 0 to `MERGED_PIECE_LAYER`, which the main camera never sees and the sun's
 * shadow and the outline mask see through `seeOccluded` (as layer 0): the parts' shadow (their
 * merged shadow mesh, `bodyShadow3d`, or their own) and their outline are drawn as before. The
 * merged meshes are on layer 0 (a hidden player's `PlayerHide` hides them with the player), cast
 * no shadow, take no ray and carry `noOutline`.
 *
 * LIVE FALLBACK. `update`, once per frame per drawn instance, without allocating, gives every part
 * its layer back and hides the merged meshes whenever the merged draw could differ from the parts'
 * (`drawable`): the switch is off, a part's material is not the one merged any more, changed (its
 * version), turned transparent (camo, a fade), alpha-tested or invisible, a part or a node up to the
 * root is hidden, a part's geometry changed, a part is not on exactly layer 0 (another pass moved
 * it), or an array the GPU refused. It merges again once the condition clears. When a part's
 * material version changes, and every `RECHECK_FRAMES` frames, `recheck` compares the parts' grafts
 * and per-material state with the merge's: a graft added since rebuilds the merged material's
 * grafts once (verified); anything else, or a rebuild that still differs, leaves the parts on their
 * own draws for good.
 *
 * LIVE STATE. The probe (`playerProbe3d.assignPlayerProbes`, written on the instance's painted
 * materials every frame — the environment map, its intensity, the level-reflection flag
 * `uLevelReflection`, the probe atlas's slot) and the opacity are mirrored from each group's first
 * part onto its merged material every frame it draws (`mirror`); the instance draws merged only
 * while all its parts carry the same values (`liveDrawableReason`, 'probe-mismatch'). The mirrored
 * state leaves those values out of what `recheck` compares (a uniform is no part of any program's
 * key), so a player crossing between a level probe's volume and a captured probe — the flag flipping
 * on every material at once — is no state the merge cannot follow (the same fix as the Spartan
 * body's, 9d0cd750; the compared graft values left `uLevelReflection` in, so the flip broke the
 * instances it touched, for good and silently).
 *
 * Kept on their own draws (`plainPart`): anything not a painted rigid mesh (energy fields,
 * holograms, outline hulls, decals, the merged shadow mesh), multi-material meshes, meshes with a
 * render hook, morphs, partial draw ranges, mirrored transforms, transparent, alpha-tested,
 * wireframe or clipped materials, materials with an AO, light, bump, displacement or alpha map, an
 * emissive map under a lit emissive, an object-space or second-channel normal map, vertex colors,
 * geometries without normals or uv, and a part whose map the store cannot place.
 *
 * On by default since 2026-11-28 (same-launch pixel compare on Streets: identical apart from HUD
 * label edges and launch speckle; about 70-100 draws saved). `window.__it3dWeaponMerge = false`
 * turns it off (nothing is built and nothing moves).
 * `window.__it3dWeaponMergeStats` publishes the instances, the merged ones, the draws saved, the
 * instances fallen back (and, per `fallbackReasons`, the first condition each of those falls on),
 * and the store's arrays and layers.
 */
import * as THREE from 'three'

import { levelReflectionOf, setLevelReflection } from './bakedLightShader'
import { BODY_SHADOW_NAME, WEAPON_SHADOW_NAME } from './bodyShadow3d'
import {
  PieceMerge, plainPaintedMesh, resetSharedStore, rigidPlacement, sharedStore, storeCounts, surveyPart, under,
  type MergeKind, type Part, type Standard,
} from './pieceMerge3d'
import { probeSlotOf, setProbeSlot } from './probeAtlas3d'
import type { TextureArrayStore } from './textureArrayStore3d'
import { CHARM_NAME } from './weaponCharm3d'

export { RECHECK_FRAMES, groupParts, materialSignature, mergeGeometry, mergedGeometries, type Part, type PartGroup } from './pieceMerge3d'

/** The merged mesh's name (the census, the console). */
export const WEAPON_MERGED_NAME = 'weapon-merged'

/** The store's counters and the instances', published on `window.__it3dWeaponMergeStats`. */
export interface WeaponMergeStats {
  /** Built instances (with at least one merged group). */
  instances: number
  /** Instances drawing merged now. */
  merged: number
  /** Draws the merged instances save in the main view (parts merged minus merged meshes). */
  drawsSaved: number
  /** Instances on their parts' draws now while the switch is on (a fallback condition holds). */
  fallbacks: number
  /** Per reason, how many of those instances fell back on it: the first condition that holds, in the
   *  order `pieceMerge3d` checks them ('broken', 'material-swapped', 'version-changed',
   *  'transparent' — camo —, 'alpha-test', 'material-hidden', 'geometry-swapped', 'layer-changed',
   *  'hidden', 'array-broken', 'probe-mismatch', 'unknown': none holds). Their sum is `fallbacks`. */
  fallbackReasons: Record<string, number>
  arrays: number
  layers: number
  /** Groups left on their parts' draws because the merged material could not carry their grafts. */
  keyMismatch: number
  /** The last such: the part's program key and the merged material's. */
  lastMismatch: { part: string; merged: string } | null
}

declare global {
  interface Window {
    /** false: painted weapons draw per part; unset or true: merged (`weaponMerge3d`). */
    __it3dWeaponMerge?: boolean
    __it3dWeaponMergeStats?: WeaponMergeStats
  }
}

/** weaponMergeOn: the switch (read every frame; it can be flipped live). */
export function weaponMergeOn(): boolean {
  return typeof window !== 'undefined' && window.__it3dWeaponMerge !== false
}

const stats: WeaponMergeStats = { instances: 0, merged: 0, drawsSaved: 0, fallbacks: 0, fallbackReasons: {}, arrays: 0, layers: 0, keyMismatch: 0, lastMismatch: null }

function publish(): void {
  const counts = storeCounts()
  stats.arrays = counts.arrays
  stats.layers = counts.layers
  if (typeof window !== 'undefined') window.__it3dWeaponMergeStats = stats
}

/** weaponMergeStats: the live counters (tests). */
export function weaponMergeStats(): Readonly<WeaponMergeStats> {
  return stats
}

const WEAPON_KIND: MergeKind = {
  name: WEAPON_MERGED_NAME,
  counters: stats,
  publish,
  count: (delta) => { stats.instances += delta },
  skeleton: null,
  // The probe and the opacity change live (`playerProbe3d`, camo): mirrored every frame it draws,
  // left out of the compared state (see the file's head).
  mirrored: true,
}

/**
 * plainPart: `o` is a painted rigid part the merged draw can draw exactly (see the file's head),
 * its geometry and material taken as they are; the maps' placement is checked by the survey.
 */
export function plainPart(o: THREE.Object3D): o is THREE.Mesh<THREE.BufferGeometry, Standard> {
  const mesh = o as THREE.Mesh & { isSkinnedMesh?: boolean }
  if (mesh.isMesh !== true || mesh.isSkinnedMesh) return false
  if (mesh.name === WEAPON_MERGED_NAME || mesh.name === WEAPON_SHADOW_NAME || mesh.name === BODY_SHADOW_NAME) return false
  return plainPaintedMesh(o)
}

/** underCharm: `o` hangs in a weapon charm (`CHARM_NAME`), which swings (`charmSwing3d`): a merge would draw it frozen at its rest. */
function underCharm(o: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let n: THREE.Object3D | null = o; n && n !== root; n = n.parent) if (n.name === CHARM_NAME) return true
  return false
}

/**
 * surveyParts: `root`'s plain painted parts whose maps all have a place in `arrays` (in traversal
 * order, each with its transform in `root`'s frame); the others are left out.
 */
export function surveyParts(root: THREE.Object3D, arrays: TextureArrayStore): Part[] {
  const out: Part[] = []
  root.traverse((o) => {
    if (o === root || !plainPart(o) || underCharm(o, root)) return
    const matrix = under(o, root, new THREE.Matrix4())
    if (!matrix || matrix.determinant() <= 0) return
    // Mirrored like the kind: the live values (the probe, the opacity) stay out of the signature
    // and the state `recheck` compares; `mirror` carries them onto the merged materials.
    const part = surveyPart(o, rigidPlacement(matrix), arrays, out.length, true)
    if (part) out.push(part)
  })
  return out
}

/** One weapon instance's merge (see the file's head). */
export class WeaponMerge extends PieceMerge {
  private constructor(root: THREE.Object3D, tag: unknown) {
    super(root, tag, surveyParts(root, sharedStore()), WEAPON_KIND)
  }

  /**
   * build merges the plain painted parts of weapon instance `root` (after its paint is applied).
   * Each merged material takes the grafts its group's parts carry, read from their program key
   * (`materialGrafts3d`); a group whose grafts cannot be matched keeps its parts' draws
   * (`keyMismatch` in the stats). An instance with nothing to merge is inert (no mesh).
   */
  static build(root: THREE.Object3D, tag: unknown = null): WeaponMerge {
    return new WeaponMerge(root, tag)
  }

  /**
   * liveDrawableReason: each group's parts carry the same probe, intensity, level-reflection flag
   * and opacity (the merged material mirrors the first's); no allocation. The same checks
   * `liveDrawable` runs, naming the first that fails.
   */
  protected override liveDrawableReason(): string | null {
    const draws = this.drawList()
    for (let d = 0; d < draws.length; d++) {
      const parts = draws[d].group.parts
      const first = parts[0].material
      for (let k = 1; k < parts.length; k++) {
        const m = parts[k].material
        if (m.envMap !== first.envMap || m.envMapIntensity !== first.envMapIntensity || m.opacity !== first.opacity || levelReflectionOf(m) !== levelReflectionOf(first)) return 'probe-mismatch'
      }
    }
    return null
  }

  /**
   * mirror gives each merged material its group's probe, intensity, level-reflection flag and
   * opacity (`assignPlayerProbe`'s recompile rule), every frame it draws — the same values the
   * Spartan body's merge mirrors (`spartanMerge3d`), so a probe flip on the instance's materials
   * (a player crossing between a level probe's volume and a captured probe) draws through.
   */
  protected override mirror(): void {
    const draws = this.drawList()
    for (let d = 0; d < draws.length; d++) {
      const src = draws[d].group.parts[0].material
      const dst = draws[d].mesh.material as THREE.MeshStandardMaterial
      if (dst.envMap !== src.envMap) {
        // Only the probe <-> no-probe toggle recompiles (`playerProbe3d.assignPlayerProbe`).
        if ((dst.envMap === null) !== (src.envMap === null)) dst.needsUpdate = true
        dst.envMap = src.envMap
      }
      dst.envMapIntensity = src.envMapIntensity
      // A uniform, no recompile: a level probe is not dimmed by the baked ratio (`playerProbe3d`).
      setLevelReflection(dst, levelReflectionOf(src) > 0.5)
      // The probe atlas's slot, a uniform too (`playerProbe3d`: the weapon on the level's reflection).
      setProbeSlot(dst, probeSlotOf(src).value)
      dst.opacity = src.opacity
    }
  }

  /** update merges or falls back for this frame; `on`: the switch. */
  override update(on: boolean = weaponMergeOn()): void {
    super.update(on)
  }
}

/**
 * CopyMerges: the merges of a pool's copies (`WeaponModelPool`), built on a copy's first frame with
 * the switch on, updated each frame it is placed, released with the pool.
 */
export class CopyMerges {
  private readonly merges = new Map<THREE.Object3D, WeaponMerge>()

  /** update: copy `copy`'s merge for this frame (built when the switch is on and it has none). */
  update(copy: THREE.Object3D): void {
    const on = weaponMergeOn()
    let merge = this.merges.get(copy)
    if (!merge) {
      if (!on) return
      merge = WeaponMerge.build(copy)
      this.merges.set(copy, merge)
    }
    merge.update(on)
  }

  /** of: copy `copy`'s merge, if built (tests). */
  of(copy: THREE.Object3D): WeaponMerge | undefined {
    return this.merges.get(copy)
  }

  release(copy: THREE.Object3D): void {
    this.merges.get(copy)?.release()
    this.merges.delete(copy)
  }

  releaseAll(): void {
    for (const m of this.merges.values()) m.release()
    this.merges.clear()
  }
}

/** resetWeaponMergeStore drops the shared arrays (tests; every merge must be released first). */
export function resetWeaponMergeStore(): void {
  resetSharedStore()
  publish()
}
