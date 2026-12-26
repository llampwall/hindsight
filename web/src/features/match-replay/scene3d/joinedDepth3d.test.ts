// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildBackFaces } from './backFaces3d'
import { depthKnown } from './depthOnce3d'
import { buildDepthPrepass, DEPTH_PREPASS_LAYER } from './depthPrepass3d'
import { LevelBatch } from './levelBatch3d'
import { cullUnits, mapCullState, withMainScenePass } from './mapCull3d'
import type { OpaqueItem } from './opaqueJoins3d'
import { attachPieceStream, installPieceStream, namePieceDraws, PIECE_MATRIX, pieceStream } from './pieceStream3d'

const chunks = THREE.ShaderChunk as unknown as Record<string, string>
const pars = chunks.batching_pars_vertex, vertex = chunks.batching_vertex
const flags = window.__it3dPerfToggles
const enabled = mapCullState.enabled
afterEach(() => {
  chunks.batching_pars_vertex = pars
  chunks.batching_vertex = vertex
  window.__it3dPerfToggles = flags
  pieceStream.on = false
  pieceStream.drawing = null
  mapCullState.enabled = enabled
})

function item(object: THREE.Mesh): OpaqueItem {
  return { id: object.id, object, material: object.material as THREE.Material, geometry: object.geometry, groupOrder: 0, renderOrder: object.renderOrder, z: 0, group: null }
}

function example(backs: boolean) {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  camera.layers.enable(DEPTH_PREPASS_LAYER)
  const multi = { multiDrawElementsWEBGL: vi.fn() }
  const draft = { multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL: vi.fn() }
  installPieceStream({ getExtension: (name: string) => name === 'WEBGL_multi_draw' ? multi : draft } as unknown as WebGL2RenderingContext)
  const unit = cullUnits.unitOf('joined-depth')
  mapCullState.enabled = true
  cullUnits.setVisible(unit, true)
  const hooks = vi.fn()
  const batches = Array.from({ length: 5 }, (_, i) => {
    // Both index widths and a nonzero draw start.
    const b = new LevelBatch(3, i === 1 ? 65536 : 48, 72, new THREE.MeshBasicMaterial())
    b.sortObjects = b.perObjectFrustumCulled = false
    for (const size of [1, 2]) b.addGeometry(new THREE.BoxGeometry(size, i + 1, 1))
    for (let k = 0; k < 3; k++) b.setMatrixAt(b.addInstance(k === 0 ? 0 : 1), new THREE.Matrix4().makeTranslation(i, k, -4))
    b.cullUnitOf = new Int32Array([-1, unit, -1])
    const before = b.onBeforeRender.bind(b)
    b.onBeforeRender = (...args) => { hooks(); before(...args) }
    attachPieceStream(b)
    scene.add(b)
    return b
  })
  const sources = batches as unknown as THREE.Mesh[]
  const pass = backs ? buildBackFaces(scene, [], () => {}, sources) : buildDepthPrepass(sources)
  const api = {} as { joinOpaque: (list: OpaqueItem[], scene: THREE.Scene, camera: THREE.Camera, objects: { update: () => void }) => OpaqueItem[] | undefined }
  const objects = { update: vi.fn() }
  const frame = { frame: 0 }
  const renderer = { __it3dInternals: api, info: { render: frame }, renderBufferDirect: (_c: unknown, _s: unknown, _g: unknown, _m: unknown, o: { _multiDrawCounts: Int32Array; _multiDrawStarts: Int32Array; _multiDrawCount: number }) =>
    multi.multiDrawElementsWEBGL(4, o._multiDrawCounts, 0, 0, o._multiDrawStarts, 0, o._multiDrawCount) } as unknown as THREE.WebGLRenderer
  namePieceDraws(renderer)
  const before = (o: OpaqueItem) => o.object.onBeforeRender(renderer, scene, camera, o.geometry, o.material, o.group!)
  const draw = (on: boolean, order: number[]) => withMainScenePass(() => {
    frame.frame++
    hooks.mockClear()
    objects.update.mockClear()
    window.__it3dPerfToggles = { joinDepth: on }
    const list = order.map(i => item(pass.meshes[i]))
    const input = [...list]
    const calls = api.joinOpaque(list, scene, camera, objects) ?? list
    expect(list).toEqual(input)
    if (!backs) expect(depthKnown([...list, ...sources.map(item)]).size).toBe(order.length)
    const pieces: number[][] = []
    for (const o of calls) {
      const g = o.geometry
      before(o)
      draft.multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL.mockClear()
      renderer.renderBufferDirect(camera, scene, g, o.material, o.object, null!)
      const args = draft.multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL.mock.calls[0]
      if (!args) continue
      const indices = g.index!.array
      const positions = g.attributes.position.array
      const matrices = g.attributes[PIECE_MATRIX].array
      for (let j = 0; j < args[12]; j++) {
        const at = args[4][j] / indices.BYTES_PER_ELEMENT
        const xyz: number[] = []
        for (let k = at; k < at + args[1][j]; k++) {
          const p = indices[k] * 3
          xyz.push(positions[p], positions[p + 1], positions[p + 2])
        }
        for (let k = 0; k < args[6][j]; k++) {
          const m = (args[10][j] + k) * 16
          pieces.push([...matrices.slice(m, m + 16), ...xyz])
        }
      }
    }
    for (const i of order) before(item(sources[i]))
    expect(hooks).toHaveBeenCalledTimes(order.length)
    return { pieces, draws: calls.length, uploads: objects.update.mock.calls.length }
  })
  return { batches, pass, draw, unit }
}

describe.each([false, true])('joined map draws (backs %s)', backs => {
  it('submits the original ordered triangles and matrices across turns, culls, reveals, level changes and movement', () => {
    const { batches, draw, pass, unit } = example(backs)
    const compare = (order: number[], count = 1) => {
      const old = draw(false, order)
      const next = draw(true, order)
      expect(old.draws).toBe(order.length)
      expect(next.draws).toBe(count)
      expect(next.pieces).toEqual(old.pieces)
      expect(next.uploads).toBe(count < order.length ? 1 : 0)
      return next.pieces.length
    }
    expect(compare([0, 1, 2, 3, 4])).toBe(15)
    cullUnits.setVisible(unit, false)
    expect(compare([3, 0, 1])).toBe(6)
    cullUnits.setVisible(unit, true)
    batches[0].setGeometryIdAt(0, 1)
    batches[1].setMatrixAt(2, new THREE.Matrix4().makeTranslation(7, 8, -11))
    expect(compare([1, 2, 0, 4])).toBe(12)
    for (const b of batches) for (let i = 0; i < 3; i++) b.setVisibleAt(i, false)
    expect(compare([0, 1])).toBe(0)
    pass.dispose()
  })
  it('keeps distinct transforms and singleton draws separate, with a single geometry update across runs', () => {
    const { pass, draw, batches } = example(backs)
    pass.meshes[2].matrixWorld.makeTranslation(1, 2, 3)
    batches[2].matrixWorld.copy(pass.meshes[2].matrixWorld)
    const order = [0, 1, 2, 3, 4]
    const old = draw(false, order)
    expect(draw(true, order)).toEqual({ pieces: old.pieces, draws: 3, uploads: 1 })
    expect(draw(true, [0]).uploads).toBe(0)
    pass.dispose()
  })
})
