// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * drawFamilies3d.ts — each draw's family, for frame-rate Round 5 step 2 (docs/FRAME-RATE.md section 0).
 *
 * `drawFamily` sorts a `renderBufferDirect` call by what a retained renderer could take over: the
 * kind of mesh, and for a plain mesh whether it passes the retained renderer's eligibility rule (the
 * rule is copied here; it lives on an unmerged branch) and if not, why. `installDrawFamilies` wraps
 * the renderer's `renderBufferDirect` once: with the `drawFamilies` knob off it calls the base at once;
 * on, it calls the base through a method named for the draw's family (`rbdEligible`, `rbdSkinned`,
 * ...), so a CPU profile splits three's per-draw cost by family. The names are an object's property
 * keys, which the minifier keeps (top-level function names it mangles). Same draws, same order, same
 * arguments, same `this`, the return value passed through.
 */
import * as THREE from 'three'

import { drawFamiliesOn } from './perfToggles3d'

export type DrawFamily = 'eligible' | 'skinned' | 'instanced' | 'batched' | 'meshShader' | 'meshHook' | 'meshOther' | 'nonMesh'

export const DRAW_FAMILIES: readonly DrawFamily[] = ['eligible', 'skinned', 'instanced', 'batched', 'meshShader', 'meshHook', 'meshOther', 'nonMesh']

interface FamilyObject {
  isMesh?: boolean
  isSkinnedMesh?: boolean
  isInstancedMesh?: boolean
  isBatchedMesh?: boolean
  onBeforeRender?: unknown
  onAfterRender?: unknown
}

interface FamilyMaterial {
  isMeshStandardMaterial?: boolean
  isMeshPhysicalMaterial?: boolean
  isShaderMaterial?: boolean
  isRawShaderMaterial?: boolean
  wireframe?: boolean
  clipIntersection?: boolean
  onBeforeRender?: unknown
}

interface FamilyGeometry {
  morphAttributes?: Record<string, unknown[] | undefined>
}

const hasMorph = (g: FamilyGeometry | null | undefined): boolean => {
  const m = g?.morphAttributes
  if (!m) return false
  return (m.position?.length ?? 0) > 0 || (m.normal?.length ?? 0) > 0 || (m.color?.length ?? 0) > 0
}

/**
 * drawFamily: the family of one draw. Not a mesh (points, lines, sprites): 'nonMesh'; a skinned,
 * instanced or batched mesh: its kind. A plain mesh is 'eligible' when the retained renderer's rule
 * passes: a MeshStandardMaterial that is not physical, not wireframe, no morph attributes (position,
 * normal or color), no clipIntersection, and three's default onBeforeRender/onAfterRender on the
 * object and onBeforeRender on the material. A failed hook is 'meshHook', a shader or other material
 * type 'meshShader', any other failure (physical, wireframe, morph, clipIntersection) 'meshOther'.
 */
export function drawFamily(object: unknown, material: unknown, geometry: unknown): DrawFamily {
  const o = (object ?? {}) as FamilyObject
  if (!o.isMesh) return 'nonMesh'
  if (o.isSkinnedMesh) return 'skinned'
  if (o.isInstancedMesh) return 'instanced'
  if (o.isBatchedMesh) return 'batched'
  const m = (material ?? {}) as FamilyMaterial
  if (o.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender || o.onAfterRender !== THREE.Object3D.prototype.onAfterRender || m.onBeforeRender !== THREE.Material.prototype.onBeforeRender) return 'meshHook'
  if (m.isShaderMaterial || m.isRawShaderMaterial || !m.isMeshStandardMaterial) return 'meshShader'
  if (m.isMeshPhysicalMaterial || m.wireframe || m.clipIntersection === true || hasMorph(geometry as FamilyGeometry)) return 'meshOther'
  return 'eligible'
}

type Rbd = THREE.WebGLRenderer['renderBufferDirect']
type RbdArgs = Parameters<Rbd>

/** One method per family: the profile names the draw's cost by these keys. */
const RBD = {
  rbdEligible(base: Rbd, self: THREE.WebGLRenderer, a: RbdArgs) { return base.apply(self, a) },
  rbdSkinned(base: Rbd, self: THREE.WebGLRenderer, a: RbdArgs) { return base.apply(self, a) },
  rbdInstanced(base: Rbd, self: THREE.WebGLRenderer, a: RbdArgs) { return base.apply(self, a) },
  rbdBatched(base: Rbd, self: THREE.WebGLRenderer, a: RbdArgs) { return base.apply(self, a) },
  rbdMeshShader(base: Rbd, self: THREE.WebGLRenderer, a: RbdArgs) { return base.apply(self, a) },
  rbdMeshHook(base: Rbd, self: THREE.WebGLRenderer, a: RbdArgs) { return base.apply(self, a) },
  rbdMeshOther(base: Rbd, self: THREE.WebGLRenderer, a: RbdArgs) { return base.apply(self, a) },
  rbdNonMesh(base: Rbd, self: THREE.WebGLRenderer, a: RbdArgs) { return base.apply(self, a) },
}

const INSTALLED = Symbol.for('it3d.drawFamilies')

/** callByFamily: the base called through the family's named method. */
function callByFamily(base: Rbd, self: THREE.WebGLRenderer, a: RbdArgs): void {
  switch (drawFamily(a[4], a[3], a[2])) {
    case 'eligible': return RBD.rbdEligible(base, self, a)
    case 'skinned': return RBD.rbdSkinned(base, self, a)
    case 'instanced': return RBD.rbdInstanced(base, self, a)
    case 'batched': return RBD.rbdBatched(base, self, a)
    case 'meshShader': return RBD.rbdMeshShader(base, self, a)
    case 'meshHook': return RBD.rbdMeshHook(base, self, a)
    case 'meshOther': return RBD.rbdMeshOther(base, self, a)
    default: return RBD.rbdNonMesh(base, self, a)
  }
}

/** installDrawFamilies: wraps `renderer.renderBufferDirect` once (the `drawFamilies` knob, off by default). */
export function installDrawFamilies(renderer: THREE.WebGLRenderer): void {
  const r = renderer as THREE.WebGLRenderer & { [INSTALLED]?: boolean }
  if (r[INSTALLED]) return
  r[INSTALLED] = true
  const base = r.renderBufferDirect
  r.renderBufferDirect = function (this: THREE.WebGLRenderer, ...args: RbdArgs) {
    if (!drawFamiliesOn()) return base.apply(this, args)
    return callByFamily(base, this, args)
  } as Rbd
}
