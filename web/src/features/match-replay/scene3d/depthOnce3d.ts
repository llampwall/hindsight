// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * depthOnce3d.ts: A MAP SURFACE WHOSE DEPTH IS ALREADY DRAWN DOES NOT WRITE IT AGAIN.
 *
 * WHY. The depth prepass (`depthPrepass3d`) draws the map's depth first so the card can turn a hidden
 * pixel away before shading it. But every map material carries the cutaway's clip plane (`mapCut3d`), at
 * rest or not, so its shader can discard, and a draw that can discard AND writes depth has to settle its
 * depth after shading. Without the write nothing is left to settle. Measured in a Live Fire fight (RTX
 * 3090, 1920 x 1080): 1.4 to 1.7 ms of the card's 17.5 a picture, in two runs of three rounds.
 *
 * THE RULE, read from the render's own list each time and never remembered: a material skips the write
 * when every opaque draw of it in this render has its depth copy in the same render, at the same place
 * and count. One draw without a copy (hidden copy, shared material, moved piece) and the material writes
 * as before. So the depth buffer ends the same, and the picture with it.
 *
 * A CUTOUT (the grass) whose copy cut the same holes is drawn at exactly the copy's depth besides: a card
 * in front of it whose hole shows it would pass a nearer-or-equal test, be shaded and then thrown away.
 *
 * WHEN. In the main scene pass alone (`withDepthOnce`), from the first depth copy drawn (three's list is
 * complete by then) to the end of that render, where every write is given back. The console's `depthOnce`
 * knob turns it off for an A/B.
 */
import * as THREE from 'three'

/** `on`: the `depthOnce` knob. `skipped`: materials that skipped the write in the last main scene pass. */
export const depthOnceState = { on: true, skipped: 0 }

const sourceOf = new WeakMap<THREE.Object3D, THREE.Mesh>()

/** noteCopy: `copy` draws the depth of `source`. */
export function noteCopy(copy: THREE.Mesh, source: THREE.Mesh): void { sourceOf.set(copy, source) }

const cutCopies = new WeakSet<THREE.Object3D>()

/** noteCutCopy: `copy` cuts its source's holes. */
export function noteCutCopy(copy: THREE.Mesh): void { cutCopies.add(copy) }

interface Item { object: THREE.Object3D; material: THREE.Material }

/** Does `copy` draw exactly what `source` draws in this render? A batch copy reads its source's own lists. */
function sameDraw(copy: THREE.Mesh, source: THREE.Mesh): boolean {
  if (copy.geometry !== source.geometry || !copy.matrixWorld.equals(source.matrixWorld)) return false
  const a = copy as THREE.InstancedMesh, b = source as THREE.InstancedMesh
  return b.isInstancedMesh !== true || (a.count === b.count && a.instanceMatrix === b.instanceMatrix)
}

const covered = new Set<THREE.Object3D>()
const coveredCut = new Set<THREE.Object3D>()

/** Its one plain copy says nothing of its holes, nor a cut copy of a surface without any. */
function mayRest(m: THREE.Material, cut: boolean): boolean {
  if (!m.depthWrite || !m.depthTest || m.polygonOffset || m.depthFunc !== THREE.LessEqualDepth) return false
  return cut ? m.alphaTest > 0 : m.side === THREE.FrontSide && !(m.alphaTest > 0)
}

/** depthKnown: the materials of a render's opaque list whose every draw has its depth copy in that list. Pure. */
export function depthKnown(opaque: readonly Item[], out: Set<THREE.Material> = new Set()): Set<THREE.Material> {
  out.clear()
  covered.clear()
  coveredCut.clear()
  for (const { object } of opaque) {
    const source = sourceOf.get(object)
    if (source !== undefined && sameDraw(object as THREE.Mesh, source)) (cutCopies.has(object) ? coveredCut : covered).add(source)
  }
  if (covered.size === 0 && coveredCut.size === 0) return out
  for (const { object, material: m } of opaque) {
    if ((covered.has(object) && mayRest(m, false)) || (coveredCut.has(object) && mayRest(m, true))) out.add(m)
  }
  for (const { object, material } of opaque) if (!covered.has(object) && !coveredCut.has(object)) out.delete(material)
  covered.clear()
  coveredCut.clear()
  return out
}

let waiting = false
const skipping = new Set<THREE.Material>()

/** The depth copies' material hook: the first one drawn in the pass finds the materials and stops their writes. */
export function depthOnceHook(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
  if (!waiting) return
  waiting = false
  // The outermost render's list: the main scene pass is never drawn inside another render.
  const lists = renderer.renderLists as unknown as { get(s: THREE.Scene, depth: number): { opaque: Item[] } }
  for (const m of depthKnown(lists.get(scene, 0).opaque, skipping)) {
    m.depthWrite = false
    if (m.alphaTest > 0) m.depthFunc = THREE.EqualDepth
  }
  depthOnceState.skipped = skipping.size
}

/** withDepthOnce runs `render`, the main scene pass's one render, and gives every write back after it. */
export function withDepthOnce<T>(render: () => T): T {
  waiting = depthOnceState.on
  depthOnceState.skipped = 0
  try { return render() } finally {
    waiting = false
    // As `mayRest` found them.
    for (const m of skipping) {
      m.depthWrite = true
      m.depthFunc = THREE.LessEqualDepth
    }
    skipping.clear()
  }
}