// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * drawItems3d.ts: ONE ENTRY PER DRAWN THING, KEPT.
 *
 * WHY. For each render three asks every object of its scene again: which layers it is on, where its bounding ball stands in the
 * world, whether the camera sees that, how far away it is; and it writes the answers into the entries of its draw list, which
 * belong to the list and stand for another object the next time. In a picture nearly all of those answers are the last one's:
 * most of a scene does not move, only the camera does.
 *
 * WHAT IT DOES. A mesh (a line, a set of points) keeps its entry for good (`it3dItem`), with its world matrix and its ball as they
 * were last seen and the ball in the world. Each render compares both, number by number, and works out again only what moved;
 * then the camera's six planes and the depth are a few sums over numbers in a row. The tests, the sums and their order are
 * three's (r170 `projectObject`, `Frustum.intersectsObject`), so the lists hold the same things in the same order at the same
 * depths; `mode` 1 of `shownLists` compares each with three's own answer. What is no such object (a light, a sprite, a mesh with
 * several materials) goes through three's function.
 *
 * The draw itself finds its record on the entry (`flatDraw3d`).
 */
import * as THREE from 'three'

import { shownLists } from './shownChildren3d'

/** What three's lists hold: its own entries, which pass from object to object, and ours. */
export interface ListItem {
  id: number | null
  object: THREE.Object3D
  geometry: THREE.BufferGeometry
  material: THREE.Material
  groupOrder: number
  renderOrder: number
  z: number
  group: { start: number; count: number } | null
}
export interface RenderLists { opaque: ListItem[]; transmissive: ListItem[]; transparent: ListItem[] }

/** Where in `at`: the world matrix (from 0), the ball in the object's own space, its center as the depth is taken from it, the ball in the world. */
const BALL = 16, CENTER = 20, WORLD = 24, SIZE = 28

export class DrawItem implements ListItem {
  id: number
  object: THREE.Object3D
  geometry: THREE.BufferGeometry
  material: THREE.Material
  groupOrder = 0
  renderOrder = 0
  z = 0.5
  group = null
  it3dProgram: string | number = 0
  it3dMerged: number | undefined = undefined
  it3dMaterial = 0
  readonly at = new Float64Array(SIZE).fill(NaN)
  /** Whether the world matrix turns the faces over (three's determinant): 0 no, 1 yes, -1 not asked since it moved. */
  turned = -1
  /** The world matrix is the one that leaves everything where it is, as on nearly all of a map. */
  unmoved = false
  /** The draw's record (`flatDraw3d`). */
  rec: unknown = null

  constructor(object: Drawn, material: THREE.Material) {
    this.id = object.id
    this.object = object
    this.geometry = object.geometry
    this.material = material
  }

  /** put: another world matrix, or another ball. */
  put(world: THREE.Matrix4, ball: THREE.Sphere): void {
    const { at } = this, e = world.elements, { x, y, z } = ball.center
    let unmoved = true
    for (let i = 0; i < 16; i++) { at[i] = e[i]; if (e[i] !== (i % 5 === 0 ? 1 : 0)) unmoved = false }
    this.unmoved = unmoved
    this.turned = -1
    at[BALL] = x; at[BALL + 1] = y; at[BALL + 2] = z; at[BALL + 3] = ball.radius
    const cx = e[0] * x + e[4] * y + e[8] * z + e[12], cy = e[1] * x + e[5] * y + e[9] * z + e[13], cz = e[2] * x + e[6] * y + e[10] * z + e[14], cw = e[3] * x + e[7] * y + e[11] * z + e[15]
    at[CENTER] = cx; at[CENTER + 1] = cy; at[CENTER + 2] = cz; at[CENTER + 3] = cw
    const w = 1 / cw
    at[WORLD] = cx * w; at[WORLD + 1] = cy * w; at[WORLD + 2] = cz * w; at[WORLD + 3] = ball.radius * world.getMaxScaleOnAxis()
  }

  /** move: the world matrix alone, written by the thing's own render hook after the camera looked for it: the ball is looked at again next time. */
  move(world: THREE.Matrix4): void {
    const e = world.elements
    this.unmoved = true
    for (let i = 0; i < 16; i++) { this.at[i] = e[i]; if (e[i] !== (i % 5 === 0 ? 1 : 0)) this.unmoved = false }
    this.turned = -1
    this.at[BALL] = NaN
  }

  /** stands: the world matrix is still the one put last. */
  stands(world: THREE.Matrix4): boolean {
    const { at } = this, e = world.elements
    return e[12] === at[12] && e[13] === at[13] && e[14] === at[14] && e[0] === at[0] && e[1] === at[1] && e[2] === at[2] && e[4] === at[4] && e[5] === at[5] && e[6] === at[6]
      && e[8] === at[8] && e[9] === at[9] && e[10] === at[10] && e[3] === at[3] && e[7] === at[7] && e[11] === at[11] && e[15] === at[15]
  }
}

interface Drawn extends THREE.Object3D {
  geometry: THREE.BufferGeometry
  material: THREE.Material | THREE.Material[]
  isMesh?: boolean
  isLine?: boolean
  isPoints?: boolean
  boundingSphere?: THREE.Sphere | null
  computeBoundingSphere?(): void
  it3dVisible?: boolean
  it3dItem: DrawItem | null
}
type ProjectOne = (object: THREE.Object3D, camera: THREE.Camera, groupOrder: number, sortObjects: boolean, alone: boolean) => void

/** The camera's six planes in a row. */
const planes = new Float64Array(24)

/**
 * projectItems: what `camera` sees of `draws`, into `lists`, in three's order. `update` puts an object's geometry on the card,
 * `one` is three's own way for one object, `check` compares the two for every entry.
 */
export function projectItems(draws: readonly THREE.Object3D[], camera: THREE.Camera, lists: RenderLists, frustum: THREE.Frustum, screen: THREE.Matrix4, update: (object: THREE.Object3D) => unknown, one: ProjectOne, check: boolean): void {
  const { mask } = camera.layers, { opaque, transmissive, transparent } = lists, p = planes
  for (let i = 0, k = 0; i < 6; i++) {
    const { normal, constant } = frustum.planes[i]
    p[k++] = normal.x; p[k++] = normal.y; p[k++] = normal.z; p[k++] = constant
  }
  const s2 = screen.elements[2], s6 = screen.elements[6], s10 = screen.elements[10], s14 = screen.elements[14]
  for (let i = 0, l = draws.length; i < l; i++) {
    const o = draws[i] as Drawn
    if (o.it3dVisible === false || (o.layers.mask & mask) === 0) continue
    const material = o.material
    let item = o.it3dItem
    if (item === null || item.material !== material) {
      if (Array.isArray(material) || (o.isMesh !== true && o.isLine !== true && o.isPoints !== true)) { one(o, camera, 0, true, true); continue }
      if (item === null) o.it3dItem = item = new DrawItem(o, material)
      else item.material = material
    }
    const geometry = o.geometry
    let ball = o.boundingSphere
    if (ball === undefined) {
      if (geometry.boundingSphere === null) geometry.computeBoundingSphere()
      ball = geometry.boundingSphere!
    } else if (ball === null) {
      o.computeBoundingSphere!()
      ball = o.boundingSphere!
    }
    const { at } = item, c = ball.center
    if (!(item.stands(o.matrixWorld) && c.x === at[BALL] && c.y === at[BALL + 1] && c.z === at[BALL + 2] && ball.radius === at[BALL + 3])) item.put(o.matrixWorld, ball)
    let seen = true
    if (o.frustumCulled) {
      const x = at[WORLD], y = at[WORLD + 1], z = at[WORLD + 2], r = -at[WORLD + 3]
      seen = !(p[0] * x + p[1] * y + p[2] * z + p[3] < r || p[4] * x + p[5] * y + p[6] * z + p[7] < r || p[8] * x + p[9] * y + p[10] * z + p[11] < r
        || p[12] * x + p[13] * y + p[14] * z + p[15] < r || p[16] * x + p[17] * y + p[18] * z + p[19] < r || p[20] * x + p[21] * y + p[22] * z + p[23] < r)
    }
    if (seen) {
      update(o)
      item.geometry = geometry
      item.renderOrder = o.renderOrder
      item.z = s2 * at[CENTER] + s6 * at[CENTER + 1] + s10 * at[CENTER + 2] + s14 * at[CENTER + 3]
    }
    if (check) { compare(o, item, seen, lists, () => one(o, camera, 0, true, true)); continue }
    if (!seen || !material.visible) continue
    const to: ListItem[] = (material as THREE.MeshPhysicalMaterial).transmission > 0 ? transmissive : material.transparent === true ? transparent : opaque
    to.push(item)
  }
}

/** compare: three's own entry for the object against ours, which takes its place where the two agree. */
function compare(o: Drawn, item: DrawItem, seen: boolean, lists: RenderLists, three: () => void): void {
  const all = [lists.opaque, lists.transmissive, lists.transparent], before = all.map((l) => l.length)
  three()
  const at = all.findIndex((l, k) => l.length !== before[k]), theirs = at < 0 ? null : all[at][all[at].length - 1]
  const m = item.material as THREE.MeshPhysicalMaterial
  const ours = !seen || !m.visible ? -1 : m.transmission > 0 ? 1 : m.transparent === true ? 2 : 0
  const same = at === ours && (theirs === null || (theirs.object === o && theirs.geometry === item.geometry && theirs.material === item.material && Object.is(theirs.z, item.z) && theirs.renderOrder === item.renderOrder && theirs.groupOrder === 0 && theirs.group === null))
  const said = shownLists!
  said.checked++
  if (!same) { const name = `entry of ${o.name || o.type}`; said.faults[name] = (said.faults[name] ?? 0) + 1 } else if (at >= 0) all[at][all[at].length - 1] = item
}
