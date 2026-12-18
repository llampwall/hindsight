// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapCensus3d.ts — HOW MUCH OF THE MAP THE MAIN CAMERA ACTUALLY SEES (a diagnostics hook, called
 * on demand over CDP, never in the frame loop; docs/design/hidden-map-culling.md, step 1).
 *
 * `window.__it3dCellCensus({ cellSizes, inflate })`: every merged-map triangle gets a cell (its
 * centroid on a grid of `cellSize` metres). For the main camera's pose it reports, per cell size:
 *   - `frustum`: cells whose box (the bounds of their own triangles) intersects the view frustum;
 *   - `exact`: cells with at least one pixel in a cell-id render of the merged map (the map
 *     occludes itself, nothing else does);
 *   - `conservative`: cells whose box, grown by `inflate` metres, passes an occlusion query
 *     (ANY_SAMPLES_PASSED_CONSERVATIVE) against that render's depth, or holds the camera.
 * Each figure is a cell count and the merged-map front triangles in those cells. The instanced map
 * batches (every visible BatchedMesh but the prepass, back and shadow siblings) are counted beside
 * them (`instanced*`): each visible instance at the level it draws now is an item on the same grid,
 * and they occlude in both the id render and the queries. `levelCells` gives the same for the level
 * pick's own 8 m cells. Per instance (once per census, on the first row's depth, the same on every
 * row): `instancedFrustumInstances` (instance boxes in the frustum) and, of those,
 * `instancedConservativeInstances` / `...InstanceTriangles`: each instance's own world box (its current
 * level's bounds under its instance matrix, `instanceWorldBox`) grown by `inflate`, queried against the
 * map's depth like the cell boxes (renders of 2000, answers polled across frames, unresolved counted
 * visible: `instancedConservativeUnresolved`), or holding the camera.
 *
 * The id renders draw world-space, de-indexed triangles with the id on each vertex, in chunks of
 * 500k triangles (one draw each, freed after), never a draw per surface or cell: those renders froze
 * the app for 113 s and 148 s (its freeze records, 2026-12-17).
 *
 * `window.__it3dBackCensus({ cube })`: draws `structure-back` (backFaces3d) with a source-surface
 * id from the main camera's pose (six 90-degree views at its position with `cube: true`), with
 * the map's front surfaces in depth, and ACCUMULATES the back faces seen across calls: the share
 * of back-face triangles ever visible from the poses sampled. `.reset()` clears it. The instanced
 * map batches' backs (`batchedSibling`) are not counted (`batchBacksSkipped`).
 *
 * Both draw the hidden source surfaces (their CPU index is kept for raycasts; the merged meshes'
 * and back meshes' indexes are released after upload) into a temporary RGBA8 target at the
 * drawing-buffer size (the context's own `drawingBufferWidth/Height`: the app sizes the canvas
 * itself, so three's `getDrawingBufferSize` reads its 300x150 default) and read it back
 * synchronously, from a fresh camera at the live camera's world matrix and projection as they
 * stand (`censusCamera`; the live camera is never touched). Every temporary geometry, material and
 * target is disposed (shared vertex buffers taken off first), and the renderer's target,
 * viewport, clear color and autoClear are put back. The grid is built in slices that hand the
 * main thread back, and one census runs at a time (another call rejects with "census busy").
 * The cell census reports how the source filter went (`sourceBreakdown`), so 0 sources says which
 * test failed. Results also land on `window.__it3dCensusLast`.
 *
 * `window.__it3dCensusHide({ mode: 'exact' | 'conservative' | 'instanceConservative', cellSize? })`
 * measures the prize of culling the instanced batches (the plan's 2a) on a paused view: for every batch
 * the LAST cell census counted, it records each instance's visibility, then hides every instance visible
 * now and outside the chosen set: `exact`, instances with a pixel in the id render; `conservative`,
 * instances in a cell that passed (the row of `cellSize`, or the last row); `instanceConservative`,
 * instances whose own inflated box passed (no cell size). Returns { batches, hidden, hiddenTriangles,
 * keptTriangles }. `.restore()` puts back exactly the recorded visibility (the level pick owns it) and
 * does nothing when no hide is applied; a second hide, or a new cell census, restores first.
 * `setVisibleAt` raises three r170's `_visibilityChanged`, so each batch rebuilds its draw list on the
 * next render (`perObjectFrustumCulled` and `sortObjects` off or not); the prepass, back and shadow
 * siblings share the batch's instance table and list (`batchedSibling`), so they follow. The merged map
 * is not hidden. The sets live on the module state of the copy that ran the census.
 */
import * as THREE from 'three'

import { BACK_FACE_NAME, backSourcesOf } from './backFaces3d'
import { MERGED_MAP_NAME } from './layeredBatch3d'
import { drawersOf, drawnBy } from './surfaceProbe3d'

// ---- pure parts (unit-tested) ----

/** encodeId: a positive id (below 2^24) as the RGB bytes of an RGBA8 pixel; 0 is "nothing". */
export function encodeId(id: number): [number, number, number] {
  return [(id >> 16) & 255, (id >> 8) & 255, id & 255]
}

/** decodeId: the id an RGBA8 pixel's RGB bytes hold. */
export function decodeId(r: number, g: number, b: number): number {
  return (r << 16) | (g << 8) | b
}

/** idsInPixels: every non-zero id in an RGBA8 readback. */
export function idsInPixels(pixels: Uint8Array): Set<number> {
  const ids = new Set<number>()
  for (let i = 0; i < pixels.length; i += 4) {
    const id = decodeId(pixels[i], pixels[i + 1], pixels[i + 2])
    if (id !== 0) ids.add(id)
  }
  return ids
}

/** A vertex source: a position attribute (plain or interleaved). */
export interface PositionLike {
  count: number
  getX(i: number): number
  getY(i: number): number
  getZ(i: number): number
}

/** A surface to grid: its positions, triangle index and world matrix. */
export interface GridSurface {
  position: PositionLike
  index: ArrayLike<number>
  matrixWorld: THREE.Matrix4
}

/** One occupied cell: its grid key, its triangles' world bounds, and its triangle count. */
export interface Cell {
  key: string
  min: [number, number, number]
  max: [number, number, number]
  triangles: number
}

/** One surface's index re-sorted by cell: ranges of `index` (in index entries) each in one cell. */
export interface SurfaceRanges {
  index: Uint32Array
  ranges: { cell: number; start: number; count: number }[]
}

export interface CellGrid {
  cells: Cell[]
  surfaces: SurfaceRanges[]
  triangles: number
}

/** cellKeyOf: the grid cell of a point (cells of `size` metres, aligned on the origin). */
export function cellKeyOf(x: number, y: number, z: number, size: number): string {
  return `${Math.floor(x / size)},${Math.floor(y / size)},${Math.floor(z / size)}`
}

/**
 * buildCellGrid gives every triangle a cell by its world-space centroid, grows each cell's box over
 * its triangles' vertices (a cell's box can reach past its grid cube), and re-sorts each surface's
 * index by cell into contiguous ranges.
 */
export function buildCellGrid(surfaces: readonly GridSurface[], size: number): CellGrid {
  const builder = new CellGridBuilder(size)
  for (const s of surfaces) builder.add(s)
  return builder.grid()
}

/**
 * buildCellGridYielding: `buildCellGrid`, handing the main thread back (`pause`) every
 * `yieldEvery` triangles, so a page driven over CDP stays responsive on a multi-million-triangle map.
 */
export async function buildCellGridYielding(surfaces: readonly GridSurface[], size: number, pause: () => Promise<void>, yieldEvery = 250_000): Promise<CellGrid> {
  const builder = new CellGridBuilder(size)
  let since = 0
  for (const s of surfaces) {
    builder.add(s)
    since += Math.floor(s.index.length / 3)
    if (since >= yieldEvery) { since = 0; await pause() }
  }
  return builder.grid()
}

/** The grid, one surface at a time (see `buildCellGrid`). */
class CellGridBuilder {
  private readonly cells: Cell[] = []
  private readonly byKey = new Map<string, number>()
  private readonly v = new THREE.Vector3()
  private readonly out: SurfaceRanges[] = []
  private triangles = 0
  private readonly size: number
  constructor(size: number) { this.size = size }

  grid(): CellGrid {
    return { cells: this.cells, surfaces: this.out, triangles: this.triangles }
  }

  add(s: GridSurface): void {
    const { cells, byKey, v, size } = this
    const n = s.position.count
    const world = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) {
      v.set(s.position.getX(i), s.position.getY(i), s.position.getZ(i)).applyMatrix4(s.matrixWorld)
      world[i * 3] = v.x; world[i * 3 + 1] = v.y; world[i * 3 + 2] = v.z
    }
    const tris = Math.floor(s.index.length / 3)
    this.triangles += tris
    const cellOf = new Int32Array(tris)
    for (let t = 0; t < tris; t++) {
      const a = s.index[t * 3] * 3, b = s.index[t * 3 + 1] * 3, c = s.index[t * 3 + 2] * 3
      const key = cellKeyOf((world[a] + world[b] + world[c]) / 3, (world[a + 1] + world[b + 1] + world[c + 1]) / 3, (world[a + 2] + world[b + 2] + world[c + 2]) / 3, size)
      let ci = byKey.get(key)
      if (ci === undefined) {
        ci = cells.length
        byKey.set(key, ci)
        cells.push({ key, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], triangles: 0 })
      }
      const cell = cells[ci]
      cell.triangles++
      for (const p of [a, b, c]) {
        for (let k = 0; k < 3; k++) {
          const x = world[p + k]
          if (x < cell.min[k]) cell.min[k] = x
          if (x > cell.max[k]) cell.max[k] = x
        }
      }
      cellOf[t] = ci
    }
    // The surface's triangles grouped by cell (a counting sort over the surface's own cells, in
    // order of first appearance), so each cell is one range.
    const local = new Map<number, number>()
    const localOf = new Int32Array(tris)
    for (let t = 0; t < tris; t++) {
      let l = local.get(cellOf[t])
      if (l === undefined) { l = local.size; local.set(cellOf[t], l) }
      localOf[t] = l
    }
    const counts = new Uint32Array(local.size)
    for (let t = 0; t < tris; t++) counts[localOf[t]]++
    const ranges: SurfaceRanges['ranges'] = []
    const next = new Uint32Array(local.size)
    let start = 0
    for (const [cell, l] of local) {
      ranges.push({ cell, start: start * 3, count: counts[l] * 3 })
      next[l] = start
      start += counts[l]
    }
    const index = new Uint32Array(tris * 3)
    for (let t = 0; t < tris; t++) {
      const k = next[localOf[t]]++ * 3
      index[k] = s.index[t * 3]; index[k + 1] = s.index[t * 3 + 1]; index[k + 2] = s.index[t * 3 + 2]
    }
    this.out.push({ index, ranges })
  }
}

/** The size of the drawing buffer the census draws at: the context's own, never three's `_width`/`_height`. */
export function censusSize(gl: { drawingBufferWidth: number; drawingBufferHeight: number }): { width: number; height: number } {
  return { width: Math.max(1, Math.floor(gl.drawingBufferWidth)), height: Math.max(1, Math.floor(gl.drawingBufferHeight)) }
}

/** The camera facts the census reads (a live PerspectiveCamera is one). */
export interface CameraLike {
  fov: number
  aspect: number
  near: number
  far: number
  projectionMatrix: THREE.Matrix4
  projectionMatrixInverse: THREE.Matrix4
  matrixWorld: THREE.Matrix4
}

/**
 * censusCamera: a fresh camera at the live camera's pose and projection AS THEY STAND (its
 * `matrixWorld` and `projectionMatrix`, which the app may write itself, as the first-person rig
 * does). Nothing on the live camera is read through `updateMatrixWorld`, written, or cloned.
 */
export function censusCamera(live: CameraLike): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(live.fov, live.aspect, live.near, live.far)
  cam.projectionMatrix.copy(live.projectionMatrix)
  cam.projectionMatrixInverse.copy(live.projectionMatrixInverse)
  cam.matrixAutoUpdate = false
  cam.matrix.copy(live.matrixWorld)
  cam.matrix.decompose(cam.position, cam.quaternion, cam.scale)
  cam.matrixWorld.copy(live.matrixWorld)
  cam.matrixWorldInverse.copy(live.matrixWorld).invert()
  cam.layers.enableAll()
  return cam
}

/**
 * withTimeout settles with `promise`, or rejects with `<label> timed out` after `ms`. A census wait
 * that never settles (on the app, 2026-12-17, one call waited more than 10 minutes with the page
 * otherwise responsive) must fail with its stage named, never hang.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms) })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/** The census stage in progress (`window.__it3dCensusStage`), for a reader polling a long call. */
function stage(name: string): void {
  if (typeof window !== 'undefined') window.__it3dCensusStage = `${name} ${Math.round(performance.now())}`
}

/** A whole census call's limit: past it the call fails and the gate opens again. */
const CENSUS_LIMIT_MS = 240_000

/**
 * One census at a time: a call while another runs rejects at once with "census busy". A call that
 * outlives `limitMs` rejects and frees the gate (its work may still finish in the background; its
 * result is dropped).
 */
export class CensusGate {
  private busy = false
  private readonly limitMs: number
  constructor(limitMs = CENSUS_LIMIT_MS) {
    this.limitMs = limitMs
  }
  get running(): boolean {
    return this.busy
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('census busy')
    this.busy = true
    try {
      return await withTimeout(fn(), this.limitMs, 'census')
    } finally {
      this.busy = false
    }
  }
}

/** The back-face accumulation: every source surface seen from any sampled pose. */
export class BackSeen {
  calls = 0
  private readonly seen = new Map<string, number>()
  /** add records the surfaces seen in one call (key, triangles). */
  add(seen: Iterable<[string, number]>): void {
    this.calls++
    for (const [key, triangles] of seen) this.seen.set(key, triangles)
  }
  reset(): void {
    this.calls = 0
    this.seen.clear()
  }
  /** summary against the surfaces present now (keys and triangles). */
  summary(present: ReadonlyMap<string, number>): BackCensusResult {
    let seenIds = 0, seenTriangles = 0, totalTriangles = 0
    for (const [key, triangles] of present) {
      totalTriangles += triangles
      if (this.seen.has(key)) { seenIds++; seenTriangles += triangles }
    }
    return { calls: this.calls, seenIds, totalIds: present.size, seenTriangles, totalTriangles, share: totalTriangles > 0 ? seenTriangles / totalTriangles : 0, batchBacksSkipped: 0, unreadable: 0 }
  }
}

/**
 * The tables three r170's BatchedMesh keeps per instance and per geometry, read directly (a census
 * copy run live bundles its own three, so the app's batches are read through their fields).
 */
export interface BatchTables {
  _instanceInfo: readonly { active: boolean; visible: boolean; geometryIndex: number }[]
  _geometryInfo: readonly { active?: boolean; start: number; count: number }[]
}

/**
 * instanceRangeOf: the index range (in index entries of the batch's shared index) instance `i` draws
 * NOW (its current geometry, the level the pick chose), or null when it draws nothing (inactive,
 * hidden, or an empty or removed geometry).
 */
export function instanceRangeOf(t: BatchTables, i: number): { geometryId: number; start: number; count: number } | null {
  const info = t._instanceInfo[i]
  if (!info || !info.active || !info.visible) return null
  const g = t._geometryInfo[info.geometryIndex]
  if (!g || g.active === false || g.start < 0) return null
  const count = g.count - (g.count % 3)
  return count > 0 ? { geometryId: info.geometryIndex, start: g.start, count } : null
}

/** An item with a world box and a triangle count (one instance drawing its current geometry). */
export interface BoxItem {
  min: [number, number, number]
  max: [number, number, number]
  triangles: number
}

/**
 * groupItemsByCell gives every item the cell of its box centre (`cellKeyOf`; `prefix` keeps groups
 * apart, as each level batch has its own cells) and grows each cell's box over its items' boxes.
 */
export function groupItemsByCell(items: readonly BoxItem[], size: number, prefix?: (i: number) => string): { cells: Cell[]; cellOf: Int32Array } {
  const cells: Cell[] = []
  const byKey = new Map<string, number>()
  const cellOf = new Int32Array(items.length)
  items.forEach((it, i) => {
    const key = (prefix ? `${prefix(i)}|` : '') + cellKeyOf((it.min[0] + it.max[0]) / 2, (it.min[1] + it.max[1]) / 2, (it.min[2] + it.max[2]) / 2, size)
    let ci = byKey.get(key)
    if (ci === undefined) {
      ci = cells.length
      byKey.set(key, ci)
      cells.push({ key, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], triangles: 0 })
    }
    const c = cells[ci]
    c.triangles += it.triangles
    for (let k = 0; k < 3; k++) {
      if (it.min[k] < c.min[k]) c.min[k] = it.min[k]
      if (it.max[k] > c.max[k]) c.max[k] = it.max[k]
    }
    cellOf[i] = ci
  })
  return { cells, cellOf }
}

/**
 * instanceWorldBox: an instance's world-space box, from its current geometry's local bounds under its
 * world matrix (the instance matrix times the batch's `matrixWorld`; the eight corners transformed),
 * grown by `inflate` metres on every side. An empty local box stays empty.
 */
export function instanceWorldBox(local: THREE.Box3, matrix: THREE.Matrix4, inflate = 0, out = new THREE.Box3()): THREE.Box3 {
  out.copy(local).applyMatrix4(matrix)
  return inflate > 0 && !out.isEmpty() ? out.expandByScalar(inflate) : out
}

/**
 * setsByBatch: the picked items (indexes into `items`) as one set of instance ids per batch, the shape
 * `__it3dCensusHide` keeps (every mode hides the instances visible now and outside its batch's set).
 */
export function setsByBatch(batchCount: number, items: readonly { batch: number; instance: number }[], picked: Iterable<number>): Set<number>[] {
  const sets = Array.from({ length: batchCount }, () => new Set<number>())
  for (const i of picked) {
    const it = items[i]
    if (it) sets[it.batch].add(it.instance)
  }
  return sets
}

/**
 * TriangleChunker: world-space triangles, de-indexed, each vertex carrying its id as RGB bytes, in
 * fixed buffers of `maxTriangles`. A chunk is ONE draw: the id renders were one draw group per
 * surface per cell (and one mesh per back surface), and the app froze for 113 s and 148 s inside
 * them (its freeze records, 2026-12-17). A full chunk is drawn and the buffers reused (`reset`).
 */
export class TriangleChunker {
  readonly position: Float32Array
  readonly color: Uint8Array
  triangles = 0
  readonly maxTriangles: number
  constructor(maxTriangles: number) {
    this.maxTriangles = maxTriangles
    this.position = new Float32Array(maxTriangles * 9)
    this.color = new Uint8Array(maxTriangles * 9)
  }
  get full(): boolean {
    return this.triangles >= this.maxTriangles
  }
  /** add one triangle (three world-space vertices) drawn in `id`. */
  add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, id: number): void {
    const o = this.triangles * 9
    const p = this.position
    p[o] = ax; p[o + 1] = ay; p[o + 2] = az
    p[o + 3] = bx; p[o + 4] = by; p[o + 5] = bz
    p[o + 6] = cx; p[o + 7] = cy; p[o + 8] = cz
    const [r, g, b] = encodeId(id)
    for (let v = 0; v < 9; v += 3) { this.color[o + v] = r; this.color[o + v + 1] = g; this.color[o + v + 2] = b }
    this.triangles++
  }
  reset(): void {
    this.triangles = 0
  }
}

/**
 * The per-instance visibility a hide writes (three r170 BatchedMesh's `getVisibleAt`/`setVisibleAt`;
 * `setVisibleAt` raises `_visibilityChanged`, so the batch's `onBeforeRender` rebuilds its draw list
 * on the next render even with `perObjectFrustumCulled` and `sortObjects` off).
 */
export interface VisibilityTarget {
  getVisibleAt(instanceId: number): boolean
  setVisibleAt(instanceId: number, visible: boolean): unknown
}

/** One batch's visibility as it stood before a hide (1 visible, 0 not), to put back. */
export interface HideRecord {
  target: VisibilityTarget
  visible: Uint8Array
}

/** One batch to hide in: its instance count, the instances to keep, and each instance's triangles now. */
export interface HideEntry {
  target: VisibilityTarget
  count: number
  keep: ReadonlySet<number>
  trianglesOf: (instanceId: number) => number
}

export interface HideTotals {
  batches: number
  hidden: number
  hiddenTriangles: number
  keptTriangles: number
}

/** instancesToHide: the instances visible now and not in `keep`. */
export function instancesToHide(target: VisibilityTarget, count: number, keep: ReadonlySet<number>): number[] {
  const out: number[] = []
  for (let i = 0; i < count; i++) if (target.getVisibleAt(i) && !keep.has(i)) out.push(i)
  return out
}

/** recordVisibility: every instance's visibility now. */
export function recordVisibility(target: VisibilityTarget, count: number): HideRecord {
  const visible = new Uint8Array(count)
  for (let i = 0; i < count; i++) visible[i] = target.getVisibleAt(i) ? 1 : 0
  return { target, visible }
}

/** restoreVisibility: puts back exactly the recorded visibility (writing only where it differs now). */
export function restoreVisibility(record: HideRecord): void {
  const { target, visible } = record
  for (let i = 0; i < visible.length; i++) {
    const was = visible[i] === 1
    if (target.getVisibleAt(i) !== was) target.setVisibleAt(i, was)
  }
}

/**
 * CensusHide: hides, per batch, every instance visible now and outside its keep set, after recording
 * each instance's visibility (the level pick, `levelBatch3d`, owns it: `restore` puts that record back,
 * never "all visible"). A second `apply` restores first; `restore` with nothing applied does nothing.
 * Meant for a paused view: a level pick that re-picks between apply and restore is overwritten by it.
 */
export class CensusHide {
  private records: HideRecord[] | null = null
  get applied(): boolean {
    return this.records !== null
  }
  apply(entries: readonly HideEntry[]): HideTotals {
    this.restore()
    const records: HideRecord[] = []
    const totals: HideTotals = { batches: entries.length, hidden: 0, hiddenTriangles: 0, keptTriangles: 0 }
    try {
      for (const e of entries) {
        records.push(recordVisibility(e.target, e.count))
        const hide = new Set(instancesToHide(e.target, e.count, e.keep))
        for (let i = 0; i < e.count; i++) {
          if (!e.target.getVisibleAt(i)) continue
          if (hide.has(i)) totals.hiddenTriangles += e.trianglesOf(i)
          else totals.keptTriangles += e.trianglesOf(i)
        }
        for (const i of hide) e.target.setVisibleAt(i, false)
        totals.hidden += hide.size
      }
    } catch (err) {
      for (let k = records.length - 1; k >= 0; k--) restoreVisibility(records[k])
      throw err
    }
    this.records = records
    return totals
  }
  /** Puts back the recorded visibility; false when nothing was applied. */
  restore(): boolean {
    const records = this.records
    if (!records) return false
    this.records = null
    // Last first: a later record of the same batch was taken after an earlier one's hides.
    for (let k = records.length - 1; k >= 0; k--) restoreVisibility(records[k])
    return true
  }
}

// ---- the hooks ----

export interface CellCensusRow {
  cellSize: number
  inflate: number
  totalCells: number
  totalTriangles: number
  frustumCells: number
  frustumTriangles: number
  exactCells: number
  exactTriangles: number
  conservativeCells: number
  conservativeTriangles: number
  /** Occlusion queries with no answer after the wait (counted visible). */
  unresolvedQueries: number
  /**
   * The instanced map batches (`instancedItems`): each visible instance at its current level is an
   * item, gridded by its box centre on the same cells; the same four figures in cells and triangles.
   */
  instancedCells: number
  instancedTriangles: number
  instancedFrustumCells: number
  instancedFrustumTriangles: number
  instancedExactCells: number
  instancedExactTriangles: number
  instancedConservativeCells: number
  instancedConservativeTriangles: number
  /** Instances with at least one pixel in the id render, and their triangles. */
  instancesSeen: number
  instancesSeenTriangles: number
  /**
   * Per instance (independent of the row's cell size: one set of queries per census, against the same
   * depth every row lays): instances whose box intersects the frustum; of those, the ones whose own
   * world box grown by `inflate` passes an occlusion query against the map's depth (merged map and
   * instanced batches) or holds the camera, and their triangles; and their queries never answered
   * (counted visible). The figure that decides culling step 2a.
   */
  instancedFrustumInstances: number
  instancedConservativeInstances: number
  instancedConservativeInstanceTriangles: number
  instancedConservativeUnresolved: number
}

/**
 * The level batches' own pick cells (`plantBatch3d` buildLevelBatch: 8 m, per batch, by instance box
 * centre), the culling unit the plan would use. Rebuilt from the scene: the pick's `LevelCells` are not
 * reachable from it. INFERRED close: the pick boxes the finest geometry, this its current level.
 */
export interface LevelCellFigures {
  cells: number
  triangles: number
  frustumCells: number
  frustumTriangles: number
  exactCells: number
  exactTriangles: number
}

/**
 * How the source-surface filter went (each figure passes every test before it): hidden meshes,
 * those with drawers, those with a `merged-map` drawer, those with such a drawer whose chain is
 * visible, and those with a readable CPU index (the sources).
 */
export interface SourceBreakdown {
  hiddenMeshes: number
  withDrawers: number
  withMergedDrawer: number
  chainVisible: number
  readableIndex: number
}

export interface CellCensusResult {
  surfaces: number
  sourceBreakdown: SourceBreakdown
  width: number
  height: number
  camera: { position: [number, number, number]; direction: [number, number, number] }
  rows: CellCensusRow[]
  /** The instanced map batches read (visible, not a sibling), their drawn instances, and batches skipped (no readable index). */
  instanced: { batches: number; instances: number; triangles: number; unreadableBatches: number }
  /** The level batches' pick cells, from the first row's render (null without level batches). */
  levelCells: LevelCellFigures | null
  ms: number
}

export interface BackCensusResult {
  calls: number
  seenIds: number
  totalIds: number
  seenTriangles: number
  totalTriangles: number
  share: number
  /** Instanced map batches' backs, not counted. */
  batchBacksSkipped: number
  /** Back sources whose CPU index is gone, not counted. */
  unreadable: number
}

type BackCensusFn = ((opts?: { cube?: boolean }) => Promise<BackCensusResult>) & { reset(): void }

/** The sets `__it3dCensusHide` keeps visible. */
export type CensusHideMode = 'exact' | 'conservative' | 'instanceConservative'

const HIDE_MODES: readonly CensusHideMode[] = ['exact', 'conservative', 'instanceConservative']

/** What `__it3dCensusHide` did: the totals, the set used, and the cell size of a conservative cell set. */
export interface CensusHideResult extends HideTotals {
  mode: CensusHideMode
  cellSize: number | null
}

type CensusHideFn = ((opts: { mode: CensusHideMode; cellSize?: number }) => CensusHideResult) & { restore(): boolean }

declare global {
  interface Window {
    __it3dCellCensus?: (opts?: { cellSizes?: number[]; inflate?: number }) => Promise<CellCensusResult>
    __it3dBackCensus?: BackCensusFn
    __it3dCensusHide?: CensusHideFn
    __it3dCensusLast?: CellCensusResult | BackCensusResult
    /** The stage a census call is in, with the page clock (ms) when it began. */
    __it3dCensusStage?: string
    /** The app's lookups, for a census copy run live (see `deps`). */
    __it3dCensusDeps?: CensusDeps
  }
}

// The id rides on each vertex (`TriangleChunker`: bytes, normalized), so one material draws every id.
const ID_VERTEX = 'attribute vec3 idColor; varying vec3 vId; void main() { vId = idColor; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }'
const ID_FRAGMENT = 'varying vec3 vId; void main() { gl_FragColor = vec4(vId, 1.0); }'

function idMaterial(side: THREE.Side): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ vertexShader: ID_VERTEX, fragmentShader: ID_FRAGMENT, side, toneMapped: false, fog: false })
}

/** The back faces' id material: behind the fronts' depth at the same place (`polygonOffset`). */
function backIdMaterial(): THREE.ShaderMaterial {
  const m = idMaterial(THREE.BackSide)
  m.polygonOffset = true
  m.polygonOffsetFactor = 1
  m.polygonOffsetUnits = 1
  return m
}

/** The world positions of a surface's vertices, and whether its matrix mirrors (winding flips). */
function worldPositions(position: PositionLike, matrix: THREE.Matrix4): { world: Float32Array; mirrored: boolean } {
  const n = position.count
  const world = new Float32Array(n * 3)
  const v = new THREE.Vector3()
  for (let i = 0; i < n; i++) {
    v.set(position.getX(i), position.getY(i), position.getZ(i)).applyMatrix4(matrix)
    world[i * 3] = v.x; world[i * 3 + 1] = v.y; world[i * 3 + 2] = v.z
  }
  return { world, mirrored: matrix.determinant() < 0 }
}

/** Temp GPU memory per chunk: 500k triangles, 1.5 M vertices of 12 + 3 bytes (about 22 MB). */
const CHUNK_TRIANGLES = 500_000

/**
 * IdDrawer: triangles fed per side into chunkers, each full chunk drawn at once (one draw) into every
 * target from its camera, on top of what the targets hold, then its GPU copy freed. The renderer's
 * state is put back after every chunk and the main thread handed back, so the app's frames run
 * between chunks. One chunker per side at most (two, about 45 MB of CPU buffers).
 */
class IdDrawer {
  private readonly chunkers = new Map<THREE.Side, TriangleChunker>()
  draws = 0
  private readonly renderer: THREE.WebGLRenderer
  private readonly views: readonly { camera: THREE.Camera; target: THREE.WebGLRenderTarget }[]
  private readonly saved: Saved
  private materialFor: (side: THREE.Side) => THREE.Material
  constructor(renderer: THREE.WebGLRenderer, views: readonly { camera: THREE.Camera; target: THREE.WebGLRenderTarget }[], saved: Saved, materialFor: (side: THREE.Side) => THREE.Material) {
    this.renderer = renderer
    this.views = views
    this.saved = saved
    this.materialFor = materialFor
  }
  /** Draws with other materials from now on (the chunks pending are drawn first). */
  async use(materialFor: (side: THREE.Side) => THREE.Material): Promise<void> {
    await this.flushAll()
    this.materialFor = materialFor
  }
  chunker(side: THREE.Side): TriangleChunker {
    let c = this.chunkers.get(side)
    if (!c) this.chunkers.set(side, (c = new TriangleChunker(CHUNK_TRIANGLES)))
    return c
  }
  async flush(side: THREE.Side): Promise<void> {
    const c = this.chunkers.get(side)
    if (!c || c.triangles === 0) return
    const n = c.triangles * 9
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(c.position.subarray(0, n), 3))
    geometry.setAttribute('idColor', new THREE.BufferAttribute(c.color.subarray(0, n), 3, true))
    const mesh = new THREE.Mesh(geometry, this.materialFor(side))
    mesh.frustumCulled = false
    const scene = new THREE.Scene()
    scene.add(mesh)
    try {
      this.renderer.autoClear = false
      for (const { camera, target } of this.views) {
        this.renderer.setRenderTarget(target)
        this.renderer.render(scene, camera)
        this.draws++
      }
    } finally {
      restore(this.renderer, this.saved)
      scene.clear()
      geometry.dispose()
      c.reset()
    }
    await macrotask()
  }
  async flushAll(): Promise<void> {
    for (const side of [...this.chunkers.keys()]) await this.flush(side)
  }
  /** Feeds triangles `index[start .. start + count)` of world-space vertices, in `id`. */
  async feed(side: THREE.Side, world: Float32Array, index: ArrayLike<number>, start: number, count: number, id: number, mirrored: boolean): Promise<void> {
    const c = this.chunker(side)
    for (let k = start; k + 2 < start + count; k += 3) {
      const a = index[k] * 3
      let b = index[k + 1] * 3, d = index[k + 2] * 3
      if (mirrored) { const t = b; b = d; d = t }
      c.add(world[a], world[a + 1], world[a + 2], world[b], world[b + 1], world[b + 2], world[d], world[d + 1], world[d + 2], id)
      if (c.full) await this.flush(side)
    }
  }
}

/** Clears targets (color and depth) and puts the renderer back. */
function clearTargets(renderer: THREE.WebGLRenderer, targets: readonly THREE.WebGLRenderTarget[], saved: Saved): void {
  for (const t of targets) {
    renderer.setRenderTarget(t)
    renderer.setClearColor(0x000000, 0)
    renderer.clear(true, true, true)
  }
  restore(renderer, saved)
}

/** Names of meshes that share a batch's storage but are not more map (the prepass, the backs, the shadow casters). */
const SIBLING_NAMES = new Set([BACK_FACE_NAME, 'depth-prepass', 'instanced-shadow' /* plantBatch3d INSTANCED_SHADOW_NAME */])

/** The layer batches' name (`layerBatch3d` LAYER_BATCH_NAME): no level pick of their own. */
const LAYER_BATCH = 'layer-batch'

/** The level pick's cell side (`plantBatch3d` PLANT_CELL_SIZE). */
const LEVEL_CELL_SIZE = 8

interface InstancedBatch {
  batch: THREE.BatchedMesh
  side: THREE.Side
  position: PositionLike
  index: ArrayLike<number>
  leveled: boolean
}

/** One instance drawing its current geometry: its batch, index range, world matrix and box. */
interface InstancedItem extends BoxItem {
  batch: number
  /** The instance id in its batch. */
  instance: number
  start: number
  count: number
  matrix: THREE.Matrix4
  /** Its current geometry's local bounds (shared by the instances drawing that geometry). */
  local: THREE.Box3
}

/**
 * instancedItems: every visible instance of every visible map BatchedMesh (siblings skipped by name),
 * at the geometry it draws now. Read through the scene and three's BatchedMesh fields only.
 */
async function instancedItems(root: THREE.Object3D): Promise<{ batches: InstancedBatch[]; items: InstancedItem[]; unreadable: number }> {
  const found: THREE.BatchedMesh[] = []
  root.traverse((o) => {
    const b = o as unknown as THREE.BatchedMesh
    if (b.isBatchedMesh && !SIBLING_NAMES.has(o.name) && chainVisible(o)) found.push(b)
  })
  const batches: InstancedBatch[] = []
  const items: InstancedItem[] = []
  let unreadable = 0
  const local = new THREE.Matrix4()
  const box = new THREE.Box3()
  const v = new THREE.Vector3()
  for (const batch of found) {
    const position = batch.geometry.getAttribute('position') as PositionLike | undefined
    const index = batch.geometry.index
    if (!position || !index || index.array.length < index.count) { unreadable++; continue }
    const bi = batches.length
    batches.push({ batch, side: sideOf(batch as unknown as THREE.Mesh), position, index: index.array, leveled: batch.name !== LAYER_BATCH })
    const tables = batch as unknown as BatchTables
    // Each geometry's local box, from its index range (three's own `getBoundingBoxAt` caches on the batch).
    const bounds = new Map<number, THREE.Box3>()
    for (let i = 0; i < tables._instanceInfo.length; i++) {
      const range = instanceRangeOf(tables, i)
      if (!range) continue
      let lb = bounds.get(range.geometryId)
      if (!lb) {
        lb = new THREE.Box3()
        for (let k = range.start; k < range.start + range.count; k++) {
          const p = index.array[k]
          lb.expandByPoint(v.set(position.getX(p), position.getY(p), position.getZ(p)))
        }
        bounds.set(range.geometryId, lb)
      }
      batch.getMatrixAt(i, local)
      const matrix = new THREE.Matrix4().multiplyMatrices(batch.matrixWorld, local)
      instanceWorldBox(lb, matrix, 0, box)
      items.push({ batch: bi, instance: i, start: range.start, count: range.count, matrix, local: lb, min: box.min.toArray(), max: box.max.toArray(), triangles: range.count / 3 })
      if (items.length % 20_000 === 0) await macrotask()
    }
  }
  return { batches, items, unreadable }
}

/** Feeds every instanced item (its batch's vertices through its world matrix) to `drawer`, in `idOf(item)`. */
async function feedInstanced(drawer: IdDrawer, batches: readonly InstancedBatch[], items: readonly InstancedItem[], idOf: (i: number) => number): Promise<void> {
  const e = new Float32Array(16)
  const xyz = new Float32Array(9)
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const { position, index, side } = batches[it.batch]
    for (let k = 0; k < 16; k++) e[k] = it.matrix.elements[k]
    const mirrored = it.matrix.determinant() < 0
    const c = drawer.chunker(side)
    const id = idOf(i)
    for (let k = it.start; k + 2 < it.start + it.count; k += 3) {
      for (let j = 0; j < 3; j++) {
        const p = index[k + (mirrored && j > 0 ? 3 - j : j)]
        const x = position.getX(p), y = position.getY(p), z = position.getZ(p)
        xyz[j * 3] = e[0] * x + e[4] * y + e[8] * z + e[12]
        xyz[j * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
        xyz[j * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
      }
      c.add(xyz[0], xyz[1], xyz[2], xyz[3], xyz[4], xyz[5], xyz[6], xyz[7], xyz[8], id)
      if (c.full) await drawer.flush(side)
    }
  }
}

function chainVisible(o: THREE.Object3D | null): boolean {
  for (let n = o; n; n = n.parent) if (!n.visible) return false
  return o !== null
}

function sideOf(mesh: THREE.Mesh): THREE.Side {
  const m = mesh.material
  return !Array.isArray(m) && m.side === THREE.DoubleSide ? THREE.DoubleSide : THREE.FrontSide
}

function readableIndex(mesh: THREE.Mesh): ArrayLike<number> | null {
  const index = mesh.geometry.index
  return index && index.array.length >= index.count && index.count > 0 ? index.array : null
}

/**
 * The app's own lookups the census reads (which merged mesh draws a surface, which surfaces a back
 * mesh covers). The app build publishes them on `window.__it3dCensusDeps` at install; a copy of this
 * module bundled and run live (`node tools/live-scene.mjs mapCensus3d.ts "..."`) has its own, empty
 * module state, so it reads the app's through that handle. That lets the census be changed and rerun
 * on the running app without a rebuild.
 */
interface CensusDeps {
  drawersOf: typeof drawersOf
  drawnBy: typeof drawnBy
  backSourcesOf: typeof backSourcesOf
}

function deps(): CensusDeps {
  return (typeof window !== 'undefined' ? window.__it3dCensusDeps : undefined) ?? attributeDeps
}

/**
 * The lookups rebuilt from the scene alone, for a live copy run on a build that publishes none: a
 * merged mesh and a back mesh read their surfaces' own `position` attribute (`layeredBatch3d`
 * `drawOnce`, `backFaces3d`: grouped by that attribute), so a mesh drawing a surface is one that shares
 * it. Set by `scanByAttribute` before each call.
 */
let attributeScan: { merged: Map<unknown, THREE.Object3D[]>; backs: Map<unknown, THREE.Mesh[]> } | null = null

function scanByAttribute(root: THREE.Object3D): void {
  const merged = new Map<unknown, THREE.Object3D[]>()
  const backsByAttr = new Map<unknown, THREE.Object3D[]>()
  const surfaces: THREE.Mesh[] = []
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    const position = mesh.geometry?.getAttribute('position')
    if (!position) return
    if (mesh.name === MERGED_MAP_NAME) merged.set(position, [...(merged.get(position) ?? []), mesh])
    else if (mesh.name === BACK_FACE_NAME) backsByAttr.set(position, [...(backsByAttr.get(position) ?? []), mesh])
    else if (mesh.name !== 'depth-prepass') surfaces.push(mesh)
  })
  const backs = new Map<unknown, THREE.Mesh[]>()
  for (const s of surfaces) {
    for (const b of backsByAttr.get(s.geometry.getAttribute('position')) ?? []) backs.set(b, [...(backs.get(b) ?? []), s])
  }
  attributeScan = { merged, backs }
}

const attributeDeps: CensusDeps = {
  drawersOf: (mesh) => attributeScan?.merged.get((mesh as THREE.Mesh).geometry?.getAttribute('position')) ?? [],
  drawnBy: () => null,
  backSourcesOf: (mesh) => attributeScan?.backs.get(mesh),
}

/** The hidden surfaces a visible merged-map mesh draws (one traversal per call), and how the filter went. */
function mergedSources(scene: THREE.Object3D): { sources: THREE.Mesh[]; breakdown: SourceBreakdown } {
  if (deps() === attributeDeps) scanByAttribute(scene)
  const { drawersOf } = deps()
  const out: THREE.Mesh[] = []
  const breakdown: SourceBreakdown = { hiddenMeshes: 0, withDrawers: 0, withMergedDrawer: 0, chainVisible: 0, readableIndex: 0 }
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || mesh.visible) return
    breakdown.hiddenMeshes++
    const drawers = drawersOf(mesh)
    if (drawers.length === 0) return
    breakdown.withDrawers++
    const merged = drawers.filter((d) => d.name === MERGED_MAP_NAME)
    if (merged.length === 0) return
    breakdown.withMergedDrawer++
    if (!merged.some(chainVisible)) return
    breakdown.chainVisible++
    if (!readableIndex(mesh)) return
    breakdown.readableIndex++
    out.push(mesh)
  })
  return { sources: out, breakdown }
}

function disposeTemp(scene: THREE.Scene): void {
  const materials = new Set<THREE.Material>()
  const geometries = new Set<THREE.BufferGeometry>()
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    // The vertices belong to the source surface: removed before `dispose` so their GPU copy stays.
    if (mesh.userData.censusShared) for (const name of Object.keys(mesh.geometry.attributes)) mesh.geometry.deleteAttribute(name)
    geometries.add(mesh.geometry)
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (m) materials.add(m)
  })
  for (const g of geometries) g.dispose()
  for (const m of materials) m.dispose()
  scene.clear()
}

interface Saved { target: THREE.WebGLRenderTarget | null; face: number; level: number; clear: THREE.Color; alpha: number; autoClear: boolean }

function save(renderer: THREE.WebGLRenderer): Saved {
  return { target: renderer.getRenderTarget(), face: renderer.getActiveCubeFace(), level: renderer.getActiveMipmapLevel(), clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(), autoClear: renderer.autoClear }
}

function restore(renderer: THREE.WebGLRenderer, s: Saved): void {
  renderer.resetState()
  renderer.setRenderTarget(s.target, s.face, s.level)
  renderer.setClearColor(s.clear, s.alpha)
  renderer.autoClear = s.autoClear
}

function newTarget(w: number, h: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(w, h, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false })
}

/** compileCensus compiles the census programs once (one representative mesh each) before their first draw. */
async function compileCensus(renderer: THREE.WebGLRenderer, camera: THREE.Camera): Promise<void> {
  const scene = new THREE.Scene()
  const g = new THREE.BoxGeometry()
  g.setAttribute('idColor', new THREE.BufferAttribute(new Uint8Array(g.getAttribute('position').count * 3), 3, true))
  for (const m of [idMaterial(THREE.FrontSide), idMaterial(THREE.DoubleSide), backIdMaterial(), depthOnlyMaterial(THREE.FrontSide), boxMaterial()]) scene.add(new THREE.Mesh(g, m))
  try {
    // compileAsync never settled once on the app; past the limit the first draw links them instead.
    await withTimeout(renderer.compileAsync(scene, camera), 10_000, 'census compile').catch((e: unknown) => console.warn(`3D replay: ${String(e)}; linking at first draw`))
  } finally {
    disposeTemp(scene)
    g.dispose()
  }
}

function depthOnlyMaterial(side: THREE.Side): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ colorWrite: false, side })
}

function boxMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide })
}

function readIds(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, pixels: Uint8Array): Set<number> {
  renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels)
  return idsInPixels(pixels)
}

/** Occlusion-query boxes per render: a few thousand draws at most before the thread is handed back. */
const BOXES_PER_RENDER = 2000

/**
 * queryBoxes: each box (grown already) tested against `target`'s depth with an occlusion query, in
 * renders of `BOXES_PER_RENDER`; returns the visible keys and how many queries never answered.
 */
async function queryBoxes(renderer: THREE.WebGLRenderer, gl: WebGL2RenderingContext, cam: THREE.Camera, target: THREE.WebGLRenderTarget, saved: Saved, boxes: readonly { key: number; box: THREE.Box3 }[]): Promise<{ visible: Set<number>; unresolved: number }> {
  const visible = new Set<number>()
  const geometry = new THREE.BoxGeometry(1, 1, 1)
  const material = boxMaterial()
  let pending: { key: number; query: WebGLQuery }[] = []
  try {
    for (let from = 0; from < boxes.length; from += BOXES_PER_RENDER) {
      const scene = new THREE.Scene()
      for (const { key, box } of boxes.slice(from, from + BOXES_PER_RENDER)) {
        const query = gl.createQuery()
        if (!query) { visible.add(key); continue }
        const m = new THREE.Mesh(geometry, material)
        box.getCenter(m.position)
        box.getSize(m.scale).max(new THREE.Vector3(1e-3, 1e-3, 1e-3))
        m.frustumCulled = false
        pending.push({ key, query })
        m.onBeforeRender = () => gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, query)
        m.onAfterRender = () => gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE)
        scene.add(m)
      }
      try {
        // Against the depth already laid (no clear; the box material writes neither color nor depth).
        renderer.autoClear = false
        renderer.setRenderTarget(target)
        renderer.render(scene, cam)
      } finally {
        restore(renderer, saved)
        scene.clear()
      }
      await macrotask()
    }
    for (let tries = 0; pending.length > 0 && tries < 300; tries++) {
      await nextFrame()
      pending = pending.filter(({ key, query }) => {
        if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return true
        if (gl.getQueryParameter(query, gl.QUERY_RESULT)) visible.add(key)
        gl.deleteQuery(query)
        return false
      })
    }
    for (const { key, query } of pending) { visible.add(key); gl.deleteQuery(query) }
    return { visible, unresolved: pending.length }
  } finally {
    geometry.dispose()
    material.dispose()
  }
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))
/** A macrotask: the main thread is handed back (CDP evaluations and input run). */
const macrotask = () => new Promise<void>((r) => setTimeout(r, 0))

/** One census row's instance sets, per batch (indexed as `CensusSets.batches`). */
interface RowSets {
  cellSize: number
  exact: Set<number>[]
  conservative: Set<number>[]
}

/** The last cell census's batches and sets (null before one completes). Module state of the copy that ran it. */
interface CensusSets {
  batches: THREE.BatchedMesh[]
  rows: RowSets[]
  /** Per batch, the instances whose own inflated box passed its query or holds the camera. */
  instanceConservative: Set<number>[]
}

let censusSets: CensusSets | null = null
const censusHide = new CensusHide()

/**
 * hideOutsideSet: `__it3dCensusHide` (see the header). The conservative set is the row of `cellSize`,
 * or the last row's. Each batch is read through three's fields (`_instanceInfo`), so a live copy works.
 */
function hideOutsideSet(mode: CensusHideMode, cellSize?: number): CensusHideResult {
  const sets = censusSets
  if (!sets || sets.rows.length === 0) throw new Error('census hide: no cell census with instanced batches yet')
  const row = cellSize === undefined || mode === 'instanceConservative' ? sets.rows[sets.rows.length - 1] : sets.rows.find((r) => r.cellSize === cellSize)
  if (!row) throw new Error(`census hide: no row of ${cellSize} m (rows: ${sets.rows.map((r) => r.cellSize).join(', ')})`)
  const keep = mode === 'exact' ? row.exact : mode === 'conservative' ? row.conservative : sets.instanceConservative
  const totals = censusHide.apply(sets.batches.map((batch, b) => {
    const tables = batch as unknown as BatchTables
    return {
      target: batch,
      count: tables._instanceInfo.length,
      keep: keep[b],
      trianglesOf: (i: number) => (instanceRangeOf(tables, i)?.count ?? 0) / 3,
    }
  }))
  return { ...totals, mode, cellSize: mode === 'conservative' ? row.cellSize : null }
}

/** cellCensus: see the header. */
async function cellCensus(renderer: THREE.WebGLRenderer, root: THREE.Object3D, camera: THREE.PerspectiveCamera, cellSizes: readonly number[], inflate: number): Promise<CellCensusResult> {
  const start = performance.now()
  censusSets = null
  const { sources, breakdown } = mergedSources(root)
  const cam = censusCamera(camera)
  const gl = renderer.getContext() as WebGL2RenderingContext
  const { width: w, height: h } = censusSize(gl)
  const eye = cam.getWorldPosition(new THREE.Vector3())
  const dir = cam.getWorldDirection(new THREE.Vector3())
  const pose = { position: eye.toArray(), direction: dir.toArray() }
  stage('cells: instanced batches')
  const inst = await instancedItems(root)
  const instanced = { batches: inst.batches.length, instances: inst.items.length, triangles: inst.items.reduce((t, it) => t + it.triangles, 0), unreadableBatches: inst.unreadable }
  if (sources.length === 0 && inst.items.length === 0) return { surfaces: 0, sourceBreakdown: breakdown, width: w, height: h, camera: pose, rows: [], instanced, levelCells: null, ms: Math.round(performance.now() - start) }
  stage('cells: compile')
  await compileCensus(renderer, cam)
  const saved = save(renderer)
  const target = newTarget(w, h)
  const pixels = new Uint8Array(w * h * 4)
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
  const rows: CellCensusRow[] = []
  const materials = new Map<THREE.Side, THREE.Material>()
  const material = (side: THREE.Side) => materials.get(side) ?? materials.set(side, idMaterial(side)).get(side)!
  // The level pick's own cells (per leveled batch, 8 m): independent of the row's cell size.
  const leveled = inst.items.map((it, i) => (inst.batches[it.batch].leveled ? i : -1)).filter((i) => i >= 0)
  const levelGroups = groupItemsByCell(leveled.map((i) => inst.items[i]), LEVEL_CELL_SIZE, (k) => String(inst.items[leveled[k]].batch))
  const levelCellOf = new Int32Array(inst.items.length).fill(-1)
  leveled.forEach((i, k) => { levelCellOf[i] = levelGroups.cellOf[k] })
  let levelCells: LevelCellFigures | null = null
  const hideSets: RowSets[] = []
  let perInstance: { frustumInstances: number; passed: Set<number>[]; count: number; triangles: number; unresolved: number } | null = null
  const box = new THREE.Box3()
  const inFrustum = (c: Cell) => frustum.intersectsBox(box.set(box.min.fromArray(c.min), box.max.fromArray(c.max)))
  try {
    for (const cellSize of cellSizes) {
      await macrotask()
      stage(`cells ${cellSize} m: grid`)
      const grid = await buildCellGridYielding(sources.map((s) => ({ position: s.geometry.getAttribute('position'), index: readableIndex(s) as ArrayLike<number>, matrixWorld: s.matrixWorld })), cellSize, macrotask)
      const instCells = groupItemsByCell(inst.items, cellSize)
      // Ids: merged-map cell c is c + 1, instanced item i is base + i.
      const base = grid.cells.length + 1
      if (base + inst.items.length >= 1 << 24) throw new Error('census: more ids than an RGB8 pixel holds')
      await macrotask()
      clearTargets(renderer, [target], saved)
      const drawer = new IdDrawer(renderer, [{ camera: cam, target }], saved, material)
      stage(`cells ${cellSize} m: id render, merged map (${grid.cells.length} cells)`)
      for (let i = 0; i < sources.length; i++) {
        const { world, mirrored } = worldPositions(sources[i].geometry.getAttribute('position'), sources[i].matrixWorld)
        const sr = grid.surfaces[i]
        for (const r of sr.ranges) await drawer.feed(sideOf(sources[i]), world, sr.index, r.start, r.count, r.cell + 1, mirrored)
      }
      stage(`cells ${cellSize} m: id render, instanced (${inst.items.length} instances)`)
      await feedInstanced(drawer, inst.batches, inst.items, (i) => base + i)
      await drawer.flushAll()
      const seen = new Set<number>()
      const seenItems = new Set<number>()
      for (const id of readIds(renderer, target, pixels)) {
        if (id < base) seen.add(id - 1)
        else seenItems.add(id - base)
      }
      restore(renderer, saved)
      stage(`cells ${cellSize} m: boxes (${drawer.draws} id draws)`)
      // Frustum and conservative figures, from each cell's box, against the depth of both.
      const boxes: { key: number; box: THREE.Box3 }[] = []
      const visible = new Set<number>()
      const instVisible = new Set<number>()
      let frustumCells = 0, frustumTriangles = 0, instFrustumCells = 0, instFrustumTriangles = 0
      const consider = (c: Cell, key: number, near: Set<number>, id: number) => {
        const b = new THREE.Box3().set(new THREE.Vector3().fromArray(c.min), new THREE.Vector3().fromArray(c.max)).expandByScalar(inflate)
        if (b.distanceToPoint(eye) <= cam.near * 4) near.add(id)
        else boxes.push({ key, box: b })
      }
      grid.cells.forEach((c, i) => {
        if (!inFrustum(c)) return
        frustumCells++
        frustumTriangles += c.triangles
        consider(c, i, visible, i)
      })
      instCells.cells.forEach((c, i) => {
        if (!inFrustum(c)) return
        instFrustumCells++
        instFrustumTriangles += c.triangles
        consider(c, -1 - i, instVisible, i)
      })
      stage(`cells ${cellSize} m: ${boxes.length} queries`)
      const { visible: answered, unresolved } = await queryBoxes(renderer, gl, cam, target, saved, boxes)
      for (const k of answered) (k >= 0 ? visible.add(k) : instVisible.add(-1 - k))
      const sum = (cells: readonly Cell[], ids: Iterable<number>) => { let t = 0; for (const i of ids) t += cells[i]?.triangles ?? 0; return t }
      const instSeenCells = new Set<number>()
      let seenItemTriangles = 0
      for (const i of seenItems) { instSeenCells.add(instCells.cellOf[i]); seenItemTriangles += inst.items[i].triangles }
      // The sets `__it3dCensusHide` keeps: per batch, the instances with a pixel, and those in a
      // conservative cell of this row's size.
      const exact = setsByBatch(inst.batches.length, inst.items, seenItems)
      const conservative = setsByBatch(inst.batches.length, inst.items, inst.items.map((_, i) => i).filter((i) => instVisible.has(instCells.cellOf[i])))
      hideSets.push({ cellSize, exact, conservative })
      // Per instance, once: every row lays the same depth (only the ids differ), so the first row's serves.
      if (!perInstance) {
        const near: number[] = []
        const instBoxes: { key: number; box: THREE.Box3 }[] = []
        let frustumInstances = 0
        inst.items.forEach((it, i) => {
          if (!frustum.intersectsBox(box.set(box.min.fromArray(it.min), box.max.fromArray(it.max)))) return
          frustumInstances++
          const b = instanceWorldBox(it.local, it.matrix, inflate)
          if (b.distanceToPoint(eye) <= cam.near * 4) near.push(i)
          else instBoxes.push({ key: i, box: b })
        })
        stage(`instances: ${instBoxes.length} queries (${frustumInstances} in the frustum)`)
        const q = await queryBoxes(renderer, gl, cam, target, saved, instBoxes)
        const passed = [...near, ...q.visible]
        perInstance = {
          frustumInstances,
          passed: setsByBatch(inst.batches.length, inst.items, passed),
          count: passed.length,
          triangles: passed.reduce((t, i) => t + inst.items[i].triangles, 0),
          unresolved: q.unresolved,
        }
      }
      rows.push({
        cellSize, inflate, totalCells: grid.cells.length, totalTriangles: grid.triangles,
        frustumCells, frustumTriangles,
        exactCells: seen.size, exactTriangles: sum(grid.cells, seen),
        conservativeCells: visible.size, conservativeTriangles: sum(grid.cells, visible),
        unresolvedQueries: unresolved,
        instancedCells: instCells.cells.length, instancedTriangles: instanced.triangles,
        instancedFrustumCells: instFrustumCells, instancedFrustumTriangles: instFrustumTriangles,
        instancedExactCells: instSeenCells.size, instancedExactTriangles: sum(instCells.cells, instSeenCells),
        instancedConservativeCells: instVisible.size, instancedConservativeTriangles: sum(instCells.cells, instVisible),
        instancesSeen: seenItems.size, instancesSeenTriangles: seenItemTriangles,
        instancedFrustumInstances: perInstance.frustumInstances,
        instancedConservativeInstances: perInstance.count,
        instancedConservativeInstanceTriangles: perInstance.triangles,
        instancedConservativeUnresolved: perInstance.unresolved,
      })
      if (!levelCells && levelGroups.cells.length > 0) {
        const lc = levelGroups.cells
        const seenLevel = new Set<number>()
        for (const i of seenItems) if (levelCellOf[i] >= 0) seenLevel.add(levelCellOf[i])
        let fc = 0, ft = 0
        for (const c of lc) if (inFrustum(c)) { fc++; ft += c.triangles }
        levelCells = { cells: lc.length, triangles: lc.reduce((t, c) => t + c.triangles, 0), frustumCells: fc, frustumTriangles: ft, exactCells: seenLevel.size, exactTriangles: sum(lc, seenLevel) }
      }
    }
  } finally {
    for (const m of materials.values()) m.dispose()
    target.dispose()
    restore(renderer, saved)
  }
  censusSets = { batches: inst.batches.map((b) => b.batch), rows: hideSets, instanceConservative: perInstance?.passed ?? inst.batches.map(() => new Set<number>()) }
  return { surfaces: sources.length, sourceBreakdown: breakdown, width: w, height: h, camera: pose, rows, instanced, levelCells, ms: Math.round(performance.now() - start) }
}

/** The back faces present now: every source surface of a drawn `structure-back` mesh. */
function backSources(root: THREE.Object3D): { sources: THREE.Mesh[]; batchBacks: number; unreadable: number } {
  const sources = new Set<THREE.Mesh>()
  if (deps() === attributeDeps) scanByAttribute(root)
  const { backSourcesOf, drawnBy } = deps()
  let batchBacks = 0, unreadable = 0
  root.traverse((o) => {
    if (o.name !== BACK_FACE_NAME) return
    if ((o as unknown as THREE.BatchedMesh).isBatchedMesh) { if (chainVisible(o)) batchBacks++; return }
    const group = backSourcesOf(o)
    if (!group || !chainVisible(drawnBy(o) ?? o)) return
    for (const s of group) {
      if (readableIndex(s)) sources.add(s)
      else unreadable++
    }
  })
  return { sources: [...sources], batchBacks, unreadable }
}

const backSeen = new BackSeen()
const censusGate = new CensusGate()

// The six 90-degree views of a cube at a point (direction, up), as a cube camera's.
const CUBE_VIEWS: readonly [THREE.Vector3Tuple, THREE.Vector3Tuple][] = [
  [[1, 0, 0], [0, -1, 0]], [[-1, 0, 0], [0, -1, 0]], [[0, 1, 0], [0, 0, 1]],
  [[0, -1, 0], [0, 0, -1]], [[0, 0, 1], [0, -1, 0]], [[0, 0, -1], [0, -1, 0]],
]

async function backCensus(renderer: THREE.WebGLRenderer, root: THREE.Object3D, camera: THREE.PerspectiveCamera, cube: boolean): Promise<BackCensusResult> {
  const { sources, batchBacks, unreadable } = backSources(root)
  const fronts = new Set<THREE.Mesh>([...mergedSources(root).sources, ...sources])
  const cam = censusCamera(camera)
  let { width: w, height: h } = censusSize(renderer.getContext())
  const cameras: THREE.PerspectiveCamera[] = []
  if (cube) {
    w = h = Math.min(w, h)
    const eye = cam.getWorldPosition(new THREE.Vector3())
    for (const [dir, up] of CUBE_VIEWS) {
      const c = new THREE.PerspectiveCamera(90, 1, cam.near, cam.far)
      c.position.copy(eye)
      c.up.fromArray(up)
      c.lookAt(eye.clone().add(new THREE.Vector3().fromArray(dir)))
      c.updateMatrixWorld(true)
      cameras.push(c)
    }
  } else cameras.push(cam)
  stage('back: instanced batches')
  const inst = await instancedItems(root)
  stage('back: compile')
  await compileCensus(renderer, cam)
  const saved = save(renderer)
  // One target per view: every chunk is built once and drawn into all of them.
  const views = cameras.map((camera) => ({ camera, target: newTarget(w, h) }))
  const pixels = new Uint8Array(w * h * 4)
  const present = new Map<string, number>()
  const depth = new Map<THREE.Side, THREE.Material>()
  const back = backIdMaterial()
  try {
    clearTargets(renderer, views.map((v) => v.target), saved)
    const drawer = new IdDrawer(renderer, views, saved, (side) => depth.get(side) ?? depth.set(side, depthOnlyMaterial(side)).get(side)!)
    // The occluders first, in depth only: the map's fronts, the back sources' fronts, the instanced batches.
    stage(`back: occluders (${fronts.size} surfaces, ${inst.items.length} instances)`)
    for (const f of fronts) {
      const index = readableIndex(f) as ArrayLike<number>
      const { world, mirrored } = worldPositions(f.geometry.getAttribute('position'), f.matrixWorld)
      await drawer.feed(sideOf(f), world, index, 0, index.length, 0, mirrored)
    }
    await feedInstanced(drawer, inst.batches, inst.items, () => 0)
    // Then the back faces, each in its source's id.
    await drawer.use(() => back)
    stage(`back: back faces (${sources.length} surfaces, ${views.length} views)`)
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i]
      const index = readableIndex(s) as ArrayLike<number>
      const { world, mirrored } = worldPositions(s.geometry.getAttribute('position'), s.matrixWorld)
      // Every back source draws BackSide (the back mesh's own side), whatever the front's.
      await drawer.feed(THREE.BackSide, world, index, 0, index.length, i + 1, mirrored)
      present.set(s.uuid, Math.floor((s.geometry.index as THREE.BufferAttribute).count / 3))
    }
    await drawer.flushAll()
    const seen: [string, number][] = []
    for (const { target } of views) {
      for (const id of readIds(renderer, target, pixels)) {
        const s = sources[id - 1]
        if (s) seen.push([s.uuid, present.get(s.uuid) ?? 0])
      }
    }
    backSeen.add(seen)
  } finally {
    for (const m of depth.values()) m.dispose()
    back.dispose()
    for (const { target } of views) target.dispose()
    restore(renderer, saved)
  }
  return { ...backSeen.summary(present), batchBacksSkipped: batchBacks, unreadable }
}

/**
 * installMapCensus: `window.__it3dCellCensus` and `window.__it3dBackCensus` (see the header) on
 * this renderer, scene and main camera. Nothing runs until one is called.
 */
export function installMapCensus(renderer: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.PerspectiveCamera, live = false): void {
  if (typeof window === 'undefined') return
  // The app build publishes its lookups; a live copy (`live`, see `deps`) never does: its own module
  // state is empty, so it reads the app's, or rebuilds them from the scene on a build without them.
  if (!live) window.__it3dCensusDeps = { drawersOf, drawnBy, backSourcesOf }
  // A hide applied by an earlier copy is put back before its handle is replaced (only it holds the record).
  window.__it3dCensusHide?.restore()
  window.__it3dCellCensus = (opts = {}) => censusGate.run(async () => {
    // The census reads the instances visible now: a hide still applied is put back first.
    censusHide.restore()
    const result = await cellCensus(renderer, scene, camera, opts.cellSizes ?? [2, 4, 8], opts.inflate ?? 0.25)
    window.__it3dCensusLast = result
    stage('done')
    return result
  })
  const back = ((opts: { cube?: boolean } = {}) => censusGate.run(async () => {
    const result = await backCensus(renderer, scene, camera, opts.cube === true)
    window.__it3dCensusLast = result
    stage('done')
    return result
  })) as BackCensusFn
  back.reset = () => backSeen.reset()
  window.__it3dBackCensus = back
  const hide = ((opts: { mode: CensusHideMode; cellSize?: number }) => {
    if (censusGate.running) throw new Error('census busy')
    if (!HIDE_MODES.includes(opts?.mode)) throw new Error(`census hide: mode is one of ${HIDE_MODES.join(', ')}`)
    return hideOutsideSet(opts.mode, opts.cellSize)
  }) as CensusHideFn
  hide.restore = () => censusHide.restore()
  window.__it3dCensusHide = hide
}
