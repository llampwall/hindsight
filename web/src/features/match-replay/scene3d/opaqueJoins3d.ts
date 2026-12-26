// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Only the main scene pass, after projection, sort and shadows. Keep the render's own list intact:
 * depthOnceHook still sees each copy beside its source. Replace only adjacent items, in place in
 * the draw order. The same batch may have several runs separated by an unjoined draw.
 */
import type * as THREE from 'three'

import { mapCullState } from './mapCull3d'

export interface OpaqueItem {
  id: number
  object: THREE.Object3D
  geometry: THREE.BufferGeometry
  material: THREE.Material
  groupOrder: number
  renderOrder: number
  z: number
  group: THREE.Group | null
}

type Objects = { update(object: THREE.Object3D): void }
type Join = {
  enabled(): boolean
  accepts(item: OpaqueItem): boolean
  item: OpaqueItem
  prepare(): void
  runs: Int32Array
  list: OpaqueItem[]
  next: number
  end: number
  pass: number
}

const member = new WeakMap<THREE.Object3D, Join>()
let pass = 0

/** One stand-in per set of meshes. The render loop consumes runs in the order we found them. */
export function joinRuns(
  sources: THREE.Mesh[], proxy: THREE.Mesh, enabled: Join['enabled'], accepts: Join['accepts'], prepare: Join['prepare'],
  before: (items: OpaqueItem[], from: number, end: number, renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) => void,
): () => void {
  const item = { id: proxy.id, object: proxy, geometry: proxy.geometry, material: proxy.material as THREE.Material, groupOrder: 0, renderOrder: 0, z: 0, group: null }
  const join: Join = { enabled, accepts, prepare, item, runs: new Int32Array(sources.length), list: [], next: 0, end: 0, pass: -1 }
  proxy.layers.enableAll()
  proxy.onBeforeRender = (renderer, scene, camera) => {
    const start = join.runs[join.next++], end = join.runs[join.next++]
    proxy.matrixWorld.copy(join.list[start].object.matrixWorld)
    before(join.list, start, end, renderer, scene, camera)
  }
  for (const mesh of sources) member.set(mesh, join)
  return () => {
    for (const mesh of sources) member.delete(mesh)
    join.list = []
  }
}

function eligible(join: Join, item: OpaqueItem, camera: THREE.Camera): boolean {
  return item.material === join.item.material && item.group === null && item.object.layers.test(camera.layers) && join.accepts(item)
}

type Filter = (list: OpaqueItem[], scene: THREE.Scene, camera: THREE.Camera, objects: Objects) => OpaqueItem[] | undefined

/** Installed only with the piece stream and the patched renderer. Nested renders keep their own lists. */
export function installOpaqueJoins(renderer: THREE.WebGLRenderer): void {
  const api = (renderer as unknown as { __it3dInternals?: { joinOpaque: Filter } }).__it3dInternals
  if (!api) return
  const out: OpaqueItem[] = []
  api.joinOpaque = (list, scene, camera, objects) => {
    if (!mapCullState.mainPass || scene.overrideMaterial || typeof window === 'undefined') return
    const flags = window.__it3dPerfToggles
    if (flags?.joinDepth !== true && flags?.joinGrass !== true) {
      if (out.length) out.length = 0
      return
    }
    pass++
    let n = 0
    for (let i = 0; i < list.length;) {
      const first = list[i]
      const join = member.get(first.object)
      let end = i + 1
      if (join && join.enabled() && eligible(join, first, camera)) {
        while (end < list.length) {
          const next = list[end]
          if (member.get(next.object) !== join || !eligible(join, next, camera) ||
              next.groupOrder !== first.groupOrder || next.renderOrder !== first.renderOrder ||
              !first.object.matrixWorld.equals(next.object.matrixWorld)) break
          end++
        }
      }
      if (!join || end === i + 1) out[n++] = first
      else {
        if (join.pass !== pass) {
          join.pass = pass
          join.next = join.end = 0
          join.list = list
          join.prepare()
          objects.update(join.item.object)
        }
        join.runs[join.end++] = i
        join.runs[join.end++] = end
        out[n++] = join.item
      }
      i = end
    }
    out.length = n
    return out
  }
}
