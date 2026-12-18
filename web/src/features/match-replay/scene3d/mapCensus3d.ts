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
 * Each figure is a cell count and the merged-map front triangles in those cells.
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

declare global {
  interface Window {
    __it3dCellCensus?: (opts?: { cellSizes?: number[]; inflate?: number }) => Promise<CellCensusResult>
    __it3dBackCensus?: BackCensusFn
    __it3dCensusLast?: CellCensusResult | BackCensusResult
    /** The stage a census call is in, with the page clock (ms) when it began. */
    __it3dCensusStage?: string
    /** The app's lookups, for a census copy run live (see `deps`). */
    __it3dCensusDeps?: CensusDeps
  }
}

const ID_VERTEX = 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }'
const ID_FRAGMENT = 'uniform vec3 idColor; void main() { gl_FragColor = vec4(idColor, 1.0); }'

function idMaterial(id: number, side: THREE.Side): THREE.ShaderMaterial {
  const [r, g, b] = encodeId(id)
  return new THREE.ShaderMaterial({
    vertexShader: ID_VERTEX, fragmentShader: ID_FRAGMENT, side, toneMapped: false, fog: false,
    uniforms: { idColor: { value: new THREE.Vector3(r / 255, g / 255, b / 255) } },
  })
}

/**
 * cellIdMaterial: ONE material that draws each draw group in the id `materialIndex + 1` (the
 * group's cell), set per group in three's per-group `onBeforeRender` and re-uploaded through
 * `uniformsNeedUpdate`. One material per cell meant tens of thousands of materials for three to
 * set up at the first draw: the main thread blocked for minutes on Aquarius (2026-12-17).
 */
function cellIdMaterial(side: THREE.Side): THREE.ShaderMaterial {
  const m = idMaterial(1, side)
  const color = m.uniforms.idColor.value as THREE.Vector3
  // three passes the draw group ({ start, count, materialIndex }); its typings say `Group`.
  m.onBeforeRender = (_r, _s, _c, _g, _o, group) => {
    const [r, g, b] = encodeId(((group as unknown as { materialIndex?: number } | null)?.materialIndex ?? 0) + 1)
    color.set(r / 255, g / 255, b / 255)
    m.uniformsNeedUpdate = true
  }
  return m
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

/**
 * A temporary mesh over a surface's vertices with its own index. Only `position` is shared, and
 * `disposeTemp` takes it off before `dispose` (which would free its GPU buffer, the merged map's
 * too). The index is always a COPY: an attribute over the source's own array would still be a new
 * attribute (its own GPU buffer), but a copy rules out anything later done to that array.
 */
function tempMesh(source: THREE.Mesh, index: ArrayLike<number>, material: THREE.Material | THREE.Material[], owned = false): THREE.Mesh {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', source.geometry.getAttribute('position'))
  geometry.setIndex(new THREE.BufferAttribute(owned && index instanceof Uint32Array ? index : Uint32Array.from(index), 1))
  const mesh = new THREE.Mesh(geometry, material)
  mesh.matrixAutoUpdate = false
  mesh.matrix.copy(source.matrixWorld)
  mesh.frustumCulled = false
  mesh.userData.censusShared = true
  return mesh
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
  for (const m of [idMaterial(1, THREE.FrontSide), idMaterial(1, THREE.DoubleSide), idMaterial(1, THREE.BackSide), depthOnlyMaterial(THREE.FrontSide), boxMaterial()]) scene.add(new THREE.Mesh(g, m))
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

function renderIds(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget, pixels: Uint8Array): Set<number> {
  renderer.setRenderTarget(target)
  renderer.setClearColor(0x000000, 0)
  renderer.clear(true, true, true)
  renderer.render(scene, camera)
  renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels)
  return idsInPixels(pixels)
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))
/** A macrotask: the main thread is handed back (CDP evaluations and input run). */
const macrotask = () => new Promise<void>((r) => setTimeout(r, 0))

/** cellCensus: see the header. */
async function cellCensus(renderer: THREE.WebGLRenderer, root: THREE.Object3D, camera: THREE.PerspectiveCamera, cellSizes: readonly number[], inflate: number): Promise<CellCensusResult> {
  const start = performance.now()
  const { sources, breakdown } = mergedSources(root)
  const cam = censusCamera(camera)
  const gl = renderer.getContext() as WebGL2RenderingContext
  const { width: w, height: h } = censusSize(gl)
  const eye = cam.getWorldPosition(new THREE.Vector3())
  const dir = cam.getWorldDirection(new THREE.Vector3())
  const pose = { position: eye.toArray(), direction: dir.toArray() }
  if (sources.length === 0) return { surfaces: 0, sourceBreakdown: breakdown, width: w, height: h, camera: pose, rows: [], ms: Math.round(performance.now() - start) }
  stage('cells: compile')
  await compileCensus(renderer, cam)
  const saved = save(renderer)
  const target = newTarget(w, h)
  const pixels = new Uint8Array(w * h * 4)
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
  const rows: CellCensusRow[] = []
  const boxGeometry = new THREE.BoxGeometry(1, 1, 1)
  try {
    for (const cellSize of cellSizes) {
      await macrotask()
      stage(`cells ${cellSize} m: grid`)
      const grid = await buildCellGridYielding(sources.map((s) => ({ position: s.geometry.getAttribute('position'), index: readableIndex(s) as ArrayLike<number>, matrixWorld: s.matrixWorld })), cellSize, macrotask)
      await macrotask()
      const scene = new THREE.Scene()
      scene.matrixWorldAutoUpdate = true
      // One id material per side, the same in every slot (a group's slot is its cell).
      const bySide = new Map<THREE.Side, THREE.Material[]>()
      grid.surfaces.forEach((sr, i) => {
        const side = sideOf(sources[i])
        let mats = bySide.get(side)
        if (!mats) bySide.set(side, (mats = new Array<THREE.Material>(grid.cells.length).fill(cellIdMaterial(side))))
        const mesh = tempMesh(sources[i], sr.index, mats, true)
        for (const r of sr.ranges) mesh.geometry.addGroup(r.start, r.count, r.cell)
        scene.add(mesh)
      })
      const seen = new Set<number>()
      stage(`cells ${cellSize} m: id render (${grid.cells.length} cells)`)
      renderIds(renderer, scene, cam, target, pixels).forEach((id) => seen.add(id - 1))
      stage(`cells ${cellSize} m: boxes`)
      // Frustum and conservative figures, from each cell's box.
      const box = new THREE.Box3()
      const visible = new Set<number>()
      const queries: { cell: number; query: WebGLQuery }[] = []
      const boxes = new THREE.Scene()
      const material = boxMaterial()
      let frustumCells = 0, frustumTriangles = 0
      grid.cells.forEach((c, i) => {
        box.min.fromArray(c.min); box.max.fromArray(c.max)
        if (!frustum.intersectsBox(box)) return
        frustumCells++
        frustumTriangles += c.triangles
        box.expandByScalar(inflate)
        if (box.distanceToPoint(eye) <= cam.near * 4) { visible.add(i); return }
        const m = new THREE.Mesh(boxGeometry, material)
        box.getCenter(m.position)
        box.getSize(m.scale).max(new THREE.Vector3(1e-3, 1e-3, 1e-3))
        m.frustumCulled = false
        const query = gl.createQuery()
        if (!query) { visible.add(i); return }
        queries.push({ cell: i, query })
        m.onBeforeRender = () => gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, query)
        m.onAfterRender = () => gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE)
        boxes.add(m)
      })
      // The boxes against the map's depth just laid (no clear, no color or depth write).
      renderer.autoClear = false
      renderer.setRenderTarget(target)
      renderer.render(boxes, cam)
      renderer.autoClear = saved.autoClear
      restore(renderer, saved)
      let pending = queries
      stage(`cells ${cellSize} m: ${queries.length} queries`)
      for (let tries = 0; pending.length > 0 && tries < 300; tries++) {
        await nextFrame()
        pending = pending.filter(({ cell, query }) => {
          if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return true
          if (gl.getQueryParameter(query, gl.QUERY_RESULT)) visible.add(cell)
          gl.deleteQuery(query)
          return false
        })
      }
      for (const { cell, query } of pending) { visible.add(cell); gl.deleteQuery(query) }
      boxes.clear()
      material.dispose()
      disposeTemp(scene)
      const sum = (ids: Iterable<number>) => { let t = 0; for (const i of ids) t += grid.cells[i]?.triangles ?? 0; return t }
      rows.push({
        cellSize, inflate, totalCells: grid.cells.length, totalTriangles: grid.triangles,
        frustumCells, frustumTriangles,
        exactCells: seen.size, exactTriangles: sum(seen),
        conservativeCells: visible.size, conservativeTriangles: sum(visible),
        unresolvedQueries: pending.length,
      })
    }
  } finally {
    boxGeometry.dispose()
    target.dispose()
    restore(renderer, saved)
  }
  return { surfaces: sources.length, sourceBreakdown: breakdown, width: w, height: h, camera: pose, rows, ms: Math.round(performance.now() - start) }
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
  stage('back: compile')
  await compileCensus(renderer, cam)
  stage(`back: ${cameras.length} renders`)
  const saved = save(renderer)
  const target = newTarget(w, h)
  const pixels = new Uint8Array(w * h * 4)
  const scene = new THREE.Scene()
  const present = new Map<string, number>()
  try {
    const depth = new Map<THREE.Side, THREE.Material>()
    for (const f of fronts) {
      const side = sideOf(f)
      let m = depth.get(side)
      if (!m) depth.set(side, (m = depthOnlyMaterial(side)))
      const mesh = tempMesh(f, readableIndex(f) as ArrayLike<number>, m)
      mesh.renderOrder = -1
      scene.add(mesh)
    }
    sources.forEach((s, i) => {
      const m = idMaterial(i + 1, THREE.BackSide)
      m.polygonOffset = true
      m.polygonOffsetFactor = 1
      m.polygonOffsetUnits = 1
      const mesh = tempMesh(s, readableIndex(s) as ArrayLike<number>, m)
      scene.add(mesh)
      present.set(s.uuid, Math.floor((s.geometry.index as THREE.BufferAttribute).count / 3))
    })
    const seen: [string, number][] = []
    for (const c of cameras) {
      for (const id of renderIds(renderer, scene, c, target, pixels)) {
        const s = sources[id - 1]
        if (s) seen.push([s.uuid, present.get(s.uuid) ?? 0])
      }
    }
    backSeen.add(seen)
  } finally {
    disposeTemp(scene)
    target.dispose()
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
  window.__it3dCellCensus = (opts = {}) => censusGate.run(async () => {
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
}
