// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * bodyCull3d.ts — A SPARTAN'S MESHES CULLED BY WHERE THE BODY IS NOW.
 *
 * A skinned mesh's bounding sphere dates from its rest pose: a body that falls, crouches or
 * stretches out leaves it, and three would cull it while still in view. The Spartan copies were
 * therefore drawn unculled (`frustumCulled` false), in the scene pass and in the shadow pass, behind
 * the camera too: on Empyrean about 230 skinned meshes per frame (2026-11-23 census, 1283 draws).
 *
 * Here each registered body's skinned meshes are culled again, against a sphere fitted every
 * render: centered on the body's pelvis bone as posed this frame, `BODY_REACH` in radius (every
 * limb of a standing, crouching or fallen Spartan lies within it of the pelvis). three tests a
 * skinned mesh against its own `boundingSphere` in its local frame (r170 Frustum.intersectsObject),
 * so the sphere is written there. The fit runs from the scene's `onBeforeRender`, after three (or
 * `matrixWalk3d`) has brought the world matrices up to date and before it culls: once per drawn
 * frame on screen (`drawStamp`; the sphere is in the mesh's own frame, so it holds for each pass's
 * camera, the shadow map's light included), and on every render of the scene outside one (the video
 * export, a warmup).
 */
import * as THREE from 'three'

import { drawStamp } from './matrixWalk3d'

/** How far from the pelvis a Spartan's skinned vertices reach, in any pose (u, Halo units; a Spartan stands ~0.7 u). */
export const BODY_REACH = 1.2

interface Body {
  root: WeakRef<THREE.Object3D>
  pelvis: THREE.Object3D
  meshes: THREE.SkinnedMesh[]
  /** The meshes' frustumCulled as last set: changed only when the switch flips (warmup3d unculls for a render and restores). */
  culled: boolean
}

const BODIES = new Map<THREE.Object3D, Body>()

function skinnedOf(root: THREE.Object3D): THREE.SkinnedMesh[] {
  const out: THREE.SkinnedMesh[] = []
  root.traverse((o) => {
    if (o instanceof THREE.SkinnedMesh) out.push(o)
  })
  return out
}

/**
 * cullBody registers `root` (a Spartan copy): its skinned meshes are culled against a sphere around
 * its pelvis bone (`b_pelvis`, the root itself when it has none), fitted every render.
 */
export function cullBody(root: THREE.Object3D): void {
  const pelvis = root.getObjectByName('b_pelvis') ?? root
  const body: Body = { root: new WeakRef(root), pelvis, meshes: [], culled: true }
  BODIES.set(root, body)
  refreshBody(root)
}

/** refreshBody re-reads `root`'s skinned meshes (after meshes were added under it or removed). */
export function refreshBody(root: THREE.Object3D): void {
  const body = BODIES.get(root)
  if (!body) return
  body.meshes = skinnedOf(root)
  for (const m of body.meshes) {
    m.frustumCulled = body.culled
    m.boundingSphere ??= new THREE.Sphere()
  }
}

/** releaseBody forgets `root`. */
export function releaseBody(root: THREE.Object3D): void {
  BODIES.delete(root)
}

const PELVIS = new THREE.Vector3()
const INV = new THREE.Matrix4()

/**
 * fitBodySpheres fits every registered body's spheres to its pose (world matrices up to date);
 * `cull` false draws them unculled, as before (the perf switch `bodyCull`).
 */
export function fitBodySpheres(cull = true): void {
  for (const [key, body] of BODIES) {
    const root = body.root.deref()
    if (!root) {
      BODIES.delete(key)
      continue
    }
    if (!root.visible || !root.parent) continue
    if (body.culled !== cull) {
      body.culled = cull
      for (const m of body.meshes) m.frustumCulled = cull
    }
    PELVIS.setFromMatrixPosition(body.pelvis.matrixWorld)
    for (const m of body.meshes) {
      if (!m.visible) continue
      const sphere = (m.boundingSphere ??= new THREE.Sphere())
      // An attached skinned mesh's bind inverse is its world matrix's inverse, kept by the walk that placed it (`matrixWalk3d`).
      const inverse = m.bindMode === THREE.AttachedBindMode ? m.bindMatrixInverse : INV.copy(m.matrixWorld).invert()
      sphere.center.copy(PELVIS).applyMatrix4(inverse)
      sphere.radius = BODY_REACH / Math.max(1e-6, m.matrixWorld.getMaxScaleOnAxis())
    }
  }
}

/**
 * installBodyCull fits the spheres before every render of `scene`, keeping its own hook; `cull`
 * reads the perf switch at each render.
 */
export function installBodyCull(scene: THREE.Scene, cull: () => boolean = () => true): void {
  const previous = scene.onBeforeRender
  scene.onBeforeRender = function (...args) {
    // Once per drawn frame (`drawStamp`): its renders (shadow merge, scene, meter) see the same
    // matrices, so the first render's fit holds for all. Outside a drawn frame, at every render.
    const stamp = drawStamp()
    const on = cull()
    if (stamp === 0 || stamp !== fitStamp || on !== fitCull) {
      fitStamp = stamp
      fitCull = on
      fits++
      fitBodySpheres(on)
    }
    previous.apply(this, args)
  }
}

/** The drawn frame the spheres were last fitted at (`drawStamp`), and with which switch. */
let fitStamp = 0
let fitCull = true
/** The fits run by `installBodyCull`'s hook (tests, live reading). */
let fits = 0

/** The fits the render hook ran so far (tests). */
export function bodyFitCount(): number {
  return fits
}

/** The registered bodies (tests). */
export function bodyCount(): number {
  return BODIES.size
}
