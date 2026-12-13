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