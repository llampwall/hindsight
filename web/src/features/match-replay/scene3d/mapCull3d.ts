// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapCull3d.ts — THE INSTANCED BATCHES' OWN DRAW LIST FOR THE MAIN SCENE PASS (docs/design/hidden-map-culling.md, 2a round 1).
 *
 * The instanced map batches (`plantBatch3d`, a `LevelBatch` each) draw from three r170's BatchedMesh
 * list: `_multiDrawStarts`, `_multiDrawCounts`, `_multiDrawCount`, plus the indirect texture that maps
 * draw k (gl_DrawID) to its instance. The level pick owns that list (`setVisibleAt`, `setGeometryIdAt`)
 * and every camera draws from it: shadows, probes, minimap, top-down, the outline mask, the exposure meter.
 *
 * For the main scene pass alone, with the console's `mapCull` knob on (`perfToggles3d`, off by default),
 * each batch and its prepass and back-face siblings (`batchedSibling`, which reads the counts through
 * from the source) draw from OUR counts instead: three's list, entry for entry, with the count of every
 * entry whose placed object is hidden set to 0. Same starts, same length, same indirect texture, so
 * gl_DrawID still finds the right instance; only the hidden objects' triangles drop.
 *
 * Nothing of three's is ever written: `LevelBatch` keeps three's counts behind an accessor and hands
 * ours out only while (a) `withMainScenePass` runs (the pass driver, `postFx3d`'s scene pass, sets it
 * around that one render, try/finally), (b) the knob is on, and (c) a main-list `onBeforeRender` ran
 * for the batch in this pass (`armed`: a shadow render calls it with no scene, and the shadow map
 * renders before any main draw, so a shadow draw inside the pass still reads three's list). An
 * exception anywhere leaves three's list untouched: there is nothing to restore.
 *
 * Visibility is per placed object (a unit), never per instance id: a placed object is one instance in
 * each batch its primitives joined, and the level pick changes its geometry or hides it there; our
 * list reads the unit's flag through the instance's unit (`unitOf`) at each build. Rebuilt only when
 * three's list was rebuilt or a unit's flag changed.
 *
 * Round 1 has no queries: every unit is visible unless the console forces some hidden
 * (`window.__it3dMapCull.force({ hideAll, hideIds })`, `.clear()`). `window.__it3dBatchInventory()`
 * lists what the batches hold (`batchInventory`).
 */

/** What the pass driver and the knob say now. */
export const mapCullState = {
  /** The console's `mapCull` knob, and the view is the perspective one (the scene sets it each frame). */
  enabled: false,
  /** Inside the main scene pass's render (`withMainScenePass`). */
  mainPass: false,
  /** The console forced the flags (`__it3dMapCull.force`): the query loop rests until `clear()`. */
  forced: false,
  /** The console froze the loop (`__it3dMapCull.freeze`): flags kept, no queries, until `unfreeze()`. */
  frozen: false,
  /** The flags' source with the knob on: the depth pyramid test (`mapCullPyramid3d`, default) or round 3's queries (`mapCullLoop3d`). */
  source: 'pyramid' as MapCullSource,
}

/** The two visibility sources behind the `mapCull` knob. */
export type MapCullSource = 'pyramid' | 'queries'

const afterMainPass = new Set<() => void>()

/** onAfterMainPass: `fn` runs after each main scene pass's render (the pyramid test's draws); returns its removal. */
export function onAfterMainPass(fn: () => void): () => void {
  afterMainPass.add(fn)
  return () => afterMainPass.delete(fn)
}

/** A batch the swap covers (the part of `LevelBatch` this file drives; a stub in tests). */
export interface CullTarget {
  /** A main-list onBeforeRender ran for this batch in this pass. */
  armed: boolean
}

const targets = new Set<CullTarget>()

/** withMainScenePass runs `render` (the main scene pass's one render) with the flag up; every batch is disarmed before and after. */
export function withMainScenePass<T>(render: () => T): T {
  for (const t of targets) t.armed = false
  mapCullState.mainPass = true
  let out: T
  try {
    out = render()
  } finally {
    mapCullState.mainPass = false
    for (const t of targets) t.armed = false
  }
  for (const fn of afterMainPass) fn()
  return out
}

/** swapActive: whether `target`'s draw now reads our list. */
export function swapActive(target: CullTarget): boolean {
  return mapCullState.enabled && mapCullState.mainPass && target.armed
}

/** The placed objects (units) and their visible flags, shared by every batch of the loaded map. */
export class CullUnits {
  readonly keys: string[] = []
  private readonly index = new Map<string, number>()
  visible = new Uint8Array(0)
  /** Bumped at each flag change: a batch's list is rebuilt when it moved. */
  version = 0

  /** The unit of `key` (a node and its placement), added visible if new. */
  unitOf(key: string): number {
    let u = this.index.get(key)
    if (u === undefined) {
      u = this.keys.length
      this.keys.push(key)
      this.index.set(key, u)
      if (u >= this.visible.length) {
        const grown = new Uint8Array(Math.max(64, this.visible.length * 2))
        grown.set(this.visible)
        this.visible = grown
      }
      this.visible[u] = 1
      this.version++
    }
    return u
  }

  get size(): number {
    return this.keys.length
  }

  /** setVisible: one unit's flag; the version moves only on a change. */
  setVisible(u: number, on: boolean): void {
    if (u < 0 || u >= this.keys.length) return
    const v = on ? 1 : 0
    if (this.visible[u] === v) return
    this.visible[u] = v
    this.version++
  }

  /** setAll: every unit's flag. */
  setAll(on: boolean): void {
    this.visible.fill(on ? 1 : 0, 0, this.keys.length)
    this.version++
  }

  clear(): void {
    this.keys.length = 0
    this.index.clear()
    this.visible = new Uint8Array(0)
    this.version++
  }
}

/** The units of the map now loaded (cleared when its last batch goes). */
export const cullUnits = new CullUnits()

/**
 * culledCounts writes our counts for three's list: entry k keeps three's count when the unit of its
 * instance (`indirect[k]`, three's draw-to-instance map) is visible or unknown (-1), else 0. Returns
 * the indices kept. Same length as three's list, so the indirect texture stays right.
 */
export function culledCounts(threeCounts: ArrayLike<number>, indirect: ArrayLike<number>, drawCount: number, unitOf: Int32Array, visible: Uint8Array, out: Int32Array): number {
  let kept = 0
  for (let k = 0; k < drawCount; k++) {
    const instance = indirect[k]
    const u = instance < unitOf.length ? unitOf[instance] : -1
    const c = u < 0 || visible[u] === 1 ? threeCounts[k] : 0
    out[k] = c
    kept += c
  }
  return kept
}

/** Per batch: each instance's unit, its finest triangles and world box (min xyz, max xyz) at load. */
export interface BatchPlacements {
  /** Unit key per instance id (a node's uuid and its placement index). */
  keys: string[]
  /** Finest-level triangles per instance id. */
  triangles: Uint32Array
  /** World box per instance id, 6 floats each. */
  boxes: Float32Array
}

/** One registered batch: its name, its instances' units, and what the inventory reads. */
export interface CullEntry {
  name: string
  unitOf: Int32Array
  placements: BatchPlacements
}

const entries = new Map<CullTarget, CullEntry>()

/** Bumped when a batch registers or goes: the query loop rebuilds its cells when it moved. */
export let cullRegistrations = 0

/** registerCullBatch: `target`'s instances join the units (`placements.keys`); returns the instance-to-unit map. */
export function registerCullBatch(target: CullTarget, name: string, placements: BatchPlacements): Int32Array {
  const unitOf = new Int32Array(placements.keys.length)
  for (let i = 0; i < placements.keys.length; i++) unitOf[i] = cullUnits.unitOf(placements.keys[i])
  entries.set(target, { name, unitOf, placements })
  targets.add(target)
  cullRegistrations++
  installHooks()
  return unitOf
}

/** unregisterCullBatch: the batch is gone; the units go with the last one. */
export function unregisterCullBatch(target: CullTarget): void {
  entries.delete(target)
  targets.delete(target)
  cullRegistrations++
  if (entries.size === 0) cullUnits.clear()
}

/** Per unit: its world box (the union over the batches it joined, 6 floats) and finest triangles (summed). */
export interface UnitBounds {
  boxes: Float32Array
  triangles: Float64Array
}

/** unitBounds: each unit's box and triangles from the registered batches (a unit no batch holds keeps an empty box). */
export function unitBounds(list: Iterable<CullEntry> = entries.values(), units = cullUnits.size): UnitBounds {
  const boxes = new Float32Array(units * 6)
  for (let u = 0; u < units; u++) {
    boxes.fill(Infinity, u * 6, u * 6 + 3)
    boxes.fill(-Infinity, u * 6 + 3, u * 6 + 6)
  }
  const triangles = new Float64Array(units)
  for (const e of list) {
    const { boxes: b, triangles: t } = e.placements
    for (let i = 0; i < e.unitOf.length; i++) {
      const u = e.unitOf[i]
      if (u < 0 || u >= units) continue
      for (let a = 0; a < 3; a++) {
        boxes[u * 6 + a] = Math.min(boxes[u * 6 + a], b[i * 6 + a])
        boxes[u * 6 + a + 3] = Math.max(boxes[u * 6 + a + 3], b[i * 6 + a + 3])
      }
      triangles[u] += t[i]
    }
  }
  return { boxes, triangles }
}

/** A placed object wider than a 2 to 4 m cluster sub-cell, or dense, is its own query unit (structural). */
export const STRUCTURAL_MIN_SIDE = 4
export const STRUCTURAL_MIN_TRIANGLES = 2000

/** sizeClass: 'structural' when the box's largest side is at least 4 m or the finest has 2,000+ triangles, else 'small'. */
export function sizeClass(box: ArrayLike<number>, o: number, triangles: number): 'structural' | 'small' {
  const side = Math.max(box[o + 3] - box[o], box[o + 4] - box[o + 1], box[o + 5] - box[o + 2])
  return side >= STRUCTURAL_MIN_SIDE || triangles >= STRUCTURAL_MIN_TRIANGLES ? 'structural' : 'small'
}

export interface InventoryRow {
  batch: string
  instances: number
  triangles: number
  structural: number
  small: number
  structuralTriangles: number
}

export interface Inventory {
  batches: number
  instances: number
  triangles: number
  /** Placed objects (units) across every batch: an object in several batches counts once. */
  units: number
  structuralUnits: number
  smallUnits: number
  rule: string
  rows: InventoryRow[]
}

/**
 * batchInventory: per batch its instances, finest triangles and size classes (each instance classed
 * by its own box and triangles in that batch), and per placed object (its boxes and triangles summed
 * over the batches it is in) the unit counts. Plain numbers only.
 */
export function batchInventory(list: Iterable<CullEntry>): Inventory {
  const rows: InventoryRow[] = []
  const unitBox = new Map<number, number[]>()
  const unitTris = new Map<number, number>()
  for (const e of list) {
    const { boxes, triangles } = e.placements
    const row: InventoryRow = { batch: e.name, instances: e.unitOf.length, triangles: 0, structural: 0, small: 0, structuralTriangles: 0 }
    for (let i = 0; i < e.unitOf.length; i++) {
      const t = triangles[i]
      row.triangles += t
      if (sizeClass(boxes, i * 6, t) === 'structural') {
        row.structural++
        row.structuralTriangles += t
      } else row.small++
      const u = e.unitOf[i]
      const b = unitBox.get(u)
      if (!b) unitBox.set(u, Array.from(boxes.subarray(i * 6, i * 6 + 6)))
      else for (let a = 0; a < 3; a++) {
        b[a] = Math.min(b[a], boxes[i * 6 + a])
        b[a + 3] = Math.max(b[a + 3], boxes[i * 6 + a + 3])
      }
      unitTris.set(u, (unitTris.get(u) ?? 0) + t)
    }
    rows.push(row)
  }
  let structuralUnits = 0
  for (const [u, b] of unitBox) if (sizeClass(b, 0, unitTris.get(u) ?? 0) === 'structural') structuralUnits++
  rows.sort((a, b) => b.triangles - a.triangles)
  return {
    batches: rows.length,
    instances: rows.reduce((n, r) => n + r.instances, 0),
    triangles: rows.reduce((n, r) => n + r.triangles, 0),
    units: unitBox.size,
    structuralUnits,
    smallUnits: unitBox.size - structuralUnits,
    rule: `structural: largest side >= ${STRUCTURAL_MIN_SIDE} m or finest >= ${STRUCTURAL_MIN_TRIANGLES} triangles`,
    rows,
  }
}

/** applyForce: the console's forced flags (`hideAll`, or `hideIds` unit indices hidden, the rest visible). */
export function applyForce(units: CullUnits, force: { hideAll?: boolean; hideIds?: readonly number[] }): number {
  units.setAll(!force.hideAll)
  if (!force.hideAll) for (const u of force.hideIds ?? []) units.setVisible(u, false)
  let hidden = 0
  for (let u = 0; u < units.size; u++) if (units.visible[u] === 0) hidden++
  return hidden
}

declare global {
  interface Window {
    __it3dBatchInventory?: () => Inventory
    __it3dMapCull?: {
      force: (f: { hideAll?: boolean; hideIds?: number[] }) => { units: number; hidden: number }
      clear: () => { units: number; hidden: number }
      /** Keep the current flags and stop issuing queries (a paired read of the queries' own GPU cost). */
      freeze: () => { units: number; hidden: number; frozen: boolean }
      /** Hand the flags back to the query loop. */
      unfreeze: () => { units: number; hidden: number; frozen: boolean }
      state: () => { enabled: boolean; units: number; hidden: number; batches: number }
      /** The chosen source's last frame (`mapCullPyramid3d` or `mapCullLoop3d`); null before it exists. */
      loop: () => import('./mapCullLoop3d').LoopReport | import('./mapCullPyramid3d').PyramidReport | null
      /** The flags' source ('pyramid' default, or round 3's 'queries'); with an argument, switches to it. */
      source: (s?: MapCullSource) => MapCullSource
    }
  }
}

let hooked = false
function installHooks(): void {
  if (hooked || typeof window === 'undefined') return
  hooked = true
  const hiddenNow = () => {
    let hidden = 0
    for (let u = 0; u < cullUnits.size; u++) if (cullUnits.visible[u] === 0) hidden++
    return hidden
  }
  window.__it3dBatchInventory = () => batchInventory(entries.values())
  window.__it3dMapCull = {
    // A forced set pauses the query loop (it would overwrite the flags); clear() hands them back to it.
    force: (f) => {
      mapCullState.forced = true
      return { units: cullUnits.size, hidden: applyForce(cullUnits, f ?? {}) }
    },
    clear: () => {
      mapCullState.forced = false
      return { units: cullUnits.size, hidden: applyForce(cullUnits, {}) }
    },
    freeze: () => {
      mapCullState.frozen = true
      return { units: cullUnits.size, hidden: hiddenNow(), frozen: true }
    },
    unfreeze: () => {
      mapCullState.frozen = false
      return { units: cullUnits.size, hidden: hiddenNow(), frozen: false }
    },
    state: () => ({ enabled: mapCullState.enabled, units: cullUnits.size, hidden: hiddenNow(), batches: entries.size }),
    loop: () => loopReports.get(mapCullState.source)?.() ?? null,
    source: (s) => {
      if (s === 'pyramid' || s === 'queries') mapCullState.source = s
      return mapCullState.source
    },
  }
}

type SourceReport = import('./mapCullLoop3d').LoopReport | import('./mapCullPyramid3d').PyramidReport

/** Each source's report (`mapCullLoop3d`, `mapCullPyramid3d` set theirs). */
const loopReports = new Map<MapCullSource, () => SourceReport>()
export function setLoopReport(source: MapCullSource, report: (() => SourceReport) | null): void {
  if (report) loopReports.set(source, report)
  else loopReports.delete(source)
}
