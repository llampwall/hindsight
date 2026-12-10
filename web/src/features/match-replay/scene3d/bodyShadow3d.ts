// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * bodyShadow3d.ts — A SPARTAN'S CAST SHADOW IN ONE DRAW, and a held weapon's in one more.
 *
 * The sun's shadow pass redraws every moving caster at each replay frame, one call per mesh: a
 * dressed Spartan is some thirty-five meshes (each armor piece its own skinned mesh, the
 * accessories rigid under their bones), eight players nearly three hundred calls (2026-11-28,
 * Streets: 283 skinned of the pass's 387). The pass writes depth alone: the pieces' materials do
 * not matter there, only their vertices, their skin and the face drawn. `buildBodyShadow`
 * concatenates the pieces that share a skeleton (and a shadow face) into ONE skinned mesh bound to
 * that skeleton, and takes `castShadow` from them; they keep drawing in the view as before.
 *
 * THE SAME DEPTH. three skins an attached mesh (r170, `SkinnedMesh` AttachedBindMode) to
 * Σ wᵢ · boneᵢ.matrixWorld · boneInverseᵢ · bindMatrix · p, the mesh's own transform cancelled by its
 * bind inverse: each skinned piece's vertices are written premultiplied by its bind matrix (the
 * merged mesh binds the identity), its skin indices and weights as they are. A rigid accessory
 * under bone b is world = b.matrixWorld · R · p (R its fixed transform under the bone): written as
 * boneInverse_b⁻¹ · R · p, skinned to b alone at weight 1. A held weapon (`buildRigidShadow`) is a
 * plain mesh in the weapon's frame, its parts at their fixed transforms.
 *
 * WHAT THE SHADOW FOLLOWS, at each shadow draw (`onBeforeShadow`, which three calls right before
 * the merged mesh's draw): a piece casts only when today's pass would have drawn it, its own and
 * its parents' `visible` up to the root, its layers against the view camera's (three tests a
 * caster's layers against the view camera: `afterAoLayer3d` moves the armor off layer 0 under camo,
 * where it cast no shadow), its material's `visible`. The whole body, or none, keeps the full index
 * (or an empty range); a mix rewrites the merged mesh's own index with the casting pieces first and
 * draws that prefix (an allocation on the first mix, rewrites only when the mix changes). A piece
 * whose material can no longer be merged (a cutout, a clipped or displaced material swapped in)
 * leaves the merge for good and casts on its own again (from the next shadow draw). The root's own
 * visibility (the body hidden in first person, a hidden corpse, a player absent) hides the merged
 * mesh with it: it is the root's child.
 *
 * Kept out of the merge, each with its own shadow draw as before: cutout materials (`alphaTest`:
 * three gives those a depth material carrying their map), multi-material meshes, clipped or
 * displaced materials, custom depth materials or shadow hooks, morph targets, partial draw ranges,
 * a detached bind, and a rigid mesh not under a bone of the merged skeleton. A piece's shadow face
 * (`shadowSideOf`) is read once, at the merge: nothing changes a copy's sides afterwards.
 *
 * The merged mesh sits on `SHADOW_PROXY_LAYER` (only the shadow pass sees it, `shadowSplit3d`),
 * casts no ray, carries `noOutline` (the energy shell and the event shells copy every other skinned
 * mesh of the body, the outline mask skips it) and is culled like the pieces (`bodyCull3d` fits the
 * body sphere on every skinned mesh of a registered body). Copies of the same outfit (the living
 * player and their corpses, two players in the same armor) share the merged arrays (one CPU copy,
 * reference counted); each mesh uploads its own buffers, released by `dispose`.
 *
 * THE OUTLINE MASK draws from the same merged mesh (`maskMergeOf`, `Outline3d.wear`): the mask
 * writes a flat color and a depth, no texture, so one merged draw covers what the pieces' draws
 * covered. For one mask render (`beginMask` .. `endMask`) the merged mesh is narrowed, with the
 * same index machinery as the shadow, to the pieces the mask would have drawn one by one (visible
 * up to the root, on the mask camera's layers, a visible material, not `noOutline`, no hook of
 * their own), takes the mask material and every layer, and keeps its range through its own
 * `onBeforeRender`; the pieces it draws are left out of the mask by the caller. The mask has its
 * own arrangement (`Arrangement`: a second geometry over the same vertex attributes, its own index
 * and bookkeeping), swapped onto the mesh for the mask render: the two passes' pieces differ (the
 * after-occlusion layer is the mask's, not the shadow's), and neither rewrites the other's index.
 */
import * as THREE from 'three'

import { drawKindOf } from './kindVariant3d'
import { DisposableMap, sharedResource } from './sharedResources3d'
import { SHADOW_PROXY_LAYER, shadowSideOf } from './shadowProxy3d'

/** The merged body mesh's name (the census, the console). */
export const BODY_SHADOW_NAME = 'body-shadow'
/** The merged weapon mesh's name. */
export const WEAPON_SHADOW_NAME = 'weapon-shadow'

export interface MergedShadow {
  /** The merged meshes, already children of the root they were built for. */
  meshes: THREE.Mesh[]
  /** The meshes whose shadow a merged mesh now carries. */
  merged: number
  /** Removes the merged meshes, releases their buffers and gives the pieces their shadow back. */
  dispose(): void
}

/**
 * The outline mask's draw of one merged mesh (`maskMergeOf`): for one mask render, the merged mesh
 * draws in the mask material the pieces the mask would have drawn one by one.
 */
export interface MaskMerge {
  /** The merged mesh. */
  readonly mesh: THREE.Mesh
  /**
   * The pieces the merged mesh draws in the mask draw begun (0: it draws nothing, not begun or it
   * cannot draw this time; every piece then takes the per-piece path).
   */
  readonly maskPieces: number
  /**
   * beginMask narrows the merged mesh to the pieces a mask render with camera `camera` would draw
   * and dresses it in `material`, for one render. True: this call began it (the caller ends it with
   * `endMask`); false: it was already begun, left as it is.
   */
  beginMask(material: THREE.Material, camera: THREE.Camera): boolean
  /** drawsPiece: mesh `o` is a piece the merged mesh draws in the mask draw begun. */
  drawsPiece(o: THREE.Object3D): boolean
  /** drawnPieces pushes the pieces drawn in the mask draw begun onto `out`. */
  drawnPieces(out: THREE.Object3D[]): THREE.Object3D[]
  /** endMask gives the merged mesh back its layers, material and draw range. */
  endMask(): void
}

/** One piece in a merged mesh: its range in the merged index. */
interface Part {
  mesh: THREE.Mesh
  geometry: THREE.BufferGeometry
  start: number
  count: number
  /** False once the piece left the merge (its material can no longer be merged). */
  merged: boolean
  /** The merged mesh drawing it, and its rank there. */
  owner: ShadowMesh
  rank: number
}

/** A piece found by the survey, before merging. */
interface Candidate {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>
  /** Its vertices into the merged mesh's frame. */
  matrix: THREE.Matrix4
  /** Rigid under a bone: that bone's rank in the skeleton; -1: skinned, its own skin. */
  bone: number
}

/** The merged arrays of a list of pieces, shared by every merged mesh of the same pieces. */
interface Merged {
  key: string
  position: Float32Array
  skinIndex: Uint16Array | null
  skinWeight: Float32Array | null
  index: Uint16Array | Uint32Array
  /** start, count of each piece in `index`, in the pieces' order. */
  ranges: Uint32Array
  refs: number
}

const MERGED = new Map<string, Merged>()
/** The merged shadow built for a root (`releaseMergedShadow`). */
const BY_ROOT = new WeakMap<THREE.Object3D, MergedShadow>()
/** One material per shadow face: never drawn in the view, its depth material is three's own. */
const MATERIALS = sharedResource(() => new DisposableMap<THREE.Side, THREE.MeshBasicMaterial>())
const IDENTITY = new THREE.Matrix4()
/**
 * The casters' depth materials by kind (`shareShadowDepth`, `drawKindOf`), the skinned body
 * shadows' among them. A plain mesh with no morphs has none: it keeps three's own.
 */
const DEPTH_BY_KIND = sharedResource(() => new DisposableMap<string, THREE.MeshDepthMaterial>())

/** The skinned body shadows' depth material (see its use: one shared instance, three's own settings). */
const SKINNED_DEPTH = (): THREE.MeshDepthMaterial => shadowDepthOfKind('skinned')

/** sharedDepth: `m` is one of the kinds' shared depth materials. */
function sharedDepth(m: THREE.Material): boolean {
  for (const d of DEPTH_BY_KIND().values()) if (d === m) return true
  return false
}

/** shadowDepthOfKind: the shared depth material of casters of kind `kind` (`drawKindOf`). */
export function shadowDepthOfKind(kind: string): THREE.MeshDepthMaterial {
  const byKind = DEPTH_BY_KIND()
  let m = byKind.get(kind)
  if (!m) {
    m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
    byKind.set(kind, m)
  }
  return m
}

/**
 * shareShadowDepth gives a shadow caster that is not a plain mesh (skinned, instanced, batched,
 * morphed) a depth material shared by its kind (three's own settings). three's shadow pass hands
 * every caster without one its single depth material, and re-resolves the program (getParameters
 * and the cache key) whenever consecutive casters differ in kind, as it did for the skinned bodies
 * (see SKINNED_DEPTH): every switch between the plain structure, the weapon shadows and the others.
 * The kind is `drawKindOf`'s (an instanced mesh's color and morph texture count), a batched mesh's
 * color texture excepted (one batched kind: it can appear after the assignment). Only a plain-depth
 * material (`plainDepth`): a cutout, clipped, displaced or wireframe one keeps three's per-material
 * clone. Anything else is left as is.
 */
export function shareShadowDepth(mesh: THREE.Mesh): void {
  if (!mesh.castShadow || mesh.customDepthMaterial !== undefined || !plainDepth(mesh.material)) return
  const kind = (mesh as unknown as { isBatchedMesh?: boolean }).isBatchedMesh ? 'batched' : drawKindOf(mesh)
  if (kind === 'mesh') return
  mesh.customDepthMaterial = shadowDepthOfKind(kind)
}
const NO_SHADOW_HOOK = THREE.Object3D.prototype.onBeforeShadow
const NO_RENDER_HOOK = THREE.Object3D.prototype.onBeforeRender
/** The merged mesh of a merged mesh or of a piece it holds (`maskMergeOf`). */
const MESH_OF = new WeakMap<THREE.Object3D, ShadowMesh>()
const PART_OF = new WeakMap<THREE.Object3D, Part>()

/** The merged arrays held now (tests). */
export function mergedShadowEntries(): number {
  return MERGED.size
}

/** maskMergeOf: the merged mesh `o` is, or the merged mesh holding piece `o`; null for any other object. */
export function maskMergeOf(o: THREE.Object3D): MaskMerge | null {
  return MESH_OF.get(o) ?? PART_OF.get(o)?.owner ?? null
}

function materialFor(side: THREE.Side): THREE.MeshBasicMaterial {
  const bySide = MATERIALS()
  let m = bySide.get(side)
  if (!m) {
    m = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, shadowSide: side })
    bySide.set(side, m)
  }
  return m
}

/**
 * plainDepth: the material's shadow is three's plain depth of the vertices (r170 `getDepthMaterial`
 * gives a material of its own to a cutout, a clipped or a displaced material).
 */
function plainDepth(material: THREE.Material | THREE.Material[]): material is THREE.Material {
  if (Array.isArray(material)) return false
  const m = material as THREE.Material & { wireframe?: boolean; displacementMap?: THREE.Texture | null; displacementScale?: number }
  if (material.alphaTest > 0 || m.wireframe) return false
  if (m.displacementMap && m.displacementScale !== 0) return false
  return !(material.clipShadows && material.clippingPlanes && material.clippingPlanes.length > 0)
}

/** mergeable: a shadow-casting mesh whose shadow a merged mesh can draw exactly. */
function mergeable(o: THREE.Object3D): o is THREE.Mesh<THREE.BufferGeometry, THREE.Material> {
  const mesh = o as THREE.Mesh
  if (!mesh.isMesh || !mesh.castShadow) return false
  if ((mesh as THREE.InstancedMesh).isInstancedMesh || (mesh as unknown as { isBatchedMesh?: boolean }).isBatchedMesh) return false
  if (mesh.name === BODY_SHADOW_NAME || mesh.name === WEAPON_SHADOW_NAME) return false
  // A kind's shared depth material (`shareShadowDepth`) is three's own depth: still mergeable.
  if (mesh.customDepthMaterial !== undefined && !sharedDepth(mesh.customDepthMaterial)) return false
  if (mesh.onBeforeShadow !== NO_SHADOW_HOOK) return false
  if (!plainDepth(mesh.material)) return false
  const g = mesh.geometry
  if (!g.getAttribute('position') || Object.keys(g.morphAttributes).length > 0) return false
  return g.drawRange.start === 0 && g.drawRange.count === Infinity
}

/** skinnable: a skinned piece whose skin can be copied (attached bind, four influences). */
function skinnable(mesh: THREE.SkinnedMesh): boolean {
  if (mesh.bindMode !== THREE.AttachedBindMode) return false
  const index = mesh.geometry.getAttribute('skinIndex')
  const weight = mesh.geometry.getAttribute('skinWeight')
  return !!index && !!weight && index.itemSize === 4 && weight.itemSize === 4
}

/** under: `o`'s transform in `top`'s frame (its local matrices from `top` down), null if `o` is not under `top`. */
function under(o: THREE.Object3D, top: THREE.Object3D, out: THREE.Matrix4): THREE.Matrix4 | null {
  out.identity()
  for (let p: THREE.Object3D | null = o; p !== top; p = p.parent) {
    if (!p) return null
    if (p.matrixAutoUpdate) p.updateMatrix()
    out.premultiply(p.matrix)
  }
  return out
}

/**
 * buildBodyShadow merges the shadow of Spartan copy `root` (its skinned pieces and the rigid
 * accessories under their bones): one skinned mesh per skeleton and shadow face, added under
 * `root`. A group of fewer than two pieces is left as it is.
 */
export function buildBodyShadow(root: THREE.Object3D): MergedShadow {
  // A merge already there gives its pieces back first: they are surveyed again.
  releaseMergedShadow(root)
  const skinned = new Map<THREE.Skeleton, THREE.SkinnedMesh<THREE.BufferGeometry, THREE.Material>[]>()
  const rigid: THREE.Mesh<THREE.BufferGeometry, THREE.Material>[] = []
  root.traverse((o) => {
    if (!mergeable(o)) return
    if (o instanceof THREE.SkinnedMesh) {
      if (!skinnable(o) || !o.skeleton) return
      const list = skinned.get(o.skeleton)
      if (list) list.push(o)
      else skinned.set(o.skeleton, [o])
    } else rigid.push(o)
  })
  // A bone's rank in its skeleton, the skeleton with the most pieces first.
  const boneOf = new Map<THREE.Object3D, { skeleton: THREE.Skeleton; rank: number }>()
  for (const [skeleton] of [...skinned].sort((a, b) => b[1].length - a[1].length)) {
    skeleton.bones.forEach((bone, rank) => {
      if (bone && !boneOf.has(bone)) boneOf.set(bone, { skeleton, rank })
    })
  }
  const groups = new Map<THREE.Skeleton, Map<THREE.Side, Candidate[]>>()
  const add = (skeleton: THREE.Skeleton, c: Candidate) => {
    let bySide = groups.get(skeleton)
    if (!bySide) groups.set(skeleton, (bySide = new Map()))
    const side = shadowSideOf(c.mesh.material)
    const list = bySide.get(side)
    if (list) list.push(c)
    else bySide.set(side, [c])
  }
  for (const [skeleton, list] of skinned) for (const mesh of list) add(skeleton, { mesh, matrix: mesh.bindMatrix.clone(), bone: -1 })
  const local = new THREE.Matrix4()
  for (const mesh of rigid) {
    let bone: THREE.Object3D | null = mesh.parent
    while (bone && bone !== root && !boneOf.has(bone)) bone = bone.parent
    const at = bone ? boneOf.get(bone) : undefined
    if (!bone || !at || !under(mesh, bone, local)) continue
    // world = bone · R · p = (bone · boneInverse) · (boneInverse⁻¹ · R) · p
    const matrix = at.skeleton.boneInverses[at.rank].clone().invert().multiply(local)
    add(at.skeleton, { mesh, matrix, bone: at.rank })
  }
  const shadows: ShadowMesh[] = []
  for (const [skeleton, bySide] of groups) {
    for (const [side, list] of bySide) {
      if (list.length < 2) continue
      shadows.push(new ShadowMesh(root, list, side, skeleton))
    }
  }
  return register(root, shadows)
}

/**
 * buildRigidShadow merges the shadow of rigid model `root` (a held weapon: plain meshes at fixed
 * transforms under it): one mesh per shadow face, added under `root`. Skinned meshes are left out.
 */
export function buildRigidShadow(root: THREE.Object3D): MergedShadow {
  releaseMergedShadow(root)
  const bySide = new Map<THREE.Side, Candidate[]>()
  root.traverse((o) => {
    if (!mergeable(o) || o instanceof THREE.SkinnedMesh) return
    const matrix = under(o, root, new THREE.Matrix4())
    if (!matrix) return
    const side = shadowSideOf(o.material)
    const list = bySide.get(side)
    const c = { mesh: o, matrix, bone: -1 }
    if (list) list.push(c)
    else bySide.set(side, [c])
  })
  const shadows: ShadowMesh[] = []
  for (const [side, list] of bySide) if (list.length >= 2) shadows.push(new ShadowMesh(root, list, side, null))
  return register(root, shadows)
}

/** releaseMergedShadow disposes the merged shadow built for `root`, if any. */
export function releaseMergedShadow(root: THREE.Object3D): void {
  BY_ROOT.get(root)?.dispose()
}

function register(root: THREE.Object3D, shadows: ShadowMesh[]): MergedShadow {
  let disposed = false
  const out: MergedShadow = {
    meshes: shadows.map((s) => s.mesh),
    merged: shadows.reduce((n, s) => n + s.parts.length, 0),
    dispose() {
      if (disposed) return
      disposed = true
      for (const s of shadows) s.dispose()
      if (BY_ROOT.get(root) === out) BY_ROOT.delete(root)
    },
  }
  BY_ROOT.set(root, out)
  return out
}

/** The key of a list of pieces: same geometries at the same transforms, same arrays. */
function keyOf(list: readonly Candidate[], side: THREE.Side, skinned: boolean): string {
  let key = `${skinned ? 's' : 'r'}|${side}`
  for (const c of list) key += `;${c.mesh.geometry.uuid}#${c.bone}#${c.matrix.elements.join(',')}`
  return key
}

/** mergeArrays writes the pieces' vertices (in the merged frame), skins and indexes into one set of arrays. */
function mergeArrays(key: string, list: readonly Candidate[], skinned: boolean): Merged {
  let vertices = 0
  let indexes = 0
  for (const c of list) {
    const g = c.mesh.geometry
    const n = g.getAttribute('position').count
    vertices += n
    indexes += g.index ? g.index.count : n
  }
  const position = new Float32Array(vertices * 3)
  const skinIndex = skinned ? new Uint16Array(vertices * 4) : null
  const skinWeight = skinned ? new Float32Array(vertices * 4) : null
  const index = vertices > 0xffff ? new Uint32Array(indexes) : new Uint16Array(indexes)
  const ranges = new Uint32Array(list.length * 2)
  const v = new THREE.Vector3()
  let base = 0
  let at = 0
  list.forEach((c, k) => {
    const g = c.mesh.geometry
    const pos = g.getAttribute('position')
    const n = pos.count
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(c.matrix)
      position[(base + i) * 3] = v.x
      position[(base + i) * 3 + 1] = v.y
      position[(base + i) * 3 + 2] = v.z
    }
    if (skinIndex && skinWeight) {
      const si = g.getAttribute('skinIndex')
      const sw = g.getAttribute('skinWeight')
      for (let i = 0; i < n; i++) {
        const o = (base + i) * 4
        if (c.bone >= 0) {
          skinIndex[o] = c.bone
          skinWeight[o] = 1
          continue
        }
        skinIndex[o] = si.getX(i)
        skinIndex[o + 1] = si.getY(i)
        skinIndex[o + 2] = si.getZ(i)
        skinIndex[o + 3] = si.getW(i)
        skinWeight[o] = sw.getX(i)
        skinWeight[o + 1] = sw.getY(i)
        skinWeight[o + 2] = sw.getZ(i)
        skinWeight[o + 3] = sw.getW(i)
      }
    }
    ranges[k * 2] = at
    if (g.index) {
      const src = g.index
      for (let i = 0; i < src.count; i++) index[at + i] = base + src.getX(i)
      at += src.count
    } else {
      for (let i = 0; i < n; i++) index[at + i] = base + i
      at += n
    }
    ranges[k * 2 + 1] = at - ranges[k * 2]
    base += n
  })
  return { key, position, skinIndex, skinWeight, index, ranges, refs: 0 }
}

/**
 * One pass's arrangement of a merged mesh's index: the pieces it draws first, drawn as a prefix.
 * The shadow and the outline mask each keep their own (their pieces differ: the after-occlusion
 * layer, a piece hidden for one pass), so neither rewrites the other's index from frame to frame.
 */
interface Arrangement {
  /** Its geometry: the vertex attributes are the merged mesh's own (shared), the index its own. */
  geometry: THREE.BufferGeometry
  index: THREE.BufferAttribute
  /** Each piece drawn at the pass's last draw (1) or not (0); 2: not read yet. */
  state: Uint8Array
  /** The draw range the pass draws: the whole index, a prefix of drawn pieces, or nothing. */
  drawCount: number
  /** The index holds the drawn pieces first (a mix), not the pieces' order. */
  reordered: boolean
}

function arrangement(geometry: THREE.BufferGeometry, index: THREE.BufferAttribute, pieces: number): Arrangement {
  return { geometry, index, state: new Uint8Array(pieces).fill(2), drawCount: Infinity, reordered: false }
}

/** A merged mesh and the pieces it draws for. */
class ShadowMesh implements MaskMerge {
  readonly mesh: THREE.Mesh
  readonly parts: Part[]
  private readonly root: THREE.Object3D
  private readonly merged: Merged
  /** The shadow's arrangement, on the mesh outside a mask draw. */
  private readonly shadow: Arrangement
  /** The outline mask's, made on the first mask draw, on the mesh during one. */
  private mask: Arrangement | null = null
  private disposed = false
  /** A mask draw is begun (`beginMask` .. `endMask`). */
  private maskBegun = false
  maskPieces = 0
  /** What the mask draw replaced, given back by `endMask`. */
  private maskLayers = 0
  private maskMaterial: THREE.Material | THREE.Material[] | null = null

  constructor(root: THREE.Object3D, list: readonly Candidate[], side: THREE.Side, skeleton: THREE.Skeleton | null) {
    this.root = root
    const key = keyOf(list, side, skeleton !== null)
    let merged = MERGED.get(key)
    if (!merged) {
      merged = mergeArrays(key, list, skeleton !== null)
      MERGED.set(key, merged)
    }
    merged.refs++
    this.merged = merged
    this.parts = list.map((c, k) => ({ mesh: c.mesh, geometry: c.mesh.geometry, start: merged.ranges[k * 2], count: merged.ranges[k * 2 + 1], merged: true, owner: this, rank: k }))
    // Its own attributes over the shared arrays: its own GPU buffers, released with its geometry.
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(merged.position, 3))
    if (merged.skinIndex && merged.skinWeight) {
      geometry.setAttribute('skinIndex', new THREE.BufferAttribute(merged.skinIndex, 4))
      geometry.setAttribute('skinWeight', new THREE.BufferAttribute(merged.skinWeight, 4))
    }
    const index = new THREE.BufferAttribute(merged.index, 1)
    geometry.setIndex(index)
    this.shadow = arrangement(geometry, index, list.length)
    const material = materialFor(side)
    let mesh: THREE.Mesh
    if (skeleton) {
      const s = new THREE.SkinnedMesh(geometry, material)
      // An explicit bind: without one, three would recompute the skeleton's inverses from its pose.
      s.bind(skeleton, IDENTITY)
      // Its own depth material for the shadow pass, shared by every skinned body shadow: three's
      // shadow pass hands one depth material to every caster, and a program is chosen per material,
      // so skinned and rigid casters alternating re-resolved its program (getParameters and the
      // cache key) at every switch, ~1% of the main thread on Streets (2026-11-28 profile). The
      // same material three would use (RGBA depth packing); safe as one shared instance because
      // only `plainDepth` pieces merge here (no alpha test, displacement or clipping, the cases
      // for which three makes a per-material clone).
      s.customDepthMaterial = SKINNED_DEPTH()
      mesh = s
      mesh.name = BODY_SHADOW_NAME
    } else {
      geometry.computeBoundingSphere()
      mesh = new THREE.Mesh(geometry, material)
      mesh.name = WEAPON_SHADOW_NAME
    }
    mesh.castShadow = true
    mesh.receiveShadow = false
    mesh.layers.set(SHADOW_PROXY_LAYER)
    mesh.userData.noOutline = true
    mesh.matrixAutoUpdate = false
    mesh.raycast = () => {}
    mesh.onBeforeShadow = (_renderer, _object, camera) => this.follow(camera)
    // Another camera that sees every layer draws nothing of it (the shadow draw sets its range
    // again), the outline mask's render excepted (`beginMask` put the mask's geometry and range on).
    mesh.onBeforeRender = () => {
      if (this.maskPieces === 0) geometry.setDrawRange(0, 0)
    }
    this.mesh = mesh
    for (const p of this.parts) {
      p.mesh.castShadow = false
      PART_OF.set(p.mesh, p)
    }
    MESH_OF.set(mesh, this)
    root.add(mesh)
  }

  /** follow sets the draw to the pieces that cast now, as seen by view camera `camera`'s layers. */
  private follow(camera: THREE.Camera): void {
    const parts = this.parts
    const shadow = this.shadow
    const state = shadow.state
    let casting = 0
    let changed = false
    for (let k = 0; k < parts.length; k++) {
      const on = this.casts(parts[k], camera) ? 1 : 0
      casting += on
      if (state[k] !== on) {
        state[k] = on
        changed = true
      }
    }
    if (changed) this.arrange(shadow, casting)
    shadow.geometry.setDrawRange(0, shadow.drawCount)
  }

  /** casts: piece `p` would cast in today's pass (visible up to the root, on the camera's layers, a visible material). */
  private casts(p: Part, camera: THREE.Camera): boolean {
    if (!p.merged) return false
    const mesh = p.mesh
    if (mesh.geometry !== p.geometry || !plainDepth(mesh.material)) {
      // Its material or geometry changed to one the merge cannot draw: it casts on its own again.
      p.merged = false
      mesh.castShadow = true
      return false
    }
    for (let o: THREE.Object3D | null = mesh; o !== this.root; o = o.parent) if (!o || !o.visible) return false
    return mesh.layers.test(camera.layers) && mesh.material.visible
  }

  /** arrange: arrangement `a`'s index and range for its `drawn` pieces (`a.state`). */
  private arrange(a: Arrangement, drawn: number): void {
    const parts = this.parts
    const shared = this.merged.index
    if (drawn === parts.length) {
      if (a.reordered) {
        ;(a.index.array as Uint16Array | Uint32Array).set(shared)
        a.index.needsUpdate = true
        a.reordered = false
      }
      a.drawCount = Infinity
      return
    }
    if (drawn === 0) {
      a.drawCount = 0
      return
    }
    // A mix: the drawn pieces first, in the arrangement's own copy of the index (made on its first mix).
    if (a.index.array === shared) a.index.array = shared.slice()
    const own = a.index.array as Uint16Array | Uint32Array
    let at = 0
    for (let k = 0; k < parts.length; k++) {
      if (a.state[k] !== 1) continue
      const p = parts[k]
      own.set(shared.subarray(p.start, p.start + p.count), at)
      at += p.count
    }
    a.index.needsUpdate = true
    a.reordered = true
    a.drawCount = at
  }

  /**
   * maskArrangement: the mask's arrangement, made on the first mask draw: a geometry holding the
   * shadow geometry's own attribute objects (three uploads each attribute once, whichever geometry
   * draws it) and its own index over the shared array (copied on its first mix).
   */
  private maskArrangement(): Arrangement {
    if (this.mask) return this.mask
    const source = this.shadow.geometry
    const geometry = new THREE.BufferGeometry()
    for (const name in source.attributes) geometry.setAttribute(name, source.attributes[name])
    const index = new THREE.BufferAttribute(this.merged.index, 1)
    geometry.setIndex(index)
    this.mask = arrangement(geometry, index, this.parts.length)
    return this.mask
  }

  beginMask(material: THREE.Material, camera: THREE.Camera): boolean {
    if (this.maskBegun) return false
    this.maskBegun = true
    this.maskPieces = 0
    const mesh = this.mesh
    // Not drawn this time (released, moved, hidden): every piece takes the per-piece path.
    if (this.disposed || mesh.parent !== this.root || !mesh.visible) return true
    const parts = this.parts
    const mask = this.maskArrangement()
    const state = mask.state
    let drawn = 0
    let changed = false
    for (let k = 0; k < parts.length; k++) {
      const on = this.masked(parts[k], camera) ? 1 : 0
      drawn += on
      if (state[k] !== on) {
        state[k] = on
        changed = true
      }
    }
    if (changed) this.arrange(mask, drawn)
    if (drawn === 0) return true
    // Culled as the shadow geometry is: a skinned mesh by its own sphere (`bodyCull3d`), a rigid
    // one by its geometry's, shared here. The bind lives on the mesh, not the geometry.
    const geometry = mask.geometry
    geometry.boundingSphere = this.shadow.geometry.boundingSphere
    geometry.boundingBox = this.shadow.geometry.boundingBox
    geometry.setDrawRange(0, mask.drawCount)
    this.maskLayers = mesh.layers.mask
    this.maskMaterial = mesh.material
    mesh.layers.enableAll()
    mesh.material = material
    mesh.geometry = geometry
    this.maskPieces = drawn
    return true
  }

  drawsPiece(o: THREE.Object3D): boolean {
    if (this.maskPieces === 0 || !this.mask) return false
    const p = PART_OF.get(o)
    return p !== undefined && p.owner === this && this.mask.state[p.rank] === 1
  }

  drawnPieces(out: THREE.Object3D[]): THREE.Object3D[] {
    if (this.maskPieces === 0 || !this.mask) return out
    for (let k = 0; k < this.parts.length; k++) if (this.mask.state[k] === 1) out.push(this.parts[k].mesh)
    return out
  }

  endMask(): void {
    if (!this.maskBegun) return
    this.maskBegun = false
    if (this.maskPieces === 0) return
    this.maskPieces = 0
    this.mesh.layers.mask = this.maskLayers
    this.mesh.material = this.maskMaterial as THREE.Material
    this.maskMaterial = null
    this.mesh.geometry = this.shadow.geometry
  }

  /**
   * masked: piece `p` would be drawn by today's per-piece mask render with camera `camera`: dressed
   * by `Outline3d.wear` (visible up to the root, not `noOutline`, a visible material) and drawn by
   * three (on the camera's layers), with nothing of its own that the merged draw would miss (its
   * own geometry, full range, no render hook).
   */
  private masked(p: Part, camera: THREE.Camera): boolean {
    const mesh = p.mesh
    const g = p.geometry
    if (mesh.geometry !== g || mesh.userData.noOutline || mesh.onBeforeRender !== NO_RENDER_HOOK) return false
    if (g.drawRange.start !== 0 || g.drawRange.count !== Infinity) return false
    for (let o: THREE.Object3D | null = mesh; o !== this.root; o = o.parent) if (!o || !o.visible) return false
    if (!mesh.layers.test(camera.layers)) return false
    const material = mesh.material
    if (!Array.isArray(material)) return material.visible
    for (let i = 0; i < material.length; i++) if (material[i].visible) return true
    return false
  }

  dispose(): void {
    this.endMask()
    this.disposed = true
    this.mesh.removeFromParent()
    // Both geometries at once: three frees the GPU buffers of a disposed geometry's attributes,
    // the shared ones included (r170 `onGeometryDispose`), so neither outlives the other in use.
    this.shadow.geometry.dispose()
    this.mask?.geometry.dispose()
    for (const p of this.parts) {
      if (p.merged) p.mesh.castShadow = true
      if (PART_OF.get(p.mesh) === p) PART_OF.delete(p.mesh)
    }
    MESH_OF.delete(this.mesh)
    if (--this.merged.refs <= 0) MERGED.delete(this.merged.key)
  }
}
