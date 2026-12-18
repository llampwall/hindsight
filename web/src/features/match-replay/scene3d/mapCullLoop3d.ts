// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapCullLoop3d.ts — THE QUERY LOOP THAT HIDES THE INSTANCED BATCHES' UNSEEN PLACED OBJECTS
 * (docs/design/hidden-map-culling.md, 2a round 2; the query rules of section 3).
 *
 * Round 1 (`mapCull3d`) gave the main scene pass its own draw list, read from one visible flag per
 * placed object (`cullUnits`). This loop sets those flags each frame from GPU occlusion queries,
 * behind the same `mapCull` knob (off by default), in the perspective view only (never top-down or
 * orbit: `ReplayScene3d` turns `mapCullState.enabled` off there).
 *
 * THE UNITS (built once per set of registered batches, `buildCullCells`). Each placed object's
 * world box (its finest level, the union over the batches it joined) puts it in an 8 m cell by its
 * center (the level pick's cell, `PLANT_CELL_SIZE`). Inside a cell, an object whose box's largest
 * side exceeds the cluster size is its own query node; every other object (round 3: structural or
 * small) joins a 4 m cluster (CLUSTER_SIZE, nested in the 8 m grid). A cell's box and a cluster's box
 * are the union of their objects' boxes. A dropped (hidden) cell is ONE query for everything in it;
 * only a cell that passes opens its nodes.
 *
 * THE QUERIES (round 3, `mapCullGl3d`). Every node's box in one static buffer, one raw-GL program
 * linked at load, and one hook in the scene pass right after the depth prepass that issues the
 * frame's queries, one ANY_SAMPLES_PASSED_CONSERVATIVE query and one drawArrays each; they test
 * against the opaque map depth the prepass laid and nothing else (no glass, no players, no
 * first-person rig). Only QUERY_RESULT_AVAILABLE is polled, at the next frames; nothing ever blocks.
 * A query armed in a frame whose scene pass did not draw (a paused, idle view) is given back unissued.
 * `__it3dMapCull.freeze()` keeps the flags and issues nothing until `unfreeze()` (a paired read of
 * the queries' own GPU cost).
 *
 * THE RULES. A node entering the frustum is drawn until a query says hidden; it is dropped only after
 * HIDE_AFTER hidden answers in a row (one passing answer shows it at once). Boxes are inflated by
 * INFLATE_FLOOR plus the camera's travel this frame times the measured latency (frames from issue to
 * answer). A camera cut (travel above CUT_DISTANCE or a turn above CUT_TURN_DEGREES in a frame: a
 * respawn, a teleport, a seek, a follow switch) shows everything in the frustum that frame and starts
 * every node over; travel above FAST_TRAVEL draws everything in the frustum. A node whose box holds the
 * camera is drawn without a query. Per frame: every hidden node in the frustum is queried (up to the
 * budget, QUERY_BUDGET), visible ones round robin, about one in VISIBLE_EVERY per frame. Flags are written through
 * `cullUnits.setVisible`, only on change. The console's `force` pauses the loop (`mapCullState.forced`).
 *
 * `window.__it3dMapCull.loop()`: the last frame's numbers (`LoopReport`).
 */
import * as THREE from 'three'

import { cullRegistrations, cullUnits, mapCullState, setLoopReport, unitBounds } from './mapCull3d'
import { boxScreenArea, QueryBoxes, type QueryDraw } from './mapCullGl3d'

/** The cell side (m): the level pick's (`plantBatch3d` PLANT_CELL_SIZE). */
export const CELL_SIZE = 8
/** The small props' cluster side (m), nested in the cells. */
export const CLUSTER_SIZE = 4
/** Hidden answers in a row before a node is dropped. */
export const HIDE_AFTER = 3
/** Camera travel in one frame (m) that is a cut. */
export const CUT_DISTANCE = 2
/** Camera turn in one frame (degrees) that is a cut. */
export const CUT_TURN_DEGREES = 30
/** Camera travel in one frame (m) above which everything in the frustum draws (no queries). */
export const FAST_TRAVEL = 1
/** The boxes' inflation floor (m): the measured conservative margin (0.25 m saved as much as exact). */
export const INFLATE_FLOOR = 0.25
/** Queries a frame at most (round 3: 128, was 512). */
export const QUERY_BUDGET = 128
/** A visible node is queried about once in this many frames (round 3: 16, was 4). */
export const VISIBLE_EVERY = 16
/** The latency (frames) assumed before the first answer is measured. */
export const LATENCY_START = 3
/** Around the camera (m, plus the near plane): a node whose box holds this is drawn without a query. */
export const NEAR_MARGIN = 1
const CUT_TURN_COS = Math.cos((CUT_TURN_DEGREES * Math.PI) / 180)

/**
 * The query nodes. Nodes 0 to cells-1 are the cells; each cell's children (structural objects and
 * clusters) follow, contiguous. Each node's units are a contiguous range of `units`, and a cell's
 * range is the union of its children's.
 */
export interface CullCells {
  cells: number
  nodes: number
  /** Nodes holding one unit larger than a cluster (`aloneNode`). */
  structural: number
  clusters: number
  /** Tight world box per node, 6 floats. */
  box: Float32Array
  /** Per cell: first child node and count. */
  childStart: Int32Array
  childCount: Int32Array
  /** Per node: its cell (a cell is its own). */
  cellOf: Int32Array
  /** Per node: first index into `units` and count. */
  unitStart: Int32Array
  unitCount: Int32Array
  units: Int32Array
}

function cellKey(x: number, y: number, z: number, size: number): string {
  return `${Math.floor(x / size)},${Math.floor(y / size)},${Math.floor(z / size)}`
}

/** aloneNode: a unit whose box's largest side exceeds the cluster size is its own node; every other one joins its cluster. */
export function aloneNode(boxes: ArrayLike<number>, o: number, clusterSize = CLUSTER_SIZE): boolean {
  return Math.max(boxes[o + 3] - boxes[o], boxes[o + 4] - boxes[o + 1], boxes[o + 5] - boxes[o + 2]) > clusterSize
}

/** buildCullCells: the cells, alone nodes (`structural`) and clusters of `unitCount` units (boxes 6 floats each); a unit with an empty box is left out. */
export function buildCullCells(boxes: ArrayLike<number>, unitCount: number, cellSize = CELL_SIZE, clusterSize = CLUSTER_SIZE): CullCells {
  const byCell = new Map<string, { structural: number[]; clusters: Map<string, number[]> }>()
  for (let u = 0; u < unitCount; u++) {
    const o = u * 6
    if (!(boxes[o] <= boxes[o + 3])) continue
    const cx = (boxes[o] + boxes[o + 3]) / 2
    const cy = (boxes[o + 1] + boxes[o + 4]) / 2
    const cz = (boxes[o + 2] + boxes[o + 5]) / 2
    const key = cellKey(cx, cy, cz, cellSize)
    let cell = byCell.get(key)
    if (!cell) byCell.set(key, (cell = { structural: [], clusters: new Map() }))
    if (aloneNode(boxes, o, clusterSize)) cell.structural.push(u)
    else {
      const ck = cellKey(cx, cy, cz, clusterSize)
      const list = cell.clusters.get(ck)
      if (list) list.push(u)
      else cell.clusters.set(ck, [u])
    }
  }
  const cells = byCell.size
  let children = 0
  let structural = 0
  let clusters = 0
  let placed = 0
  for (const c of byCell.values()) {
    structural += c.structural.length
    clusters += c.clusters.size
    children += c.structural.length + c.clusters.size
    placed += c.structural.length
    for (const l of c.clusters.values()) placed += l.length
  }
  const nodes = cells + children
  const out: CullCells = {
    cells,
    nodes,
    structural,
    clusters,
    box: new Float32Array(nodes * 6),
    childStart: new Int32Array(cells),
    childCount: new Int32Array(cells),
    cellOf: new Int32Array(nodes),
    unitStart: new Int32Array(nodes),
    unitCount: new Int32Array(nodes),
    units: new Int32Array(placed),
  }
  const grow = (n: number, u: number) => {
    for (let a = 0; a < 3; a++) {
      out.box[n * 6 + a] = Math.min(out.box[n * 6 + a], boxes[u * 6 + a])
      out.box[n * 6 + a + 3] = Math.max(out.box[n * 6 + a + 3], boxes[u * 6 + a + 3])
    }
  }
  const empty = (n: number) => {
    out.box.fill(Infinity, n * 6, n * 6 + 3)
    out.box.fill(-Infinity, n * 6 + 3, n * 6 + 6)
  }
  let c = 0
  let next = cells
  let at = 0
  for (const cell of byCell.values()) {
    empty(c)
    out.cellOf[c] = c
    out.childStart[c] = next
    out.unitStart[c] = at
    const groups: number[][] = [...cell.structural.map((u) => [u]), ...cell.clusters.values()]
    for (const g of groups) {
      const n = next++
      empty(n)
      out.cellOf[n] = c
      out.unitStart[n] = at
      out.unitCount[n] = g.length
      for (const u of g) {
        out.units[at++] = u
        grow(n, u)
        grow(c, u)
      }
    }
    out.childCount[c] = groups.length
    out.unitCount[c] = at - out.unitStart[c]
    c++
  }
  return out
}

/** Per node: drawn or dropped, hidden answers in a row, and an epoch (answers from an older epoch are ignored). */
export class NodeTracks {
  visible: Uint8Array
  hidden: Uint8Array
  epoch: Uint32Array
  readonly hideAfter: number
  constructor(nodes: number, hideAfter = HIDE_AFTER) {
    this.hideAfter = hideAfter
    this.visible = new Uint8Array(nodes).fill(1)
    this.hidden = new Uint8Array(nodes)
    this.epoch = new Uint32Array(nodes)
  }
  /** answer: one answer for node `n`; returns true when it showed a dropped node. */
  answer(n: number, passed: boolean): boolean {
    if (passed) {
      const shown = this.visible[n] === 0
      this.visible[n] = 1
      this.hidden[n] = 0
      return shown
    }
    if (this.hidden[n] < 255) this.hidden[n]++
    if (this.hidden[n] >= this.hideAfter) this.visible[n] = 0
    return false
  }
  /** reset: drawn, no hidden answers, pending answers ignored. */
  reset(n: number): void {
    this.visible[n] = 1
    this.hidden[n] = 0
    this.epoch[n]++
  }
  resetAll(): void {
    for (let n = 0; n < this.visible.length; n++) this.reset(n)
  }
}

/** The camera's move in one frame: travel (m), turn (cosine between the view directions), and whether it is a cut. */
export function cameraMove(prevPos: THREE.Vector3, prevDir: THREE.Vector3, pos: THREE.Vector3, dir: THREE.Vector3): { travel: number; cut: boolean; fast: boolean } {
  const travel = prevPos.distanceTo(pos)
  const cos = prevDir.dot(dir)
  const cut = travel > CUT_DISTANCE || cos < CUT_TURN_COS
  return { travel, cut, fast: !cut && travel > FAST_TRAVEL }
}

/** inflation: the boxes' margin (m) for this frame's travel and the measured latency (frames). */
export function inflation(travel: number, latencyFrames: number): number {
  return INFLATE_FLOOR + travel * Math.max(1, latencyFrames)
}

/**
 * pickQueries: this frame's queries into `out`: every hidden node first (in order), then visible
 * nodes round robin from `cursor`, at most ceil(visible / every) of them, all within `budget`.
 * Returns how many were picked and the next cursor.
 */
export function pickQueries(hidden: ArrayLike<number>, hiddenN: number, visible: ArrayLike<number>, visibleN: number, budget: number, cursor: number, every: number, out: Int32Array): { count: number; cursor: number } {
  let count = 0
  for (let i = 0; i < hiddenN && count < budget; i++) out[count++] = hidden[i]
  if (visibleN === 0) return { count, cursor: 0 }
  const want = Math.min(budget - count, Math.ceil(visibleN / every), visibleN)
  let c = cursor % visibleN
  for (let i = 0; i < want; i++) {
    out[count++] = visible[c]
    c = (c + 1) % visibleN
  }
  return { count, cursor: c }
}

/** The loop's last frame, for the console (`window.__it3dMapCull.loop()`): plain numbers only. */
export interface LoopReport {
  source: 'queries'
  on: boolean
  units: number
  cells: number
  structuralNodes: number
  clusters: number
  /** Queries begun in the last scene pass. */
  queriesLastFrame: number
  keptUnits: number
  keptTriangles: number
  hiddenUnits: number
  /** Frames from issue to answer (running average). */
  latencyFrames: number
  framesSinceCut: number
  /** CPU ms in the loop's own step last frame. */
  loopMs: number
  /** CPU ms from the first query box's draw to the last's in the last scene pass. */
  drawMs: number
  /** Running (loop + draw) CPU ms per 1,000 queries. */
  msPer1000Queries: number
  cutsSeen: number
  /** `freeze()` holds the flags: no queries issued, nothing polled. */
  frozen: boolean
  /** Query nodes (cells + alone nodes + clusters). */
  nodes: number
  /** Sum over the last frame's armed queries of each inflated box's screen rectangle, as a fraction of the screen (a box with a corner behind the camera counts 1). */
  boxScreens: number
}

interface Armed extends QueryDraw {
  epoch: number
}

interface InFlight {
  node: number
  epoch: number
  query: WebGLQuery
  frame: number
}

/** The loop: one per view, made with the scene (its hook and program in the scene before the warm-up). */
export class MapCullLoop {
  private readonly gl: WebGL2RenderingContext | null
  private readonly boxes: QueryBoxes | null
  private armed: Armed[] = []
  private readonly free: WebGLQuery[] = []
  private inFlight: InFlight[] = []
  private nodeBusy = new Uint8Array(0)
  private cells: CullCells | null = null
  private tracks = new NodeTracks(0)
  private triangles: ArrayLike<number> = new Float64Array(0)
  private builtFor = -1
  private builtUnits = -1
  private cellIn = new Uint8Array(0)
  private want = new Uint8Array(0)
  private hiddenList = new Int32Array(0)
  private visibleList = new Int32Array(0)
  private picked = new Int32Array(QUERY_BUDGET)
  private cursor = 0
  private frameNo = 0
  private latency = LATENCY_START
  private framesSinceCut = 0
  private wasOn = false
  private readonly prevPos = new THREE.Vector3()
  private readonly prevDir = new THREE.Vector3()
  private readonly pos = new THREE.Vector3()
  private readonly dir = new THREE.Vector3()
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly box = new THREE.Box3()
  private issued = 0
  private drawMsLast = 0
  private boxScreens = 0
  private totalMs = 0
  private totalQueries = 0
  private report: LoopReport = emptyReport()

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Object3D) {
    const ctx = renderer.getContext()
    this.gl = ctx && 'createQuery' in ctx ? (ctx as WebGL2RenderingContext) : null
    this.boxes = this.gl ? new QueryBoxes(renderer, this.gl) : null
    if (this.boxes) {
      this.boxes.gate = () => mapCullState.mainPass
      this.boxes.onIssued = (count, ms) => this.issuedNow(count, ms)
      scene.add(this.boxes.hook)
    }
    setLoopReport('queries', () => this.report)
  }

  /** issuedNow: the hook drew this frame's armed queries; they are in flight from here. */
  private issuedNow(count: number, ms: number): void {
    for (let i = 0; i < count && i < this.armed.length; i++) {
      const a = this.armed[i]
      this.inFlight.push({ node: a.node, epoch: a.epoch, query: a.query, frame: this.frameNo })
    }
    this.armed.length = 0
    this.issued += count
    this.drawMsLast += ms
  }

  /** disarm: queries armed last frame and never drawn are given back. */
  private disarm(): void {
    for (const a of this.armed) {
      this.free.push(a.query)
      if (a.node >= 0 && a.node < this.nodeBusy.length) this.nodeBusy[a.node] = 0
    }
    this.armed.length = 0
    if (this.boxes) this.boxes.pending.length = 0
  }

  private rebuild(): void {
    const units = cullUnits.size
    const b = unitBounds()
    this.cells = buildCullCells(b.boxes, units)
    this.boxes?.upload(this.cells.box, this.cells.nodes)
    this.triangles = b.triangles
    this.tracks = new NodeTracks(this.cells.nodes)
    this.nodeBusy = new Uint8Array(this.cells.nodes)
    this.cellIn = new Uint8Array(this.cells.cells)
    this.want = new Uint8Array(units)
    this.hiddenList = new Int32Array(this.cells.nodes)
    this.visibleList = new Int32Array(this.cells.nodes)
    this.builtFor = cullRegistrations
    this.builtUnits = units
    // Answers in flight belong to the old nodes: dropped when they land.
    for (const f of this.inFlight) f.node = -1
  }

  /** poll: every answer available now (never waits). */
  private poll(): void {
    const gl = this.gl
    if (!gl) return
    let keep = 0
    for (let i = 0; i < this.inFlight.length; i++) {
      const f = this.inFlight[i]
      if (!gl.getQueryParameter(f.query, gl.QUERY_RESULT_AVAILABLE)) {
        this.inFlight[keep++] = f
        continue
      }
      const passed = !!gl.getQueryParameter(f.query, gl.QUERY_RESULT)
      this.free.push(f.query)
      this.latency += (this.frameNo - f.frame - this.latency) * 0.1
      if (f.node < 0 || f.node >= this.nodeBusy.length) continue
      this.nodeBusy[f.node] = 0
      if (this.tracks.epoch[f.node] !== f.epoch) continue
      const shown = this.tracks.answer(f.node, passed)
      // A dropped cell that passes opens its nodes: each drawn until its own queries say hidden.
      const cells = this.cells
      if (shown && cells && f.node < cells.cells) {
        for (let k = cells.childStart[f.node], e = k + cells.childCount[f.node]; k < e; k++) this.tracks.reset(k)
      }
    }
    this.inFlight.length = keep
  }

  /** holdsCamera: node `n`'s box grown by `grow` holds the camera. */
  private holdsCamera(n: number, grow: number): boolean {
    const b = this.cells!.box
    const o = n * 6
    const p = this.pos
    return p.x >= b[o] - grow && p.x <= b[o + 3] + grow && p.y >= b[o + 1] - grow && p.y <= b[o + 4] + grow && p.z >= b[o + 2] - grow && p.z <= b[o + 5] + grow
  }

  private setBox(n: number, grow: number): THREE.Box3 {
    const b = this.cells!.box
    const o = n * 6
    this.box.min.set(b[o] - grow, b[o + 1] - grow, b[o + 2] - grow)
    this.box.max.set(b[o + 3] + grow, b[o + 4] + grow, b[o + 5] + grow)
    return this.box
  }

  private markUnits(n: number, on: number): void {
    const c = this.cells!
    for (let i = c.unitStart[n], e = i + c.unitCount[n]; i < e; i++) this.want[c.units[i]] = on
  }

  /**
   * frame: one step, before the frame's draw. `on`: the knob is on and the view is the perspective
   * one, not orbit. Off (or forced from the console), every unit goes back to drawn once and the
   * queries rest. Frozen (`__it3dMapCull.freeze()`), the flags stay as they are and nothing is issued
   * or polled.
   */
  frame(camera: THREE.Camera, on: boolean): void {
    const t0 = performance.now()
    const queriesLastFrame = this.issued
    const drawMs = this.drawMsLast
    const boxScreens = queriesLastFrame > 0 ? this.boxScreens : 0
    this.issued = 0
    this.drawMsLast = 0
    this.boxScreens = 0
    this.disarm()
    this.frameNo++
    if (!on || mapCullState.forced || !this.gl) {
      if (this.wasOn && !mapCullState.forced) cullUnits.setAll(true)
      this.wasOn = false
      this.report = { ...this.report, on: false, frozen: mapCullState.frozen, queriesLastFrame, drawMs, boxScreens }
      return
    }
    if (mapCullState.frozen && this.wasOn) {
      this.report = { ...this.report, on: true, frozen: true, queriesLastFrame, drawMs, boxScreens, loopMs: 0 }
      return
    }
    let cut = !this.wasOn
    this.wasOn = true
    if (this.builtFor !== cullRegistrations || this.builtUnits !== cullUnits.size) {
      this.rebuild()
      cut = true
    }
    this.poll()
    const cells = this.cells!
    const tracks = this.tracks
    camera.updateMatrixWorld()
    camera.getWorldPosition(this.pos)
    camera.getWorldDirection(this.dir)
    const move = cameraMove(this.prevPos, this.prevDir, this.pos, this.dir)
    this.prevPos.copy(this.pos)
    this.prevDir.copy(this.dir)
    if (move.cut) cut = true
    if (cut) {
      tracks.resetAll()
      this.framesSinceCut = 0
      this.report.cutsSeen++
    } else this.framesSinceCut++
    const showAll = cut || move.fast
    const grow = inflation(cut ? 0 : move.travel, this.latency)
    const near = ((camera as THREE.PerspectiveCamera).near ?? 0.1) + NEAR_MARGIN + grow
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projScreen)
    this.want.fill(1)
    let hiddenN = 0
    let visibleN = 0
    for (let c = 0; c < cells.cells; c++) {
      if (!this.frustum.intersectsBox(this.setBox(c, grow))) {
        // Outside the frustum: not drawn; entering again starts over (drawn until a query says hidden).
        this.cellIn[c] = 0
        this.markUnits(c, 0)
        continue
      }
      const ks = cells.childStart[c]
      const ke = ks + cells.childCount[c]
      if (!this.cellIn[c] || move.fast) {
        tracks.reset(c)
        for (let k = ks; k < ke; k++) tracks.reset(k)
      }
      this.cellIn[c] = 1
      if (showAll) continue
      const holds = this.holdsCamera(c, near)
      if (!holds && tracks.visible[c] === 0) {
        this.markUnits(c, 0)
        if (!this.nodeBusy[c]) this.hiddenList[hiddenN++] = c
        continue
      }
      if (!holds && !this.nodeBusy[c]) this.visibleList[visibleN++] = c
      for (let k = ks; k < ke; k++) {
        if (this.holdsCamera(k, near)) continue
        if (tracks.visible[k] === 0) {
          this.markUnits(k, 0)
          if (!this.nodeBusy[k]) this.hiddenList[hiddenN++] = k
        } else if (!this.nodeBusy[k]) this.visibleList[visibleN++] = k
      }
    }
    if (!showAll) {
      const pick = pickQueries(this.hiddenList, hiddenN, this.visibleList, visibleN, QUERY_BUDGET, this.cursor, VISIBLE_EVERY, this.picked)
      this.cursor = pick.cursor
      this.arm(pick.count, grow)
    }
    // Write only the flags that changed; units no cell holds (an empty box) stay drawn.
    const visible = cullUnits.visible
    let kept = 0
    let keptTriangles = 0
    for (let u = 0; u < this.want.length; u++) {
      const on = this.want[u] === 1
      if ((visible[u] === 1) !== on) cullUnits.setVisible(u, on)
      if (on) {
        kept++
        keptTriangles += this.triangles[u]
      }
    }
    const loopMs = performance.now() - t0
    this.totalMs += loopMs + drawMs
    this.totalQueries += queriesLastFrame
    this.report = {
      source: 'queries',
      on: true,
      units: cullUnits.size,
      cells: cells.cells,
      structuralNodes: cells.structural,
      clusters: cells.clusters,
      queriesLastFrame,
      keptUnits: kept,
      keptTriangles,
      hiddenUnits: this.want.length - kept,
      latencyFrames: Math.round(this.latency * 100) / 100,
      framesSinceCut: this.framesSinceCut,
      loopMs: Math.round(loopMs * 1000) / 1000,
      drawMs: Math.round(drawMs * 1000) / 1000,
      msPer1000Queries: this.totalQueries > 0 ? Math.round((this.totalMs / this.totalQueries) * 1e6) / 1000 : 0,
      cutsSeen: this.report.cutsSeen,
      frozen: false,
      nodes: cells.nodes,
      boxScreens: Math.round(boxScreens * 1000) / 1000,
    }
  }

  /** arm: the picked nodes, each with a fresh query, issued by this frame's scene pass (the hook). */
  private arm(count: number, grow: number): void {
    const gl = this.gl!
    const boxes = this.boxes
    if (!boxes) return
    boxes.grow = grow
    const m = this.projScreen.elements
    const box = this.cells!.box
    for (let i = 0; i < count; i++) {
      const n = this.picked[i]
      const query = this.free.pop() ?? gl.createQuery()
      if (!query) break
      const a: Armed = { node: n, epoch: this.tracks.epoch[n], query }
      this.armed.push(a)
      boxes.pending.push(a)
      this.nodeBusy[n] = 1
      this.boxScreens += boxScreenArea(box, n * 6, grow, m, false)
    }
  }

  /** armedCount: queries waiting for this frame's scene pass (tests). */
  get armedCount(): number {
    return this.armed.length
  }

  dispose(): void {
    this.disarm()
    const gl = this.gl
    if (gl) {
      for (const q of this.free) gl.deleteQuery(q)
      for (const f of this.inFlight) gl.deleteQuery(f.query)
    }
    this.free.length = 0
    this.inFlight = []
    this.boxes?.dispose()
    setLoopReport('queries', null)
  }
}

function emptyReport(): LoopReport {
  return {
    source: 'queries', on: false, units: 0, cells: 0, structuralNodes: 0, clusters: 0, queriesLastFrame: 0, keptUnits: 0, keptTriangles: 0,
    hiddenUnits: 0, latencyFrames: LATENCY_START, framesSinceCut: 0, loopMs: 0, drawMs: 0, msPer1000Queries: 0, cutsSeen: 0,
    frozen: false, nodes: 0, boxScreens: 0,
  }
}
