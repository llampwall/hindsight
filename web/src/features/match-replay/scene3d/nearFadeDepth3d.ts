// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * The particle near fade's depth multiplier, cbParticleRenderConstants.fadeDepthMultiplier
 * (infinite-library docs/research/effect-placement-flags.md section 7b, CONFIRMED from the exe and
 * shader e49f1516 vertex 422b6e85): near = sat((d x fadeDepthMultiplier x effectSizeScaleInverse x
 * pvFovScale - cutoff) / range). HaloInfinite.exe 0x1405571e0 stores 1 / max(0.001, verticalAngle /
 * 0.86) for the render camera, and the particle fill (0x14057ee40) takes its reciprocal, so
 * fadeDepthMultiplier = max(0.001, drawnVerticalAngle / 0.86), the angle in radians. FOV setting 78
 * gives 0.996, 108 gives 1.463, 120 gives 1.670.
 *
 * Here: one shared uniform object (`PARTICLE_FADE_DEPTH`) that every particle material binds as
 * `uFadeDepth`, set from the drawing camera's own vertical field (`camera.fov`, the drawn angle:
 * model/fovLogic) at each render of the scene (`installParticleFadeDepth`). INFERRED: third-person
 * and free cameras take their own vertical angle through the same path. effectSizeScaleInverse is 1
 * (INFERRED for a detonation) and pvFovScale is 1 (unzoomed; the zoomed 1/m is not wired, docs/TODO.md).
 */
import type * as THREE from 'three'

/** The engine's reference vertical angle, radians (0x1405571e0). */
export const FADE_DEPTH_ANGLE = 0.86

/** fadeDepthMultiplierOf: fadeDepthMultiplier for a drawn vertical field of `verticalFovDeg` degrees. */
export function fadeDepthMultiplierOf(verticalFovDeg: number): number {
  if (!Number.isFinite(verticalFovDeg) || verticalFovDeg <= 0) return 1
  return Math.max(0.001, (verticalFovDeg * Math.PI) / 180 / FADE_DEPTH_ANGLE)
}

/** fadeDepthOfCamera: the multiplier for `camera`'s own vertical field; 1 for a camera without one (orthographic). */
export function fadeDepthOfCamera(camera: THREE.Camera | null | undefined): number {
  const c = camera as THREE.PerspectiveCamera | null | undefined
  return c && c.isPerspectiveCamera === true ? fadeDepthMultiplierOf(c.fov) : 1
}

/** The shared uniform every particle material binds as uFadeDepth: the current render's multiplier. */
export const PARTICLE_FADE_DEPTH: { value: number } = { value: 1 }

/**
 * installParticleFadeDepth sets PARTICLE_FADE_DEPTH from the camera of every render of `scene`
 * (the main view, the scope lens, an export), chained before the scene's existing hook. A scene
 * hook, not a material one: a material hook would keep the empty pools out of afterAoLayer3d's
 * empty-draw skip.
 */
export function installParticleFadeDepth(scene: THREE.Scene): void {
  const previous = scene.onBeforeRender
  scene.onBeforeRender = function (...args) {
    PARTICLE_FADE_DEPTH.value = fadeDepthOfCamera(args[2])
    previous.apply(this, args)
  }
}
