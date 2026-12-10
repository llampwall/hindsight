// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * topDownImage3d.ts — a cached top-down picture of the map: an orthographic camera straight down
 * over a square, near plane on a cut, the map alone staged for the top-down views
 * (`topDownStage3d`), rendered into a half-float target. The corner minimap draws its window of
 * the map out of one (`topDownMinimap3d`).
 */
import * as THREE from 'three'

import type { HeightSpan } from './topDownLogic'
import type { TopDownStage } from './topDownStage3d'
import { TOP_LIFT } from './topDownStage3d'

/** A square area seen from above: its center (X, Z) and side (u). */
export interface TopSquare {
  center: [number, number]
  side: number
}

/** A rectangle seen from above: its center (X, Z) and half width and height (u). */
export interface TopRect {
  center: [number, number]
  halfWidth: number
  halfHeight: number
}

/** One cached top-down image: where it looks, what it cuts, where it goes. */
export interface TopImage {
  renderer: THREE.WebGLRenderer
  stage: TopDownStage
  camera: THREE.OrthographicCamera
  target: THREE.WebGLRenderTarget
  square: TopSquare
  /** When set, the area drawn instead of `square`: a rectangle a host imposes (`topDownFrameLogic`). */
  rect?: TopRect
  /** The cut (nothing above it is drawn) and the lowest height drawn (scene Y). */
  cutY: number
  lowestY: number
  /** Clear to the studio color (true) or leave the background empty, alpha 0 (false, the default). */
  clear?: boolean
  /** The heights the shading reads; absent: the stage's own (the match's walked heights). */
  span?: HeightSpan | null
}

/** placeTopCamera — an orthographic camera straight down over a square, near plane on the cut. */
export function placeTopCamera(camera: THREE.OrthographicCamera, square: TopSquare, cutY: number, lowestY: number): void {
  const half = square.side / 2
  placeTopCameraOn(camera, { center: square.center, halfWidth: half, halfHeight: half }, cutY, lowestY)
}

/**
 * placeTopCameraOn — an orthographic camera straight down over a rectangle, near plane on the cut,
 * screen up on scene -Z (world +Y), screen right on scene +X.
 */
export function placeTopCameraOn(camera: THREE.OrthographicCamera, rect: TopRect, cutY: number, lowestY: number): void {
  Object.assign(camera, { left: -rect.halfWidth, right: rect.halfWidth, top: rect.halfHeight, bottom: -rect.halfHeight, near: TOP_LIFT, far: TOP_LIFT + Math.max(cutY - lowestY, 0.1) })
  camera.position.set(rect.center[0], cutY + TOP_LIFT, rect.center[1])
  camera.up.set(0, 0, -1)
  camera.lookAt(rect.center[0], cutY, rect.center[1])
  camera.updateProjectionMatrix()
}

/** renderTopImage — render the map alone, staged for the top-down view, into the image's target (alpha 0 where nothing is). */
export function renderTopImage(img: TopImage): void {
  const { renderer, target } = img
  if (img.rect) placeTopCameraOn(img.camera, img.rect, img.cutY, img.lowestY)
  else placeTopCamera(img.camera, img.square, img.cutY, img.lowestY)
  const savedTarget = renderer.getRenderTarget()
  const savedAlpha = renderer.getClearAlpha()
  renderer.setClearAlpha(0)
  img.stage.run({ mapOnly: true, clear: img.clear ?? false, ...(img.span !== undefined ? { span: img.span } : {}) }, () => {
    renderer.setRenderTarget(target)
    renderer.clear()
    renderer.render(img.stage.scene, img.camera)
  })
  renderer.setRenderTarget(savedTarget)
  renderer.setClearAlpha(savedAlpha)
}

/**
 * A half-float target (the scene's linear light, tone mapped where it is shown) with an alpha:
 * square by default, `height` for a rectangle, `samples` for a multisampled one.
 */
export function topTarget(size: number, height = size, samples = 0): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(size, height, { type: THREE.HalfFloatType, colorSpace: THREE.NoColorSpace, samples })
}
