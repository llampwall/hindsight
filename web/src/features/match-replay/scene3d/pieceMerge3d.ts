// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * pieceMerge3d.ts — MANY PAINTED PIECES IN A FEW DRAWS: what a painted weapon's merge
 * (`weaponMerge3d`) and a Spartan body's (`spartanMerge3d`) share.
 *
 * A caller surveys its plain painted pieces (`Part`: the mesh, its vertices' transform into the
 * merged mesh's frame, its maps placed in the session's texture arrays, `textureArrayStore3d`) and
 * hands them to `PieceMerge`, which groups the pieces whose maps share arrays and whose material
 * state is the same (`groupParts`), and draws each group as ONE mesh (position, normal, tangent when
 * the pieces have one, uv, the piece's row in the merge's paint table, `paintTable3d`, and, for a
 * skinned merge, the skin) with the merged paint material (`armorMerged3d`), given the light
 * patches the group's pieces carry, read from their own program key and applied in the same order
 * (`materialGrafts3d`), then verified: the merged key after its base must equal the pieces' after
 * theirs, or the group keeps its pieces' draws (`keyMismatch`, both keys in `lastMismatch`). The
 * merged geometry is shared by every merge of the same pieces at the same transforms (reference
 * counted); the table and the materials are the merge's own.
 *
 * Two kinds of merged mesh (`MergeKind.skeleton`): a plain mesh in the root's frame (a weapon: its
 * parts at fixed transforms), or a skinned mesh bound to a skeleton with the identity bind (a
 * Spartan: each skinned piece's vertices premultiplied by its bind matrix, a rigid accessory's
 * skinned to its bone at weight 1, as `bodyShadow3d` merges the shadow). The vertices' normal and
 * tangent transforms are the caller's (`Part.normalMatrix`, `Part.tangentMatrix`), chosen so the
 * merged draw transforms them as three transforms the piece's.
 *
 * THE PIECES KEEP EVERYTHING BUT THE MAIN VIEW'S DRAW. While the merged meshes draw, each merged
 * piece moves from layer 0 to `MERGED_PIECE_LAYER`, which the main camera never sees and the sun's
 * shadow and the outline mask see through `seeOccluded` (as layer 0). The merged meshes are on
 * layer 0 (a hidden player's `PlayerHide` hides them with the player), cast no shadow, take no ray
 * and carry `noOutline`.
 *
 * LIVE FALLBACK. `update`, once per frame per drawn merge, without allocating, gives every piece
 * its layer back and hides the merged meshes whenever the merged draw could differ from the pieces'
 * (`drawable`, plus the caller's `liveDrawable`). Where the kind's counters carry `fallbackReasons`
 * (a Spartan's does), each counted fall also names the first condition that holds
 * (`fallbackReason`). When a piece's material version changes, and every
 * `RECHECK_FRAMES` frames, `recheck` compares the pieces' grafts and per-material state with the
 * merge's: a graft added since rebuilds the merged material's grafts once (verified); anything
 * else, or a rebuild that still differs, leaves the pieces on their own draws for good. A kind with
 * `mirrored` state (a Spartan: its probe — the environment map, its intensity, the level-
 * reflection flag — and the opacity change live, `playerProbe3d`, camo) leaves those values out of
 * the compared state, copies them onto the merged materials every frame it draws (`mirror`), and
 * only rechecks while the live checks pass (camo changes the state the recheck compares until it
 * ends).
 */
import * as THREE from 'three'

import { markPure } from './flatDraw3d'
import { ARMOR_PROGRAM_KEY, ARMOR_UV_ATTRIBUTE } from './armorMaterial3d'
import { MERGED_PROGRAM_KEY, ROW_ATTRIBUTE, disposeMergedMaterial, mergedArmorMaterial, type MergedArmorInput } from './armorMerged3d'
import { linkThenShow } from './compileReady3d'
import { mirrorProbeRecipient } from './playerProbe3d'
import { graftSuffix, graftValues, replayGrafts } from './materialGrafts3d'
import { PaintTable } from './paintTable3d'
import { MERGED_PIECE_LAYER } from './playerHide3d'
import { TextureArrayStore, type ArrayGroup } from './textureArrayStore3d'

/** The layer mask of a piece a merged mesh draws in the main view. */
export const MERGED_BIT = 1 << MERGED_PIECE_LAYER
export const NO_RENDER_HOOK = THREE.Object3D.prototype.onBeforeRender
export const NO_AFTER_HOOK = THREE.Object3D.prototype.onAfterRender
const IDENTITY = new THREE.Matrix4()

// ---------------------------------------------------------------------------------------------
// The session's texture arrays, shared by every kind of merge.

let store: TextureArrayStore | null = null
/** The live merges with at least one merged mesh, of every kind: the arrays live while one does. */
let users = 0

/** sharedStore: the session's texture arrays (made on first use). */
export function sharedStore(): TextureArrayStore {
  store ??= new TextureArrayStore()
  return store
}

/** storeCounts: the arrays and layers held now (the stats). */
export function storeCounts(): { arrays: number; layers: number } {
  return { arrays: store?.arrayCount ?? 0, layers: store?.layerCount ?? 0 }
}

/** resetSharedStore drops the shared arrays (tests; every merge must be released first). */
export function resetSharedStore(): void {
  store?.dispose()
  store = null
}

// ---------------------------------------------------------------------------------------------
// The painted material and its pieces.

/** The painted material's uniforms (`armorMaterial3d`, `userData.armorUniforms`). */
export interface ArmorUniforms {
  uArmorAsg: THREE.IUniform<THREE.Texture | null>
  uArmorMask0: THREE.IUniform<THREE.Texture | null>
  uArmorMask1: THREE.IUniform<THREE.Texture | null>
  uArmorGradients: THREE.IUniform<THREE.Texture>
  uArmorHas: THREE.IUniform<THREE.Vector4>
  uPaint: THREE.IUniform<Float32Array>
  uPaintGlobal: THREE.IUniform<THREE.Vector4>
  uPaintOffset: THREE.IUniform<THREE.Vector2>
}

export function armorUniformsOf(m: THREE.Material): ArmorUniforms | null {
  const u = m.userData?.armorUniforms as Partial<ArmorUniforms> | undefined
  if (!u || !u.uArmorAsg || !u.uArmorMask0 || !u.uArmorMask1 || !u.uArmorGradients) return null
  if (!(u.uArmorHas?.value instanceof THREE.Vector4) || !(u.uPaint?.value instanceof Float32Array)) return null
  if (!(u.uPaintGlobal?.value instanceof THREE.Vector4) || !(u.uPaintOffset?.value instanceof THREE.Vector2)) return null
  return u as ArmorUniforms
}

/** A stable small id per object, for signatures. */
const IDS = new WeakMap<object, number>()
let nextId = 1
function idOf(o: object | null | undefined): number {
  if (!o) return 0
  let id = IDS.get(o)
  if (id === undefined) {
    id = nextId++
    IDS.set(o, id)
  }
  return id
}

export type Standard = THREE.MeshStandardMaterial & { alphaHash?: boolean }

/** under: `o`'s transform in `top`'s frame, null when `o` is not under `top`. */
export function under(o: THREE.Object3D, top: THREE.Object3D, out: THREE.Matrix4): THREE.Matrix4 | null {
  out.identity()
  for (let p: THREE.Object3D | null = o; p !== top; p = p.parent) {
    if (!p) return null
    if (p.matrixAutoUpdate) p.updateMatrix()
    out.premultiply(p.matrix)
  }
  return out
}

/**
 * plainPaintedMesh: mesh `o` (any kind but instanced or batched) draws one painted material the
 * merged draw can draw exactly, and a geometry it can take (see the callers' heads); its maps'
 * placement is checked by the survey.
 */
export function plainPaintedMesh(o: THREE.Object3D): o is THREE.Mesh<THREE.BufferGeometry, Standard> {
  const mesh = o as THREE.Mesh & { isInstancedMesh?: boolean; isBatchedMesh?: boolean }
  if (mesh.isMesh !== true || mesh.isInstancedMesh || mesh.isBatchedMesh) return false
  if (mesh.onBeforeRender !== NO_RENDER_HOOK || mesh.onAfterRender !== NO_AFTER_HOOK) return false
  if (mesh.userData.pickupOutlineHull) return false
  const material = mesh.material
  if (Array.isArray(material) || !(material instanceof THREE.MeshStandardMaterial) || material.type !== 'MeshStandardMaterial') return false
  if (!armorUniformsOf(material)) return false
  const m = material as Standard
  if (m.transparent || m.alphaTest > 0 || m.alphaHash || m.wireframe || !m.visible || m.vertexColors) return false
  if (m.clippingPlanes && m.clippingPlanes.length > 0) return false
  if (m.aoMap || m.lightMap || m.bumpMap || m.displacementMap || m.alphaMap) return false
  if (m.emissiveMap && (m.emissiveIntensity !== 0 && (m.emissive.r !== 0 || m.emissive.g !== 0 || m.emissive.b !== 0))) return false
  if (m.normalMap && (m.normalMapType !== THREE.TangentSpaceNormalMap || m.normalMap.channel !== 0)) return false
  const g = mesh.geometry
  // Geometry groups only split a multi-material draw (refused above): a single material draws the whole range.
  if (!g || Object.keys(g.morphAttributes).length > 0) return false
  if (g.drawRange.start !== 0 || g.drawRange.count !== Infinity) return false
  const pos = g.getAttribute('position')
  const nrm = g.getAttribute('normal')
  const uv = g.getAttribute('uv')
  if (!pos || pos.itemSize !== 3 || !nrm || nrm.itemSize !== 3 || !uv || uv.itemSize !== 2) return false
  if (g.getAttribute(ARMOR_UV_ATTRIBUTE) !== uv) return false
  const tangent = g.getAttribute('tangent')
  if (tangent && tangent.itemSize !== 4) return false
  return true
}

/**
 * materialSignature: everything of a part's material and mesh that its draw depends on besides the
 * paint and the maps' layers (which the table carries); two parts with the same signature draw
 * alike from one merged material. The program key (its grafts) is in it unless `withKey` is false,
 * and so are the values the grafts keep per material (`materialGrafts3d.graftValues`:
 * `uLevelReflection`, the environment map and its intensity) and the normal map's transform (the
 * merged draw carries one). `mirrored`: the values a mirrored merge copies live (the environment
 * map, its intensity, the level-reflection flag `uLevelReflection`, the opacity) are left out —
 * `mirror` carries them every frame it draws and a uniform is no part of any program's key, so a
 * piece's flag flipping with its probe (`assignPlayerProbe` writes the carried reflection's level
 * every frame; a player crossing between a level probe's volume and a captured probe flips it) is
 * no state the merge cannot follow.
 */
export function materialSignature(mesh: THREE.Mesh<THREE.BufferGeometry, Standard>, withKey = true, mirrored = false): string {
  const m = mesh.material
  const u = armorUniformsOf(m) as ArmorUniforms
  const n = m.normalMap
  if (n?.matrixAutoUpdate) n.updateMatrix()
  return [
    withKey ? m.customProgramCacheKey() : '', mirrored ? '~' : graftValues(m), m.side, m.shadowSide, m.flatShading, m.fog, mirrored ? '~' : m.opacity, m.blending,
    m.blendSrc, m.blendDst, m.blendEquation, m.blendSrcAlpha, m.blendDstAlpha, m.blendEquationAlpha,
    m.depthFunc, m.depthTest, m.depthWrite, m.colorWrite, m.stencilWrite, m.stencilWriteMask, m.stencilFunc,
    m.stencilRef, m.stencilFuncMask, m.stencilFail, m.stencilZFail, m.stencilZPass,
    m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits, m.dithering, m.toneMapped, m.premultipliedAlpha,
    m.alphaToCoverage, m.forceSinglePass, m.precision, m.emissive.r, m.emissive.g, m.emissive.b, m.emissiveIntensity,
    idOf(m.emissiveMap), mirrored ? '~' : idOf(m.envMap), mirrored ? '~' : m.envMapIntensity, m.envMapRotation.x, m.envMapRotation.y, m.envMapRotation.z, m.envMapRotation.order,
    JSON.stringify(m.defines ?? {}), idOf(u.uArmorGradients),
    n ? `n${n.matrix.elements.join(',')}` : '-',
    mesh.receiveShadow, mesh.renderOrder, mesh.geometry.getAttribute('tangent') ? 't' : '-',
  ].join('|')
}

/** A merged part: its mesh, what it was merged with, its row. */
export interface Part {
  mesh: THREE.Mesh<THREE.BufferGeometry, Standard>
  material: Standard
  geometry: THREE.BufferGeometry
  version: number
  /** Its vertices' positions into the merged mesh's frame. */
  matrix: THREE.Matrix4
  /** Its normals' transform into the merged mesh's frame (unnormalized, as three's shader takes them). */
  normalMatrix: THREE.Matrix3
  /** Its tangents' (xyz; w kept). */
  tangentMatrix: THREE.Matrix3
  /** A skinned merge: the bone a rigid part is skinned to at weight 1; -1: its own skin (or a rigid merge). */
  bone: number
  uniforms: ArmorUniforms
  signature: string
  /** The signature without the program key (what `recheck` compares; the grafts are compared apart). */
  state: string
  /** The arrays of ASG, mask 0, mask 1 (null: no such map) and their layers. */
  slots: [ArrayGroup | null, ArrayGroup | null, ArrayGroup | null]
  layers: [number, number, number, number]
  normal: ArrayGroup | null
  row: number
}

/** How a surveyed mesh's vertices go into the merged mesh's frame. */
export interface Placement {
  matrix: THREE.Matrix4
  normalMatrix: THREE.Matrix3
  tangentMatrix: THREE.Matrix3
  bone: number
}

/** rigidPlacement: a part at fixed transform `matrix` (normals by its normal matrix, tangents by its linear part). */
export function rigidPlacement(matrix: THREE.Matrix4): Placement {
  return { matrix, normalMatrix: new THREE.Matrix3().getNormalMatrix(matrix), tangentMatrix: new THREE.Matrix3().setFromMatrix4(matrix), bone: -1 }
}

/**
 * surveyPart: mesh `o` (a plain painted mesh) as a part at `placement`, row `row`, its maps placed in
 * `arrays`; null when one of them cannot be placed. `mirrored`: the kind's state leaves the live
 * values out (`materialSignature`).
 */
export function surveyPart(o: THREE.Mesh<THREE.BufferGeometry, Standard>, placement: Placement, arrays: TextureArrayStore, row: number, mirrored = false): Part | null {
  const material = o.material
  const uniforms = armorUniformsOf(material) as ArmorUniforms
  const maps = [uniforms.uArmorAsg.value, uniforms.uArmorMask0.value, uniforms.uArmorMask1.value]
  const slots: Part['slots'] = [null, null, null]
  const layers: Part['layers'] = [-1, -1, -1, -1]
  for (let k = 0; k < 3; k++) {
    const t = maps[k]
    if (!t) continue
    const place = arrays.place(t)
    if (!place) return null
    slots[k] = place.group
    layers[k] = place.layer
  }
  let normal: ArrayGroup | null = null
  if (material.normalMap) {
    const place = arrays.place(material.normalMap)
    if (!place) return null
    normal = place.group
    layers[3] = place.layer
  }
  return {
    mesh: o, material, geometry: o.geometry, version: material.version, ...placement, uniforms,
    signature: materialSignature(o, true, mirrored), state: materialSignature(o, false, mirrored), slots, layers, normal, row,
  }
}

/** A group of parts drawn by one merged mesh. */
export interface PartGroup {
  signature: string
  slots: [ArrayGroup | null, ArrayGroup | null, ArrayGroup | null]
  normal: ArrayGroup | null
  parts: Part[]
}

/**
 * groupParts: `parts` in groups one merged mesh can draw: the same signature and normal array, and
 * on each armor map slot the same array, a part without that map joining any (its flag skips the
 * read). Greedy, in the parts' order (deterministic for the same parts and placements).
 */
export function groupParts(parts: readonly Part[]): PartGroup[] {
  const groups: PartGroup[] = []
  for (const p of parts) {
    let found: PartGroup | null = null
    for (const g of groups) {
      if (g.signature !== p.signature || g.normal !== p.normal) continue
      let fits = true
      for (let k = 0; k < 3 && fits; k++) fits = !p.slots[k] || !g.slots[k] || g.slots[k] === p.slots[k]
      if (fits) {
        found = g
        break
      }
    }
    if (!found) {
      found = { signature: p.signature, slots: [null, null, null], normal: p.normal, parts: [] }
      groups.push(found)
    }
    for (let k = 0; k < 3; k++) found.slots[k] ??= p.slots[k]
    found.parts.push(p)
  }
  return groups
}

// ---------------------------------------------------------------------------------------------
// The merged geometry.

/** A merged geometry, shared by the merges with the same parts at the same transforms. */
interface SharedGeometry {
  key: string
  geometry: THREE.BufferGeometry
  refs: number
}

const GEOMETRIES = new Map<string, SharedGeometry>()

/** mergedGeometries: the merged geometries held now (tests). */
export function mergedGeometries(): number {
  return GEOMETRIES.size
}

function geometryKey(parts: readonly Part[], skinned: boolean): string {
  let key = `${skinned ? 's' : ''}${parts[0]?.geometry.getAttribute('tangent') ? 't' : '-'}`
  for (const p of parts) {
    key += `;${p.geometry.uuid}#${p.row}#${p.matrix.elements.join(',')}`
    if (skinned) key += `#${p.bone}#${p.normalMatrix.elements.join(',')}#${p.tangentMatrix.elements.join(',')}`
  }
  return key
}

/**
 * mergeGeometry: `parts`' vertices in the merged mesh's frame (positions by the part's `matrix`,
 * normals by its `normalMatrix`, tangents by its `tangentMatrix`, unnormalized, w kept), uv as they
 * are (also under the paint's coordinate name) and each vertex's row. `skinned`: the skin too, a
 * part's own (`bone` -1) or its bone at weight 1.
 */
export function mergeGeometry(parts: readonly Part[], skinned = false): THREE.BufferGeometry {
  let vertices = 0
  let indexes = 0
  for (const p of parts) {
    const n = p.geometry.getAttribute('position').count
    vertices += n
    indexes += p.geometry.index ? p.geometry.index.count : n
  }
  const tangents = parts.length > 0 && parts.every((p) => p.geometry.getAttribute('tangent'))
  const position = new Float32Array(vertices * 3)
  const normal = new Float32Array(vertices * 3)
  const uv = new Float32Array(vertices * 2)
  const tangent = tangents ? new Float32Array(vertices * 4) : null
  const row = new Float32Array(vertices)
  const skinIndex = skinned ? new Uint16Array(vertices * 4) : null
  const skinWeight = skinned ? new Float32Array(vertices * 4) : null
  const index = vertices > 0xffff ? new Uint32Array(indexes) : new Uint16Array(indexes)
  const v = new THREE.Vector3()
  let base = 0
  let at = 0
  for (const p of parts) {
    const g = p.geometry
    const pos = g.getAttribute('position')
    const nrm = g.getAttribute('normal')
    const tex = g.getAttribute('uv')
    const tan = g.getAttribute('tangent')
    const n = pos.count
    for (let i = 0; i < n; i++) {
      const o = base + i
      v.fromBufferAttribute(pos, i).applyMatrix4(p.matrix)
      position[o * 3] = v.x
      position[o * 3 + 1] = v.y
      position[o * 3 + 2] = v.z
      v.fromBufferAttribute(nrm, i).applyMatrix3(p.normalMatrix)
      normal[o * 3] = v.x
      normal[o * 3 + 1] = v.y
      normal[o * 3 + 2] = v.z
      uv[o * 2] = tex.getX(i)
      uv[o * 2 + 1] = tex.getY(i)
      if (tangent && tan) {
        v.set(tan.getX(i), tan.getY(i), tan.getZ(i)).applyMatrix3(p.tangentMatrix)
        tangent[o * 4] = v.x
        tangent[o * 4 + 1] = v.y
        tangent[o * 4 + 2] = v.z
        tangent[o * 4 + 3] = tan.getW(i)
      }
      row[o] = p.row
    }
    if (skinIndex && skinWeight) {
      const si = g.getAttribute('skinIndex')
      const sw = g.getAttribute('skinWeight')
      for (let i = 0; i < n; i++) {
        const o = (base + i) * 4
        if (p.bone >= 0 || !si || !sw) {
          skinIndex[o] = Math.max(0, p.bone)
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
    if (g.index) {
      const src = g.index
      for (let i = 0; i < src.count; i++) index[at + i] = base + src.getX(i)
      at += src.count
    } else {
      for (let i = 0; i < n; i++) index[at + i] = base + i
      at += n
    }
    base += n
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  const uvAttribute = new THREE.BufferAttribute(uv, 2)
  geometry.setAttribute('uv', uvAttribute)
  geometry.setAttribute(ARMOR_UV_ATTRIBUTE, uvAttribute)
  if (tangent) geometry.setAttribute('tangent', new THREE.BufferAttribute(tangent, 4))
  geometry.setAttribute(ROW_ATTRIBUTE, new THREE.BufferAttribute(row, 1))
  if (skinIndex && skinWeight) {
    geometry.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4))
    geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4))
  }
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

function acquireGeometry(parts: readonly Part[], skinned: boolean): SharedGeometry {
  const key = geometryKey(parts, skinned)
  let shared = GEOMETRIES.get(key)
  if (!shared) {
    shared = { key, geometry: mergeGeometry(parts, skinned), refs: 0 }
    GEOMETRIES.set(key, shared)
  }
  shared.refs++
  return shared
}

function releaseGeometry(shared: SharedGeometry): void {
  if (--shared.refs > 0) return
  shared.geometry.dispose()
  if (GEOMETRIES.get(shared.key) === shared) GEOMETRIES.delete(shared.key)
}

// ---------------------------------------------------------------------------------------------
// The merged material.

/** The three-uploaded normal scale of a part's material (r170 `refreshUniformsCommon`: negated on a back side). */
function normalScaleOf(m: Standard): THREE.Vector2 {
  if (!m.normalMap) return new THREE.Vector2(1, 1)
  const s = m.normalScale.clone()
  if (m.side === THREE.BackSide) s.negate()
  return s
}

/** A built merged material: null with the two keys when the grafts could not be matched. */
type Grafted = { material: THREE.MeshStandardMaterial; suffix: string } | { material: null; mismatch: { part: string; merged: string } | null }

/**
 * graftedMaterial: the merged material for parts like `source`, given the grafts `source` carries
 * (`materialGrafts3d.replayGrafts`, read from its program key), verified: the merged key after its
 * base must equal the part's after its own. Refused (null, both keys kept) otherwise.
 */
function graftedMaterial(source: Standard, input: MergedArmorInput): Grafted {
  const material = mergedArmorMaterial(source, input)
  if (!material) return { material: null, mismatch: null }
  const suffix = graftSuffix(source, ARMOR_PROGRAM_KEY)
  if (suffix !== null && replayGrafts(material, source, suffix) && graftSuffix(material, MERGED_PROGRAM_KEY) === suffix) return { material, suffix }
  const mismatch = { part: source.customProgramCacheKey(), merged: material.customProgramCacheKey() }
  disposeMergedMaterial(material)
  return { material: null, mismatch }
}

// ---------------------------------------------------------------------------------------------
// The merge.

/** The counters every kind of merge keeps (its stats object carries them, among its own). */
export interface MergeCounters {
  /** Merges drawing merged now. */
  merged: number
  /** Draws the merges drawing save in the main view (parts merged minus merged meshes). */
  drawsSaved: number
  /** Merges on their parts' draws now while the switch is on (a fallback condition holds). */
  fallbacks: number
  /** Where the kind carries it: per reason, how many of those merges fell back on it (the first
   *  condition that holds, `fallbackReason`; its sum is `fallbacks`). Kinds whose counters lack it
   *  count no reasons (a weapon's). */
  fallbackReasons?: Record<string, number>
  /** Groups left on their parts' draws because the merged material could not carry their grafts. */
  keyMismatch: number
  /** The last such: the part's program key and the merged material's. */
  lastMismatch: { part: string; merged: string } | null
}

/** What sets one kind of merge apart (a weapon's, a Spartan's). */
export interface MergeKind {
  /** The merged meshes' name (the census, the console). */
  name: string
  counters: MergeCounters
  /** Publishes the kind's stats. */
  publish(): void
  /** A merge with `groups` merged meshes was built (+1) or released (-1). */
  count(delta: 1 | -1, groups: number): void
  /** The skeleton a skinned merged mesh binds (identity bind); null: a plain mesh in the root's frame. */
  skeleton: THREE.Skeleton | null
  /** The opacity and the probe are mirrored live (see the file's head); false: compared by `recheck`. */
  mirrored: boolean
}

/** One merged mesh: its group, its material's inputs and the grafts it carries (the key after its base). */
interface GroupDraw {
  group: PartGroup
  mesh: THREE.Mesh
  input: MergedArmorInput
  suffix: string
}

/** Frames between two checks of the parts' grafts and per-material state (`recheck`: it builds strings). */
export const RECHECK_FRAMES = 60

/** The merge kinds whose key mismatch was already warned about this session (`noteMismatch`). */
const mismatchWarned = new Set<string>()

/** One root's merge (see the file's head). */
export class PieceMerge {
  readonly root: THREE.Object3D
  /** The merged meshes (children of `root`), one per group. */
  readonly meshes: THREE.Mesh[] = []
  /** The parts the merged meshes draw. */
  readonly parts: Part[] = []
  /** Whatever the caller ties the merge to (a coat's copies), compared on its next frame. */
  readonly tag: unknown
  protected readonly kind: MergeKind
  private readonly draws: GroupDraw[] = []
  private readonly geometries: SharedGeometry[] = []
  private readonly groups: PartGroup[] = []
  private readonly table: PaintTable | null
  private readonly saved: Int32Array
  private engaged = false
  private fellBack = false
  /** The condition the last counted fallback named (where the kind counts `fallbackReasons`). */
  private fellBackReason: string | null = null
  private released = false
  /** A part's state or grafts changed in a way the merge cannot follow: the parts draw, for good. */
  private broken = false
  private frame = 0
  /**
   * The merged materials' programs are linked (linkThenShow): until then the parts keep drawing.
   * A merge is built on a weapon's or body's first frame, after the load's warm-up; drawn at once,
   * its new material linked inside the draw (a held weapon's, 2.4 s after ready on Breaker,
   * 2026-11-30).
   */
  private linked = true

  /** Merges `parts` (surveyed under `root`, rows 0..n-1) as `kind` says. */
  protected constructor(root: THREE.Object3D, tag: unknown, parts: readonly Part[], kind: MergeKind) {
    this.root = root
    this.tag = tag
    this.kind = kind
    const arrays = sharedStore()
    const groups = groupParts(parts)
    // A group of one part saves nothing: it keeps its own draw (its row stays unused).
    const kept = groups.filter((g) => g.parts.length >= 2)
    this.table = kept.length > 0 ? new PaintTable(parts.length) : null
    const flush = (renderer: THREE.WebGLRenderer) => arrays.flush(renderer)
    const skeleton = kind.skeleton
    for (const g of kept) {
      const first = g.parts[0]
      const input: MergedArmorInput = {
        arrays: { asg: g.slots[0]?.uniform ?? null, mask0: g.slots[1]?.uniform ?? null, mask1: g.slots[2]?.uniform ?? null, normal: g.normal?.uniform ?? null },
        table: (this.table as PaintTable).texture,
        gradients: first.uniforms.uArmorGradients,
        normalMap: first.material.normalMap,
        flush,
      }
      const built = graftedMaterial(first.material, input)
      if (!built.material) {
        // The parts keep their own draws: the merged one would not carry the same grafts.
        if (built.mismatch) this.noteMismatch(built.mismatch)
        continue
      }
      const material = built.material
      if (kind.mirrored) mirrorProbeRecipient(first.material, material)
      for (const p of g.parts) {
        const u = p.uniforms
        ;(this.table as PaintTable).set(p.row, {
          paint: u.uPaint.value, has: u.uArmorHas.value, globals: u.uPaintGlobal.value, offset: u.uPaintOffset.value,
          normalScale: normalScaleOf(p.material), layers: p.layers,
        })
      }
      const shared = acquireGeometry(g.parts, skeleton !== null)
      let mesh: THREE.Mesh
      if (skeleton) {
        const skinned = new THREE.SkinnedMesh(shared.geometry, material)
        // An explicit bind: without one, three would recompute the skeleton's inverses from its pose.
        skinned.bind(skeleton, IDENTITY)
        mesh = skinned
      } else mesh = new THREE.Mesh(shared.geometry, material)
      mesh.name = kind.name
      mesh.castShadow = false
      mesh.receiveShadow = first.mesh.receiveShadow
      mesh.renderOrder = first.mesh.renderOrder
      mesh.userData.noOutline = true
      mesh.matrixAutoUpdate = false
      mesh.raycast = () => {}
      mesh.onBeforeRender = markPure((renderer: THREE.WebGLRenderer) => arrays.flush(renderer)) // it says when it uploads (`noteTouched`)
      mesh.visible = false
      root.add(mesh)
      this.meshes.push(mesh)
      this.draws.push({ group: g, mesh, input, suffix: built.suffix })
      this.geometries.push(shared)
      this.groups.push(g)
      this.parts.push(...g.parts)
    }
    this.saved = new Int32Array(this.parts.length)
    if (this.meshes.length > 0) {
      this.linked = linkThenShow(root, () => { this.linked = true }, false, `merge:${kind.name}`)
      users++
      kind.count(1, this.meshes.length)
    }
    kind.publish()
  }

  private noteMismatch(mismatch: { part: string; merged: string }): void {
    this.kind.counters.keyMismatch++
    this.kind.counters.lastMismatch = mismatch
    this.kind.publish()
    // Loud, once per kind a session: a refused merge is right for a truly unknown graft, but it
    // must never be the quiet state of a normal match (every Spartan merge fell back for a day
    // after a renamed baked token, 2026-11-28/29, and only a stats read found it).
    if (!mismatchWarned.has(this.kind.name)) {
      mismatchWarned.add(this.kind.name)
      console.warn(`[merge] ${this.kind.name}: a group keeps its pieces' draws, its grafts could not be replayed (materialGrafts3d). Piece key: ${mismatch.part} / merged key: ${mismatch.merged}`)
    }
  }

  /** The merged meshes draw now (the parts are off the main view). */
  get merged(): boolean {
    return this.engaged
  }

  /** The draws the merge saves while it draws. */
  get drawsSaved(): number {
    return this.parts.length - this.meshes.length
  }

  /** The group of each merged mesh (tests, the console). */
  groupList(): readonly PartGroup[] {
    return this.groups
  }

  /** The paint table's texture (tests). */
  get tableTexture(): THREE.DataTexture | null {
    return this.table?.texture ?? null
  }

  /**
   * drawable: the merged meshes would draw what the parts draw this frame: every part's material
   * is still the one merged (unchanged since, unless `checkVersion` is false), opaque, not
   * alpha-tested and visible, its geometry the one merged, on exactly layer 0 (or the merged
   * layer while merged), visible up to the root; no array refused; and the kind's own checks
   * (`liveDrawable`). No allocation: it runs per frame per merge.
   */
  drawable(checkVersion = true): boolean {
    return this.drawableReason(checkVersion) === null
  }

  /**
   * drawableReason: `drawable`'s checks in the same order, naming the first condition that fails
   * (null: drawable). The same reads and the same short-circuit as `drawable`; the reason a merge
   * that fell back reports (`fallbackReason`).
   */
  protected drawableReason(checkVersion = true): string | null {
    const parts = this.parts
    const root = this.root
    for (let k = 0; k < parts.length; k++) {
      const p = parts[k]
      const mesh = p.mesh
      const m = mesh.material
      if (m !== p.material) return 'material-swapped'
      if (checkVersion && m.version !== p.version) return 'version-changed'
      if (m.transparent) return 'transparent'
      if (m.alphaTest > 0) return 'alpha-test'
      if (!m.visible) return 'material-hidden'
      if (mesh.geometry !== p.geometry) return 'geometry-swapped'
      if (mesh.layers.mask !== (this.engaged ? MERGED_BIT : 1)) return 'layer-changed'
      for (let o: THREE.Object3D | null = mesh; o !== root; o = o.parent) if (!o || !o.visible) return 'hidden'
    }
    const groups = this.groups
    for (let k = 0; k < groups.length; k++) {
      const g = groups[k]
      if (g.slots[0]?.broken || g.slots[1]?.broken || g.slots[2]?.broken || g.normal?.broken) return 'array-broken'
    }
    return this.liveDrawableReason()
  }

  /** liveDrawable: the kind's own per-frame checks (no allocation); true by default. */
  protected liveDrawable(): boolean {
    return this.liveDrawableReason() === null
  }

  /** liveDrawableReason: the kind's own checks, naming the first condition that fails; true by default. */
  protected liveDrawableReason(): string | null {
    return null
  }

  /**
   * fallbackReason: the first condition keeping the merged meshes off, in the order `drawable`
   * checks them (read-only, on the frame the merge falls back: the same state `update` just tested).
   * 'broken': `recheck` gave up on this root. 'unknown': no condition holds (never expected).
   */
  protected fallbackReason(): string {
    if (this.broken) return 'broken'
    const reason = this.drawableReason(this.kind.mirrored ? false : true)
    if (reason) return reason
    if (this.versionsChanged()) return 'version-changed'
    return 'unknown'
  }

  /** mirror copies the kind's live values onto the merged materials, each frame they draw (no allocation). */
  protected mirror(): void {}

  /** The merged material of each merged mesh, with the first part of its group (the kind's `mirror`). */
  protected drawList(): readonly { group: PartGroup; mesh: THREE.Mesh }[] {
    return this.draws
  }

  /** versionsChanged: a merged part's material (still the one merged) was changed since the last check (no allocation). */
  private versionsChanged(): boolean {
    const parts = this.parts
    for (let k = 0; k < parts.length; k++) {
      const p = parts[k]
      if (p.mesh.material === p.material && p.material.version !== p.version) return true
    }
    return false
  }

  /**
   * recheck: every part still carries the grafts its merged material carries (the key after the
   * base, `materialGrafts3d`) and the per-material state it was grouped by (`materialSignature`
   * without its key: the grafts' per-material values, the environment map, the draw state). A
   * graft added to the parts since: the merged material's grafts are rebuilt from the parts and
   * verified, once; still different, or any other state change: the parts draw, for good.
   * Run when a part's material version changes and every `RECHECK_FRAMES` frames (it builds strings).
   */
  recheck(): void {
    const mirrored = this.kind.mirrored
    for (const d of this.draws) {
      const parts = d.group.parts
      // The grafts all the group's parts carry now (null: they differ from one part to another).
      let suffix: string | null | undefined
      for (const p of parts) {
        if (p.mesh.material !== p.material) continue // `drawable` falls back for it, every frame
        if (materialSignature(p.mesh, false, mirrored) !== p.state) {
          this.broken = true
          return
        }
        const own = graftSuffix(p.material, ARMOR_PROGRAM_KEY)
        if (suffix === undefined) suffix = own
        else if (suffix !== own) suffix = null
      }
      if (suffix === undefined) continue
      if (suffix !== d.suffix && !this.regraft(d, suffix)) {
        this.broken = true
        return
      }
    }
    for (const p of this.parts) if (p.mesh.material === p.material) p.version = p.material.version
  }

  /** regraft gives draw `d` a merged material with grafts `suffix` (all its parts' now), verified; false when it cannot. */
  private regraft(d: GroupDraw, suffix: string | null): boolean {
    if (suffix === null) return false
    const source = d.group.parts.find((p) => p.mesh.material === p.material)?.material
    if (!source) return false
    const built = graftedMaterial(source, d.input)
    if (!built.material) {
      if (built.mismatch) this.noteMismatch(built.mismatch)
      return false
    }
    if (built.suffix !== suffix) {
      this.noteMismatch({ part: source.customProgramCacheKey(), merged: built.material.customProgramCacheKey() })
      disposeMergedMaterial(built.material)
      return false
    }
    disposeMergedMaterial(d.mesh.material as THREE.Material)
    d.mesh.material = built.material
    d.suffix = built.suffix
    return true
  }

  /** The merge gave up on this root (`recheck`): its parts draw. */
  get fallenBackForGood(): boolean {
    return this.broken
  }

  /** update merges or falls back for this frame; `on`: the switch. */
  update(on: boolean): void {
    if (this.released || this.meshes.length === 0) return
    this.frame++
    let ok: boolean
    if (this.kind.mirrored) {
      // The recheck only runs while the live checks pass: camo changes the state it compares.
      const live = on && !this.broken && this.drawable(false)
      if (live && (this.frame % RECHECK_FRAMES === 0 || this.versionsChanged())) this.recheck()
      ok = live && !this.broken && !this.versionsChanged()
    } else {
      if (!this.broken && (this.frame % RECHECK_FRAMES === 0 || this.versionsChanged())) this.recheck()
      ok = on && !this.broken && this.drawable()
    }
    // Waiting on the link is not a fallback: the parts draw, and nothing is counted.
    const waiting = !this.linked
    if (waiting) ok = false
    if (ok) this.mirror()
    const fellBack = on && !ok && !waiting
    if (fellBack !== this.fellBack) {
      this.fellBack = fellBack
      this.kind.counters.fallbacks += fellBack ? 1 : -1
      // Where the kind counts them, each fall names the first condition that holds, and its
      // clearing takes that name back (the reasons' sum stays `fallbacks`).
      const reasons = this.kind.counters.fallbackReasons
      if (reasons) {
        if (fellBack) {
          this.fellBackReason = this.fallbackReason()
          reasons[this.fellBackReason] = (reasons[this.fellBackReason] ?? 0) + 1
        } else if (this.fellBackReason) {
          reasons[this.fellBackReason] = (reasons[this.fellBackReason] ?? 0) - 1
        }
      }
      this.kind.publish()
    }
    if (ok === this.engaged) return
    if (ok) this.engage()
    else this.disengage()
    this.kind.publish()
  }

  private engage(): void {
    const parts = this.parts
    for (let k = 0; k < parts.length; k++) {
      const layers = parts[k].mesh.layers
      this.saved[k] = layers.mask
      layers.mask = MERGED_BIT
    }
    for (let k = 0; k < this.meshes.length; k++) this.meshes[k].visible = true
    this.engaged = true
    this.kind.counters.merged++
    this.kind.counters.drawsSaved += this.drawsSaved
  }

  /** disengage gives each part its layers back (unless something else wrote them since) and hides the merged meshes. */
  private disengage(): void {
    const parts = this.parts
    for (let k = 0; k < parts.length; k++) {
      const layers = parts[k].mesh.layers
      if (layers.mask === MERGED_BIT) layers.mask = this.saved[k]
    }
    for (let k = 0; k < this.meshes.length; k++) this.meshes[k].visible = false
    this.engaged = false
    this.kind.counters.merged--
    this.kind.counters.drawsSaved -= this.drawsSaved
  }

  /** release gives the parts their layers back and frees the merged meshes, materials and table. */
  release(): void {
    if (this.released) return
    this.released = true
    if (this.engaged) this.disengage()
    if (this.fellBack) {
      this.fellBack = false
      this.kind.counters.fallbacks--
      const reasons = this.kind.counters.fallbackReasons
      if (reasons && this.fellBackReason) reasons[this.fellBackReason] = (reasons[this.fellBackReason] ?? 0) - 1
    }
    for (const mesh of this.meshes) mesh.removeFromParent()
    for (const d of this.draws) disposeMergedMaterial(d.mesh.material as THREE.Material)
    for (const g of this.geometries) releaseGeometry(g)
    this.table?.dispose()
    if (this.meshes.length > 0) {
      users--
      this.kind.count(-1, this.meshes.length)
    }
    // The arrays live as long as something draws from them.
    if (users === 0 && store) {
      store.dispose()
      store = null
    }
    this.kind.publish()
  }
}
