// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { movingMesh } from './replayCamera3d'

/**
 * nearestCast3d.ts — the nearest hit of a ray over a fixed list of objects, the same answer as
 * `raycaster.intersectObjects(objects, false)[0]`, with an early stop (the surface caster's: meshes
 * visited by their entry along the ray, nearest first, and none past the best hit so far).
 *
 * Why it is the same answer: a hit lies on one of the mesh's triangles, so inside its world box
 * (grown by BOX_EPS against rounding); its distance is at least the ray's entry into that box. Once
 * the next mesh's entry lies beyond the best hit, no later mesh can hit nearer, nor tie. Each mesh
 * visited is raycast by its own `raycast` exactly as `intersectObjects` does (the same raycaster,
 * layers test included), and the best is chosen as three's stable distance sort does: the smaller
 * distance, ties to the earlier object in the list (and, within one object, the earlier hit pushed).
 *
 * Bounds: a fixed mesh's world box is built once, at the first cast, from its matrixWorld then. The
 * assumption: map pickables never move once the first cast is made (three exposes no matrixWorld
 * version to watch; a change of surfaces builds a new caster, `Ground.setPickables`, and the
 * `rayVerify` switch reports any cast this assumption would break). The ones that may move are
 * `movingMesh`'s (motion nodes, Forge props): a plain one has its box re-read from its current
 * matrixWorld at every cast, and skinned, morphed, instanced or batched meshes and non-meshes are
 * never skipped (raycast at every cast, visited first).
 */

/** Boxes are grown by this much (world units): a conservative box only visits more meshes. */
const BOX_EPS = 1e-4
/** The stop's slack (world units): a mesh whose entry is within it of the best hit is still visited. */
const STOP_SLACK = 1e-6

/** The objects' kinds: world box built once; world box re-read from the current matrixWorld at every cast; never skipped. */
const Kind = { Fixed: 0, Moving: 1, Always: 2 } as const

export class NearestCaster {
  readonly objects: readonly THREE.Object3D[]
  private readonly kinds: Uint8Array
  /** Per object: its local box (Moving) or world box (Fixed), as [minX, minY, minZ, maxX, maxY, maxZ]. */
  private readonly boxes: Float64Array
  private readonly entries: Float64Array
  private readonly order: number[] = []
  private readonly hits: THREE.Intersection[] = []
  private readonly box = new THREE.Box3()
  private readonly byEntry = (a: number, b: number): number => this.entries[a] - this.entries[b] || a - b
  /** The last cast's count of objects raycast (for tests and stats). */
  visited = 0
  /** The object the last occlusion test met on the ray, -1 for none yet (`occludes`). */
  private blocker = -1

  private built = false

  constructor(objects: readonly THREE.Object3D[]) {
    this.objects = objects
    this.kinds = new Uint8Array(objects.length)
    this.boxes = new Float64Array(objects.length * 6)
    this.entries = new Float64Array(objects.length)
  }

  /**
   * build: the bounds, at the first cast (the map is placed and drawn by then), from each object's
   * matrixWorld as it stands: the matrix its own `raycast` reads.
   */
  private build(): void {
    this.built = true
    const box = this.box
    this.objects.forEach((o, n) => {
      const m = o as THREE.Mesh
      if (!m.isMesh || !m.geometry || movingMesh(m) && !plainMover(m)) { this.kinds[n] = Kind.Always; return }
      const g = m.geometry
      box.makeEmpty()
      if (g.boundsTree) g.boundsTree.getBoundingBox(box)
      if (!g.boundingBox) g.computeBoundingBox()
      if (g.boundingBox) box.union(g.boundingBox)
      const moving = movingMesh(m)
      if (!moving) box.applyMatrix4(m.matrixWorld)
      const v = [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z]
      if (box.isEmpty() || !v.every(Number.isFinite)) { this.kinds[n] = Kind.Always; return }
      this.kinds[n] = moving ? Kind.Moving : Kind.Fixed
      this.boxes.set(v, n * 6)
    })
  }

  /**
   * cast: `raycaster.intersectObjects(objects, false)[0] ?? null` for the raycaster as set (ray,
   * near, far, layers, firstHitOnly).
   */
  cast(raycaster: THREE.Raycaster): THREE.Intersection | null {
    if (!this.built) this.build()
    const { objects, kinds, entries, order, hits } = this
    const ray = raycaster.ray
    const far = raycaster.far
    // Slab distances are in units of the direction's length; hit distances are world distances.
    const scale = ray.direction.length()
    const reach = scale > 0 ? (far + STOP_SLACK) / scale : 0
    order.length = 0
    for (let n = 0; n < objects.length; n++) {
      const kind = kinds[n]
      let entry = -Infinity
      if (kind !== Kind.Always && scale > 0) {
        const t = kind === Kind.Fixed ? this.entryFixed(n, ray, reach) : this.entryMoving(n, ray, reach)
        // Missed, or met only behind the origin or beyond far (a hit there is dropped by far anyway).
        if (t === Infinity) continue
        entry = t * scale
      }
      entries[n] = entry
      order.push(n)
    }
    order.sort(this.byEntry)
    let best: THREE.Intersection | null = null
    let bestIndex = -1
    let visited = 0
    for (let k = 0; k < order.length; k++) {
      const n = order[k]
      if (best && entries[n] > best.distance + STOP_SLACK) break
      const o = objects[n]
      if (!o.layers.test(raycaster.layers)) continue
      hits.length = 0
      o.raycast(raycaster, hits)
      visited++
      for (let h = 0; h < hits.length; h++) {
        const hit = hits[h]
        if (!best || hit.distance < best.distance || (hit.distance === best.distance && n < bestIndex)) {
          best = hit
          bestIndex = n
        }
      }
    }
    hits.length = 0
    this.visited = visited
    return best
  }

  /**
   * occludes: whether `raycaster.intersectObjects(objects, false).length > 0` for the raycaster as set:
   * any hit, stopping at the first (an occlusion test needs no nearest). Whether one object is hit does
   * not depend on the others, so the order is free: the object that was in the way last time goes first,
   * since an aim held on a wall meets the same one frame after frame. Then the rest, in list order.
   */
  occludes(raycaster: THREE.Raycaster): boolean {
    if (!this.built) this.build()
    this.visited = 0
    const scale = raycaster.ray.direction.length()
    const reach = scale > 0 ? (raycaster.far + STOP_SLACK) / scale : 0
    const last = this.blocker
    if (last >= 0 && this.blocks(last, raycaster, scale, reach)) return true
    for (let n = 0, l = this.objects.length; n < l; n++) {
      if (n === last || !this.blocks(n, raycaster, scale, reach)) continue
      this.blocker = n
      return true
    }
    return false
  }

  /** blocks: whether object `n` is hit by the raycaster as set (`scale`: its direction's length, `reach`: its far in those units). */
  private blocks(n: number, raycaster: THREE.Raycaster, scale: number, reach: number): boolean {
    const kind = this.kinds[n]
    if (kind !== Kind.Always && scale > 0) {
      const t = kind === Kind.Fixed ? this.entryFixed(n, raycaster.ray, reach) : this.entryMoving(n, raycaster.ray, reach)
      if (t === Infinity) return false
    }
    const o = this.objects[n]
    if (!o.layers.test(raycaster.layers)) return false
    const hits = this.hits
    hits.length = 0
    o.raycast(raycaster, hits)
    this.visited++
    const hit = hits.length > 0
    hits.length = 0
    return hit
  }

  /** entryFixed: the ray's entry distance into object `n`'s world box (grown), Infinity when it misses within [0, far]. */
  private entryFixed(n: number, ray: THREE.Ray, far: number): number {
    const b = this.boxes
    const o = n * 6
    return slabEntry(ray, b[o] - BOX_EPS, b[o + 1] - BOX_EPS, b[o + 2] - BOX_EPS, b[o + 3] + BOX_EPS, b[o + 4] + BOX_EPS, b[o + 5] + BOX_EPS, far)
  }

  /** entryMoving: as `entryFixed`, the local box carried by the object's current matrixWorld. */
  private entryMoving(n: number, ray: THREE.Ray, far: number): number {
    const b = this.boxes
    const o = n * 6
    const box = this.box
    box.min.set(b[o], b[o + 1], b[o + 2])
    box.max.set(b[o + 3], b[o + 4], b[o + 5])
    box.applyMatrix4(this.objects[n].matrixWorld)
    return slabEntry(ray, box.min.x - BOX_EPS, box.min.y - BOX_EPS, box.min.z - BOX_EPS, box.max.x + BOX_EPS, box.max.y + BOX_EPS, box.max.z + BOX_EPS, far)
  }
}

/** One difference between the full cast and the early stop (`window.__it3dRayVerify.samples`). */
export interface RayVerifySample {
  origin: [number, number, number]
  dir: [number, number, number]
  far: number
  oldPoint: [number, number, number] | null
  newPoint: [number, number, number] | null
  oldFace: number | null
  newFace: number | null
  oldMesh: string | null
  newMesh: string | null
  /** An occlusion test's (`anyHit`) early answer: hit or not. */
  newBlocked?: boolean
}

/**
 * The rayVerify switch's record (`window.__it3dRayVerify`): `casts` checked, `mismatches` found (the
 * first 20 kept in `samples`), and `sameRay`: casts whose origin, direction and far exactly equal one
 * of the previous 16 casts (what a cache shared between `Ground.hit` and `Ground.hitFace` could serve).
 */
export interface RayVerifyStats {
  casts: number
  mismatches: number
  sameRay: number
  samples: RayVerifySample[]
}

declare global {
  interface Window {
    __it3dRayVerify?: RayVerifyStats
  }
}

const SAMPLES_KEPT = 20
const RECENT_KEPT = 16
const recent = new Float64Array(RECENT_KEPT * 7)
let recentNext = 0
let recentCount = 0

/** rayVerifyStats: the record on `window` (made on first use). */
export function rayVerifyStats(): RayVerifyStats {
  const w = (typeof window !== 'undefined' ? window : globalThis) as { __it3dRayVerify?: RayVerifyStats }
  if (!w.__it3dRayVerify) w.__it3dRayVerify = { casts: 0, mismatches: 0, sameRay: 0, samples: [] }
  return w.__it3dRayVerify
}

/**
 * verifiedCast: the full `intersectObjects` cast and the early stop's for the raycaster as set
 * (`anyHit`: its occlusion test, `occludes`, compared as hit or no hit); records the comparison
 * (`rayVerifyStats`) and returns the full cast's answer.
 */
export function verifiedCast(caster: NearestCaster, raycaster: THREE.Raycaster, anyHit = false): THREE.Intersection | null {
  const stats = rayVerifyStats()
  const { origin, direction } = raycaster.ray
  const far = raycaster.far
  const key = [origin.x, origin.y, origin.z, direction.x, direction.y, direction.z, far]
  for (let r = 0; r < recentCount; r++) {
    let same = true
    for (let i = 0; i < 7 && same; i++) same = recent[r * 7 + i] === key[i]
    if (same) { stats.sameRay++; break }
  }
  recent.set(key, recentNext * 7)
  recentNext = (recentNext + 1) % RECENT_KEPT
  recentCount = Math.min(recentCount + 1, RECENT_KEPT)
  const old = raycaster.intersectObjects(caster.objects as THREE.Object3D[], false)[0] ?? null
  if (anyHit) {
    // An occlusion test compares hit or no hit only (the early stop's hit is any, not the nearest).
    const blocked = caster.occludes(raycaster)
    stats.casts++
    if (blocked !== (old !== null)) record(stats, raycaster, old, null, blocked)
    return old
  }
  const neu = caster.cast(raycaster)
  stats.casts++
  const differs = (old === null) !== (neu === null) || (old !== null && neu !== null && (
    old.point.distanceTo(neu.point) > 1e-4 || (old.faceIndex ?? null) !== (neu.faceIndex ?? null) || old.object !== neu.object
  ))
  if (differs) record(stats, raycaster, old, neu, null)
  return old
}

/** record: one mismatch, its sample kept among the first SAMPLES_KEPT (`newBlocked`: an occlusion test's answer). */
function record(stats: RayVerifyStats, raycaster: THREE.Raycaster, old: THREE.Intersection | null, neu: THREE.Intersection | null, newBlocked: boolean | null): void {
  stats.mismatches++
  if (stats.samples.length >= SAMPLES_KEPT) return
  const { origin, direction } = raycaster.ray
  const v = (p: THREE.Vector3 | undefined): [number, number, number] | null => (p ? [p.x, p.y, p.z] : null)
  stats.samples.push({
    origin: [origin.x, origin.y, origin.z],
    dir: [direction.x, direction.y, direction.z],
    far: raycaster.far,
    oldPoint: v(old?.point), newPoint: v(neu?.point),
    oldFace: old?.faceIndex ?? null, newFace: neu?.faceIndex ?? null,
    oldMesh: old ? old.object.name || old.object.uuid : null, newMesh: neu ? neu.object.name || neu.object.uuid : null,
    ...(newBlocked !== null ? { newBlocked } : {}),
  })
}

/** plainMover: a moving mesh whose triangles move only with its matrixWorld (a motion node's, a Forge prop's). */
function plainMover(m: THREE.Mesh): boolean {
  if ((m as THREE.SkinnedMesh).isSkinnedMesh || (m as THREE.InstancedMesh).isInstancedMesh || (m as { isBatchedMesh?: boolean }).isBatchedMesh) return false
  return !m.geometry.morphAttributes?.position?.length
}

/**
 * slabEntry: the distance along `ray` (unit direction) at which it enters the box, clamped at 0
 * (an origin inside gives 0); Infinity when the ray misses it, or meets it only behind the origin
 * or beyond `far`. Inclusive: a ray grazing a face enters.
 */
function slabEntry(ray: THREE.Ray, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, far: number): number {
  const p = ray.origin
  const d = ray.direction
  let t0 = 0
  let t1 = far
  // x
  if (d.x === 0) { if (p.x < x0 || p.x > x1) return Infinity }
  else {
    let u = (x0 - p.x) / d.x, w = (x1 - p.x) / d.x
    if (u > w) { const s = u; u = w; w = s }
    if (u > t0) t0 = u
    if (w < t1) t1 = w
    if (t0 > t1) return Infinity
  }
  // y
  if (d.y === 0) { if (p.y < y0 || p.y > y1) return Infinity }
  else {
    let u = (y0 - p.y) / d.y, w = (y1 - p.y) / d.y
    if (u > w) { const s = u; u = w; w = s }
    if (u > t0) t0 = u
    if (w < t1) t1 = w
    if (t0 > t1) return Infinity
  }
  // z
  if (d.z === 0) { if (p.z < z0 || p.z > z1) return Infinity }
  else {
    let u = (z0 - p.z) / d.z, w = (z1 - p.z) / d.z
    if (u > w) { const s = u; u = w; w = s }
    if (u > t0) t0 = u
    if (w < t1) t1 = w
    if (t0 > t1) return Infinity
  }
  return t0
}
