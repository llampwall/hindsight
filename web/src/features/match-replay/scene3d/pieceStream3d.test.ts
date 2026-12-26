// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LevelBatch } from './levelBatch3d'
import { attachPieceStream, fillPieceList, installPieceStream, namePieceDraws, PIECE_MATRIX, pieceListChanged, pieceStream, type PieceList } from './pieceStream3d'

const room = (n: number): PieceList => ({ counts: new Int32Array(n), starts: new Int32Array(n), instances: new Int32Array(n), first: new Uint32Array(n), n: 0 })
const rows = (l: PieceList) => Array.from({ length: l.n }, (_, k) => [l.counts[k], l.starts[k], l.instances[k], l.first[k]])

describe('fillPieceList', () => {
  it('leaves out the empty entries and names each piece by its id', () => {
    const l = room(4)
    fillPieceList([30, 0, 12, 0], [0, 60, 60, 84], [7, 8, 2, 3], 4, l)
    expect(rows(l)).toEqual([[30, 0, 1, 7], [12, 60, 1, 2]])
  })
  it('joins neighbors with the same triangles and consecutive ids, and nothing else', () => {
    const l = room(7)
    //          joined        | other range | id not next | an emptied piece between
    fillPieceList([30, 30, 30, 12, 12, 0, 12], [0, 0, 0, 60, 60, 60, 60], [4, 5, 6, 7, 9, 10, 11], 7, l)
    expect(rows(l)).toEqual([[30, 0, 3, 4], [12, 60, 1, 7], [12, 60, 1, 9], [12, 60, 1, 11]])
  })
  it('draws every piece once, in the order given', () => {
    const l = room(6)
    const ids = [5, 6, 0, 1, 2, 9]
    fillPieceList([3, 3, 3, 3, 3, 3], [0, 0, 0, 0, 0, 0], ids, 6, l)
    expect(rows(l).flatMap(([, , n, first]) => Array.from({ length: n }, (_, i) => first + i))).toEqual(ids)
  })
  it('keeps nothing of a longer list before it', () => {
    const l = room(3)
    fillPieceList([3, 3, 3], [0, 6, 12], [0, 1, 2], 3, l)
    fillPieceList([0, 9, 0], [0, 6, 12], [0, 1, 2], 3, l)
    expect(rows(l)).toEqual([[9, 6, 1, 1]])
  })
})

const contextWith = (draft: object | null) => {
  const multi = { multiDrawElementsWEBGL: vi.fn() }
  const plain = multi.multiDrawElementsWEBGL
  const gl = { getExtension: (name: string) => (name === 'WEBGL_multi_draw' ? multi : name === 'WEBGL_multi_draw_instanced_base_vertex_base_instance' ? draft : null) }
  return { multi, plain, gl: gl as unknown as WebGL2RenderingContext }
}

describe('installPieceStream', () => {
  const chunks = THREE.ShaderChunk as unknown as Record<string, string>
  let was: [string, string]
  beforeEach(() => { was = [chunks.batching_pars_vertex, chunks.batching_vertex] })
  afterEach(() => { [chunks.batching_pars_vertex, chunks.batching_vertex] = was; pieceStream.on = false; pieceStream.drawing = null })

  const batchOf = () => {
    const box = new THREE.BoxGeometry()
    const batch = new LevelBatch(3, 64, 128, new THREE.MeshBasicMaterial())
    const g = batch.addGeometry(box)
    for (let i = 0; i < 3; i++) batch.setMatrixAt(batch.addInstance(g), new THREE.Matrix4().makeTranslation(i, 2 * i, 3 * i))
    batch.perObjectFrustumCulled = false
    batch.sortObjects = false
    return batch
  }

  it('changes nothing in a browser without the draft call', () => {
    const { multi, plain, gl } = contextWith(null)
    expect(installPieceStream(gl)).toBe(false)
    expect(multi.multiDrawElementsWEBGL).toBe(plain)
    expect([chunks.batching_pars_vertex, chunks.batching_vertex]).toEqual(was)
    const batch = batchOf()
    attachPieceStream(batch)
    expect(batch.geometry.getAttribute(PIECE_MATRIX)).toBeUndefined()
  })

  it('draws a batch by its pieces, anything else as before', () => {
    const named = vi.fn()
    const { multi, plain, gl } = contextWith({ multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL: named })
    expect(installPieceStream(gl)).toBe(true)
    expect(chunks.batching_pars_vertex + chunks.batching_vertex).not.toMatch(/gl_DrawID|texelFetch/)
    const batch = batchOf()
    attachPieceStream(batch)
    const inner = batch as unknown as { _multiDrawStarts: Int32Array; _multiDrawCounts: Int32Array; _multiDrawCount: number; _matricesTexture: THREE.DataTexture }
    const draw = () => multi.multiDrawElementsWEBGL(4, inner._multiDrawCounts, 0, 0x1403, inner._multiDrawStarts, 0, inner._multiDrawCount)
    const renderer = { renderBufferDirect: draw } as unknown as THREE.WebGLRenderer
    namePieceDraws(renderer)
    const each = (o: THREE.Object3D) => renderer.renderBufferDirect(null as never, null as never, null as never, null as never, o, null as never)
    batch.onBeforeRender(null as never, new THREE.Scene(), new THREE.PerspectiveCamera(), batch.geometry, batch.material as THREE.Material, null as never)
    each(batch)
    expect(plain).not.toHaveBeenCalled()
    // One geometry, three pieces in a row: one entry of three.
    const [mode, counts, , type, , , instances, , zeros, , first, , n] = named.mock.calls[0]
    expect([mode, type, n, counts[0], instances[0], zeros[0], first[0]]).toEqual([4, 0x1403, 1, 36, 3, 0, 0])
    // A piece taken out: three writes its list again, and ours follows.
    batch.setVisibleAt(1, false)
    batch.onBeforeRender(null as never, new THREE.Scene(), new THREE.PerspectiveCamera(), batch.geometry, batch.material as THREE.Material, null as never)
    each(batch)
    expect(named.mock.calls[1][12]).toBe(2)
    expect([...named.mock.calls[1][10].slice(0, 2)]).toEqual([0, 2])
    each(new THREE.Mesh())
    expect(plain).toHaveBeenCalledTimes(1)
  })

  it('streams the array three keeps the matrices in, and a moved piece goes up again', () => {
    const { gl } = contextWith({ multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL: vi.fn() })
    installPieceStream(gl)
    const batch = batchOf()
    attachPieceStream(batch)
    const stream = batch.geometry.getAttribute(PIECE_MATRIX) as THREE.InstancedBufferAttribute
    expect(stream.array).toBe((batch as unknown as { _matricesTexture: THREE.DataTexture })._matricesTexture.image.data)
    expect(stream.isInstancedBufferAttribute && stream.meshPerAttribute === 1 && stream.itemSize === 16).toBe(true)
    const version = stream.version
    batch.setMatrixAt(2, new THREE.Matrix4().makeTranslation(9, 8, 7))
    expect(stream.version).toBe(version + 1)
    expect([...stream.array.slice(2 * 16 + 12, 2 * 16 + 15)]).toEqual([9, 8, 7])
  })

  it('makes a list again only when it was written again', () => {
    const named = vi.fn()
    const { multi, gl } = contextWith({ multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL: named })
    installPieceStream(gl)
    pieceStream.drawing = { _indirectTexture: { image: { data: new Uint32Array([0, 1]) } } } as unknown as THREE.Object3D
    const counts = new Int32Array([6, 6]), starts = new Int32Array([0, 12])
    const draw = () => multi.multiDrawElementsWEBGL(4, counts, 0, 0x1403, starts, 0, 2)
    draw()
    counts[0] = 0
    draw()
    expect(named.mock.calls.map((c) => c[12])).toEqual([2, 2])
    pieceListChanged(counts)
    draw()
    expect(named.mock.calls[2][12]).toBe(1)
    // A list with nothing in it draws nothing.
    counts[1] = 0
    pieceListChanged(counts)
    draw()
    expect(named).toHaveBeenCalledTimes(3)
  })
})