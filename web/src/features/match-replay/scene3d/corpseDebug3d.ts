// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * corpseDebug3d.ts — A READOUT OF THE RAGDOLL BAKES NEAR A POINT, for tools
 * (`window.__it3dCorpseDebug(near?, radius?)`): why a body sinks, rests in the air, or goes
 * through a wall. It answers `{ ragdoll, queue, deaths }`: the bakery's counters, its queue (what
 * the next bake waits on, `gate`; how many wait; the head), and the deaths near the point.
 * Nothing runs until it is called; a call reads the bakery's kept bakes and, for
 * the deaths asked only, re-poses the working skeleton (`startOf`, to place the pelvis track in
 * the world) and reads the body surfaces' triangles in a thin column under the pelvis.
 *
 * Coordinates: the readout is in Halo axes (z up). Halo (x, y, z) = three (x, -z, y), the
 * inverse of `toThree` (`tracks3d`: three = (x, z, -y)). Heights are Halo z (three y).
 *
 * The triangle set is the bakes' own (`bodySurfaces` of `Ground.surfaces()`, the list the
 * bakery made its `MeshTriangleSource` and the worker's world from), read with each mesh's
 * current world matrix.
 */
import * as THREE from 'three'
import type { MeshBVH } from 'three-mesh-bvh'

import type { ActionContext } from './actionScene3d'
import type { Death3d } from './deaths3d'
import type { Motion3d } from './motion3d'
import { SAMPLE_RATE, type RagdollBake } from './ragdollBake3d'
import type { BakeryQueue, RagdollReadout } from './ragdollBakery3d'
import { readDeathFrame } from './ragdollBones3d'
import { startOf, type Scratch } from './ragdollStart3d'
import type { TriangleSource } from './ragdollPatch3d'
import { surfaceFamily } from './surfaceProbe3d'

export type Vec3 = [number, number, number]

/** haloOf: three.js axes to Halo axes (z up), the inverse of `toThree`. */
export function haloOf(x: number, y: number, z: number): Vec3 {
  return [x, -z, y]
}

/** threeOf: Halo axes to three.js axes (`toThree`). */
export function threeOf(x: number, y: number, z: number): Vec3 {
  return [x, z, -y]
}

const round3 = (v: number) => Math.round(v * 1000) / 1000

/**
 * sampleTrack: a world track (three axes, 3 numbers per sample at `rate` per second) as
 * [seconds, x, y, z] rows in Halo axes, about `hz` rows per second; the last sample always ends it.
 */
export function sampleTrack(world: ArrayLike<number>, rate: number, hz = 10): number[][] {
  const n = Math.floor(world.length / 3)
  const step = Math.max(1, Math.round(rate / hz))
  const row = (i: number) => [round3(i / rate), ...haloOf(world[3 * i], world[3 * i + 1], world[3 * i + 2]).map(round3)]
  const out: number[][] = []
  for (let i = 0; i < n; i += step) out.push(row(i))
  if (n > 0 && (n - 1) % step !== 0) out.push(row(n - 1))
  return out
}

/** lowestSample: the index of the track's lowest sample (three y), -1 for an empty track. */
export function lowestSample(world: ArrayLike<number>): number {
  let best = -1
  for (let i = 0; 3 * i + 2 < world.length; i++) if (best < 0 || world[3 * i + 1] < world[3 * best + 1]) best = i
  return best
}

/** What a triangle came from. */
export interface TriangleTag {
  family: string | null
  mesh: string
}

/** A triangle crossing a vertical line: its height there (Halo z) and what it came from. */
export interface ColumnHit extends TriangleTag {
  height: number
}

/**
 * columnHits: the triangles (`tris`, three axes, 9 numbers each, tagged by `tags[t]`) the
 * vertical line through three (x, z) crosses, with their height there (Halo z = three y),
 * highest first. A triangle seen edge-on from above (a wall) is skipped.
 */
export function columnHits(tris: ArrayLike<number>, tags: readonly TriangleTag[], x: number, z: number): ColumnHit[] {
  const hits: ColumnHit[] = []
  for (let t = 0; 9 * t + 8 < tris.length; t++) {
    const o = 9 * t
    const ax = tris[o], ay = tris[o + 1], az = tris[o + 2]
    const ux = tris[o + 3] - ax, uy = tris[o + 4] - ay, uz = tris[o + 5] - az
    const vx = tris[o + 6] - ax, vy = tris[o + 7] - ay, vz = tris[o + 8] - az
    const det = ux * vz - vx * uz
    if (Math.abs(det) < 1e-12) continue
    const px = x - ax, pz = z - az
    const s = (px * vz - vx * pz) / det
    const r = (ux * pz - px * uz) / det
    const e = 1e-7
    if (s < -e || r < -e || s + r > 1 + e) continue
    hits.push({ height: ay + s * uy + r * vy, ...(tags[t] ?? { family: null, mesh: '' }) })
  }
  return hits.sort((a, b) => b.height - a.height)
}

/** The column around a point: the highest hit at or below it, the lowest above it, and the topmost. */
export interface Column {
  below: ColumnHit | null
  above: ColumnHit | null
  top: ColumnHit | null
  count: number
}

/** columnAt: from `hits` (any order), the ones under and over height `h` (Halo z). */
export function columnAt(hits: readonly ColumnHit[], h: number): Column {
  let below: ColumnHit | null = null
  let above: ColumnHit | null = null
  let top: ColumnHit | null = null
  for (const c of hits) {
    if (!top || c.height > top.height) top = c
    if (c.height <= h) {
      if (!below || c.height > below.height) below = c
    } else if (!above || c.height < above.height) above = c
  }
  const r = (c: ColumnHit | null) => c && { ...c, height: round3(c.height) }
  return { below: r(below), above: r(above), top: r(top), count: hits.length }
}

/** The column's reach below and above the pelvis (u). */
const COLUMN_DOWN = 20
const COLUMN_UP = 20
/** The column's half-width (u): the line test itself is exact, this only bounds the index walk. */
const COLUMN_HALF = 0.01

/** meshName: the mesh's name, else its nearest named ancestor's, '(unnamed)' with none. */
function meshName(o: THREE.Object3D): string {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.name) return p === o ? p.name : `${p.name}>${o.type}`
  return '(unnamed)'
}

/**
 * columnTriangles: the triangles of `meshes` (world axes) whose bounds touch the vertical column
 * through three (x, z) from `y0` to `y1`, each tagged with its mesh's family and name. Reads each
 * mesh's raycast index (`boundsTree`); a mesh with none, or with no vertex index, is skipped, as
 * `MeshTriangleSource` skips it.
 */
export function columnTriangles(meshes: readonly THREE.Mesh[], x: number, z: number, y0: number, y1: number): { tris: Float32Array; tags: TriangleTag[] } {
  const world = new THREE.Box3(new THREE.Vector3(x - COLUMN_HALF, y0, z - COLUMN_HALF), new THREE.Vector3(x + COLUMN_HALF, y1, z + COLUMN_HALF))
  const local = new THREE.Box3()
  const inv = new THREE.Matrix4()
  const v = new THREE.Vector3()
  const out: number[] = []
  const tags: TriangleTag[] = []
  for (const mesh of meshes) {
    const tree = mesh.geometry.boundsTree as MeshBVH | undefined
    if (!tree || !mesh.geometry.index) continue
    local.copy(world).applyMatrix4(inv.copy(mesh.matrixWorld).invert())
    const tag: TriangleTag = { family: surfaceFamily(mesh), mesh: meshName(mesh) }
    tree.shapecast({
      intersectsBounds: (b) => b.intersectsBox(local),
      intersectsTriangle: (tri) => {
        for (const p of [tri.a, tri.b, tri.c]) {
          v.copy(p).applyMatrix4(mesh.matrixWorld)
          out.push(v.x, v.y, v.z)
        }
        tags.push(tag)
        return false
      },
    })
  }
  return { tris: Float32Array.from(out), tags }
}

/** What the readout reads from the bakery (`RagdollBakery.debugSource`). */
export interface CorpseDebugSource {
  ctx: ActionContext
  motion: Motion3d
  scratch: Scratch | null
  world: TriangleSource | null
  surfaces: readonly THREE.Mesh[]
  deaths: readonly Death3d[]
  keyOf(d: Death3d): string
  /** undefined: not baked yet; null: the bake failed. */
  bakeOf(key: string): RagdollBake | null | undefined
  inFlight: string | null
}

/** One death's readout. */
export interface CorpseDebugEntry {
  key: string
  victim: string
  killer: string
  deathFrame: number
  /** Doc time (s, frame / film fps): the timeline's seconds. */
  deathS: number
  fallStartS: number | null
  fallKind: string | null
  /** Victim's feet at death (Halo axes). */
  at: Vec3
  status: 'baked' | 'failed' | 'pending' | 'inFlight' | 'noBody'
  seconds?: number
  rested?: boolean
  stats?: RagdollBake['stats']
  /** Feet of the baked skeleton's root (Halo axes) and its yaw (rad). */
  feet?: Vec3
  yaw?: number
  /** [seconds since the fall starts, pelvis x, y, z] (Halo axes), about 10 per second. */
  pelvis?: number[][]
  /** Why the pelvis could not be placed in the world (the skeleton could not be re-posed). */
  pelvisError?: string
  rest?: { t: number; pelvis: Vec3; column: Column; viewTopZ: number | null }
  lowest?: { t: number; pelvis: Vec3; column: Column; viewTopZ: number | null }
}

/**
 * corpseDebug: the readout of each death whose feet at death lie within `radius` (u) of `near`
 * (Halo axes), every death without `near`.
 */
export function corpseDebug(src: CorpseDebugSource, near?: readonly number[], radius = 3): CorpseDebugEntry[] {
  const fps = Math.max(1, src.ctx.inputs().framesPerSecond)
  const centre = near && near.length >= 3 ? threeOf(near[0], near[1], near[2]) : null
  const out: CorpseDebugEntry[] = []
  for (const d of src.deaths) {
    if (centre && Math.hypot(d.at.x - centre[0], d.at.y - centre[1], d.at.z - centre[2]) > radius) continue
    const key = src.keyOf(d)
    const bake = src.bakeOf(key)
    const entry: CorpseDebugEntry = {
      key,
      victim: d.victim,
      killer: d.killer,
      deathFrame: d.frame,
      deathS: round3(d.frame / fps),
      fallStartS: d.body ? round3(d.body.start / fps) : null,
      fallKind: d.body?.fall.kind ?? null,
      at: haloOf(d.at.x, d.at.y, d.at.z).map(round3) as Vec3,
      status: !d.body ? 'noBody' : bake ? 'baked' : bake === null ? 'failed' : src.inFlight === key ? 'inFlight' : 'pending',
    }
    out.push(entry)
    if (!bake) continue
    entry.seconds = round3(bake.seconds)
    entry.rested = bake.rested
    entry.stats = { ...bake.stats }
    entry.feet = haloOf(bake.feet.x, bake.feet.y, bake.feet.z).map(round3) as Vec3
    entry.yaw = round3(bake.yaw)
    const world = worldPelvis(src, d, bake)
    if (typeof world === 'string') {
      entry.pelvisError = world
      continue
    }
    entry.pelvis = sampleTrack(world, SAMPLE_RATE)
    const n = Math.floor(world.length / 3)
    if (n === 0) continue
    entry.rest = readAt(src, world, n - 1)
    entry.lowest = readAt(src, world, lowestSample(world))
  }
  return out
}

/**
 * worldPelvis: the bake's pelvis track in the world (three axes). The track is the pelvis's
 * local position (`pelvisLocal`: relative to its parent, which the bake does not drive); the
 * parent's world matrix is the death pose's, read again by re-posing the working skeleton
 * (`startOf`) as the bake did. A string says why it could not.
 */
function worldPelvis(src: CorpseDebugSource, d: Death3d, bake: RagdollBake): Float32Array | string {
  if (!src.scratch || !src.world) return 'no Spartan or world loaded'
  const start = startOf(src.ctx, src.motion, src.scratch, src.world, d)
  if (!start) return 'victim not read alive before the death'
  const frame = readDeathFrame(start.bones, start.names)
  if (!frame) return 'skeleton lacks the driven bones'
  const parent = frame.pelvisParentInv.clone().invert()
  const out = new Float32Array(bake.pelvis.length)
  const v = new THREE.Vector3()
  for (let i = 0; 3 * i + 2 < bake.pelvis.length; i++) v.fromArray(bake.pelvis, 3 * i).applyMatrix4(parent).toArray(out, 3 * i)
  return out
}

/** readAt: sample `i`'s pelvis (Halo axes), the body surfaces' column there, and the first surface the view's own ground ray (`Ground.hit`, every pickable) meets coming down from the column's top. */
function readAt(src: CorpseDebugSource, world: Float32Array, i: number): NonNullable<CorpseDebugEntry['rest']> {
  const x = world[3 * i], y = world[3 * i + 1], z = world[3 * i + 2]
  const { tris, tags } = columnTriangles(src.surfaces, x, z, y - COLUMN_DOWN, y + COLUMN_UP)
  const ground = src.ctx.ground.hit(new THREE.Vector3(x, y + COLUMN_UP, z), new THREE.Vector3(0, -1, 0), COLUMN_UP + COLUMN_DOWN)
  return {
    t: round3(i / SAMPLE_RATE),
    pelvis: haloOf(x, y, z).map(round3) as Vec3,
    column: columnAt(columnHits(tris, tags, x, z), y),
    viewTopZ: ground ? round3(ground.y) : null,
  }
}

declare global {
  interface Window {
    /** The ragdoll bakes near a point (Halo axes), `corpseDebug3d`; installed by the bakery. */
    __it3dCorpseDebug?: (near?: readonly number[], radius?: number) => CorpseDebugReadout
  }
}

/** The hook's answer: the bakery's counters (`window.__it3dRagdoll`), its queue, and the deaths near the point. */
export interface CorpseDebugReadout {
  ragdoll: RagdollReadout | null
  queue: BakeryQueue
  deaths: CorpseDebugEntry[]
}
