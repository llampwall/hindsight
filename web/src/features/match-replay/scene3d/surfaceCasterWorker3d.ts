// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * surfaceCasterWorker3d.ts — THE WORKER THREAD THAT BUILDS THE SURFACE CASTER'S CUBE TREES
 * (the `SurfaceCaster`'s worker). Two ways in:
 *
 * - A BUILD (`BuildRequest`, no `type`): the caster posts a cube's world triangles (a tight
 *   `Float32Array`, transferred) it gathered itself, and gets back the built tree, serialized with
 *   its index (`MeshBVH.serialize`), and the positions it built from (transferred: the main thread's
 *   gather was the post's transferred half, so the answer's positions are the tree's geometry's).
 *   The main thread deserializes the tree onto a geometry over those positions
 *   (`MeshBVH.deserialize`). The tree is the same as `new MeshBVH(geometry, { maxLeafTris: 8 })`.
 * - THE WORLD (`SurfaceCaster.shareWorld`, since 2026-12-05): the caster sends its meshes once (the
 *   ragdoll world's tables, `worldMeshesOf`: each distinct position and index array and each tree
 *   once, then the meshes' matrices and world boxes), and from then on asks for whole CUBES by
 *   their indices (`CubesRequest`): the worker lists them, gathers them, splits them and builds
 *   their trees itself, with the caster's own listing and gather (`casterGather3d`, the same code
 *   over the same trees and float64 matrices), and answers each requested cube with every cube it
 *   decided under it (`CubesAnswer`). A grenade's warm-up and a cast's build then cost the main
 *   thread a post and a deserialize, not the gather (Aquarius 139134df 25-33 s, profiled:
 *   the gathers were 363 ms of warmCast's 507 ms and about 95 ms of the sparks' casts).
 *
 * It is the caster's own small worker on the stock three-mesh-bvh pattern (its
 * `generateMeshBVH.worker.js`), because the stock wrapper (`GenerateMeshBVHWorker`) is coupled to a
 * whole geometry's attributes (interleaved checks, groups, progress) the caster does not send.
 */
import * as THREE from 'three'
import { MeshBVH, type SerializedBVH } from 'three-mesh-bvh'

import { cubeBox, gatherCube, hasTriangleIn, type GatherSource } from './casterGather3d'
import type { WorldArray, WorldMesh, WorldTree } from './ragdollWorld3d'

/** The tree's leaf size, the caster's (`build`'s option). */
export const MAX_LEAF_TRIS = 8

/** A cube's tree build, as posted to the worker. */
export interface BuildRequest {
  type?: undefined
  /** What the answer's `id` carries back. */
  id: number
  /** The cube's world triangles: x y z per vertex, 9 floats a triangle. */
  positions: Float32Array
}

/**
 * The build's answer: the tree serialized with its index (`serialized`, all transferred), and the
 * positions the worker built from (transferred), or the error.
 */
export interface BuildAnswer {
  type?: undefined
  id: number
  error: string | null
  serialized: SerializedBVH | null
  /** The positions the worker built the tree from (9 floats a triangle). */
  positions: ArrayBufferLike
}

/** main -> worker: a slice of the distinct arrays and trees of the caster's world (`worldMeshesOf`'s tables). */
export interface WorldEntriesMessage {
  type: 'worldEntries'
  entries: (WorldArray | WorldTree)[]
}

/** main -> worker: the meshes (in the caster's order) and their world boxes, 6 floats each; the world is complete. */
export interface WorldMeshesMessage {
  type: 'worldMeshes'
  meshes: WorldMesh[]
  boxes: number[]
}

/**
 * One cube asked for: (i, j, k) at `level`. `own`: `among` is the cube's own candidate list (the main
 * thread listed it); otherwise the worker lists it from `among` (its parent's candidates) or, null,
 * from every mesh whose world box meets it (a top cube). Candidates are mesh indices.
 */
export interface CubeItem {
  level: number
  i: number
  j: number
  k: number
  among: number[] | null
  own: boolean
}

/** main -> worker: cubes to decide, in order. */
export interface CubesRequest {
  type: 'cubes'
  id: number
  items: CubeItem[]
}

/** One cube the worker decided: its candidates, and its tree (`tree`), none (`null`: no triangle) or its split. */
export interface CubeRecord {
  level: number
  i: number
  j: number
  k: number
  candidates: number[]
  kind: 'tree' | 'null' | 'split'
  serialized: SerializedBVH | null
  positions: ArrayBufferLike | null
}

/** worker -> main: item `item` of request `id`, with every cube decided under it (the item's own first); or the error. */
export interface CubesAnswer {
  type: 'cubes'
  id: number
  item: number
  records: CubeRecord[]
  error: string | null
}

/** worker -> main: the world is built (`meshes` of them), or it failed (`error`). */
export interface WorldReadyAnswer {
  type: 'worldReady'
  meshes: number
  error: string | null
}

export type CasterWorkerIn = BuildRequest | WorldEntriesMessage | WorldMeshesMessage | CubesRequest
export type CasterWorkerOut = BuildAnswer | CubesAnswer | WorldReadyAnswer

/**
 * buildTree: the tree over `positions` (9 floats a triangle) — `new MeshBVH` on the same geometry
 * the caster's `build` makes, the same way the worker thread runs it. A test's fake worker drives
 * it in place (synchronously, the same build function) to compare against the main-thread build.
 */
export function buildTree(positions: Float32Array): { geometry: THREE.BufferGeometry; tree: MeshBVH } {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  const tree = new MeshBVH(geometry, { maxLeafTris: MAX_LEAF_TRIS })
  return { geometry, tree }
}

type Post = (a: CasterWorkerOut, transfer?: Transferable[]) => void

/** The worker's build, as its message handler runs it (the caster posts a `BuildRequest`). */
export function onCasterBuildMessage(e: MessageEvent<BuildRequest>, post: Post): void {
  const { id, positions } = e.data
  try {
    const { tree } = buildTree(positions)
    // The serialized form the answer carries: the roots, and the index (the caster's geometry has
    // none of its own, so the worker's is the tree's). The positions travel too: the main thread's
    // gather was the post's transferred half, so the answer's positions are the tree's geometry's.
    const serialized = MeshBVH.serialize(tree)
    const transfer: Transferable[] = [...serialized.roots, positions.buffer]
    if (serialized.index) transfer.push(serialized.index.buffer)
    post({ id, error: null, serialized, positions: positions.buffer } satisfies BuildAnswer, transfer)
  } catch (err) {
    post({ id, error: err instanceof Error ? err.message : String(err), serialized: null, positions: null as unknown as ArrayBuffer } satisfies BuildAnswer)
  }
}

/**
 * CasterWorld: the caster's map as the worker holds it (one per worker): the sent arrays and trees,
 * then one `GatherSource` per mesh (a geometry per distinct (position, index, tree), its tree
 * deserialized with `setIndex`, as the ragdoll world does, and the sent float64 matrix and its
 * inverse, exactly the main thread's `record`), and the meshes' world boxes as the caster computed them.
 */
export class CasterWorld {
  private readonly arrays = new Map<number, Float32Array | Uint8Array | Uint16Array | Uint32Array>()
  private readonly trees = new Map<number, WorldTree>()
  sources: GatherSource[] = []
  boxes: THREE.Box3[] = []

  entry(e: WorldArray | WorldTree): void {
    if ('array' in e) this.arrays.set(e.id, e.array)
    else this.trees.set(e.id, e)
  }

  meshes(meshes: readonly WorldMesh[], boxes: readonly number[]): void {
    const geoByKey = new Map<string, THREE.BufferGeometry>()
    this.sources = meshes.map((d) => {
      const pos = this.arrays.get(d.posId) as Float32Array | undefined
      const index = this.arrays.get(d.indexId) as Uint8Array | Uint16Array | Uint32Array | undefined
      const tree = this.trees.get(d.treeId)
      if (!pos || !index || !tree) throw new Error(`caster world: missing array or tree of a sent mesh (ids ${d.posId} ${d.indexId} ${d.treeId})`)
      const key = `${d.posId}|${d.indexId}|${d.treeId}`
      let geo = geoByKey.get(key)
      if (!geo) {
        geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
        geo.boundsTree = MeshBVH.deserialize({ roots: tree.roots, index, indirectBuffer: tree.indirectBuffer } as never, geo, { setIndex: true })
        geoByKey.set(key, geo)
      }
      const world = new THREE.Matrix4()
      for (let j = 0; j < 16; j++) world.elements[j] = d.matrix[j]
      return { tree: geo.boundsTree as MeshBVH, world, inverse: world.clone().invert() }
    })
    this.boxes = meshes.map((_, n) => new THREE.Box3(
      new THREE.Vector3(boxes[6 * n], boxes[6 * n + 1], boxes[6 * n + 2]),
      new THREE.Vector3(boxes[6 * n + 3], boxes[6 * n + 4], boxes[6 * n + 5]),
    ))
    this.arrays.clear()
    this.trees.clear()
  }

  /**
   * solve decides `item` and every cube under it, pushing a record per cube (the item's own first,
   * then its halves depth-first): the caster's own `cube` listing (a top cube from every mesh whose
   * world box meets it, a half from its parent's list) and `build` gather, split and tree.
   */
  solve(item: CubeItem, out: CubeRecord[], transfer: Transferable[]): void {
    const { level, i, j, k } = item
    const box = cubeBox(level, i, j, k)
    let candidates: number[]
    if (item.own) candidates = item.among ?? []
    else {
      candidates = []
      if (item.among) {
        for (const n of item.among) if (hasTriangleIn(this.sources[n], box)) candidates.push(n)
      } else {
        for (let n = 0; n < this.boxes.length; n++) {
          if (this.boxes[n].intersectsBox(box) && hasTriangleIn(this.sources[n], box)) candidates.push(n)
        }
      }
    }
    const rec: CubeRecord = { level, i, j, k, candidates, kind: 'null', serialized: null, positions: null }
    out.push(rec)
    if (!candidates.length) return
    const g = gatherCube(level, i, j, k, candidates.map((n) => this.sources[n]))
    if (g.split) {
      rec.kind = 'split'
      for (let di = 0; di < 2; di++) for (let dj = 0; dj < 2; dj++) for (let dk = 0; dk < 2; dk++) {
        this.solve({ level: level + 1, i: 2 * i + di, j: 2 * j + dj, k: 2 * k + dk, among: candidates, own: false }, out, transfer)
      }
      return
    }
    if (!g.n) return
    const positions = g.tris.slice(0, g.n)
    const { tree } = buildTree(positions)
    const serialized = MeshBVH.serialize(tree)
    rec.kind = 'tree'
    rec.serialized = serialized
    rec.positions = positions.buffer
    transfer.push(...serialized.roots, positions.buffer)
    if (serialized.index) transfer.push(serialized.index.buffer)
  }
}

/** The worker's message handler, over its one world (`world`): a test's fake worker drives it in place. */
export function onCasterMessage(world: CasterWorld, msg: CasterWorkerIn, post: Post): void {
  if (msg.type === undefined) {
    onCasterBuildMessage({ data: msg } as MessageEvent<BuildRequest>, post)
    return
  }
  if (msg.type === 'worldEntries') {
    for (const e of msg.entries) world.entry(e)
    return
  }
  if (msg.type === 'worldMeshes') {
    try {
      world.meshes(msg.meshes, msg.boxes)
      post({ type: 'worldReady', meshes: world.sources.length, error: null })
    } catch (err) {
      post({ type: 'worldReady', meshes: 0, error: err instanceof Error ? err.message : String(err) })
    }
    return
  }
  msg.items.forEach((item, n) => {
    const records: CubeRecord[] = []
    const transfer: Transferable[] = []
    try {
      world.solve(item, records, transfer)
      post({ type: 'cubes', id: msg.id, item: n, records, error: null }, transfer)
    } catch (err) {
      post({ type: 'cubes', id: msg.id, item: n, records: [], error: err instanceof Error ? err.message : String(err) })
    }
  })
}

const WORLD = new CasterWorld()
self.onmessage = (e: MessageEvent<CasterWorkerIn>) => onCasterMessage(WORLD, e.data, (a, t) => (self as unknown as Worker).postMessage(a, t ?? []))
