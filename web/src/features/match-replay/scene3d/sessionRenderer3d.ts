// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * sessionRenderer3d.ts — ONE `THREE.WebGLRenderer` for the whole session, not one per match.
 *
 * three.js keeps its most expensive load-time work on the renderer itself: compiled shader programs
 * (`WebGLPrograms`) and uploaded GPU buffers and textures are cached there, keyed by material and
 * geometry, independent of which `THREE.Scene` or `THREE.Camera` draws them. A match that tears down
 * its renderer and makes a new one on the next match throws that cache away and pays the shader
 * compile and GPU upload again even when the map, armor and weapon models are themselves cached
 * (`sessionAssetCache3d`). Keeping the renderer alive and only reattaching its canvas when a 3D view
 * mounts is what lets those caches actually pay off.
 *
 * `attachRenderer` moves the shared canvas into a new host (removing it from wherever it was before,
 * if anywhere); `detachRenderer` removes it without disposing anything, for a 3D view that unmounts
 * but may come back. Only `disposeSessionRenderer` (tests, or a deliberate full reset) frees the
 * context and the shared KTX2 loader.
 */
import * as THREE from 'three'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { installEmissionMarks } from './emissionMark3d'
import { installDrawFamilies } from './drawFamilies3d'
import { diagnostics, onDiagnostics } from '../settings/diagnostics3d'
import { installFirstDrawWatch } from './firstDraws3d'
import { installFlatDraw } from './flatDraw3d'
import { installSkinnedBounds } from './skinnedBounds3d'
import { installFirstPersonSquish } from './fpDepth3d'
import { installGlBytes } from './glBytes3d'
import { installGpuHeartbeat } from './gpuHeartbeat3d'
import { installGpuRecovery } from './gpuRecovery3d'
import { installKeptShaders } from './keptShaders3d'
import { installShaderSource } from './shaderSource3d'
import { createKtx2Loader } from './ktx2Textures3d'
import { installLateLinkWatch } from './lateLinks3d'
import { programGroupSort, rendererProgramKey } from './opaqueSort3d'
import { installPieceStream, namePieceDraws } from './pieceStream3d'
import { disposeSessionPmrem, prewarmSessionPrograms } from './sessionPmrem3d'
import { installTextureUnitGuard } from './textureUnitGuard3d'

declare global {
  interface Window {
    /** Live switch: three's per-program shader error check (`renderer.debug.checkShaderErrors`). */
    __it3dShaderChecks?: boolean
  }
}

let renderer: THREE.WebGLRenderer | null = null
let ktx2: KTX2Loader | null = null
let givenCanvas: HTMLCanvasElement | null = null

/** setSessionCanvas: the canvas the session's renderer is made on (the page's own, handed to the draw thread); before its first use. */
export function setSessionCanvas(canvas: HTMLCanvasElement): void {
  givenCanvas = canvas
}

/** getSessionRenderer: the session's one WebGLRenderer, created lazily on first use. */
export function getSessionRenderer(): THREE.WebGLRenderer {
  if (!renderer) {
    // Before any program is compiled: three caches built-in programs by parameters, not source.
    installEmissionMarks()
    // The first-person rig's depth squish, behind its define (`fpDepth3d`).
    installFirstPersonSquish()
    installTextureUnitGuard()
    // A stencil, for the pickup outline drawn outside its item's pixels (`itemOutline3d`), when the
    // scene draws straight to the screen.
    renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true, ...(givenCanvas ? { canvas: givenCanvas } : {}) })
    // Before any program is compiled too: the map batches' pieces named by their draws, where the browser offers the call (`pieceStream3d`).
    const pieces = installPieceStream(renderer.getContext() as WebGL2RenderingContext)
    // Every program linked from here on is one the browser writes to its shader store (`keptShaders3d`).
    installKeptShaders(renderer.getContext() as WebGL2RenderingContext)
    installShaderSource(renderer.getContext() as WebGL2RenderingContext)
    // Before anything is allocated: what the context holds by kind (the load report's gpuBytes).
    const bytes = installGlBytes(renderer.getContext() as WebGL2RenderingContext)
    renderer.domElement.addEventListener('webglcontextlost', () => bytes.clear())
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    // A lost context (the GPU process reset, or memory ran out) leaves the canvas empty and the page
    // behind it showed through as a white view (the "Origin whiteout", 2026-12-02). The canvas is
    // black under its own pixels. three keeps the context restorable (its own listener calls
    // preventDefault); `gpuRecovery3d` covers the page at the loss and reloads the match at the
    // restore, back where it was, instead of three relinking every program inside frozen frames.
    renderer.domElement.style.background = '#000'
    installGpuRecovery(renderer)
    installGpuHeartbeat()
    renderer.info.autoReset = false
    // Opaque draws grouped by the program three last used for their material (`opaqueSort3d`, the
    // `programSort` knob): one draw run per program instead of one per material, so a frame switches
    // programs once per run. The view's `applyKnobs` swaps in three's own painter order when the
    // knob goes off; a renderer made here starts on the grouped order again.
    const made = renderer
    renderer.setOpaqueSort(programGroupSort(rendererProgramKey(renderer.properties, () => made.info.programs)))
    // three's shader error check reads each new program's link status and info log on first use,
    // a synchronous wait on the compile (3% of the main thread in the 2026-11-29 cold Streets
    // profile). On in dev, or live while `window.__it3dShaderChecks === true` (read at each compile);
    // a live check can still find failed programs by their LINK_STATUS without it.
    Object.defineProperty(renderer.debug, 'checkShaderErrors', {
      configurable: true,
      get: () => import.meta.env.DEV || window.__it3dShaderChecks === true,
      set: () => {},
    })
    // Every program a draw links instead of a compile, recorded as `window.__it3dLateLinks` (a stall
    // the viewer sees once the match shows; `theater.mjs readycheck` fails on those).
    installLateLinkWatch(renderer)
    // With diagnostics on, every draw in a state not drawn before is keyed from the session's start
    // (`window.__it3dFirstDraws`: the D3D executables ANGLE builds at a first draw): the load's and
    // the warm-up's states count as warmed, so a state first drawn once the match shows is a real
    // miss. It used to switch on with the freeze watch, after the warm-up: every state then counted
    // as late and no freeze record could name its own (2026-12-20). Off with diagnostics off.
    // On from here until the switch's answer comes (a fetch): a scene made before it, and its draws at
    // construction (the cull pyramid's `warm`), would otherwise go unseen and count as late after.
    // Off, the answer clears what it recorded.
    // Skinned meshes' bounding spheres: a bound for every pose, from the rig (skinnedBounds3d), not
    // three's walk of each copy's posed vertices (about 26 s of every load's warm-up, 2026-12-21).
    installSkinnedBounds()
    const firstDraws = installFirstDrawWatch(renderer)
    firstDraws.setOn(true)
    const follow = (s: { enabled: boolean }) => { bytes.setOn(s.enabled); firstDraws.setOn(s.enabled); if (!s.enabled) firstDraws.reset() }
    void diagnostics().then(follow)
    onDiagnostics(follow)
    // Each draw through a wrapper named for its family while the `drawFamilies` knob is on (a CPU
    // profile's split of three's per-draw cost, docs/FRAME-RATE.md Round 5); off, the base at once.
    installDrawFamilies(renderer)
    // Our own draw path (`flatDraw3d`, the `flatDraw` knob): last, so the draws it takes pass none of the
    // wrappers above; it names each for the first-draw watch itself.
    installFlatDraw(renderer, (object, material) => firstDraws.drawing(object, material))
    if (pieces) namePieceDraws(renderer)
    // The one-time programs of every map's probe capture start linking now, while the map downloads.
    prewarmSessionPrograms(renderer)
  }
  return renderer
}

/** peekSessionRenderer: the session's renderer if one was made, without making one (a report's reader). */
export function peekSessionRenderer(): THREE.WebGLRenderer | null {
  return renderer
}

/** getSessionKtx2Loader: the session renderer's one KTX2 loader (`ktx2Textures3d`), made once. */
export function getSessionKtx2Loader(): KTX2Loader {
  ktx2 ??= createKtx2Loader(getSessionRenderer())
  return ktx2
}

/** attachRenderer: moves the shared canvas into `host` (appended last), detaching it from any previous host first. */
export function attachRenderer(host: HTMLElement): THREE.WebGLRenderer {
  const r = getSessionRenderer()
  if (r.domElement.parentElement !== host) host.appendChild(r.domElement)
  return r
}

/** detachRenderer: removes the shared canvas from its host without disposing the renderer or its GPU resources. */
export function detachRenderer(): void {
  renderer?.domElement.remove()
}

/**
 * disposeSessionRenderer: frees the renderer's context and the KTX2 loader, and drops the
 * singletons so the next call to `getSessionRenderer` makes a fresh one. Only for teardown (a test
 * resetting state between cases, or a deliberate full reload); a 3D view that merely unmounts must
 * call `detachRenderer` instead, or the next match pays the shader-compile and GPU-upload cost again.
 */
export function disposeSessionRenderer(): void {
  ktx2?.dispose()
  ktx2 = null
  if (renderer) disposeSessionPmrem(renderer)
  renderer?.dispose()
  renderer?.domElement.remove()
  renderer = null
}
