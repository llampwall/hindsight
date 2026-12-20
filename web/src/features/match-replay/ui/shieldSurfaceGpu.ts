// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shieldSurfaceGpu.ts — scaffolding for the `shieldSurface` perf knob (`perfToggles3d.ts`,
 * docs/FRAME-RATE.md section 6 "HUD dominates", second step).
 *
 * The goal (not yet built here, see docs/TODO.md): produce the recharging shield bar as one
 * view-sized texture on the main renderer's own WebGL2 context (premultiplied LINEAR light P with
 * coverage A), and hand it to the already-existing `HudLightPass.setSurface('shield', ...)`
 * (scene3d/hudLight3d.ts), instead of today's path (`shieldLightGpu.ts`'s separate context,
 * `shieldScreenPaint.ts`'s CPU cover, `hudWarpGpu.ts`'s separate warp context, then a canvas
 * re-upload). This module holds the pure pieces that can be built, tested and wired ahead of that
 * port: the full-view UV rect (the texture always covers the whole view, so the rect is fixed), the
 * texture's pixel size (the renderer's own drawing buffer, as `hudLight` already reads it), and the
 * capability check that lets the knob silently keep today's path when the context lacks what a float
 * render target needs.
 */
import * as THREE from 'three'

import type { UvRect } from '../scene3d/hudLight3d'

/** The shield surface always covers the whole view: a fixed full UV rect. */
export const SHIELD_SURFACE_RECT: UvRect = [0, 0, 1, 1]

/** shieldSurfaceSize: the texture's pixel size, the renderer's own drawing buffer (as `hudLight` reads `gl.width`/`gl.height`). */
export function shieldSurfaceSize(renderer: Pick<THREE.WebGLRenderer, 'domElement'>): { width: number; height: number } {
  const gl = renderer.domElement
  return { width: Math.max(1, gl.width | 0), height: Math.max(1, gl.height | 0) }
}

const capableCache = new WeakMap<WebGLRenderingContext | WebGL2RenderingContext, boolean>()

/**
 * shieldSurfaceCapable: whether `renderer`'s context can hold the premultiplied linear light surface
 * in a float render target (EXT_color_buffer_float on a WebGL2 context); cached per context. False
 * means the knob silently keeps today's canvas path.
 */
export function shieldSurfaceCapable(renderer: Pick<THREE.WebGLRenderer, 'getContext' | 'capabilities'>): boolean {
  const gl = renderer.getContext() as WebGL2RenderingContext | WebGLRenderingContext | null
  if (!gl) return false
  const cached = capableCache.get(gl)
  if (cached !== undefined) return cached
  const isWebGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext
  const ok = isWebGL2 && !!gl.getExtension('EXT_color_buffer_float')
  capableCache.set(gl, ok)
  return ok
}

/**
 * buildShieldSurface: not yet implemented (docs/TODO.md). Always returns null, so the `shieldSurface`
 * knob falls back to today's canvas path for now whatever its value. The port (the quad raster +
 * bloom + warp from shieldLightGpu.ts/hudWarpGpu.ts as RawShaderMaterial passes on the main
 * renderer, see the builder brief) lands here.
 */
export function buildShieldSurface(): THREE.Texture | null {
  return null
}
