// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { expect, it, vi } from 'vitest'

import { splitClumps } from './clumpPatches3d'
import { buildDepthPrepass, DEPTH_PREPASS_LAYER } from './depthPrepass3d'
import { withMainScenePass } from './mapCull3d'
import type { OpaqueItem } from './opaqueJoins3d'
import { installPieceStream, namePieceDraws, pieceStream } from './pieceStream3d'

it('draws just the listed patches, in order, with their own indices and matrices in both passes', () => {
  const old = window.__it3dPerfToggles
  const chunks = THREE.ShaderChunk as unknown as Record<string, string>
  const pars = chunks.batching_pars_vertex, vertex = chunks.batching_vertex
  const plain = vi.fn(), draw = vi.fn()
  const draft = { multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL: draw }
  const gl = { drawElementsInstanced: plain, getExtension: (name: string) => name === 'WEBGL_multi_draw' ? {} : draft }
  installPieceStream(gl as unknown as WebGL2RenderingContext)
  try {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.layers.enable(DEPTH_PREPASS_LAYER)
    const material = new THREE.MeshBasicMaterial({ alphaTest: 0.5 })
    const depth = new THREE.MeshDepthMaterial()
    const patches = [1, 2].flatMap(n => {
      const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1, n), material, 6)
      mesh.customDepthMaterial = depth
      scene.add(mesh)
      for (let i = 0; i < 6; i++) mesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(n, i, 0))
      return splitClumps(mesh, 3)
    })
    const pass = buildDepthPrepass([], patches)
    const api = {} as { joinOpaque: (items: OpaqueItem[], s: THREE.Scene, c: THREE.Camera, objects: { update: () => void }) => OpaqueItem[] }
    const render = { triangles: 0, calls: 0 }
    const renderer = { __it3dInternals: api, info: { render }, renderBufferDirect(_c: unknown, _s: unknown, g: THREE.BufferGeometry, _m: unknown, o: THREE.InstancedMesh) {
      gl.drawElementsInstanced(4, g.index!.count, 5123, 0, o.count)
      render.calls++
      render.triangles += g.index!.count * o.count / 3
    } } as unknown as THREE.WebGLRenderer
    namePieceDraws(renderer)
    window.__it3dPerfToggles = { joinGrass: true }
    const order = [3, 0, 2]
    const list = [pass.meshes, patches].flatMap(meshes => order.map(i => {
      const object = meshes[i]
      return { id: object.id, object, geometry: object.geometry, material: object.material as THREE.Material, group: null, z: 0, renderOrder: object.renderOrder, groupOrder: 0 }
    }))
    const run = () => api.joinOpaque(list, scene, camera, { update: vi.fn() })
    expect(run()).toBeUndefined()
    withMainScenePass(() => {
      const joined = run()
      expect(joined).toHaveLength(2)
      expect(joined[0].geometry).toBe(joined[1].geometry)
      for (const item of joined) {
        const mesh = item.object as THREE.InstancedMesh
        mesh.onBeforeRender(renderer, scene, camera, item.geometry, item.material, null!)
        renderer.renderBufferDirect(camera, scene, item.geometry, item.material, mesh, null!)
        const args = draw.mock.calls.at(-1)!
        expect(args[12]).toBe(3)
        const idx = item.geometry.index!.array
        for (const [j, i] of order.entries()) {
          const patch = patches[i]
          const offset = args[4][j] / idx.BYTES_PER_ELEMENT
          expect(args[1][j]).toBe(patch.geometry.index!.count)
          const xyz = (g: THREE.BufferGeometry, at: number) => Array.from(g.index!.array.slice(at, at + args[1][j]), k => new THREE.Vector3().fromBufferAttribute(g.attributes.position, k).toArray())
          expect(xyz(item.geometry, offset)).toEqual(xyz(patch.geometry, 0))
          const first = args[10][j], count = args[6][j]
          expect(mesh.instanceMatrix.array.slice(first * 16, (first + count) * 16)).toEqual(patch.instanceMatrix.array)
        }
      }
      expect(render.triangles).toBe(list.reduce((n, x) => n + x.geometry.index!.count, 0))
      expect(plain).not.toHaveBeenCalled()
      patches[0].instanceMatrix.needsUpdate = true
      expect(run()).toEqual(list)
      gl.drawElementsInstanced(4, 3, 5123, 0, 1)
      expect(plain).toHaveBeenCalledOnce()
      pass.dispose()
      expect(run()).toEqual(list)
    })
  } finally {
    window.__it3dPerfToggles = old
    chunks.batching_pars_vertex = pars
    chunks.batching_vertex = vertex
    pieceStream.on = false
  }
})
