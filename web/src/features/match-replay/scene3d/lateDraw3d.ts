// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'

/** What the live scene gives its draw-once for late objects. */
export interface LateDrawTargets {
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  camera: THREE.Camera
  /** The scene pass's next buffer (the composer's read buffer). */
  buffer: () => THREE.WebGLRenderTarget
  /**
   * The auto exposure meter's draw of the scene into its own target (lighting only, no readback:
   * `AutoExposure3d.warmDraw`); null when the view has no meter. Its target is a format of its own
   * (192 x 108 float), so a late object that drew only into the scene pass still built a new D3D
   * executable at its first meter draw (a Spartan's froze Live Fire for 1.0 s at 0:34, 2026-12-20).
   * It may draw nothing on the canvas: this runs outside a frame, and no pass covers it after.
   */
  meter: (() => void) | null
}

/**
 * makeLateDrawer: the draw-once for objects made after the warm-up (`linkThenShow`'s late drawer,
 * `setLateDrawer`). Each is drawn once as the scene pass will draw it (the scene's lights, its next
 * buffer, one pixel) and once into the exposure meter's target, with everything else hidden and the
 * shadows left as they are, so its first real frame meets no format it has not drawn into. One place
 * for every caller (corpses, pickups, objective copies, merges, late pools).
 */
export function makeLateDrawer(t: LateDrawTargets): (objects: readonly THREE.Object3D[]) => void {
  return (objects) => {
    const { renderer, scene, camera } = t
    const keep = new Set<THREE.Object3D>()
    for (const root of objects) {
      root.traverse((o) => keep.add(o))
      root.traverseAncestors((o) => keep.add(o))
    }
    const hidden: THREE.Object3D[] = []
    const shown: THREE.Object3D[] = []
    // A hidden holder (a player not spawned yet) and the object itself (kept hidden until `show`:
    // `linkThenShow`) are shown for the draw.
    for (const root of objects) {
      if (!root.visible) { shown.push(root); root.visible = true }
      root.traverseAncestors((o) => { if (!o.visible) { shown.push(o); o.visible = true } })
    }
    // Only what is visible can draw, and only what is drawn needs its place: the renderer's own walk of
    // every matrix in the scene, twice a call, was 4 of the 37 s of an open (Solitude, 40 calls, 2026-12-28).
    for (const root of objects) root.updateWorldMatrix(true, true)
    const autoMatrices = scene.matrixWorldAutoUpdate
    scene.traverseVisible((o) => {
      if (keep.has(o) || !o.visible || (o as THREE.Light).isLight) return
      if ((o as THREE.Mesh).isMesh || (o as THREE.Line).isLine || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite) { hidden.push(o); o.visible = false }
    })
    const target = renderer.getRenderTarget()
    const buffer = t.buffer()
    const scissor = buffer.scissor.clone()
    const scissorTest = buffer.scissorTest
    const autoUpdate = renderer.shadowMap.autoUpdate
    const needsUpdate = renderer.shadowMap.needsUpdate
    const culled = objects.map((o) => o.frustumCulled)
    try {
      scene.matrixWorldAutoUpdate = false
      for (const o of objects) o.frustumCulled = false
      renderer.shadowMap.autoUpdate = false
      renderer.shadowMap.needsUpdate = false
      buffer.scissor.set(0, 0, 1, 1)
      buffer.scissorTest = true
      renderer.setRenderTarget(buffer)
      renderer.render(scene, camera)
      buffer.scissor.copy(scissor)
      buffer.scissorTest = scissorTest
      t.meter?.()
    } finally {
      scene.matrixWorldAutoUpdate = autoMatrices
      buffer.scissor.copy(scissor)
      buffer.scissorTest = scissorTest
      renderer.shadowMap.autoUpdate = autoUpdate
      renderer.shadowMap.needsUpdate = needsUpdate
      objects.forEach((o, i) => { o.frustumCulled = culled[i] })
      for (const o of hidden) o.visible = true
      for (const o of shown) o.visible = false
      renderer.setRenderTarget(target)
    }
  }
}
