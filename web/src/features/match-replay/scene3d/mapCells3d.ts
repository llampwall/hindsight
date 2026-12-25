// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapCells3d.ts — THE MERGED MAP DRAWN BY CELL (docs/design/hidden-map-culling.md, 2b).
 *
 * The map's merged meshes (`layeredBatch3d`), their depth prepass and their back faces each span the
 * whole map, so nothing ever dropped a triangle of them: Live Fire drew 3.3 M three times a frame,
 * of which the first-person view can see 16 to 32% (2026-12-22, 2 m cells against the live depth).
 *
 * `orderByCell` sorts a draw-only index by the cell its triangles lie in (before the upload that
 * empties it, `indexRelease3d`), so a cell is one index range. Each cell is a unit of the depth
 * pyramid's test (`cullUnits`, `mapCullPyramid3d`), beside the instanced batches' placed objects: same
 * boxes, same inflation, same rules on a camera cut and in the clip export. The front, its prepass and
 * the back of one node share their cells' units (`cellKeys`).
 *
 * Drawing needs no change to three and no new program: `onBeforeRender` sets the geometry's draw range
 * to the first visible range, three draws it, and `onAfterRender` draws the others in one
 * `multiDrawElementsWEBGL` with that draw's program, buffers and state still bound, then puts the
 * range back. Only the main scene pass and the exposure meter are cut (`mapCull3d`): every other render
 * (probes, minimap, top-down, shadows, the outline mask) finds the full range.
 */
import * as THREE from 'three'

import { markPure } from './flatDraw3d'
import { cullUnits, mapCullState, registerCullBatch, unregisterCullBatch, type CullTarget } from './mapCull3d'

/** The cell's side, in the map's meters: 4 m kept 21 to 38% of Live Fire's fight, 2 m 16 to 32%. */
export const CELL_SIZE = 2
/** A mesh of fewer triangles is drawn whole. */
export const CELLS_MIN_TRIANGLES = 20_000
/** A hidden gap of fewer indices than this is drawn, so two ranges become one. */
export const JOIN_GAP = 384
/** The grid's cells at most (the cell grows past it: a stray far vertex must not make a huge grid). */
const MAX_GRID = 1 << 22

/** The cells of an ordered index: each one's range and box, in the geometry's own frame. */
export interface GeometryCells {
  /** The cell's place on the grid ("x,y,z"), the same for every index over the same vertices and size. */
  keys: string[]
  starts: Uint32Array
  counts: Uint32Array
  /** Local box per cell, 6 floats (min xyz, max xyz). */
  boxes: Float32Array
  /** The indices in all. */
  total: number
}

const cellsOf = new WeakMap<THREE.BufferGeometry, GeometryCells>()

/** geometryCells: the cells `orderByCell` gave a geometry, if any. */
export function geometryCells(geometry: THREE.BufferGeometry): GeometryCells | undefined {
  return cellsOf.get(geometry)
}

/** The factor that turns a stored component into its value (three's `denormalize`, a normalized integer). */
function componentScale(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): number {
  if (!a.normalized) return 1
  const array = a.array
  if (array instanceof Int16Array) return 1 / 32767
  if (array instanceof Uint16Array) return 1 / 65535
  if (array instanceof Int8Array) return 1 / 127
  if (array instanceof Uint8Array) return 1 / 255
  return 1
}

/** Interleaves the low 10 bits of three cell coordinates, so cells close in space are close in the index. */
function morton(x: number, y: number, z: number): number {
  let out = 0
  for (let b = 9; b >= 0; b--) out = out * 8 + ((((x >> b) & 1) << 2) | (((y >> b) & 1) << 1) | ((z >> b) & 1))
  return out
}

/**
 * orderByCell sorts `geometry`'s index by the cell of each triangle's center (`size`, in the geometry's
 * own units; a triangle's place among its cell's is kept) and remembers the cells. The geometry must own
 * its index, not yet uploaded, and have its bounding box. Null, and the index as it was, for a small mesh.
 */
export function orderByCell(geometry: THREE.BufferGeometry, size: number): GeometryCells | null {
  const index = geometry.index
  const position = geometry.getAttribute('position') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined
  const bounds = geometry.boundingBox
  if (!index || !position || !bounds || !(size > 0) || index.count < CELLS_MIN_TRIANGLES * 3) return null
  const extent = bounds.getSize(new THREE.Vector3())
  let side = size
  const cellsAt = (s: number) => (Math.floor(extent.x / s) + 1) * (Math.floor(extent.y / s) + 1) * (Math.floor(extent.z / s) + 1)
  while (cellsAt(side) > MAX_GRID || Math.max(extent.x, extent.y, extent.z) / side >= 1023) side *= 2
  const nx = Math.floor(extent.x / side) + 1
  const ny = Math.floor(extent.y / side) + 1
  const nz = Math.floor(extent.z / side) + 1
  // The grid's lines are the frame's own (not the box's corner): the front's and the back's cells agree.
  const x0 = Math.floor(bounds.min.x / side)
  const y0 = Math.floor(bounds.min.y / side)
  const z0 = Math.floor(bounds.min.z / side)
  const gx = nx + 1
  const gy = ny + 1
  const gz = nz + 1

  const interleaved = (position as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true
  const array = position.array as ArrayLike<number>
  const stride = interleaved ? (position as THREE.InterleavedBufferAttribute).data.stride : position.itemSize
  const offset = interleaved ? (position as THREE.InterleavedBufferAttribute).offset : 0
  const k = componentScale(position)
  const from = index.array as Uint16Array | Uint32Array
  const triangles = Math.floor(index.count / 3)
  const cell = new Int32Array(triangles)
  const slotOf = new Int32Array(gx * gy * gz).fill(-1)
  const slots: number[] = []
  const per: number[] = []
  const clamp = (v: number, n: number) => (v < 0 ? 0 : v >= n ? n - 1 : v)
  const third = k / (3 * side)
  for (let t = 0; t < triangles; t++) {
    const a = from[t * 3] * stride + offset
    const b = from[t * 3 + 1] * stride + offset
    const c = from[t * 3 + 2] * stride + offset
    const ix = clamp(Math.floor((array[a] + array[b] + array[c]) * third) - x0, gx)
    const iy = clamp(Math.floor((array[a + 1] + array[b + 1] + array[c + 1]) * third) - y0, gy)
    const iz = clamp(Math.floor((array[a + 2] + array[b + 2] + array[c + 2]) * third) - z0, gz)
    const g = (iz * gy + iy) * gx + ix
    let s = slotOf[g]
    if (s < 0) {
      s = slotOf[g] = slots.length
      slots.push(g)
      per.push(0)
    }
    cell[t] = s
    per[s]++
  }

  const at = (g: number): [number, number, number] => [g % gx, Math.floor(g / gx) % gy, Math.floor(g / (gx * gy))]
  const code = slots.map((g) => morton(...at(g)))
  const order = slots.map((_, s) => s).sort((p, q) => code[p] - code[q])
  const n = slots.length
  const keys = new Array<string>(n)
  const starts = new Uint32Array(n)
  const counts = new Uint32Array(n)
  const place = new Int32Array(n)
  const next = new Uint32Array(n)
  let start = 0
  order.forEach((s, c) => {
    const [x, y, z] = at(slots[s])
    keys[c] = `${x + x0},${y + y0},${z + z0}`
    place[s] = c
    starts[c] = start
    counts[c] = per[s] * 3
    next[c] = start
    start += per[s] * 3
  })

  const boxes = new Float32Array(n * 6)
  for (let c = 0; c < n; c++) {
    boxes.fill(Infinity, c * 6, c * 6 + 3)
    boxes.fill(-Infinity, c * 6 + 3, c * 6 + 6)
  }
  const Typed = from.constructor as new (length: number) => Uint16Array | Uint32Array
  const to = new Typed(index.count)
  for (let t = 0; t < triangles; t++) {
    const c = place[cell[t]]
    let o = next[c]
    const b6 = c * 6
    for (let v = 0; v < 3; v++) {
      const i = from[t * 3 + v]
      to[o++] = i
      const p = i * stride + offset
      for (let d = 0; d < 3; d++) {
        const w = array[p + d] * k
        if (w < boxes[b6 + d]) boxes[b6 + d] = w
        if (w > boxes[b6 + 3 + d]) boxes[b6 + 3 + d] = w
      }
    }
    next[c] = o
  }
  index.array = to
  const cells: GeometryCells = { keys, starts, counts, boxes, total: index.count }
  cellsOf.set(geometry, cells)
  return cells
}

/** The ranges a draw takes: first index and count each, `n` of them. */
export interface DrawRanges {
  starts: Int32Array
  counts: Int32Array
  n: number
  /** The indices drawn (joined gaps included). */
  drawn: number
}

/**
 * visibleRanges writes the ranges of the cells whose unit is visible, in index order, two of them
 * joined when what lies between is under `JOIN_GAP`.
 */
export function visibleRanges(cells: Pick<GeometryCells, 'starts' | 'counts'>, unitOf: Int32Array, visible: Uint8Array, out: DrawRanges): DrawRanges {
  let n = 0
  let drawn = 0
  let end = -Infinity
  for (let c = 0; c < cells.starts.length; c++) {
    if (visible[unitOf[c]] === 0) continue
    const start = cells.starts[c]
    const count = cells.counts[c]
    if (n > 0 && start - end < JOIN_GAP) {
      drawn += start + count - end
      out.counts[n - 1] = start + count - out.starts[n - 1]
    } else {
      out.starts[n] = start
      out.counts[n] = count
      drawn += count
      n++
    }
    end = start + count
  }
  out.n = n
  out.drawn = drawn
  return out
}

/** The console's switch (`window.__it3dMapCells = false`): the merged map whole again, for a pair. */
declare global {
  interface Window {
    __it3dMapCells?: boolean
  }
}

/** One node's cells joined to the units, and the ranges its draws take (the front's and its prepass's are one). */
export class CellDraw implements CullTarget {
  armed = false
  private readonly cells: GeometryCells
  private readonly unitOf: Int32Array
  private readonly ranges: DrawRanges
  private readonly byteOffsets: Int32Array
  private readonly bytes: number
  private builtAt = -1

  /** `mesh`: a mesh whose geometry `orderByCell` sorted, placed (its world matrix is read here). */
  constructor(mesh: THREE.Mesh, name: string) {
    const cells = cellsOf.get(mesh.geometry)
    if (!cells) throw new Error('a cell draw of a geometry without cells')
    this.cells = cells
    this.bytes = (mesh.geometry.index as THREE.BufferAttribute).array.BYTES_PER_ELEMENT
    mesh.updateWorldMatrix(true, false)
    const world = mesh.matrixWorld.elements.map((v) => v.toFixed(4)).join(',')
    const n = cells.keys.length
    const boxes = new Float32Array(n * 6)
    const triangles = new Uint32Array(n)
    const box = new THREE.Box3()
    for (let c = 0; c < n; c++) {
      box.min.fromArray(cells.boxes, c * 6)
      box.max.fromArray(cells.boxes, c * 6 + 3)
      box.applyMatrix4(mesh.matrixWorld)
      box.min.toArray(boxes, c * 6)
      box.max.toArray(boxes, c * 6 + 3)
      triangles[c] = cells.counts[c] / 3
    }
    this.unitOf = registerCullBatch(this, name, { keys: cells.keys.map((k) => `cell|${world}|${k}`), triangles, boxes })
    this.ranges = { starts: new Int32Array(n), counts: new Int32Array(n), n: 0, drawn: 0 }
    this.byteOffsets = new Int32Array(n)
  }

  /** The ranges of the units as they stand (rebuilt when a flag moved). */
  current(): DrawRanges {
    if (this.builtAt !== cullUnits.version) {
      this.builtAt = cullUnits.version
      visibleRanges(this.cells, this.unitOf, cullUnits.visible, this.ranges)
      for (let i = 0; i < this.ranges.n; i++) this.byteOffsets[i] = this.ranges.starts[i] * this.bytes
    }
    return this.ranges
  }

  /** attach makes `mesh` (this geometry, this place) draw the visible cells in the passes that cut. */
  attach(mesh: THREE.Mesh): void {
    const geometry = mesh.geometry
    let cut: DrawRanges | null = null
    mesh.onBeforeRender = (_renderer, scene, _camera, _geometry, material) => {
      cut = null
      // three draws a see-through two-sided mesh twice between the hooks: whole.
      if (material.transparent && material.side === THREE.DoubleSide) return
      if (!scene || !mapCullState.enabled || mapCullState.capturing || !(mapCullState.mainPass || mapCullState.meterPass)) return
      if (typeof window !== 'undefined' && window.__it3dMapCells === false) return
      const r = this.current()
      if (r.drawn >= this.cells.total) return
      cut = r
      geometry.setDrawRange(r.n > 0 ? r.starts[0] : 0, r.n > 0 ? r.counts[0] : 0)
    }
    markPure(mesh.onBeforeRender)
    mesh.onAfterRender = (renderer) => {
      const r = cut
      if (!r) return
      cut = null
      geometry.setDrawRange(0, Infinity)
      if (r.n < 2) return
      // three's draw of the first range just ran: its program, vertex arrays, index and state are bound.
      const gl = renderer.getContext() as WebGL2RenderingContext
      const type = this.bytes === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT
      const multi = renderer.extensions.get('WEBGL_multi_draw') as WEBGL_multi_draw | null
      if (multi) multi.multiDrawElementsWEBGL(gl.TRIANGLES, r.counts, 1, type, this.byteOffsets, 1, r.n - 1)
      else for (let i = 1; i < r.n; i++) gl.drawElements(gl.TRIANGLES, r.counts[i], type, this.byteOffsets[i])
      renderer.info.update(r.drawn - r.counts[0], gl.TRIANGLES, 1)
    }
    markPure(mesh.onAfterRender)
  }

  dispose(): void {
    unregisterCullBatch(this)
  }
}

/** The cell draw of a mesh, so its prepass draws the same ranges (`depthPrepass3d`). */
const drawOf = new WeakMap<THREE.Mesh, CellDraw>()

/** localCellSize: `CELL_SIZE` in a placed mesh's own units (its world matrix's scale). */
export function localCellSize(mesh: THREE.Object3D): number {
  mesh.updateWorldMatrix(true, false)
  const s = mesh.matrixWorld.getMaxScaleOnAxis()
  return s > 0 ? CELL_SIZE / s : CELL_SIZE
}

/** drawByCell: `mesh`, whose geometry `orderByCell` sorted, draws by cell; null (whole) without cells. */
export function drawByCell(mesh: THREE.Mesh): CellDraw | null {
  if (!cellsOf.has(mesh.geometry)) return null
  const draw = new CellDraw(mesh, mesh.name)
  draw.attach(mesh)
  drawOf.set(mesh, draw)
  return draw
}

/** shareCells: `sibling`, on `source`'s geometry and place, draws the ranges `source` draws. */
export function shareCells(source: THREE.Mesh, sibling: THREE.Mesh): void {
  drawOf.get(source)?.attach(sibling)
}
