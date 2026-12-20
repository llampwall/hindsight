// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * spartanMerge3d.ts — A SPARTAN'S PAINTED ARMOR IN A FEW DRAWS INSTEAD OF ONE PER PIECE.
 *
 * A dressed Spartan copy (`spartan3d.copySpartan`) draws some 40 to 52 pieces in the main scene
 * pass, each its own draw of the same paint program (`armorMaterial3d`), differing only in its paint
 * and its maps, all bound to ONE skeleton (`spartanArmor3d`). `SpartanMerge.build` surveys the
 * copy's plain painted pieces (`plainPiece`) and hands them to `pieceMerge3d`, which groups them by
 * the texture arrays their maps landed in and their material state, and draws each group as ONE
 * skinned mesh bound to the copy's skeleton with the identity bind, with the merged paint material
 * given the pieces' grafts (verified by the key parity check). The image is the pieces' own:
 *
 * - A skinned piece (attached bind, its own transform under the root the identity): its vertices
 *   premultiplied by its bind matrix B, its normals and tangents by B's linear part (three's
 *   skinning applies `bindMatrixInverse · Σ wᵢ boneᵢ · B` to them, the linear part, r170
 *   `skinnormal_vertex`), its skin as it is. The merged mesh's own transform is the root's, as the
 *   piece's: three cancels it the same way.
 * - A rigid accessory under bone b at fixed transform R (its marker instance, its offset and its
 *   mesh's own pose, `dressSpartan`): positions by boneInverse_b⁻¹ · R, skinned to b alone at weight
 *   1 (world b · R · p, as `bodyShadow3d` merges its shadow), tangents by the linear part of
 *   boneInverse_b⁻¹ · R (exactly the piece's), normals by lin(boneInverse_b⁻¹) · normalMatrix(R): the
 *   piece's normal direction as long as the bone's posed transform under the root is a similarity
 *   (uniform scale), which `liveDrawable` checks every frame. Its winding is the piece's when det(R)
 *   is positive (the survey keeps the others out).
 *
 * THE PIECES KEEP EVERYTHING BUT THE MAIN VIEW'S DRAW (`pieceMerge3d`): on `MERGED_PIECE_LAYER`
 * while merged, so the body's merged shadow (`bodyShadow3d`, which already casts them through
 * `seeOccluded`), its outline mask, its energy shells and every per-piece pass see them as before.
 * The merged meshes sit under the copy's root (first-person hiding, a hidden corpse, `PlayerHide`
 * hide them with the body), on layer 0, cast no shadow, receive as the pieces do, take no ray,
 * carry `noOutline` (the shells and the mask skip them) and are culled like the pieces: they are
 * skinned meshes of the registered body (`bodyCull3d.refreshBody`), fitted to its pelvis sphere.
 *
 * LIVE STATE. The probe (`playerProbe3d`, written on the pieces' materials every frame — the
 * environment map, its intensity and the level-reflection flag `uLevelReflection`) and the opacity
 * (`avatar3d.cloak`) are mirrored from each group's first piece onto its merged material every
 * frame it draws, the same probe, the same intensity, the same level-reflection flag, the same null
 * to non-null recompile; the group draws merged only while all its pieces carry the same values. Camo turns the pieces
 * transparent: the copy falls back to the pieces until it ends (and the after-occlusion walk has
 * put them back on layer 0). `liveDrawable` also falls back when a piece's transform under its bone
 * (or the root) changed since the merge, a skinned piece was bound again, or a rigid accessory's
 * bone (or one above it) carries a non-uniform scale.
 *
 * Kept on their own draws: what `pieceMerge3d.plainPaintedMesh` refuses (see-through, cutout,
 * multi-material, hooked, morphed pieces...), materials that are not the copy's own (a held weapon
 * under the hand bone, its merge), the shells, the merged shadow, skinned pieces on another skeleton
 * or with a detached bind or a transform of their own, rigid meshes not under a bone of the
 * skeleton, mirrored, or under a bone chain scaled unevenly at the merge, pieces whose maps the
 * store cannot place, groups of one.
 *
 * On by default since 2026-11-28 (same-launch pixel compare on Streets, third person, first person,
 * orbit and a camo pickup: identical apart from a few edge pixels and launch speckle; 7 Spartans in
 * 15 merged meshes, 218 draws saved). `window.__it3dSpartanMerge = false` turns it off (nothing is
 * built and nothing moves).
 * `window.__it3dSpartanMergeStats` publishes the copies built, the merged ones, the draws saved, the
 * copies fallen back (and, per `fallbackReasons`, the first condition each of those falls on), the
 * groups left out by the key parity check and the merged meshes.
 */
import * as THREE from 'three'

import { levelReflectionOf, setLevelReflection } from './bakedLightShader'
import { BODY_SHADOW_NAME, WEAPON_SHADOW_NAME } from './bodyShadow3d'
import { probeSlotOf, setProbeSlot } from './probeAtlas3d'
import {
  PieceMerge, plainPaintedMesh, sharedStore, surveyPart, under,
  type MergeKind, type Part, type Placement, type Standard,
} from './pieceMerge3d'
import type { TextureArrayStore } from './textureArrayStore3d'

/** The merged meshes' name (the census, the console). */
export const SPARTAN_MERGED_NAME = 'spartan-merged'

/** The body merges' counters, published on `window.__it3dSpartanMergeStats`. */
export interface SpartanMergeStats {
  /** Built copies (with at least one merged group). */
  copies: number
  /** Copies drawing merged now. */
  merged: number
  /** Draws the merged copies save in the main view (pieces merged minus merged meshes). */
  drawsSaved: number
  /** Copies on their pieces' draws now while the switch is on (a fallback condition holds). */
  fallbacks: number
  /** Per reason, how many of those copies fell back on it: the first condition that holds, in the
   *  order `pieceMerge3d` checks them ('broken', 'material-swapped', 'version-changed',
   *  'transparent' — camo —, 'alpha-test', 'material-hidden', 'geometry-swapped', 'layer-changed',
   *  'hidden', 'array-broken', 'probe-mismatch', 'pose-changed', 'non-uniform-scale', 'bind-changed';
   *  'unknown': none holds). Their sum is `fallbacks`. */
  fallbackReasons: Record<string, number>
  /** Groups left on their pieces' draws because the merged material could not carry their grafts. */
  keyMismatch: number
  /** The merged meshes of the built copies. */
  groups: number
  /** The last key mismatch: the piece's program key and the merged material's. */
  lastMismatch: { part: string; merged: string } | null
}

declare global {
  interface Window {
    /** false: dressed Spartans draw per piece; unset or true: their painted armor merged (`spartanMerge3d`). */
    __it3dSpartanMerge?: boolean
    __it3dSpartanMergeStats?: SpartanMergeStats
  }
}

/** spartanMergeOn: the switch (read every frame; it can be flipped live). */
export function spartanMergeOn(): boolean {
  return typeof window !== 'undefined' && window.__it3dSpartanMerge !== false
}

const stats: SpartanMergeStats = { copies: 0, merged: 0, drawsSaved: 0, fallbacks: 0, fallbackReasons: {}, keyMismatch: 0, groups: 0, lastMismatch: null }

function publish(): void {
  if (typeof window !== 'undefined') window.__it3dSpartanMergeStats = stats
}

/** spartanMergeStats: the live counters (tests). */
export function spartanMergeStats(): Readonly<SpartanMergeStats> {
  return stats
}

function kindFor(skeleton: THREE.Skeleton): MergeKind {
  return {
    name: SPARTAN_MERGED_NAME,
    counters: stats,
    publish,
    count: (delta, groups) => {
      stats.copies += delta
      stats.groups += delta * groups
    },
    skeleton,
    mirrored: true,
  }
}

/**
 * plainPiece: `o` is a painted piece of the copy the merged draw can draw exactly: a plain painted
 * mesh (`pieceMerge3d.plainPaintedMesh`) on one of the copy's own materials `own`, either skinned
 * on `skeleton` (attached bind, four influences) or rigid (its bone is checked by the survey).
 */
export function plainPiece(o: THREE.Object3D, skeleton: THREE.Skeleton, own: ReadonlySet<THREE.Material>): o is THREE.Mesh<THREE.BufferGeometry, Standard> {
  const mesh = o as THREE.Mesh
  if (mesh.isMesh !== true) return false
  if (mesh.name === SPARTAN_MERGED_NAME || mesh.name === BODY_SHADOW_NAME || mesh.name === WEAPON_SHADOW_NAME || mesh.userData.noOutline) return false
  if (!plainPaintedMesh(o) || !own.has(o.material)) return false
  if (o instanceof THREE.SkinnedMesh) {
    if (o.skeleton !== skeleton || o.bindMode !== THREE.AttachedBindMode) return false
    const index = o.geometry.getAttribute('skinIndex')
    const weight = o.geometry.getAttribute('skinWeight')
    if (!index || !weight || index.itemSize !== 4 || weight.itemSize !== 4) return false
  }
  return true
}

/** Where a surveyed piece hangs: the node its fixed transform is read under, and its bone (rigid). */
interface Hold {
  /** The root (a skinned piece) or the bone (a rigid accessory). */
  top: THREE.Object3D
  bone: THREE.Object3D | null
}

/** A survey: the parts (rows 0..n-1) and where each hangs. */
export interface BodySurvey {
  parts: Part[]
  holds: Map<THREE.Object3D, Hold>
}

const IDENTITY = new THREE.Matrix4()

/**
 * The relative spread of a bone's three scale factors still read as one factor. The clips' scale is
 * 1 up to float noise: Recharge 512155b9 at 640 s, the clavicles read 1.0000004700, 1.0000159106,
 * 1.0000157720, and an exact compare dropped that Spartan's merge (about 120 more draws: its pieces
 * and its shells' pieces) on about 40% of third-person frames. 1e-4 of the scale is 0.1 mm a meter
 * from the bone.
 */
export const UNIFORM_SCALE_TOLERANCE = 1e-4

/** uniformScale: `o`'s scale is one positive factor on its three axes (within `UNIFORM_SCALE_TOLERANCE` of it). */
export function uniformScale(o: THREE.Object3D): boolean {
  const s = o.scale
  const lo = Math.min(s.x, s.y, s.z)
  const hi = Math.max(s.x, s.y, s.z)
  return lo > 0 && hi - lo <= hi * UNIFORM_SCALE_TOLERANCE
}

/** uniformChain: every node from `bone` up to `root` (excluded) scales uniformly (their product is a similarity). */
function uniformChain(bone: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = bone; o && o !== root; o = o.parent) if (!uniformScale(o)) return false
  return true
}

/**
 * surveyPieces: copy `root`'s plain painted pieces (`plainPiece`) whose maps all have a place in
 * `arrays`, in traversal order, each placed in the skeleton's frame (see the file's head).
 */
export function surveyPieces(root: THREE.Object3D, skeleton: THREE.Skeleton, materials: readonly THREE.Material[], arrays: TextureArrayStore): BodySurvey {
  const own = new Set(materials)
  const rank = new Map<THREE.Object3D, number>()
  skeleton.bones.forEach((b, i) => {
    if (b && !rank.has(b)) rank.set(b, i)
  })
  const parts: Part[] = []
  const holds = new Map<THREE.Object3D, Hold>()
  const local = new THREE.Matrix4()
  root.traverse((o) => {
    if (o === root || !plainPiece(o, skeleton, own)) return
    let placement: Placement
    let hold: Hold
    if (o instanceof THREE.SkinnedMesh) {
      // Its own transform must be the merged mesh's (the root's): three's normals and the winding follow it.
      if (!under(o, root, local) || !local.equals(IDENTITY)) return
      const linear = new THREE.Matrix3().setFromMatrix4(o.bindMatrix)
      placement = { matrix: o.bindMatrix.clone(), normalMatrix: linear, tangentMatrix: linear.clone(), bone: -1 }
      hold = { top: root, bone: null }
    } else {
      let bone: THREE.Object3D | null = o.parent
      while (bone && bone !== root && !rank.has(bone)) bone = bone.parent
      const at = bone ? rank.get(bone) : undefined
      if (!bone || at === undefined || !under(o, bone, local) || local.determinant() <= 0) return
      // A bone chain scaled unevenly now (a rest scale: the clips write no scale) keeps the accessory on its own draw.
      if (!uniformChain(bone, root)) return
      // world = bone · R · p = (bone · boneInverse) · (boneInverse⁻¹ · R) · p
      const bind = skeleton.boneInverses[at].clone().invert()
      const matrix = bind.clone().multiply(local)
      const normalMatrix = new THREE.Matrix3().setFromMatrix4(bind).multiply(new THREE.Matrix3().getNormalMatrix(local))
      placement = { matrix, normalMatrix, tangentMatrix: new THREE.Matrix3().setFromMatrix4(matrix), bone: at }
      hold = { top: bone, bone }
    }
    const part = surveyPart(o, placement, arrays, parts.length, true)
    if (!part) return
    parts.push(part)
    holds.set(o, hold)
  })
  return { parts, holds }
}

/** Floats per snapshot node: position, quaternion, scale. */
const POSE = 10

function writePose(o: THREE.Object3D, out: Float64Array, at: number): void {
  const p = o.position
  const q = o.quaternion
  const s = o.scale
  out[at] = p.x
  out[at + 1] = p.y
  out[at + 2] = p.z
  out[at + 3] = q.x
  out[at + 4] = q.y
  out[at + 5] = q.z
  out[at + 6] = q.w
  out[at + 7] = s.x
  out[at + 8] = s.y
  out[at + 9] = s.z
}

function samePose(o: THREE.Object3D, saved: Float64Array, at: number): boolean {
  const p = o.position
  const q = o.quaternion
  const s = o.scale
  return p.x === saved[at] && p.y === saved[at + 1] && p.z === saved[at + 2]
    && q.x === saved[at + 3] && q.y === saved[at + 4] && q.z === saved[at + 5] && q.w === saved[at + 6]
    && s.x === saved[at + 7] && s.y === saved[at + 8] && s.z === saved[at + 9]
}

/** One Spartan copy's merge (see the file's head). */
export class SpartanMerge extends PieceMerge {
  readonly skeleton: THREE.Skeleton
  /** The nodes between each merged piece and where it hangs (the piece included), and their poses at the merge. */
  private readonly nodes: THREE.Object3D[] = []
  private readonly poses: Float64Array
  /** The nodes from each rigid piece's bone up to the root (excluded): uniform scale only. */
  private readonly scaled: THREE.Object3D[] = []
  /** The skinned pieces and their bind matrices at the merge. */
  private readonly skinned: THREE.SkinnedMesh[] = []
  private readonly binds: Float64Array

  private constructor(root: THREE.Object3D, skeleton: THREE.Skeleton, survey: BodySurvey) {
    super(root, null, survey.parts, kindFor(skeleton))
    this.skeleton = skeleton
    const nodes = new Set<THREE.Object3D>()
    const scaled = new Set<THREE.Object3D>()
    for (const p of this.parts) {
      const hold = survey.holds.get(p.mesh) as Hold
      for (let o: THREE.Object3D | null = p.mesh; o && o !== hold.top; o = o.parent) nodes.add(o)
      if (hold.bone) for (let o: THREE.Object3D | null = hold.bone; o && o !== root; o = o.parent) scaled.add(o)
      if (p.mesh instanceof THREE.SkinnedMesh) this.skinned.push(p.mesh)
    }
    this.nodes.push(...nodes)
    this.scaled.push(...scaled)
    this.poses = new Float64Array(this.nodes.length * POSE)
    this.nodes.forEach((o, k) => writePose(o, this.poses, k * POSE))
    this.binds = new Float64Array(this.skinned.length * 16)
    this.skinned.forEach((m, k) => this.binds.set(m.bindMatrix.elements, k * 16))
  }

  /**
   * build merges the plain painted pieces of Spartan copy `root` (skeleton `skeleton`, its own
   * materials `materials`, after they are grafted). A copy with nothing to merge is inert (no mesh).
   */
  static build(root: THREE.Object3D, skeleton: THREE.Skeleton, materials: readonly THREE.Material[]): SpartanMerge {
    return new SpartanMerge(root, skeleton, surveyPieces(root, skeleton, materials, sharedStore()))
  }

  /** update merges or falls back for this frame; `on`: the switch. */
  override update(on: boolean = spartanMergeOn()): void {
    super.update(on)
  }

  /**
   * liveDrawableReason: each group's pieces carry the same probe, intensity, level-reflection flag
   * and opacity (the merged material mirrors the first's); every piece hangs where it was merged; a skinned piece keeps its
   * skeleton and bind; a rigid piece's bone chain carries a uniform scale. No allocation. The same
   * checks `liveDrawable` runs, naming the first that fails.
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
    const nodes = this.nodes
    for (let k = 0; k < nodes.length; k++) if (!samePose(nodes[k], this.poses, k * POSE)) return 'pose-changed'
    const scaled = this.scaled
    for (let k = 0; k < scaled.length; k++) if (!uniformScale(scaled[k])) return 'non-uniform-scale'
    const skinned = this.skinned
    for (let k = 0; k < skinned.length; k++) {
      const m = skinned[k]
      if (m.skeleton !== this.skeleton || m.bindMode !== THREE.AttachedBindMode) return 'bind-changed'
      const e = m.bindMatrix.elements
      for (let i = 0; i < 16; i++) if (e[i] !== this.binds[k * 16 + i]) return 'bind-changed'
    }
    return null
  }

  /**
   * mirror gives each merged material its group's probe, intensity, level-reflection flag and
   * opacity (`assignPlayerProbe`'s recompile rule).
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
      // The probe atlas's slot, a uniform too (`playerProbe3d`: the armor on the level's reflection).
      setProbeSlot(dst, probeSlotOf(src).value)
      dst.opacity = src.opacity
    }
  }
}
