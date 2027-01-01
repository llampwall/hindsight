// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * surfaceCaster3d.ts — SHORT FIRST-HIT CASTS AGAINST THE MAP'S SURFACES, for the colliding particle
 * generators (particleGenerators3d genCollide): hundreds of short rays a frame; and the long sight
 * rays of the lens flares and the pad glow (`cast(..., sight = true)`).
 *
 * A map's structure meshes are merged batches whose boxes span most of the map (Recharge: about 60
 * of them hold any point), and their own trees have coarse leaves (100 triangles, mapModel's load
 * budget), so a ray through them all is slow. The caster cuts space into CELL-unit cubes. The first
 * time a cast reaches a cube it LISTS the meshes with a triangle there (each mesh's tree walked down
 * to its first triangle in the cube: well under a millisecond), and rays can already be cast against
 * those meshes' own trees. The cube's own small tree (its world triangles, fine leaves, fast to cast
 * against) is BUILT later, within a budget of BUILD_MS per rendered frame (`SurfaceCaster.beginFrame`)
 * shared by casts and `warm`. A cube with more than TREE_MAX_TRIANGLES is SPLIT into eight halves
 * instead (down to MAX_LEVEL), each built the same way, so no single build is long: Recharge's
 * battery docks hold about 79,000 triangles in one 4-unit cube, and building every cell a first Frag
 * blast reached at once had frozen the replay for 2 to 3 s.
 *
 * The build is on a WORKER (each caster's own, `surfaceCasterWorker3d.ts`): the gather is posted
 * and the cube is PENDING (cast through its candidates' own trees, as an unbuilt cube) until the
 * tree comes back. The tree is the same as the main-thread build's, so the hits do not change.
 * Without a worker the build is on the main thread (a test's page, or the worker's gone).
 *
 * Once the worker holds the caster's surfaces (`shareWorld`, since 2026-12-05), the gather goes
 * there too: `warm` and a cast's build post cube indices, and the worker lists, gathers, splits and
 * builds with this module's own listing and gather (`casterGather3d`, the same code over the same
 * trees and float64 matrices), so the cubes, their trees and the hits are the same.
 *
 * A cast walks only the cubes its segment crosses, in order along the ray (a 3D DDA, Amanatides and
 * Woo), and stops once the nearest hit found lies within the cubes already walked: every triangle
 * that meets a cube (within MARGIN) is in that cube's tree or candidate list, so a nearer hit would
 * have been found there. The hit is the same whichever cubes are built.
 *
 * A SIGHT cast (long rays, every few frames per source) lists the cubes it crosses within its own
 * SHARE of the frame's budget (SIGHT_SHARE of BUILD_MS, and nothing on a quiet frame), and asks the
 * worker to build them (the gather is the main thread's, as for plain casts); it never builds a tree
 * on the main thread (without a worker it only lists). Past its share, where a cube is not listed yet,
 * it casts against the own trees of the meshes whose world boxes meet that cube (`visitUnlisted`).
 * Before 2026-12-04 sight casts never listed: on a first viewing, in areas no particle had reached,
 * each paid dozens of whole-segment casts through the map's coarse merged batches (Origin: up to
 * 5.4 GB/min of allocation, 1,700 mesh casts a frame). Its hit is the same as a plain cast's; only its
 * cost differs. `casterVerify` (perfToggles3d) runs the old path beside it and records differences
 * on `window.__it3dCasterVerify`.
 *
 * A cast can also report the hit triangle's world vertices into storage the caller passes (the
 * player occlusion test re-tests that one triangle the next frame before casting again).
 *
 * A cube keeps its meshes' pose at the time it was listed: a mesh that moves later (a map motion
 * node) is cast where it was. Instanced meshes are not cast against.
 */
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { CELL, MARGIN, MAX_LEVEL, cubeBox, gatherCube, hasTriangleIn, sizeOf } from './casterGather3d'
import { casterVerifyOn } from './perfToggles3d'
import { worldMeshesOf, type WorldArray, type WorldTree } from './ragdollWorld3d'
import type { BuildAnswer, BuildRequest, CasterWorkerIn, CasterWorkerOut, CubeItem, CubesAnswer, WorldReadyAnswer } from './surfaceCasterWorker3d'

export { CELL }

export interface SurfaceHit {
  point: THREE.Vector3
  /** The surface's world unit normal. */
  normal: THREE.Vector3
}

/**
 * The largest world `shareWorld` sends the worker (every distinct buffer once, `worldMeshesOf`'s
 * `bytes`), the ragdoll world's cap: a bigger map keeps the gathers on the main thread.
 */
export const WORLD_MAX_BYTES = 256 * 1024 * 1024
/** About how many bytes of the world one `shareWorld` message carries (a bigger array goes alone). */
const WORLD_SLICE_BYTES = 16 * 1024 * 1024
/** With a host calling `beginFrame`, `sync` reads the clock for a stale frame once every this many calls. */
const SYNC_CLOCK_EVERY = 32
/**
 * Cube trees are built, and cubes listed, at most this many milliseconds a rendered frame (casts and
 * `warm` together; a build started is finished). A frame starts at `SurfaceCaster.beginFrame`; a
 * host that never calls it gets a new frame every FRAME_STALE_MS of wall time.
 */
export const BUILD_MS = 1.5
/**
 * Sight casts list cubes and post their builds only while the frame has spent less than this share
 * of its budget: the rest stays for the plain casts (particle collisions) and `warm` (a grenade's
 * landing spot), which take the whole budget as before.
 */
export const SIGHT_SHARE = 0.5
const FRAME_STALE_MS = 250
/** casterVerify: a sight hit differs when the two points are farther apart than this (world units). */
const VERIFY_EPS = 1e-4
const VERIFY_SAMPLES = 20
/**
 * Once a cast holds a hit, every later tree cast of it stops this far (world units) past that hit:
 * a farther hit loses to it anyway (`offer`), so the tree skips the nodes beyond. The slack is far
 * above the float error between a tree's hit distance and `offer`'s own (about 1e-12 here), so no
 * hit `offer` would keep is cut: the casts' answers are the same, only their cost drops.
 */
const FAR_SLACK = 1e-6

/** A mesh a cube casts against: its tree, and its pose when the cube was listed. */
interface Candidate {
  /** The mesh's index in the caster's `meshes` (the worker's world names candidates by it). */
  n: number
  tree: MeshBVH
  world: THREE.Matrix4
  inverse: THREE.Matrix4
  normal: THREE.Matrix3
  /** The cast that last walked it (a mesh listed by several cubes is walked once a cast). */
  stamp: number
}

interface Cube {
  level: number
  i: number
  j: number
  k: number
  candidates: Candidate[]
  /** Its own world-space tree once built; null when it holds no triangle; undefined until built. */
  tree: MeshBVH | null | undefined
  /** A worker build is in flight for it (a second `build` while it is pending does nothing). */
  pending: boolean
  /** Split in eight halves (too many triangles for one tree). */
  split: boolean
}

/** One frame's costs (`stats.frame` is the frame running, `stats.last` the frame before). */
export interface CasterFrameStats {
  casts: number
  sightCasts: number
  /** Cubes walked by casts (split halves included). */
  cubesVisited: number
  /** The most cubes one cast walked. */
  maxCubesPerCast: number
  /** Casts against a mesh's own tree (an unbuilt or unlisted cube). */
  meshCasts: number
  listed: number
  /** Of `listed`, the cubes a sight cast listed (within SIGHT_SHARE). */
  sightListed: number
  listMs: number
  built: number
  buildMs: number
  /** Listing and building time charged to the frame's budget. */
  spentMs: number
}

function emptyFrame(): CasterFrameStats {
  return { casts: 0, sightCasts: 0, cubesVisited: 0, maxCubesPerCast: 0, meshCasts: 0, listed: 0, sightListed: 0, listMs: 0, built: 0, buildMs: 0, spentMs: 0 }
}

/** One sight cast whose answer differed between the listing path and the old one (`casterVerify`). */
export interface CasterVerifySample {
  from: [number, number, number]
  dir: [number, number, number]
  length: number
  /** `blocked()` asked (only whether there is a hit): compare `nowBlocked` and `oldBlocked`. */
  blocked: boolean
  now: [number, number, number] | null
  old: [number, number, number] | null
  nowBlocked: boolean
  oldBlocked: boolean
}

declare global {
  interface Window {
    /**
     * `casterVerify` on: sight casts verified against the old path (never list), the casts checked,
     * the point or hit/miss differences (`mismatches`), the normal-only differences, and the first
     * VERIFY_SAMPLES mismatches.
     */
    __it3dCasterVerify?: { casts: number; mismatches: number; normalDiffs: number; samples: CasterVerifySample[] }
    /** Set to false to build the cube trees on the main thread (read when a caster asks for the worker). */
    __it3dCasterWorker?: boolean
    /** A test's fake worker: it returns the `Worker` that runs the builds in place (the real `new Worker` otherwise). */
    __it3dCasterWorkerFactory?: () => Worker
  }
}

/** The frame number every caster's budget follows (`SurfaceCaster.beginFrame`). */
let FRAME = 0
/** This frame's warm-ups stand aside (`beginFrame(quiet)`): another occasional cost has the frame. */
let QUIET = false

const CUBE_BOX = new THREE.Box3()
const RAY = new THREE.Ray()
const END = new THREE.Vector3()
const POINT = new THREE.Vector3()

/** keyOf: a cube's string key, for cubes whose indices are outside the numeric key's range (`numKey`). */
function keyOf(level: number, i: number, j: number, k: number): string {
  return `${level}:${i},${j},${k}`
}

/** The numeric key's index bias and span per axis (2^16, 2^17): indices in [-2^16, 2^16). */
const KEY_BIAS = 65536
const KEY_SPAN = 131072

/**
 * numKey: cube (i, j, k) at `level` as one integer (no string made per cube a cast walks), or -1
 * when an index is outside [-KEY_BIAS, KEY_BIAS) (that cube keeps its string key, `keyOf`). Three
 * 17-bit indices and the level (at most MAX_LEVEL = 2) make under 2^53: every key is an exact
 * integer, one per cube (CELL = 2: top cubes within 131,072 world units of the origin).
 */
function numKey(level: number, i: number, j: number, k: number): number {
  const a = i + KEY_BIAS, b = j + KEY_BIAS, c = k + KEY_BIAS
  if (!(a >= 0 && a < KEY_SPAN && b >= 0 && b < KEY_SPAN && c >= 0 && c < KEY_SPAN)) return -1
  return ((level * KEY_SPAN + a) * KEY_SPAN + b) * KEY_SPAN + c
}

/**
 * The halves of a split cube a cast crosses, one scratch per split level (a half's own halves are
 * the next level's): their indices and spans along the ray, and their order along it.
 */
interface HalfScratch {
  i: Float64Array
  j: Float64Array
  k: Float64Array
  t0: Float64Array
  t1: Float64Array
  order: Uint8Array
}

/**
 * segmentSpan: the part [t0, t1] of the segment from `o` along `d` (t from `lo` to `hi`) inside the
 * box (min, max), written to SPAN; false when it misses. Bounds are inclusive.
 */
const SPAN = [0, 0]
const AXES = ['x', 'y', 'z'] as const
function segmentSpan(o: THREE.Vector3, d: THREE.Vector3, min: THREE.Vector3, max: THREE.Vector3, lo: number, hi: number): boolean {
  let t0 = lo, t1 = hi
  for (const axis of AXES) {
    const oa = o[axis], da = d[axis]
    if (da === 0) {
      if (oa < min[axis] || oa > max[axis]) return false
      continue
    }
    let a = (min[axis] - oa) / da, b = (max[axis] - oa) / da
    if (a > b) { const s = a; a = b; b = s }
    if (a > t0) t0 = a
    if (b < t1) t1 = b
    if (t0 > t1) return false
  }
  SPAN[0] = t0
  SPAN[1] = t1
  return true
}

export class SurfaceCaster {
  readonly meshes: readonly THREE.Mesh[]
  /** Per mesh, its world box. */
  private readonly boxes: THREE.Box3[]
  /** Per mesh, its candidate record, made the first time a cube lists it. */
  private readonly records: (Candidate | null)[]
  /** The cubes by numeric key (`numKey`), and the few outside its range by string key. */
  private readonly cubes = new Map<number, Cube>()
  private readonly farCubes = new Map<string, Cube>()
  /** `visitHalves`' scratch, per split level (0 to MAX_LEVEL - 1). */
  private readonly halfScratch: HalfScratch[] = Array.from({ length: MAX_LEVEL }, () => ({
    i: new Float64Array(8), j: new Float64Array(8), k: new Float64Array(8),
    t0: new Float64Array(8), t1: new Float64Array(8), order: new Uint8Array(8),
  }))
  /** The cube ranges `warm` has finished (each built or split to the end): a repeat call returns at once. */
  private readonly warmed = new Set<string>()
  /** The budget casts and `warm` may spend each frame (BUILD_MS; 0 builds nothing). */
  private readonly buildMs: number
  private stamp = 0
  private frame = -1
  private frameAt = -Infinity
  private spent = 0

  // The cast in progress (casts are not reentrant).
  private readonly from = new THREE.Vector3()
  private readonly dir = new THREE.Vector3()
  private readonly end = new THREE.Vector3()
  private length = 0
  private sight = false
  /** The sight cast in progress may list cubes and post builds (within SIGHT_SHARE); false: the old path. */
  private listSight = false
  private best: SurfaceHit | null = null
  private bestDistance = 0
  /** The caller's storage for the hit's world triangle (`cast`'s `triangle`), null when not asked for. */
  private triangle: THREE.Triangle | null = null
  private visited = 0
  /** `blocked`: the cast stops at the first hit `offer` keeps (only whether there is one is asked). */
  private any = false
  /** Sight casts: the meshes whose boxes meet the segment, found on the first unlisted cube. */
  private rayMeshes: number[] | null = null
  /** The worker this caster builds cube trees on (one per caster; null: main thread, for good). */
  private worker: Worker | null = null
  /** The worker's gone (or never was): no more builds go to it. */
  private workerGone = false
  /** The cubes this caster's worker is building, by answer id, with their post time (`stats.workerMs`). */
  private readonly workerPending = new Map<number, { cube: Cube; at: number }>()
  private workerId = 0
  /**
   * The caster's world on its worker (`shareWorld`): 'none' (never sent, or refused), 'sending',
   * 'ready' (the worker lists, gathers and builds whole cubes: `postCubes`).
   */
  private world: 'none' | 'sending' | 'ready' = 'none'
  /** Each mesh's matrix as sent with the world (a cube the worker decided is kept only where its candidates still stand there). */
  private worldMatrices: number[][] = []
  /** The cubes waiting on a worker `cubes` answer (pending until it comes back). */
  private readonly worldPending = new Set<Cube>()
  /** `sync` calls since it last read the clock. */
  private syncCalls = 0

  /**
   * beginFrame starts a new rendered frame for every caster: each one's build budget starts over,
   * and its `stats.frame` moves to `stats.last`. The scene calls it once per frame it poses.
   */
  static beginFrame(quiet = false): void {
    FRAME++
    QUIET = quiet
  }

  constructor(meshes: readonly THREE.Mesh[], buildMs = BUILD_MS) {
    this.buildMs = buildMs
    this.meshes = meshes.filter((m) => !(m as THREE.InstancedMesh).isInstancedMesh)
    this.boxes = this.meshes.map((m) => {
      m.updateWorldMatrix(true, false)
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox()
      return m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld)
    })
    this.records = this.meshes.map(() => null)
  }

  /** The number of cubes listed so far (empty and split ones included). */
  get cellCount(): number {
    return this.cubes.size + this.farCubes.size
  }

  /** lookup: cube (i, j, k) at `level` if listed. */
  private lookup(level: number, i: number, j: number, k: number): Cube | undefined {
    const key = numKey(level, i, j, k)
    return key >= 0 ? this.cubes.get(key) : this.farCubes.get(keyOf(level, i, j, k))
  }

  /**
   * What the cubes have cost so far (`window.__it3dCasterStats` shows the live caster's): the
   * running totals, and per frame (`frame`: the one running, `last`: the one before).
   */
  readonly stats = {
    cubes: 0, sightListed: 0, candidates: 0, listMs: 0, built: 0, split: 0, triangles: 0, buildMs: 0, maxBuildMs: 0, meshCasts: 0,
    casts: 0, sightCasts: 0, cubesVisited: 0, frames: 0, budgetMs: 0,
    /** Cubes whose tree the worker built (and the round trips their builds cost, `workerMs`). */
    workerBuilds: 0, workerMs: 0,
    /**
     * The world on the worker (`shareWorld`): its size as sent (0: not sent), the cubes asked of it
     * (`warm` and the casts' builds, `postCubes`) and the cubes it decided that were installed here.
     */
    worldBytes: 0, worldPosted: 0, worldCubes: 0,
    /** Where the world stands: 'none', 'refused: <why>', 'sending i/n', 'sent', 'ready' or 'failed: <why>'. */
    worldState: 'none' as string,
    frame: emptyFrame(),
    last: emptyFrame(),
  }

  /**
   * Tree casts stop just past the hit a cast already holds (FAR_SLACK). A test switch only: off,
   * every tree cast runs to the segment's end, as before (the answers are the same either way).
   */
  static boundFar = true

  /**
   * Sight casts list cubes (and post their builds) within SIGHT_SHARE. A test switch: off, every
   * sight cast takes the old path (lists and builds nothing; the answers are the same either way).
   */
  static sightLists = true

  /**
   * blocked: whether a sight cast (`cast(from, dir, length, true)`) would hit anything, exactly
   * `cast(...) !== null`, but it stops at the first hit kept instead of looking on for a nearer one
   * (the lens flares' and the pad glow's occlusion tests ask only that). Lists cubes as a sight cast
   * does (within SIGHT_SHARE).
   */
  blocked(from: THREE.Vector3, dir: THREE.Vector3, length: number): boolean {
    this.any = true
    try {
      return this.cast(from, dir, length, true) !== null
    } finally {
      this.any = false
    }
  }

  /** found: the cast in progress may stop (`blocked` holds a hit: whether there is one is all it asks). */
  private found(): boolean {
    return this.any && this.best !== null
  }

  /** reach: how far (world units along the ray) a tree cast still needs to look (FAR_SLACK). */
  private reach(): number {
    return this.best && SurfaceCaster.boundFar ? Math.min(this.length, this.bestDistance + FAR_SLACK) : this.length
  }

  /**
   * cast: the first surface along the unit `dir` from `from` within `length` (world units), either
   * face, or null. `sight`: a long sight ray, which lists cubes only within SIGHT_SHARE and never
   * builds on the main thread (the same hit). `triangle`: on a hit, the hit triangle's three world
   * vertices are written into it (the caller's storage, reused; left as it was on a miss), so a
   * caller can re-test that one triangle later.
   */
  cast(from: THREE.Vector3, dir: THREE.Vector3, length: number, sight = false, triangle: THREE.Triangle | null = null): SurfaceHit | null {
    if (sight && casterVerifyOn()) return this.verifiedSight(from, dir, length, triangle)
    return this.castOnce(from, dir, length, sight, triangle, sight && SurfaceCaster.sightLists)
  }

  /**
   * verifiedSight (`casterVerify`): the sight cast with listing, then the old path (lists and builds
   * nothing), compared on `window.__it3dCasterVerify`; the old answer is returned (and only the old
   * path writes the caller's `triangle`).
   */
  private verifiedSight(from: THREE.Vector3, dir: THREE.Vector3, length: number, triangle: THREE.Triangle | null): SurfaceHit | null {
    const now = this.castOnce(from, dir, length, true, null, SurfaceCaster.sightLists)
    const old = this.castOnce(from, dir, length, true, triangle, false)
    if (typeof window === 'undefined') return old
    const v = (window.__it3dCasterVerify ??= { casts: 0, mismatches: 0, normalDiffs: 0, samples: [] })
    v.casts++
    const differs = this.any
      ? (now === null) !== (old === null)
      : (now === null) !== (old === null) || (now !== null && old !== null && now.point.distanceTo(old.point) > VERIFY_EPS)
    if (differs) {
      v.mismatches++
      if (v.samples.length < VERIFY_SAMPLES) {
        const xyz = (p: THREE.Vector3): [number, number, number] => [p.x, p.y, p.z]
        v.samples.push({
          from: xyz(from), dir: xyz(dir), length, blocked: this.any,
          now: now ? xyz(now.point) : null, old: old ? xyz(old.point) : null,
          nowBlocked: now !== null, oldBlocked: old !== null,
        })
      }
    } else if (!this.any && now && old && now.normal.dot(old.normal) < 1 - VERIFY_EPS) v.normalDiffs++
    return old
  }

  /** castOnce: one cast (`cast`); `lists`: a sight cast may list cubes and post builds (within SIGHT_SHARE). */
  private castOnce(from: THREE.Vector3, dir: THREE.Vector3, length: number, sight: boolean, triangle: THREE.Triangle | null, lists: boolean): SurfaceHit | null {
    if (!(length > 0) || !Number.isFinite(length)) return null
    if (!Number.isFinite(from.x + from.y + from.z + dir.x + dir.y + dir.z)) return null
    this.sync()
    const f = this.stats.frame
    this.stats.budgetMs = this.buildMs
    this.stamp++
    this.from.copy(from)
    this.dir.copy(dir)
    this.end.copy(from).addScaledVector(dir, length)
    this.length = length
    this.sight = sight
    this.listSight = sight && lists
    this.triangle = triangle
    this.best = null
    this.bestDistance = length
    this.visited = 0
    this.rayMeshes = null
    // The DDA over the top cubes: (i, j, k) the cube holding the ray at t, tx/ty/tz where it next
    // crosses a boundary on each axis.
    let i = Math.floor(from.x / CELL), j = Math.floor(from.y / CELL), k = Math.floor(from.z / CELL)
    const sx = Math.sign(dir.x), sy = Math.sign(dir.y), sz = Math.sign(dir.z)
    const dx = sx !== 0 ? CELL / Math.abs(dir.x) : Infinity
    const dy = sy !== 0 ? CELL / Math.abs(dir.y) : Infinity
    const dz = sz !== 0 ? CELL / Math.abs(dir.z) : Infinity
    let tx = sx > 0 ? ((i + 1) * CELL - from.x) / dir.x : sx < 0 ? (i * CELL - from.x) / dir.x : Infinity
    let ty = sy > 0 ? ((j + 1) * CELL - from.y) / dir.y : sy < 0 ? (j * CELL - from.y) / dir.y : Infinity
    let tz = sz > 0 ? ((k + 1) * CELL - from.z) / dir.z : sz < 0 ? (k * CELL - from.z) / dir.z : Infinity
    let t0 = 0
    // Each step crosses one boundary: at most this many along the segment (a guard, not a limit).
    const steps = 3 * (Math.ceil(length / CELL) + 2)
    for (let n = 0; n <= steps; n++) {
      const t1 = Math.min(tx, ty, tz)
      const known = this.lookup(0, i, j, k)
      if (known) this.visit(known, t0, Math.min(t1, length))
      else if (!sight || this.mayListSight()) this.visit(this.cube(0, i, j, k, null), t0, Math.min(t1, length))
      else this.visitUnlisted(i, j, k)
      if (t1 >= length || (this.best && (this.any || this.bestDistance <= t1))) break
      if (tx <= ty && tx <= tz) { i += sx; t0 = tx; tx += dx }
      else if (ty <= tz) { j += sy; t0 = ty; ty += dy }
      else { k += sz; t0 = tz; tz += dz }
    }
    this.stats.casts++
    this.stats.cubesVisited += this.visited
    f.casts++
    if (sight) { this.stats.sightCasts++; f.sightCasts++ }
    f.cubesVisited += this.visited
    if (this.visited > f.maxCubesPerCast) f.maxCubesPerCast = this.visited
    const best = this.best
    this.best = null
    this.rayMeshes = null
    this.triangle = null
    this.sight = false
    this.listSight = false
    return best
  }

  /**
   * warm lists and builds the cubes within `radius` of world point `center`, nearest first (a split
   * cube's halves right after it), until `performance.now()` passes `until` or the frame's budget is
   * spent (a build started is finished). A grenade's landing spot is known from the film before it
   * detonates: warmed in the frames before the blast, its cubes are ready for it.
   */
  warm(center: THREE.Vector3, radius: number, until: number): void {
    this.sync()
    const i0 = Math.floor((center.x - radius) / CELL), i1 = Math.floor((center.x + radius) / CELL)
    const j0 = Math.floor((center.y - radius) / CELL), j1 = Math.floor((center.y + radius) / CELL)
    const k0 = Math.floor((center.z - radius) / CELL), k1 = Math.floor((center.z + radius) / CELL)
    const key = `${i0},${i1},${j0},${j1},${k0},${k1}`
    if (this.warmed.has(key)) return
    const near = (c: { level: number; i: number; j: number; k: number }) => {
      const s = sizeOf(c.level)
      return ((c.i + 0.5) * s - center.x) ** 2 + ((c.j + 0.5) * s - center.y) ** 2 + ((c.k + 0.5) * s - center.z) ** 2
    }
    if (this.world === 'ready' && this.worker) {
      // The worker holds the map: the range's unfinished cubes go to it, nearest first, as one
      // request (it lists, gathers, splits and builds them); the main thread only posts.
      const tops: { level: number; i: number; j: number; k: number }[] = []
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) tops.push({ level: 0, i, j, k })
      tops.sort((a, b) => near(a) - near(b))
      const items: CubeItem[] = []
      const cubes: Cube[] = []
      for (const t of tops) this.warmItems(0, t.i, t.j, t.k, null, items, cubes)
      if (items.length) this.postCubes(items, cubes)
      this.warmed.add(key)
      return
    }
    if (QUIET) return // the frame belongs to another occasional cost (the exposure meter): warm next frame
    const stop = () => performance.now() >= until || this.spent >= this.buildMs
    if (stop()) return
    const todo: Cube[] = []
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        for (let k = k0; k <= k1; k++) {
          todo.push(this.cube(0, i, j, k, null))
          if (stop()) return
        }
      }
    }
    todo.sort((a, b) => near(a) - near(b))
    while (todo.length) {
      if (stop()) return
      const c = todo.shift()!
      if (c.tree === undefined && !c.split) this.build(c)
      if (c.split) {
        const halves: Cube[] = []
        for (let di = 0; di < 2; di++) for (let dj = 0; dj < 2; dj++) for (let dk = 0; dk < 2; dk++) {
          halves.push(this.cube(c.level + 1, 2 * c.i + di, 2 * c.j + dj, 2 * c.k + dk, c.candidates))
        }
        todo.unshift(...halves.sort((a, b) => near(a) - near(b)))
      }
    }
    this.warmed.add(key)
  }

  /** sync: a new frame (beginFrame, or FRAME_STALE_MS of wall time) starts the budget over. */
  private sync(): void {
    // With a host calling `beginFrame` (FRAME moved past 0), a frame is new when FRAME changes, and
    // the clock (for a frame gone stale) is read once every SYNC_CLOCK_EVERY calls: a clock read
    // per cast was 38 ms of the sparks' 418 ms of casts (Aquarius 139134df, profiled).
    if (this.frame === FRAME && FRAME > 0 && ++this.syncCalls < SYNC_CLOCK_EVERY) return
    this.syncCalls = 0
    const now = performance.now()
    if (this.frame === FRAME && now - this.frameAt <= FRAME_STALE_MS) return
    this.frame = FRAME
    this.frameAt = now
    this.spent = 0
    this.stats.frames++
    this.stats.last = this.stats.frame
    this.stats.frame = emptyFrame()
  }

  /**
   * mayBuild: a plain cast while the frame's budget is not spent; a sight cast within its share
   * (`mayListSight`) and only with a worker (the gather here, the tree there: never a main-thread
   * build from a sight cast).
   */
  private mayBuild(): boolean {
    if (!this.sight) return this.spent < this.buildMs
    return this.mayListSight() && this.workerFor() !== null
  }

  /**
   * mayListSight: the sight cast in progress may list a cube: it lists at all (not the old path, not
   * a quiet frame, whose budget belongs to another occasional cost), and the frame has spent less
   * than SIGHT_SHARE of its budget (the rest stays for plain casts and `warm`).
   */
  private mayListSight(): boolean {
    return this.listSight && !QUIET && this.spent < this.buildMs * SIGHT_SHARE
  }

  /**
   * offer keeps a hit if it is the nearest so far (a tie replaces it, as before). `tree` and `face`:
   * the tree hit and its face, whose vertices are written to the cast's `triangle` when one was
   * asked for, taken to world space by `world` (null: the tree is already in world space).
   */
  private offer(point: THREE.Vector3, tree: MeshBVH, face: THREE.Face, world: THREE.Matrix4 | null, normalMatrix: THREE.Matrix3 | null): void {
    const d = point.distanceTo(this.from)
    if (d > this.bestDistance) return
    this.bestDistance = d
    // The face's normal (to world space by `normalMatrix`), made only for a kept hit: a farther hit
    // is dropped above without the copy (the same value as before for the hits kept).
    const normal = face.normal.clone()
    if (normalMatrix) normal.applyMatrix3(normalMatrix)
    this.best = { point: point.clone(), normal: normal.normalize() }
    const tri = this.triangle
    if (!tri) return
    const pos = tree.geometry.attributes.position
    tri.a.fromBufferAttribute(pos, face.a)
    tri.b.fromBufferAttribute(pos, face.b)
    tri.c.fromBufferAttribute(pos, face.c)
    if (world) {
      tri.a.applyMatrix4(world)
      tri.b.applyMatrix4(world)
      tri.c.applyMatrix4(world)
    }
  }

  /** visit casts against a cube the segment crosses for t in [t0, t1]. */
  private visit(cube: Cube, t0: number, t1: number): void {
    this.visited++
    if (cube.tree === undefined && !cube.split && this.mayBuild()) this.build(cube)
    if (cube.tree === null) return
    if (cube.split) { this.visitHalves(cube, t0, t1); return }
    if (cube.tree) {
      RAY.set(this.from, this.dir)
      const hit = cube.tree.raycastFirst(RAY, THREE.DoubleSide, 0, this.reach())
      if (hit?.face) this.offer(hit.point, cube.tree, hit.face, null, null)
      return
    }
    // Not built yet: the listed meshes' own trees, in each mesh's space.
    for (const c of cube.candidates) {
      this.castMesh(c)
      if (this.found()) return
    }
  }

  /** visitHalves: the halves of a split cube the segment crosses within [t0, t1], in order along it. */
  private visitHalves(cube: Cube, t0: number, t1: number): void {
    const l = cube.level + 1
    // This level's scratch (a half visited below splits into the next level's): no array or
    // object per split cube a cast crosses.
    const h = this.halfScratch[cube.level]
    const order = h.order
    let count = 0
    for (let di = 0; di < 2; di++) for (let dj = 0; dj < 2; dj++) for (let dk = 0; dk < 2; dk++) {
      const i = 2 * cube.i + di, j = 2 * cube.j + dj, k = 2 * cube.k + dk
      // The half grown by MARGIN: its tree and list hold every triangle that far around it.
      cubeBox(l, i, j, k, CUBE_BOX)
      if (!segmentSpan(this.from, this.dir, CUBE_BOX.min, CUBE_BOX.max, t0, t1)) continue
      h.i[count] = i; h.j[count] = j; h.k[count] = k
      const s = SPAN[0]
      h.t0[count] = s; h.t1[count] = SPAN[1]
      // Ordered by entry along the ray, ties in the order found: the stable sort's order.
      let p = count
      while (p > 0 && h.t0[order[p - 1]] > s) { order[p] = order[p - 1]; p-- }
      order[p] = count
      count++
    }
    for (let n = 0; n < count; n++) {
      const o = order[n]
      const hi = h.i[o], hj = h.j[o], hk = h.k[o], ht0 = h.t0[o], ht1 = h.t1[o]
      const known = this.lookup(l, hi, hj, hk)
      if (known) this.visit(known, ht0, ht1)
      else if (!this.sight || this.mayListSight()) this.visit(this.cube(l, hi, hj, hk, cube.candidates), ht0, ht1)
      else {
        // Not listed, and this sight cast lists no more: the parent's list holds every mesh of the half.
        this.visited++
        for (const c of cube.candidates) {
          this.castMesh(c)
          if (this.found()) return
        }
      }
      if (this.best && (this.any || this.bestDistance <= ht1)) return
    }
  }

  /**
   * visitUnlisted (sight casts): a top cube nobody listed yet, through the own trees of the meshes
   * whose world boxes meet it (each mesh walked once a cast).
   */
  private visitUnlisted(i: number, j: number, k: number): void {
    this.visited++
    if (!this.rayMeshes) {
      this.rayMeshes = []
      for (let n = 0; n < this.boxes.length; n++) {
        const b = this.boxes[n]
        CUBE_BOX.min.set(b.min.x - MARGIN, b.min.y - MARGIN, b.min.z - MARGIN)
        CUBE_BOX.max.set(b.max.x + MARGIN, b.max.y + MARGIN, b.max.z + MARGIN)
        if (segmentSpan(this.from, this.dir, CUBE_BOX.min, CUBE_BOX.max, 0, this.length)) this.rayMeshes.push(n)
      }
    }
    cubeBox(0, i, j, k, CUBE_BOX)
    for (const n of this.rayMeshes) {
      if (this.boxes[n].intersectsBox(CUBE_BOX)) this.castMesh(this.record(n))
      if (this.found()) return
    }
  }

  /** castMesh casts the whole segment against one mesh's own tree (once a cast). */
  private castMesh(c: Candidate): void {
    if (c.stamp === this.stamp) return
    c.stamp = this.stamp
    this.stats.meshCasts++
    this.stats.frame.meshCasts++
    RAY.origin.copy(this.from).applyMatrix4(c.inverse)
    END.copy(this.end).applyMatrix4(c.inverse)
    const localLength = RAY.origin.distanceTo(END)
    if (!(localLength > 0)) return
    RAY.direction.subVectors(END, RAY.origin).divideScalar(localLength)
    // The mesh's space scales distances along the segment by one factor (an affine map): the
    // world reach (`reach`) in its units.
    const reach = this.reach()
    const far = reach < this.length ? Math.min(localLength, reach * (localLength / this.length)) : localLength
    const hit = c.tree.raycastFirst(RAY, THREE.DoubleSide, 0, far)
    if (hit?.face) this.offer(POINT.copy(hit.point).applyMatrix4(c.world), c.tree, hit.face, c.world, c.normal)
  }

  /** record: mesh `n`'s candidate record (its tree built once if the mesh has none). */
  private record(n: number): Candidate {
    const known = this.records[n]
    if (known) return known
    const m = this.meshes[n]
    const tree = (m.geometry.boundsTree as MeshBVH | undefined) ?? new MeshBVH(m.geometry)
    const world = m.matrixWorld.clone()
    const r: Candidate = { n, tree, world, inverse: world.clone().invert(), normal: new THREE.Matrix3().getNormalMatrix(world), stamp: 0 }
    this.records[n] = r
    return r
  }

  /**
   * cube: cube (i, j, k) at `level` with the meshes that have a triangle in it, listed on first use
   * from `among` (its parent's list) or, at the top level, every mesh.
   */
  private cube(level: number, i: number, j: number, k: number, among: Candidate[] | null): Cube {
    const key = numKey(level, i, j, k)
    const known = key >= 0 ? this.cubes.get(key) : this.farCubes.get(keyOf(level, i, j, k))
    if (known) return known
    const started = performance.now()
    const box = cubeBox(level, i, j, k)
    const candidates: Candidate[] = []
    // Down the mesh's tree to its first triangle whose box meets the cube's (`casterGather3d`, the
    // worker's listing too).
    const consider = (r: Candidate) => {
      if (hasTriangleIn(r, box)) candidates.push(r)
    }
    if (among) {
      for (const r of among) consider(r)
    } else {
      this.boxes.forEach((meshBox, n) => {
        if (meshBox.intersectsBox(box)) consider(this.record(n))
      })
    }
    const cube: Cube = { level, i, j, k, candidates, tree: candidates.length ? undefined : null, pending: false, split: false }
    if (key >= 0) this.cubes.set(key, cube)
    else this.farCubes.set(keyOf(level, i, j, k), cube)
    const ms = performance.now() - started
    this.spent += ms
    this.stats.cubes++
    this.stats.candidates += candidates.length
    this.stats.listMs += ms
    const f = this.stats.frame
    f.listed++
    if (this.sight) { f.sightListed++; this.stats.sightListed++ }
    f.listMs += ms
    f.spentMs += ms
    return cube
  }

  /**
   * build: the cube's own tree from its meshes' world triangles whose boxes meet it, or its split.
   *
   * The gather (the candidate meshes' trees walked down to the cube's triangles, the triangles to
   * world space) stays on the main thread: it reads those trees. The tree BUILD goes to the
   * worker (its `surfaceCasterWorker3d.ts`): the gather is posted (transferred) and the cube stays
   * PENDING (its `tree` undefined, its `pending` true) until the answer comes back
   * (`onWorkerBuild`). While it is pending a cast through the cube goes to the candidates' own
   * trees (`visit` does this for any unbuilt cube), so the hits do not change: a pending cube is
   * cast like an unbuilt one, and the tree that comes back is the same tree the main thread would
   * build (the same `new MeshBVH` on the same geometry, `maxLeafTris: 8`).
   *
   * Why the build is off the main thread (a profile split per frame, 2026-11-28): in the worst
   * frame of a 25 s capture one build took 41.8 ms (26.4 ms in the MeshBVH constructor, 13.4 ms
   * gathering, 2 ms converting the gather), and over the capture the builds were 719 ms of main
   * thread, about half of it the constructor. The gather stays (13.4 ms of that frame), the
   * constructor goes to the worker.
   *
   * Without a worker (a test's page, the dev switch, or the worker's gone, `workerFailed`) the
   * build is on the main thread, exactly as before. A split cube (over the cap) never goes to the
   * worker: its halves are each built the same way, and the split is decided by the gather, which
   * is the main thread's.
   */
  private build(cube: Cube): void {
    if (cube.tree !== undefined || cube.split || cube.pending) return
    if (this.world === 'ready' && this.worker && this.atSentPose(cube.candidates)) {
      // The worker holds the map: it gathers, splits and builds the cube itself (the same code over
      // the same trees and poses); the cube is pending until the answer, cast through its
      // candidates meanwhile, as an unbuilt cube is. No main-thread gather, nothing charged.
      this.postCubes([{ level: cube.level, i: cube.i, j: cube.j, k: cube.k, among: cube.candidates.map((c) => c.n), own: true }], [cube])
      return
    }
    const started = performance.now()
    const { n, split, tris: TRIS } = gatherCube(cube.level, cube.i, cube.j, cube.k, cube.candidates)
    // The gather's cost, charged as before (the build's cost, when it goes to the worker, is the
    // round trip, `stats.workerMs`). A split is decided by the gather: its halves are built the
    // same way, and neither goes to the worker as a whole.
    const ms = performance.now() - started
    this.spent += ms
    this.stats.built++
    this.stats.buildMs += ms
    this.stats.maxBuildMs = Math.max(this.stats.maxBuildMs, ms)
    const f = this.stats.frame
    f.built++
    f.buildMs += ms
    f.spentMs += ms
    if (split) {
      cube.split = true
      this.stats.split++
      return
    }
    if (!n) {
      cube.tree = null
      return
    }
    this.stats.triangles += n / 9
    const worker = this.workerFor()
    if (worker) {
      // The build is the worker's: the gather goes as its own tight copy (the scratch is free for
      // the next gather at once), several builds can be in flight (a grenade's warm-up gathers many
      // cubes in a row), each answered by id. The cube stays pending until its answer comes back.
      cube.pending = true
      const id = ++this.workerId
      this.workerPending.set(id, { cube, at: performance.now() })
      const positions = TRIS.slice(0, n)
      worker.postMessage({ id, positions } satisfies BuildRequest, [positions.buffer])
      return
    }
    // No worker (a test's, or it's gone): the tree on the main thread, as before (same floats,
    // same geometry, same option).
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(TRIS.slice(0, n), 3))
    cube.tree = new MeshBVH(g, { maxLeafTris: 8 })
  }

  /**
   * workerFor: the caster's worker, started on its first build (one per caster), or null (a test's
   * page, the dev switch, or the worker's gone: the builds stay on the main thread).
   */
  private workerFor(): Worker | null {
    if (this.workerGone) return null
    if (this.worker) return this.worker
    if (typeof Worker === 'undefined' || typeof window === 'undefined') { this.workerGone = true; return null }
    if (window.__it3dCasterWorker === false) { this.workerGone = true; return null }
    const factory = window.__it3dCasterWorkerFactory
    const worker = factory ? factory() : new Worker(new URL('./surfaceCasterWorker3d.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<CasterWorkerOut>) => this.onWorkerMessage(e.data)
    worker.onerror = () => this.workerFailed()
    this.worker = worker
    return worker
  }

  /**
   * onWorkerBuild: the answer to the in-flight build: the tree serialized with its index (both
   * transferred), and the positions the worker built from (its own copy of the gather: the main
   * thread's scratch was the transferred half of the post, so the geometry the tree deserializes
   * onto is over the worker's positions, exactly the geometry the main-thread build would make).
   * The cube stops being pending: its casts now go through its own tree. An error puts the caster
   * back on the main thread for good (the cube, and the gathers, rebuild there).
   */
  private onWorkerBuild(data: BuildAnswer): void {
    const sent = this.workerPending.get(data.id)
    if (!sent) return
    this.workerPending.delete(data.id)
    const cube = sent.cube
    cube.pending = false
    if (data.error || !data.serialized) {
      this.workerFailed()
      this.build(cube)
      return
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(data.positions), 3))
    cube.tree = MeshBVH.deserialize(data.serialized, g, { setIndex: true })
    this.stats.workerBuilds++
    this.stats.workerMs += performance.now() - sent.at
  }

  /** onWorkerMessage: a build's answer (no `type`), the world's confirmation, or decided cubes. */
  private onWorkerMessage(data: CasterWorkerOut): void {
    if (data.type === undefined) this.onWorkerBuild(data)
    else if (data.type === 'worldReady') this.onWorldReady(data)
    else this.onWorkerCubes(data)
  }

  /**
   * shareWorld sends the caster's meshes to its worker once (the ragdoll world's tables,
   * `worldMeshesOf`: each distinct position and index array and each tree once, one message per
   * `schedule` tick so no single frame copies the whole map; then the meshes' matrices and world
   * boxes). Once the worker confirms it, `warm` and the casts' builds post whole cubes there
   * (`postCubes`) instead of gathering on the main thread. Nothing is sent without a worker, over
   * WORLD_MAX_BYTES, or when a mesh would be left out of the sent world (its cubes would differ):
   * the gathers then stay on the main thread, as before. The scene calls it when it makes the caster.
   *
   * The memory: the worker holds its own copy of those buffers (the ragdoll worker holds another of
   * the body surfaces; no SharedArrayBuffer without cross-origin isolation). `stats.worldBytes`.
   */
  shareWorld(schedule: (f: () => void) => void = (f) => { setTimeout(f, 0) }): void {
    if (this.world !== 'none' || this.meshes.length === 0) return
    const worker = this.workerFor()
    if (!worker) {
      this.stats.worldState = 'refused: no worker'
      return
    }
    const gather = worldMeshesOf(this.meshes)
    this.stats.worldBytes = gather.bytes
    if (gather.bytes > WORLD_MAX_BYTES) {
      this.stats.worldState = `refused: ${gather.bytes} bytes over the cap`
      return
    }
    const left = this.meshes.length - gather.sources.length
    if (left !== 0 || gather.sources.some((m, n) => m !== this.meshes[n])) {
      this.stats.worldState = `refused: ${left} meshes without an index or a 3D position`
      return
    }
    this.world = 'sending'
    this.worldMatrices = gather.meshes.map((m) => m.matrix)
    const boxes: number[] = []
    for (const b of this.boxes) boxes.push(b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z)
    // The entries in slices of about WORLD_SLICE_BYTES a message: a map's thousands of small index
    // views and trees go a few hundred to a message, a big vertex buffer alone. One entry a tick (the
    // first build, Batch K) took thousands of timer ticks, each clamped to 4 ms or more: the world
    // was still on its way at 22-32 s of Aquarius and nothing was posted to it.
    const slices: { entries: (WorldArray | WorldTree)[]; transfer: Transferable[] }[] = []
    let slice: (typeof slices)[number] | null = null
    let sliceBytes = 0
    for (let entry of [...gather.arrays, ...gather.trees] as (WorldArray | WorldTree)[]) {
      let bytes = 0
      const transfer: Transferable[] = []
      if ('array' in entry) {
        const a = entry.array
        // A view into a bigger buffer (a GLB's vertex data) would be cloned with its whole buffer:
        // its own bytes go instead, as a fresh copy transferred (no second copy in the post).
        if (a.byteOffset !== 0 || a.byteLength !== a.buffer.byteLength) {
          const own = a.slice()
          entry = { id: entry.id, array: own }
          transfer.push(own.buffer)
        }
        bytes = a.byteLength
      } else {
        for (const r of entry.roots) bytes += r.byteLength
      }
      if (!slice || sliceBytes + bytes > WORLD_SLICE_BYTES) {
        slice = { entries: [], transfer: [] }
        slices.push(slice)
        sliceBytes = 0
      }
      slice.entries.push(entry)
      slice.transfer.push(...transfer)
      sliceBytes += bytes
    }
    const send = (i: number) => {
      if (this.world !== 'sending' || this.worker !== worker) return
      try {
        if (i < slices.length) {
          this.stats.worldState = `sending ${i + 1}/${slices.length}`
          worker.postMessage({ type: 'worldEntries', entries: slices[i].entries } satisfies CasterWorkerIn, slices[i].transfer)
          schedule(() => send(i + 1))
          return
        }
        // Before the post: the worker's confirmation (`onWorldReady`) may come back inside it.
        this.stats.worldState = 'sent'
        worker.postMessage({ type: 'worldMeshes', meshes: gather.meshes, boxes } satisfies CasterWorkerIn)
      } catch (err) {
        this.world = 'none'
        this.stats.worldState = `failed: ${err instanceof Error ? err.message : String(err)}`
      }
    }
    send(0)
  }

  private onWorldReady(data: WorldReadyAnswer): void {
    if (this.world !== 'sending') return
    if (data.error || data.meshes !== this.meshes.length) {
      this.world = 'none'
      this.stats.worldState = `failed: ${data.error ?? `${data.meshes} of ${this.meshes.length} meshes`}`
      return
    }
    this.world = 'ready'
    this.stats.worldState = 'ready'
  }

  /**
   * atSentPose: every candidate's pose (its record, the pose the main thread casts it at) is the
   * one sent with the world: the worker's cubes over them are the main thread's. A map motion node
   * listed after it moved is not, and its cubes are gathered here.
   */
  private atSentPose(candidates: readonly Candidate[]): boolean {
    for (const c of candidates) {
      const sent = this.worldMatrices[c.n]
      const e = c.world.elements
      for (let j = 0; j < 16; j++) if (e[j] !== sent[j]) return false
    }
    return true
  }

  /**
   * warmItems: what the worker must decide for cube (i, j, k) at `level` to be finished: itself
   * when not listed (listed there from `parent`'s candidates, or every mesh for a top cube), itself
   * when listed but not built (its own candidates), or a split cube's halves. Pending cubes are
   * on their way already.
   */
  private warmItems(level: number, i: number, j: number, k: number, parent: Cube | null, items: CubeItem[], cubes: Cube[]): void {
    const c = this.lookup(level, i, j, k)
    if (!c) {
      items.push({ level, i, j, k, among: parent ? parent.candidates.map((r) => r.n) : null, own: false })
      return
    }
    if (c.split) {
      if (!this.atSentPose(c.candidates)) return
      for (let di = 0; di < 2; di++) for (let dj = 0; dj < 2; dj++) for (let dk = 0; dk < 2; dk++) {
        this.warmItems(level + 1, 2 * i + di, 2 * j + dj, 2 * k + dk, c, items, cubes)
      }
      return
    }
    if (c.tree !== undefined || c.pending || !this.atSentPose(c.candidates)) return
    items.push({ level, i, j, k, among: c.candidates.map((r) => r.n), own: true })
    cubes.push(c)
  }

  /** postCubes asks the worker to decide `items`; `cubes` (the listed ones among them) are pending until answered. */
  private postCubes(items: CubeItem[], cubes: Cube[]): void {
    for (const c of cubes) {
      c.pending = true
      this.worldPending.add(c)
    }
    this.stats.worldPosted += items.length
    this.worker!.postMessage({ type: 'cubes', id: ++this.workerId, items } satisfies CasterWorkerIn)
  }

  /**
   * onWorkerCubes installs the cubes the worker decided: a cube not listed here yet is listed with
   * the worker's candidates (only where every one stands at its sent pose: `atSentPose`), and an
   * unbuilt one takes the worker's split, none or tree. A cube already decided here keeps its own
   * (the same answer). An error puts the caster's gathers back on the main thread for good.
   */
  private onWorkerCubes(data: CubesAnswer): void {
    if (data.error) {
      this.workerFailed()
      return
    }
    for (const r of data.records) {
      let cube = this.lookup(r.level, r.i, r.j, r.k)
      if (!cube) {
        const candidates = r.candidates.map((n) => this.record(n))
        if (!this.atSentPose(candidates)) continue
        cube = { level: r.level, i: r.i, j: r.j, k: r.k, candidates, tree: candidates.length ? undefined : null, pending: false, split: false }
        const key = numKey(r.level, r.i, r.j, r.k)
        if (key >= 0) this.cubes.set(key, cube)
        else this.farCubes.set(keyOf(r.level, r.i, r.j, r.k), cube)
        this.stats.cubes++
        this.stats.candidates += candidates.length
      }
      if (this.worldPending.delete(cube)) cube.pending = false
      if (cube.tree !== undefined || cube.split) continue
      if (r.kind === 'split') {
        cube.split = true
        this.stats.split++
      } else if (r.kind === 'null' || !r.serialized || !r.positions) {
        cube.tree = null
      } else {
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(r.positions), 3))
        cube.tree = MeshBVH.deserialize(r.serialized, g, { setIndex: true })
        this.stats.workerBuilds++
        this.stats.triangles += g.getAttribute('position').count / 3
      }
      this.stats.worldCubes++
    }
  }

  /** workerFailed: the worker is gone: the caster's builds stay on the main thread for good. */
  private workerFailed(): void {
    this.workerGone = true
    this.worker?.terminate()
    this.worker = null
    this.world = 'none'
    // Every cube still waiting on it is unbuilt again (its next visit or warm builds it here).
    for (const { cube } of this.workerPending.values()) cube.pending = false
    this.workerPending.clear()
    for (const cube of this.worldPending) cube.pending = false
    this.worldPending.clear()
  }

  /**
   * dispose: the caster is done (its match closed, or its surface set was replaced). Its worker is
   * terminated: a running worker is a GC root, and its `onmessage` holds this caster, so without
   * this every caster ever made kept its meshes, their materials and their textures alive for the
   * session (a heap snapshot after Solitude, Live Fire, Solitude: the first Solitude's caster held
   * 3576 meshes and 766 textures through its worker alone, 2026-12-03). A disposed caster builds
   * on the main thread if anything still casts through it.
   */
  dispose(): void {
    if (this.worker) {
      this.worker.onmessage = null
      this.worker.onerror = null
    }
    this.workerFailed()
    this.cubes.clear()
    this.farCubes.clear()
    this.warmed.clear()
    this.rayMeshes = null
  }
}
