// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * pieceStream3d.ts: THE MAP BATCHES' PIECES, EACH NAMED BY ITS DRAW (docs/FRAME-RATE.md).
 *
 * WHY. three r170's BatchedMesh asks `gl_DrawID` which piece it draws. Direct3D 11 has no such thing, so
 * ANGLE keeps it as a uniform: every one of a picture's 7,000 to 8,600 map pieces first uploads the
 * program's whole block of values, and every vertex then reads its piece's number and matrix from two
 * textures, five reads in all.
 *
 * WHAT IT DOES. The matrices are a vertex stream that steps once a piece (`pieceMatrix`: the very array three
 * keeps for its matrix texture, read at the piece's own id), and each entry of the multi-draw says where in
 * the stream it starts. Nothing is uploaded for a piece and no vertex reads a texture for its place. Pieces
 * the cull emptied are left out of the list, and neighbors in it with the same triangles and consecutive ids
 * go out as one entry of several instances. The same pieces, the same matrices, the same order.
 *
 * WHEN. The call belongs to a draft WebGL extension the browser offers only when it was started with
 * `--enable-webgl-draft-extensions`. Without it `installPieceStream` changes nothing and three's way stands.
 *
 * Every batch gets its stream where it is made (`attachPieceStream`), before its first draw: three points a
 * vertex array at what the geometry holds then.
 */
import * as THREE from 'three'

import { installOpaqueJoins } from './opaqueJoins3d'

/** The stream's name in the shaders and on a batch's geometry (which its siblings share). */
export const PIECE_MATRIX = 'pieceMatrix'

export const pieceStream = {
  /** The browser has the call, and the shaders read the stream: from then on every batch needs one. */
  on: false,
  /** The batch being drawn (`namePieceDraws`), null for anything else. */
  drawing: null as THREE.Object3D | null,
}

type Multi = {
  multiDrawElementsWEBGL(mode: number, counts: Int32Array, countsAt: number, type: number, starts: Int32Array, startsAt: number, n: number): void
}
type DraftMulti = {
  multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL(
    mode: number, counts: Int32Array, countsAt: number, type: number, starts: Int32Array, startsAt: number, instances: Int32Array, instancesAt: number,
    baseVertices: Int32Array, baseVerticesAt: number, baseInstances: Uint32Array, baseInstancesAt: number, n: number,
  ): void
}

/** A joined group of static grass patches. The shader remains an ordinary instancing shader. */
export interface PatchList extends PieceList {
  zeros: Int32Array
  indices: number
}
export const patchDraws = new WeakMap<THREE.Object3D, PatchList>()
let activePatches: PatchList | undefined

/** Three and flatDraw both issue this exact indexed call. Only a named patch group substitutes ranges. */
function installPatchCall(gl: WebGL2RenderingContext, draft: DraftMulti): void {
  const plain = gl.drawElementsInstanced
  if (!plain) return
  gl.drawElementsInstanced = function (mode, count, type, offset, instances) {
    const l = activePatches
    if (!l) return plain.call(gl, mode, count, type, offset, instances)
    draft.multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL(mode, l.counts, 0, type, l.starts, 0, l.instances, 0, l.zeros, 0, l.first, 0, l.n)
  }
}

/** three's `batching_pars_vertex` and `batching_vertex` over the stream. No batch here carries colors: one that did would fail to compile. */
const PARS = /* glsl */ `
#ifdef USE_BATCHING
	attribute mat4 ${PIECE_MATRIX};
#endif
`
const VERTEX = /* glsl */ `
#ifdef USE_BATCHING
	mat4 batchingMatrix = ${PIECE_MATRIX};
#endif
`

/** One list as the draft call takes it: per entry the indices, where they start (bytes), how many pieces, the first one's id. */
export interface PieceList {
  counts: Int32Array
  starts: Int32Array
  instances: Int32Array
  first: Uint32Array
  /** The entries used of each. */
  n: number
}

/**
 * fillPieceList writes three's list into `out`: entry k's `ids[k]` is its piece. Empty entries are left out;
 * an entry whose piece follows the last one's id, with the same triangles, joins it. Pure.
 */
export function fillPieceList(counts: ArrayLike<number>, starts: ArrayLike<number>, ids: ArrayLike<number>, n: number, out: PieceList): void {
  let k = -1, count = -1, start = -1, next = -1
  for (let i = 0; i < n; i++) {
    const c = counts[i]
    if (c === 0) continue
    const s = starts[i], id = ids[i]
    if (id === next && c === count && s === start) out.instances[k]++
    else {
      k++
      out.counts[k] = count = c
      out.starts[k] = start = s
      out.instances[k] = 1
      out.first[k] = id
    }
    next = id + 1
  }
  out.n = k + 1
}

interface Kept extends PieceList {
  stale: boolean
  /** three's length of the list it was made from. */
  of: number
  /** Base vertices: three's indices already count from the batch's first vertex. */
  zeros: Int32Array
}
/** By three's own counts, or the cull's: a batch, its depth copy and its wall back draw one list. */
const kept = new WeakMap<Int32Array, Kept>()

/**
 * A joined batch already has a compact list. Three still counts indices from its own counts array,
 * one total per entry (count times instances). Its length selects the ready list in listOf.
 */
export function joinedList(counts: Int32Array): Kept {
  const n = counts.length
  const list = { counts: new Int32Array(n), starts: new Int32Array(n), instances: new Int32Array(n), first: new Uint32Array(n), zeros: new Int32Array(n), n: 0, of: 0, stale: false }
  kept.set(counts, list)
  return list
}

/** pieceListChanged: these counts (or the starts and ids beside them) were written again. */
export function pieceListChanged(counts: Int32Array): void {
  const k = kept.get(counts)
  if (k !== undefined) k.stale = true
}

export function listOf(counts: Int32Array, starts: Int32Array, ids: ArrayLike<number>, n: number): Kept {
  let k = kept.get(counts)
  if (k === undefined) {
    const size = counts.length
    k = { counts: new Int32Array(size), starts: new Int32Array(size), instances: new Int32Array(size), first: new Uint32Array(size), zeros: new Int32Array(size), n: 0, of: -1, stale: true }
    kept.set(counts, k)
  }
  if (k.stale || k.of !== n) {
    fillPieceList(counts, starts, ids, n, k)
    k.of = n
    k.stale = false
  }
  return k
}

/**
 * installPieceStream: where the browser offers the draft call, three's batching shader chunks read the stream
 * and its multi-draw goes out through that call. Before any program is compiled. Returns whether it is on.
 */
export function installPieceStream(gl: WebGL2RenderingContext): boolean {
  if (typeof gl.getExtension !== 'function') return false
  const multi = gl.getExtension('WEBGL_multi_draw') as Multi | null
  const draft = gl.getExtension('WEBGL_multi_draw_instanced_base_vertex_base_instance') as DraftMulti | null
  if (!multi || !draft || typeof draft.multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL !== 'function') return false
  const chunks = THREE.ShaderChunk as unknown as Record<string, string>
  chunks.batching_pars_vertex = PARS
  chunks.batching_vertex = VERTEX
  const plain = multi.multiDrawElementsWEBGL
  // The extension's object is one per context: three's own path and ours (`flatDraw3d`) both draw through it.
  multi.multiDrawElementsWEBGL = function (mode, counts, countsAt, type, starts, startsAt, n) {
    const ids = (pieceStream.drawing as unknown as { _indirectTexture?: THREE.DataTexture } | null)?._indirectTexture?.image.data as ArrayLike<number> | undefined
    if (ids === undefined || countsAt !== 0 || startsAt !== 0) {
      plain.call(multi, mode, counts, countsAt, type, starts, startsAt, n)
      return
    }
    const l = listOf(counts, starts, ids, n)
    if (l.n > 0) draft.multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL(mode, l.counts, 0, type, l.starts, 0, l.instances, 0, l.zeros, 0, l.first, 0, l.n)
  }
  installPatchCall(gl, draft)
  pieceStream.on = true
  return true
}

/** namePieceDraws: says which batch each draw is of; wraps `renderBufferDirect` last, outside our own draw path. */
export function namePieceDraws(renderer: THREE.WebGLRenderer): void {
  installOpaqueJoins(renderer)
  const inner = renderer.renderBufferDirect
  renderer.renderBufferDirect = function (this: THREE.WebGLRenderer, camera, scene, geometry, material, object, group) {
    pieceStream.drawing = (object as { isBatchedMesh?: boolean }).isBatchedMesh === true ? object : null
    const patches = (object as THREE.InstancedMesh).isInstancedMesh ? patchDraws.get(object) : undefined
    if (!patches) return inner.call(this, camera, scene, geometry, material, object, group)
    activePatches = patches
    try {
      const calls = this.info.render.calls
      inner.call(this, camera, scene, geometry, material, object, group)
      // Both renderers charge one instance of the complete geometry. Count the actual ranges instead.
      if (this.info.render.calls > calls) this.info.render.triangles += (patches.indices - geometry.index!.count) / 3
    } finally {
      activePatches = undefined
    }
  } as typeof inner
}

/** attachPieceStream: `batch`'s matrices as its geometry's stream (the array itself, no copy); nothing while the stream is off. */
export function attachPieceStream(batch: { geometry: THREE.BufferGeometry }): void {
  const matrices = (batch as unknown as { _matricesTexture: THREE.DataTexture | null })._matricesTexture
  if (!pieceStream.on || !matrices) return
  batch.geometry.setAttribute(PIECE_MATRIX, new THREE.InstancedBufferAttribute(matrices.image.data as unknown as Float32Array, 16))
}

/** pieceMoved: a piece's matrix was written (three writes it into the array the stream shows): it goes up again. */
export function pieceMoved(batch: { geometry: THREE.BufferGeometry }): void {
  const stream = batch.geometry.getAttribute(PIECE_MATRIX) as THREE.InstancedBufferAttribute | undefined
  if (stream !== undefined) stream.needsUpdate = true
}
