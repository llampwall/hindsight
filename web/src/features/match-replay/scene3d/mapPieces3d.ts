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
 * A thing that stands in one place but is posed or handed out by its layer (the weapon racks and pads, the
 * item on each, a dropped weapon at rest) has a unit for its PLACE instead (`cullSpots`): its box is
 * registered at load, and what stands there now is left out with its whole subtree while the box is
 * hidden. That was 60 to 130 more draws a frame on the same fight.
 *
 * What a piece is: a plain mesh that three may already leave out of a view (`frustumCulled`, so no
 * hook of its own is counted on every frame), depth tested, not a moving node, not drawn by cell; and a
 * patch of a terrain's grass (`clumpPatches3d`), the one instanced mesh that stands still by construction.
 */
import * as THREE from 'three'

import { isClumpPatch } from './clumpPatches3d'
import { cullEntries, cullRegistrations, cullUnits, mapCullState, registerCullBatch, unregisterCullBatch, type CullTarget } from './mapCull3d'
import { geometryCells } from './mapCells3d'
import { motionNodeOf } from './mapMotion3d'

declare global {
  interface Window {
    /** `false`: everything hidden is drawn as before; `'own'`: only what stands at a hidden place is (a pair). */
    __it3dMapPieces?: boolean | 'own'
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

/**
 * The prepass, back and shadow siblings drawing a batch's own list (`depthPrepass3d.batchedSibling`), and a grass patch's
 * depth. Held by the batch: a shadow sibling (`plantBatch3d.shadowSibling`) lasts as long as its map and is never taken
 * back, and a plain Map kept every closed map alive through it (0.6 to 1.2 GB an open, 2026-12-25).
 */
const siblings = new WeakMap<object, Set<THREE.Object3D>>()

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
  const m = mesh.material
  if (!Array.isArray(m)) return walls(m)
  for (let i = 0; i < m.length; i++) if (!walls(m[i])) return false
  return true
}
const walls = (m: THREE.Material): boolean => m.depthTest && (m.depthFunc === THREE.LessEqualDepth || m.depthFunc === THREE.LessDepth)

/** isPiece: `o` is a map draw of its own that a wall may hide (see the header). */
export function isPiece(o: THREE.Object3D): o is THREE.Mesh {
  const m = o as THREE.Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean; isBatchedMesh?: boolean }
  if (!m.isMesh || m.isSkinnedMesh || (m.isInstancedMesh && !isClumpPatch(m)) || m.isBatchedMesh || !m.frustumCulled || !m.material) return false
  return m.geometry.getAttribute('position') !== undefined && !geometryCells(m.geometry) && depthTested(m) && motionNodeOf(m) === null
}

/** cullPieces joins the pieces drawn under the static `root` (its world matrices current) to the test; returns their removal. */
export function cullPieces(root: THREE.Object3D, name: string): () => void {
  const pieces: THREE.Mesh[] = []
  const boxes: number[] = []
  const box = new THREE.Box3()
  root.traverseVisible((o) => {
    if (!isPiece(o)) return
    // A patch of clumps: the box over all of them (three keeps it on the mesh).
    const own: { boundingBox?: THREE.Box3 | null; computeBoundingBox(): void } = (o as THREE.InstancedMesh).isInstancedMesh ? (o as THREE.InstancedMesh) : o.geometry
    if (!own.boundingBox) own.computeBoundingBox()
    box.copy(own.boundingBox as THREE.Box3).applyMatrix4(o.matrixWorld)
    if (box.isEmpty() || ![...box.min, ...box.max].every(Number.isFinite)) return
    pieces.push(o)
    boxes.push(...box.min, ...box.max)
  })
  const set = new PieceSet(pieces)
  registerCullBatch(set, name, {
    keys: pieces.map((m) => `piece|${m.uuid}`),
    triangles: Uint32Array.from(pieces, (m) => Math.floor((m.geometry.index?.count ?? m.geometry.getAttribute('position').count) / 3) * ((m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1)),
    boxes: Float32Array.from(boxes),
  })
  return () => unregisterCullBatch(set)
}

/** The places of a layer in the test, and what stands at each now. */
export interface CullSpots {
  /** `object` stands wholly inside place `i`'s box (null: nothing the test may hide). */
  set(i: number, object: THREE.Object3D | null): void
  /** place: `set` for a pooled copy of `source` posed this frame; one that reaches out of the box is drawn as ever. */
  place(i: number, copy: THREE.Object3D, source: THREE.Object3D): void
  /** Nothing stands anywhere (a layer's frame starts). */
  clear(): void
  dispose(): void
}

class SpotSet implements CullTarget {
  armed = false
  readonly objects: (THREE.Object3D | null)[]
  unitOf: Int32Array = new Int32Array(0)
  constructor(n: number) {
    this.objects = new Array<THREE.Object3D | null>(n).fill(null)
  }
}

const spotSets = new Set<SpotSet>()

/** Each source model's bounds in its own frame (its scale left out: a copy carries it). */
const reaches = new WeakMap<THREE.Object3D, THREE.Box3>()
const REACH = new THREE.Box3()
const POSE = new THREE.Matrix4()

function reachOf(source: THREE.Object3D): THREE.Box3 {
  let b = reaches.get(source)
  if (!b) {
    source.updateWorldMatrix(true, true)
    b = new THREE.Box3().setFromObject(source).applyMatrix4(POSE.copy(source.matrixWorld).invert())
    reaches.set(source, b)
  }
  return b
}

/** posedBox: the world box of a copy of `source` posed so (`scale` whole, the source's own included). */
export function posedBox(source: THREE.Object3D, position: THREE.Vector3, rotation: THREE.Quaternion, scale: THREE.Vector3, out = new THREE.Box3()): THREE.Box3 {
  return out.copy(reachOf(source)).applyMatrix4(POSE.compose(position, rotation, scale))
}

/** cullSpots joins the places `boxes` (world, one per index) to the test. */
export function cullSpots(name: string, boxes: readonly THREE.Box3[]): CullSpots {
  const set = new SpotSet(boxes.length)
  const flat = new Float32Array(boxes.length * 6)
  boxes.forEach((b, i) => {
    b.min.toArray(flat, i * 6)
    b.max.toArray(flat, i * 6 + 3)
  })
  // Keyed by the place, so a layer made again takes its units back.
  const keys = boxes.map((_, i) => `spot|${name}|${flat.subarray(i * 6, i * 6 + 6).join()}`)
  set.unitOf = registerCullBatch(set, name, { keys, triangles: new Uint32Array(boxes.length), boxes: flat })
  spotSets.add(set)
  return {
    set(i, object) {
      set.objects[i] = object
    },
    place(i, copy, source) {
      set.objects[i] = boxes[i].containsBox(posedBox(source, copy.position, copy.quaternion, copy.scale, REACH)) ? copy : null
    },
    clear() {
      set.objects.fill(null)
    },
    dispose() {
      spotSets.delete(set)
      set.objects.fill(null)
      unregisterCullBatch(set)
    },
  }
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
      for (let i = 0; i < unitOf.length; i++) if (visible[unitOf[i]] === 0) {
        hidden.push(target.pieces[i])
        const own = siblings.get(target.pieces[i])
        if (own) hidden.push(...own)
      }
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

function takeOff(o: THREE.Object3D): void {
  off.push(o)
  masks.push(o.layers.mask)
  o.layers.mask = 0
}

const takeOffTested = (o: THREE.Object3D): void => {
  const m = o as THREE.Mesh
  if (m.isMesh && depthTested(m)) takeOff(m)
}

/** showHidden puts every object `withoutHidden` took off its layers back on them. */
export function showHidden(): void {
  for (let i = off.length - 1; i >= 0; i--) off[i].layers.mask = masks[i]
  off.length = masks.length = 0
}

/** withoutHidden runs `render`, a render of the scene from the tested camera, without the draws that would show nothing. */
export function withoutHidden<T>(render: () => T): T {
  if (off.length > 0 || !mapCullState.enabled || mapCullState.capturing || (typeof window !== 'undefined' && window.__it3dMapPieces === false)) return render()
  for (const o of hiddenDraws()) takeOff(o)
  const visible = cullUnits.visible
  if (typeof window === 'undefined' || window.__it3dMapPieces !== 'own') for (const { objects, unitOf } of spotSets) {
    for (let i = 0; i < objects.length; i++) if (visible[unitOf[i]] === 0) objects[i]?.traverseVisible(takeOffTested)
  }
  try {
    return render()
  } finally {
    showHidden()
  }
}
