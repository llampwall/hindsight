// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapPieces3d.ts — A MAP DRAW WITH NOTHING TO SHOW IS NOT ISSUED.
 *
 * The depth pyramid (`mapCullPyramid3d`) hides the instanced batches' placed objects and the merged
 * map's cells, but two kinds of draw still went to the GPU whole behind a wall, each at a full
 * `setProgram`: a batch whose every object is hidden (its counts all 0), and every map piece drawn on its
 * own (surfaces that merge with nothing, glass, glows, signs), which only the view frustum culled. On
 * Live Fire's fight that was 70 to 100 draws a frame of about 300 (2026-12-22, each draw's box against
 * the live depth), about 22 us of the draw thread each.
 *
 * `cullPieces` gives each static piece of a root a unit of the pyramid's test (its world box), and
 * `withoutHidden` runs a render with the hidden pieces and the empty batches (and their prepass and
 * back siblings, `noteSibling`) on no layer, so three never projects them; their layers come back when
 * it ends. Only the renders from the tested camera do this: the main scene pass, the after-occlusion pass
 * and the exposure meter. three renders the shadow map inside the scene pass, after it projected the
 * scene: `showHidden` puts the layers back there first (`shadowSplit3d`), so every caster still casts.
 *
 * What a piece is: a plain mesh that three may already leave out of a view (`frustumCulled`, so no
 * hook of its own is counted on every frame), depth tested, not a moving node, not drawn by cell.
 */
import * as THREE from 'three'

import { cullEntries, cullRegistrations, cullUnits, mapCullState, registerCullBatch, unregisterCullBatch, type CullTarget } from './mapCull3d'
import { geometryCells } from './mapCells3d'
import { motionNodeOf } from './mapMotion3d'

declare global {
  interface Window {
    /** `false`: the hidden pieces and empty batches are drawn as before (a pair). */
    __it3dMapPieces?: boolean
  }
}

/** A root's pieces as one entry of the cull (`mapCull3d`): the piece of each of its units. */
class PieceSet implements CullTarget {
  armed = false
  readonly pieces: readonly THREE.Mesh[]
  constructor(pieces: readonly THREE.Mesh[]) {
    this.pieces = pieces
  }
}

/** The prepass and back siblings drawing a batch's own list (`depthPrepass3d.batchedSibling`). */
const siblings = new Map<object, Set<THREE.Object3D>>()

/** noteSibling: `sibling` draws what `source` draws; returns its removal. */
export function noteSibling(source: object, sibling: THREE.Object3D): () => void {
  let set = siblings.get(source)
  if (!set) siblings.set(source, (set = new Set()))
  set.add(sibling)
  return () => {
    set.delete(sibling)
    if (set.size === 0 && siblings.get(source) === set) siblings.delete(source)
  }
}

/** depthTested: every material of `mesh` is hidden by what stands in front of it. */
function depthTested(mesh: THREE.Mesh): boolean {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
  return materials.every((m) => m.depthTest && (m.depthFunc === THREE.LessEqualDepth || m.depthFunc === THREE.LessDepth))
}

/** isPiece: `o` is a map draw of its own that a wall may hide (see the header). */
export function isPiece(o: THREE.Object3D): o is THREE.Mesh {
  const m = o as THREE.Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean; isBatchedMesh?: boolean }
  if (!m.isMesh || m.isSkinnedMesh || m.isInstancedMesh || m.isBatchedMesh || !m.frustumCulled || !m.material) return false
  return m.geometry.getAttribute('position') !== undefined && !geometryCells(m.geometry) && depthTested(m) && motionNodeOf(m) === null
}

/** cullPieces joins the pieces drawn under the static `root` (its world matrices current) to the test; returns their removal. */
export function cullPieces(root: THREE.Object3D, name: string): () => void {
  const pieces: THREE.Mesh[] = []
  const boxes: number[] = []
  const box = new THREE.Box3()
  root.traverseVisible((o) => {
    if (!isPiece(o)) return
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox()
    box.copy(o.geometry.boundingBox as THREE.Box3).applyMatrix4(o.matrixWorld)
    if (box.isEmpty() || ![...box.min, ...box.max].every(Number.isFinite)) return
    pieces.push(o)
    boxes.push(...box.min, ...box.max)
  })
  const set = new PieceSet(pieces)
  registerCullBatch(set, name, {
    keys: pieces.map((m) => `piece|${m.uuid}`),
    triangles: Uint32Array.from(pieces, (m) => Math.floor((m.geometry.index?.count ?? m.geometry.getAttribute('position').count) / 3)),
    boxes: Float32Array.from(boxes),
  })
  return () => unregisterCullBatch(set)
}

/** The draws the flags leave nothing of, as of `hiddenAt` / `hiddenFor`. */
const hidden: THREE.Object3D[] = []
let hiddenAt = -1
let hiddenFor = -1

/** hiddenDraws: the pieces whose unit is hidden and the batches (with their siblings) whose every unit is. */
export function hiddenDraws(): readonly THREE.Object3D[] {
  if (hiddenAt === cullUnits.version && hiddenFor === cullRegistrations) return hidden
  hiddenAt = cullUnits.version
  hiddenFor = cullRegistrations
  hidden.length = 0
  const visible = cullUnits.visible
  for (const [target, { unitOf }] of cullEntries()) {
    if (target instanceof PieceSet) {
      for (let i = 0; i < unitOf.length; i++) if (visible[unitOf[i]] === 0) hidden.push(target.pieces[i])
      continue
    }
    const batch = target as unknown as THREE.Object3D & { isBatchedMesh?: boolean }
    if (!batch.isBatchedMesh || unitOf.length === 0) continue
    let any = false
    for (let i = 0; i < unitOf.length && !any; i++) any = unitOf[i] < 0 || visible[unitOf[i]] !== 0
    if (any) continue
    hidden.push(batch)
    const own = siblings.get(batch)
    if (own) hidden.push(...own)
  }
  return hidden
}

/** The objects off their layers now, and their masks. */
const off: THREE.Object3D[] = []
const masks: number[] = []

/** showHidden puts every object `withoutHidden` took off its layers back on them. */
export function showHidden(): void {
  for (let i = 0; i < off.length; i++) off[i].layers.mask = masks[i]
  off.length = masks.length = 0
}

/** withoutHidden runs `render`, a render of the scene from the tested camera, without the draws that would show nothing. */
export function withoutHidden<T>(render: () => T): T {
  if (off.length > 0 || !mapCullState.enabled || mapCullState.capturing || (typeof window !== 'undefined' && window.__it3dMapPieces === false)) return render()
  for (const o of hiddenDraws()) {
    off.push(o)
    masks.push(o.layers.mask)
    o.layers.mask = 0
  }
  try {
    return render()
  } finally {
    showHidden()
  }
}
