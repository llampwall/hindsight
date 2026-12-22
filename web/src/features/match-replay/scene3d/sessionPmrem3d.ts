// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * sessionPmrem3d.ts — the session's PMREM generators and its black probe, kept for the session.
 *
 * A `THREE.PMREMGenerator` owns its shader materials (the cube-to-cubeUV copy, the blur, one per
 * size), and `dispose` deletes their programs with them. A generator made and disposed per load
 * (the probe captures, the blank probe, the game's reflection strips) made every load compile them
 * again, inside the draws that use them: 4.2 s for the blank probe's background program and 1.4 s
 * for a blur on Breaker's second open of a session, 2026-11-30 (the link waits behind the load's
 * parallel compiles). Kept here, they compile once a session. One generator per use, so a blur
 * built for one cube size is not rebuilt for another use's size at every call.
 *
 * Callers never dispose what they get. `disposeSessionPmrem` is the session renderer's teardown.
 */
import * as THREE from 'three'

import { ownedTexture } from './ownedTexture3d'
import { prewarmProbeCopy } from './probeAtlas3d'

const generators = new WeakMap<THREE.WebGLRenderer, Map<string, THREE.PMREMGenerator>>()
const blanks = new WeakMap<THREE.WebGLRenderer, THREE.Texture>()

/** sessionPmrem: `renderer`'s generator for `use` (a name per caller), made once. */
export function sessionPmrem(renderer: THREE.WebGLRenderer, use: string): THREE.PMREMGenerator {
  let byUse = generators.get(renderer)
  if (!byUse) generators.set(renderer, (byUse = new Map()))
  let g = byUse.get(use)
  if (!g) byUse.set(use, (g = new THREE.PMREMGenerator(renderer)))
  return g
}

/**
 * sessionBlankProbe: a black prefiltered probe of the default capture size (`fromScene` of an
 * empty scene: 256 cube faces), made once a session. Shared: never disposed by a caller.
 */
export function sessionBlankProbe(renderer: THREE.WebGLRenderer): THREE.Texture {
  let t = blanks.get(renderer)
  if (!t) blanks.set(renderer, (t = ownedTexture(sessionPmrem(renderer, 'blank').fromScene(new THREE.Scene()))))
  return t
}

/**
 * prewarmSessionPrograms starts linking, at the session's start and off the main thread, the
 * one-time programs every first map load drew before anything compiled them: the PMREM cube-to-
 * cubeUV copy of the probe captures (0.7 s) and the probe atlas's tile copy (1.5 s), both linked
 * inside Live Fire's probe capture on a cold open (2026-12-01). The cube copy is compiled into a
 * render target, as PMREM draws it (a target's linear output is part of the program's key).
 */
export function prewarmSessionPrograms(renderer: THREE.WebGLRenderer): void {
  // A diagnostic-grade step: whatever fails here only leaves the program to its first draw.
  try {
    const previous = renderer.getRenderTarget()
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType })
    try {
      renderer.setRenderTarget(target)
      sessionPmrem(renderer, 'capture').compileCubemapShader()
    } finally {
      renderer.setRenderTarget(previous)
      target.dispose()
    }
    prewarmProbeCopy(renderer)
  } catch (error) {
    console.warn('3D replay: session programs not prewarmed', error)
  }
}

/** disposeSessionPmrem frees `renderer`'s generators and blank probe (the session renderer's teardown). */
export function disposeSessionPmrem(renderer: THREE.WebGLRenderer): void {
  for (const g of generators.get(renderer)?.values() ?? []) g.dispose()
  generators.delete(renderer)
  blanks.get(renderer)?.dispose()
  blanks.delete(renderer)
}
