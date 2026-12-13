// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * instanceCount3d.ts — where an instanced mesh's count and visibility are written together.
 *
 * Three submits an InstancedMesh to every pass it belongs to whatever its count is:
 * `renderBufferDirect` runs the material's full setup (`setProgram`) before the draw range, and
 * the shadow map's `renderObject` draws casters the same way, so a pool with no instances still
 * cost a material setup per pass per frame (the 2026-12-13 Recharge census: 15 empty Lambert
 * pools and 6 empty Basic pools in the scene and the after-occlusion pass, one empty shadow
 * caster). Hiding it while empty drops exactly those draws and nothing else.
 *
 * This module imports nothing at runtime (its THREE import is type-only), so every count writer
 * can use it without joining an import cycle: the particle modules' graph already runs through
 * `weaponIdleEffects3dModel` <-> `particleGenerators3d` <-> `particleDraw3d`, and an edge from
 * `particleDraw3d` into a module with a graph of its own left this one's top-level GLSL reading
 * another module's constants mid-cycle (vite-node: an uninitialized binding reads `undefined`).
 */
import type * as THREE from 'three'

/**
 * setInstanceCount writes an instanced mesh's count and keeps it out of every pass while the
 * count is 0. `shown` carries any other reason the mesh stays hidden (a pool whose link is
 * pending, a layer's own switch): visibility is the count's and `shown`'s AND, so an object
 * hidden for another reason stays hidden.
 */
export function setInstanceCount(mesh: THREE.InstancedMesh, n: number, shown = true): void {
  mesh.count = n
  mesh.visible = n > 0 && shown
}

/**
 * setGeometryInstanceCount is the same for a plain Mesh drawing an InstancedBufferGeometry (the
 * particle generator, lit generator, prt3 GPU and GPU generator pools): three draws such a mesh
 * instanced at `geometry.instanceCount`, and `renderBufferDirect` runs the material's full setup
 * before the zero-sized draw, so the mesh is hidden while the count is 0 and shown again once it
 * has instances — ANDed with `shown`, any other reason to hide. The warm-up still draws the hidden
 * empty pools at one instance: `withOneInstance` forces `instanceCount` to 1 and
 * `withVisibleObjects` forces them shown around it (warmup3d).
 */
export function setGeometryInstanceCount(mesh: THREE.Mesh, n: number, shown = true): void {
  const g = mesh.geometry as THREE.InstancedBufferGeometry
  g.instanceCount = n
  mesh.visible = n > 0 && shown
}

/**
 * setDrawRangeCount is the same for a mesh whose drawn count is its geometry's draw range (the
 * trail, contrail, explosion and light-volume strips): `geometry.setDrawRange(0, n)` and, while
 * the count is 0, the mesh hidden — three still runs the material's full setup for a zero-length
 * range — ANDed with `shown`, any other reason to hide. A pool the warm-up draws through its draw
 * range keeps a non-zero empty range of its own (the beam strips' degenerate quad) and does not
 * use this: hiding it is the writer's, not the range's.
 */
export function setDrawRangeCount(mesh: THREE.Object3D, geometry: THREE.BufferGeometry, n: number, shown = true): void {
  geometry.setDrawRange(0, n)
  mesh.visible = n > 0 && shown
}