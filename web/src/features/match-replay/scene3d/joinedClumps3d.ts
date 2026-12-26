// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Preserve patch culling, including hidden and off-camera patches. Only after projection do we
 * collect adjacent visible patches of the same material. Color and depth use the very same packed
 * geometry and matrix buffer. Only the list of ranges changes each picture.
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

import { isClumpPatch } from './clumpPatches3d'
import { joinRuns } from './opaqueJoins3d'
import { patchDraws, pieceStream, type PatchList } from './pieceStream3d'

type Pair = [THREE.InstancedMesh, THREE.InstancedMesh]

function signature([mesh, copy]: Pair): string | undefined {
  const g = mesh.geometry
  if (!isClumpPatch(mesh) || !g.index || !g.attributes.position || Object.keys(g.morphAttributes).length ||
      Array.isArray(mesh.material) || Array.isArray(copy.material) || mesh.instanceColor || mesh.morphTexture ||
      g.drawRange.start !== 0 || g.drawRange.count < g.index.count || g.index.array.length !== g.index.count) return
  let key = mesh.material.id + '/' + copy.material.id + '/' + mesh.receiveShadow
  for (const [name, a] of Object.entries(g.attributes)) {
    if ((a as THREE.InstancedBufferAttribute).isInstancedBufferAttribute || a instanceof THREE.Float16BufferAttribute ||
        a.count !== g.attributes.position.count || !a.array.length) return
    key += '/' + [name, a.itemSize, a.normalized, a.array.constructor.name, (a as THREE.BufferAttribute).gpuType].join(':')
  }
  return key
}

function merge(group: Pair[]): (() => void) | undefined {
  const size = group.length
  const total = group.reduce((n, [mesh]) => n + mesh.count, 0)
  if (size < 2 || !total || total > 200000) return
  const geometry = mergeGeometries(group.map(([mesh]) => mesh.geometry))
  if (!geometry?.index) return
  const matrices = new THREE.InstancedBufferAttribute(new Float32Array(total * 16), 16)
  const part = new WeakMap<THREE.Object3D, {
    start: number; count: number; first: number; instances: number; attribute: THREE.InstancedBufferAttribute; version: number
  }>()
  let start = 0, first = 0
  for (const [source, copy] of group) {
    const attribute = source.instanceMatrix
    const count = source.geometry.index!.count
    const range = { start, count, first, instances: source.count, attribute, version: attribute.version }
    part.set(source, range)
    part.set(copy, range)
    matrices.array.set(attribute.array.subarray(0, source.count * 16), first * 16)
    first += source.count
    start += count * geometry.index.array.BYTES_PER_ELEMENT
  }

  const register = (meshes: THREE.InstancedMesh[]) => {
    const material = meshes[0].material as THREE.Material
    const proxy = new THREE.InstancedMesh(geometry, material, 0)
    proxy.instanceMatrix = matrices
    // One indexed call in three. patchDraws expands it to the visible subranges in the draft call.
    proxy.count = 1
    proxy.receiveShadow = meshes[0].receiveShadow
    proxy.name = meshes[0].name + '-joined'
    const out: PatchList = { counts: new Int32Array(size), starts: new Int32Array(size), instances: new Int32Array(size),
      first: new Uint32Array(size), zeros: new Int32Array(size), n: 0, indices: 0 }
    patchDraws.set(proxy, out)
    const forget = joinRuns(meshes, proxy,
      () => window.__it3dPerfToggles?.joinGrass === true && !(material as THREE.MeshBasicMaterial).wireframe,
      item => {
        const mesh = item.object as THREE.InstancedMesh
        const p = part.get(mesh)!
        return mesh.instanceMatrix === p.attribute && p.version === p.attribute.version && mesh.count === p.instances &&
          mesh.instanceColor === null && !mesh.morphTexture && mesh.receiveShadow === proxy.receiveShadow &&
          mesh.onBeforeRender === THREE.Object3D.prototype.onBeforeRender && mesh.onAfterRender === THREE.Object3D.prototype.onAfterRender &&
          item.geometry.drawRange.start === 0 && item.geometry.drawRange.count >= p.count
      },
      () => {},
      (items, from, end) => {
        out.indices = 0
        out.n = end - from
        for (let i = from, j = 0; i < end; i++, j++) {
          const p = part.get(items[i].object)!
          out.starts[j] = p.start
          out.counts[j] = p.count
          out.instances[j] = p.instances
          out.first[j] = p.first
          out.indices += p.count * p.instances
        }
      })
    return () => { forget(); patchDraws.delete(proxy); proxy.dispose() }
  }
  const color = register(group.map(pair => pair[0]))
  const depth = register(group.map(pair => pair[1]))
  return () => { depth(); color(); geometry.dispose() }
}

export function joinClumps(pairs: Pair[]): () => void {
  if (!pieceStream.on || pairs.length < 2) return () => {}
  const groups = new Map<string, Pair[]>()
  for (const pair of pairs) {
    const key = signature(pair)
    if (!key) continue
    let group = groups.get(key)
    if (!group) groups.set(key, group = [])
    group.push(pair)
  }
  const releases: (() => void)[] = []
  for (const group of groups.values()) {
    const release = merge(group)
    if (release) releases.push(release)
  }
  return () => { for (const release of releases) release() }
}
