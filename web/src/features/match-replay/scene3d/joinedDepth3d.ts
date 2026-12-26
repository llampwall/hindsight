// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Solid depth copies and wall backs read positions only. Keep large batches as they are. Pack the
 * smaller ones at load, before their indices can be released. Their own render hooks still pick
 * levels and arm the culled lists for the camera. Rebase compact ranges, never transform a vertex:
 * the shader sees the same floats, matrix order, world transform and material.
 */
import * as THREE from 'three'

import { joinRuns } from './opaqueJoins3d'
import { joinedList, listOf, PIECE_MATRIX, pieceStream } from './pieceStream3d'

interface Batch {
  isBatchedMesh: boolean
  _colorsTexture: THREE.Texture | null
  _indirectTexture: THREE.DataTexture
  _multiDrawInstances: Int32Array | null
  _multiDrawCounts: Int32Array
  _multiDrawStarts: Int32Array
  _multiDrawCount: number
}

interface Part {
  mesh: THREE.Mesh
  batch: Batch
  position: THREE.BufferAttribute
  index: THREE.BufferAttribute
  stream: THREE.InstancedBufferAttribute
  version: number
  byteScale: number
  indexBase: number
  matrixBase: number
}

function partOf(mesh: THREE.Mesh): Part | undefined {
  const batch = mesh as unknown as Batch
  if (!batch.isBatchedMesh || batch._colorsTexture !== null || batch._multiDrawInstances !== null || !batch._indirectTexture) return
  const geometry = mesh.geometry
  const position = geometry.getAttribute('position') as THREE.BufferAttribute
  const index = geometry.index
  const stream = geometry.getAttribute(PIECE_MATRIX) as THREE.InstancedBufferAttribute
  if (!position?.isBufferAttribute || position.count > 100000 || position.itemSize !== 3 || position.normalized ||
      !(position.array instanceof Float32Array) || position.array.length !== position.count * 3 ||
      !index || !(index.array instanceof Uint16Array || index.array instanceof Uint32Array) || index.array.length !== index.count ||
      !stream?.isInstancedBufferAttribute || stream.itemSize !== 16 || !(stream.array instanceof Float32Array)) return
  return { mesh, batch, position, index, stream, version: stream.version, byteScale: 4 / index.array.BYTES_PER_ELEMENT, indexBase: 0, matrixBase: 0 }
}

function combine(material: THREE.Material, parts: Part[]): () => void {
  const byMesh = new WeakMap<THREE.Object3D, Part>()
  let vertices = 0, indices = 0, matrices = 0, capacity = 0
  for (const p of parts) {
    byMesh.set(p.mesh, p)
    p.indexBase = indices * 4
    p.matrixBase = matrices
    vertices += p.position.count
    indices += p.index.count
    matrices += p.stream.count
    capacity += p.batch._multiDrawStarts.length
  }
  // Bound the extra storage even for unusually large Forge variants.
  if (vertices * 12 + indices * 4 + matrices * 64 + capacity * 24 > 16 * 1024 * 1024) return () => {}
  const positions = new Float32Array(vertices * 3)
  const elements = new Uint32Array(indices)
  const stream = new THREE.InstancedBufferAttribute(new Float32Array(matrices * 16), 16)
  let v = 0, k = 0
  for (const p of parts) {
    positions.set(p.position.array, v * 3)
    const a = p.index.array
    for (let j = 0; j < a.length; j++) elements[k++] = a[j] + v
    stream.array.set(p.stream.array, p.matrixBase * 16)
    v += p.position.count
  }

  // The piece shader reads the attribute directly. Only the tiny constructor textures are needed.
  const proxy = new THREE.BatchedMesh(1, 1, 1, material)
  proxy.name = parts[0].mesh.name + '-joined'
  proxy.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  proxy.geometry.setIndex(new THREE.BufferAttribute(elements, 1))
  proxy.geometry.setAttribute(PIECE_MATRIX, stream)
  const draw = proxy as unknown as Batch
  draw._multiDrawCounts = new Int32Array(capacity)
  const out = joinedList(draw._multiDrawCounts)
  draw._multiDrawStarts = out.starts

  const release = joinRuns(parts.map(p => p.mesh), proxy as unknown as THREE.Mesh,
    () => window.__it3dPerfToggles?.joinDepth === true && !(material as THREE.MeshBasicMaterial).wireframe,
    item => {
      const p = byMesh.get(item.object)!
      const g = item.geometry
      return g === p.mesh.geometry && g.index === p.index && g.attributes.position === p.position &&
        g.attributes[PIECE_MATRIX] === p.stream && p.batch._multiDrawInstances === null && p.batch._colorsTexture === null &&
        p.mesh.onAfterRender === THREE.Object3D.prototype.onAfterRender
    },
    () => {
      for (const p of parts) {
        if (p.version === p.stream.version) continue
        stream.array.set(p.stream.array, p.matrixBase * 16)
        p.version = p.stream.version
        stream.needsUpdate = true
      }
    },
    (items, start, end, renderer, scene, camera) => {
      let at = 0
      for (let i = start; i < end; i++) {
        const item = items[i]
        const p = byMesh.get(item.object)!
        p.mesh.onBeforeRender(renderer, scene, camera, item.geometry, item.material, item.group!)
        const b = p.batch
        const list = listOf(b._multiDrawCounts, b._multiDrawStarts, b._indirectTexture.image.data as ArrayLike<number>, b._multiDrawCount)
        for (let j = 0; j < list.n; j++, at++) {
          out.counts[at] = list.counts[j]
          out.starts[at] = p.indexBase + list.starts[j] * p.byteScale
          out.instances[at] = list.instances[j]
          out.first[at] = p.matrixBase + list.first[j]
          draw._multiDrawCounts[at] = list.counts[j] * list.instances[j]
        }
      }
      draw._multiDrawCount = out.of = out.n = at
    })
  return () => { release(); proxy.dispose() }
}

export function joinDepthBatches(meshes: THREE.Mesh[]): () => void {
  if (!pieceStream.on) return () => {}
  const groups = new Map<THREE.Material, Part[]>()
  for (const mesh of meshes) {
    if (!(mesh.material instanceof THREE.MeshBasicMaterial)) continue
    const p = partOf(mesh)
    if (!p) continue
    let group = groups.get(mesh.material)
    if (!group) groups.set(mesh.material, group = [])
    group.push(p)
  }
  const release: (() => void)[] = []
  for (const [m, parts] of groups) if (parts.length > 1) release.push(combine(m, parts))
  return () => { for (const dispose of release) dispose() }
}
