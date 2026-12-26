// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * levelBatch3d.ts — THE DISTANCE PICK FOR INSTANCED MAP MESHES (docs/PERFORMANCE.md 7.2, the instanced route).
 *
 * Repeated map meshes (the plants first) are drawn as instances of one `THREE.BatchedMesh`, with every
 * LOD level of every mesh added as a geometry. Which level an instance draws follows the game's rule:
 * the instance's `lod Overrides` O[k] (scale already in, O[0] = 0) say level k draws for
 * O[k] <= d < O[k+1], the last level to infinity (Library docs/research/lod-distances.md, M = 1).
 *
 * No per-frame walk over instances: instances are grouped in cells, each cell measures the camera's
 * distance to its box (the nearest point, so a cell never draws an instance coarser than the game would
 * at that instance), and only when that distance crosses one of the cell's band edges (the union of its
 * instances' O[k]) are its instances re-picked. A still camera does nothing, and a moving one asks a cell
 * again only once it has gone as far as the cell was from its next edge (`LevelCells.update`).
 *
 * three r170's `BatchedMesh.setGeometryIdAt` does not raise `_visibilityChanged`, and with per-object
 * culling and sorting off `onBeforeRender` returns early on a clear flag, so a level swap would never
 * reach the multi-draw list. `LevelBatch` raises it.
 *
 * The export writes every repeated mesh as an instanced `plante*` / `decorPlante*` node with its
 * coarser levels (himap glb_plantes.go, `extras.levelupPlant`); `plantBatch3d` batches them and wires
 * this pick.
 */
import * as THREE from 'three'

import { markPure } from './flatDraw3d'
import { culledCounts, cullUnits, swapActive, type CullTarget } from './mapCull3d'
import { pieceListChanged, pieceMoved } from './pieceStream3d'

/** A map node the export wrote as instanced plants (himap glb_plantes.go NoeudPlante*Prefixe). */
export function isPlantNode(name: string): boolean {
  return name.startsWith('plante') || name.startsWith('decorPlante')
}

/** The level an instance draws at distance `d`: the last k with starts[k] * multiplier <= d. */
export function levelAt(d: number, starts: readonly number[], multiplier = 1): number {
  let level = 0
  for (let k = 1; k < starts.length; k++) {
    if (starts[k] * multiplier <= d) level = k
    else break
  }
  return level
}

/**
 * The batch geometry a level draws: `levelGeometry[k]` for the level, the last entry past the end
 * (a mesh whose records stop serving keeps its coarsest), -1 when the level draws nothing.
 */
export function geometryForLevel(level: number, levelGeometry: readonly number[]): number {
  if (levelGeometry.length === 0) return -1
  return levelGeometry[Math.min(level, levelGeometry.length - 1)]
}

/** three r170's BatchedMesh fields the map cull reads (`mapCull3d`). */
interface BatchedInner {
  _visibilityChanged: boolean
  _multiDrawCount: number
  _indirectTexture: THREE.DataTexture | null
  /** three's own counts, kept behind the `_multiDrawCounts` accessor below. */
  __threeCounts: Int32Array
}

/**
 * A BatchedMesh whose geometry swaps reach the draw list (three r170 gap, see the file head), and
 * whose draw counts are our culled ones for the main scene pass (`mapCull3d`).
 */
export class LevelBatch extends THREE.BatchedMesh implements CullTarget {
  /** A main-list onBeforeRender ran for this batch in this pass, main or meter (`mapCull3d` swapActive). */
  armed = false
  /** Bumped whenever three rebuilt its list (our counts follow it). */
  listVersion = 0
  /** Instance id to unit (`registerCullBatch`); null: not covered, three's list always. */
  cullUnitOf: Int32Array | null = null
  private culled: Int32Array | null = null
  private culledList = -1
  private culledUnits = -1
  private culledTotal = 0
  private threeTotal = 0
  private threeTotalAt = -1

  override setGeometryIdAt(instanceId: number, geometryId: number): this {
    const done = super.setGeometryIdAt(instanceId, geometryId)
    if (done) (this as unknown as { _visibilityChanged: boolean })._visibilityChanged = true
    return done as this
  }

  override setMatrixAt(instanceId: number, matrix: THREE.Matrix4): this {
    const done = super.setMatrixAt(instanceId, matrix)
    pieceMoved(this)
    return done as this
  }

  /**
   * three's rebuild (which writes three's counts: disarmed while it runs), then armed for the main
   * list. A shadow render reaches here with no scene (three's `onBeforeShadow`, `attachLevelPick`):
   * left disarmed, so the shadow draw reads three's list.
   */
  override onBeforeRender(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: THREE.Group): void {
    this.armed = false
    const rebuilds = (this as unknown as BatchedInner)._visibilityChanged || this.perObjectFrustumCulled || this.sortObjects
    super.onBeforeRender(renderer, scene, camera, geometry, material, group)
    if (rebuilds) {
      this.listVersion++
      pieceListChanged((this as unknown as BatchedInner).__threeCounts)
    }
    this.armed = scene !== null && scene !== undefined
  }

  /** The counts a draw reads now: ours inside the main pass with the knob on, three's otherwise. */
  drawCounts(): Int32Array {
    const inner = this as unknown as BatchedInner
    const three = inner.__threeCounts
    const unitOf = this.cullUnitOf
    if (!unitOf || !swapActive(this)) return three
    if (!this.culled || this.culled.length !== three.length) {
      this.culled = new Int32Array(three.length)
      this.culledList = -1
    }
    if (this.culledList !== this.listVersion || this.culledUnits !== cullUnits.version) {
      const indirect = inner._indirectTexture?.image.data as ArrayLike<number> | undefined
      if (!indirect) return three
      this.culledTotal = culledCounts(three, indirect, inner._multiDrawCount, unitOf, cullUnits.visible, this.culled)
      this.culledList = this.listVersion
      this.culledUnits = cullUnits.version
      pieceListChanged(this.culled)
    }
    return this.culled
  }

  /** The indices a draw takes now: `drawCounts` added up, once for each list. */
  get drawnTotal(): number {
    const inner = this as unknown as BatchedInner
    if (this.drawCounts() !== inner.__threeCounts) return this.culledTotal
    if (this.threeTotalAt !== this.listVersion) {
      this.threeTotalAt = this.listVersion
      this.threeTotal = 0
      for (let i = 0; i < inner._multiDrawCount; i++) this.threeTotal += inner.__threeCounts[i]
    }
    return this.threeTotal
  }
}

// three assigns `_multiDrawCounts` in its constructor and on a resize: the setter keeps three's array,
// the getter answers each draw (and three's own rebuild, which runs disarmed) with `drawCounts`.
Object.defineProperty(LevelBatch.prototype, '_multiDrawCounts', {
  configurable: true,
  get(this: LevelBatch) {
    return this.drawCounts()
  },
  set(this: LevelBatch, v: Int32Array) {
    ;(this as unknown as BatchedInner).__threeCounts = v
  },
})

/** One instance in a cell: its batch instance id, its level starts, and its mesh's level geometries. */
export interface LevelInstance {
  instanceId: number
  starts: readonly number[]
  levelGeometry: readonly number[]
}

/** The part of a BatchedMesh the pick drives (LevelBatch in the app, a stub in tests). */
export interface LevelTarget {
  setGeometryIdAt(instanceId: number, geometryId: number): unknown
  setVisibleAt(instanceId: number, visible: boolean): unknown
}

interface Cell {
  box: THREE.Box3
  edges: number[] // sorted band edges (every start > 0 of its instances, times the multiplier)
  band: number // the band drawn now, -1 before the first update
  instances: LevelInstance[]
}

/** The band of distance `d` among sorted edges: how many edges are <= d. */
export function bandOf(d: number, edges: readonly number[]): number {
  let lo = 0
  let hi = edges.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (edges[mid] <= d) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** How much earlier than its edge a cell is asked again (u): far above what the sums can be off by. */
const EARLY = 1e-3
/** A step longer than this (u), or one that is no number, asks every cell. */
const JUMP = 1e6

/** Instances grouped by cell; `update` re-picks only the cells whose band changed. */
export class LevelCells {
  private readonly cells: Cell[] = []
  private readonly multiplier: number
  /** How far the camera has gone in all, step by step, and how far it must have gone before a cell can be in another band; the least of those. */
  private way = 0
  private due: Float64Array = new Float64Array(0)
  private soonest = -Infinity
  private readonly last = new THREE.Vector3(NaN, NaN, NaN)

  constructor(multiplier = 1) {
    this.multiplier = multiplier
  }

  /** Adds a cell (its world box and its instances). */
  addCell(box: THREE.Box3, instances: LevelInstance[]): void {
    const set = new Set<number>()
    for (const inst of instances) for (let k = 1; k < inst.starts.length; k++) set.add(inst.starts[k] * this.multiplier)
    const edges = [...set].filter((e) => e > 0).sort((a, b) => a - b)
    this.cells.push({ box: box.clone(), edges, band: -1, instances })
    this.askAll()
  }

  private askAll(): void {
    this.due = new Float64Array(this.cells.length).fill(-Infinity)
    this.soonest = -Infinity
  }

  /**
   * Re-picks the cells whose distance band changed; returns the number of instances walked. The distance to a box changes by no
   * more than the camera moves, so a cell that was `m` from its nearest edge is left alone until the camera has gone `m`.
   */
  update(camera: THREE.Vector3, target: LevelTarget): number {
    const step = this.last.distanceTo(camera)
    this.last.copy(camera)
    if (step < JUMP) this.way += step
    else this.askAll()
    const { way, due } = this
    if (way < this.soonest) return 0
    let walked = 0, soonest = Infinity
    for (let i = 0; i < due.length; i++) {
      if (way < due[i]) { if (due[i] < soonest) soonest = due[i]; continue }
      const cell = this.cells[i], edges = cell.edges
      const d = cell.box.distanceToPoint(camera)
      const band = bandOf(d, edges)
      due[i] = way - EARLY + Math.min(band > 0 ? d - edges[band - 1] : Infinity, band < edges.length ? edges[band] - d : Infinity)
      if (!(due[i] >= soonest)) soonest = due[i]
      if (band === cell.band) continue
      cell.band = band
      for (const inst of cell.instances) {
        const g = geometryForLevel(levelAt(d, inst.starts, this.multiplier), inst.levelGeometry)
        if (g < 0) target.setVisibleAt(inst.instanceId, false)
        else {
          target.setGeometryIdAt(inst.instanceId, g)
          target.setVisibleAt(inst.instanceId, true)
        }
        walked++
      }
    }
    this.soonest = soonest
    return walked
  }

  /** Pins every instance to its finest level (the gate: the instanced path alone changes nothing). */
  pinFinest(target: LevelTarget): void {
    this.askAll()
    for (const cell of this.cells) {
      cell.band = -1
      for (const inst of cell.instances) {
        const g = geometryForLevel(0, inst.levelGeometry)
        if (g < 0) continue
        target.setGeometryIdAt(inst.instanceId, g)
        target.setVisibleAt(inst.instanceId, true)
      }
    }
  }
}
markPure(LevelBatch.prototype.onBeforeRender)
