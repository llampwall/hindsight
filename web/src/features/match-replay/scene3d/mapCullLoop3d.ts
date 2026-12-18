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
 * center (the level pick's cell, `PLANT_CELL_SIZE`). Inside a cell, a structural object (`sizeClass`)
 * is its own query node; small props join a 4 m cluster (CLUSTER_SIZE, nested in the 8 m grid).
 * A cell's box and a cluster's box are the union of their objects' boxes. A dropped (hidden) cell is
 * ONE query for everything in it; only a cell that passes opens its nodes.
 *
 * THE QUERIES. A pool of QUERY_BUDGET box meshes, made at construction (in the scene before the
 * warm-up, hidden), on `DEPTH_PREPASS_LAYER` alone (the scene pass's own render is the only one that
 * sees it) at a render order between the depth prepass (-1) and the map (0): three draws them right
 * after the prepass, so they test against the opaque map depth it laid and nothing else (no glass,
 * no players, no first-person rig). The material writes no color and no depth. Each armed box's
 * `onBeforeRender` begins an ANY_SAMPLES_PASSED_CONSERVATIVE query and its `onAfterRender` ends it.
 * Only QUERY_RESULT_AVAILABLE is polled, at the next frames; nothing ever blocks. A box armed in a
 * frame whose scene pass did not draw (a paused, idle view) gives its query back unissued.
 *
 * THE RULES. A node entering the frustum is drawn until a query says hidden; it is dropped only after
 * HIDE_AFTER hidden answers in a row (one passing answer shows it at once). Boxes are inflated by
 * INFLATE_FLOOR plus the camera's travel this frame times the measured latency (frames from issue to
 * answer). A camera cut (travel above CUT_DISTANCE or a turn above CUT_TURN_DEGREES in a frame: a
 * respawn, a teleport, a seek, a follow switch) shows everything in the frustum that frame and starts
 * every node over; travel above FAST_TRAVEL draws everything in the frustum. A node whose box holds the
 * camera is drawn without a query. Per frame: every hidden node in the frustum is queried (up to the
 * budget), visible ones round robin, about one in VISIBLE_EVERY per frame. Flags are written through
 * `cullUnits.setVisible`, only on change. The console's `force` pauses the loop (`mapCullState.forced`).
 *
 * `window.__it3dMapCull.loop()`: the last frame's numbers (`LoopReport`).
 */
import * as THREE from 'three'

import { DEPTH_PREPASS_LAYER, DEPTH_PREPASS_ORDER } from './depthPrepass3d'
import { cullRegistrations, cullUnits, mapCullState, setLoopReport, sizeClass, unitBounds } from './mapCull3d'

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
/** Queries a frame at most (also the box pool's size). */
export const QUERY_BUDGET = 512
/** A visible node is queried about once in this many frames. */
export const VISIBLE_EVERY = 4
/** The latency (frames) assumed before the first answer is measured. */
export const LATENCY_START = 3
/** Around the camera (m, plus the near plane): a node whose box holds this is drawn without a query. */
export const NEAR_MARGIN = 1
/** The query boxes' name (a census or the inspector skips them). */
export const QUERY_BOX_NAME = 'map-cull-query-box'

const CUT_TURN_COS = Math.cos((CUT_TURN_DEGREES * Math.PI) / 180)

/**
 * The query nodes. Nodes 0 to cells-1 are the cells; each cell's children (structural objects and
 * clusters) follow, contiguous. Each node's units are a contiguous range of `units`, and a cell's
 * range is the union of its children's.
 */
export interface CullCells {
  cells: number
  nodes: number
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

/** buildCullCells: the cells, structural nodes and clusters of `unitCount` units (boxes 6 floats each); a unit with an empty box is left out. */
export function buildCullCells(boxes: ArrayLike<number>, triangles: ArrayLike<number>, unitCount: number, cellSize = CELL_SIZE, clusterSize = CLUSTER_SIZE): CullCells {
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
    if (sizeClass(boxes, o, triangles[u]) === 'structural') cell.structural.push(u)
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
}

interface Slot {
  mesh: THREE.Mesh
  node: number
  epoch: number
  query: WebGLQuery | null
}

interface InFlight {
  node: number
  epoch: number
  query: WebGLQuery
  frame: number
}

/** The loop: one per view, made with the scene (its boxes in the scene before the warm-up). */
export class MapCullLoop {
  private readonly gl: WebGL2RenderingContext | null
  private readonly root = new THREE.Group()
  private readonly geometry = new THREE.BoxGeometry(1, 1, 1)
  private readonly material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false })
  private readonly slots: Slot[] = []
  private armed = 0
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
  private drawStart = 0
  private drawEnd = 0
  private totalMs = 0
  private totalQueries = 0
  private report: LoopReport = emptyReport()

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Object3D) {
    const ctx = renderer.getContext()
    this.gl = ctx && 'createQuery' in ctx ? (ctx as WebGL2RenderingContext) : null
    this.root.name = 'map-cull-queries'
    this.root.matrixAutoUpdate = false
    for (let i = 0; i < QUERY_BUDGET; i++) {
      const mesh = new THREE.Mesh(this.geometry, this.material)
      mesh.name = QUERY_BOX_NAME
      mesh.layers.set(DEPTH_PREPASS_LAYER)
      mesh.renderOrder = DEPTH_PREPASS_ORDER + 0.5
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      mesh.visible = false
      mesh.castShadow = mesh.receiveShadow = false
      mesh.raycast = () => {}
      const slot: Slot = { mesh, node: -1, epoch: 0, query: null }
      mesh.onBeforeRender = () => this.begin(slot)
      mesh.onAfterRender = () => this.end(slot)
      this.slots.push(slot)
      this.root.add(mesh)
    }
    scene.add(this.root)
    setLoopReport(() => this.report)
  }

  private begin(slot: Slot): void {
    const gl = this.gl
    if (!gl || !slot.query) return
    if (this.issued === 0) this.drawStart = performance.now()
    gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, slot.query)
  }

  private end(slot: Slot): void {
    const gl = this.gl
    if (!gl || !slot.query) return
    gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE)
    this.inFlight.push({ node: slot.node, epoch: slot.epoch, query: slot.query, frame: this.frameNo })
    slot.query = null
    slot.mesh.visible = false
    this.issued++
    this.drawEnd = performance.now()
  }

  /** disarm: boxes armed last frame and never drawn give their query back. */
  private disarm(): void {
    for (let i = 0; i < this.armed; i++) {
      const s = this.slots[i]
      if (s.query) {
        this.free.push(s.query)
        if (s.node >= 0 && s.node < this.nodeBusy.length) this.nodeBusy[s.node] = 0
        s.query = null
      }
      s.mesh.visible = false
      s.node = -1
    }
    this.armed = 0
  }

  private rebuild(): void {
    const units = cullUnits.size
    const b = unitBounds()
    this.cells = buildCullCells(b.boxes, b.triangles, units)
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
   * boxes rest.
   */
  frame(camera: THREE.Camera, on: boolean): void {
    const t0 = performance.now()
    const queriesLastFrame = this.issued
    const drawMs = queriesLastFrame > 0 ? this.drawEnd - this.drawStart : 0
    this.issued = 0
    this.disarm()
    this.frameNo++
    if (!on || mapCullState.forced || !this.gl) {
      if (this.wasOn && !mapCullState.forced) cullUnits.setAll(true)
      this.wasOn = false
      this.report = { ...this.report, on: false, queriesLastFrame, drawMs }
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
    }
  }

  /** arm: the picked nodes' boxes, each with a fresh query, drawn by this frame's scene pass. */
  private arm(count: number, grow: number): void {
    const gl = this.gl!
    let s = 0
    for (let i = 0; i < count && s < this.slots.length; i++) {
      const n = this.picked[i]
      const query = this.free.pop() ?? gl.createQuery()
      if (!query) break
      const slot = this.slots[s++]
      slot.node = n
      slot.epoch = this.tracks.epoch[n]
      slot.query = query
      this.nodeBusy[n] = 1
      const b = this.setBox(n, grow)
      const m = slot.mesh.matrix
      m.makeScale(Math.max(1e-3, b.max.x - b.min.x), Math.max(1e-3, b.max.y - b.min.y), Math.max(1e-3, b.max.z - b.min.z))
      m.setPosition((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2)
      slot.mesh.matrixWorld.copy(m)
      slot.mesh.visible = true
    }
    this.armed = s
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
    this.root.removeFromParent()
    this.geometry.dispose()
    this.material.dispose()
    setLoopReport(null)
  }
}

function emptyReport(): LoopReport {
  return {
    on: false, units: 0, cells: 0, structuralNodes: 0, clusters: 0, queriesLastFrame: 0, keptUnits: 0, keptTriangles: 0,
    hiddenUnits: 0, latencyFrames: LATENCY_START, framesSinceCut: 0, loopMs: 0, drawMs: 0, msPer1000Queries: 0, cutsSeen: 0,
  }
}
